#pragma once
#include "../GAME_RT/lobby.hpp"
#include "room_feed.hpp"
namespace game_sync {
    /** @brief Borrow one immutable worker tick, sharing the start check across all recipients. */
    struct RoomSnapshot {
        const olroom::RoomAccess& room;
        const olroom::Lobby& lobby;
        const game_logic::Game* game;
        const RoomFeed& feed;
        olroom::StartRequirements start;
        /** @brief Build the room state shared by every viewer. */
        game_def::Json shared() const;
        /** @brief Extend only this reader's own cached knowledge and authorized state. */
        game_def::Json personal(const game_def::User& user, Reader& reader) const;
    };
} // namespace game_sync
