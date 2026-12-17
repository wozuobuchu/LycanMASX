#include "../skill_context.hpp"

#include <algorithm>

namespace game_logic {
    SkillResult Skill<SkillId::hunt>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        const auto servant = std::find_if(game.persistent_.servants.begin(), game.persistent_.servants.end(), [&](const auto& entry) { return entry.target == target; });
        if (servant != game.persistent_.servants.end())
            game.persistent_.servants.erase(servant);
        else
            game.add_damage(actor, game.player(target).faction == WOLF_FACTION ? target : actor, DeathCause::hunt, id);
        return SkillResult::applied;
    }
} // namespace game_logic
