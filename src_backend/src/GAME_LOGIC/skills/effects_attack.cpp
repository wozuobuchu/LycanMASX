#include "../game.hpp"
#include "builtin_skill_effects.hpp"

#include <algorithm>

namespace game_logic {
    void Game::add_damage(SeatId actor, SeatId target, DeathCause cause, SkillId skill, bool bypass) {
        DeathSource hit{target, cause, true, state_.phase.night == 1, actor, skill};
        hit.team_attack = skill == SkillId::wolf_attack;
        hit.bypass_protection = bypass;
        night_.attacks.push_back(hit);
    }

    void Game::apply_poison(SeatId actor, SeatId target, SkillId skill) {
        invoke_passive(target, SkillId::retaliate, SkillTrigger::investigated_or_poisoned, true, SeatTargets{{actor}, 1});
        add_damage(actor, target, DeathCause::poison, skill);
    }

    SkillResult BuiltinSkillEffects::reserve_secret_body(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto& targets = invocation.targets;
        // A loan returns before alchemy. Charge the permanent pair only if the shield absorbs damage.
        const auto budget = [](const std::shared_ptr<SkillState>& skill) {
            return skill && skill->origin == SkillOrigin::borrowed ? skill->borrowed_from.lock() : skill;
        };
        const auto immunity = game.companion_skill(actor, *instance, SkillId::awakened_exile_immunity);
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.night_.secret_bodies.push_back({actor, targets.seats[index], budget(instance), budget(immunity)});
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::rescue_team_attack(Game& game, const SkillInvocation& invocation) {
        const auto target = invocation.targets.seats[0];
        const auto rescued = std::erase_if(game.death_batch_.pending, [target](const auto& hit) { return hit.seat == target && hit.team_attack; });
        if (!rescued) return SkillResult::ineffective;
        if (game.player(target).life == LifeState::pending_elimination &&
            std::none_of(game.death_batch_.pending.begin(), game.death_batch_.pending.end(), [&](const auto& death) { return death.seat == target; })) game.player(target).life = LifeState::alive;
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::team_attack(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.night_.wolf_target = target;
        game.night_.selected_wolf_target = invocation.selected_targets.seats[0];
        game.add_damage(actor, target, DeathCause::wolf_attack, id);
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::personal_attack(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.add_damage(actor, target, instance->enhanced ? DeathCause::awakened_attack : DeathCause::wolf_attack, id, instance->enhanced);
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::protect_targets(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.night_.protections.push_back({actor, targets.seats[index], id, instance->enhanced});
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::poison_targets(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.apply_poison(actor, targets.seats[index], id);
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::propose_poison(Game& game, const SkillInvocation& invocation) {
        Collaboration collaboration;
        collaboration.invocation = std::make_shared<SkillInvocation>(invocation);
        for (std::uint8_t index = 0; index < invocation.helpers.count; ++index) {
            const auto recipient = invocation.helpers.seats[index];
            if (!game.alive(recipient)) return SkillResult::ineffective;
            // Each swap is its own inverse. Freeze the invitation's original seat for the eventual reply.
            collaboration.responses.emplace(recipient, Collaboration::Response{game.exchanged_target(recipient)});
        }
        game.night_.collaborations.push_back(std::move(collaboration));
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::retaliate(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.add_damage(actor, target, DeathCause::retaliation, id, true);
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::hunt(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        const auto servant = std::find_if(game.persistent_.servants.begin(), game.persistent_.servants.end(), [&](const auto& entry) { return entry.target == target; });
        if (servant != game.persistent_.servants.end())
            game.persistent_.servants.erase(servant);
        else
            game.add_damage(actor, game.player(target).faction == WOLF_FACTION ? target : actor, DeathCause::hunt, id);
        return SkillResult::applied;
    }
} // namespace game_logic
