#pragma once
#include "../GAME_LOGIC/game.hpp"
#include "../GAME_NET/game_protocol.hpp"
#include "../GAME_RT/olroom_class.hpp"
#include <utility>

namespace game_sync {
    struct KnowledgeCache;
    /** @brief Worker-local projection of committed match state into viewer-scoped wire values. */
    struct Projection {
        /** @brief Describe admission for a new member. @param room Coherent directory or preview sample. @param capacity Maximum room membership. @return Wire admission state. */
        static constexpr std::string_view join_state(const olroom::RoomSummary& room, std::size_t capacity) noexcept {
            if (room.member_count >= capacity) return "full";
            return !room.running() && room.seated_count < room.player_count ? "seatable" : "spectate_only";
        }
        /** @brief Build public match fields. @param game Match. @return Public state. */
        static game_def::Json room(const game_logic::Game& game);
        /** @brief Build only the participant's own state. @param game Match. @param actor Current playing seat. @param out Private snapshot to extend. @param cache Optional worker cache for streaming knowledge separately. */
        static void player(const game_logic::Game& game, game_logic::SeatId actor, game_def::Json& out, KnowledgeCache* cache = nullptr);
        /** @brief Encode committed events without leaking causes or intents. @param event Rule notification. @return Payload for the event's authorized audience. */
        static game_def::Json encode(const game_logic::RuleEvent& event);
        /** @brief Describe results. @param game Settled game. @return Reason and authorized reveals. */
        static game_def::Json outcome(const game_logic::Game& game);
    };
} // namespace game_sync
