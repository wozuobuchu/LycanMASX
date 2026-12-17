#include "views.hpp"
#include "game.hpp"

namespace game_logic {
    std::optional<OutcomeView> Game::outcome_view() const {
        if (!state_.outcome) return {};
        const auto& end = *state_.outcome;
        OutcomeView result{end.reason, {}, {}, {}};
        if (status() == GameStatus::finished) {
            result.factions = end.winning_factions;
            result.winners = end.winning_players;
            auto& cards = result.cards.emplace();
            cards.reserve(seats_.size());
            for (const auto& [seat, id] : seats_)
                cards.push_back({seat, id, player(seat).dealt_role});
        }
        return result;
    }

    PublicView Game::public_view() const {
        PublicView result{};
        result.id = identity();
        result.phase = state_.phase;
        result.sheriff = state_.sheriff;
        result.bear_roared = persistent_.bear_roared;
        result.outcome = outcome_view();
        if (sheriff_election_window())
            for (auto seat : election_.candidates)
                result.candidates.remember(seat);
        if (phase() == Phase::night_actions) result.night_step = night_steps()[night_.index];
        if (ActionRules::is_speech(phase()) && current_actor()) {
            auto& speech = result.speech.emplace();
            if (day_.speaking) {
                const auto& turn = *day_.speaking;
                speech.next_index = turn.next_index;
                // Retain the spoken prefix but skip newly ineligible seats in the suffix.
                for (std::size_t i = 0; i < turn.order.count; ++i)
                    if (i <= turn.next_index || eligible_speaker(turn.order.seats[i], phase()))
                        speech.order.seats[speech.order.count++] = turn.order.seats[i];
            } else
                speech.order.remember(*current_actor());
        }
        if (day_.voting && (ActionRules::is_ballot(phase()) || phase() == Phase::tie_speech)) {
            const auto& voting = *day_.voting;
            result.vote = PublicVote{voting.kind, voting.round, voting.candidates};
            if (phase() == Phase::tie_speech) {
                result.vote->round = 1;
                result.vote->candidates = {};
                for (auto seat : pk_candidates())
                    result.vote->candidates.remember(seat);
            }
        }
        result.participants.reserve(seats_.size());
        for (const auto& [seat, id] : seats_) {
            const auto& owner = player(seat);
            result.participants.push_back({seat, id, !owner.death_announced, owner.role_revealed ? std::optional{owner.current_role} : std::nullopt});
        }
        return result;
    }

    PlayerView Game::player_view(SeatId actor) const {
        const auto& owner = player(actor);
        PlayerView view{};
        view.role = owner.current_role;
        view.dealt_role = owner.dealt_role;
        view.faction = owner.faction;
        if (owner.copy_source) view.observed = owner.observed_role;
        if (state_.outcome && state_.outcome->reason == EndReason::victory) view.winning_faction = owner.winning_faction;
        view.known_wolves = owner.known_wolves;
        for (const auto& [seat, id] : seats_)
            if (mutual_wolves(actor, seat)) view.mutual_wolves.remember(seat);
        view.idol = owner.selected_idol;
        view.copy_source = owner.copy_source;
        view.last_sequence = owner.last_command_sequence;
        view.knowledge = owner.knowledge;
        view.skills.reserve(owner.skills.size());
        for (const auto& skill : owner.skills) {
            const auto& history = skill->selections;
            view.skills.push_back({VisibleSkill(*skill), skill->remaining_uses, history.used_targets, history.previous_targets, history.last_selected_night, skill->enhanced});
        }
        if (status() != GameStatus::running) return view;
        view.menu = ActionRules(*this).menu(actor);
        if (night_.team_knife_settled && election_eligible(actor) && skill_ready(actor, SkillId::alchemical_antidote, true)) {
            view.sees_knife = true;
            view.knife = night_.wolf_target;
        }
        if (in_night_step(NightStep::witch)) {
            for (auto it = owner.knowledge.rbegin(); it != owner.knowledge.rend() && it->learned_in == window(); ++it)
                if (const auto* wounds = std::get_if<WitchWounds>(&it->report)) {
                    view.rescue_targets = wounds->targets;
                    break;
                }
        }
        if (phase() == Phase::alchemy && !view.menu->decisions.empty()) {
            auto& targets = view.rescue_targets.emplace();
            if (const auto& rescue = view.menu->decisions.front().skill)
                for (auto seat : rescue->candidates)
                    targets.remember(seat);
        }
        if (view.menu->faction_chat && in_night_step(NightStep::wolves)) {
            for (const auto& [other, id] : seats_) {
                if (!living_packmates(actor, other)) continue;
                if (!view.pack_votes) view.pack_votes.emplace();
                const auto [first, last] = night_.intents.equal_range(other);
                bool voted = false;
                for (auto it = first; it != last; ++it) {
                    const auto& intent = *it->second;
                    if (intent.window_id != window() || !is_team_vote(intent.skill_id)) continue;
                    view.pack_votes->push_back({other, intent.targets.seats[0]});
                    voted = true;
                }
                if (!voted && window_.passed.contains(other)) view.pack_votes->push_back({other, {}});
            }
        }
        if (phase() == Phase::night_actions) {
            const auto [first, last] = night_.intents.equal_range(actor);
            for (auto it = first; it != last; ++it) {
                const auto& intent = *it->second;
                if (intent.window_id != window()) continue;
                SubmittedSkill entry{intent.skill_id, intent.selected_targets, {}, intent.selected_skill, intent.helpers};
                if (const auto instance = intent.skill.lock()) entry.instance.emplace(*instance);
                view.submitted.emplace_back(entry);
            }
            if (window_.passed.contains(actor)) view.submitted.emplace_back(PassAction{});
        }
        if (ActionRules::is_ballot(phase()) && day_.voting && day_.voting->window_id == window())
            for (const auto& vote : day_.voting->votes)
                if (vote.voter == actor && vote.submission != VoteSubmission::pending) view.submitted.emplace_back(CastVote{vote.target});
        if (phase() == Phase::collaboration)
            for (const auto& group : night_.collaborations) {
                const auto answer = group.responses.find(actor);
                if (answer != group.responses.end() && answer->second.choice != Choice::none)
                    view.submitted.emplace_back(DecisionResponse{group.decision_id, answer->second.choice, {}});
            }
        if (view.menu->candidacy == Candidacy::signup && election_.signup_answers.contains(actor))
            view.submitted.emplace_back(SheriffCandidacy{election_.candidates.contains(actor)});
        return view;
    }
} // namespace game_logic
