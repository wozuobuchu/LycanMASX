#include "session_service.hpp"
#include "../GAME_RT/olroom.hpp"

namespace game_net {
    using namespace game_def;

    bool SessionService::request_push(std::shared_ptr<const ControlRequest> command) noexcept {
        if (!command || !command->request || !command->endpoint || !command->endpoint->connection_id || !accepting_.load(std::memory_order_relaxed)) return false;
        auto count = producers_.load(std::memory_order_relaxed);
        do {
            if (count & STOPPED) return false;
        } while (!producers_.compare_exchange_weak(count, count + 1, std::memory_order_relaxed));
        const bool accepted = commands_.push(std::move(command));
        // Every producer links its node before releasing its share. The last delayed producer inherits sole consumption.
        if (producers_.fetch_sub(1, std::memory_order_acq_rel) == STOPPED + 1) drain_commands_();
        return accepted;
    }
    void SessionService::drain_commands_() noexcept {
        std::shared_ptr<const ControlRequest> command;
        while (commands_.pop(command)) {
        }
    }
    void SessionService::fail_(const ControlRequest& command, std::string_view error) noexcept {
        const auto& request = *command.request;
        send_control(command.endpoint, {.session = command.session, .finishes_entry = is_room_entry(request.operation)}, [&] { return response_bytes(request, {.error = error}); });
    }
    void SessionService::process_(const ControlRequest& command, Clock::time_point now) {
        const auto& request = *command.request;
        const auto& endpoint = command.endpoint;
        const auto op = request.operation;
        if (op == Operation::register_user || op == Operation::reconnect) {
            if (command.session || endpoint->is_authenticated()) return fail_(command, "already_authenticated");
            if (endpoint->outbox_closed() || !endpoint->connected.load(std::memory_order_relaxed) || endpoint->expire_authentication()) return;
            if (op == Operation::register_user) return register_user_(command);
            return reconnect_(command, now);
        }
        if (!is_current(command.session, endpoint)) return fail_(command, "unauthenticated");
        const auto& user = *command.session->user;
        if (!permits(user.permission, op)) return fail_(command, "forbidden");
        auto found = sessions_.find(user.user_id);
        if (found == sessions_.end() || found->second.session != command.session || found->second.endpoint != endpoint) return fail_(command, "unauthenticated");
        auto& record = found->second;
        if (op == Operation::logout) {
            // Revoke independently of the transport, even if constructing the final response fails.
            record.session->connection_id.store(0, std::memory_order_relaxed);
            unlink_(record);
            sessions_.erase(found);
            send_control(endpoint, {.session = command.session, .binding_update = BindingUpdate::clear, .close = true, .terminal = true}, [&] { return response_bytes(request); });
            return;
        }
        if (record.entry) progress_(record);
        if (record.entry) return fail_(command, "busy");
        if (record.membership && record.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) record.membership.reset();
        enter_(record, command);
    }

