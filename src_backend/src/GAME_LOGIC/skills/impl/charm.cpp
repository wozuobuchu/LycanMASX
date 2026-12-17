#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::charm>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        return !g.definition_.game_template.rules.first_night_charm && g.state_.phase.night == 1 ? CommandError::wrong_phase : CommandError::none;
    }

    bool Skill<SkillId::charm>::ready(const Game& g, SeatId actor, const SkillState&) {
        return g.player(actor).current_role != RoleId::wolf_beauty || !g.night_.disrupted_wolves.contains(actor);
    }

    SkillResult Skill<SkillId::charm>::apply(SkillContext& context) {
        return context.bind(LinkKind::charm);
    }
} // namespace game_logic
