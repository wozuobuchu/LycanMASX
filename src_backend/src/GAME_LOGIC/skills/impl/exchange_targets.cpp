#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::exchange_targets>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto& targets = invocation.targets;
        const auto target = invocation.targets.seats[0];
        if (game.persistent_.exchanged_seats.contains(target) || game.persistent_.exchanged_seats.contains(targets.seats[1])) return SkillResult::ineffective;
        game.persistent_.exchanged_seats.insert(target);
        game.persistent_.exchanged_seats.insert(targets.seats[1]);
        game.night_.exchanges[target] = targets.seats[1];
        game.night_.exchanges[targets.seats[1]] = target;
        return SkillResult::applied;
    }
} // namespace game_logic
