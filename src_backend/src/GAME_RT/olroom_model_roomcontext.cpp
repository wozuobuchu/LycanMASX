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
        send_control(member.endpoint, {.session = member.membership->session, .membership = member.membership, .binding_update = BindingUpdate::clear}, [&] {
            return R"({"event":)" + Json(reason).dump() + R"(,"room_id":")" + std::to_string(room_id_) + R"(","user_id":")" + std::to_string(member.membership->session->user->user_id) + R"("})";
        });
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

    struct RoomContext::Dispatch {
        RoomContext& room;
        const RoomRequest& command;
        const Request& input;
        RequestPermission permission;
        std::uint64_t user_id;
        std::vector<Member>::iterator found;
        Json& result;
        std::shared_ptr<Calibration> calibration{};

        using Error = std::string_view;
        Error bind() {
            // Existing leases can recover while running or full; only new entries consume seats.
            if (!command.membership || command.membership->session != command.session || command.membership->room.lock().get() != &room || command.membership->state.load(std::memory_order_relaxed) == MembershipState::removed) {
                return "not_member";
            }
            calibration = std::make_shared<Calibration>();
            if (found == room.members_.end()) {
                if (room.members_.size() >= MAX_PLAYERS) {
                    return "room_full";
                }
                room.members_.push_back(Member{command.membership, command.endpoint, calibration});
                const auto admitted = room.game_context_.add_member(user_id);
                if (admitted.error != game_logic::CommandError::none) {
                    room.members_.pop_back();
                    return game_logic::command_error_name(admitted.error);
                }
                room.had_members_ = true;
                command.membership->state.store(MembershipState::joined, std::memory_order_relaxed);
                room.game_context_.notify("member_joined", user_id);
            } else {
                if (found->membership != command.membership) {
                    return "binding_conflict";
                }
                found->endpoint = command.endpoint;
                found->calibration = calibration;
                room.game_context_.resume_reader(user_id);
            }
            room.game_context_.set_presence(user_id, is_online(command.session, command.endpoint));
            command.endpoint->room_ready.store(true, std::memory_order_relaxed);
            return {};
        }

        Error view() { return room.game_context_.request_view(user_id, command.endpoint->connection_id, input, result); }
        Error leave() {
            room.remove_member_(static_cast<std::size_t>(found - room.members_.begin()), "member_left");
            return {};
        }
        Error kick() {
            const auto target = std::find_if(room.members_.begin(), room.members_.end(), [this](const Member& member) { return member.membership->session->user->user_id == input.target_id; });
            if (target == room.members_.end()) return "not_member";
            room.remove_member_(static_cast<std::size_t>(target - room.members_.begin()), input.target_id == user_id ? "member_left" : "member_kicked");
            return {};
        }
        Error close() {
            room.request_close();
            return {};
        }
        Error abort() { return room.game_context_.abort(game_logic::EndReason::administrator_abort) ? Error{} : "room_closed"; }
        Error game() {
            const auto outcome = room.game_context_.process_request(permission, command, result);
            if (outcome.error != game_logic::CommandError::none) return game_logic::command_error_name(outcome.error);
            return {};
        }
        Error invalid() { return "invalid_operation"; }
        Error run() {
            using Handler = Error (Dispatch::*)();
            struct RouteEntry {
                Operation op;
                Handler handler;
            };
            static constexpr RouteEntry handlers[]{
                {Operation::register_user, &Dispatch::invalid},
                {Operation::reconnect, &Dispatch::bind},
                {Operation::logout, &Dispatch::invalid},
                {Operation::create_room, &Dispatch::bind},
                {Operation::join_room, &Dispatch::bind},
                {Operation::leave_room, &Dispatch::leave},
                {Operation::game_request, &Dispatch::game},
                {Operation::close_room, &Dispatch::close},
                {Operation::kick_member, &Dispatch::kick},
                {Operation::force_abort, &Dispatch::abort},
                {Operation::switch_room, &Dispatch::invalid},
                {Operation::room_snapshot, &Dispatch::view},
                {Operation::sync_events, &Dispatch::view},
                {Operation::list_rooms, &Dispatch::invalid},
            };
            static_assert(std::size(handlers) == static_cast<std::size_t>(Operation::invalid));
            static_assert([] {for(std::size_t i=0;i<std::size(handlers);++i) if(static_cast<std::size_t>(handlers[i].op)!=i||!handlers[i].handler)return false;return true; }());
            const auto index = static_cast<std::size_t>(input.operation);
            return index < std::size(handlers) ? (this->*handlers[index].handler)() : "invalid_operation";
        }
    };
    void RoomContext::process_request_(const std::shared_ptr<const game_def::RoomRequest>& request) noexcept {
        if (!request || !request->request) return;
        const auto& command = *request;

        // Publish completion on every exit so the coordinator can finish pending entry or recovery.
        struct Completion {
            const RoomRequest& command;
            ~Completion() {
                if (is_room_entry(command.request->operation)) command.completed.store(true, std::memory_order_release);
            }
        } completion{command};

        if (!is_current(command.session, command.endpoint)) return;

        const auto& input = *command.request;

        auto fail = [&](std::string_view error) noexcept {
            // A replaced lease that is still joined cannot fall back to an unbound lobby on this transport.
            if (error == "resource_error" && input.operation == Operation::reconnect && command.membership && command.membership->state.load(std::memory_order_relaxed) == MembershipState::joined) {
                command.endpoint->request_close();
                return;
            }
            send_control(command.endpoint, {.session = command.session, .finishes_entry = is_room_entry(input.operation)}, [&] { return response_bytes(input, {.error = error}); });
        };
        try {
            const auto phase = get_state();
            if (!is_open_phase(phase)) {
                // A recovery may be rejected inside the last admitted tick. Retire this exact lease
                // before the receipt permits another entry, even if the room's final drain runs later.
                if (is_room_entry(input.operation) && command.membership && command.membership->session == command.session &&
                    command.membership->room.lock().get() == this)
                    command.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
                fail("room_closed");
                return;
            }
            const auto user_id = command.session->user->user_id;
            const auto permission = command.session->user->permission;
            // Host authority uses the tick-start selection; membership checks use the current members.
            const auto effective_permission = game_def::effective_permission(*command.session->user, host_id_);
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
            if (phase != Phase::idle && !permits_while_running(effective_permission, input.operation)) {
                fail("room_running");
                return;
            }
            auto result = binding ? Json{} : make_response_json(input);
            Dispatch dispatch{*this, command, input, effective_permission, user_id, found, result};
            if (auto error = dispatch.run(); !error.empty()) {
                if (result.contains("field")) {
                    result["ok"] = false;
                    result["error"] = error;
                    if (result.dump().size() > MAX_MESSAGE_BYTES) result["field"] = "$";
                    send_json(command.endpoint, result, {.session = command.session, .mode = DeliveryMode::required});
                } else
                    fail(error);
                return;
            }
            command.endpoint->touch(input.received_at);
            if (binding) {
                send_control(command.endpoint, {.session = command.session, .membership = command.membership, .binding_update = BindingUpdate::bind, .finishes_entry = true, .calibration = std::move(dispatch.calibration)}, [&] {
                    return response_bytes(input, {.room_id = room_id_, .user_id = user_id});
                });
            } else {
                // The operation is committed. Failure to finish its receipt must never report a rejected action.
                send_control(command.endpoint, {.session = command.session}, [&] {
                    if (input.operation == Operation::game_request) {
                        result["room_id"] = std::to_string(room_id_);
                        if (const auto identifiers = game_context_.identifiers()) {
                            result["game_id"] = std::to_string(identifiers->first);
                            result["window_id"] = std::to_string(identifiers->second);
                        }
                    }
                    return result.dump();
                });
            }
        } catch (...) {
            // Only the coordinator that still owns this transaction can retire an uncommitted lease.
            fail("resource_error");
        }
    }
} // namespace olroom
