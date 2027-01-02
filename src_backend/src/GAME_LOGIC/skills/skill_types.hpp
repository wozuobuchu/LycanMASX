#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string_view>

#include "../enum_tables.hpp"
#include "../fixed_list.hpp"
#include "../game_basics.hpp"

namespace game_logic {
    enum class SkillId : std::uint16_t;
    struct SkillState;
    struct SkillContext;
    struct Game;
    struct UseSkill;
    struct DeathSource;
    struct DeathPreview;

    /** @brief How a capability becomes eligible; passive triggers cannot be requested by clients. */
    enum class SkillTrigger : std::uint8_t {
        active,                   // Requested by an eligible player.
        night_start,              // Triggered when night begins.
        dawn,                     // Triggered at dawn.
        before_elimination,       // Triggered before elimination is committed.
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

    /** @brief Server-created skill invocation; passive triggers are never supplied by clients. */
    struct SkillInvocation {
        SkillId skill_id{};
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

    // Only the owner loop may execute a pending effect and drain prevention passives.
    enum class SkillResult : std::uint8_t { failed,
                                            ineffective,
                                            applied,
                                            pending,
                                            SIZE };

    inline constexpr EnumSet<Phase> SPEECH_WINDOWS{Phase::sheriff_speech, Phase::day_speech, Phase::tie_speech};
    inline constexpr EnumSet<Phase> DAY_SPEECH_WINDOWS{Phase::day_speech, Phase::tie_speech};
    inline constexpr EnumSet<Phase> SETTLEMENT_WINDOWS{
        Phase::night_actions, Phase::night_resolution, Phase::dawn, Phase::exile_vote, Phase::tie_vote, Phase::sheriff_speech, Phase::day_speech, Phase::tie_speech,
        Phase::death_skill, Phase::before_exile, Phase::after_vote, Phase::alchemy, Phase::collaboration,
        Phase::sheriff_signup, Phase::sheriff_vote, Phase::speech_order, Phase::last_words, Phase::badge_transfer, Phase::duel_pursuit, Phase::induced_explosion, Phase::dream_execution
    };
    inline constexpr EnumSet<Phase> NIGHT_ACTIONS_WINDOW{Phase::night_actions};
    inline constexpr EnumSet<Phase> INVESTIGATION_OR_POISON_WINDOWS{Phase::night_actions, Phase::collaboration};
    inline constexpr EnumSet<Phase> DEATH_SKILL_WINDOW{Phase::death_skill};
    inline constexpr EnumSet<Phase> BEFORE_EXILE_WINDOW{Phase::before_exile};
    inline constexpr EnumSet<Phase> ALCHEMY_WINDOW{Phase::alchemy};
    inline constexpr EnumSet<Phase> AFTER_VOTE_WINDOW{Phase::after_vote};

    inline constexpr TargetPolicy NO_TARGET{};
    inline constexpr TargetPolicy ONE_OTHER{1, 1};
    inline constexpr TargetPolicy ONE_SEAT{1, 1, true};
    inline constexpr TargetPolicy TWO_SEATS{2, 2, true};
    inline constexpr TargetPolicy THREE_SEATS{3, 3, true};
    inline constexpr TargetPolicy UP_TO_TWO_OTHERS{1, 2};

    enum class SkillTimeout { pass,
                              random_target };
    enum class SkillInput { ordinary,
                            gift,
                            helpers,
                            direction,
                            SIZE };
    enum class ChoiceGroup { none,
                             potion,
                             modifier };
    enum class TargetMapping { exchange,
                               reflectable,
                               original };
    enum class DeathResponse { none,
                               gun,
                               any };
    enum class HistoryPolicy { ordinary,
                               team_vote,
                               collaboration };

    /** @brief Apply one validated effect on the worker. Return ineffective to preserve resources. */
    using SkillHandler = SkillResult(SkillContext&);
    /** @brief Check an original choice, including single-seat probes. Never disclose transformed targets. */
    using SkillCheck = CommandError(const Game&, SeatId, const UseSkill&, const SkillState&);
    /** @brief Check instance-specific availability before accepting or executing an action. */
    using SkillReady = bool(const Game&, SeatId, const SkillState&);
    /** @brief Choose an eligible prevention without consuming it, including departure previews. */
    using PreventionCheck = bool(const Game&, const DeathSource&, const SkillState&, const DeathPreview*);

    /** @brief Immutable behavior and wire identity. Instances own balances and history. */
    struct SkillDefinition {
        std::string_view key;
        SkillTrigger trigger = SkillTrigger::active;
        NightStep night_step = NightStep::SIZE;
        EnumSet<Phase> windows = NIGHT_ACTIONS_WINDOW;
        SkillPriority priority = 0;
        TargetPolicy targets{};
        std::optional<std::uint16_t> max_uses_per_game{};
        std::uint16_t max_uses_per_window = 1;
        bool once_per_target = false;
        std::uint16_t first_night = 1;
        std::uint16_t target_cooldown_nights = 0;
        SkillCharge charge = SkillCharge::on_effect;
        SkillTimeout timeout = SkillTimeout::pass;
        SkillInput input = SkillInput::ordinary;
        ChoiceGroup group = ChoiceGroup::none;
        TargetMapping mapping = TargetMapping::exchange;
        DeathResponse response = DeathResponse::none;
        HistoryPolicy history = HistoryPolicy::ordinary;
        bool allow_pending = false;
        bool allow_committed_target = false;
        bool amplify = false;
        bool exclude_delayed = false;
        bool guard_history = false;
        bool copies_roles = false;
        FixedList<SkillId, 4> grants{};
        FixedList<NightStep, 4> extra_windows{};
        SkillReady* ready = nullptr;
        SkillCheck* check = nullptr;
        int precedence = 0;
        PreventionCheck* prevents = nullptr;
        SkillHandler* apply = nullptr;

        /** @brief Whether this definition accepts a player action in the given public phase. */
        constexpr bool active_in(Phase phase) const noexcept {
            return trigger == SkillTrigger::active && windows.contains(phase);
        }
    };
} // namespace game_logic
