#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::grant_skill>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction == WOLF_FACTION)
            game.add_damage(actor, actor, DeathCause::backlash, id);
        else {
            auto gift = game.grant_skill(target, *invocation.selected_skill, SkillOrigin::granted, actor);
            gift->remaining_uses = std::uint16_t{1};
            gift->anonymous_source = true;
            game.learn(target, invocation.window_id, SkillReceived{skill_definition(gift->skill_id).key, gift->wire_id});
        }
        return SkillResult::applied;
    }
} // namespace game_logic
