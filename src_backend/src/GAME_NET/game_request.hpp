#pragma once

#include "../GAME_LOGIC/game.hpp"
#include "game_protocol.hpp"

namespace game_net {
    struct Sit {
        game_logic::SeatId seat;
    };
    struct Spectate {};
    struct SetReady {
        bool ready;
    };
    struct Start {
        std::optional<game_logic::RoleId> locked_role;
        std::optional<std::uint64_t> observed_version;
    };
    struct GetTemplate {
        std::optional<game_logic::TemplateId> preset;
    };
    struct Catalog {};
    struct ApplyTemplate {
        std::shared_ptr<const game_logic::GameDefinition> definition;
    };
    struct SpectatorChat {
        std::string_view text;
    };
    using GameRequest = std::variant<game_logic::CommandError, Sit, Spectate, SetReady, Start, Catalog, GetTemplate, ApplyTemplate, SpectatorChat, game_logic::GameChatCommand, game_logic::PlayerCommand>;
    // Trusted worker inputs needed to preserve permission and validation error precedence.
    struct RequestContext {
        game_logic::PlayerId actor;
        game_def::RequestPermission permission;
        game_logic::TimePoint received_at;
        bool running;
        bool has_game;
    };
    /** @brief Decode an authorized game_request without mutating the match.
     * @param data JSON object borrowed for this request only. @param context Trusted caller and timing.
     * @param receipt Template validation details. @return Typed request borrowing data, or the first error. */
    GameRequest decode_action(const game_def::Json& data, const RequestContext& context, game_def::Json& receipt);
} // namespace game_net
