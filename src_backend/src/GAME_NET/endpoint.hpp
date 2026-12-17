#pragma once
#include "outbox.hpp"
#include "session_policy.hpp"
namespace game_def {
    /** @brief Queue-published transport adapter; shared ownership covers all cross-thread access. */
    struct Endpoint final : Outbox {
        /** @brief One-way authentication outcome; expired also covers transport loss before authentication. */
        enum class AuthenticationState : std::uint8_t { pending,
                                                        authenticated,
                                                        expired };

        std::uint64_t connection_id = 0;
        // Set before queue/timer publication and never changed. Trusted adapters may omit a deadline.
        Clock::time_point authentication_deadline = Clock::time_point::max();
        // The control consumer and I/O expiry/close callbacks compete for one terminal outcome.
        // Relaxed CAS arbitrates only this scalar; queues publish identity and binding data.
        // Shared ownership covers calls, weak timer captures do not retain an endpoint or transport.
        std::atomic<AuthenticationState> authentication_state{AuthenticationState::pending};
        // Independent scalar observations; I/O bindings arrive through the output queue.
        std::atomic<bool> connected{true};
        // Written by the session consumer for this endpoint generation; read by its room worker.
        std::atomic<bool> heartbeat_expired{false};
        std::atomic<bool> room_ready{false};
        std::atomic<std::int64_t> last_response{0};

        /** @brief Observe committed authentication, independently of room readiness. @return True after authentication wins the terminal-state CAS. */
        bool is_authenticated() const noexcept { return authentication_state.load(std::memory_order_relaxed) == AuthenticationState::authenticated; }

        /**
         * @brief Commit authentication on the control consumer after preparing all identity resources.
         * @return True only when pending, connected and before the checked deadline; false otherwise.
         * Expiry and closure compete with this CAS; a failed commit must not publish identity changes.
         */
        bool try_authenticate() noexcept;

        /**
         * @brief Expire pending authentication when its immutable deadline is reached.
         * @param now Monotonic observation time; max() also cancels pending authentication on transport loss.
         * @return True if expired (including an earlier expiry), false if authenticated or still pending.
         * Does not perform I/O; the owning I/O thread closes the transport when this returns true.
         */
        bool expire_authentication(Clock::time_point now = Clock::now()) noexcept;

        /** @brief Record a validated peer response. @param now Monotonic observation time. */
        void touch(Clock::time_point now = Clock::now()) noexcept;
    };
    /** @brief Check a generation immediately before work or output. @param session Identity lease. @param endpoint Transport generation. @return Whether current and not revoked. */
    bool is_current(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept;
    /** @brief Check room presence. @param session Identity. @param endpoint Bound generation. @return True while current, connected and responsive. */
    bool is_online(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept;

    /** @brief Serialize and queue a generation-fenced message. @return Admission result, including stale or encoding_failed.
     * Unsendable binding changes and required receipts asynchronously retire only the affected transport. */
    Outbox::PushResult send_json(const std::shared_ptr<Endpoint>& endpoint, const Json& message, Delivery delivery = {}) noexcept;
    /** @brief Admit prepared control bytes or retire the destination. @return The exact mailbox result. */
    Outbox::PushResult send_required(const std::shared_ptr<Endpoint>& endpoint, Delivery delivery) noexcept;
    /** @brief Build and admit required control bytes. @param endpoint Target generation. @param delivery Binding effects.
     * @param make_message Encodes the receipt. @return Admission status or encoding_failed. */
    template <class Build>
    Outbox::PushResult send_control(const std::shared_ptr<Endpoint>& endpoint, Delivery delivery, Build&& make_message) noexcept {
        if (!endpoint || endpoint->outbox_closed()) return Outbox::PushResult::closed;
        if (!delivery.terminal && delivery.session && !is_current(delivery.session, endpoint)) return Outbox::PushResult::stale;
        try {
            delivery.message = make_message();
            return send_required(endpoint, std::move(delivery));
        } catch (...) {
            endpoint->request_close();
            return Outbox::PushResult::encoding_failed;
        }
    }

} // namespace game_def
