#pragma once
#include "endpoint.hpp"
#include "game_protocol.hpp"
namespace game_def {
    /** @brief Room request ownership shared by producers and its single consumer. */
    struct RoomRequest {
        std::shared_ptr<const Request> request;
        std::shared_ptr<SessionState> session;
        std::shared_ptr<Endpoint> endpoint;
        std::shared_ptr<Membership> membership;
        // Only the room worker releases this completion. The lifecycle loop acquires it on this exact request.
        mutable std::atomic<bool> completed{false};
    };

} // namespace game_def
