#include "builtin_skill_effects.hpp"
#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    void Game::establish_link(const SkillInvocation& invocation) {
        // A night status retains its trigger budget after the borrowed ability returns.
        const auto instance = invocation.skill.lock();
        const auto original = instance->borrowed_from.lock();
        links_.push_back({invocation.actor, invocation.targets, invocation.skill_id,
                          original ? original : instance, state_.phase.night});
    }

    CommandResult BuiltinSkillEffects::set_substitute(Game& game, const SkillInvocation& invocation) {
        game.establish_link(invocation);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::dream(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (instance->last_used_night && *instance->last_used_night + 1 == game.state_.phase.night &&
            instance->previous_effect_targets.count && instance->previous_effect_targets.seats[0] == target)
            game.add_damage(actor, target, DeathCause::dream, id);
        game.protections_.push_back({actor, target, id, false});
        game.establish_link(invocation);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::crow_curse(Game& game, const SkillInvocation& invocation) {
        ++game.crow_votes_.at(invocation.targets.seats[0]);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::bind_players(Game& game, const SkillInvocation& invocation) {
        game.establish_link(invocation);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::mark_servant(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto target = invocation.targets.seats[0];
        game.servants_.push_back({actor, target, static_cast<std::uint16_t>(game.state_.phase.night + 1)});
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::choose_idol(Game& game, const SkillInvocation& invocation) {
        auto& owner = game.player(invocation.actor);
        const auto target = invocation.targets.seats[0];
        owner.idol = target;
        owner.selected_idol = invocation.selected_targets.seats[0];
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::mimic(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        auto& owner = game.player(invocation.actor);
        const auto target = invocation.targets.seats[0];
        owner.observed_role = game.player(target).dealt_role;
        owner.copy_source = invocation.selected_targets.seats[0];
        game.learn(actor, invocation.window_id, InspectionReport{*owner.copy_source, game.player(target).dealt_role, {}});
        game.pending_copies_[actor] = game.player(target).dealt_role;
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::give_skill(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction == WOLF_FACTION)
            game.add_damage(actor, actor, DeathCause::backlash, id);
        else {
            auto gift = game.grant_skill(target, *invocation.selected_skill, SkillOrigin::granted, actor);
            gift->remaining_uses = std::uint16_t{1};
            gift->anonymous_source = true;
            game.learn(target, invocation.window_id, SkillReceived{game.definition_.skills->at(gift->skill_id).key, gift->wire_id});
        }
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::borrow_skills(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        auto& owner = game.player(invocation.actor);
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction != GOOD_FACTION) return {CommandError::none, false};
        game.devoured_targets_.emplace_back(actor, target);
        const auto originals = game.player(target).skills;
        bool contested = false;
        bool borrowed_any = false;
        for (const auto& original : originals) {
            if (original->origin != SkillOrigin::role) continue;
            if (original->suppressed) {
                contested = true;
                continue;
            }
            auto borrowed = std::make_shared<SkillState>(*original);
            game.assign_skill_ids(actor, *borrowed);
            borrowed->origin = SkillOrigin::borrowed;
            borrowed->selections = owner.borrowed_selections[original->instance_id];
            borrowed->granted_by = invocation.selected_targets.seats[0];
            borrowed->borrowed_from = original;
            original->suppressed = true;
            owner.skills.push_back(std::move(borrowed));
            borrowed_any = true;
        }
        if (game.player(target).dealt_role == RoleId::light_count) game.add_damage(actor, actor, DeathCause::backlash, id);
        return {CommandError::none, borrowed_any || !contested};
    }

    CommandResult BuiltinSkillEffects::give_claw(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction != WOLF_FACTION) return {CommandError::none, false};
        const auto claws = game.companion_skill(actor, *instance, SkillId::awakened_shoot);
        if (!game.instance_ready(actor, claws, true) || !claws->remaining_uses) return {CommandError::none, false};
        --*claws->remaining_uses;
        auto gift = game.grant_skill(target, SkillId::shoot, SkillOrigin::granted, actor);
        gift->remaining_uses = std::uint16_t{1};
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::protect_fox(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        game.knife_immune_.insert(actor);
        return {CommandError::none, true};
    }

    void Game::return_borrowed() {
        for (auto& actor : state_.players) {
            for (const auto& loan : actor.skills) {
                if (loan->origin != SkillOrigin::borrowed) continue;
                const auto original = loan->borrowed_from.lock();
                if (!original) continue;
                actor.borrowed_selections.at(original->instance_id) = loan->selections;
                // Return resources and resolved effect state, including the last actual dream target.
                original->remaining_uses = loan->remaining_uses;
                original->last_used_night = loan->last_used_night;
                original->previous_effect_targets = loan->previous_effect_targets;
                original->effect_spent = original->effect_spent || loan->effect_spent;
                original->disabled_from_night = loan->disabled_from_night;
                original->suppressed = false;
            }
            std::erase_if(actor.skills, [](const auto& skill) { return skill->origin == SkillOrigin::borrowed; });
        }
    }
    void Game::inherit_idol(SeatId actor, const DeathSource& death) {
        auto& owner = player(actor);
        // Earlier dawn deaths can determine the allegiance of a player already announced dead.
        if (owner.death_order && *owner.death_order <= death.reserved_order.value()) return;
        const auto& idol = player(death.seat);
        const bool exiled = death.cause == DeathCause::exile;
        const auto previous_skills = owner.skills.size();
        owner.faction = owner.winning_faction = exiled ? WOLF_FACTION : idol.faction;
        owner.victory_group = exiled ? VictoryGroup::werewolf : idol.victory_group;
        owner.copy_source = owner.selected_idol;
        owner.observed_role = exiled ? RoleId::werewolf : idol.dealt_role;
        if (exiled) {
            owner.current_role = RoleId::werewolf;
            grant_skill(actor, SkillId::self_destruct, SkillOrigin::role, {});
        } else {
            learn(actor, window(), InspectionReport{*owner.selected_idol, idol.dealt_role, owner.faction});
            acquire_copy(actor, idol.dealt_role);
        }
        if (owner.faction == WOLF_FACTION) {
            grant_skill(actor, SkillId::wolf_attack, SkillOrigin::role, {});
            if (owner.availability != Availability::removed) update_wolf_knowledge();
        }
        for (auto index = previous_skills; index < owner.skills.size(); ++index)
            owner.skills[index]->acquired_in_window = window();
    }
    void Game::acquire_copy(SeatId actor, RoleId role) {
        const auto definition = std::find_if(definition_.roles.begin(), definition_.roles.end(), [role](const auto& entry) { return entry.id == role; });
        for (auto id : copied_skills(*definition)) {
            auto skill = grant_skill(actor, id, SkillOrigin::copied, player(actor).copy_source);
            skill->origin_role = role;
            skill->enhanced = (role == RoleId::guard || role == RoleId::pure_white_maiden || (role == RoleId::raven_claw_wolf && id == SkillId::awakened_attack));
        }
        if (role == RoleId::cursed_fox) knife_immune_.insert(actor);
        if (role == RoleId::hidden_wolf)
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                if (seat != actor && player(seat).faction == WOLF_FACTION)
                    learn(actor, window(), InspectionReport{seat, {}, WOLF_FACTION});
            }
    }
    void Game::finish_night_abilities() {
        for (const auto& [actor, role] : pending_copies_)
            if (player(actor).availability != Availability::removed) acquire_copy(actor, role);
        pending_copies_.clear();
        // Borrowed passive abilities remain installed through this night's damage calculation.
    }
} // namespace game_logic
