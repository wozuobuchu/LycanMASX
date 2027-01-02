#include "skill_context.hpp"

#include <algorithm>

namespace game_logic {
    SkillResult SkillContext::strike(DeathCause cause) {
        effect.cause = cause;
        effect.public_targets = effect.victims = action.targets;
        return SkillResult::pending;
    }

    SkillResult SkillContext::protect_targets(Defense kind) const {
        const auto instance = action.skill.lock();
        for (std::uint8_t i = 0; i < action.targets.count; ++i)
            game.night_.protections.push_back({action.actor, action.targets.seats[i], kind, instance->enhanced, instance->instance_id});
        return SkillResult::applied;
    }

    SkillResult SkillContext::bind(LinkKind kind) const {
        // A fate link stores a pair. All other follow and transfer rules use a single seat.
        if (kind >= LinkKind::SIZE || action.targets.count != (kind == LinkKind::fate ? 2 : 1)) return SkillResult::failed;
        // A night status retains its trigger budget after the borrowed ability returns.
        const auto instance = action.skill.lock();
        const auto original = instance->borrowed_from.lock();
        game.persistent_.links.push_back({action.actor, action.targets, kind, original ? original : instance, action.night, instance->wire_id});
        return SkillResult::applied;
    }

    SkillResult SkillContext::inspect(Inspection mode, bool lethal) const {
        const auto& invocation = action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        bool contains_wolf = false;
        for (std::uint8_t index = 0; index < targets.count; ++index) {
            const auto victim = targets.seats[index];
            const auto& observed = game.player(victim);
            const auto identity = observed.observed_role;
            auto faction = observed.faction;
            if (role_definition(observed.current_role).mimics_alignment && identity != observed.current_role) {
                faction = role_definition(identity).initial_faction;
            }
            if (observed.dealt_role != RoleId::awakened_lonely_maiden &&
                (role_definition(identity).appears_good || faction == FOX_FACTION)) faction = GOOD_FACTION;
            contains_wolf = contains_wolf || faction == WOLF_FACTION;
            if (mode != Inspection::pair) {
                InspectionReport knowledge{invocation.selected_targets.seats[index], {}, {}};
                if (mode == Inspection::alignment)
                    knowledge.observed_faction = faction;
                else
                    knowledge.observed_role = identity;
                game.learn(actor, invocation.window_id, knowledge);
            }
            game.invoke_passive(victim, SkillTrigger::investigated_or_poisoned, true, SeatTargets{{actor}, 1});
            // A mimic shows the fox immediately but acquires its inspection weakness at night end.
            if (lethal || (mode != Inspection::role && (observed.faction == FOX_FACTION || game.has_ability(victim, SkillId::cursed_fox_survival))))
                game.add_damage(actor, victim, DeathCause::inspection, id);
        }
        if (mode == Inspection::pair) {
            InspectionReport knowledge{invocation.selected_targets.seats[0], {}, {}};
            knowledge.paired_target = invocation.selected_targets.seats[1];
            knowledge.contains_wolf = contains_wolf;
            game.learn(actor, invocation.window_id, knowledge);
        }
        return SkillResult::applied;
    }

    SkillResult SkillContext::mark_modifier(ModifierKind kind) const {
        const auto instance = action.skill.lock();
        game.night_.modifiers.push_back({action.actor, action.targets.seats[0], instance->origin_role, action.skill_id, kind});
        return SkillResult::applied;
    }

    void Game::add_damage(SeatId actor, SeatId target, DeathCause cause, SkillId skill, bool bypass, std::uint64_t source_instance) {
        DeathSource hit{target, cause, true, actor, skill};
        hit.bypass_protection = bypass;
        hit.source_instance = source_instance;
        night_.attacks.push_back(hit);
    }

    void Game::apply_poison(SeatId actor, SeatId target, SkillId skill) {
        invoke_passive(target, SkillTrigger::investigated_or_poisoned, true, SeatTargets{{actor}, 1});
        add_damage(actor, target, DeathCause::poison, skill);
    }

    void Game::announce_skill(const SkillInvocation& invocation, SeatTargets public_targets) {
        events_.emplace_back(PublicSkillUsed{window(), skill_definition(invocation.skill_id).key, invocation.actor, public_targets});
    }

    void Game::learn(SeatId seat, WindowId window_id, PrivateReport report) {
        auto& owner = player(seat);
        const auto& knowledge = owner.knowledge.emplace_back(Knowledge{window_id, state_.phase.day, state_.phase.night, report});
        events_.emplace_back(Learned{owner.player_id, knowledge});
    }

    SeatId Game::exchanged_target(SeatId target) const {
        const auto found = night_.exchanges.find(target);
        return found == night_.exchanges.end() ? target : found->second;
    }
    SeatId Game::effect_target(SeatId actor, SeatId target, SkillId id) {
        target = exchanged_target(target);
        const bool reflectable = skill_definition(id).mapping == TargetMapping::reflectable;
        if (reflectable && player(actor).faction == GOOD_FACTION && night_.reflections.contains(target)) {
            const auto instance = night_.reflections.at(target).lock();
            if (!instance) return target;
            instance->disabled_from_night = static_cast<std::uint32_t>(state_.phase.night) + 1;
            return actor;
        }
        return target;
    }

    void Game::settle_modifiers() {
        const auto holds_modifier = [&](SeatId seat) {
            return std::ranges::any_of(player(seat).skills, [&](const auto& skill) {
                return !skill->suppressed && skill->available_in_window(window()) && skill_definition(skill->skill_id).group == ChoiceGroup::modifier;
            });
        };
        // Wolf targets participate in clashes and can be weakened even if they hold a modifier.
        for (auto& mark : night_.modifiers)
            mark.cancelled = player(mark.target).faction != WOLF_FACTION && holds_modifier(mark.target);
        // Entries were appended in resolution order. Each competing use pairs at most once.
        for (auto it = night_.modifiers.begin(); it != night_.modifiers.end(); ++it) {
            if (it->cancelled) continue;
            for (auto other = std::next(it); other != night_.modifiers.end(); ++other) {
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
        for (const auto& mark : night_.modifiers) {
            if (mark.cancelled) continue;
            const auto target = mark.target;
            if (player(target).victory_group == VictoryGroup::villager) continue;
            if (mark.kind == ModifierKind::weaken) {
                night_.suppressed.insert(target);
                if (player(target).faction == WOLF_FACTION) night_.team_attack_weakened = true;
            } else if (!holds_modifier(target)) {
                night_.amplified.insert(target);
                if (player(target).faction == WOLF_FACTION) {
                    auto skill = grant_skill(target, SkillId::awakened_attack, SkillOrigin::granted, mark.caster);
                    skill->expires_after_night = state_.phase.night;
                    remember_acquisition(target, *skill);
                }
            }
        }
    }
} // namespace game_logic
