#include "builtin_skill_effects.hpp"
#include "../game.hpp"

#include <algorithm>
#include <utility>

namespace game_logic {
    void Game::announce_skill(const SkillInvocation& invocation, SeatTargets public_targets) {
        events_.emplace_back(game_sync::PublicSkillUsed{window(), definition_.skills->at(invocation.skill_id).key,
                                                       invocation.actor, public_targets});
    }

    CommandResult BuiltinSkillEffects::explode(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        if (game.sheriff_election_window() && !game.deferred_dawn_) game.commit_dawn();
        game.announce_skill(invocation);
        game.reveal(actor);
        if (game.has_ability(actor, SkillId::seal_deities)) game.invoke_passive(actor, SkillId::seal_deities, SkillTrigger::self_destruction, false);
        game.eliminate({actor, DeathCause::self_destruct, false, true, actor, id});
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::carry_on_explosion(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        const auto target = invocation.targets.seats[0];
        if (game.sheriff_election_window() && !game.deferred_dawn_) game.commit_dawn();
        game.announce_skill(invocation, targets);
        game.reveal(actor);
        game.eliminate({actor, DeathCause::self_destruct, false, false, actor, id});
        if (game.deferred_dawn_)
            game.death_batch_.pending.push_back(game.reserve_death({target, DeathCause::self_destruct_attack, false, false, actor, id}));
        else
            game.eliminate({target, DeathCause::self_destruct_attack, false, false, actor, id});
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::duel(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        const auto target = invocation.targets.seats[0];
        game.announce_skill(invocation, targets);
        game.reveal(actor);
        const bool hit_wolf = game.player(target).faction == WOLF_FACTION;
        const DeathSource death{hit_wolf ? target : actor, DeathCause::duel, false, true, actor, id};
        if (hit_wolf && game.deferred_dawn_)
            game.death_batch_.pending.push_back(game.reserve_death(death));
        else
            game.eliminate(death);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::shoot(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        const auto& targets = invocation.targets;
        game.announce_skill(invocation, targets);
        game.reveal(actor);
        for (std::uint8_t index = 0; index < targets.count; ++index)
            game.eliminate({targets.seats[index], DeathCause::shot, false, true, actor, id});
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::patrol(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        auto& owner = game.player(actor);
        const auto id = invocation.skill_id;
        game.announce_skill(invocation);
        game.reveal(actor);
        for (std::size_t distance = 1; distance < game.seats_.size(); ++distance) {
            const auto next = static_cast<SeatId>((actor + (invocation.direction == Choice::counterclockwise ? game.seats_.size() - distance : distance)) % game.seats_.size());
            if (!game.alive(next) || game.player(next).faction != WOLF_FACTION) continue;
            if (owner.death_at_night) game.player(next).death_skills_disabled = true;
            game.eliminate({next, DeathCause::patrol, false, true, actor, id});
            break;
        }
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::reveal_fool(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        auto& owner = game.player(actor);
        game.announce_skill(invocation);
        game.reveal(actor);
        owner.can_vote = false;
        if (game.state_.sheriff.holder == actor) {
            game.change_badge({}, "lost_vote_right");
        }
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::reveal_awakened_fool(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        game.announce_skill(invocation);
        game.reveal(actor);
        if (auto body = game.companion_skill(actor, *instance, SkillId::secret_body)) body->remaining_uses = std::uint16_t{0};
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::delay_death(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        auto& owner = game.player(actor);
        const auto instance = invocation.skill.lock();
        owner.life = LifeState::delayed_elimination;
        if (instance->origin_role == RoleId::white_cat) {
            game.announce_skill(invocation);
            game.reveal(actor);
            owner.delayed_until_day = static_cast<std::uint32_t>(game.state_.phase.day) + (game.resolving_exile_ ? 1u : 0u);
        } else
            owner.delayed_until_night = static_cast<std::uint16_t>(game.state_.phase.night + 1);
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::restart_ballot(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        game.announce_skill(invocation);
        game.reveal(actor);
        game.completed_vote_.reset();
        game.state_.voting.reset();
        game.prince_offered_ = true;
        return {CommandError::none, true};
    }

    CommandResult BuiltinSkillEffects::retaliate_against_voters(Game& game, const SkillInvocation& invocation) {
        const auto actor = invocation.actor;
        const auto id = invocation.skill_id;
        game.announce_skill(invocation);
        game.reveal(actor);
        std::vector<SeatId> victims;
        if (game.completed_vote_)
            for (const auto& vote : game.completed_vote_->votes)
                if (vote.target == actor && vote.submission == VoteSubmission::cast && game.alive(vote.voter)) victims.push_back(vote.voter);
        const auto wolf_last = [&](SeatId seat) {
            return game.definition_.game_template.rules.puffer_good_first && game.player(seat).faction == WOLF_FACTION;
        };
        std::ranges::sort(victims, {}, [&](SeatId seat) { return std::pair{wolf_last(seat), seat}; });
        for (auto victim : victims)
            game.eliminate({victim, DeathCause::retaliation, false, true, actor, id});
        return {CommandError::none, true};
    }
} // namespace game_logic
