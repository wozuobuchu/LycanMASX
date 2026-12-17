#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::protect>::apply(SkillContext& context) {
        return context.protect_targets(Defense::guard);
    }
} // namespace game_logic
