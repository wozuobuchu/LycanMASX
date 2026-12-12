#include "../game.hpp"

#include <algorithm>
#include <iterator>
#include <limits>
#include <stdexcept>

namespace game_logic {
    namespace {
        SeatTargets targets_of(const std::vector<SeatId>& seats) {
            SeatTargets result;
            result.count = static_cast<std::uint8_t>(seats.size());
            std::copy(seats.begin(), seats.end(), result.seats.begin());
            return result;
        }
    } // namespace

    // Only this loop dispatches stages. A handler either schedules one successor or opens a window.
    void Game::run_until_waiting(FlowStep first) {
        if (driving_) throw RuleFailure{FailureKind::progression};
        driving_ = true;
        step_ = first;
        // Automatic window changes share the same budget until control returns to the room.
        constexpr std::size_t MAX_STEPS_PER_RUN = 128;
        std::size_t steps = 0;
        while (status() == GameStatus::running && steps < MAX_STEPS_PER_RUN) {
            ++steps;
            active_actor_.reset();
            active_skill_ = SkillId::invalid;
            switch (step_) {
                case FlowStep::departure:
                    step_ = normalize_departures();
                    break;
                case FlowStep::close_window:
                    step_ = close_window();
                    break;
                case FlowStep::begin_night:
                    step_ = begin_night();
                    break;
                case FlowStep::close_night_step:
                    step_ = close_night_step();
                    break;
                case FlowStep::finish_collaborations:
                    step_ = finish_collaborations();
                    break;
                case FlowStep::resolve_night:
                    step_ = resolve_night();
                    break;
                case FlowStep::begin_election:
                    step_ = begin_election();
                    break;
                case FlowStep::finish_election:
                    step_ = finish_election();
                    break;
                case FlowStep::begin_day:
                    step_ = begin_day();
                    break;
                case FlowStep::begin_day_speech:
                    step_ = begin_day_speech();
                    break;
                case FlowStep::next_speech:
                    step_ = next_speech();
                    break;
                case FlowStep::finish_vote:
                    step_ = finish_vote();
                    break;
                case FlowStep::end_day:
                    step_ = end_day();
                    break;
                case FlowStep::resolve_skill:
                    step_ = resolve_skill();
                    break;
                case FlowStep::apply_follow_up_effect:
                    step_ = apply_follow_up_effect();
                    break;
                case FlowStep::finish_skill:
                    step_ = finish_skill();
                    break;
                case FlowStep::finish_alchemy:
                    step_ = finish_alchemy();
                    break;
                case FlowStep::finish_choice:
                    step_ = finish_choice();
                    break;
                case FlowStep::resolve_deaths:
                    step_ = resolve_deaths();
                    break;
                case FlowStep::resume_speech:
                    step_ = resume_speech();
                    break;
                case FlowStep::wait_for_input:
                    if (!window_.deadline) throw RuleFailure{FailureKind::invalid_state};
                    if (!ActionRules(*this).awaiting_input()) {
                        window_.opening.reset();
                        step_ = FlowStep::close_window;
                        break;
                    }
                    // A skipped window consumes an ID but publishes no opening. Insert before its effects.
                    if (window_.opening) {
                        events_.emplace(events_.begin() + static_cast<std::ptrdiff_t>(window_.opening_event_index), *window_.opening);
                        window_.opening.reset();
                    }
                    driving_ = false;
                    return;
                default:
                    throw RuleFailure{FailureKind::progression};
            }
        }
        // Waiting returns above. A running match here would require another step.
        if (status() == GameStatus::running) throw RuleFailure{FailureKind::progression};
        driving_ = false;
    }

