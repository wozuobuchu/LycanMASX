#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::inspect_exiled_player>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        if (game.persistent_.previous_exile) game.learn(actor, invocation.window_id, InspectionReport{*game.persistent_.previous_exile, {}, game.player(*game.persistent_.previous_exile).faction});
        return SkillResult::applied;
    }
} // namespace game_logic
