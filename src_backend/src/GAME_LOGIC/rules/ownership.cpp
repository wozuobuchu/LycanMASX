#include "../game.hpp"

#include <algorithm>

namespace game_logic {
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
        const auto& idol = player(death.seat);
        const bool exiled = death.cause == DeathCause::exile;
        const auto previous_skills = owner.skills.size();
        const auto inherited = inherited_allegiance({idol.faction, idol.victory_group}, death.cause);
        owner.faction = owner.winning_faction = inherited.faction;
        owner.victory_group = inherited.group;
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
        const auto& definition = role_definition(role);
        for (auto id : definition.copied_skills()) {
            auto skill = grant_skill(actor, id, SkillOrigin::copied, player(actor).copy_source);
            skill->origin_role = role;
            skill->enhanced = definition.enhanced_copy == id;
        }
        if (role == RoleId::cursed_fox) night_.knife_immune.insert(actor);
        if (role == RoleId::hidden_wolf)
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                if (seat != actor && player(seat).faction == WOLF_FACTION)
                    learn(actor, window(), InspectionReport{seat, {}, WOLF_FACTION});
            }
    }
    void Game::finish_night_abilities() {
        for (const auto& [actor, role] : night_.pending_copies)
            if (player(actor).availability != Availability::removed) acquire_copy(actor, role);
        night_.pending_copies.clear();
        // Borrowed passive abilities remain installed through this night's damage calculation.
    }
} // namespace game_logic
