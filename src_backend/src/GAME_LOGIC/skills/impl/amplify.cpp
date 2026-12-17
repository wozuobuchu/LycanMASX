#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::amplify>::apply(SkillContext& context) {
        return context.mark_modifier(ModifierKind::amplify);
    }
} // namespace game_logic
