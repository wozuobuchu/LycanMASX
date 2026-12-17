#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::awakened_shoot>::apply(SkillContext& context) {
        return context.strike(DeathCause::shot);
    }
} // namespace game_logic
