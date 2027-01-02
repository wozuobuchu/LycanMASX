#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::induce_explosion>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        return g.sheriff_election_window() ? CommandError::wrong_phase : CommandError::none;
    }

    SkillResult Skill<SkillId::induce_explosion>::apply(SkillContext& context) {
        context.effect.interrupt = Continuation::resume_speech;
        context.effect.invite_explosion = context.action.targets.seats[0];
        return SkillResult::pending;
    }
} // namespace game_logic
