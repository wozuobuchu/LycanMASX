#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::choose_idol>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        if (g.state_.phase.night != 1) return CommandError::wrong_phase;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::choose_idol>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        auto& owner = game.player(invocation.actor);
        const auto target = invocation.targets.seats[0];
        owner.idol = target;
        owner.selected_idol = invocation.selected_targets.seats[0];
        return SkillResult::applied;
    }
} // namespace game_logic
