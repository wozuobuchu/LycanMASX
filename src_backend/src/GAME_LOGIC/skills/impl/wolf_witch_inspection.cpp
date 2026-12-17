#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::wolf_witch_inspection>::apply(SkillContext& context) {
        const auto& target = context.game.player(context.action.targets.seats[0]);
        if (target.faction == WOLF_FACTION) return SkillResult::ineffective;
        return context.inspect(Inspection::role, context.action.night >= 2 && target.observed_role == RoleId::pure_white_maiden);
    }
} // namespace game_logic
