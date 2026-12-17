#include "endpoint.hpp"
namespace game_def {
    std::int64_t clock_ticks(Clock::time_point now) noexcept { return std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count(); }

    bool Endpoint::try_authenticate() noexcept {
        if (outbox_closed() || !connected.load(std::memory_order_relaxed) || expire_authentication()) return false;
        auto expected = AuthenticationState::pending;
        return authentication_state.compare_exchange_strong(expected, AuthenticationState::authenticated, std::memory_order_relaxed);
    }

    bool Endpoint::expire_authentication(Clock::time_point now) noexcept {
        if (now >= authentication_deadline) {
            auto expected = AuthenticationState::pending;
            if (authentication_state.compare_exchange_strong(expected, AuthenticationState::expired, std::memory_order_relaxed)) return true;
            return expected == AuthenticationState::expired;
        }
        return authentication_state.load(std::memory_order_relaxed) == AuthenticationState::expired;
    }

    void Endpoint::touch(Clock::time_point now) noexcept {
        const auto ticks = clock_ticks(now);
        auto observed = last_response.load(std::memory_order_relaxed);
        // I/O and worker validation can finish in either order. Publish a monotonic maximum;
        // no other data is synchronized through this scalar, and no node reclamation is involved.
        while (observed < ticks && !last_response.compare_exchange_weak(observed, ticks, std::memory_order_relaxed)) {
        }
    }

    bool is_current(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept {
        return session && session->user && endpoint && endpoint->connection_id != 0 && session->connection_id.load(std::memory_order_relaxed) == endpoint->connection_id;
    }

    bool is_online(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept {
        return is_current(session, endpoint) && !endpoint->outbox_closed() && endpoint->connected.load(std::memory_order_relaxed) &&
               !endpoint->heartbeat_expired.load(std::memory_order_relaxed);
    }

    Outbox::PushResult send_required(const std::shared_ptr<Endpoint>& endpoint, Delivery delivery) noexcept {
        if (!endpoint) return Outbox::PushResult::closed;
        const auto result = endpoint->try_push_delivery(std::move(delivery));
        if (result != Outbox::PushResult::queued) endpoint->request_close();
        return result;
    }
    Outbox::PushResult send_json(const std::shared_ptr<Endpoint>& endpoint, const Json& message, Delivery delivery) noexcept {
        using Result = Outbox::PushResult;
        if (!endpoint || endpoint->outbox_closed()) return Result::closed;
        if (!delivery.terminal && delivery.session && !is_current(delivery.session, endpoint)) return Result::stale;
        const bool critical = delivery.critical();
        try {
            delivery.message = message.dump();
        } catch (...) {
            if (critical) endpoint->request_close();
            return Result::encoding_failed;
        }
        if (critical) return send_required(endpoint, std::move(delivery));
        return endpoint->try_push_delivery(std::move(delivery));
    }
} // namespace game_def
