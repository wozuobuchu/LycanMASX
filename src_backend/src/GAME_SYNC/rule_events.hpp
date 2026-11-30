#pragma once
#include "../GAME_LOGIC/game_state.hpp"
#include <variant>

namespace game_sync {
    struct WindowOpened {
        game_logic::WindowId window;
        game_logic::Phase phase;
        std::uint16_t day, night;
        std::optional<game_logic::SeatId> speaker;
    };
    struct DeathAnnounced {
        game_logic::SeatId seat;
    };
    struct BallotsPublished {
        game_logic::VoteState vote;
    };
    struct Learned {
        game_logic::PlayerId owner;
        game_logic::Knowledge value;
    };
    struct CardRevealed {
        game_logic::SeatId seat;
        game_logic::RoleId role;
    };
    struct CardDealt {
        game_logic::PlayerId owner;
        game_logic::RoleId role;
    };
    // Wire keys in rule notifications reference immutable registry strings or literals.
    struct PublicSkillUsed {
        game_logic::WindowId window;
        std::string_view skill;
        game_logic::SeatId actor;
        game_logic::SeatTargets targets;
    };
    struct CrowVotesAdded {
        game_logic::WindowId window;
        std::uint16_t round;
        game_logic::SeatId target;
        unsigned extra_votes;
    };
    struct VoteResult {
        game_logic::WindowId window;
        game_logic::VoteKind kind;
        std::uint16_t round;
        std::string_view result;
        game_logic::SeatTargets seats;
    };
    struct BadgeChanged {
        game_logic::WindowId window;
        std::optional<game_logic::SeatId> previous, holder;
        std::string_view reason;
    };
    using RuleEvent = std::variant<WindowOpened, DeathAnnounced, BallotsPublished, Learned, CardRevealed, CardDealt, PublicSkillUsed, VoteResult, BadgeChanged, CrowVotesAdded>;
} // namespace game_sync
