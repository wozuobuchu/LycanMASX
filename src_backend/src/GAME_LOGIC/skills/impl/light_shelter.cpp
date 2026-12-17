#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::light_shelter>::apply(SkillContext& context) {
        return context.protect_targets(Defense::shelter);
    }
} // namespace game_logic
