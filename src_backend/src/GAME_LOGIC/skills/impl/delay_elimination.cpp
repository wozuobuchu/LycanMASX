#include "../skill_context.hpp"

#include <algorithm>

namespace game_logic {
    bool Skill<SkillId::delay_elimination>::prevents(const Game& g, const DeathSource& death, const SkillState& instance, const DeathPreview*) {
        if (g.player(death.seat).death_skills_disabled) return false;
        if (instance.origin_role == RoleId::white_cat) return true;
        if (instance.origin_role != RoleId::red_moon_apostle || death.cause != DeathCause::exile) return false;
        return std::ranges::none_of(g.living(), [&](auto seat) {
            return seat != death.seat && g.player(seat).faction == WOLF_FACTION;
        });
    }

    SkillResult Skill<SkillId::delay_elimination>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        auto& owner = game.player(actor);
        const auto instance = invocation.skill.lock();
        owner.life = LifeState::delayed_elimination;
        if (instance->origin_role == RoleId::white_cat) {
            game.announce_skill(invocation);
            game.reveal(actor);
            owner.delayed_until_day = static_cast<std::uint32_t>(game.state_.phase.day) + (game.day_.resolving_exile ? 1u : 0u);
        } else
            owner.delayed_until_night = static_cast<std::uint16_t>(game.state_.phase.night + 1);
        return SkillResult::applied;
    }
} // namespace game_logic
