#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::self_destruct_attack>::apply(SkillContext& context) {
        context.effect.interrupt = Continuation::night;
        context.effect.explosion = Explosion::cancel_election;
        return context.strike(DeathCause::self_destruct_attack);
    }
} // namespace game_logic
