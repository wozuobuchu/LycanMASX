#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::inspect_role>::apply(SkillContext& context) {
        return context.inspect(Inspection::role);
    }
} // namespace game_logic
