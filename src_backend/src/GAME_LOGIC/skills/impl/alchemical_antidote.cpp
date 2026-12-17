#include "../../rules/death_resolver.hpp"
#include "../skill_context.hpp"

#include <algorithm>

namespace game_logic {
    CommandError Skill<SkillId::alchemical_antidote>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState&) {
        const auto target = action.targets.seats[0];
        if (g.night_.wolf_target != target || (target == actor && g.state_.phase.night != 1)) return CommandError::invalid_target;
        const auto team_hit = [target](const auto& death) { return death.team_attack() && death.seat == target; };
        if (std::ranges::none_of(g.death_batch_.pending, team_hit)) return CommandError::invalid_target;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::alchemical_antidote>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        return DeathResolver(game).rescue(invocation.targets.seats[0]) ? SkillResult::applied : SkillResult::ineffective;
    }
} // namespace game_logic
