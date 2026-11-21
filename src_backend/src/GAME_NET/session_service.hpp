#pragma once

#include "game_protocol.hpp"
#include <boost/intrusive/list.hpp>
#include <boost/lockfree/mpsc_weak_queue.hpp>
#include <map>

namespace game_net {
    /** @brief Bounded control command. Authenticated identity comes from the connection context; reconnect selectors require credential validation. */
    struct ControlRequest {
        std::shared_ptr<const game_def::Request> request;
        std::shared_ptr<game_def::Endpoint> endpoint;
        std::shared_ptr<game_def::SessionState> session;
        // Entry captures the caller's selection; the ID is metadata, not a lookup key.
        std::optional<olroom::RoomHandle> selected_room;
        /** @brief Trusted registration grant; only USER or ADMIN is accepted, never read from wire fields. */
        game_def::RequestPermission registration_permission = game_def::RequestPermission::USER;
    };

    /** @brief Single-consumer session directory, polled by the application's lifecycle event loop. */
    class SessionService {
    public:
        inline static constexpr std::size_t CONTROL_CAPACITY = 1024;
        inline static constexpr std::size_t CONTROL_REQUESTS_PER_POLL = 256;
        /** @brief Initialize once outside locks. @param policy Immutable positive timings. @return False for invalid policy or cached startup failure. */
        inline static bool initialize(game_def::SessionPolicy policy = {}) noexcept {
            static const bool initialized = [policy]() noexcept {
                if (policy.heartbeat_interval.count() <= 0 || policy.response_timeout <= policy.heartbeat_interval || policy.scan_interval.count() <= 0 || policy.reconnect_grace_period.count() <= 0 || policy.authentication_timeout.count() <= 0 || !commands_.is_lock_free()) return false;
                policy_ = policy;
                accepting_.store(true, std::memory_order_release);
                return true;
            }();
            return initialized && accepting_.load(std::memory_order_relaxed);
        }
        /**
         * @brief Enqueue from any producer without waiting for validation or execution.
         * @param command Immutable control request with a valid endpoint.
         * @return True only for queue admission; false for invalid envelope, stopped service or full queue.
         * Admission sends no response. The consumer owns subsequent success or failure feedback.
         */
        inline static bool request_push(std::shared_ptr<const ControlRequest> command) noexcept {
            return command && command->request && command->endpoint && command->endpoint->connection_id != 0 && accepting_.load(std::memory_order_relaxed) && commands_.push(std::move(command));
        }
        /** @brief Scan recovery/expiry before commands, then advance pending work on the lifecycle thread. @param now Monotonic scan time; expiry takes effect on a due scan. */
        inline static void poll(game_def::Clock::time_point now = game_def::Clock::now()) noexcept;
        /** @brief Revoke identities and stop admission on the owning lifecycle thread; repeatable. */
        inline static void cleanup() noexcept;

    private:
        struct Record {
            // Credentials stay on the single session consumer, separate from the public identity.
            boost::static_string<game_def::MAX_TOKEN_BYTES> token;
            std::shared_ptr<game_def::SessionState> session;
            std::shared_ptr<game_def::Endpoint> endpoint;
            std::shared_ptr<game_def::Membership> membership;
            std::shared_ptr<const game_def::Request> pending;
            std::shared_ptr<std::atomic<bool>> completed;
            // Consumer-owned deadline; transport changes never extend an existing grace period.
            std::optional<game_def::Clock::time_point> recovery_deadline;
            bool queued = false;
            bool connected = true;
            boost::intrusive::list_member_hook<> pending_hook;
        };
        // Multiple I/O producers, one event-loop consumer. Boost owns publication and node reuse.
        // A paused producer can delay this weak queue; is_lock_free does not prove global progress.
        inline static boost::lockfree::mpsc_weak_queue<std::shared_ptr<const ControlRequest>, boost::lockfree::capacity<CONTROL_CAPACITY>> commands_;
        using Directory = std::map<std::uint64_t, Record>;
        using PendingList = boost::intrusive::list<Record, boost::intrusive::member_hook<Record, boost::intrusive::list_member_hook<>, &Record::pending_hook>>;
        inline static Directory sessions_;
        // Only the lifecycle consumer touches these links; map nodes outlive their links.
        inline static PendingList pending_;
        inline static std::optional<std::uint64_t> scan_after_;
        inline static std::uint64_t scan_end_{};
        inline static bool refresh_(Directory::iterator current, game_def::Clock::time_point now) noexcept;
        inline static void unlink_(Record& record) noexcept {
            if (record.pending_hook.is_linked()) pending_.erase(pending_.iterator_to(record));
        }
        inline static void schedule_(Record& record) noexcept {
            if (!record.pending_hook.is_linked()) pending_.push_back(record);
        }
        inline static std::atomic<bool> accepting_{false}; // Initialization publishes policy_ to poll().
        inline static game_def::SessionPolicy policy_;
        inline static game_def::Clock::time_point next_scan_{};
        inline static std::uint64_t next_user_id_ = 1;

        inline static constexpr game_def::Clock::time_point deadline_(game_def::Clock::time_point now, std::chrono::milliseconds delay) noexcept {
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(game_def::Clock::time_point::max() - now);
            return delay >= remaining ? game_def::Clock::time_point::max() : now + delay;
        }
        inline static void scan_(game_def::Clock::time_point now) noexcept;
        inline static void process_(const ControlRequest& command, game_def::Clock::time_point now);
        inline static void progress_(Record& record);
        inline static void finish_pending_(Record& record) noexcept;
        inline static game_def::Delivery lobby_authentication_receipt_(const Record& record, const game_def::Request& request);
    };
} // namespace game_net

#include "session_service_impl.hpp"
