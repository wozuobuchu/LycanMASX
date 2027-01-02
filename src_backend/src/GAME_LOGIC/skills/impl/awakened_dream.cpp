#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::awakened_dream>::apply(SkillContext& context) {
        const auto& action = context.action;
        if (action.night >= 2)
            context.game.night_.dreams.push_back({action.actor, action.selected_targets.seats[0], action.targets.seats[0], action.skill.lock()->instance_id});
        return context.protect_targets(Defense::awakened_dream);
    }
} // namespace game_logic
