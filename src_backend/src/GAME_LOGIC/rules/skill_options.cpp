#include "../game.hpp"
#include "action_rules.hpp"

#include <algorithm>

namespace game_logic {
    namespace {
        std::uint8_t required_helpers(const SkillState& instance) {
            const auto initial = skill_definition(instance.skill_id).max_uses_per_game.value();
            return static_cast<std::uint8_t>(1 + initial - instance.remaining_uses.value_or(initial));
        }
    } // namespace

    bool ActionRules::helper_available(SeatId seat, const SkillState& instance) const {
        return g.alive(seat) && !instance.selections.used_helpers.contains(seat);
    }

    std::shared_ptr<SkillState> ActionRules::select_skill(SeatId actor, const UseSkill& action, CommandError& error) const {
        std::shared_ptr<SkillState> selected;
        const std::weak_ptr<SkillState> empty;
        const bool supplied = action.skill.owner_before(empty) || empty.owner_before(action.skill);
        for (const auto& skill : g.player(actor).skills) {
            if (!skill || skill->skill_id != action.skill_id) continue;
            if (supplied && action.skill.lock() != skill) continue;
            if (selected) {
                error = CommandError::ambiguous_skill;
                return {};
            }
            selected = skill;
        }
        error = selected ? CommandError::none : CommandError::skill_unavailable;
        return selected;
    }
    bool ActionRules::has_concealed_night_targets() const noexcept {
        // Use only the public deal schedule: even the absence of an actual swap is private.
        const auto& schedule = g.rule_index_.night;
        return schedule.contains(NightStep::exchange) || schedule.contains(NightStep::redirect) || schedule.contains(NightStep::devour);
    }
    bool ActionRules::shares_merchant_targets(SeatId actor, const SkillState& instance) const {
        static constexpr auto MERCHANT_GIFTS = []() consteval {
            EnumSet<SkillId> gifts;
            for (auto id : Skill<SkillId::grant_skill>::definition.grants)
                gifts.insert(id);
            return gifts;
        }();
        if (!MERCHANT_GIFTS.contains(instance.skill_id)) return false;
        if (instance.origin != SkillOrigin::role && instance.origin != SkillOrigin::granted) return false;
        return std::ranges::any_of(g.player(actor).skills, [&](const auto& other) {
            return other->skill_id == instance.skill_id &&
                   other->origin == (instance.origin == SkillOrigin::role ? SkillOrigin::granted : SkillOrigin::role);
        });
    }
    bool ActionRules::selection_allowed_by_history(SeatId actor, const SkillState& instance, SeatId selected) const {
        if (shares_merchant_targets(actor, instance)) {
            if (skill_definition(instance.skill_id).guard_history && g.player(actor).previous_guards.contains(selected)) return false;
            for (const auto& other : g.player(actor).skills)
                if (other->skill_id == instance.skill_id &&
                    (other->origin == SkillOrigin::role || other->origin == SkillOrigin::granted) &&
                    other->selections.last_successful_night[selected] == g.state_.phase.night) return false;
            const auto [first, last] = g.night_.intents.equal_range(actor);
            for (auto it = first; it != last; ++it) {
                const auto& intent = *it->second;
                if (intent.window_id != g.window() || intent.skill_id != instance.skill_id || !intent.selected_targets.contains(selected)) continue;
                const auto source = intent.skill.lock();
                if (source && (source->origin == SkillOrigin::role || source->origin == SkillOrigin::granted)) return false;
            }
        }
        const auto& limits = skill_definition(instance.skill_id);
        if (instance.once_per_target() && instance.selections.used_targets.contains(selected)) return false;
        const auto last_success = instance.selections.last_successful_night[selected];
        return !limits.target_cooldown_nights || !last_success || g.state_.phase.night - last_success > limits.target_cooldown_nights;
    }
    TargetPolicy ActionRules::target_policy(SeatId actor, const SkillState& instance) const {
        const auto& definition = skill_definition(instance.skill_id);
        auto policy = definition.targets;
        if (definition.amplify && g.night_.amplified.contains(actor) && instance.origin == SkillOrigin::role && policy.max_targets == 1)
            policy.max_targets = 2;
        if (definition.charge == SkillCharge::per_target && instance.remaining_uses)
            policy.max_targets = static_cast<std::uint8_t>(std::min<std::uint16_t>(policy.max_targets, *instance.remaining_uses));
        return policy;
    }
    std::optional<SkillOffer> ActionRules::skill_options(SeatId actor, const std::shared_ptr<SkillState>& instance) const {
        const auto id = instance->skill_id;
        if (skill_eligibility(actor, instance) != CommandError::none) return {};
        UseSkill probe{instance, id, {}};
        SkillOffer result;
        result.instance = VisibleSkill(*instance);
        const auto& definition = skill_definition(id);
        if (definition.input == SkillInput::gift) {
            result.gifts.assign(definition.grants.begin(), definition.grants.end());
            probe.selected_skill = result.gifts.front();
        }
        if (definition.input == SkillInput::direction) probe.direction = Choice::clockwise;
        if (definition.input == SkillInput::helpers) {
            const auto count = required_helpers(*instance);
            std::vector<SeatId> helpers;
            for (const auto& [seat, unused] : g.seats_) {
                if (helper_available(seat, *instance)) helpers.push_back(seat);
            }
            if (helpers.size() < static_cast<std::size_t>(count)) return {};
            std::copy_n(helpers.begin(), count, probe.helpers.seats.begin());
            probe.helpers.count = static_cast<std::uint8_t>(count);
            result.helper_count = static_cast<std::uint8_t>(count);
            result.helpers = std::move(helpers);
        }
        const auto policy = target_policy(actor, *instance);
        const auto minimum = policy.min_targets;
        const auto maximum = policy.max_targets;
        if (maximum < minimum) return {};
        std::vector<SeatId> candidates;
        // Validate each selectable seat independently, then enforce the required number of distinct candidates.
        if (minimum == 0 && validate_targets(actor, probe, *instance, true) != CommandError::none) return {};
        if (maximum) {
            for (const auto& [seat, identity] : g.seats_) {
                (void)identity;
                probe.targets = SeatTargets{{seat}, 1};
                if (validate_targets(actor, probe, *instance, true) == CommandError::none) candidates.push_back(seat);
            }
            if (candidates.size() < minimum) return {};
        }
        result.minimum = minimum;
        result.maximum = maximum;
        result.candidates = std::move(candidates);
        return result;
    }
    CommandError ActionRules::validate_skill(SeatId actor, const UseSkill& action, const std::shared_ptr<SkillState>& instance) const {
        const auto& definition = skill_definition(action.skill_id);
        if (definition.input == SkillInput::gift) {
            if (!action.selected_skill || std::ranges::find(definition.grants, *action.selected_skill) == definition.grants.end())
                return CommandError::invalid_command;
        } else if (action.selected_skill)
            return CommandError::invalid_command;
        if (action.helpers.count && definition.input != SkillInput::helpers) return CommandError::invalid_command;
        if (action.direction != Choice::none && definition.input != SkillInput::direction) return CommandError::invalid_command;
        const auto error = skill_eligibility(actor, instance);
        if (error != CommandError::none) return error;
        return validate_targets(actor, action, *instance, false);
    }

