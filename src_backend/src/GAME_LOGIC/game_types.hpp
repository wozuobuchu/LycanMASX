#pragma once

#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string_view>
#include <variant>

#include "role_ids.hpp"
#include "skill_ids.hpp"

namespace game_logic {
    struct SkillState;

    inline constexpr std::uint16_t MAX_GAME_ROUNDS = 16;
    inline constexpr std::size_t MIN_PLAYERS = 4;
    // Storage bound matching the existing room limit, not the active template's playing capacity.
    inline constexpr std::size_t MAX_PLAYERS = 16;

    /** @brief Opaque identity copied by the room adapter; no attribute bits are interpreted here. */
    using PlayerId = std::uint64_t;
    /** @brief Identifies a match independently of its room and subsequent matches. */
    using GameId = std::uint64_t;
    /** @brief Fixed zero-based playing position in [0, player_count); absence uses optional. */
    using SeatId = std::uint8_t;
    /** @brief Identifies an actionable window, including repeated votes within one phase. */
    using WindowId = std::uint64_t;
    /** @brief Identifies a pending choice or collaborative response within one match. */
    using DecisionId = std::uint64_t;
    /** @brief Identifies a faction; independent factions receive distinct IDs, not one shared camp. */
    using FactionId = std::uint16_t;
    inline constexpr FactionId UNASSIGNED_FACTION = 0;
    inline constexpr FactionId GOOD_FACTION = 1;
    inline constexpr FactionId WOLF_FACTION = 2;
    inline constexpr FactionId FOX_FACTION = 3;

    using Clock = std::chrono::steady_clock;
    using TimePoint = Clock::time_point;
    using Duration = std::chrono::milliseconds;

    /** @brief Fixed collection slots compiled from the initial template, including potential gifts. */
    enum class NightStep : std::uint8_t {
        guard,        // Guard, light shelter and secret-body selections.
        wolves,       // Collect the ordinary team attack.
        seer,         // Identity and alignment inspections.
        witch,        // Potion submissions. Existing identifiers retain their values.
        fear,         // Preemptive fear and fox disruption.
        devour,       // Temporary native-ability borrowing.
        exchange,     // Exchange effect destinations.
        redirect,     // Install caster reflection.
        modifiers,    // Resolve amplification and weakening.
        idol,         // First-night personal victory allegiance.
        copy,         // Select a once-per-match mimic target.
        grant,        // Merchant ability grants.
        transfer,     // Transfer an existing wolf-king claw.
        dream,        // Mandatory dream-weaver selection.
        bindings,     // Charm, fate bindings and servant marks.
        extra_attack, // Unlocked or granted additional attacks.
        hunt,         // Demon-hunter actions.
        mist,         // Restrict ordinary attack candidates.
        SIZE          // Not a collection slot.
    };

