#pragma once

#include <cstdint>
#include <optional>
#include <string_view>
#include <vector>

#include "../enum_tables.hpp"
#include "../game_types.hpp"

namespace game_logic {
    /** @brief Victory strategies; template-specific behavior must be supplied before activation. */
    enum class VictoryMode : std::uint8_t {
        unconfigured,                   // No victory policy has been chosen.
        eliminate_wolves_or_good_group, // Check wolf elimination or elimination of a configured good group.
        eliminate_opposing_faction,     // Require elimination of the opposing faction.
        template_specific,              // Use the template's dedicated victory conditions.
        SIZE                            // Number of entries; not a valid value.
    };
    /** @brief Witch self-save policy selected explicitly by a configuration. */
    enum class SelfSavePolicy : std::uint8_t {
        unconfigured,     // No self-save policy has been chosen.
        forbidden,        // The witch cannot save herself.
        first_night_only, // Self-save is permitted only on the first night.
        allowed,          // Self-save is permitted in eligible windows.
        SIZE              // Number of entries; not a valid value.
    };
    /** @brief Outcome when protection and antidote affect the same target. */
    enum class GuardSavePolicy : std::uint8_t {
        unconfigured, // No simultaneous-protection policy has been chosen.
        survive,      // Combined guard and antidote permit survival.
        die,          // Combined guard and antidote cause elimination.
        SIZE          // Number of entries; not a valid value.
    };
    /** @brief Effective ordinary explosions required to cancel a sheriff election. */
    enum class BadgeExplosionPolicy : std::uint8_t {
        unconfigured,
        single,
        double_explosion,
        SIZE
    };
    /** @brief Voting ties may use another window or end without an elimination. */
    enum class TiePolicy : std::uint8_t {
        unconfigured,      // No tie policy has been chosen.
        revote,            // Open a new vote among eligible tied candidates.
        no_elimination,    // End the tied vote without elimination.
        template_specific, // Use the template's dedicated tie rules.
        SIZE               // Number of entries; not a valid value.
    };
    /** @brief Timeout actions are rule decisions, not generated player reasoning. */
    enum class TimeoutAction : std::uint8_t {
        unconfigured,      // No timeout action has been chosen.
        pass,              // Decline the optional action.
        abstain,           // Submit an abstention.
        reject,            // Reject the pending decision.
        end_speech,        // End the current speaking turn.
        template_specific, // Use the template's dedicated timeout rule.
        SIZE               // Number of entries; not a valid value.
    };
    /** @brief Treatment of unavailable participants without replacing their identities. */
    enum class UnavailablePolicy : std::uint8_t {
        unconfigured,      // No unavailable-player policy has been chosen.
        use_timeouts,      // Keep the participant and apply ordinary timeouts.
        abort_match,       // Stop the match.
        template_specific, // Use the template's dedicated availability rules.
        eliminate_removed, // Permanent membership loss eliminates without death abilities.
        SIZE               // Number of entries; not a valid value.
    };

    /**
     * @brief Exact faction identity and broad affiliation; independent camps may coexist.
     * Text must refer to immutable static storage with program lifetime.
     */
    struct FactionDefinition {
        FactionId id = UNASSIGNED_FACTION;
        FactionKind kind = FactionKind::unassigned;
        std::string_view key;
    };

    /** @brief Duration and default action for one configured phase. */
    struct PhasePolicy {
        Phase phase = Phase::preparation;
        Duration duration{0};
        TimeoutAction timeout_action = TimeoutAction::unconfigured;
    };

    /** @brief Template-owned rules; unconfigured choices are not runnable defaults. */
    struct RuleDefinition {
        VictoryMode victory_mode = VictoryMode::unconfigured;
        SelfSavePolicy witch_self_save = SelfSavePolicy::unconfigured;
        GuardSavePolicy simultaneous_guard_save = GuardSavePolicy::unconfigured;
        BadgeExplosionPolicy sheriff_badge_explosion = BadgeExplosionPolicy::unconfigured;
        TiePolicy exile_tie = TiePolicy::unconfigured;
        TiePolicy sheriff_tie = TiePolicy::unconfigured;
        UnavailablePolicy unavailable_player = UnavailablePolicy::unconfigured;
        bool public_ballots = true;
        bool sheriff_enabled = false;
        bool reveal_eliminated_roles = false;
        bool ignore_initially_empty_victory_groups = true;
        // Integer half-votes avoid floating-point vote totals.
        std::uint16_t ordinary_vote_units = 2;
        std::uint16_t sheriff_vote_units = 3;
        // Populated with the other phase durations by the selected template.
        Duration sheriff_speech_duration{0};
        Duration self_destruct_last_words_duration{0};
        bool first_night_attacks = true;
        bool first_night_charm = true;
        bool fox_intercepts_victory = false;
        bool cooperative_refund_on_rejection = true;
        bool puffer_good_first = true;
        std::vector<NightStep> night_windows;
        std::vector<PhasePolicy> phases;
        std::vector<DeathCause> death_resolution_order;
    };

    /** @brief Direct lookups for a validated match. Preserve the template lists in their original order. */
    struct RuleIndex {
        EnumOrder<NightStep> night;
        EnumOrder<DeathCause> deaths;
        std::array<Duration, static_cast<std::size_t>(Phase::SIZE)> durations{};

        /** @brief Build once after validation so custom schedules keep their actual order and time limits. */
        explicit RuleIndex(const RuleDefinition& rules) : night(rules.night_windows), deaths(rules.death_resolution_order) {
            for (const auto& policy : rules.phases)
                durations.at(static_cast<std::size_t>(policy.phase)) = policy.duration;
        }
    };
} // namespace game_logic
