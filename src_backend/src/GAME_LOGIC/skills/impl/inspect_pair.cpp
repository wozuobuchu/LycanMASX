#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::inspect_pair>::apply(SkillContext& context) {
        return context.inspect(Inspection::pair);
    }
} // namespace game_logic
