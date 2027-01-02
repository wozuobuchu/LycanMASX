#include "../game.hpp"
#include "death_resolver.hpp"

namespace game_logic {
    FlowStep Game::answer_induction(SeatId actor, SeatId target) {
        // This is a response, not a use of any skill the invited player owns.
        events_.emplace_back(InducedExplosion{window(), actor, target});
        DeathResolver deaths(*this);
        deaths.begin();
        deaths.submit({actor, DeathCause::self_destruct, false, actor, SkillId::induce_explosion});
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        const bool exploded = !election_eligible(actor);
        if (exploded) {
            resolution_.continuation = Continuation::night;
            day_.suspended_speech.reset();
            day_.voting.reset();
        }
        // The accompanying strike survives prevention of the explosion itself.
        const DeathSource hit{target, DeathCause::self_destruct_attack, false, actor, SkillId::induce_explosion};
        if (exploded && night_.deferred_dawn)
            deaths.reserve(hit);
        else
            deaths.submit(hit);
        return settle_interrupt();
    }

    FlowStep Game::pursue_duel(SeatId target) {
        const auto [actor, skill] = day_.pursuit.value();
        // Only the initial challenge spends a game use. Later choices extend this same history.
        const auto effect = Skill<SkillId::awakened_duel>::challenge(*this, actor, target);
        skill->selections.record_selection(effect.public_targets, state_.phase.night);
        skill->selections.record_success(target, state_.phase.night, true);
        SkillInvocation strike;
        strike.actor = actor;
        strike.skill_id = skill->skill_id;
        publish_effect(strike, effect);
        if (!effect.pursue) day_.pursuit.reset();
        apply_day_damage(strike, effect);
        return settle_interrupt();
    }

    FlowStep Game::finish_pursuit() {
        day_.pursuit.reset();
        day_.suspended_speech.reset();
        day_.voting.reset();
        resolution_.continuation = Continuation::night;
        // The same batch owns all outstanding badges and speeches, including those from earlier hits.
        return settle_interrupt();
    }
} // namespace game_logic
