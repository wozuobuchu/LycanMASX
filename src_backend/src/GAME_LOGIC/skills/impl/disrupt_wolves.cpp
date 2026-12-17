#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::disrupt_wolves>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction == WOLF_FACTION) game.night_.disrupted_wolves.insert(target);
        return SkillResult::applied;
    }
} // namespace game_logic
