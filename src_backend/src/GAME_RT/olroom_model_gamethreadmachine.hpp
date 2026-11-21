#pragma once

#ifndef OLROOM_MODEL_GAMETHREADMACHINE_HPP_
#define OLROOM_MODEL_GAMETHREADMACHINE_HPP_

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <optional>
#include <thread>
#include <utility>
#include <vector>

#include "../SYS/aop_shared.hpp"

#include "./olroom_class.hpp"

#include "./olroom_model_roomcontext.hpp"

namespace olroom {

    class GameThreadMachine {
    public:
        inline static constexpr std::size_t CNT_THREADS = 8;
        inline static constexpr std::size_t CNT_MAXROOM_PERWT = 8;
        inline static constexpr std::chrono::milliseconds SCAN_INTERVAL{64};
        inline static constexpr std::chrono::milliseconds MAX_MANAGEMENT_WAIT{128};

        /**
         * @brief Start the worker threads once, outside any AOP/lock scope.
         * @return True while healthy and running; false on failure or unsupported stop-flag atomics.
         * Initialization failures are cached. Restart after cleanup is unsupported.
         * The application lifecycle thread must serialize initialize() and cleanup().
         */
        inline static bool initialize() noexcept {
            if (is_worker_thread_) return false;
            static const bool initialized = []() noexcept -> bool {
                if (!stop_requested_.is_lock_free()) {
                    runtime_failed_.store(true, std::memory_order_relaxed);
                    return false;
                }
                if (!GameContext::initialize()) return false;
                return start_workers_();
            }();
            return initialized && !stop_requested_.load(std::memory_order_relaxed) && !runtime_failed_.load(std::memory_order_relaxed);
        }

        /**
         * @brief Query the global stop flag after successful initialization.
         * @return True if no global stop has been requested; false otherwise.
         * Does not initialize the runtime, verify startup success, or check individual rooms.
         */
        inline static bool is_available() noexcept { return !stop_requested_.load(std::memory_order_relaxed); }

        /**
         * @brief Submit asynchronous room creation to a least-occupied worker.
         * @param directory_busy Optional output, true only when the directory write attempt failed to acquire the lock.
         * @return A registered ID and weak handle, or nullopt for directory contention, full capacity, ID collision,
         * stopped runtime, resource failure, or unsupported atomic/queue primitives.
         * All rooms use the owner's SCAN_INTERVAL as their business tick. The first tick may run in the adoption scan.
         * Returns after registration without waiting for the worker; startup may be cancelled by close or stop.
         * Allocates before trying the directory once. Call outside a worker and outside other locks.
         * IDs start at zero and wrap. A collision with any directory entry consumes the candidate ID
         * and fails this call; IDs of retired entries can be reused after wraparound.
         */
        inline static std::optional<RoomHandle> create_room(bool* directory_busy = nullptr) noexcept {
            if (directory_busy) *directory_busy = false;
            if (is_worker_thread_) return std::nullopt;

            try {
                // Allocation and possible last-owner destruction stay outside the directory guard.
                // make_shared cannot access the private constructor through this friendship.
                auto room = std::shared_ptr<RoomContext>(new RoomContext());
                // Check primitive capabilities once, never during high-frequency submission.
                // This does not strengthen the weak queue's algorithmic progress guarantee.
                if (!room->phase_.is_lock_free() || !room->summary_.is_lock_free() || !room->commands_.is_lock_free()) return std::nullopt;
                std::size_t owner = 0;
                // AOP: reserve a directory slot and publish ownership; no nested AOP/locks in this scope or its call chain.
                {
                    std::optional<aop::WriteLockGuard<DirectoryState>> guard = directory_.try_write_lock();
                    if (!guard) {
                        if (directory_busy) *directory_busy = true;
                        return std::nullopt;
                    }
                    auto& directory = **guard;
                    if (directory.phase != MachinePhase::running || stop_requested_.load(std::memory_order_relaxed)) return std::nullopt;
                    owner = directory.next_worker;
                    for (std::size_t offset = 1; offset < CNT_THREADS; ++offset) {
                        const auto candidate = (directory.next_worker + offset) % CNT_THREADS;
                        if (directory.room_counts[candidate] < directory.room_counts[owner]) owner = candidate;
                    }
                    if (directory.room_counts[owner] == CNT_MAXROOM_PERWT) return std::nullopt;
                    auto slot = owner * CNT_MAXROOM_PERWT;
                    const auto slot_end = slot + CNT_MAXROOM_PERWT;
                    while (slot < slot_end && directory.rooms[slot])
                        ++slot;
                    if (slot == slot_end) return std::nullopt;

                    // Unsigned increment wraps; collisions consume the candidate without changing the directory.
                    // Include every occupied entry, even if it is starting, closing, or awaiting retirement.
                    const auto room_id = directory.next_room_id++;
                    for (const auto& candidate : directory.rooms) {
                        if (candidate && candidate->room_id_ == room_id) return std::nullopt;
                    }
                    room->room_id_ = room_id;
                    room->seed_generator_ = &*workers_[owner].seed_generator;
                    room->initial_empty_deadline_ = sleep_deadline_(Clock::now(), game_def::INITIAL_EMPTY_ROOM_TIMEOUT);
                    directory.rooms[slot] = room;
                    ++directory.room_counts[owner];
                    directory.next_worker = (owner + 1) % CNT_THREADS;
                }
                // The directory lock publishes the room; this flag only requests a later refresh.
                // No throwing work remains after publication; concurrent stop does not revoke the ID.
                workers_[owner].directory_changed.store(true, std::memory_order_relaxed);
                return RoomHandle{room->room_id_, room, room->summary_.load(std::memory_order_relaxed)};
            } catch (...) {
                return std::nullopt;
            }
        }

