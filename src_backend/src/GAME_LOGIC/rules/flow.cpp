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

    void Game::begin_election() {
        candidates_.clear();
        registered_.clear();
        signup_answers_ = {};
        vote_kind_ = VoteKind::sheriff;
        open_window(Phase::sheriff_signup, duration(Phase::sheriff_signup));
    }
    bool Game::sheriff_election_window() const noexcept {
        return phase() == Phase::sheriff_signup || phase() == Phase::sheriff_speech || phase() == Phase::sheriff_vote ||
               ((phase() == Phase::tie_speech || phase() == Phase::tie_vote) && vote_kind_ == VoteKind::sheriff);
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
    void Game::finish_election() {
        const bool elected = candidates_.size() == 1 && election_eligible(*candidates_.begin());
        const std::uint16_t round = phase() == Phase::tie_speech || phase() == Phase::tie_vote ? 1 : 0;
        const auto winner = elected ? std::optional{*candidates_.begin()} : std::nullopt;
        events_.emplace_back(game_sync::VoteResult{window(), VoteKind::sheriff, round, elected ? "elected" : "no_sheriff", elected ? SeatTargets{{*winner}, 1} : SeatTargets{}});
        if (elected || !state_.sheriff.holder) change_badge(winner, elected ? "elected" : "unclaimed");
        candidates_.clear();
        election_pending_ = false;
        state_.speaking.reset();
        state_.voting.reset();
        if (deferred_dawn_) {
            begin_day();
            return;
        }
        begin_batch();
        continuation_ = Continuation::day;
        commit_dawn();
        continue_resolution();
    }
    void Game::begin_day() {
        previous_exile_.reset();
        state_.voting.reset();
        state_.speaking.reset();
        if (state_.sheriff.holder && delayed_speaker(*state_.sheriff.holder)) {
            open_choice(Phase::speech_order, *state_.sheriff.holder);
        } else
            begin_day_speech(std::uniform_int_distribution<int>{0, 1}(random_) == 0 ? Choice::clockwise : Choice::counterclockwise);
    }
    void Game::begin_day_speech(Choice direction) {
        auto order = living();
        if (deferred_dawn_) {
            order.clear();
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                if (delayed_speaker(seat)) order.push_back(seat);
            }
        }
        const bool reverse = direction == Choice::counterclockwise;
        if (reverse) std::reverse(order.begin(), order.end());
        if (order.empty()) {
            end_day();
            return;
        }
        if (state_.sheriff.holder && delayed_speaker(*state_.sheriff.holder)) {
            const auto sheriff = std::find(order.begin(), order.end(), *state_.sheriff.holder);
            std::rotate(order.begin(), std::next(sheriff), order.end());
        } else {
            const auto offset = std::uniform_int_distribution<std::size_t>{0, order.size() - 1}(random_);
            std::rotate(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(offset), order.end());
        }
        begin_speeches(std::move(order), Phase::day_speech);
    }

    void Game::begin_speeches(std::vector<SeatId> order, Phase phase) {
        std::erase_if(order, [&](SeatId seat) { return !eligible_speaker(seat, phase); });
        state_.speaking = SpeechState{targets_of(order), 0};
        state_.resolution.decisions.clear();
        choice_actor_.reset();
        if (order.empty()) {
            state_.phase.phase = phase;
            next_speech();
            return;
        }
        auto timeout = duration(phase);
        if (phase == Phase::day_speech && state_.sheriff.holder == order.front()) timeout = definition_.game_template.rules.sheriff_speech_duration;
        open_window(phase, timeout, order.front());
    }
    bool Game::eligible_speaker(SeatId seat, Phase phase) const {
        if (phase == Phase::tie_speech && vote_kind_ == VoteKind::exile) return player(seat).can_speak && exile_eligible(seat);
        const bool election = phase == Phase::sheriff_speech || (phase == Phase::tie_speech && vote_kind_ == VoteKind::sheriff);
        return player(seat).can_speak && (election ? election_eligible(seat) && candidates_.contains(seat) : delayed_speaker(seat));
    }
    void Game::next_speech() {
        const auto phase = state_.phase.phase;
        if (state_.speaking && state_.speaking->next_index < state_.speaking->order.count) ++state_.speaking->next_index;
        while (state_.speaking && state_.speaking->next_index < state_.speaking->order.count) {
            const auto seat = state_.speaking->order.seats[state_.speaking->next_index];
            if (eligible_speaker(seat, phase)) {
                auto timeout = duration(phase);
                if (phase == Phase::day_speech && state_.sheriff.holder == seat) timeout = definition_.game_template.rules.sheriff_speech_duration;
                open_window(phase, timeout, seat);
                return;
            }
            // Keep the spoken prefix stable when a future candidate withdrew or left.
            auto& turn = *state_.speaking;
            const auto skipped = turn.order.seats.begin() + turn.next_index;
            std::move(skipped + 1, turn.order.seats.begin() + turn.order.count, skipped);
            --turn.order.count;
        }
        state_.speaking.reset();
        if (phase == Phase::day_speech) {
            if (deferred_dawn_) {
                if (!offer_alchemy()) finish_alchemy();
            } else
                begin_vote(VoteKind::exile, living(true), 0);
        } else if (phase == Phase::sheriff_speech) {
            if (candidates_.size() <= 1)
                finish_election();
            else
                begin_vote(VoteKind::sheriff, {candidates_.begin(), candidates_.end()}, 0);
        } else if (phase == Phase::tie_speech) {
            begin_vote(vote_kind_, pk_candidates(), 1);
        }
    }

    std::vector<SeatId> Game::pk_candidates() const {
        if (vote_kind_ == VoteKind::sheriff) return {candidates_.begin(), candidates_.end()};
        std::vector<SeatId> result;
        if (state_.voting) {
            const auto& tied = state_.voting->candidates;
            std::copy_if(tied.seats.begin(), tied.seats.begin() + tied.count, std::back_inserter(result), [&](SeatId seat) { return exile_eligible(seat); });
        }
        return result;
    }
    void Game::begin_vote(VoteKind kind, std::vector<SeatId> candidates, std::uint16_t round) {
        vote_kind_ = kind;
        std::erase_if(candidates, [&](SeatId seat) { return !(kind == VoteKind::sheriff ? election_eligible(seat) : exile_eligible(seat)); });
        if (kind == VoteKind::sheriff && candidates.size() <= 1) {
            candidates_ = {candidates.begin(), candidates.end()};
            finish_election();
            return;
        }
        if (candidates.empty()) {
            events_.emplace_back(game_sync::VoteResult{window(), kind, round, "no_exile", {}});
            end_day();
            return;
        }
        const auto phase = round ? Phase::tie_vote : kind == VoteKind::sheriff ? Phase::sheriff_vote
                                                                               : Phase::exile_vote;
        open_window(phase, duration(phase));
        VoteState voting;
        voting.kind = kind;
        voting.window_id = state_.phase.window_id;
        voting.round = round;
        voting.candidates = targets_of(candidates);
        for (const auto& [seat, id] : seats_) {
            (void)id;
            if (!(kind == VoteKind::sheriff ? election_eligible(seat) : alive(seat)) || !player(seat).can_vote) continue;
            if ((kind == VoteKind::sheriff && registered_.contains(seat)) ||
                (kind == VoteKind::exile && round && std::find(candidates.begin(), candidates.end(), seat) != candidates.end())) continue;
            const auto weight = kind == VoteKind::exile && state_.sheriff.holder == seat ? definition_.game_template.rules.sheriff_vote_units : definition_.game_template.rules.ordinary_vote_units;
            voting.votes.push_back({seat, VoteSubmission::pending, {}, weight});
        }
        state_.voting = std::move(voting);
        if (state_.voting->votes.empty()) finish_vote();
    }

    void Game::finish_vote() {
        if (!state_.voting) return;
        const auto voting = *state_.voting;
        if (voting.kind == VoteKind::exile && !prince_offered_ && voting.round == 0) {
            completed_vote_ = voting;
            if (offer_vote_skills(Phase::before_exile)) return;
        }
        if (definition_.game_template.rules.public_ballots) events_.emplace_back(game_sync::BallotsPublished{voting});
        std::map<SeatId, std::size_t> totals;
        for (const auto& record : voting.votes)
            if (record.submission == VoteSubmission::cast && record.target && player(record.voter).availability != Availability::removed &&
                (voting.kind == VoteKind::sheriff ? election_eligible(*record.target) : alive(*record.target))) totals[*record.target] += record.weight_units;
        if (voting.kind == VoteKind::exile) {
            for (std::size_t i = 0; i < voting.candidates.count; ++i) {
                const auto target = voting.candidates.seats[i];
                const auto bonus = crow_votes_[target];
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
            state_.voting->candidates = targets_of(tied);
            if (voting.kind == VoteKind::sheriff) candidates_ = {tied.begin(), tied.end()};
            begin_speeches(std::move(tied), Phase::tie_speech);
            return;
        }
        state_.voting.reset();
        resolving_exile_ = voting.kind == VoteKind::exile;
        if (resolving_exile_) {
            const bool selected = tied.size() == 1;
            events_.emplace_back(game_sync::VoteResult{voting.window_id, voting.kind, voting.round, selected ? "exile_selected" : "no_exile", selected ? targets_of(tied) : SeatTargets{}});
        }
        if (voting.kind == VoteKind::sheriff) {
            candidates_.clear();
            if (tied.size() == 1) candidates_.insert(tied.front());
            finish_election();
        } else if (tied.size() == 1) {
            begin_batch();
            continuation_ = Continuation::night;
            const auto target = tied.front();
            eliminate({target, DeathCause::exile, false, true});
            completed_vote_ = voting;
            if (offer_vote_skills(Phase::after_vote)) return;
            if (state_.status == GameStatus::running) continue_resolution();
        } else {
            begin_batch();
            continuation_ = Continuation::night;
            completed_vote_ = voting;
            if (offer_vote_skills(Phase::after_vote)) return;
            continue_resolution();
        }
    }
    void Game::end_day() {
        state_.speaking.reset();
        state_.voting.reset();
        begin_batch();
        continuation_ = Continuation::night;
        continue_resolution();
    }
    bool Game::awaiting_input() const {
        switch (phase()) {
            case Phase::night_actions:
                for (const auto& [seat, identity] : seats_) {
                    if (!alive(seat)) continue;
                    for (const auto& skill : player(seat).skills)
                        if (night_skill(skill->skill_id) && skill_options(seat, skill)) return true;
                }
                return false;
            case Phase::sheriff_signup:
                return std::ranges::any_of(seats_, [&](const auto& entry) {
                    return election_eligible(entry.first) && !signup_answers_.contains(entry.first);
                });
            case Phase::collaboration:
                for (const auto& group : collaborations_)
                    for (const auto& [helper, answer] : group.responses)
                        if (answer.choice == Choice::none && alive(helper)) return true;
                return false;
            case Phase::alchemy:
            case Phase::before_exile:
            case Phase::after_vote:
            case Phase::death_skill:
                return choice_actor_ && choice_skill_ && skill_options(*choice_actor_, choice_skill_).has_value();
            case Phase::badge_transfer:
                return !living(true).empty();
            case Phase::sheriff_vote:
            case Phase::exile_vote:
            case Phase::tie_vote:
                return state_.voting && state_.voting->candidates.count &&
                       std::ranges::any_of(state_.voting->votes, [](const auto& vote) { return vote.submission == VoteSubmission::pending; });
            default:
                // The current speaker or sheriff explicitly ends the turn or chooses a direction.
                return true;
        }
    }

    void Game::settle_completed_windows() {
        while (status() == GameStatus::running && !awaiting_input()) {
            opening_.reset();
            timeout_window();
        }
        if (opening_ && status() == GameStatus::running)
            events_.emplace(events_.begin() + static_cast<std::ptrdiff_t>(opening_event_index_), *opening_);
        opening_.reset();
    }

    void Game::timeout_window() {
        switch (state_.phase.phase) {
            case Phase::night_actions:
                close_night_step();
                break;
            case Phase::sheriff_signup: {
                std::erase_if(candidates_, [&](SeatId seat) { return !election_eligible(seat); });
                if (candidates_.size() <= 1)
                    finish_election();
                else {
                    std::vector<SeatId> order{candidates_.begin(), candidates_.end()};
                    const auto offset = std::uniform_int_distribution<std::size_t>{0, order.size() - 1}(random_);
                    std::rotate(order.begin(), order.begin() + static_cast<std::ptrdiff_t>(offset), order.end());
                    begin_speeches(std::move(order), Phase::sheriff_speech);
                }
                break;
            }
            case Phase::sheriff_speech:
            case Phase::day_speech:
            case Phase::tie_speech:
                next_speech();
                break;
            case Phase::sheriff_vote:
            case Phase::exile_vote:
            case Phase::tie_vote:
                finish_vote();
                break;
            case Phase::speech_order:
                begin_day_speech(Choice::clockwise);
                break;
            case Phase::collaboration:
                finish_collaborations();
                break;
            case Phase::alchemy:
            case Phase::before_exile:
            case Phase::after_vote:
            case Phase::death_skill:
            case Phase::last_words:
            case Phase::badge_transfer:
                finish_choice();
                break;
            default:
                throw std::logic_error("non-actionable timed phase");
        }
    }
} // namespace game_logic