    CommandError ActionRules::skill_eligibility(SeatId actor, const std::shared_ptr<SkillState>& instance) const {
        const auto id = instance->skill_id;
        const auto& skill = skill_definition(id);
        if (skill.trigger != SkillTrigger::active) return CommandError::skill_unavailable;
        if (!skill.active_in(g.phase())) return CommandError::wrong_phase;
        // DeathRules has already selected the one eligible instance for this window.
        if (separate_skill()) {
            if (g.window_.choice_actor != actor || g.window_.choice_skill != instance) return CommandError::wrong_phase;
        } else if (!g.alive(actor))
            return CommandError::skill_unavailable;
        if (g.state_.phase.night < skill.first_night) return CommandError::wrong_phase;
        if (!instance->available_in_window(g.window())) return CommandError::wrong_phase;
        if (!g.instance_ready(actor, instance, g.action_at_night(actor))) return CommandError::resource_exhausted;
        if (g.phase() == Phase::night_actions) {
            if (!g.night_skill(id)) return CommandError::wrong_phase;
            const auto passed = g.window_.passed.find(actor);
            if (passed != g.window_.passed.end() && passed->second.contains(instance->instance_id)) return CommandError::duplicate_action;
            const auto [first, last] = g.night_.intents.equal_range(actor);
            for (auto it = first; it != last; ++it) {
                const auto& intent = it->second;
                if (intent->window_id != g.window()) continue;
                const auto submitted = intent->skill.lock();
                if (submitted == instance) return CommandError::duplicate_action;
                // Potions and modifiers share one choice per source, even when their skill IDs differ.
                if (skill.group != ChoiceGroup::none && submitted && skill_definition(submitted->skill_id).group == skill.group && submitted->origin == instance->origin && submitted->granted_by == instance->granted_by)
                    return CommandError::duplicate_action;
            }
        }
        return CommandError::none;
    }