        /**
         * @brief List open rooms under one directory read lock, outside other locks.
         * @return Non-owning handles with sampled occupancy and preset, an empty list when none are open, or nullopt on contention or resource failure.
         * Each observed phase can change immediately. The list neither reserves admission nor keeps rooms alive.
         */
        inline static std::optional<std::vector<RoomHandle>> get_room_list() noexcept {
            try {
                std::vector<RoomHandle> rooms;
                rooms.reserve(CNT_ROOMS);
                // AOP read: snapshot open-room weak handles; no nested AOP/locks in this scope or its call chain.
                {
                    std::optional<aop::ReadLockGuard<DirectoryState>> guard = directory_.try_read_lock();
                    if (!guard) return std::nullopt;
                    const auto& directory = **guard;
                    if (directory.phase == MachinePhase::running && !stop_requested_.load(std::memory_order_relaxed)) {
                        for (const auto& room : directory.rooms)
                            if (room && RoomContext::is_open_phase(room->get_state()))
                                rooms.push_back({room->room_id_, room, room->summary_.load(std::memory_order_relaxed)});
                    }
                }
                return rooms;
            } catch (...) {
            }
            return std::nullopt;
        }

        /**
         * @brief Stop room creation and execution, join workers, and release directory ownership.
         * @return True after successful cleanup (including repeated calls), false on runtime/resource failure.
         * Call from the application lifecycle thread, outside all locks and serialized with initialize().
         * Cleanup before initialization is a no-op. A cleaned runtime cannot restart.
         * Workers check the global stop flag between scans; the current scan and admitted ticks may finish.
         * Does not interrupt worker sleep. Shutdown latency also depends on business execution and scheduling.
         * Cached weak references do not keep rooms alive. Any temporary shared_ptr obtained
         * before cleanup remains safe and reports closed or failed after successful cleanup, which does not wait for its release.
         * Direct enqueueing after cleanup may still succeed, but the queued operations will not be processed.
         */
        inline static bool cleanup() noexcept {
            if (is_worker_thread_) return false;
            try {
                // AOP: stop creation and mark rooms unavailable; no nested AOP/locks in this scope or its call chain.
                {
                    aop::WriteLockGuard<DirectoryState> guard = directory_.acquire_write_lock();
                    if (guard->phase == MachinePhase::idle || guard->phase == MachinePhase::stopped) return !runtime_failed_.load(std::memory_order_relaxed);
                    guard->phase = MachinePhase::stopping;
                    for (const auto& room : guard->rooms) {
                        if (room) room->request_close();
                    }
                }
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
            }
            request_stop_();
            if (!join_workers_()) return false;

            std::array<std::shared_ptr<RoomContext>, CNT_ROOMS> retired_rooms{};
            try {
                // AOP: move ownership out after all workers exit; no nested AOP/locks in this scope or its call chain.
                {
                    aop::WriteLockGuard<DirectoryState> guard = directory_.acquire_write_lock();
                    retired_rooms.swap(guard->rooms);
                    guard->room_counts.fill(0);
                    guard->phase = MachinePhase::stopped;
                }
                // Only in-flight producers' temporary shared ownership can delay storage reclamation.
                return !runtime_failed_.load(std::memory_order_relaxed);
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
                return false;
            }
        }

    private:
        using Clock = std::chrono::steady_clock;

        inline static constexpr std::size_t CNT_ROOMS = CNT_THREADS * CNT_MAXROOM_PERWT;
        inline static constexpr std::size_t REQUESTS_PER_TICK = 256;

        enum class MachinePhase : uint8_t {
            idle,
            starting,
            running,
            stopping,
            stopped,
            failed
        };

