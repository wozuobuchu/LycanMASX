#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::dream>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (instance->last_used_night && *instance->last_used_night + 1 == game.state_.phase.night &&
            instance->previous_effect_targets.count && instance->previous_effect_targets.seats[0] == target)
            game.add_damage(actor, target, DeathCause::dream, id, false, instance->instance_id);
        context.protect_targets(Defense::dream);
        return context.bind(LinkKind::dream);
    }
} // namespace game_logic
