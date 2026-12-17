#include "../game.hpp"
#include "death_resolver.hpp"

#include <limits>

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
        if (phase == Phase::last_words && death_batch_.death_of(actor).cause == DeathCause::self_destruct)
            timeout = definition_.game_template.rules.self_destruct_last_words_duration;
        day_.speaking.reset();
        open_window(phase, timeout, phase == Phase::last_words ? std::optional{actor} : std::nullopt);
        window_.choice_actor = actor;
        window_.choice_skill = std::move(skill);
        if (phase == Phase::last_words) return;
        if (next_decision_ == std::numeric_limits<DecisionId>::max()) throw RuleFailure{FailureKind::progression};
        PendingDecision decision;
        decision.id = next_decision_++;
        decision.actors.count = 1;
        decision.actors.seats[0] = actor;
        window_.decisions.push_back(std::move(decision));
    }
    FlowStep Game::resolve_deaths() {
        DeathResolver deaths(*this);
        deaths.settle_pending();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        if (deaths.should_resume_speech()) return FlowStep::resume_speech;
        if (deaths.offer_death_skill()) return FlowStep::wait_for_input;
        if (deaths.resolve_victory()) return FlowStep::wait_for_input;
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
    FlowStep Game::resume_speech() {
        std::vector<SeatId> order;
        if (day_.suspended_speech)
            for (std::uint8_t index = day_.suspended_speech->next_index; index < day_.suspended_speech->order.count; ++index) {
                const auto seat = day_.suspended_speech->order.seats[index];
                if (eligible_speaker(seat, day_.suspended_phase)) order.push_back(seat);
            }
        day_.suspended_speech.reset();
        return open_speeches(std::move(order), day_.suspended_phase);
    }
    FlowStep Game::finish_choice() {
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