        struct DirectoryState {
            DirectoryState() noexcept : rooms{}, room_counts{}, next_room_id(0), next_worker(0), phase(MachinePhase::idle) {}
            std::array<std::shared_ptr<RoomContext>, CNT_ROOMS> rooms;
            std::array<std::size_t, CNT_THREADS> room_counts;
            uint64_t next_room_id;
            std::size_t next_worker;
            MachinePhase phase;
        };

        struct WorkerThreadStruct {
            WorkerThreadStruct() noexcept : directory_changed(false) {}
            std::thread thread;
            std::atomic<bool> directory_changed;
            std::optional<boost::uuids::random_generator> seed_generator;
        };

        inline static aop::LockBoxShared<DirectoryState> directory_;
        inline static std::array<WorkerThreadStruct, CNT_THREADS> workers_;
        // Scalar observations only; directory guards publish rooms and joins precede reclamation.
        inline static std::atomic<bool> stop_requested_{false};
        inline static std::atomic<bool> runtime_failed_{false};
        inline static thread_local bool is_worker_thread_ = false;

        // Validated positive intervals reach this helper; saturate instead of overflowing now + step.
        inline static constexpr Clock::time_point sleep_deadline_(Clock::time_point now, Clock::duration step) noexcept {
            return now > Clock::time_point::max() - step ? Clock::time_point::max() : now + step;
        }

        inline static void request_stop_() noexcept { stop_requested_.store(true, std::memory_order_relaxed); }

        inline static bool join_workers_() noexcept {
            bool joined = true;
            for (auto& worker : workers_) {
                try {
                    if (worker.thread.joinable()) worker.thread.join();
                } catch (...) {
                    runtime_failed_.store(true, std::memory_order_relaxed);
                    joined = false;
                }
            }
            return joined;
        }

        inline static bool start_workers_() noexcept {
            try {
                // Finish all OS seeding before publishing any generator to a worker.
                for (auto& worker : workers_)
                    worker.seed_generator.emplace();
                // AOP: enter startup before launching workers; no nested AOP/locks in this scope or its call chain.
                {
                    aop::WriteLockGuard<DirectoryState> guard = directory_.acquire_write_lock();
                    guard->phase = MachinePhase::starting;
                }
                for (std::size_t index = 0; index < CNT_THREADS; ++index)
                    workers_[index].thread = std::thread([index]() noexcept { room_q_worker_(index); });
                // AOP: publish a fully started runtime; no nested AOP/locks in this scope or its call chain.
                {
                    aop::WriteLockGuard<DirectoryState> guard = directory_.acquire_write_lock();
                    if (!stop_requested_.load(std::memory_order_relaxed)) {
                        guard->phase = MachinePhase::running;
                        return true;
                    }
                }
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
            }
            request_stop_();
            join_workers_();
            try {
                // AOP: record startup failure after rollback; no nested AOP/locks in this scope or its call chain.
                {
                    aop::WriteLockGuard<DirectoryState> guard = directory_.acquire_write_lock();
                    guard->phase = MachinePhase::failed;
                }
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
            }
            return false;
        }

        // Each admitted room runs once per scan, completing the whole tick despite concurrent close or stop.
        inline static void run_room_tick_(RoomContext& room) noexcept {
            room.process_tick_();
            for (std::size_t count = 0; count < REQUESTS_PER_TICK; ++count) {
                std::shared_ptr<const game_def::RoomRequest> request;
                // A weak pop failure ends this tick, not the lifetime of the room.
                if (!room.commands_.pop(request)) break;
                room.process_request_(request);
            }
            room.submit_settlement_events_();
        }

        using WorkerRooms = std::array<std::shared_ptr<RoomContext>, CNT_MAXROOM_PERWT>;

        inline static void adopt_rooms_(const DirectoryState& directory, std::size_t worker_index, WorkerRooms& active_rooms) noexcept {
            for (std::size_t slot = 0; slot < CNT_MAXROOM_PERWT; ++slot) {
                // Copy only into empty slots, so no room can be destroyed under the directory guard.
                if (!active_rooms[slot]) active_rooms[slot] = directory.rooms[worker_index * CNT_MAXROOM_PERWT + slot];
            }
        }

        inline static void finish_room_(const std::shared_ptr<RoomContext>& room) noexcept {
            // A deferred slot release must never repeat notifications or drain a closed queue again.
            if (room->get_state() == RoomContext::Phase::closed) return;
            room->request_close();
            room->game_context_.abort(game_logic::EndReason::room_closed);
            // Finish membership notifications on the owner worker before publishing closed.
            while (!room->members_.empty())
                room->remove_member_(room->members_.size() - 1, "room_closed");
            // Reject currently readable queued work on its owner, including pending entry/recovery.
            // A bounded drain cannot wait for paused producers or chase submissions through retained handles.
            std::shared_ptr<const game_def::RoomRequest> request;
            for (std::size_t count = 0; count < RoomContext::REQUEST_CAPACITY && room->commands_.pop(request); ++count)
                room->process_request_(request);
            room->phase_.store(RoomContext::Phase::closed, std::memory_order_release);
        }

