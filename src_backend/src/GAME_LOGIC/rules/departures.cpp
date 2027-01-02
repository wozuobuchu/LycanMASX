#include "../game.hpp"
#include "death_resolver.hpp"

#include <algorithm>

namespace game_logic {
    void DeathResolver::depart(SeatId seat) {
        auto& participant = g.player(seat);
        DeathSource departure{seat, DeathCause::departure};
        // Preview on the old roster. Removing a substitute or caster can change the next preview.
        if (const auto earlier = rules.pending_lethal_source(seat)) {
            departure.reserved_order = earlier->reserved_order;
            // An already public follow can still have an earlier night cause and downstream links.
            if (participant.death_announced) batch.deferred.push_back({*earlier, {}, true});
        }
        participant.availability = Availability::removed;
        // The preview fixed this seat's position. Its discarded wounds can no longer
        // postpone succession, but earlier hits on the heir or other idols still can.
        std::erase_if(batch.pending, [seat](const auto& hit) { return hit.seat == seat; });
        if (g.state_.sheriff.holder == seat) g.change_badge({}, "departure");
        if (!participant.death_announced) submit(departure);
        g.night_.dawn_survivors[seat] = false;
    }

    void Game::remove_members(std::span<const PlayerId> identities, TimePoint now) noexcept {
        try {
            if (state_.status != GameStatus::running) return;
            if (driving_) throw RuleFailure{FailureKind::progression};
            step_ = FlowStep::departure;
            active_actor_.reset();
            active_skill_ = SkillId::invalid;
            now_ = std::max(now_, now);
            std::vector<SeatId> removed;
            for (const auto id : identities) {
                const auto seat = seat_of(id);
                if (seat && player(*seat).availability != Availability::removed) removed.push_back(*seat);
            }
            std::sort(removed.begin(), removed.end());
            removed.erase(std::unique(removed.begin(), removed.end()), removed.end());
            if (removed.empty()) return;
            const bool existing_batch = death_batch_.active;
            // Badge transfer and last words start after judgment. A new departure can decide victory immediately.
            const bool can_judge = !existing_batch || death_batch_.judged;
            DeathResolver deaths(*this);
            deaths.begin();
            for (const auto seat : removed) {
                deaths.depart(seat);
                night_.intents.erase(seat);
                night_.pending_copies.erase(seat);
                std::erase_if(night_.attacks, [seat](const auto& hit) { return (!hit.team_attack() && hit.actor == seat) || hit.seat == seat; });
                std::erase_if(night_.protections, [seat](const auto& effect) { return effect.actor == seat || effect.target == seat; });
                // A cast shield can fall back to its caster even when its chosen target leaves.
                std::erase_if(night_.secret_bodies, [seat](const auto& shield) { return shield.actor == seat; });
                election_.candidates.erase(seat);
            }
            if (existing_batch && !night_.dawn_committed && !night_.deferred_dawn)
                deaths.prepare_dawn();
            if (phase() == Phase::night_actions) {
                const auto wounds = antidote_targets();
                std::erase_if(night_.intents, [&](const auto& entry) {
                    const auto& intent = *entry.second;
                    if (intent.window_id != window()) return false;
                    // Reopen publicly invalid selections. Hidden exchanges remain private until settlement.
                    for (std::uint8_t i = 0; i < intent.selected_targets.count; ++i) {
                        const auto seat = intent.selected_targets.seats[i];
                        if (!alive(seat) || (intent.skill_id == SkillId::antidote && !wounds.contains(seat))) return true;
                    }
                    for (std::uint8_t i = 0; i < intent.helpers.count; ++i)
                        if (!alive(intent.helpers.seats[i])) return true;
                    return false;
                });
            }
            if (std::none_of(state_.players.begin(), state_.players.end(), [](const auto& entry) { return entry.availability != Availability::removed; })) {
                abort(EndReason::no_participants);
                return;
            }
            if (can_judge) deaths.resolve_victory();
            if (!existing_batch) death_batch_.clear();
            if (state_.status == GameStatus::running) {
                run_until_waiting(FlowStep::departure);
            }
        } catch (...) {
            abort_failure();
        }
    }
    FlowStep Game::normalize_departures() {
        if (phase() == Phase::collaboration) {
            std::erase_if(night_.collaborations, [&](const auto& group) {
                const auto& invocation = *group.invocation;
                if (alive(invocation.actor) && alive(invocation.targets.seats[0]) && owns_skill(invocation.actor, invocation.skill.lock())) return false;
                std::erase_if(window_.decisions, [&](const auto& decision) { return decision.id == group.decision_id; });
                return true;
            });
        }
        // Also clean a completed vote retained for an after-vote skill.
        const auto prune = [&](VoteState& voting) {
            auto& targets = voting.candidates;
            const auto end = std::remove_if(targets.seats.begin(), targets.seats.begin() + targets.count, [&](SeatId seat) { return player(seat).availability == Availability::removed; });
            targets.count = static_cast<std::uint8_t>(end - targets.seats.begin());
            for (auto& vote : voting.votes) {
                if (player(vote.voter).availability == Availability::removed ||
                    (vote.target && player(*vote.target).availability == Availability::removed)) {
                    vote.target.reset();
                    vote.submission = VoteSubmission::abstained;
                }
            }
        };
        if (day_.voting) prune(*day_.voting);
        if (day_.completed_vote) prune(*day_.completed_vote);
        const auto phase = state_.phase.phase;
        if (phase != Phase::sheriff_signup && sheriff_election_window()) {
            std::erase_if(election_.candidates, [&](SeatId seat) { return !election_eligible(seat); });
            if (election_.candidates.size() <= 1) {
                return FlowStep::finish_election;
            }
        }
        if (window_.choice_actor && player(*window_.choice_actor).availability == Availability::removed) {
            if (state_.phase.phase == Phase::speech_order)
                return FlowStep::begin_day;
            else
                return FlowStep::finish_choice;
        }
        if (day_.speaking) {
            const auto actor = current_actor();
            if (actor && player(*actor).availability == Availability::removed) {
                return FlowStep::next_speech;
            }
        }
        return FlowStep::wait_for_input;
    }
} // namespace game_logic
