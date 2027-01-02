#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    void Game::remember_acquisition(SeatId owner, const SkillState& skill) {
        const bool temporary = skill.origin == SkillOrigin::borrowed || skill.expires_after_night.has_value();
        learn(owner, window(), SkillAcquired{skill_definition(skill.skill_id).key, skill.wire_id, skill.origin, skill.visible_source_seat(), temporary});
    }

    void Game::return_borrowed() {
        for (auto& actor : state_.players)
            return_loans(actor);
    }
    void Game::return_loans(PlayerState& actor) {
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
    void Game::inherit_idol(SeatId actor, const DeathSource& death) {
        auto& owner = player(actor);
        if (owner.converted && owner.inherited_team_vote) return;
        const auto& idol = player(death.seat);
        const bool exiled = death.cause == DeathCause::exile;
        const auto previous_skills = owner.skills.size();
        // Until succession the converted maiden can still learn skills, but cannot leave her new faction.
        const auto inherited = inherited_allegiance({idol.faction, idol.victory_group}, death.cause);
        if (!owner.converted) {
            owner.faction = owner.winning_faction = inherited.faction;
            owner.victory_group = inherited.group;
        }
        owner.copy_source = owner.selected_idol;
        owner.observed_role = exiled ? RoleId::werewolf : idol.dealt_role;
        if (exiled) {
            owner.current_role = RoleId::werewolf;
            remember_acquisition(actor, *grant_skill(actor, SkillId::self_destruct, SkillOrigin::role, {}));
        } else {
            learn(actor, window(), InspectionReport{*owner.selected_idol, idol.dealt_role, inherited.faction});
            acquire_copy(actor, idol.dealt_role);
        }
        if (owner.faction == WOLF_FACTION && !owner.converted) {
            grant_skill(actor, SkillId::wolf_attack, SkillOrigin::role, {});
            learn(actor, window(), TeamVoteAcquired{false});
            if (owner.availability != Availability::removed) update_wolf_knowledge();
        }
        // An exiled idol changes the heir's card without disclosing the idol's own card.
        learn(actor, window(), Inheritance{*owner.selected_idol, owner.current_role, owner.faction});
        for (auto index = previous_skills; index < owner.skills.size(); ++index)
            owner.skills[index]->acquired_in_window = window();
    }
    void Game::acquire_copy(SeatId actor, RoleId role) {
        const auto& definition = role_definition(role);
        for (auto id : definition.copied_skills()) {
            auto skill = grant_skill(actor, id, SkillOrigin::copied, player(actor).copy_source);
            skill->origin_role = role;
            skill->enhanced = definition.enhanced_copy == id;
            remember_acquisition(actor, *skill);
        }
        if (role == RoleId::cursed_fox) night_.knife_immune.insert(actor);
        if (role == RoleId::hidden_wolf)
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                if (seat != actor && player(seat).faction == WOLF_FACTION && !player(seat).converted)
                    learn(actor, window(), InspectionReport{seat, {}, WOLF_FACTION});
            }
    }
    void Game::finish_night_abilities() {
        for (const auto& [actor, role] : night_.pending_copies)
            if (player(actor).availability != Availability::removed) acquire_copy(actor, role);
        night_.pending_copies.clear();
        // Borrowed passive abilities remain installed through this night's damage calculation.
    }

    void Game::resolve_conversions() {
        if (night_.pending_conversions.empty()) return;
        for (const auto& [caster, seat] : night_.pending_conversions) {
            auto& target = player(seat);
            if (!alive(caster) || !alive(seat) || target.faction != GOOD_FACTION) continue;
            const auto old_group = target.victory_group;
            target.converted = true;
            target.faction = target.winning_faction = WOLF_FACTION;
            target.victory_group = VictoryGroup::werewolf;
            learn(seat, window(), Converted{});
            const bool eliminate_group = victory_rules_.mode == VictoryMode::eliminate_wolves_or_good_group;
            if (std::ranges::none_of(state_.players, [&](const auto& other) {
                    return other.in_play() && (eliminate_group ? other.victory_group == old_group : other.faction == GOOD_FACTION);
                }))
                night_.conversion_victory_pending = true;
        }
        night_.pending_conversions.clear();
        transfer_team_vote();
    }
} // namespace game_logic