    CommandError ActionRules::validate_targets(SeatId actor, const UseSkill& action, const SkillState& instance, bool single_candidate) const {
        const auto policy = target_policy(actor, instance);
        if (action.targets.count > MAX_PLAYERS || action.targets.count < (single_candidate && policy.min_targets ? 1 : policy.min_targets) || action.targets.count > policy.max_targets) return CommandError::invalid_target;
        const auto& definition = skill_definition(action.skill_id);
        const bool concealed = definition.history == HistoryPolicy::team_vote
                                   ? g.rule_index_.night.contains(NightStep::exchange)
                                   : has_concealed_night_targets();
        for (std::uint8_t index = 0; index < action.targets.count; ++index) {
            const auto selected = action.targets.seats[index];
            if (selected >= g.state_.players.size() || (!policy.allow_self && selected == actor)) return CommandError::invalid_target;
            if (!policy.allow_eliminated && !g.valid_skill_target(action.skill_id, selected)) return CommandError::invalid_target;
            for (std::uint8_t previous = 0; previous < index; ++previous)
                if (!policy.allow_duplicates && action.targets.seats[previous] == selected) return CommandError::invalid_target;
            if (!selection_allowed_by_history(actor, instance, selected)) return CommandError::invalid_target;
            if (definition.exclude_delayed && !concealed && g.player(selected).delayed_until_day) return CommandError::invalid_target;
        }
        if (definition.input == SkillInput::direction && action.direction != Choice::clockwise && action.direction != Choice::counterclockwise)
            return CommandError::invalid_command;
        if (definition.input == SkillInput::helpers) {
            if (action.helpers.count != required_helpers(instance) || action.helpers.count > MAX_PLAYERS) return CommandError::invalid_target;
            SeatTargets unique;
            for (std::uint8_t index = 0; index < action.helpers.count; ++index) {
                const auto helper = action.helpers.seats[index];
                if (!helper_available(helper, instance) || unique.contains(helper)) return CommandError::invalid_target;
                unique.remember(helper);
            }
        }
        return definition.check ? definition.check(g, actor, action, instance) : CommandError::none;
    }

    std::vector<SeatId> ActionRules::default_targets(SeatId actor, const std::shared_ptr<SkillState>& skill) const {
        const auto offer = skill_options(actor, skill);
        if (!offer) return {};
        auto seats = offer->candidates;
        std::erase_if(seats, [&](SeatId seat) { return !g.alive(g.exchanged_target(seat)); });
        return seats;
    }
} // namespace game_logic