    FlowStep Game::begin_election() {
        election_.candidates.clear();
        election_.registered.clear();
        election_.signup_answers = {};
        day_.vote_kind = VoteKind::sheriff;
        open_window(Phase::sheriff_signup, duration(Phase::sheriff_signup));
        return FlowStep::wait_for_input;
    }
    bool Game::sheriff_election_window() const noexcept {
        return phase() == Phase::sheriff_signup || phase() == Phase::sheriff_speech || phase() == Phase::sheriff_vote ||
               ((phase() == Phase::tie_speech || phase() == Phase::tie_vote) && day_.vote_kind == VoteKind::sheriff);
    }
    bool Game::exile_eligible(SeatId seat) const {
        return alive(seat) && player(seat).can_vote && !player(seat).delayed_until_day;
    }
    void Game::change_badge(std::optional<SeatId> holder, std::string_view reason) {
        const bool discarded = !holder.has_value();
        if (state_.sheriff.holder == holder && state_.sheriff.discarded == discarded) return;
        events_.emplace_back(game_sync::BadgeChanged{window(), state_.sheriff.holder, holder, reason});
        state_.sheriff.holder = holder;
        state_.sheriff.discarded = discarded;
    }
    FlowStep Game::finish_election() {
        const bool elected = election_.candidates.size() == 1 && election_eligible(*election_.candidates.begin());
        const std::uint16_t round = phase() == Phase::tie_speech || phase() == Phase::tie_vote ? 1 : 0;
        const auto winner = elected ? std::optional{*election_.candidates.begin()} : std::nullopt;
        events_.emplace_back(game_sync::VoteResult{window(), VoteKind::sheriff, round, elected ? "elected" : "no_sheriff", elected ? SeatTargets{{*winner}, 1} : SeatTargets{}});
        if (elected || !state_.sheriff.holder) change_badge(winner, elected ? "elected" : "unclaimed");
        election_.candidates.clear();
        election_.pending = false;
        day_.speaking.reset();
        day_.voting.reset();
        if (night_.deferred_dawn) {
            return FlowStep::begin_day;
        }
        begin_batch();
        resolution_.continuation = Continuation::day;
        commit_dawn();
        return FlowStep::resolve_deaths;
    }
    FlowStep Game::begin_day() {
        persistent_.previous_exile.reset();
        day_.voting.reset();
        day_.speaking.reset();
        if (state_.sheriff.holder && delayed_speaker(*state_.sheriff.holder)) {
            open_choice(Phase::speech_order, *state_.sheriff.holder);
            return FlowStep::wait_for_input;
        }
        day_.direction = std::uniform_int_distribution<int>{0, 1}(random_) == 0 ? Choice::clockwise : Choice::counterclockwise;
        return FlowStep::begin_day_speech;
    }
    FlowStep Game::begin_day_speech() {
        auto order = living();
        if (night_.deferred_dawn) {
            order.clear();
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                if (delayed_speaker(seat)) order.push_back(seat);
            }
        }
        const bool reverse = day_.direction == Choice::counterclockwise;
        if (reverse) std::reverse(order.begin(), order.end());
        if (order.empty()) {
            return FlowStep::end_day;
        }
        if (state_.sheriff.holder && delayed_speaker(*state_.sheriff.holder)) {
            const auto sheriff = std::find(order.begin(), order.end(), *state_.sheriff.holder);
            std::rotate(order.begin(), std::next(sheriff), order.end());
        } else {
            const auto offset = std::uniform_int_distribution<std::size_t>{0, order.size() - 1}(random_);
            std::rotate(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(offset), order.end());
        }
        return open_speeches(std::move(order), Phase::day_speech);
    }

    FlowStep Game::open_speeches(std::vector<SeatId> order, Phase phase) {
        std::erase_if(order, [&](SeatId seat) { return !eligible_speaker(seat, phase); });
        day_.speaking = SpeechState{targets_of(order), 0};
        window_.decisions.clear();
        window_.choice_actor.reset();
        if (order.empty()) {
            state_.phase.phase = phase;
            return FlowStep::next_speech;
        }
        auto timeout = duration(phase);
        if (phase == Phase::day_speech && state_.sheriff.holder == order.front()) timeout = definition_.game_template.rules.sheriff_speech_duration;
        open_window(phase, timeout, order.front());
        return FlowStep::wait_for_input;
    }
    bool Game::eligible_speaker(SeatId seat, Phase phase) const {
        if (phase == Phase::tie_speech && day_.vote_kind == VoteKind::exile) return player(seat).can_speak && exile_eligible(seat);
        const bool election = phase == Phase::sheriff_speech || (phase == Phase::tie_speech && day_.vote_kind == VoteKind::sheriff);
        return player(seat).can_speak && (election ? election_eligible(seat) && election_.candidates.contains(seat) : delayed_speaker(seat));
    }
    FlowStep Game::next_speech() {
        const auto phase = state_.phase.phase;
        if (day_.speaking && day_.speaking->next_index < day_.speaking->order.count) ++day_.speaking->next_index;
        while (day_.speaking && day_.speaking->next_index < day_.speaking->order.count) {
            const auto seat = day_.speaking->order.seats[day_.speaking->next_index];
            if (eligible_speaker(seat, phase)) {
                auto timeout = duration(phase);
                if (phase == Phase::day_speech && state_.sheriff.holder == seat) timeout = definition_.game_template.rules.sheriff_speech_duration;
                open_window(phase, timeout, seat);
                return FlowStep::wait_for_input;
            }
            // Keep the spoken prefix stable when a future candidate withdrew or left.
            auto& turn = *day_.speaking;
            const auto skipped = turn.order.seats.begin() + turn.next_index;
            std::move(skipped + 1, turn.order.seats.begin() + turn.order.count, skipped);
            --turn.order.count;
        }
        day_.speaking.reset();
        if (phase == Phase::day_speech) {
            if (night_.deferred_dawn) {
                return offer_alchemy() ? FlowStep::wait_for_input : FlowStep::finish_alchemy;
            } else
                return open_vote(VoteKind::exile, living(true), 0);
        } else if (phase == Phase::sheriff_speech) {
            if (election_.candidates.size() <= 1)
                return FlowStep::finish_election;
            else
                return open_vote(VoteKind::sheriff, {election_.candidates.begin(), election_.candidates.end()}, 0);
        } else if (phase == Phase::tie_speech) {
            return open_vote(day_.vote_kind, pk_candidates(), 1);
        }
        throw RuleFailure{FailureKind::invalid_state};
    }

    std::vector<SeatId> Game::pk_candidates() const {
        if (day_.vote_kind == VoteKind::sheriff) return {election_.candidates.begin(), election_.candidates.end()};
        std::vector<SeatId> result;
        if (day_.voting) {
            const auto& tied = day_.voting->candidates;
            std::copy_if(tied.seats.begin(), tied.seats.begin() + tied.count, std::back_inserter(result), [&](SeatId seat) { return exile_eligible(seat); });
        }
        return result;
    }
    FlowStep Game::open_vote(VoteKind kind, std::vector<SeatId> candidates, std::uint16_t round) {
        day_.vote_kind = kind;
        std::erase_if(candidates, [&](SeatId seat) { return !(kind == VoteKind::sheriff ? election_eligible(seat) : exile_eligible(seat)); });
        if (kind == VoteKind::sheriff && candidates.size() <= 1) {
            election_.candidates = {candidates.begin(), candidates.end()};
            return FlowStep::finish_election;
        }
        if (candidates.empty()) {
            events_.emplace_back(game_sync::VoteResult{window(), kind, round, "no_exile", {}});
            return FlowStep::end_day;
        }
        const auto phase = round ? Phase::tie_vote : kind == VoteKind::sheriff ? Phase::sheriff_vote
                                                                               : Phase::exile_vote;
        open_window(phase, duration(phase));
        VoteState voting;
        voting.kind = kind;
        voting.window_id = state_.phase.window_id;
        voting.round = round;
        voting.candidates = targets_of(candidates);
        const ActionRules rules(*this);
        for (const auto& [seat, id] : seats_) {
            (void)id;
            if (!rules.eligible_voter(seat, voting)) continue;
            const auto weight = kind == VoteKind::exile && state_.sheriff.holder == seat ? definition_.game_template.rules.sheriff_vote_units : definition_.game_template.rules.ordinary_vote_units;
            voting.votes.push_back({seat, VoteSubmission::pending, {}, weight});
        }
        day_.voting = std::move(voting);
        return FlowStep::wait_for_input;
    }

    FlowStep Game::finish_vote() {
        if (!day_.voting) throw RuleFailure{FailureKind::invalid_state};
        const auto voting = *day_.voting;
        if (voting.kind == VoteKind::exile && !day_.prince_offered && voting.round == 0) {
            day_.completed_vote = voting;
            if (offer_vote_skills(Phase::before_exile)) return FlowStep::wait_for_input;
        }
        if (definition_.game_template.rules.public_ballots) events_.emplace_back(game_sync::BallotsPublished{voting});
        std::map<SeatId, std::size_t> totals;
        for (const auto& record : voting.votes)
            if (record.submission == VoteSubmission::cast && record.target && player(record.voter).availability != Availability::removed &&
                (voting.kind == VoteKind::sheriff ? election_eligible(*record.target) : alive(*record.target))) totals[*record.target] += record.weight_units;
        if (voting.kind == VoteKind::exile) {
            for (std::size_t i = 0; i < voting.candidates.count; ++i) {
                const auto target = voting.candidates.seats[i];
                const auto bonus = day_.crow_votes[target];
                if (!bonus || !exile_eligible(target)) continue;
                totals[target] += bonus * definition_.game_template.rules.ordinary_vote_units;
                events_.emplace_back(game_sync::CrowVotesAdded{voting.window_id, voting.round, target, bonus});
            }
        }
        std::size_t maximum = 0;
        std::vector<SeatId> tied;
        for (const auto& [seat, count] : totals) {
            if (count > maximum) {
                maximum = count;
                tied.clear();
            }
            if (count == maximum) tied.push_back(seat);
        }
        if (tied.size() > 1 && voting.round == 0) {
            events_.emplace_back(game_sync::VoteResult{voting.window_id, voting.kind, voting.round, "pk", targets_of(tied)});
            day_.voting->candidates = targets_of(tied);
            if (voting.kind == VoteKind::sheriff) election_.candidates = {tied.begin(), tied.end()};
            return open_speeches(std::move(tied), Phase::tie_speech);
        }
        day_.voting.reset();
        day_.resolving_exile = voting.kind == VoteKind::exile;
        if (day_.resolving_exile) {
            const bool selected = tied.size() == 1;
            events_.emplace_back(game_sync::VoteResult{voting.window_id, voting.kind, voting.round, selected ? "exile_selected" : "no_exile", selected ? targets_of(tied) : SeatTargets{}});
        }
        if (voting.kind == VoteKind::sheriff) {
            election_.candidates.clear();
            if (tied.size() == 1) election_.candidates.insert(tied.front());
            return FlowStep::finish_election;
        }
        begin_batch();
        resolution_.continuation = Continuation::night;
        if (tied.size() == 1) eliminate({tied.front(), DeathCause::exile, false, true});
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        day_.completed_vote = voting;
        return offer_vote_skills(Phase::after_vote) ? FlowStep::wait_for_input : FlowStep::resolve_deaths;
    }
    FlowStep Game::end_day() {
        day_.speaking.reset();
        day_.voting.reset();
        begin_batch();
        resolution_.continuation = Continuation::night;
        return FlowStep::resolve_deaths;
    }

    FlowStep Game::close_window() {
        switch (state_.phase.phase) {
            case Phase::night_actions:
                return FlowStep::close_night_step;
            case Phase::sheriff_signup: {
                std::erase_if(election_.candidates, [&](SeatId seat) { return !election_eligible(seat); });
                if (election_.candidates.size() <= 1)
                    return FlowStep::finish_election;
                else {
                    std::vector<SeatId> order{election_.candidates.begin(), election_.candidates.end()};
                    const auto offset = std::uniform_int_distribution<std::size_t>{0, order.size() - 1}(random_);
                    std::rotate(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(offset), order.end());
                    return open_speeches(std::move(order), Phase::sheriff_speech);
                }
            }
            case Phase::sheriff_speech:
            case Phase::day_speech:
            case Phase::tie_speech:
                return FlowStep::next_speech;
            case Phase::sheriff_vote:
            case Phase::exile_vote:
            case Phase::tie_vote:
                return FlowStep::finish_vote;
            case Phase::speech_order:
                day_.direction = Choice::clockwise;
                return FlowStep::begin_day_speech;
            case Phase::collaboration:
                return FlowStep::finish_collaborations;
            case Phase::alchemy:
            case Phase::before_exile:
            case Phase::after_vote:
            case Phase::death_skill:
            case Phase::last_words:
            case Phase::badge_transfer:
                return FlowStep::finish_choice;
            default:
                throw RuleFailure{FailureKind::progression};
        }
    }
} // namespace game_logic
