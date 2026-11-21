#include "olroom_model_roomcontext.hpp"

#include <algorithm>

namespace olroom {
    using namespace game_def;

    void RoomContext::choose_host_() noexcept {
        // Prefer the first human in the current vector, otherwise the first bot. Swap removal
        // may change this choice; join order and the previous host have no special priority.
        const auto human = std::find_if(members_.begin(), members_.end(), [](const Member& member) { return !member.membership->session->user->is_bot(); });
        const auto previous = host_id_;
        host_id_ = members_.empty() ? 0 : (human != members_.end() ? human : members_.begin())->membership->session->user->user_id;
        if (host_id_ != previous) game_context_.notify("host_changed", host_id_);
        if (had_members_ && members_.empty()) request_close();
    }

    void RoomContext::remove_member_(std::size_t index, std::string_view reason, bool notify_game) noexcept {
        std::swap(members_[index], members_.back());
        auto member = std::move(members_.back());
        members_.pop_back();
        // Completion/output queues and terminal phase publication order this state update.
        member.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
        game_context_.notify(reason, member.membership->session->user->user_id);
        if (notify_game) game_context_.remove_members(std::array{member.membership->session->user->user_id}, game_sync::game_now());
        try {
            send_json(member.endpoint, Json{{"event", reason}, {"room_id", std::to_string(room_id_)}, {"user_id", std::to_string(member.membership->session->user->user_id)}}, {.session = member.membership->session, .membership = member.membership, .binding_update = BindingUpdate::clear});
        } catch (...) {
            // Notification allocation failure must not undo the already-published removal.
        }
    }

    void RoomContext::process_tick_() noexcept {
        // First entry permanently replaces the initial empty deadline with last-member closure.
        if (!had_members_ && Clock::now() >= initial_empty_deadline_) {
            request_close();
            return;
        }

        std::array<game_logic::PlayerId, MAX_PLAYERS> expired{};
        std::size_t expired_count = 0;
        for (std::size_t index = 0; index < members_.size();) {
            const auto& member = members_[index];
            if (member.membership->session->connection_id.load(std::memory_order_relaxed) == 0 || member.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) {
                expired[expired_count++] = member.membership->session->user->user_id;
                remove_member_(index, "member_left", false); // Revisit the swapped member.
            } else {
                game_context_.set_presence(member.membership->session->user->user_id, is_online(member.membership->session, member.endpoint));
                ++index;
            }
        }
        if (expired_count) game_context_.remove_members(std::span<const game_logic::PlayerId>{expired.data(), expired_count}, game_sync::game_now());
        // Request-driven membership changes are reflected in host selection on the next tick.
        choose_host_();
    }

