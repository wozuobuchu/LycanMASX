#include "../game.hpp"
#include "death_resolver.hpp"

#include <limits>
#include <utility>

namespace game_logic {
    void Game::finish(GameOutcome outcome) noexcept {
        state_.outcome = std::move(outcome);
        state_.status = GameStatus::finished;
        state_.phase.phase = Phase::finished;
        window_.deadline.reset();
        day_.voting.reset();
        day_.speaking.reset();
        window_.decisions.clear();
        window_.choice_actor.reset();
        death_batch_.clear();
    }

    void Game::open_choice(Phase phase, SeatId actor, std::shared_ptr<SkillState> skill) {
        auto timeout = duration(phase);
        if (phase == Phase::last_words && (death_batch_.induced_exploder == actor || death_batch_.death_of(actor).cause == DeathCause::self_destruct))
            timeout = definition_.game_template.rules.self_destruct_last_words_duration;
        day_.speaking.reset();
        open_window(phase, timeout, phase == Phase::last_words ? std::optional{actor} : std::nullopt);
        window_.choice_actor = actor;
        window_.choice_skill = std::move(skill);
        if (phase != Phase::last_words) add_decision({{actor}, 1});
    }

    DecisionId Game::add_decision(SeatTargets actors) {
        if (next_decision_ == std::numeric_limits<DecisionId>::max()) throw RuleFailure{FailureKind::progression};
        const auto id = next_decision_++;
        window_.decisions.push_back({id, actors});
        return id;
    }

    FlowStep Game::resolve_deaths() {
        DeathResolver deaths(*this);
        deaths.settle_pending();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        if (deaths.should_resume_speech()) return FlowStep::resume_speech;
        if (deaths.offer_death_skill()) return FlowStep::wait_for_input;
        if (deaths.resolve_victory()) return FlowStep::wait_for_input;
        if (day_.pursuit) {
            const auto& [actor, skill] = *day_.pursuit;
            if (!alive(actor) || !owns_skill(actor, skill)) return finish_pursuit();
            open_choice(Phase::duel_pursuit, actor, skill);
            return FlowStep::wait_for_input;
        }
        if (deaths.offer_badge()) return FlowStep::wait_for_input;
        if (deaths.offer_last_words()) return FlowStep::wait_for_input;
        return finish_death_batch();
    }

    FlowStep Game::finish_death_batch() {
        death_batch_.clear();
        window_.decisions.clear();
        window_.choice_actor.reset();
        switch (resolution_.continuation) {
            case Continuation::day:
                return FlowStep::begin_day;
            case Continuation::resume_speech:
                return FlowStep::resume_speech;
            case Continuation::exile:
                return open_vote(VoteKind::exile, living(true), 0);
            case Continuation::night:
                return FlowStep::begin_night;
            default:
                throw RuleFailure{FailureKind::invalid_state};
        }
    }
    void Game::suspend_speech(Continuation next) {
        if (!day_.speaking || day_.suspended_speech) throw RuleFailure{FailureKind::invalid_state};
        resolution_.continuation = next;
        if (next == Continuation::resume_speech) day_.suspended_speech = SuspendedSpeech{phase(), *day_.speaking};
        day_.speaking.reset();
    }

    void Game::record_explosion(Explosion explosion) {
        day_.voting.reset();
        if (!sheriff_election_window()) return;
        const bool double_explosion = definition_.game_template.rules.sheriff_badge_explosion == BadgeExplosionPolicy::double_explosion;
        ++election_.explosions;
        if (explosion != Explosion::cancel_election && election_.explosions < (double_explosion ? 2 : 1)) return;
        election_.pending = false;
        const std::uint16_t round = phase() == Phase::tie_speech ? 1 : 0;
        events_.emplace_back(VoteResult{window(), VoteKind::sheriff, round, "no_sheriff", {}});
        change_badge({}, "election_cancelled");
    }

    FlowStep Game::continue_interrupt(const FollowUp& effect) {
        suspend_speech(*effect.interrupt);
        if (effect.invite_explosion) {
            open_choice(Phase::induced_explosion, *effect.invite_explosion);
            return FlowStep::wait_for_input;
        }
        if (effect.explosion != Explosion::none && effect.interrupt == Continuation::night) record_explosion(effect.explosion);
        return settle_interrupt();
    }

    FlowStep Game::settle_interrupt() {
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        if (night_.deferred_dawn && (resolution_.continuation == Continuation::night || day_.pursuit)) {
            // Public follows precede rescue, but their responses wait for dawn.
            DeathResolver(*this).settle_public_follows();
            if (status() != GameStatus::running) return FlowStep::wait_for_input;
            night_.resume_after_alchemy = true;
            return offer_alchemy() ? FlowStep::wait_for_input : FlowStep::finish_alchemy;
        }
        window_.decisions.clear();
        window_.choice_actor.reset();
        return FlowStep::resolve_deaths;
    }

    FlowStep Game::resume_speech() {
        const auto suspended = std::exchange(day_.suspended_speech, {});
        if (!suspended) throw RuleFailure{FailureKind::invalid_state};
        if (election_.pending && election_.candidates.size() <= 1) {
            state_.phase.phase = suspended->phase;
            return FlowStep::finish_election;
        }
        const auto& turn = suspended->turn;
        // Recheck eligibility in open_speeches, including the interrupted speaker.
        return open_speeches({turn.order.seats.begin() + turn.next_index, turn.order.seats.begin() + turn.order.count}, suspended->phase);
    }

    FlowStep Game::finish_choice() {
        if (phase() == Phase::dream_execution) return finish_dream_execution(false);
        if (phase() == Phase::duel_pursuit) return finish_pursuit();
        if (phase() == Phase::induced_explosion) return FlowStep::resume_speech;
        if (state_.phase.phase == Phase::alchemy) {
            return offer_alchemy() ? FlowStep::wait_for_input : FlowStep::finish_alchemy;
        }
        if (state_.phase.phase == Phase::before_exile) {
            state_.phase.phase = Phase::exile_vote;
            return FlowStep::finish_vote;
        }
        if (state_.phase.phase == Phase::after_vote) {
            if (offer_vote_skills(Phase::after_vote)) return FlowStep::wait_for_input;
            day_.completed_vote.reset();
        }
        window_.choice_skill.reset();
        if (state_.phase.phase == Phase::badge_transfer && state_.sheriff.holder == window_.choice_actor) {
            change_badge({}, "timeout");
        }
        window_.choice_actor.reset();
        window_.decisions.clear();
        return FlowStep::resolve_deaths;
    }
} // namespace game_logic
