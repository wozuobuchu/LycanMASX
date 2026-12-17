#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::weaken>::apply(SkillContext& context) {
        return context.mark_modifier(ModifierKind::weaken);
    }
} // namespace game_logic
