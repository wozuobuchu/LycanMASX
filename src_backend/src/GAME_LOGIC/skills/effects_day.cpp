#include "../game.hpp"
#include "builtin_skill_effects.hpp"

#include <algorithm>
#include <utility>

namespace game_logic {
    void Game::announce_skill(const SkillInvocation& invocation, SeatTargets public_targets) {
        events_.emplace_back(game_sync::PublicSkillUsed{window(), definition_.skills->at(invocation.skill_id).key, invocation.actor, public_targets});
    }

    SkillResult BuiltinSkillEffects::explode(Game&, const SkillInvocation&) {
        return SkillResult::explode;
    }

    SkillResult BuiltinSkillEffects::carry_on_explosion(Game&, const SkillInvocation&) {
        return SkillResult::carry_on_explosion;
    }

    SkillResult BuiltinSkillEffects::duel(Game&, const SkillInvocation&) {
        return SkillResult::duel;
    }

    SkillResult BuiltinSkillEffects::shoot(Game&, const SkillInvocation&) {
        return SkillResult::shoot;
    }

    SkillResult BuiltinSkillEffects::patrol(Game&, const SkillInvocation&) {
        return SkillResult::patrol;
    }

    SkillResult BuiltinSkillEffects::reveal_fool(Game& game, const SkillInvocation& invocation) {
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

    SkillResult BuiltinSkillEffects::reveal_awakened_fool(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        game.announce_skill(invocation);
        game.reveal(actor);
        if (auto body = game.companion_skill(actor, *instance, SkillId::secret_body)) body->remaining_uses = std::uint16_t{0};
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::delay_death(Game& game, const SkillInvocation& invocation) {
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

    SkillResult BuiltinSkillEffects::restart_ballot(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        game.announce_skill(invocation);
        game.reveal(actor);
        game.day_.completed_vote.reset();
        game.day_.voting.reset();
        game.day_.prince_offered = true;
        return SkillResult::applied;
    }

    SkillResult BuiltinSkillEffects::retaliate_against_voters(Game&, const SkillInvocation&) {
        return SkillResult::retaliate_against_voters;
    }
} // namespace game_logic