        enum class ScanMode { periodic, shutdown };

        inline static void retire_room_(std::size_t worker_index, std::size_t slot, std::shared_ptr<RoomContext>& room, ScanMode mode) {
            finish_room_(room);
            std::shared_ptr<RoomContext> retired;
            // AOP: free the slot after its last admitted tick completes; no nested AOP/locks in this scope or its call chain.
            {
                std::optional<aop::WriteLockGuard<DirectoryState>> guard = mode == ScanMode::shutdown ? std::optional{directory_.acquire_write_lock()} : directory_.try_write_lock();
                if (!guard) return; // The worker retains this slot for the next scan.
                auto& directory = **guard;
                auto& entry = directory.rooms[worker_index * CNT_MAXROOM_PERWT + slot];
                if (entry == room) {
                    retired = std::move(entry);
                    --directory.room_counts[worker_index];
                }
            }
            // Final queue destruction can run here or on the last temporary shared owner, never concurrently
            // with consumption. Producers never access mutable game state.
            room.reset();
        }

        inline static void room_q_worker_(std::size_t worker_index) noexcept {
            is_worker_thread_ = true;
            auto& worker = workers_[worker_index];
            WorkerRooms active_rooms{};
            std::size_t next_slot = 0;
            try {
                // Observe global stop once per scan; already admitted ticks may finish before exit.
                while (!stop_requested_.load(std::memory_order_relaxed)) {
                    const auto scan_now = Clock::now();
                    bool has_active_rooms = false;
                    if (worker.directory_changed.load(std::memory_order_relaxed)) {
                        // Only this worker clears; clear before locking so later registrations remain visible.
                        worker.directory_changed.store(false, std::memory_order_relaxed);
                        // AOP read: adopt published rooms or retry next scan; no nested AOP/locks in this scope or its call chain.
                        {
                            std::optional<aop::ReadLockGuard<DirectoryState>> guard = directory_.try_read_lock();
                            if (guard)
                                adopt_rooms_(**guard, worker_index, active_rooms);
                            else
                                worker.directory_changed.store(true, std::memory_order_relaxed);
                        }
                    }
                    for (std::size_t offset = 0; offset < CNT_MAXROOM_PERWT; ++offset) {
                        const auto slot = (next_slot + offset) % CNT_MAXROOM_PERWT;
                        auto& room = active_rooms[slot];
                        if (!room) continue;
                        // One state snapshot admits one tick. Strong ownership keeps the room
                        // alive, and only this worker executes or retires it, even after a concurrent close.
                        auto phase = room->phase_.load(std::memory_order_relaxed);
                        if (phase == RoomContext::Phase::starting) {
                            // Success admits the first tick now. Failure returns the concurrent close state
                            // in phase, without overwriting it or requiring another state load.
                            if (room->phase_.compare_exchange_strong(phase, RoomContext::Phase::idle, std::memory_order_relaxed))
                                phase = RoomContext::Phase::idle;
                        }
                        if (!RoomContext::is_open_phase(phase)) {
                            retire_room_(worker_index, slot, room, ScanMode::periodic);
                            continue;
                        }
                        run_room_tick_(*room);
                        has_active_rooms = true;
                    }
                    next_slot = (next_slot + 1) % CNT_MAXROOM_PERWT;
                    // A scan overrun starts the next scan immediately; no per-room deadline wakes or barriers.
                    const auto interval = has_active_rooms ? SCAN_INTERVAL : MAX_MANAGEMENT_WAIT;
                    std::this_thread::sleep_until(sleep_deadline_(scan_now, interval));
                }
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
                request_stop_();
            }
            try {
                // Include rooms published just before stop, even if no regular scan observed them.
                // AOP read: adopt remaining rooms at shutdown; no nested AOP/locks in this scope or its call chain.
                {
                    aop::ReadLockGuard<DirectoryState> guard = directory_.acquire_read_lock();
                    adopt_rooms_(*guard, worker_index, active_rooms);
                }
                for (std::size_t slot = 0; slot < CNT_MAXROOM_PERWT; ++slot) {
                    if (active_rooms[slot]) retire_room_(worker_index, slot, active_rooms[slot], ScanMode::shutdown);
                }
            } catch (...) {
                runtime_failed_.store(true, std::memory_order_relaxed);
                request_stop_();
            }
            // Local room references are still released on this worker if retirement itself failed.
            is_worker_thread_ = false;
        }
    };

} // namespace olroom

#endif // OLROOM_HPP_
