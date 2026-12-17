#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::inspect_alignment>::apply(SkillContext& context) {
        return context.inspect(Inspection::alignment);
    }
} // namespace game_logic
