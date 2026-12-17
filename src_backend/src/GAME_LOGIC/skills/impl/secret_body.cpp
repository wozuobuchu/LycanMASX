#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::secret_body>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        const auto& targets = invocation.targets;
        // A loan returns before alchemy. Charge the permanent pair only if the shield absorbs damage.
        const auto budget = [](const std::shared_ptr<SkillState>& skill) {
            return skill && skill->origin == SkillOrigin::borrowed ? skill->borrowed_from.lock() : skill;
        };
        const auto immunity = game.companion_skill(actor, *instance, SkillId::awakened_exile_immunity);
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.night_.secret_bodies.push_back({actor, targets.seats[index], budget(instance), budget(immunity)});
        return SkillResult::applied;
    }
} // namespace game_logic