    /** @brief Match lifecycle, separate from room lifecycle and the current action phase. */
    enum class GameStatus : std::uint8_t {
        preparing, // Configuration and participants are being prepared.
        running,   // The match is accepting phase-specific actions.
        finished,  // Normal victory resolution has completed.
        aborted,   // The match stopped without a normal victory.
        SIZE       // Number of entries; not a valid value.
    };
    /** @brief Rule phases; a window ID distinguishes repeated occurrences. */
    enum class Phase : std::uint8_t {
        preparation,      // Select configuration and wait for playing seats.
        dealing,          // Assign the configured character cards.
        night_actions,    // Collect eligible night actions.
        night_resolution, // Resolve collected night effects.
        sheriff_signup,   // Accept sheriff candidacies and withdrawals.
        sheriff_speech,   // Run candidate speaking turns.
        sheriff_vote,     // Collect votes for the sheriff.
        dawn,             // Process the transition from night to day.
        day_speech,       // Run ordinary daytime speaking turns.
        exile_vote,       // Collect the initial exile vote.
        tie_speech,       // Run speeches for tied candidates.
        tie_vote,         // Collect the tie-breaking vote.
        death_skill,      // Offer eligible elimination-triggered abilities.
        last_words,       // Run permitted last-word windows.
        badge_transfer,   // Transfer or discard the sheriff badge.
        finished,         // No further gameplay phases remain.
        speech_order,     // The sheriff chooses the direction of ordinary speeches.
        collaboration,    // Collect answers to active collaboration invitations.
        before_exile,     // Prince decision before applying an exile vote.
        after_vote,       // Pufferfish response to a completed vote.
        alchemy,          // Alchemist rescue before publishing night deaths.
        SIZE              // Number of entries; not a valid value.
    };
    /** @brief Coarse faction affiliation; exact faction identity remains separate. */
    enum class FactionKind : std::uint8_t {
        unassigned,  // Affiliation has not been configured.
        good,        // Good-aligned faction.
        werewolf,    // Werewolf-aligned faction.
        independent, // Independent faction with its own identity and victory rules.
        SIZE         // Number of entries; not a valid value.
    };
    /** @brief Category counted by the chosen victory policy, independent of current allegiance. */
    enum class VictoryGroup : std::uint8_t {
        none,        // Not counted in a victory category.
        villager,    // Counted as an ordinary villager.
        deity,       // Counted as a deity.
        werewolf,    // Counted as a werewolf.
        independent, // Counted under independent victory rules.
        SIZE         // Number of entries; not a valid value.
    };
    /** @brief Delayed elimination and pending death skills remain distinct from terminal elimination. */
    enum class LifeState : std::uint8_t {
        alive,               // Alive without a pending elimination.
        delayed_elimination, // Elimination is deferred to a later rule point.
        pending_elimination, // Elimination resolution is in progress.
        eliminated,          // Eliminated from ordinary play.
        SIZE                 // Number of entries; not a valid value.
    };
    /** @brief Player availability reported by the room, without exposing transports. */
    enum class Availability : std::uint8_t {
        present,      // The room reports the participant as present.
        disconnected, // Connection is lost while membership is retained.
        removed,      // The room membership is no longer valid.
        SIZE          // Number of entries; not a valid value.
    };
    /** @brief Cause retained for death-skill eligibility and chained resolution. */
    enum class DeathCause : std::uint8_t {
        none,                 // No elimination cause is recorded.
        wolf_attack,          // Eliminated by a wolf attack.
        poison,               // Eliminated by poison.
        exile,                // Eliminated by a vote.
        shot,                 // Eliminated by a shooting ability.
        self_destruct,        // Eliminated by self-destruction.
        duel,                 // Eliminated by a duel.
        hunt,                 // Eliminated by a night hunt.
        dream,                // Eliminated through a dream effect.
        charm,                // Eliminated through charm.
        linked_fate,          // Eliminated through a linked player's fate.
        retaliation,          // Eliminated by retaliation.
        inspection,           // Eliminated by an inspection effect.
        sacrifice,            // Eliminated by a sacrifice effect.
        curse,                // Eliminated by a curse.
        template_specific,    // Cause requires template-specific interpretation.
        departure,            // Membership was permanently lost; no death ability is granted.
        self_destruct_attack, // Carried away by a white wolf king, independently of its own death.
        awakened_attack,      // Protection-piercing raven attack.
        backlash,             // Merchant or devouring backlash.
        conflict,             // Amplification/weakening collision.
        servant,              // An expired night-servant mark.
        delayed,              // A deferred elimination became due.
        replacement,          // Awakened beauty transferred a lethal effect.
        patrol,               // Awakened hunter directional attack.
        SIZE                  // Number of entries; not a valid value.
    };
    /** @brief Shared choice vocabulary; each pending decision defines its allowed answers. */
    enum class Choice : std::uint8_t {
        none,             // No answer has been selected.
        accept,           // Accept the proposed action.
        reject,           // Reject the proposed action.
        abstain,          // Explicitly abstain from the decision.
        clockwise,        // Choose clockwise seat order.
        counterclockwise, // Choose counterclockwise seat order.
        SIZE              // Number of entries; not a valid value.
    };
    /** @brief Validation and execution results shared by lobby and match commands. */
    enum class CommandError : std::uint8_t {
        none,                // The command completed successfully.
        invalid_command,     // Command shape or contents are invalid.
        invalid_template,    // Template configuration is invalid.
        unsupported_rule,    // A required rule is not implemented.
        not_participant,     // The actor is not a participant in this match.
        spectator_forbidden, // A spectator attempted a gameplay action.
        wrong_game,          // The command targets a different match.
        stale_window,        // The action window is no longer current.
        wrong_phase,         // The action is unavailable in this phase.
        invalid_target,      // A target violates the action's constraints.
        skill_unavailable,   // The actor cannot currently use this skill.
        resource_exhausted,  // Required skill resources are depleted.
        duplicate_action,    // This action has already been submitted.
        deadline_passed,     // The applicable deadline has elapsed.
        game_not_running,    // The match is not accepting gameplay actions.
        resource_error,      // A required runtime resource could not be obtained.
        forbidden,           // The actor lacks authority for this operation or chat audience.
        not_member,          // The actor has no current room membership.
        seat_occupied,       // Another member owns the requested playing position.
        not_ready,           // Playing seats are incomplete, unready, or unavailable.
        game_running,        // Lobby changes are forbidden during a match.
        room_full,           // The existing total room membership limit was reached.
        room_closed,         // Concurrent closure prevents further room gameplay operations.
        ambiguous_skill,     // More than one source matches the requested capability.
        message_too_large,   // Chat content exceeds its bounded wire budget.
        role_not_in_deck,    // The selected role is absent from the applied deck.
        stale_configuration, // The locked card belongs to an earlier lobby configuration.
        SIZE                 // Number of entries; not a valid value.
    };

