#pragma once

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string_view>
#include <variant>
#include <vector>

#include "game_types.hpp"

namespace game_logic {
    /** @brief Election type, independent of tie rounds or restarted voting windows. */
    enum class VoteKind : std::uint8_t {
        sheriff, // Elect a sheriff.
        exile,   // Choose a player for exile.
        SIZE     // Number of entries; not a valid value.
    };
    /** @brief Tracks whether a ballot is pending, counts as an abstention, or names a target. */
    enum class VoteSubmission : std::uint8_t {
        pending,   // No vote has been submitted.
        abstained, // Explicit abstention or a ballot invalidated by a departure.
        cast,      // A vote for a target was submitted.
        SIZE       // Number of entries; not a valid value.
    };
    /** @brief Why the match stopped; aborts are not normal victories. */
    enum class EndReason : std::uint8_t {
        victory,             // A configured victory condition was met.
        administrator_abort, // An authorized administrator aborted the match.
        room_closed,         // The containing room closed.
        no_participants,     // No valid playing members remain.
        resource_failure,    // The match stopped because of a resource failure.
        round_limit_draw,    // The last allowed day ended without a winner.
        SIZE                 // Number of entries; not a valid value.
    };

    /** @brief Original seats selected by one holder of one skill. */
    struct SkillSelectionHistory {
        SeatTargets previous_targets;
        std::optional<std::uint16_t> last_selected_night;
        SeatTargets used_targets;
        SeatTargets used_helpers;
        // Night numbers start at one. Failed effects leave the last success for each seat intact.
        std::array<std::uint16_t, MAX_PLAYERS> last_successful_night{};

        /** @brief Record an attempt before exchange or reflection, even if the effect later fails.
         * @param selected Original submitted seats. @param night Round beginning with this night. */
        constexpr void record_selection(const SeatTargets& selected, std::uint16_t night) noexcept {
            previous_targets = selected;
            last_selected_night = night;
        }

        /** @brief Check this instance's history independently of shared merchant restrictions.
         * @param seat Validated original seat. @param night Round beginning with this night.
         * @param cooldown Number of subsequent rounds excluded. @param unique Whether selection consumes lifetime eligibility.
         * @return False if this instance has already consumed the seat or its cooldown is active. */
        constexpr bool allows(SeatId seat, std::uint16_t night, std::uint16_t cooldown, bool unique) const noexcept {
            if (unique && used_targets.contains(seat)) return false;
            const auto last = last_successful_night[seat];
            return !cooldown || !last || night - last > cooldown;
        }

        /**
         * @brief Record a successful selection for this holder.
         * @param seat Original, validated seat.
         * @param night Night number of the successful action.
         * @param once_per_target Whether this selection also consumes lifetime eligibility.
         */
        constexpr void record_success(SeatId seat, std::uint16_t night, bool once_per_target) noexcept {
            last_successful_night[seat] = night;
            if (once_per_target) used_targets.remember(seat);
        }
    };

    /** @brief Resources for one skill object; distinct objects may have the same skill ID. */
    struct SkillState {
        std::uint64_t instance_id{}; // Internal settlement order.
        std::uint64_t wire_id{};
        std::optional<WindowId> acquired_in_window;
        RoleId origin_role = RoleId::invalid;
        SkillId skill_id = SkillId::invalid;
        SkillOrigin origin = SkillOrigin::role;
        std::optional<SeatId> granted_by;
        bool anonymous_source = false;
        // A borrowed native seer retains its original restriction. Gifts and copies do not inherit it.
        bool native_unique_targets = false;
        /** @brief Check lifetime target consumption for this particular binding. */
        bool once_per_target() const { return native_unique_targets || skill_definition(skill_id).once_per_target; }
        // Runtime balance initialized from effective max_uses_per_game; null means unlimited.
        std::optional<std::uint16_t> remaining_uses;
        // Uses consumed in last_used_window, checked against effective max_uses_per_window.
        std::uint16_t uses_in_window = 0;
        std::optional<WindowId> last_used_window;
        std::optional<std::uint16_t> last_used_night;
        SeatTargets previous_effect_targets;
        SkillSelectionHistory selections;
        // Whether this skill entry is currently suppressed.
        bool suppressed = false;
        std::optional<std::uint32_t> disabled_from_night;
        bool effect_spent = false; // One-shot triggered effects are independent of repeated target selection.
        bool enhanced = false;     // Copied guard blocks poison; copied inspections never gain faction victory.
        std::optional<std::uint16_t> enabled_from_night;
        std::optional<std::uint16_t> expires_after_night;
        // Borrowed instances return their resource/history state through this internal weak link.
        std::weak_ptr<SkillState> borrowed_from;

        /** @brief Get the source seat visible to the holder. @return The disclosed seat, or empty for anonymous or absent sources. */
        constexpr std::optional<SeatId> visible_source_seat() const noexcept {
            return anonymous_source ? std::nullopt : granted_by;
        }

        /** @brief Check the first usable window for an inherited skill. @param window_id Window being evaluated. @return True once the acquisition window has closed, or for a skill with no such restriction. */
        constexpr bool available_in_window(WindowId window_id) const noexcept {
            return !acquired_in_window || *acquired_in_window < window_id;
        }
    };

    struct InspectionReport {
        SeatId target{};
        std::optional<RoleId> observed_role;
        std::optional<FactionId> observed_faction;
        std::optional<SeatId> paired_target{}; // A joint result never discloses either individual alignment.
        std::optional<bool> contains_wolf{};
    };

