#include "../skill_context.hpp"

namespace game_logic {
    bool Skill<SkillId::awakened_protect>::ready(const Game& g, SeatId, const SkillState& instance) {
        return instance.last_used_night != g.state_.phase.night;
    }

    CommandError Skill<SkillId::awakened_protect>::check(const Game& g, SeatId, const UseSkill&, const SkillState&) {
        return g.sheriff_election_window() ? CommandError::wrong_phase : CommandError::none;
    }

    SkillResult Skill<SkillId::awakened_protect>::apply(SkillContext& context) {
        if (context.action.at_night) return context.protect_targets(Defense::awakened_guard);
        context.game.day_.guarded.remember(context.action.targets.seats[0]);
        return SkillResult::applied;
    }

    bool Game::day_protected(SeatId seat) const {
        return night_.dawn_protections[seat].awakened_guard || day_.guarded.contains(seat);
    }
} // namespace game_logic
