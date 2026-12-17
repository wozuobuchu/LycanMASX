#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::cursed_fox_survival>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        game.night_.knife_immune.insert(actor);
        return SkillResult::applied;
    }
} // namespace game_logic
