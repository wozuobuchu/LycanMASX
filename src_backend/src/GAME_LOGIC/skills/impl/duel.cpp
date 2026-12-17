#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::duel>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        if (g.phase() == Phase::tie_speech && g.day_.vote_kind == VoteKind::sheriff) return CommandError::wrong_phase;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::duel>::apply(SkillContext& context) {
        // A missed duel can turn its good target into a wolf when the duelist dies.
        const auto target = context.action.targets.seats[0];
        const bool wolf = context.game.player(target).faction == WOLF_FACTION;
        auto& effect = context.effect;
        effect.interrupt = wolf ? Continuation::night : Continuation::resume_speech;
        effect.public_targets = context.action.targets;
        effect.cause = DeathCause::duel;
        effect.victims.remember(wolf ? target : context.action.actor);
        return SkillResult::pending;
    }
} // namespace game_logic
