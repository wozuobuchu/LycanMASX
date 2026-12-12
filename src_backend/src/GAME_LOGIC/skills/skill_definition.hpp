#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string_view>
#include <vector>

#include "../game_types.hpp"

namespace game_logic {
    struct Game;

    /** @brief How a capability becomes eligible; passive triggers cannot be requested by clients. */
    enum class SkillTrigger : std::uint8_t {
        active,                   // Requested by an eligible player.
        night_start,              // Triggered when night begins.
        dawn,                     // Triggered at dawn.
        before_vote,              // Triggered before a vote is resolved.
        after_vote,               // Triggered after a vote is resolved.
        before_elimination,       // Triggered before elimination is committed.
        after_elimination,        // Triggered after elimination is committed.
        investigated_or_poisoned, // The effective target was inspected or poisoned.
        exile_report,             // The previous exile is known and night-opening fear has resolved.
        self_destruction,         // The actor has committed an ordinary self-destruction.
        SIZE                      // Number of entries; not a valid value.
    };

    /** @brief Higher values resolve first within the same resolution stage. */
    using SkillPriority = std::int32_t;

    /** @brief When and how the acting skill instance spends its remaining uses. */
    enum class SkillCharge : std::uint8_t {
        on_effect,  // One use for a successful invocation.
        per_target, // One use per resolved target of a successful invocation.
        deferred,   // The approving response or absorbing shield spends the designated budget.
        SIZE
    };

    /** @brief Target shape; the match also checks role, window and live-target legality. */
    struct TargetPolicy {
        std::uint8_t min_targets = 0;
        std::uint8_t max_targets = 0;
        bool allow_self = false;
        bool allow_eliminated = false;
        bool allow_duplicates = false;
    };

    /** @brief Shared per-instance limits; null means unlimited, while zero disables use. */
    struct SkillParameters {
        TargetPolicy targets;
        // Initial use budget for each instance; runtime balance is stored in SkillState::remaining_uses.
        std::optional<std::uint16_t> max_uses_per_game;
        // Maximum uses of one instance within a single WindowId, not across all windows of a phase.
        std::optional<std::uint16_t> max_uses_per_window;
        // A successful use consumes the holder's originally selected seats.
        bool once_per_target = false;
        std::uint16_t first_night = 1;
        std::uint16_t target_cooldown_nights = 0;
    };

    /** @brief Server-created skill invocation; passive triggers are never supplied by clients. */
    struct SkillInvocation {
        SkillId skill_id = SkillId::invalid;
        std::weak_ptr<SkillState> skill;
        WindowId window_id{};
        Phase phase = Phase::preparation;
        std::uint16_t night = 0;
        SeatId actor{};
        SkillTrigger trigger = SkillTrigger::active;
        SeatTargets targets;
        SeatTargets selected_targets; // Original selections retained for private history and reports when effect targets change.
        std::optional<SkillId> selected_skill;
        DeathCause death_cause = DeathCause::none;
        SeatTargets helpers;
        Choice direction = Choice::none;
        // The originating effect may settle during a later public window.
        bool at_night = false;
        // A zero-vote mist attack has a team effect but no personal use.
        bool automatic_team_attack = false;
    };

    // A callback may complete locally or request one of the interactive effects below.
    // Only the owner loop can start a death batch or settle another callback.
    enum class SkillResult : std::uint8_t {
        failed,
        ineffective,
        applied,
        explode,
        carry_on_explosion,
        duel,
        shoot,
        patrol,
        retaliate_against_voters
    };

    /**
     * @brief Skill callback with owning arguments that remain valid throughout the call.
     * @param game Match kept alive for execution on its owning worker.
     * @param invocation Immutable server-validated invocation, independent of queue storage.
     * @param parameters Immutable effective parameters after applying the role/skill override.
     * @return Local outcome or a named effect to apply after the callback returns.
     * Empty callbacks or null arguments are unavailable; dispatch must validate them and handle exceptions.
     */
    using SkillHandler = std::function<SkillResult(std::shared_ptr<Game> game, std::shared_ptr<const SkillInvocation> invocation, std::shared_ptr<const SkillParameters> parameters)>;

    /**
     * @brief Shared skill definition registered at program startup.
     * Text must refer to immutable static storage with program lifetime.
     */
    struct SkillDefinition {
        SkillId id = SkillId::invalid;
        std::string_view key;
        std::string_view display_name;
        SkillPriority priority = 0;
        std::vector<SkillTrigger> triggers;
        std::vector<Phase> windows;
        std::shared_ptr<const SkillParameters> parameters;
        SkillHandler handler;
        SkillCharge charge = SkillCharge::on_effect;
    };

} // namespace game_logic
