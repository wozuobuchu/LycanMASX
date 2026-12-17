#include "room_entry.hpp"
#include "../GAME_RT/olroom_model_roomcontext.hpp"
namespace game_net {
    using namespace game_def;
    RoomEntry::RoomEntry(std::shared_ptr<const Request> request, std::shared_ptr<Endpoint> endpoint, std::shared_ptr<Membership> member) {
        auto command = std::make_shared<RoomRequest>();
        command->request = std::move(request);
        command->endpoint = std::move(endpoint);
        command->session = member->session;
        command->membership = std::move(member);
        command_ = std::move(command);
    }
    bool RoomEntry::advance() noexcept {
        using Room = olroom::RoomContext;
        const auto& member = command_->membership;
        const auto room = member->room.lock();
        const auto state = room ? room->get_state() : Room::Phase::closed;
        if (phase_ == Phase::waiting_worker) {
            // An acquired terminal phase publishes the final drain. A delayed producer may have missed it.
            if (completed()) return true;
            if (state != Room::Phase::closed && state != Room::Phase::failed) return false;
        }
        const auto membership = member->state.load(std::memory_order_relaxed);
        if (phase_ == Phase::waiting_room && state == Room::Phase::starting && membership == MembershipState::pending) return false;
        if (!room || !Room::is_open_phase(state) || membership == MembershipState::removed) {
            member->state.store(MembershipState::removed, std::memory_order_relaxed);
            send_control(command_->endpoint, {.session = command_->session, .finishes_entry = true}, [&] { return response_bytes(*command_->request, {.error = "room_closed"}); });
            return true;
        }
        // Reuse the exact command while the bounded queue is full. Never wait or resolve the room through the directory.
        phase_ = room->request_push(command_) ? Phase::waiting_worker : Phase::waiting_capacity;
        return false;
    }
} // namespace game_net