    void SessionService::enter_(Record& record, const ControlRequest& command) {
        const bool create = command.request->operation == Operation::create_room;
        if (create) {
            if (record.membership) return fail_(command, "already_in_room");
        } else if (command.request->operation == Operation::join_room) {
            if (!command.selected_room) return fail_(command, "room_required");
            const auto room = command.selected_room->room.lock();
            if (!room || !olroom::RoomContext::is_open_phase(room->get_state())) return fail_(command, "room_closed");
            if (record.membership && record.membership->room.lock() != room) return fail_(command, "already_in_room");
        } else
            return fail_(command, "invalid_operation");
        // No throwing work remains after registering a new room. The lifecycle loop owns this lease until publication.
        auto lease = record.membership ? record.membership : std::make_shared<Membership>();
        if (!record.membership) lease->session = record.session;
        RoomEntry entry{command.request, command.endpoint, lease};
        if (!record.membership) {
            const auto target = create ? olroom::GameThreadMachine::create_room() : command.selected_room;
            if (!target) return fail_(command, "room_capacity");
            lease->room_id = target->room_id;
            lease->room = target->room;
            record.membership = std::move(lease);
        }
        record.entry = std::move(entry);
        schedule_(record);
        if (create) record.endpoint->touch(command.request->received_at);
    }
    void SessionService::progress_(Record& record) noexcept {
        if (!record.entry->advance()) return;
        if (record.membership->state.load(std::memory_order_relaxed) != MembershipState::joined) {
            record.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
            record.membership.reset();
        }
        record.entry.reset();
        unlink_(record);
        if (!record.endpoint->outbox_closed()) record.endpoint->room_ready.store(true, std::memory_order_relaxed);
    }
    bool SessionService::refresh_(Directory::iterator current, Clock::time_point now) noexcept {
        auto& record = current->second;
        if (!record.entry && record.membership && record.membership->state.load(std::memory_order_relaxed) == MembershipState::removed)
            record.membership.reset();
        const auto last_response = record.endpoint->last_response.load(std::memory_order_relaxed);
        const bool timed_out = clock_ticks(now) - last_response >= policy_.response_timeout.count();
        const bool connected = record.endpoint->connected.load(std::memory_order_relaxed) && !record.endpoint->outbox_closed();
        if (connected && !timed_out) {
            record.recovery_deadline.reset();
        } else if (!record.recovery_deadline) {
            record.recovery_deadline = deadline_(now, policy_.reconnect_grace_period);
        } else if (now >= *record.recovery_deadline) {
            // Revoke before releasing the record, independently of queue capacity and output failure.
            // Workers own member removal; queued work/receipts retain their own safe shared ownership.
            const auto endpoint = record.endpoint;
            const auto session = record.session;
            session->connection_id.store(0, std::memory_order_relaxed);
            unlink_(record);
            sessions_.erase(current);
            send_control(endpoint, {.session = session, .binding_update = BindingUpdate::clear, .close = true, .terminal = true}, [] { return R"({"event":"session_expired"})"; });
            return false;
        }
        const bool previous_timeout = record.endpoint->heartbeat_expired.exchange(timed_out, std::memory_order_relaxed);
        if (timed_out != previous_timeout || connected != record.connected) {
            record.connected = connected;
            try {
                std::string status = R"({"event":"connection_status","connected":)";
                status += connected ? "true" : "false";
                status += R"(,"timed_out":)";
                status += timed_out ? "true}" : "false}";
                record.endpoint->try_push_delivery({.message = std::move(status), .session = record.session, .mode = DeliveryMode::hint});
            } catch (...) {
                // Presence notification failure must not skip other sessions' expiry checks.
            }
        }
        return true;
    }

    void SessionService::scan_(Clock::time_point now) noexcept {
        if (sessions_.empty()) {
            scan_after_.reset();
            next_scan_ = deadline_(now, policy_.scan_interval);
            return;
        }
        if (!scan_after_) scan_end_ = sessions_.rbegin()->first;
        auto it = scan_after_ ? sessions_.upper_bound(*scan_after_) : sessions_.begin();
        for (std::size_t count = 0; count < CONTROL_REQUESTS_PER_POLL && it != sessions_.end() && it->first <= scan_end_; ++count) {
            auto current = it++;
            scan_after_ = current->first;
            refresh_(current, now);
        }
        if (it == sessions_.end() || it->first > scan_end_) {
            scan_after_.reset();
            next_scan_ = deadline_(now, policy_.scan_interval);
        }
    }

    void SessionService::poll(Clock::time_point now) noexcept {
        if (!accepting_.load(std::memory_order_acquire)) return;
        // Expiry wins over queued reconnects in this scan; a revoked identity cannot be resurrected.
        if (now >= next_scan_) scan_(now);
        std::shared_ptr<const ControlRequest> command;
        for (std::size_t count = 0; count < CONTROL_REQUESTS_PER_POLL && commands_.pop(command); ++count) {
            try {
                process_(*command, now);
            } catch (...) {
                fail_(*command, "resource_error");
            }
        }
        for (auto count = std::min(pending_.size(), CONTROL_REQUESTS_PER_POLL); count > 0; --count) {
            auto& record = pending_.front();
            progress_(record);
            if (record.entry) pending_.splice(pending_.end(), pending_, pending_.begin());
        }
    }
    void SessionService::cleanup() noexcept {
        if (!accepting_.exchange(false, std::memory_order_relaxed)) return;
        for (const auto& [id, record] : sessions_) {
            record.session->connection_id.store(0, std::memory_order_relaxed);
            record.endpoint->request_close();
        }
        pending_.clear();
        sessions_.clear();
        if (producers_.fetch_or(STOPPED, std::memory_order_acq_rel) == 0) drain_commands_();
    }
} // namespace game_net
