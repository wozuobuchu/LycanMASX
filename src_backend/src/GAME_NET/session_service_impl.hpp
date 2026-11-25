#pragma once

// Include only through session_service.hpp, after the SessionService declaration.
#include "../GAME_RT/olroom.hpp"
#include <openssl/crypto.h>
#include <openssl/rand.h>

namespace game_net {
    using namespace game_def;
    using Machine = olroom::GameThreadMachine;

    inline Delivery SessionService::lobby_authentication_receipt_(const Record& record, const Request& request) {
        // The only substitutions are enum literals, decimal IDs and server-generated hex.
        // Build the wire bytes directly: destroying a structured JSON value can itself allocate.
        Delivery receipt{.session = record.session, .finishes_entry = is_room_entry(request.operation)};
        auto& wire = receipt.message;
        wire = R"({"ok":true,"room_pending":false,"op":")";
        wire += operation_name(request.operation);
        wire += R"(","user_id":")";
        wire += std::to_string(record.session->user->user_id);
        if (request.request_id) {
            wire += R"(","request_id":")";
            wire += std::to_string(*request.request_id);
        }
        if (request.operation == Operation::register_user) {
            wire += R"(","token":")";
            wire.append(record.token.data(), record.token.size());
        }
        wire += R"("})";
        return receipt;
    }

    inline void SessionService::process_(const ControlRequest& command, Clock::time_point now) {
        if (!command.request || !command.endpoint) return;
        const auto& request = *command.request;
        auto fail = [&](std::string_view error) { send_json(command.endpoint, make_response_json(request, error), {.session = command.session, .finishes_entry = is_room_entry(request.operation)}); };
        if (request.operation == Operation::register_user || request.operation == Operation::reconnect) {
            if (command.session || command.endpoint->is_authenticated()) {
                fail("already_authenticated");
                return;
            }
            if (!command.endpoint->connected.load(std::memory_order_relaxed) || command.endpoint->expire_authentication()) return;
            auto found = sessions_.end();
            if (request.operation == Operation::register_user) {
                if (command.registration_permission != RequestPermission::USER && command.registration_permission != RequestPermission::ADMIN) {
                    fail("invalid_permission");
                    return;
                }
                if (request.admin && command.registration_permission != RequestPermission::ADMIN) {
                    fail("local_admin_required");
                    return;
                }
                if (request.display_name.empty() || request.display_name.size() > User::MAX_ACCOUNT_BYTES) {
                    fail("invalid_display_name");
                    return;
                }
                if (next_user_id_ > User::ID_MASK) {
                    fail("identity_exhausted");
                    return;
                }
                if (!request.token.empty()) {
                    fail("invalid_request");
                    return;
                }
                std::array<unsigned char, MAX_TOKEN_BYTES / 2> random_bytes{};
                if (RAND_bytes(random_bytes.data(), static_cast<int>(random_bytes.size())) != 1) {
                    fail("resource_error");
                    return;
                }
                auto user = std::make_shared<User>();
                user->user_id = next_user_id_++;
                if (request.temporary) user->user_id |= User::TEMPORARY_FLAG;
                if (request.bot) user->user_id |= User::BOT_FLAG;
                if (command.registration_permission == RequestPermission::ADMIN) user->user_id |= User::ADMIN_FLAG;
                user->avatar = request.avatar;
                user->display_name = request.display_name;
                user->permission = command.registration_permission;
                auto session = std::make_shared<SessionState>();
                session->user = std::move(user);
                session->connection_id.store(command.endpoint->connection_id, std::memory_order_relaxed);
                Record record;
                constexpr std::string_view HEX_DIGITS = "0123456789abcdef";
                for (const auto byte : random_bytes) {
                    record.token.push_back(HEX_DIGITS[byte >> 4]);
                    record.token.push_back(HEX_DIGITS[byte & 0x0f]);
                }
                record.session = std::move(session);
                record.endpoint = command.endpoint;
                const auto user_id = record.session->user->user_id;
                auto receipt = lobby_authentication_receipt_(record, request);
                found = sessions_.emplace(user_id, std::move(record)).first;
                // Finish allocations before competing with the I/O deadline. The directory is
                // consumer-owned, so a losing provisional entry is never published to another thread.
                if (!command.endpoint->try_authenticate()) {
                    sessions_.erase(found);
                    return;
                }
                command.endpoint->touch(request.received_at);
                command.endpoint->room_ready.store(true, std::memory_order_relaxed);
                // The bounded registration receipt fits one frame. A closed or full mailbox terminates the transport.
                if (command.endpoint->try_push_delivery(std::move(receipt)) != Endpoint::PushResult::queued) {
                    found->second.session->connection_id.store(0, std::memory_order_relaxed);
                    sessions_.erase(found);
                }
                return;
            }
            found = sessions_.find(request.reconnect_user_id);
            if (found == sessions_.end() || request.token.size() != MAX_TOKEN_BYTES || CRYPTO_memcmp(found->second.token.data(), request.token.data(), MAX_TOKEN_BYTES) != 0 || !refresh_(found, now)) {
                fail("invalid_credentials");
                return;
            }
            auto& record = found->second;
            // A worker can finish or remove a membership during authentication. Prepare both possible replies before takeover.
            auto lobby_receipt = lobby_authentication_receipt_(record, request);
            Delivery pending_receipt{.session = record.session};
            if (record.membership) {
                pending_receipt.message = R"({"event":"authenticated","room_pending":true,"user_id":")";
                pending_receipt.message += std::to_string(record.session->user->user_id);
                pending_receipt.message += R"("})";
            }
            Delivery replaced{.message = R"({"event":"replaced"})", .close = true, .terminal = true};
            if (!command.endpoint->try_authenticate()) return;
            if (record.completed && record.completed->load(std::memory_order_acquire)) finish_pending_(record);
            auto old_endpoint = record.endpoint;
            record.session->connection_id.store(command.endpoint->connection_id, std::memory_order_relaxed);
            record.endpoint = command.endpoint;
            record.connected = true;
            record.recovery_deadline.reset();
            if (old_endpoint && old_endpoint != command.endpoint) {
                old_endpoint->connected.store(false, std::memory_order_relaxed);
                old_endpoint->try_push_delivery(std::move(replaced));
            }
            record.endpoint->touch(request.received_at);
            const auto membership_state = record.membership ? record.membership->state.load(std::memory_order_relaxed) : MembershipState::removed;
            if (membership_state == MembershipState::removed) {
                record.membership.reset();
                record.pending.reset();
                record.completed.reset();
            } else if (membership_state == MembershipState::joined) {
                const auto room = record.membership->room.lock();
                if (!room || !olroom::RoomContext::is_open_phase(room->get_state())) {
                    record.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
                    record.membership.reset();
                    record.pending.reset();
                }
            }
            if (record.membership) {
                schedule_(record);
                record.pending = command.request;
                record.completed.reset();
                record.queued = false;
                // Publish authentication first, but do not claim that room restoration has completed.
                record.endpoint->try_push_delivery(std::move(pending_receipt));
            } else {
                record.endpoint->room_ready.store(true, std::memory_order_relaxed);
                // Bounded wire replies cannot exceed one frame. A full or closed outbox terminates this transport.
                record.endpoint->try_push_delivery(std::move(lobby_receipt));
            }
            return;
        }
        if (!is_current(command.session, command.endpoint)) {
            fail("unauthenticated");
            return;
        }
        if (!permits(command.session->user->permission, request.operation)) {
            fail("forbidden");
            return;
        }
        auto found = sessions_.find(command.session->user->user_id);
        if (found == sessions_.end() || found->second.session != command.session) {
            fail("unauthenticated");
            return;
        }
        auto& record = found->second;
        if (request.operation == Operation::logout) {
            const auto result = make_response_json(request);
            // Revocation is independent of queue capacity; each room observes it on its next tick.
            record.session->connection_id.store(0, std::memory_order_relaxed);
            unlink_(record);
            sessions_.erase(found);
            send_json(command.endpoint, result, {.session = command.session, .binding_update = BindingUpdate::clear, .close = true, .terminal = true});
            return;
        }
        if (record.pending) progress_(record);
        if (!record.pending && record.membership && record.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) record.membership.reset();
        if (record.pending) {
            fail("busy");
            return;
        }
        if (request.operation == Operation::create_room) {
            if (record.membership) {
                fail("already_in_room");
                return;
            }
            // Prepare the lease before registration; creation publishes a room independent of its caller.
            auto membership = std::make_shared<Membership>();
            bool directory_busy = false;
            const auto room = Machine::create_room(&directory_busy);
            if (!room) {
                fail(directory_busy ? "busy" : "room_capacity");
                return;
            }
            membership->session = record.session;
            membership->room_id = room->room_id;
            membership->room = room->room;
            record.membership = std::move(membership);
            schedule_(record);
            record.pending = command.request;
            record.completed.reset();
            record.queued = false;
            record.endpoint->touch(request.received_at);
        } else if (request.operation == Operation::join_room) {
            if (!command.selected_room) {
                fail("room_required");
                return;
            }
            const auto room = command.selected_room->room.lock();
            if (!room || !olroom::RoomContext::is_open_phase(room->get_state())) {
                fail("room_closed");
                return;
            }
            if (record.membership && record.membership->room.lock() != room) {
                fail("already_in_room");
                return;
            }
            if (!record.membership) {
                auto membership = std::make_shared<Membership>();
                membership->session = record.session;
                membership->room_id = command.selected_room->room_id;
                membership->room = command.selected_room->room;
                record.membership = std::move(membership);
            }
            schedule_(record);
            record.pending = command.request;
            record.completed.reset();
            record.queued = false;
        } else
            fail("invalid_operation");
    }

    inline void SessionService::finish_pending_(Record& record) noexcept {
        record.endpoint->room_ready.store(true, std::memory_order_relaxed);
        if (record.membership && record.membership->state.load(std::memory_order_relaxed) != MembershipState::joined) {
            record.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
            record.membership.reset();
        }
        record.pending.reset();
        record.completed.reset();
        record.queued = false;
    }

    inline void SessionService::progress_(Record& record) {
        if (!record.pending || !record.membership) return;
        const auto room = record.membership->room.lock();
        const auto phase = room ? room->get_state() : olroom::RoomContext::Phase::closed;
        // Acquire the terminal phase first: it publishes all completions from the worker's final drain.
        if (record.completed && record.completed->load(std::memory_order_acquire)) {
            finish_pending_(record);
            return;
        }
        // A paused producer can enqueue after the final drain. Only then does the coordinator owe the reply.
        if (record.queued && phase != olroom::RoomContext::Phase::closed && phase != olroom::RoomContext::Phase::failed) return;
        if (phase == olroom::RoomContext::Phase::starting && record.membership->state.load(std::memory_order_relaxed) == MembershipState::pending) return;
        if (!room || !olroom::RoomContext::is_open_phase(phase) || record.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) {
            record.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
            send_json(record.endpoint, make_response_json(*record.pending, "room_closed"), {.session = record.session, .finishes_entry = true});
            finish_pending_(record);
            return;
        }
        if (!record.completed) record.completed = std::make_shared<std::atomic<bool>>(false);
        auto command = std::make_shared<RoomRequest>();
        command->request = record.pending;
        command->session = record.session;
        command->endpoint = record.endpoint;
        command->membership = record.membership;
        command->completed = record.completed;
        // Creation, entry and recovery all reuse the lease's weak handle, including startup waits.
        record.queued = room->request_push(std::move(command));
    }

    inline bool SessionService::refresh_(Directory::iterator current, Clock::time_point now) noexcept {
        auto& record = current->second;
        if (!record.pending && record.membership && record.membership->state.load(std::memory_order_relaxed) == MembershipState::removed)
            record.membership.reset();
        const auto last_response = record.endpoint->last_response.load(std::memory_order_relaxed);
        const bool timed_out = clock_ticks(now) - last_response >= policy_.response_timeout.count();
        const bool connected = record.endpoint->connected.load(std::memory_order_relaxed);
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
            try {
                send_json(endpoint, game_def::Json{{"event", "session_expired"}}, {.session = session, .binding_update = BindingUpdate::clear, .close = true, .terminal = true});
            } catch (...) {
                // Notification is best-effort; allocation failure cannot undo revocation or erasure.
            }
            return false;
        }
        const bool previous_timeout = record.endpoint->heartbeat_expired.exchange(timed_out, std::memory_order_relaxed);
        if (timed_out != previous_timeout || connected != record.connected) {
            record.connected = connected;
            try {
                send_json(record.endpoint, game_def::Json{{"event", "connection_status"}, {"connected", connected}, {"timed_out", timed_out}}, {.session = record.session});
            } catch (...) {
                // Presence notification failure must not skip other sessions' expiry checks.
            }
        }
        return true;
    }

    inline void SessionService::scan_(Clock::time_point now) noexcept {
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

    inline void SessionService::poll(Clock::time_point now) noexcept {
        if (!accepting_.load(std::memory_order_acquire)) return;
        // Expiry wins over queued reconnects in this scan; a revoked identity cannot be resurrected.
        if (now >= next_scan_) scan_(now);
        std::shared_ptr<const ControlRequest> command;
        for (std::size_t count = 0; count < CONTROL_REQUESTS_PER_POLL && commands_.pop(command); ++count) {
            try {
                process_(*command, now);
            } catch (...) {
                if (command && command->request) {
                    try {
                        send_json(command->endpoint, make_response_json(*command->request, "resource_error"), {.session = command->session, .finishes_entry = is_room_entry(command->request->operation)});
                    } catch (...) {
                    }
                }
            }
        }
        for (auto count = std::min(pending_.size(), CONTROL_REQUESTS_PER_POLL); count > 0; --count) {
            auto& record = pending_.front();
            try {
                progress_(record);
            } catch (...) {
                // The same node remains available for a later retry without allocating.
            }
            if (record.pending)
                pending_.splice(pending_.end(), pending_, pending_.begin());
            else
                pending_.pop_front();
        }
    }

    inline void SessionService::cleanup() noexcept {
        accepting_.store(false, std::memory_order_relaxed);
        for (const auto& entry : sessions_)
            entry.second.session->connection_id.store(0, std::memory_order_relaxed);
        pending_.clear();
        sessions_.clear();
        std::shared_ptr<const ControlRequest> command;
        while (commands_.pop(command)) {
        }
    }
} // namespace game_net
