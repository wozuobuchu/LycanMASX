#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::pure_white_inspection>::apply(SkillContext& context) {
        const auto& target = context.game.player(context.action.targets.seats[0]);
        const bool lethal = context.action.night >= 2 && !context.action.skill.lock()->enhanced &&
                            target.faction == WOLF_FACTION && target.observed_role != RoleId::cursed_fox;
        return context.inspect(Inspection::role, lethal);
    }
} // namespace game_logic
