#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::crow_curse>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        ++game.day_.crow_votes.at(invocation.targets.seats[0]);
        return SkillResult::applied;
    }
} // namespace game_logic
