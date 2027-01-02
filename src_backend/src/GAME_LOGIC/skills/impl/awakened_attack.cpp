#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::awakened_attack>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState&) {
        if (action.targets.seats[0] == actor && !g.can_self_attack(actor)) return CommandError::invalid_target;
        return g.night_.wolf_pack_feared ? CommandError::skill_unavailable : CommandError::none;
    }

    bool Skill<SkillId::awakened_attack>::ready(const Game& g, SeatId actor, const SkillState& instance) {
        // An amplified knife is independent of the recipient's native or copied recipe.
        if (instance.origin == SkillOrigin::granted) return true;
        return !role_definition(instance.origin_role).extra_attack_requires_vote || g.has_team_vote(g.player(actor));
    }

    SkillResult Skill<SkillId::awakened_attack>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (!instance->enhanced && instance->origin == SkillOrigin::granted && game.night_.selected_wolf_target == invocation.selected_targets.seats[0])
            return SkillResult::ineffective;
        game.add_damage(actor, target, instance->enhanced ? DeathCause::awakened_attack : DeathCause::wolf_attack, id, instance->enhanced);
        return SkillResult::applied;
    }
} // namespace game_logic
