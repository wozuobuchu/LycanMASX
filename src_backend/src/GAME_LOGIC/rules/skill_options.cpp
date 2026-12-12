#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    namespace {
        constexpr std::uint8_t required_helpers(const SkillState& instance) noexcept {
            constexpr std::uint16_t INITIAL_USES = 3;
            return static_cast<std::uint8_t>(1 + INITIAL_USES - instance.remaining_uses.value_or(INITIAL_USES));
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
        return std::any_of(g.night_steps().begin(), g.night_steps().end(), [](NightStep step) {
            return step == NightStep::exchange || step == NightStep::redirect || step == NightStep::devour;
        });
    }
    bool ActionRules::shares_merchant_targets(SeatId actor, const SkillState& instance) const {
        if (instance.skill_id != SkillId::inspect_alignment && instance.skill_id != SkillId::poison && instance.skill_id != SkillId::protect) return false;
        if (instance.origin != SkillOrigin::role && instance.origin != SkillOrigin::granted) return false;
        return std::ranges::any_of(g.player(actor).skills, [&](const auto& other) {
            return other->skill_id == instance.skill_id &&
                   other->origin == (instance.origin == SkillOrigin::role ? SkillOrigin::granted : SkillOrigin::role);
        });
    }
    bool ActionRules::selection_allowed_by_history(SeatId actor, const SkillState& instance, SeatId selected) const {
        if (shares_merchant_targets(actor, instance)) {
            if (instance.skill_id == SkillId::protect && g.player(actor).previous_guards.contains(selected)) return false;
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
        const auto& limits = *instance.parameters;
        if (limits.once_per_target && instance.selections.used_targets.contains(selected)) return false;
        const auto last_success = instance.selections.last_successful_night[selected];
        return !limits.target_cooldown_nights || !last_success || g.state_.phase.night - last_success > limits.target_cooldown_nights;
    }
    TargetPolicy ActionRules::target_policy(SeatId actor, const SkillState& instance) const {
        auto policy = instance.parameters->targets;
        const auto id = instance.skill_id;
        if (g.night_.amplified.contains(actor) && instance.origin == SkillOrigin::role && policy.max_targets == 1 &&
            (id == SkillId::protect || id == SkillId::inspect_alignment || id == SkillId::antidote || id == SkillId::poison)) policy.max_targets = 2;
        if (id == SkillId::antidote) {
            const auto self_save = g.definition_.game_template.rules.witch_self_save;
            policy.allow_self = self_save == SelfSavePolicy::allowed || (self_save == SelfSavePolicy::first_night_only && g.state_.phase.night == 1);
        }
        if (g.definition_.skills->at(id).charge == SkillCharge::per_target && instance.remaining_uses)
            policy.max_targets = static_cast<std::uint8_t>(std::min<std::uint16_t>(policy.max_targets, *instance.remaining_uses));
        return policy;
    }
    std::optional<SkillOffer> ActionRules::skill_options(SeatId actor, const std::shared_ptr<SkillState>& instance) const {
        const auto id = instance->skill_id;
        if (skill_eligibility(actor, instance) != CommandError::none) return {};
        UseSkill probe{instance, id, {}};
        SkillOffer result;
        result.instance = instance;
        if (id == SkillId::grant_skill) {
            result.gifts.assign(MERCHANT_GIFTS.begin(), MERCHANT_GIFTS.end());
            probe.selected_skill = result.gifts.front();
        }
        if (id == SkillId::patrol) probe.direction = Choice::clockwise;
        if (id == SkillId::cooperative_poison) {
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
        const auto found = g.definition_.skills->find(action.skill_id);
        if (found == g.definition_.skills->end() || !found->second.handler) return CommandError::skill_unavailable;
        if (action.selected_skill && action.skill_id != SkillId::grant_skill) return CommandError::invalid_command;
        if (action.skill_id == SkillId::grant_skill && (!action.selected_skill ||
                                                        std::find(MERCHANT_GIFTS.begin(), MERCHANT_GIFTS.end(), *action.selected_skill) == MERCHANT_GIFTS.end())) return CommandError::invalid_command;
        if (action.helpers.count && action.skill_id != SkillId::cooperative_poison) return CommandError::invalid_command;
        if (action.direction != Choice::none && action.skill_id != SkillId::patrol) return CommandError::invalid_command;
        const auto error = skill_eligibility(actor, instance);
        if (error != CommandError::none) return error;
        return validate_targets(actor, action, *instance, false);
    }

    CommandError ActionRules::skill_eligibility(SeatId actor, const std::shared_ptr<SkillState>& instance) const {
        const auto id = instance->skill_id;
        const auto& skill = g.definition_.skills->at(id);
        if (std::find(skill.triggers.begin(), skill.triggers.end(), SkillTrigger::active) == skill.triggers.end()) return CommandError::skill_unavailable;
        if (std::find(skill.windows.begin(), skill.windows.end(), g.phase()) == skill.windows.end()) return CommandError::wrong_phase;
        if (id == SkillId::shoot || id == SkillId::awakened_shoot || id == SkillId::patrol) {
            if (g.phase() != Phase::death_skill || g.window_.choice_actor != actor || g.window_.choice_skill != instance) return CommandError::wrong_phase;
        } else if (id == SkillId::alchemical_antidote || id == SkillId::retaliate_against_voters || id == SkillId::restart_vote) {
            if (g.window_.choice_actor != actor || g.window_.choice_skill != instance) return CommandError::wrong_phase;
        } else if (!g.alive(actor))
            return CommandError::skill_unavailable;
        const auto parameters = instance->parameters;
        if (!parameters) return CommandError::skill_unavailable;
        if (g.state_.phase.night < parameters->first_night) return CommandError::wrong_phase;
        if (!instance->available_in_window(g.window())) return CommandError::wrong_phase;
        if (!g.instance_ready(actor, instance, g.action_at_night(actor))) return CommandError::resource_exhausted;
        if (g.phase() == Phase::night_actions) {
            if (!g.night_skill(id)) return CommandError::wrong_phase;
            const auto passed = g.window_.passed.find(actor);
            if (passed != g.window_.passed.end() && passed->second.contains(instance->instance_id)) return CommandError::duplicate_action;
            const bool potion = id == SkillId::antidote || id == SkillId::poison || id == SkillId::cooperative_poison;
            const bool modifier = id == SkillId::amplify || id == SkillId::weaken;
            const auto [first, last] = g.night_.intents.equal_range(actor);
            for (auto it = first; it != last; ++it) {
                const auto& intent = it->second;
                if (intent->window_id != g.window()) continue;
                const auto submitted = intent->skill.lock();
                if (submitted == instance) return CommandError::duplicate_action;
                // Potions and modifiers share one choice per source, even when their skill IDs differ.
                if ((potion || modifier) && submitted && submitted->origin == instance->origin && submitted->granted_by == instance->granted_by)
                    return CommandError::duplicate_action;
            }
        }
        return CommandError::none;
    }

    CommandError ActionRules::validate_targets(SeatId actor, const UseSkill& action, const SkillState& instance, bool single_candidate) const {
        const auto policy = target_policy(actor, instance);
        if (action.targets.count > MAX_PLAYERS || action.targets.count < (single_candidate && policy.min_targets ? 1 : policy.min_targets) || action.targets.count > policy.max_targets) return CommandError::invalid_target;
        const bool concealed = action.skill_id == SkillId::wolf_attack
                                   ? std::ranges::find(g.night_steps(), NightStep::exchange) != g.night_steps().end()
                                   : has_concealed_night_targets();
        for (std::uint8_t index = 0; index < action.targets.count; ++index) {
            const auto selected = action.targets.seats[index];
            if (!g.seats_.contains(selected) || (!policy.allow_self && selected == actor)) return CommandError::invalid_target;
            if (!policy.allow_eliminated && !g.valid_skill_target(action.skill_id, selected)) return CommandError::invalid_target;
            for (std::uint8_t previous = 0; previous < index; ++previous)
                if (!policy.allow_duplicates && action.targets.seats[previous] == selected) return CommandError::invalid_target;
            if (!selection_allowed_by_history(actor, instance, selected)) return CommandError::invalid_target;
            if (action.skill_id == SkillId::transfer_claw && !g.player(actor).known_wolves.contains(selected)) return CommandError::invalid_target;
            if (!concealed && g.player(selected).delayed_until_day &&
                (action.skill_id == SkillId::wolf_attack || action.skill_id == SkillId::charm || action.skill_id == SkillId::disrupt_wolves)) return CommandError::invalid_target;
        }
        return skill_restrictions(actor, action, instance);
    }

    CommandError ActionRules::skill_restrictions(SeatId actor, const UseSkill& action, const SkillState& instance) const {
        const auto night = g.state_.phase.night;
        switch (action.skill_id) {
            case SkillId::wolf_attack:
            case SkillId::awakened_attack: {
                const auto target = action.targets.seats[0];
                const bool team = action.skill_id == SkillId::wolf_attack;
                if (team && !g.team_attack_allowed()) return CommandError::skill_unavailable;
                if (target == actor && !g.can_self_attack(actor)) return CommandError::invalid_target;
                // Mist and team votes undergo the same exchange, so original seats reveal no swap.
                if (team && g.night_.mist_targets.count && !g.night_.mist_targets.contains(g.exchanged_target(target))) return CommandError::invalid_target;
                if (!team && g.night_.wolf_pack_feared) return CommandError::skill_unavailable;
                break;
            }
            case SkillId::awakened_charm:
            case SkillId::charm:
                if (action.skill_id == SkillId::awakened_charm && instance.last_used_night && night - *instance.last_used_night <= 1)
                    return CommandError::resource_exhausted;
                if (!g.definition_.game_template.rules.first_night_charm && night == 1) return CommandError::wrong_phase;
                break;
            case SkillId::choose_idol:
                if (night != 1) return CommandError::wrong_phase;
                break;
            case SkillId::enslave:
                if (std::ranges::any_of(g.persistent_.servants, [actor](const auto& servant) { return servant.actor == actor; }))
                    return CommandError::skill_unavailable;
                break;
            case SkillId::transfer_claw:
                if (!g.instance_ready(actor, g.companion_skill(actor, instance, SkillId::awakened_shoot), true)) return CommandError::resource_exhausted;
                break;
            case SkillId::patrol:
                if (action.direction != Choice::clockwise && action.direction != Choice::counterclockwise) return CommandError::invalid_command;
                break;
            case SkillId::duel:
                if (g.phase() == Phase::tie_speech && g.day_.vote_kind == VoteKind::sheriff) return CommandError::wrong_phase;
                break;
            case SkillId::cooperative_poison: {
                if (action.helpers.count != required_helpers(instance) || action.helpers.count > MAX_PLAYERS) return CommandError::invalid_target;
                SeatTargets unique;
                for (std::uint8_t index = 0; index < action.helpers.count; ++index) {
                    const auto helper = action.helpers.seats[index];
                    if (!helper_available(helper, instance) || unique.contains(helper)) return CommandError::invalid_target;
                    unique.remember(helper);
                }
                break;
            }
            case SkillId::retaliate_against_voters:
                if (!g.day_.completed_vote || std::ranges::none_of(g.day_.completed_vote->votes, [&](const auto& vote) {
                        return vote.submission == VoteSubmission::cast && vote.target == actor && g.alive(vote.voter);
                    })) return CommandError::skill_unavailable;
                break;
            case SkillId::alchemical_antidote: {
                const auto target = action.targets.seats[0];
                if (g.night_.wolf_target != target || (target == actor && night != 1)) return CommandError::invalid_target;
                const auto team_hit = [target](const auto& death) { return death.team_attack && death.seat == target; };
                if (std::ranges::none_of(g.death_batch_.pending, team_hit)) return CommandError::invalid_target;
                break;
            }
            case SkillId::antidote: {
                const auto wounds = g.antidote_targets();
                for (std::uint8_t index = 0; index < action.targets.count; ++index)
                    if (!wounds.contains(action.targets.seats[index])) return CommandError::invalid_target;
                break;
            }
            default:
                break;
        }
        return CommandError::none;
    }
    std::vector<SeatId> ActionRules::default_targets(SeatId actor, const std::shared_ptr<SkillState>& skill) const {
        const auto offer = skill_options(actor, skill);
        if (!offer) return {};
        auto seats = offer->candidates;
        std::erase_if(seats, [&](SeatId seat) { return !g.alive(g.exchanged_target(seat)); });
        return seats;
    }
} // namespace game_logic
