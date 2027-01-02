#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::awakened_duel>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        return g.sheriff_election_window() ? CommandError::wrong_phase : CommandError::none;
    }

    FollowUp Skill<SkillId::awakened_duel>::challenge(const Game& g, SeatId knight, SeatId target) {
        FollowUp effect;
        // Save the original speech even on a hit. A subsequent challenge can still miss.
        effect.interrupt = Continuation::resume_speech;
        effect.public_targets.remember(target);
        effect.cause = DeathCause::duel;
        effect.pursue = g.player(target).faction == WOLF_FACTION;
        if (!effect.pursue) effect.victims.remember(knight);
        effect.victims.remember(target);
        return effect;
    }

    SkillResult Skill<SkillId::awakened_duel>::apply(SkillContext& context) {
        context.effect = challenge(context.game, context.action.actor, context.action.targets.seats[0]);
        return SkillResult::pending;
    }
} // namespace game_logic
