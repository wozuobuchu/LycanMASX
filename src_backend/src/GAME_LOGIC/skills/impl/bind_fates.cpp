#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::bind_fates>::apply(SkillContext& context) {
        return context.bind(LinkKind::fate);
    }
} // namespace game_logic
