#include "../GAME_RT/olroom.hpp"
#include "game_server.hpp"
#include "io_loop.hpp"
#include "session_service.hpp"

namespace game_net::io {
    using namespace game_def;
    void reject(const std::shared_ptr<UserConnection>& context, const Request& request, std::string_view error) noexcept {
        send_control(context->endpoint, {.session = context->session}, [&] { return response_bytes(request, {.error = error}); });
    }
    namespace {
        using State = std::shared_ptr<UserConnection>;
        using Input = std::shared_ptr<const Request>;
        void control(const State& context, const Input& request) {
            const auto op = request->operation;
            auto command = std::make_shared<ControlRequest>();
            command->request = request;
            command->endpoint = context->endpoint;
            command->session = context->session;
            if (op == Operation::register_user && request->admin && context->local_admin_registration)
                command->registration_permission = RequestPermission::ADMIN;
            command->selected_room = context->selected_room;
            if (op == Operation::join_room && context->session->user->permission != RequestPermission::ADMIN &&
                context->membership && context->membership->state.load(std::memory_order_relaxed) == MembershipState::joined)
                command->selected_room = olroom::RoomHandle{context->membership->room_id, context->membership->room};
            // On success only the consumer may report the operation's result.
            if (!SessionService::request_push(std::move(command)))
                reject(context, *request, "busy");
            else if (is_room_entry(op))
                context->entry_pending = true;
        }
        void directory(const State& context, const Input& request, IoLoopState& io) {
            io.published.read(io.rooms);
            const auto op = request->operation;
            if (op == Operation::list_rooms) {
                const auto& name = context->session->user->display_name;
                const auto result = room_list_response(io.rooms ? std::span{*io.rooms} : std::span<const olroom::RoomHandle>{}, request->request_id, {name.data(), name.size()});
                context->endpoint->touch(request->received_at);
                send_json(context->endpoint, result, {.session = context->session, .mode = DeliveryMode::required});
                return;
            }
            // Query only the periodic snapshot; selection neither joins nor changes membership.
            context->selected_room.reset();
            const auto& snapshot = io.rooms;
            if (snapshot) {
                const auto found = std::find_if(snapshot->begin(), snapshot->end(), [&](const auto& entry) { return entry.room_id == request->lookup_room_id; });
                if (found != snapshot->end()) {
                    const auto room = found->room.lock();
                    if (room && olroom::RoomContext::is_open_phase(room->get_state())) context->selected_room = *found;
                }
            }
            if (!context->selected_room) {
                reject(context, *request, "room_unavailable");
                return;
            }
            context->endpoint->touch(request->received_at);
            send_control(context->endpoint, {.session = context->session}, [&] { return response_bytes(*request, {.room_id = context->selected_room->room_id}); });
        }
        void submit_room(const State& context, const Input& request, bool admin, bool bound) {
            const auto op = request->operation;
            // Only explicit admin operations use the selected management target.
            if (!admin && required_permission(op) == RequestPermission::ADMIN) {
                reject(context, *request, "forbidden");
                return;
            }
            const bool manage = admin && manages_selected_room(*request);
            if (!manage && !bound) {
                reject(context, *request, context->selected_room ? "not_member" : "room_required");
                return;
            }
            if (manage && !context->selected_room) {
                reject(context, *request, "room_required");
                return;
            }
            const auto room = manage ? context->selected_room->room.lock() : context->membership->room.lock();
            if (!room || !olroom::GameThreadMachine::is_available() || !olroom::RoomContext::is_open_phase(room->get_state())) {
                reject(context, *request, "room_closed");
                return;
            }
            auto command = std::make_shared<RoomRequest>();
            command->request = request;
            command->endpoint = context->endpoint;
            command->session = context->session;
            if (bound && context->membership->room.lock() == room) command->membership = context->membership;
            if (!room->request_push(std::move(command))) reject(context, *request, "busy");
        }
    } // namespace
    void route_request(const State& context, const Input& request, IoLoopState& io) {
        const auto op = request->operation;
        if (context->entry_pending && op != Operation::logout) {
            reject(context, *request, "busy");
            return;
        }
        if (!context->session && !permits(RequestPermission::NONE, op)) {
            reject(context, *request, "unauthenticated");
            return;
        }
        const auto route = operation_spec(op)->route;
        if (route == Route::control) return control(context, request);
        if (!context->endpoint->room_ready.load(std::memory_order_relaxed)) {
            reject(context, *request, "busy");
            return;
        }
        const bool bound = context->membership && context->membership->state.load(std::memory_order_relaxed) == MembershipState::joined;
        const bool admin = context->session->user->permission == RequestPermission::ADMIN;
        if (bound && !admin && route == Route::directory) {
            reject(context, *request, "already_in_room");
            return;
        }
        if (route == Route::directory) return directory(context, request, io);
        submit_room(context, request, admin, bound);
    }
} // namespace game_net::io
