#include "connection.hpp"
namespace game_def {
    bool UserConnection::take_automatic(Delivery& delivery) noexcept {
        ordinary_groups = 0;
        if (!calibration || !membership || !is_current(session, endpoint) ||
            membership->state.load(std::memory_order_relaxed) != MembershipState::joined) return false;
        if (prefer_timing && calibration->latest.read(delivery)) {
            prefer_timing = false;
            return true;
        }
        if (calibration->snapshot.read(delivery)) {
            prefer_timing = true;
            return true;
        }
        return calibration->latest.read(delivery);
    }

    bool UserConnection::apply(const Delivery& delivery) noexcept {
        if (!delivery.terminal && delivery.session && !is_current(delivery.session, endpoint)) {
            if (delivery.calibration) delivery.calibration->close();
            return false;
        }
        if (delivery.scoped && (!delivery.membership || membership != delivery.membership ||
                                delivery.membership->state.load(std::memory_order_relaxed) != MembershipState::joined)) return false;
        if (delivery.binding_update == BindingUpdate::clear && delivery.membership && membership != delivery.membership) return false;
        if (delivery.finishes_entry) {
            entry_pending = false;
            // A failed restore returns to the lobby as soon as this loop consumes the reply, even before the next directory poll.
            if (delivery.session) endpoint->room_ready.store(true, std::memory_order_relaxed);
        }
        if (delivery.session && !delivery.terminal) session = delivery.session;
        // A successful bind can already have a matching clear behind it. Track receipt order even then.
        // Authorization of scoped output and room requests still requires a live joined membership.
        if (delivery.binding_update == BindingUpdate::bind && delivery.membership) {
            if (calibration && calibration != delivery.calibration) calibration->close();
            membership = delivery.membership;
            calibration = delivery.calibration;
            if (session->user->permission == RequestPermission::ADMIN)
                selected_room = olroom::RoomHandle{delivery.membership->room_id, delivery.membership->room};
            else
                selected_room.reset(); // A later lobby entry needs a fresh selection.
        } else if (delivery.binding_update == BindingUpdate::clear) {
            if (calibration) calibration->close();
            membership.reset();
            calibration.reset();
        }
        return true;
    }
    void UserConnection::disconnect() noexcept {
        if (!endpoint) return;
        if (!shutdown_started) shutdown_started = Clock::now();
        endpoint->connected.store(false, std::memory_order_relaxed);
        endpoint->expire_authentication(Clock::time_point::max());
        endpoint->close_outbox();
        output = {};
        if (calibration) calibration->close();
        calibration.reset();
        membership.reset();
        session.reset();
        selected_room.reset();
        entry_pending = false;
    }
} // namespace game_def
