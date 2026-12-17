#include "../game.hpp"
#include "death_resolver.hpp"

namespace game_logic {
    // Run only after the initiating callback has returned. Each victim's prevention
    // can drain passives before the next victim or the original skill's charge.
    FlowStep Game::apply_follow_up_effect() {
        const auto& execution = resolution_.immediate;
        const auto& action = *execution.invocation;
        const auto& effect = execution.effect;
        const auto actor = action.actor;
        active_actor_ = actor;
        active_skill_ = action.skill_id;
        DeathResolver deaths(*this);
        if (effect.interrupt) deaths.begin();
        // Only a successful election interrupt commits dawn before the announcement.
        if (effect.explosion != Explosion::none && sheriff_election_window() && !night_.deferred_dawn) deaths.commit_dawn();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        announce_skill(action, effect.public_targets);
        reveal(actor);
        if (effect.explosion != Explosion::none) {
            if (effect.explosion == Explosion::ordinary) invoke_passive(actor, SkillTrigger::self_destruction, false);
            deaths.submit({actor, DeathCause::self_destruct, false, actor, action.skill_id});
        }
        for (std::uint8_t i = 0; i < effect.victims.count && status() == GameStatus::running; ++i) {
            const auto victim = effect.victims.seats[i];
            if (effect.disable_death_skills) player(victim).death_skills_disabled = true;
            const DeathSource death{victim, effect.cause, false, actor, action.skill_id};
            if (effect.interrupt == Continuation::night && night_.deferred_dawn)
                deaths.reserve(death);
            else
                deaths.submit(death);
        }
        return FlowStep::finish_skill;
    }
} // namespace game_logic
