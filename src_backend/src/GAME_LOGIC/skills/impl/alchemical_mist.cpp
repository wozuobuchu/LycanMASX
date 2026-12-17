#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::alchemical_mist>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        auto targets = invocation.targets;
        if (game.night_.mist_targets.count) {
            SeatTargets intersection;
            for (std::uint8_t i = 0; i < targets.count; ++i)
                if (game.night_.mist_targets.contains(targets.seats[i])) intersection.seats[intersection.count++] = targets.seats[i];
            if (!intersection.count) return SkillResult::ineffective;
            targets = intersection;
        }
        game.night_.mist_targets = targets;
        return SkillResult::applied;
    }
} // namespace game_logic
