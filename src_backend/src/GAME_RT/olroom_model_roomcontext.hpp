#pragma once

#ifndef OLROOM_MODEL_ROOMCONTEXT_HPP_
#define OLROOM_MODEL_ROOMCONTEXT_HPP_

#include <atomic>
#include <boost/lockfree/mpsc_weak_queue.hpp>
#include <boost/uuid/random_generator.hpp>
#include <cstdint>
#include <memory>
#include <utility>
#include <vector>

#include "../GAME_LOGIC/game_context.hpp"
#include "../GAME_NET/game_protocol.hpp"
#include "./olroom_class.hpp"

namespace olroom {
    class RoomContext {
    public:
        inline static constexpr std::size_t REQUEST_CAPACITY = 1024;
        inline static constexpr std::size_t MAX_PLAYERS = 16;

        /** @brief Room lifecycle phase returned by get_state(). */
        enum class Phase : uint8_t {
            starting,
            idle,
            running,
            closing,
            closed,
            failed,

            SIZE
        };

        /**
         * @brief Enqueue an operation without checking availability or notifying the worker.
         * @param request Shared immutable operation moved into the bounded MPSC queue; null has no business effect.
         * @return True if queued; false if no queue node is available.
         * Success does not imply availability or execution, even after closing or cleanup.
         * Admission is independent of sender authority; the worker validates identity, permissions and membership.
         * Enqueueing sends no result; the consuming worker reports success or failure asynchronously.
         * The caller must first lock its weak_ptr and retain the resulting shared_ptr
         * throughout this call. Use get_state() separately when a room state check is needed.
         */
        bool request_push(std::shared_ptr<const game_def::RoomRequest> request) noexcept { return commands_.push(std::move(request)); }

        /**
         * @brief Read this room's lifecycle phase without inspecting the runtime or queue capacity.
         * @return The observed room phase, which may change immediately after this call.
         * Does not reserve a subsequent submission. The caller must retain its shared_ptr
         * throughout this call and any subsequent enqueueing.
         * Observing closed acquires preceding member removal and request completion.
         */
        Phase get_state() const noexcept { return phase_.load(std::memory_order_acquire); }

        /** @brief Check whether a phase admits room work. @param phase Observed phase. @return True for idle or running. */
        static constexpr bool is_open_phase(Phase phase) noexcept { return phase == Phase::idle || phase == Phase::running; }

        /**
         * @brief Request asynchronous closure without querying the directory or waiting for retirement.
         * Retain the shared_ptr obtained from the room's weak handle throughout this call.
         * Repeated calls and terminal phases are harmless. Only the worker cleans up members and queues.
         */
        void request_close() noexcept {
            auto phase = phase_.load(std::memory_order_relaxed);
            while (phase == Phase::starting || is_open_phase(phase)) {
                if (phase_.compare_exchange_weak(phase, Phase::closing, std::memory_order_relaxed)) return;
            }
        }

    private:
        friend class GameThreadMachine;
        friend class GameContext;

        /** @brief Construct an unpublished starting room; GameThreadMachine assigns its identity and deadline. */
        RoomContext() { publish_summary_(); }

        // Identity is immutable after publication through the directory; timing belongs to the worker.
        uint64_t room_id_ = 0;
        game_def::Clock::time_point initial_empty_deadline_;
        std::atomic<Phase> phase_{Phase::starting};
        // One worker publishes the entire scalar. No other room data is read through this atomic.
        std::atomic<RoomSummary> summary_{};

        // Multiple producers, one owner consumer. Boost owns publication and node reuse.
        // A stalled producer may temporarily prevent consumption; this weak queue does
        // not guarantee strict lock-free progress, even if is_lock_free() returns true.
        // Fixed capacity avoids dynamic allocation on push; shared_ptr moves cannot throw.
        boost::lockfree::mpsc_weak_queue<std::shared_ptr<const game_def::RoomRequest>, boost::lockfree::capacity<REQUEST_CAPACITY>> commands_;

        struct Member {
            std::shared_ptr<game_def::Membership> membership;
            std::shared_ptr<game_def::Endpoint> endpoint;
            std::shared_ptr<game_def::Calibration> calibration;
        };
        // Only the owner worker touches these fields; removal does not preserve vector order.
        std::vector<Member> members_;
        std::uint64_t host_id_ = 0;
        bool had_members_ = false;
        // Published with this room. Only its owner advances this process-lifetime worker generator.
        boost::uuids::random_generator* seed_generator_ = nullptr;
        GameContext game_context_{*this};

        // The helpers below run only on the owner worker; they never query the room directory.
        /** @brief Enforce the initial empty timeout, prune revoked sessions and refresh host selection. */
        void process_tick_() noexcept;

        /**
         * @brief Validate and dispatch one queued request, reporting its outcome asynchronously.
         * @param request Dequeued shared operation; null or a missing business request is ignored.
         * Stale connections are ignored; closing rooms reject business operations during queue draining.
         */
        void process_request_(const std::shared_ptr<const game_def::RoomRequest>& request) noexcept;

        /** @brief Select the first human (or first bot) and request closure when the last member has left. */
        void choose_host_() noexcept;

        /**
         * @brief Remove a member without preserving order, publish removal and notify that member.
         * @param index Valid index into members_; the last member is swapped into this position.
         * @param reason Event name sent to the removed member with a binding-clear instruction.
         * @param notify_game False when a tick will submit all expired identities as one batch.
         * The next tick refreshes host selection and closes an empty room; retirement needs neither.
         */
        void remove_member_(std::size_t index, std::string_view reason, bool notify_game = true) noexcept;

        /** @brief Advance deadlines and publish committed events and visible state. */
        void submit_settlement_events_() noexcept {
            game_context_.advance_time(game_sync::game_now());
            publish_summary_();
        }

        void publish_summary_() noexcept {
            summary_.store(game_context_.summary(), std::memory_order_relaxed);
        }
    };

} // namespace olroom

#endif
