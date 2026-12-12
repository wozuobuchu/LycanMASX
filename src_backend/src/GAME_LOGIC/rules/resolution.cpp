#include "../game.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>

namespace game_logic {
    void Game::begin_batch() {
        if (death_batch_.active) return;
        death_batch_.active = true;
        death_batch_.judged = false;
        death_batch_.starting_alive = {};
        death_batch_.death_choices.clear();
        death_batch_.records.clear();
        death_batch_.badges.clear();
        death_batch_.last_words.clear();
        for (const auto& [seat, id] : seats_) {
            (void)id;
            const auto& participant = player(seat);
            death_batch_.starting_groups[seat] = participant.victory_group;
            death_batch_.starting_factions[seat] = participant.faction;
            if (participant.life != LifeState::eliminated) death_batch_.starting_alive.set(seat);
        }
    }
    DeathSource Game::reserve_death(DeathSource death) {
        if (next_death_ == std::numeric_limits<std::uint64_t>::max()) throw RuleFailure{FailureKind::progression};
        death.reserved_order = next_death_++;
        return death;
    }
    std::optional<DeathSource> Game::pending_lethal_source(SeatId seat) const {
        if (death_batch_.pending.empty() || player(seat).life == LifeState::eliminated) return {};
        // Apply the same direct-source and prevention rules as dawn, with virtual resource consumption.
        // A departure itself never spends a shield, opens a death choice or announces another victim.
        auto plan = night_.deferred_dawn ? plan_night_protections() : DawnProtectionPlan{death_batch_.pending, {}, {}};
        DeathPreview preview;
        preview.spent = std::move(plan.spent_substitutes);
        for (const auto& hit : plan.hits)
            if (hit.at_night && player(hit.seat).life != LifeState::delayed_elimination) preview.pending_night[hit.seat] = true;
        for (const auto& hit : DeathBatch::direct_candidates(plan.hits)) {
            if (!player(hit.seat).in_play() || preview.eliminated.contains(hit.seat)) continue;
            const auto decision = prevention_for(hit, &preview);
            if (decision.delayed) continue;
            if (decision.passive) {
                preview.spent.push_back(decision.passive);
                if (decision.passive->skill_id == SkillId::delay_elimination) {
                    preview.pending_night[hit.seat] = false;
                    if (decision.passive->origin_role == RoleId::white_cat) preview.delayed.remember(hit.seat);
                }
                continue;
            }
            if (decision.substitute) {
                preview.spent.push_back(decision.substitute->instance);
                continue;
            }
            if (hit.seat == seat) return hit;
            preview.eliminated.remember(hit.seat);
        }
        return {};
    }
    bool Game::awaits_earlier_death(SeatId seat, std::uint64_t order, bool include_idols) const noexcept {
        if (night_.dawn_committed || death_batch_.pending.empty()) return false;
        SeatTargets lineage;
        while (!lineage.contains(seat)) {
            lineage.remember(seat);
            const auto& owner = player(seat);
            if (!include_idols || owner.dealt_role != RoleId::awakened_lonely_maiden || !owner.idol) break;
            seat = *owner.idol;
        }
        const auto precedes_succession = [&](const DeathSource& hit) {
            return hit.reserved_order && *hit.reserved_order < order && lineage.contains(hit.seat);
        };
        for (const auto& hit : death_batch_.pending) {
            if (precedes_succession(hit)) return true;
            if (!night_.deferred_dawn || !hit.at_night || night_.dawn_replacements.empty()) continue;
            // Rescue or departure can change which hit spends a shield or substitute. Follow
            // possible transfers with this hit's defenses and the substitute's reserved order.
            SeatTargets reachable;
            reachable.remember(hit.seat);
            for (std::size_t i = 0; i < reachable.count; ++i) {
                for (const auto& link : night_.dawn_replacements) {
                    if (link.actor != reachable.seats[i] || !can_replace_at_dawn(link)) continue;
                    if (const auto redirected = replacement_hit(hit, link)) {
                        if (precedes_succession(*redirected)) return true;
                        reachable.remember(link.target);
                    }
                }
            }
        }
        return false;
    }
    void Game::commit_dawn() {
        if (night_.dawn_committed) return;
        night_.dawn_committed = true;
        auto effects = std::move(death_batch_.deferred_effects);
        for (const auto& death : DeathBatch::direct_candidates(death_batch_.pending))
            if (player(death.seat).availability != Availability::removed) effects.push_back({death, {}});
        death_batch_.pending.clear();
        std::ranges::stable_sort(effects, {}, [](const auto& effect) { return effect.death.reserved_order; });
        for (const auto& effect : effects) {
            if (!effect.heir)
                eliminate(effect.death, effect.links_settled);
            else
                inherit_idol(*effect.heir, effect.death);
            if (status() != GameStatus::running) return;
        }
        // Rescue and replacement can cancel separate lethal effects on the same seat.
        for (auto& participant : state_.players)
            if (participant.life == LifeState::pending_elimination && participant.availability != Availability::removed)
                participant.life = LifeState::alive;
        // Finish dawn follows before sampling the living ring, including when an election is interrupted.
        drain_linked_deaths();
        if (status() != GameStatus::running) return;
        night_.dawn_replacements.clear();
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (has_ability(seat, SkillId::detect_neighbor_wolf)) {
                persistent_.bear_roared = false;
                invoke_passive(seat, SkillId::detect_neighbor_wolf, SkillTrigger::dawn, true);
            }
        }
        drain_skills();
    }
    void Game::announce_elimination(SeatId seat) {
        auto& participant = player(seat);
        if (participant.death_announced) return;
        participant.death_announced = true;
        participant.can_speak = false;
        participant.can_vote = false;
        events_.emplace_back(game_sync::DeathAnnounced{seat});
    }
    void Game::eliminate(DeathSource death, bool links_settled) {
        auto& participant = player(death.seat);
        const bool already_eliminated = participant.life == LifeState::eliminated;
        if (!already_eliminated) {
            if (!death_batch_.active) throw RuleFailure{FailureKind::invalid_state};
            if (death.cause != DeathCause::departure && participant.dealt_role == RoleId::awakened_lonely_maiden && participant.idol &&
                awaits_earlier_death(*participant.idol, death.reserved_order.value_or(next_death_))) {
                if (!death.reserved_order) death = reserve_death(death);
                const bool day_follow = !death.at_night && (death.cause == DeathCause::linked_fate || death.cause == DeathCause::charm);
                if (day_follow && !participant.death_announced) {
                    const auto prevention = prevention_for(death);
                    if (!prevention.delayed && !prevention.passive && !prevention.substitute) {
                        // The follow is public now. Replay its cause, allegiance and death skills in reserved order.
                        participant.death_order = death.reserved_order;
                        if (definition_.game_template.rules.reveal_eliminated_roles) reveal(death.seat);
                        announce_elimination(death.seat);
                        if (!awaits_earlier_death(death.seat, *death.reserved_order, false)) {
                            death_links(death);
                            links_settled = true;
                        }
                    }
                }
                death_batch_.deferred_effects.push_back({death, {}, links_settled});
                return;
            }
            const bool confirmed_follow = participant.death_announced && participant.death_order == death.reserved_order;
            if (!confirmed_follow && prevent_elimination(death)) return;
            if (status() != GameStatus::running) return;
        }
        // A night follow still removes a seat from the dawn ring if a public daytime action killed it first.
        if (death.at_night || death.cause == DeathCause::departure) night_.dawn_survivors[death.seat] = false;
        if (already_eliminated) {
            // A night follow vetoes ordinary guns for this batch, including a pending king attack.
            if (death.is_night_follow()) {
                const auto record = std::find_if(death_batch_.records.begin(), death_batch_.records.end(), [&](const auto& entry) { return entry.death.seat == death.seat; });
                if (record != death_batch_.records.end()) {
                    std::erase_if(death_batch_.death_choices, [&](const auto& choice) {
                        const auto skill = choice.second.lock();
                        return choice.first == death.seat && skill && (skill->skill_id == SkillId::shoot || skill->skill_id == SkillId::awakened_shoot);
                    });
                    // Coincident night knives use the follow cause. Independent daytime deaths keep their order and effects.
                    if (record->death.is_knife()) {
                        participant.death_cause = death.cause;
                        record->death = death;
                        if (!death.last_words) std::erase(death_batch_.last_words, death.seat);
                    }
                }
            }
            return;
        }
        if (!death.reserved_order) death = reserve_death(death);
        const auto order = *death.reserved_order;
        death_batch_.records.push_back({death, order});
        if (death.last_words) death_batch_.last_words.push_back(death.seat);
        if (state_.sheriff.holder == death.seat && death.cause != DeathCause::departure) death_batch_.badges.push_back(death.seat);
        participant.life = LifeState::eliminated;
        std::erase_if(persistent_.servants, [&](const auto& servant) { return servant.target == death.seat; });
        participant.death_cause = death.cause;
        participant.death_order = order;
        participant.death_at_night = death.at_night;
        if (definition_.game_template.rules.reveal_eliminated_roles) reveal(death.seat);
        death_batch_.judged = false;
        if (death.cause == DeathCause::exile) persistent_.previous_exile = death.seat;
        for (const auto& [seat, identity] : seats_) {
            const auto& owner = player(seat);
            if (owner.dealt_role != RoleId::awakened_lonely_maiden || owner.idol != death.seat) continue;
            if (awaits_earlier_death(seat, order)) {
                death_batch_.deferred_effects.push_back({death, seat});
            } else {
                inherit_idol(seat, death);
            }
        }
        enqueue_death_choices(death);
        if (!links_settled) death_links(death);
        if (death.cause == DeathCause::departure && state_.sheriff.holder == death.seat) {
            change_badge({}, "departure");
        }
        announce_elimination(death.seat);
    }
    bool Game::finished_elimination(SeatId seat) const {
        if (player(seat).life != LifeState::eliminated) return false;
        if (status() != GameStatus::running) return true;
        // The current choice was already popped. Later choices for this seat can sit behind other actors.
        if (window_.choice_actor == seat && (phase() == Phase::death_skill || phase() == Phase::badge_transfer || phase() == Phase::last_words)) return false;
        return std::ranges::none_of(death_batch_.death_choices, [seat](const auto& choice) { return choice.first == seat; }) &&
               std::ranges::find(death_batch_.badges, seat) == death_batch_.badges.end() && std::ranges::find(death_batch_.last_words, seat) == death_batch_.last_words.end();
    }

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

    void Game::judge_batch() {
        std::ranges::sort(death_batch_.records, {}, &DeathRecord::order);
        // Dawn orders can be reserved before a public action. Reconstruct allegiance at each decisive prefix.
        auto groups = death_batch_.starting_groups;
        auto factions = death_batch_.starting_factions;
        auto alive = death_batch_.starting_alive;
        for (const auto& record : death_batch_.records) {
            const auto victim = record.death.seat;
            alive.reset(victim);
            std::array<int, static_cast<std::size_t>(VictoryGroup::SIZE)> counts{};
            for (const auto& [seat, identity] : seats_) {
                if (!alive.test(seat)) continue;
                if (player(seat).dealt_role == RoleId::awakened_lonely_maiden && player(seat).idol == victim) {
                    const bool exiled = record.death.cause == DeathCause::exile;
                    groups[seat] = exiled ? VictoryGroup::werewolf : groups[victim];
                    factions[seat] = exiled ? WOLF_FACTION : factions[victim];
                }
                ++counts[static_cast<std::size_t>(groups[seat])];
            }
            const auto wolves = counts[static_cast<std::size_t>(VictoryGroup::werewolf)];
            const auto villagers = counts[static_cast<std::size_t>(VictoryGroup::villager)];
            const auto deities = counts[static_cast<std::size_t>(VictoryGroup::deity)];
            std::optional<FactionId> winner;
            if (wolves == 0)
                winner = GOOD_FACTION;
            else if (definition_.game_template.rules.victory_mode == VictoryMode::eliminate_opposing_faction) {
                if (villagers + deities == 0) winner = WOLF_FACTION;
            } else if ((initial_counts_[static_cast<std::size_t>(VictoryGroup::villager)] > 0 && villagers == 0) ||
                       (initial_counts_[static_cast<std::size_t>(VictoryGroup::deity)] > 0 && deities == 0))
                winner = WOLF_FACTION;
            if (!winner) continue;
            if (definition_.game_template.rules.fox_intercepts_victory && counts[static_cast<std::size_t>(VictoryGroup::independent)] > 0) winner = FOX_FACTION;
            GameOutcome outcome;
            outcome.reason = EndReason::victory;
            outcome.winning_factions.push_back(*winner);
            outcome.decisive_death_order = record.order;
            for (const auto& [seat, identity] : seats_) {
                SeatTargets visited;
                auto target = seat;
                while (player(target).dealt_role != RoleId::awakened_lonely_maiden && player(target).idol && !visited.contains(target)) {
                    visited.seats[visited.count++] = target;
                    target = *player(target).idol;
                }
                player(seat).winning_faction = factions[target];
                if (*winner == FOX_FACTION ? (alive.test(target) && factions[target] == FOX_FACTION) : player(seat).winning_faction == *winner)
                    outcome.winning_players.push_back(identity);
            }
            finish(std::move(outcome));
            return;
        }
        death_batch_.judged = true;
    }
    void Game::open_choice(Phase phase, SeatId actor, std::shared_ptr<SkillState> skill) {
        auto timeout = duration(phase);
        if (phase == Phase::last_words && player(actor).death_cause == DeathCause::self_destruct)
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
    void Game::drain_linked_deaths() {
        while (status() == GameStatus::running && !death_batch_.follows.empty()) {
            const auto death = death_batch_.follows.front();
            death_batch_.follows.pop_front();
            if (death.at_night) {
                // A redirected hit has already passed its substitute's defenses with the original cause.
                if (death.is_night_follow() && night_.dawn_protections[death.seat].prevents(death.cause, death.bypass_protection)) continue;
                if (const auto* replacement = night_replacement(death.seat, {})) {
                    replacement->skill->effect_spent = true;
                    if (const auto redirected = replacement_hit(death, *replacement)) death_batch_.follows.push_back(*redirected);
                    continue;
                }
            }
            eliminate(death);
        }
    }
    FlowStep Game::resolve_deaths() {
        if (state_.status != GameStatus::running) return FlowStep::wait_for_input;
        // Public deaths trigger their links immediately. Unannounced night hits stay in death_batch_.pending.
        drain_linked_deaths();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        if (night_.deferred_dawn && resolution_.continuation == Continuation::resume_speech) {
            // Resume the public turn before rescue regardless of the hidden night damage.
            return FlowStep::resume_speech;
        }
        if (resolution_.continuation == Continuation::night) {
            expire_day_delays();
            drain_linked_deaths();
            if (status() != GameStatus::running) return FlowStep::wait_for_input;
        }
        while (!death_batch_.death_choices.empty()) {
            const auto [seat, weak] = death_batch_.death_choices.front();
            death_batch_.death_choices.pop_front();
            const auto skill = weak.lock();
            if (!owns_skill(seat, skill) || !instance_ready(seat, skill, player(seat).death_at_night, window() + 1) || player(seat).availability == Availability::removed || living().empty()) continue;
            open_choice(Phase::death_skill, seat, skill);
            return FlowStep::wait_for_input;
        }
        if (!death_batch_.judged) {
            judge_batch();
            if (state_.status != GameStatus::running) return FlowStep::wait_for_input;
        }
        while (!death_batch_.badges.empty()) {
            const auto seat = death_batch_.badges.front();
            death_batch_.badges.pop_front();
            if (player(seat).availability == Availability::removed || state_.sheriff.holder != seat) continue;
            open_choice(Phase::badge_transfer, seat);
            return FlowStep::wait_for_input;
        }
        while (!death_batch_.last_words.empty()) {
            const auto seat = death_batch_.last_words.front();
            death_batch_.last_words.pop_front();
            if (player(seat).availability == Availability::removed) continue;
            open_choice(Phase::last_words, seat);
            return FlowStep::wait_for_input;
        }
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
            begin_batch();
            for (const auto seat : removed) {
                auto& participant = player(seat);
                DeathSource departure{seat, DeathCause::departure, false, false};
                // Only inherit a hit that would eliminate this seat; departure itself never triggers a passive.
                if (auto earlier = pending_lethal_source(seat)) {
                    departure.reserved_order = earlier->reserved_order;
                    // Keep the earlier cause of an already announced follow when departure removes its pending hits.
                    if (participant.death_announced) death_batch_.deferred_effects.push_back({*earlier, {}});
                }
                participant.availability = Availability::removed;
                night_.intents.erase(seat);
                night_.pending_copies.erase(seat);
                std::erase_if(night_.attacks, [seat](const auto& hit) { return (!hit.team_attack && hit.actor == seat) || hit.seat == seat; });
                std::erase_if(night_.protections, [seat](const auto& effect) { return effect.actor == seat || effect.target == seat; });
                // A cast shield can fall back to its caster even when its chosen target leaves.
                std::erase_if(night_.secret_bodies, [seat](const auto& shield) { return shield.actor == seat; });
                election_.candidates.erase(seat);
                if (state_.sheriff.holder == seat) {
                    change_badge({}, "departure");
                }
                if (!participant.death_announced) eliminate(departure);
                night_.dawn_survivors[seat] = false;
            }
            std::erase_if(death_batch_.pending, [&](const auto& death) { return player(death.seat).availability == Availability::removed; });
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
            if (can_judge && !death_batch_.judged) judge_batch();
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
                if (alive(invocation.actor) && alive(invocation.targets.seats[0])) return false;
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
