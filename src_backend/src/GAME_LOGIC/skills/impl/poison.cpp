#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::poison>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.apply_poison(actor, targets.seats[index], id);
        return SkillResult::applied;
    }
} // namespace game_logic
