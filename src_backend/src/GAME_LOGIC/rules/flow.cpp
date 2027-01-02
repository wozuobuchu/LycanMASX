#include "../game.hpp"
#include "action_rules.hpp"
#include "death_resolver.hpp"

#include <algorithm>
#include <array>
#include <functional>
#include <iterator>

namespace game_logic {
    namespace {
        SeatTargets targets_of(const std::vector<SeatId>& seats) {
            SeatTargets result;
            result.count = static_cast<std::uint8_t>(seats.size());
            std::copy(seats.begin(), seats.end(), result.seats.begin());
            return result;
        }
    } // namespace

    consteval auto Game::make_step_handlers() {
        using Handler = FlowStep (Game::*)();
        struct Binding {
            FlowStep step;
            Handler handler;
        };
        constexpr Binding BINDINGS[] = {
            {FlowStep::departure, &Game::normalize_departures},
            {FlowStep::close_window, &Game::close_window},
            {FlowStep::begin_night, &Game::begin_night},
            {FlowStep::close_night_step, &Game::close_night_step},
            {FlowStep::finish_collaborations, &Game::finish_collaborations},
            {FlowStep::resolve_night, &Game::resolve_night},
            {FlowStep::begin_election, &Game::begin_election},
            {FlowStep::finish_election, &Game::finish_election},
            {FlowStep::begin_day, &Game::begin_day},
            {FlowStep::begin_day_speech, &Game::begin_day_speech},
            {FlowStep::next_speech, &Game::next_speech},
            {FlowStep::resume_speech, &Game::resume_speech},
            {FlowStep::finish_vote, &Game::finish_vote},
            {FlowStep::end_day, &Game::end_day},
            {FlowStep::finish_alchemy, &Game::finish_alchemy},
            {FlowStep::finish_choice, &Game::finish_choice},
            {FlowStep::resolve_skill, &Game::resolve_skill},
            {FlowStep::apply_follow_up_effect, &Game::apply_follow_up_effect},
            {FlowStep::finish_skill, &Game::finish_skill},
            {FlowStep::resolve_deaths, &Game::resolve_deaths},
        };

        std::array<Handler, static_cast<std::size_t>(FlowStep::SIZE)> handlers{};
        for (const auto& binding : BINDINGS) {
            auto& slot = handlers[static_cast<std::size_t>(binding.step)];
            if (slot) throw "Duplicate FlowStep binding";
            slot = binding.handler;
        }

        // initialize and command are diagnostic labels. The loop handles waiting itself.
        for (std::size_t i = 0; i < handlers.size(); ++i) {
            const auto step = static_cast<FlowStep>(i);
            const bool needs_handler = step != FlowStep::initialize && step != FlowStep::command && step != FlowStep::wait_for_input;
            if (needs_handler != (handlers[i] != nullptr)) throw "Missing or unexpected FlowStep binding";
        }
        return handlers;
    }

    // Only this loop dispatches stages. A handler either schedules one successor or opens a window.
    void Game::run_until_waiting(FlowStep first) {
        static constexpr auto HANDLERS = make_step_handlers();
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
            if (step_ == FlowStep::wait_for_input) {
                if (!window_.deadline) throw RuleFailure{FailureKind::invalid_state};
                if (!ActionRules(*this).awaiting_input()) {
                    window_.opening.reset();
                    step_ = FlowStep::close_window;
                    continue;
                }
                // A skipped window consumes an ID but publishes no opening. Insert before its effects.
                if (window_.opening) {
                    events_.emplace(events_.begin() + static_cast<std::ptrdiff_t>(window_.opening_event_index), *window_.opening);
                    window_.opening.reset();
                }
                // Succession can return a loan without opening a new window.
                disclose_team_knife();
                driving_ = false;
                return;
            }

            const auto index = static_cast<std::size_t>(step_);
            if (index >= HANDLERS.size() || !HANDLERS[index]) throw RuleFailure{FailureKind::progression};
            step_ = std::invoke(HANDLERS[index], *this);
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
        events_.emplace_back(BadgeChanged{window(), state_.sheriff.holder, holder, reason});
        state_.sheriff.holder = holder;
        state_.sheriff.discarded = discarded;
    }
    FlowStep Game::finish_election() {
        const bool elected = election_.candidates.size() == 1 && election_eligible(*election_.candidates.begin());
        const std::uint16_t round = phase() == Phase::tie_speech || phase() == Phase::tie_vote ? 1 : 0;
        const auto winner = elected ? std::optional{*election_.candidates.begin()} : std::nullopt;
        events_.emplace_back(VoteResult{window(), VoteKind::sheriff, round, elected ? "elected" : "no_sheriff", elected ? SeatTargets{{*winner}, 1} : SeatTargets{}});
        if (elected || !state_.sheriff.holder) change_badge(winner, elected ? "elected" : "unclaimed");
        election_.candidates.clear();
        election_.pending = false;
        day_.speaking.reset();
        day_.voting.reset();
        if (night_.deferred_dawn) {
            return FlowStep::begin_day;
        }
        resolution_.continuation = Continuation::day;
        DeathResolver(*this).commit_dawn();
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
            events_.emplace_back(VoteResult{window(), kind, round, "no_exile", {}});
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
        if (definition_.game_template.rules.public_ballots) events_.emplace_back(BallotsPublished{voting});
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
                events_.emplace_back(CrowVotesAdded{voting.window_id, voting.round, target, bonus});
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
            events_.emplace_back(VoteResult{voting.window_id, voting.kind, voting.round, "pk", targets_of(tied)});
            day_.voting->candidates = targets_of(tied);
            if (voting.kind == VoteKind::sheriff) election_.candidates = {tied.begin(), tied.end()};
            return open_speeches(std::move(tied), Phase::tie_speech);
        }
        day_.voting.reset();
        day_.resolving_exile = voting.kind == VoteKind::exile;
        if (day_.resolving_exile) {
            const bool selected = tied.size() == 1;
            events_.emplace_back(VoteResult{voting.window_id, voting.kind, voting.round, selected ? "exile_selected" : "no_exile", selected ? targets_of(tied) : SeatTargets{}});
        }
        if (voting.kind == VoteKind::sheriff) {
            election_.candidates.clear();
            if (tied.size() == 1) election_.candidates.insert(tied.front());
            return FlowStep::finish_election;
        }
        DeathResolver deaths(*this);
        deaths.begin();
        resolution_.continuation = Continuation::night;
        if (tied.size() == 1) deaths.submit({tied.front(), DeathCause::exile});
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        day_.completed_vote = voting;
        return offer_vote_skills(Phase::after_vote) ? FlowStep::wait_for_input : FlowStep::resolve_deaths;
    }
    FlowStep Game::end_day() {
        day_.speaking.reset();
        day_.voting.reset();
        DeathResolver(*this).begin();
        resolution_.continuation = Continuation::night;
        return FlowStep::resolve_deaths;
    }

    FlowStep Game::close_window() {
        if (phase() == Phase::speech_order) day_.direction = Choice::clockwise;
        if (phase() == Phase::sheriff_signup) {
            std::erase_if(election_.candidates, [&](SeatId seat) { return !election_eligible(seat); });
            if (election_.candidates.size() > 1) {
                std::vector<SeatId> order{election_.candidates.begin(), election_.candidates.end()};
                const auto offset = std::uniform_int_distribution<std::size_t>{0, order.size() - 1}(random_);
                std::rotate(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(offset), order.end());
                return open_speeches(std::move(order), Phase::sheriff_speech);
            }
        }
        return ActionRules::closing_step(phase());
    }
} // namespace game_logic
