#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::awakened_charm>::check(const Game& g, SeatId, const UseSkill&, const SkillState& instance) {
        if (instance.last_used_night && g.state_.phase.night - *instance.last_used_night <= 1) return CommandError::resource_exhausted;
        return !g.definition_.game_template.rules.first_night_charm && g.state_.phase.night == 1 ? CommandError::wrong_phase : CommandError::none;
    }

    SkillResult Skill<SkillId::awakened_charm>::apply(SkillContext& context) {
        return context.bind(LinkKind::substitute);
    }
} // namespace game_logic
