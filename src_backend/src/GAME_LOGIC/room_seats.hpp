#pragma once

#include <map>
#include <optional>
#include <vector>

#include "game_types.hpp"

namespace game_logic {
    /** @brief Room-owned seating data; session availability and authority remain in the room system. */
    struct RoomMemberSeat {
        PlayerId player_id{};
        // No position means spectating; playing positions are bounded by the current template.
        std::optional<SeatId> seat_id;
        // Applies only to a playing seat before the match starts; spectators remain unready.
        bool ready = false;
        Availability availability = Availability::present;
    };

    /**
     * @brief Worker-confined seating outside GameState, with no separate spectator capacity.
     * Playing capacity comes from the current template; existing room limits still apply to admission.
     */
    struct RoomSeatState {
        std::vector<RoomMemberSeat> members;
        // The only ordering authority; member vector indices never identify playing positions.
        std::map<SeatId, PlayerId> playing_seats;
    };
    using SeatMap = std::map<SeatId, PlayerId>;
} // namespace game_logic
