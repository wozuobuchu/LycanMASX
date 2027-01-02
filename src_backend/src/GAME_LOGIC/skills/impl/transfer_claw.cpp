#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::transfer_claw>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance) {
        if (!g.player(actor).known_wolves.contains(action.targets.seats[0])) return CommandError::invalid_target;
        if (!g.instance_ready(actor, g.companion_skill(actor, instance, SkillId::awakened_shoot), true)) return CommandError::resource_exhausted;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::transfer_claw>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction != WOLF_FACTION) return SkillResult::ineffective;
        const auto claws = game.companion_skill(actor, *instance, SkillId::awakened_shoot);
        if (!game.instance_ready(actor, claws, true) || !claws->remaining_uses) return SkillResult::ineffective;
        --*claws->remaining_uses;
        auto gift = game.grant_skill(target, SkillId::shoot, SkillOrigin::granted, actor);
        gift->remaining_uses = std::uint16_t{1};
        game.remember_acquisition(target, *gift);
        return SkillResult::applied;
    }
} // namespace game_logic
