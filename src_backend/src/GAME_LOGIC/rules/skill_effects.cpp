#include "../game.hpp"
#include "death_resolver.hpp"

namespace game_logic {
    // Run only after the initiating callback has returned. Each victim's prevention
    // can drain passives before the next victim or the original skill's charge.
    FlowStep Game::apply_follow_up_effect() {
        auto& execution = resolution_.immediate;
        const auto& action = *execution.invocation;
        auto& effect = execution.effect;
        const auto actor = action.actor;
        active_actor_ = actor;
        active_skill_ = action.skill_id;
        DeathResolver deaths(*this);
        if (effect.invite_explosion) {
            events_.emplace_back(ExplosionInvitation{window(), *effect.invite_explosion});
            return FlowStep::finish_skill;
        }
        if (effect.interrupt) deaths.begin();
        if (effect.pursue) day_.pursuit = DuelPursuit{actor, execution.instance};
        if (effect.explosion != Explosion::none && day_protected(actor)) effect.interrupt = Continuation::resume_speech;
        // Only a successful election interrupt commits dawn before the announcement.
        if (effect.explosion != Explosion::none && effect.interrupt == Continuation::night && sheriff_election_window() && !night_.deferred_dawn) deaths.commit_dawn();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        publish_effect(action, effect);
        apply_day_damage(action, effect);
        return FlowStep::finish_skill;
    }

    void Game::publish_effect(const SkillInvocation& action, const FollowUp& effect) {
        announce_skill(action, effect.public_targets);
        if (effect.reveal_actor) reveal(action.actor);
    }

    void Game::apply_day_damage(const SkillInvocation& action, const FollowUp& effect) {
        DeathResolver deaths(*this);
        const auto actor = action.actor;
        if (effect.explosion != Explosion::none) {
            // A guarded explosion reveals and spends only the active skill.
            if (effect.explosion == Explosion::ordinary && !day_protected(actor)) invoke_passive(actor, SkillTrigger::self_destruction, false);
            deaths.submit({actor, DeathCause::self_destruct, false, actor, action.skill_id});
        }
        for (std::uint8_t i = 0; i < effect.victims.count && status() == GameStatus::running; ++i) {
            const auto victim = effect.victims.seats[i];
            if (effect.disable_death_skills && !day_protected(victim)) player(victim).death_skills_disabled = true;
            const DeathSource death{victim, effect.cause, false, actor, action.skill_id};
            if (effect.interrupt == Continuation::night && night_.deferred_dawn)
                deaths.reserve(death);
            else
                deaths.submit(death);
        }
    }
} // namespace game_logic
