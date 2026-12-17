#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::retaliate>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        game.add_damage(actor, target, DeathCause::retaliation, id, true);
        return SkillResult::applied;
    }
} // namespace game_logic