    void RoomContext::process_request_(const std::shared_ptr<const game_def::RoomRequest>& request) noexcept {
        if (!request || !request->request) return;
        const auto& command = *request;

        // Publish completion on every exit so the coordinator can finish pending entry or recovery.
        struct Completion {
            const std::shared_ptr<std::atomic<bool>>& completed;
            ~Completion() {
                if (completed) completed->store(true, std::memory_order_release);
            }
        } completion{command.completed};

        if (!is_current(command.session, command.endpoint)) return;

        const auto& input = *command.request;

        auto fail = [&](std::string_view error) { send_json(command.endpoint, make_response_json(input, error), {.session = command.session, .finishes_entry = is_room_entry(input.operation)}); };
        try {
            const auto phase = get_state();
            if (!is_open_phase(phase)) {
                fail("room_closed");
                return;
            }
            const auto user_id = command.session->user->user_id;
            const auto permission = command.session->user->permission;
            // Host authority uses the tick-start selection; membership checks use the current members.
            const auto effective_permission = permission == RequestPermission::USER && host_id_ == user_id ? RequestPermission::HOST : permission;
            if (!permits(effective_permission, input.operation)) {
                fail("forbidden");
                return;
            }
            const auto found = std::find_if(members_.begin(), members_.end(), [user_id](const Member& member) { return member.membership->session->user->user_id == user_id; });
            const bool binding = is_room_entry(input.operation);
            const bool external_management = permission == RequestPermission::ADMIN && manages_selected_room(input);
            if (!binding && !external_management && (found == members_.end() || found->membership != command.membership || found->membership->state.load(std::memory_order_relaxed) != MembershipState::joined)) {
                fail("not_member");
                return;
            }
            auto result = make_response_json(input);
            // Dispatch only room operations; lookup and target selection belong to the caller.
            switch (input.operation) {
                case Operation::join_room:
                case Operation::create_room:
                case Operation::reconnect: {
                    // Existing leases can recover while running or full; only new entries consume seats.
                    if (!command.membership || command.membership->session != command.session || command.membership->room.lock().get() != this || command.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) {
                        fail("not_member");
                        return;
                    }
                    result["room_id"] = std::to_string(room_id_);
                    result["user_id"] = std::to_string(user_id);
                    auto calibration = std::make_shared<Calibration>();
                    if (found == members_.end()) {
                        if (members_.size() >= MAX_PLAYERS) {
                            fail("room_full");
                            return;
                        }
                        members_.push_back(Member{command.membership, command.endpoint, calibration});
                        const auto admitted = game_context_.add_member(user_id);
                        if (admitted.error != game_logic::CommandError::none) {
                            members_.pop_back();
                            command.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
                            fail(game_logic::command_error_name(admitted.error));
                            return;
                        }
                        had_members_ = true;
                        command.membership->state.store(MembershipState::joined, std::memory_order_relaxed);
                        game_context_.notify("member_joined", user_id);
                    } else {
                        if (found->membership != command.membership) {
                            fail("binding_conflict");
                            return;
                        }
                        found->endpoint = command.endpoint;
                        found->calibration = calibration;
                        game_context_.resume_reader(user_id);
                    }
                    game_context_.set_presence(user_id, is_online(command.session, command.endpoint));
                    command.endpoint->room_ready.store(true, std::memory_order_relaxed);
                    command.endpoint->touch(input.received_at);
                    send_json(command.endpoint, result, {.session = command.session, .membership = command.membership, .binding_update = BindingUpdate::bind, .finishes_entry = true, .calibration = std::move(calibration)});
                    return;
                }
                case Operation::room_snapshot:
                case Operation::sync_events:
                    if (const auto error = game_context_.request_view(user_id, command.endpoint->connection_id, input, result); !error.empty()) {
                        fail(error);
                        return;
                    }
                    break;
                case Operation::leave_room:
                    if (found != members_.end()) remove_member_(static_cast<std::size_t>(found - members_.begin()), "member_left");
                    break;
                case Operation::kick_member:
                case Operation::force_kick: {
                    // ADMIN must use force_kick to bypass the ordinary kick's idle restriction.
                    if (input.operation == Operation::kick_member && phase != Phase::idle) {
                        fail("room_running");
                        return;
                    }
                    const auto target = std::find_if(members_.begin(), members_.end(), [&input](const Member& member) { return member.membership->session->user->user_id == input.target_id; });
                    if (target == members_.end()) {
                        fail("not_member");
                        return;
                    }
                    remove_member_(static_cast<std::size_t>(target - members_.begin()), input.target_id == user_id ? "member_left" : "member_kicked");
                    break;
                }
                case Operation::close_room:
                    request_close();
                    break;
                case Operation::force_abort: {
                    // Abort is idempotent in idle and must never overwrite concurrent closure.
                    if (!game_context_.abort(game_logic::EndReason::administrator_abort)) {
                        fail("room_closed");
                        return;
                    }
                    break;
                }
                case Operation::game_request: {
                    const auto outcome = game_context_.process_request(room_id_, effective_permission, request, result);
                    if (outcome.error != game_logic::CommandError::none) {
                        result["ok"] = false;
                        result["error"] = game_logic::command_error_name(outcome.error);
                        // Field paths may contain client-supplied keys. Budget the complete encoded receipt.
                        if (outcome.error == game_logic::CommandError::invalid_template && result.contains("field") &&
                            result.dump().size() > MAX_MESSAGE_BYTES) result["field"] = "$";
                        send_json(command.endpoint, result, {.session = command.session});
                        return;
                    }
                    result["room_id"] = std::to_string(room_id_);
                    if (const auto identifiers = game_context_.identifiers()) {
                        result["game_id"] = std::to_string(identifiers->first);
                        result["window_id"] = std::to_string(identifiers->second);
                    }
                    break;
                }
                default:
                    fail("invalid_operation");
                    return;
            }

            command.endpoint->touch(input.received_at);
            send_json(command.endpoint, result, {.session = command.session});
        } catch (...) {
            if (command.membership && command.membership->state.load(std::memory_order_relaxed) == MembershipState::pending) command.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
            try {
                fail("resource_error");
            } catch (...) {
            }
        }
    }
} // namespace olroom
