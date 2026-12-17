#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::restart_vote>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        game.announce_skill(invocation);
        game.reveal(actor);
        game.day_.completed_vote.reset();
        game.day_.voting.reset();
        game.day_.prince_offered = true;
        return SkillResult::applied;
    }
} // namespace game_logic
