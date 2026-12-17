#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::fear>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto target = invocation.targets.seats[0];
        game.night_.suppressed.insert(target);
        if (game.player(target).faction == WOLF_FACTION) game.night_.wolf_pack_feared = true;
        return SkillResult::applied;
    }
} // namespace game_logic
