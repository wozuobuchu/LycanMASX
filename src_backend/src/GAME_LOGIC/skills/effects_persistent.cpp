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
            instance->previous_targets.count && instance->previous_targets.seats[0] == target)
            game.add_damage(actor, target, DeathCause::dream, id);
        game.protections_.push_back({actor, target, id, false});
        game.establish_link(invocation);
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
        game.learn(actor, {*owner.copy_source, game.player(target).dealt_role, {}, invocation.window_id});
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
        for (const auto& original : originals) {
            if (original->origin != SkillOrigin::role || original->suppressed) continue;
            auto borrowed = std::make_shared<SkillState>(*original);
            game.assign_skill_ids(actor, *borrowed);
            borrowed->origin = SkillOrigin::borrowed;
            borrowed->selected_previous = {};
            borrowed->selected_used = {};
            borrowed->last_selected_night.reset();
            borrowed->granted_by = invocation.selected_targets.seats[0];
            borrowed->borrowed_from = original;
            original->suppressed = true;
            owner.skills.push_back(std::move(borrowed));
        }
        if (game.player(target).dealt_role == RoleId::light_count) game.add_damage(actor, actor, DeathCause::backlash, id);
        return {CommandError::none, true};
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
                // Only resource and effective-target state crosses the loan boundary.
                original->remaining_uses = loan->remaining_uses;
                original->last_used_night = loan->last_used_night;
                original->previous_targets = loan->previous_targets;
                original->used_helpers = loan->used_helpers;
                original->used_targets = loan->used_targets;
                original->effect_spent = original->effect_spent || loan->effect_spent;
                original->disabled_from_night = loan->disabled_from_night;
                original->suppressed = false;
            }
            std::erase_if(actor.skills, [](const auto& skill) { return skill->origin == SkillOrigin::borrowed; });
        }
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
                    learn(actor, {seat, {}, WOLF_FACTION, state_.phase.window_id});
            }
    }
    void Game::finish_night_abilities() {
        for (const auto& [actor, role] : pending_copies_)
            if (player(actor).availability != Availability::removed) acquire_copy(actor, role);
        pending_copies_.clear();
        // Borrowed passive abilities remain installed through this night's damage calculation.
    }
} // namespace game_logic
