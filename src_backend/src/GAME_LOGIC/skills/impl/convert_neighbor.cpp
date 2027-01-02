#include "../skill_context.hpp"

namespace game_logic {
    bool Skill<SkillId::convert_neighbor>::ready(const Game& g, SeatId, const SkillState&) {
        return g.state_.phase.night == 1;
    }

    CommandError Skill<SkillId::convert_neighbor>::check(const Game& g, SeatId actor, const UseSkill& action, const SkillState&) {
        const auto target = action.targets.seats[0];
        if (g.player(actor).known_wolves.contains(target)) return CommandError::invalid_target;
        // Check the two living neighbours of the selected seat, including unrecognized wolves.
        // The selected player's own faction cannot filter the menu or affect the command result.
        const auto count = g.seats_.size();
        for (const int direction : {-1, 1}) {
            for (std::size_t distance = 1; distance < count; ++distance) {
                const auto other = static_cast<SeatId>((target + (direction < 0 ? count - distance : distance)) % count);
                if (!g.alive(other)) continue;
                if (g.player(other).faction == WOLF_FACTION) return CommandError::none;
                break;
            }
        }
        return CommandError::invalid_target;
    }

    SkillResult Skill<SkillId::convert_neighbor>::apply(SkillContext& context) {
        const auto& action = context.action;
        context.game.night_.pending_conversions.emplace_back(action.actor, action.targets.seats[0]);
        return SkillResult::applied;
    }
} // namespace game_logic
