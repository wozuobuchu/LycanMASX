#include "../skill_context.hpp"

namespace game_logic {
    CommandError Skill<SkillId::antidote>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState&) {
        const auto self_save = g.definition_.game_template.rules.witch_self_save;
        if (action.targets.contains(actor) && self_save != SelfSavePolicy::allowed &&
            !(self_save == SelfSavePolicy::first_night_only && g.state_.phase.night == 1)) return CommandError::invalid_target;
        const auto wounds = g.antidote_targets();
        for (std::uint8_t index = 0; index < action.targets.count; ++index)
            if (!wounds.contains(action.targets.seats[index])) return CommandError::invalid_target;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::antidote>::apply(SkillContext& context) {
        return context.protect_targets(Defense::antidote);
    }
} // namespace game_logic
