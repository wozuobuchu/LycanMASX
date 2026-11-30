#include "builtin_skill_effects.hpp"
#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    void Game::learn(SeatId seat, WindowId window_id, PrivateReport report) {
        auto& owner = player(seat);
        const auto& knowledge = owner.knowledge.emplace_back(Knowledge{window_id, state_.phase.day, state_.phase.night, report});
        events_.emplace_back(game_sync::Learned{owner.player_id, knowledge});
    }

    CommandResult BuiltinSkillEffects::inspect(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto instance = invocation.skill.lock();
        const auto& targets = invocation.targets;
        bool contains_wolf = false;
        for (std::uint8_t index = 0; index < targets.count; ++index) {
            const auto victim = targets.seats[index];
            const auto& observed = game.player(victim);
            const auto identity = observed.observed_role;
            auto faction = observed.faction;
            if (observed.current_role == RoleId::awakened_hidden_wolf && identity != RoleId::awakened_hidden_wolf) {
                const auto role = std::find_if(game.definition_.roles.begin(), game.definition_.roles.end(), [&](const auto& entry) { return entry.id == identity; });
                faction = role->initial_faction;
            }
            if (observed.dealt_role != RoleId::awakened_lonely_maiden &&
                (identity == RoleId::hidden_wolf || identity == RoleId::cursed_fox || faction == FOX_FACTION)) faction = GOOD_FACTION;
            contains_wolf = contains_wolf || faction == WOLF_FACTION;
            if (id != SkillId::inspect_pair) {
                InspectionReport knowledge{invocation.selected_targets.seats[index], {}, {}};
                if (id == SkillId::inspect_alignment)
                    knowledge.observed_faction = faction;
                else
                    knowledge.observed_role = identity;
                game.learn(actor, invocation.window_id, knowledge);
            }
            game.invoke_passive(victim, SkillId::retaliate, SkillTrigger::investigated_or_poisoned, true, SeatTargets{{actor}, 1});
            // A mimic shows the fox immediately but acquires its inspection weakness at night end.
            if ((id == SkillId::inspect_alignment || id == SkillId::inspect_pair) &&
                (observed.faction == FOX_FACTION || game.has_ability(victim, SkillId::cursed_fox_survival)))
                game.add_damage(actor, victim, DeathCause::inspection, id);
            if (game.state_.phase.night >= 2 && id == SkillId::pure_white_inspection && !instance->enhanced &&
                observed.faction == WOLF_FACTION && identity != RoleId::cursed_fox)
                game.add_damage(actor, victim, DeathCause::inspection, id);
            if (game.state_.phase.night >= 2 && id == SkillId::wolf_witch_inspection && identity == RoleId::pure_white_maiden)
                game.add_damage(actor, victim, DeathCause::inspection, id);
        }
        if (id == SkillId::inspect_pair) {
            InspectionReport knowledge{invocation.selected_targets.seats[0], {}, {}};
            knowledge.paired_target = invocation.selected_targets.seats[1];
            knowledge.contains_wolf = contains_wolf;
            game.learn(actor, invocation.window_id, knowledge);
        }
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::fear(Game& game, const SkillInvocation& invocation) {
        const auto target = invocation.targets.seats[0];
        game.suppressed_.insert(target);
        if (game.player(target).faction == WOLF_FACTION) game.wolf_pack_feared_ = true;
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::disrupt_wolves(Game& game, const SkillInvocation& invocation) {
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction == WOLF_FACTION) game.disrupted_wolves_.insert(target);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::report_exile(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        if (game.previous_exile_) game.learn(actor, invocation.window_id, InspectionReport{*game.previous_exile_, {}, game.player(*game.previous_exile_).faction});
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::seal_next_night(Game& game, const SkillInvocation&) {
        game.sealed_night_ = static_cast<std::uint16_t>(game.state_.phase.night + 1);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::set_reflection(Game& game, const SkillInvocation& invocation) {
        const auto instance = invocation.skill.lock();
        const auto target = invocation.targets.seats[0];
        if (!game.reflections_.try_emplace(target, instance).second) return {CommandError::none, false};
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::exchange_targets(Game& game, const SkillInvocation& invocation) {
        const auto& targets = invocation.targets;
        const auto target = invocation.targets.seats[0];
        if (game.exchanged_seats_.contains(target) || game.exchanged_seats_.contains(targets.seats[1])) return {CommandError::none, false};
        game.exchanged_seats_.insert(target);
        game.exchanged_seats_.insert(targets.seats[1]);
        game.exchanges_[target] = targets.seats[1];
        game.exchanges_[targets.seats[1]] = target;
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::restrict_team_attack(Game& game, const SkillInvocation& invocation) {
        auto targets = invocation.targets;
        if (game.mist_targets_.count) {
            SeatTargets intersection;
            for (std::uint8_t i = 0; i < targets.count; ++i)
                if (game.mist_targets_.contains(targets.seats[i])) intersection.seats[intersection.count++] = targets.seats[i];
            if (!intersection.count) return {CommandError::none, false};
            targets = intersection;
        }
        game.mist_targets_ = targets;
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::mark_modifier(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.modifiers_.push_back({actor, target, instance->origin_role, id});
        return {CommandError::none, true};
    }

    SeatId Game::exchanged_target(SeatId target) const {
        const auto found = exchanges_.find(target);
        return found == exchanges_.end() ? target : found->second;
    }
    SeatId Game::effect_target(SeatId actor, SeatId target, SkillId id) {
        target = exchanged_target(target);
        const bool reflectable = id == SkillId::inspect_alignment || id == SkillId::inspect_role || id == SkillId::inspect_pair ||
                                 id == SkillId::pure_white_inspection || id == SkillId::cooperative_poison || id == SkillId::poison || id == SkillId::protect || id == SkillId::grant_skill;
        if (reflectable && player(actor).faction == GOOD_FACTION && reflections_.contains(target)) {
            const auto instance = reflections_.at(target).lock();
            if (!instance) return target;
            instance->disabled_from_night = static_cast<std::uint32_t>(state_.phase.night) + 1;
            return actor;
        }
        return target;
    }

    void Game::settle_modifiers() {
        const auto holds_modifier = [&](SeatId seat) {
            return has_ability(seat, SkillId::amplify) || has_ability(seat, SkillId::weaken);
        };
        // Wolf targets participate in clashes and can be weakened even if they hold a modifier.
        for (auto& mark : modifiers_)
            mark.cancelled = player(mark.target).faction != WOLF_FACTION && holds_modifier(mark.target);
        // Entries were appended in resolution order. Each competing use pairs at most once.
        for (auto it = modifiers_.begin(); it != modifiers_.end(); ++it) {
            if (it->cancelled) continue;
            for (auto other = std::next(it); other != modifiers_.end(); ++other) {
                if (other->cancelled || it->origin_role == other->origin_role) continue;
                const bool good = it->target == other->target && player(it->target).faction == GOOD_FACTION;
                const bool wolves = player(it->target).faction == WOLF_FACTION && player(other->target).faction == WOLF_FACTION;
                if (!good && !wolves) continue;
                const auto mentor = it->origin_role == RoleId::night_mentor ? it->caster : other->caster;
                add_damage(it->caster, good ? it->target : mentor, DeathCause::conflict, it->skill);
                it->cancelled = other->cancelled = true;
                break;
            }
        }
        for (const auto& mark : modifiers_) {
            if (mark.cancelled) continue;
            const auto target = mark.target;
            if (player(target).victory_group == VictoryGroup::villager) continue;
            if (mark.skill == SkillId::weaken) {
                suppressed_.insert(target);
                if (player(target).faction == WOLF_FACTION) team_attack_weakened_ = true;
            } else if (!holds_modifier(target)) {
                amplified_.insert(target);
                if (player(target).faction == WOLF_FACTION) {
                    auto skill = grant_skill(target, SkillId::awakened_attack, SkillOrigin::granted, mark.caster);
                    skill->expires_after_night = state_.phase.night;
                }
            }
        }
    }

    CommandResult BuiltinSkillEffects::report_bear_neighbors(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        bool found = false;
        if (game.dawn_survivors_[actor])
            for (const int direction : {-1, 1}) {
                for (std::size_t distance = 1; distance < game.seats_.size(); ++distance) {
                    const auto next = static_cast<SeatId>((actor + (direction < 0 ? game.seats_.size() - distance : distance)) % game.seats_.size());
                    if (!game.dawn_survivors_[next]) continue;
                    found = found || game.player(next).faction == WOLF_FACTION;
                    break;
                }
            }
        game.bear_roared_ = game.bear_roared_.value_or(false) || found;
        return {CommandError::none, true};
    }
} // namespace game_logic
