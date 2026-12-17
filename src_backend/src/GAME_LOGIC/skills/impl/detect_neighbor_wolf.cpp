#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::detect_neighbor_wolf>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        bool found = false;
        if (game.night_.dawn_survivors[actor])
            for (const int direction : {-1, 1}) {
                for (std::size_t distance = 1; distance < game.seats_.size(); ++distance) {
                    const auto next = static_cast<SeatId>((actor + (direction < 0 ? game.seats_.size() - distance : distance)) % game.seats_.size());
                    if (!game.night_.dawn_survivors[next]) continue;
                    found = found || game.player(next).faction == WOLF_FACTION;
                    break;
                }
            }
        game.persistent_.bear_roared = game.persistent_.bear_roared.value_or(false) || found;
        return SkillResult::applied;
    }
} // namespace game_logic
