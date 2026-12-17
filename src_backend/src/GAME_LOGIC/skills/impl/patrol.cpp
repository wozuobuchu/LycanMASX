#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::patrol>::apply(SkillContext& context) {
        const auto& action = context.action;
        const auto& game = context.game;
        const auto count = game.seats_.size();
        context.effect.cause = DeathCause::patrol;
        context.effect.disable_death_skills = action.at_night;
        for (std::size_t distance = 1; distance < count; ++distance) {
            const auto offset = action.direction == Choice::counterclockwise ? count - distance : distance;
            const auto next = static_cast<SeatId>((action.actor + offset) % count);
            if (!game.alive(next) || game.player(next).faction != WOLF_FACTION) continue;
            context.effect.victims.remember(next);
            break;
        }
        // Even an empty patrol is publicly announced and consumes the response.
        return SkillResult::pending;
    }
} // namespace game_logic
