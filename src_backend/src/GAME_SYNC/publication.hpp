#pragma once
#include "room_feed.hpp"
namespace game_sync {
    /** @brief Publish one worker tick. Only accepted deliveries commit cursors. Failed construction is retried on the next tick.
     * @param room Stable worker-owned bindings. @param lobby Current seating. @param game Optional match.
     * @param feed Journal and reader state. @param now Worker observation time. */
    void publish(const olroom::RoomAccess& room, const olroom::Lobby& lobby, game_logic::Game* game, RoomFeed& feed, game_logic::TimePoint now) noexcept;
} // namespace game_sync
