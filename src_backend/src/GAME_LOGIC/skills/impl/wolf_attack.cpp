#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::wolf_attack>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState&) {
        const auto target = action.targets.seats[0];
        if (!g.team_vote_open()) return CommandError::skill_unavailable;
        if (target == actor && !g.can_self_attack(actor)) return CommandError::invalid_target;
        // Mist and the ballot undergo the same exchange, so this reveals no hidden swap.
        if (g.night_.mist_targets.count && !g.night_.mist_targets.contains(g.exchanged_target(target))) return CommandError::invalid_target;
        return CommandError::none;
    }

    bool Skill<SkillId::wolf_attack>::ready(const Game& g, SeatId actor, const SkillState&) {
        return g.has_team_vote(g.player(actor));
    }

    SkillResult Skill<SkillId::wolf_attack>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.night_.selected_wolf_target = invocation.selected_targets.seats[0];
        // Record the voting roster at lock-in, before charging the attack, departures or succession.
        for (auto seat : game.living())
            if (game.has_team_vote(game.player(seat))) game.night_.acted.remember(seat);
        // A temporary block preserves the ballot and the locked seat without creating a wound.
        if (!game.team_attack_allowed()) return SkillResult::applied;
        game.night_.wolf_target = target;
        game.add_damage(actor, target, DeathCause::wolf_attack, id);
        return SkillResult::applied;
    }
} // namespace game_logic
