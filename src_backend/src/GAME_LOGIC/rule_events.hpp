#pragma once
#include "game_state.hpp"
#include <variant>

namespace game_logic {
    struct WindowOpened {
        WindowId window;
        Phase phase;
        std::uint16_t day, night;
        std::optional<SeatId> speaker;
    };
    struct DeathAnnounced {
        SeatId seat;
    };
    struct BallotsPublished {
        VoteState vote;
    };
    struct Learned {
        PlayerId owner;
        Knowledge value;
    };
    struct CardRevealed {
        SeatId seat;
        RoleId role;
    };
    struct CardDealt {
        PlayerId owner;
        RoleId role;
    };
    // Wire keys in rule notifications reference immutable registry strings or literals.
    struct PublicSkillUsed {
        WindowId window;
        std::string_view skill;
        SeatId actor;
        SeatTargets targets;
    };
    struct CrowVotesAdded {
        WindowId window;
        std::uint16_t round;
        SeatId target;
        unsigned extra_votes;
    };
    struct VoteResult {
        WindowId window;
        VoteKind kind;
        std::uint16_t round;
        std::string_view result;
        SeatTargets seats;
    };
    struct BadgeChanged {
        WindowId window;
        std::optional<SeatId> previous, holder;
        std::string_view reason;
    };
    using RuleEvent = std::variant<WindowOpened, DeathAnnounced, BallotsPublished, Learned, CardRevealed, CardDealt, PublicSkillUsed, VoteResult, BadgeChanged, CrowVotesAdded>;
    /** @brief Return the sole authorized viewer or an empty value for a public event.
     * Every new event must explicitly choose its audience. */
    inline std::optional<PlayerId> event_owner(const RuleEvent& event) noexcept {
        struct Audience {
            std::optional<PlayerId> operator()(const Learned& value) const noexcept { return value.owner; }
            std::optional<PlayerId> operator()(const CardDealt& value) const noexcept { return value.owner; }
            std::optional<PlayerId> operator()(const WindowOpened&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const DeathAnnounced&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const BallotsPublished&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const CardRevealed&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const PublicSkillUsed&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const VoteResult&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const BadgeChanged&) const noexcept { return {}; }
            std::optional<PlayerId> operator()(const CrowVotesAdded&) const noexcept { return {}; }
        };
        return std::visit(Audience{}, event);
    }
} // namespace game_logic
