#pragma once

#include "../game_types.hpp"
#include <source_location>

namespace game_logic {
    // A step is work for the owner worker. Only Phase and WindowId are visible on the wire.
    enum class FlowStep : std::uint8_t {
        initialize,
        command,
        departure,
        close_window,
        begin_night,
        close_night_step,
        finish_collaborations,
        resolve_night,
        begin_election,
        finish_election,
        begin_day,
        begin_day_speech,
        next_speech,
        resume_speech,
        finish_vote,
        end_day,
        finish_alchemy,
        finish_choice,
        resolve_skill,
        apply_follow_up_effect,
        finish_skill,
        resolve_deaths,
        wait_for_input,
        SIZE
    };

    enum class FailureKind : std::uint8_t {
        allocation,
        invalid_state,
        skill_callback,
        configuration,
        progression,
        SIZE
    };

    /** @brief Last internal fault, captured before abort clears the phase. Never sent to clients. */
    struct GameFailure {
        GameId game_id{};
        WindowId window{};
        Phase phase{};
        FlowStep step{};
        FailureKind kind{};
        std::source_location location;
        std::optional<SeatId> actor;
        SkillId skill = SkillId::invalid;
    };

    // Carry the failure site through the noexcept boundary without allocating a diagnostic string.
    struct RuleFailure {
        FailureKind kind;
        std::source_location location;
        explicit RuleFailure(FailureKind reason, std::source_location site = std::source_location::current()) noexcept
            : kind(reason), location(site) {}
    };
} // namespace game_logic
