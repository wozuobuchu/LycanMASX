#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::copy_skill>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        auto& owner = game.player(invocation.actor);
        const auto target = invocation.targets.seats[0];
        owner.observed_role = game.player(target).dealt_role;
        owner.copy_source = invocation.selected_targets.seats[0];
        game.learn(actor, invocation.window_id, InspectionReport{*owner.copy_source, game.player(target).dealt_role, {}});
        game.night_.pending_copies[actor] = game.player(target).dealt_role;
        return SkillResult::applied;
    }
} // namespace game_logic
