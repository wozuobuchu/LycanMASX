#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::redirect_to_caster>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto instance = invocation.skill.lock();
        const auto target = invocation.targets.seats[0];
        if (!game.night_.reflections.try_emplace(target, instance).second) return SkillResult::ineffective;
        return SkillResult::applied;
    }
} // namespace game_logic
