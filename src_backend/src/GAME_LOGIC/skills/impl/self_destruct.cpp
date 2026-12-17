#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::self_destruct>::apply(SkillContext& context) {
        context.effect.interrupt = Continuation::night;
        context.effect.explosion = Explosion::ordinary;
        return SkillResult::pending;
    }
} // namespace game_logic
