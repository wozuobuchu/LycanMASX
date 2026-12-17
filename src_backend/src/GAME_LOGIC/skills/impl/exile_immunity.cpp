#include "../skill_context.hpp"

namespace game_logic {
    bool Skill<SkillId::exile_immunity>::prevents(const Game&, const DeathSource& death, const SkillState&, const DeathPreview*) {
        return death.cause == DeathCause::exile;
    }

    SkillResult Skill<SkillId::exile_immunity>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        auto& owner = game.player(actor);
        game.announce_skill(invocation);
        game.reveal(actor);
        owner.can_vote = false;
        if (game.state_.sheriff.holder == actor) {
            game.change_badge({}, "lost_vote_right");
        }
        return SkillResult::applied;
    }
} // namespace game_logic
