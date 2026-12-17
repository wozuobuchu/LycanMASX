#include "../skill_context.hpp"

#include <algorithm>

namespace game_logic {
    CommandError Skill<SkillId::enslave>::check(const Game& g, SeatId actor, const UseSkill&, const SkillState&) {
        if (std::ranges::any_of(g.persistent_.servants, [actor](const auto& servant) { return servant.actor == actor; }))
            return CommandError::skill_unavailable;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::enslave>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto target = invocation.targets.seats[0];
        game.persistent_.servants.push_back({actor, target, static_cast<std::uint16_t>(game.state_.phase.night + 1)});
        return SkillResult::applied;
    }
} // namespace game_logic