    struct WitchWounds {
        SeatTargets targets; // The exact opening disclosure, including an empty or amplified attack.
    };
    struct PrivateSkillUse {
        std::string_view skill; // Immutable wire key from the skill definition.
        std::uint64_t wire_id;
        SkillOrigin origin;
        std::optional<SeatId> granted_by;
        SeatTargets selected_targets;
        SeatTargets helpers;
        std::string_view selected_skill;
        Choice direction;
        bool automatic = false;
    };
    struct PrivateDecisionChoice {
        Phase phase;
        // A deadline has no submitted answer. Keep it distinct from an explicit rejection.
        DecisionResponse response;
        std::string_view skill{};
        std::uint64_t wire_id{};
        std::optional<SeatId> target{};
        SeatTargets helpers{};
    };
    struct CooperativePoisonResult {
        SeatId selected_target;
        bool approved;
    };
    struct SkillReceived {
        std::string_view skill;
        std::uint64_t wire_id;
    };
    struct SkillAcquired {
        std::string_view skill;
        std::uint64_t wire_id;
        SkillOrigin origin;
        std::optional<SeatId> visible_source;
        bool temporary;
    };
    struct SkillTriggered {
        std::string_view skill;
        std::uint64_t wire_id;
    };
    struct TeamVoteAcquired {
        bool lost_skills;
    };
    struct Inheritance {
        SeatId selected_idol;
        RoleId role;
        FactionId faction;
    };
    struct AlchemyWound {
        std::optional<SeatId> target;
    };
    struct DreamActivity {
        SeatId selected_target;
        bool acted;
    };
    struct Converted {};
    using PrivateReport = std::variant<InspectionReport, WitchWounds, PrivateSkillUse, CooperativePoisonResult, SkillReceived, DreamActivity, Converted, PrivateDecisionChoice, SkillAcquired, SkillTriggered, TeamVoteAcquired, Inheritance, AlchemyWound>;
    struct Knowledge {
        WindowId learned_in;
        std::uint16_t day, night;
        PrivateReport report;
    };

    /**
     * @brief One match participant, retained after elimination or room departure.
     * Seat assignments are maintained by an external map.
     */
    struct PlayerState {
        PlayerId player_id{};
        RoleId dealt_role = RoleId::invalid;
        RoleId current_role = RoleId::invalid;
        FactionId faction = UNASSIGNED_FACTION;
        VictoryGroup victory_group = VictoryGroup::none;
        LifeState life = LifeState::alive;
        Availability availability = Availability::present;
        bool death_announced = false;
        bool role_revealed = false;
        bool can_vote = true;
        bool can_speak = true;
        RoleId observed_role = RoleId::invalid;
        FactionId winning_faction = UNASSIGNED_FACTION;
        SeatTargets known_wolves;
        // Conversion changes allegiance immediately. The original powers last until pack succession.
        bool converted = false;
        bool inherited_team_vote = false;
        // Successful native and merchant protections share a cooldown across sources.
        SeatTargets previous_guards;
        SeatTargets current_guards;
        std::optional<SeatId> idol;
        std::optional<SeatId> selected_idol;
        std::optional<SeatId> copy_source;
        std::optional<std::uint16_t> delayed_until_night;
        std::optional<std::uint32_t> delayed_until_day;
        bool death_skills_disabled = false;
        std::optional<std::uint64_t> last_command_sequence;
        // Each instance has its own object; moving list entries does not move skill state.
        std::vector<std::shared_ptr<SkillState>> skills;
        // The original instance ID survives loan returns and distinguishes duplicate native skills.
        std::map<std::uint64_t, SkillSelectionHistory> borrowed_selections;
        std::vector<Knowledge> knowledge;

        /** @brief Check the settled life and membership before applying a reserved death. @return True while still in play. */
        constexpr bool in_play() const noexcept { return life != LifeState::eliminated && availability != Availability::removed; }
    };

    /** @brief Submitted vote and its weight at the current voting window. */
    struct VoteRecord {
        SeatId voter{};
        VoteSubmission submission = VoteSubmission::pending;
        std::optional<SeatId> target;
        std::uint16_t weight_units = 0;
    };

    /** @brief Current vote only; repeated votes use new window IDs. */
    struct VoteState {
        VoteKind kind = VoteKind::exile;
        WindowId window_id{};
        std::uint16_t round = 0;
        SeatTargets candidates;
        std::vector<VoteRecord> votes;
    };

    /** @brief Ordered speaking positions and current cursor; no speech content is stored. */
    struct SpeechState {
        SeatTargets order;
        std::uint8_t next_index = 0;
    };

    /** @brief Sheriff badge ownership, independent of the holder's role. */
    struct SheriffState {
        std::optional<SeatId> holder;
        bool discarded = false;
    };

    /** @brief Public phase and counters preserved across window resets. */
    struct PhaseState {
        Phase phase = Phase::preparation;
        WindowId window_id{};
        std::uint16_t day = 0;
        std::uint16_t night = 0;
    };

    /** @brief Terminal result supports multiple winning factions and individual winners. */
    struct GameOutcome {
        EndReason reason = EndReason::administrator_abort;
        std::vector<FactionId> winning_factions;
        std::vector<PlayerId> winning_players;
        std::optional<std::uint64_t> decisive_death_order;
    };

    /** @brief Worker-confined match state; contains no spectators, endpoints, locks, or player agents. */
    struct GameState {
        GameId game_id{};
        GameStatus status = GameStatus::preparing;
        PhaseState phase;
        std::vector<PlayerState> players;
        SheriffState sheriff;
        std::optional<GameOutcome> outcome;
    };
} // namespace game_logic