    /** @brief Ordered bounded target storage; only the first count entries are meaningful. */
    struct SeatTargets {
        std::array<SeatId, MAX_PLAYERS> seats{};
        std::uint8_t count = 0;
        /** @brief Remember a distinct seat from the validated board. @param seat Zero-based board seat. */
        constexpr void remember(SeatId seat) noexcept {
            if (count < seats.size() && seat < MAX_PLAYERS && !contains(seat)) seats[count++] = seat;
        }
        /** @brief Check the active target prefix. @param seat Candidate seat. @return Whether it occurs. */
        constexpr bool contains(SeatId seat) const noexcept {
            for (std::size_t i = 0; i < count; ++i)
                if (seats[i] == seat) return true;
            return false;
        }
    };

    /** @brief Ability provenance, independent of the current character and alignment. */
    enum class SkillOrigin : std::uint8_t {
        role,              // Native character ability.
        granted,           // Permanent gift from another participant.
        copied,            // Independent mimicked ability.
        template_specific, // Ability supplied by match rules.
        borrowed,          // Temporary ability whose resources return to its owner.
        SIZE               // Not a valid origin.
    };
    /** @brief Internal skill request; the server resolves the weak handle, never the client. */
    struct UseSkill {
        std::weak_ptr<SkillState> skill;
        SkillId skill_id = SkillId::invalid;
        SeatTargets targets;
        // Used only when the ability requires selecting a skill to grant or acquire.
        std::optional<SkillId> selected_skill{};
        SeatTargets helpers{};
        Choice direction = Choice::none;
        std::optional<std::uint64_t> instance_id{};
    };
    /** @brief A null target is an explicit abstention, not a missing submission. */
    struct CastVote {
        std::optional<SeatId> target;
    };
    /** @brief End the actor's current speaking window. */
    struct EndSpeech {};
    /** @brief Explicitly decline an optional action in the current window. */
    struct PassAction {};
    /** @brief Join or withdraw from the current sheriff election. */
    struct SheriffCandidacy {
        bool standing = false;
    };
    /** @brief Answer a server-created decision, such as a poison collaboration request. */
    struct DecisionResponse {
        DecisionId decision_id{};
        Choice choice = Choice::none;
        SeatTargets targets;
    };

    using PlayerAction = std::variant<std::monostate, UseSkill, CastVote, EndSpeech, PassAction, SheriffCandidacy, DecisionResponse>;

    /** @brief Internal command data; the adapter supplies the actor and server arrival time. */
    struct PlayerCommand {
        GameId game_id{};
        WindowId window_id{};
        PlayerId actor{};
        // Scoped to this game and actor; zero is not an absence sentinel.
        std::uint64_t sequence = 0;
        TimePoint received_at{};
        PlayerAction action;
    };

    /** @brief Internal command outcome; not a network response or a game event. */
    struct CommandResult {
        // A default result must not imply that an unprocessed command succeeded.
        CommandError error = CommandError::invalid_command;
        bool state_changed = false;
        // Only an accepted ordinary pack vote or its explicit abstention changes teammates' views.
        bool wolf_vote_changed = false;
    };

    /** @brief Get a stable receipt error key. @param error Internal result. @return Empty for success, otherwise a static key. */
    std::string_view command_error_name(CommandError error) noexcept;
} // namespace game_logic
