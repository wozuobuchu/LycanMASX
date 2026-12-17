#pragma once
#include "../GAME_DEF/def_user.hpp"
#include <atomic>
#include <memory>
namespace olroom {
    class RoomContext;
}
namespace game_def {
    enum class MembershipState : std::uint8_t { pending,
                                                joined,
                                                removed };
    /** @brief Shared identity lease; a zero connection generation means unassigned or revoked. */
    struct SessionState {
        std::shared_ptr<const User> user;
        // Queues publish immutable identity data; this scalar only selects the current connection.
        std::atomic<std::uint64_t> connection_id{0};
    };

    /** @brief One room membership, retained across transport loss without retaining the room itself. */
    struct Membership {
        std::shared_ptr<SessionState> session;
        std::uint64_t room_id = 0;
        std::weak_ptr<olroom::RoomContext> room;
        // Queues publish immutable lease data; completion/closed publishes worker updates.
        std::atomic<MembershipState> state{MembershipState::pending};
    };

} // namespace game_def
