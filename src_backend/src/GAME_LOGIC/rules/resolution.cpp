#include "../game.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>

namespace game_logic {
    void Game::queue_skill(std::shared_ptr<const SkillInvocation> invocation) {
        const auto& definition = definition_.skills->at(invocation->skill_id);
        const auto instance = invocation->skill.lock();
        const auto order = instance ? instance->instance_id : 0;
        const auto actor = invocation->actor;
        state_.resolution.pending_skills.push({std::move(invocation), definition.priority, order, actor});
    }
    void Game::drain_skills() {
        while (!state_.resolution.pending_skills.empty() && state_.status == GameStatus::running) {
            const auto entry = state_.resolution.pending_skills.top();
            state_.resolution.pending_skills.pop();
            auto invocation = entry.invocation;
            if (!invocation || !seats_.contains(invocation->actor)) continue;
            const auto instance = invocation->skill.lock();
            if (!instance || !owns_skill(invocation->actor, instance) ||
                player(invocation->actor).availability == Availability::removed || !instance_ready(invocation->actor, instance, invocation->at_night, invocation->window_id)) continue;
            const auto found = definition_.skills->find(invocation->skill_id);
            const auto parameters = instance->parameters;
            if (found == definition_.skills->end() || !found->second.handler || !parameters) throw std::logic_error("missing callback");
            const auto& definition = found->second;
            if (std::find(definition.windows.begin(), definition.windows.end(), invocation->phase) == definition.windows.end() ||
                std::find(definition.triggers.begin(), definition.triggers.end(), invocation->trigger) == definition.triggers.end()) continue;
            if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
                const auto window = night_windows_.find(invocation->window_id);
                if ((state_.phase.phase != Phase::night_resolution && state_.phase.phase != Phase::night_actions) || invocation->night != state_.phase.night ||
                    window == night_windows_.end() || !matches_step(invocation->skill_id, window->second) || !alive(invocation->actor)) continue;
            } else if (invocation->window_id != state_.phase.window_id || invocation->phase != state_.phase.phase)
                continue;
            if (invocation->trigger == SkillTrigger::active && invocation->phase == Phase::death_skill &&
                (choice_actor_ != invocation->actor || choice_skill_ != instance)) continue;
            // A team attack is executed by a representative; only each voter's own selection is personal.
            if (invocation->trigger == SkillTrigger::active && invocation->skill_id != SkillId::wolf_attack) {
                instance->last_selected_night = state_.phase.night;
                instance->selected_previous = invocation->phase == Phase::night_actions ? invocation->selected_targets : invocation->targets;
            }
            if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
                auto resolved = std::make_shared<SkillInvocation>(*invocation);
                if (resolved->skill_id != SkillId::exchange_targets && resolved->skill_id != SkillId::antidote)
                    for (std::uint8_t i = 0; i < resolved->targets.count; ++i)
                        resolved->targets.seats[i] = effect_target(resolved->actor, resolved->targets.seats[i], resolved->skill_id);
                for (std::uint8_t i = 0; i < resolved->helpers.count; ++i)
                    resolved->helpers.seats[i] = exchanged_target(resolved->helpers.seats[i]);
                invocation = std::move(resolved);
            }
            bool targets_valid = invocation->targets.count <= MAX_PLAYERS;
            // A committed dawn may eliminate the king's accepted target before the explosion resolves.
            for (std::uint8_t index = 0; targets_valid && index < invocation->targets.count; ++index)
                targets_valid = invocation->skill_id == SkillId::self_destruct_attack ||
                                valid_skill_target(invocation->skill_id, invocation->targets.seats[index]);
            if (!targets_valid) continue;
            if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
                const auto& targets = invocation->targets;
                if (std::any_of(targets.seats.begin(), targets.seats.begin() + targets.count, [&](SeatId target) { return !repeat_target_allowed(invocation->actor, *instance, target); })) continue;
                if (shares_merchant_targets(invocation->actor, *instance) && targets.count > 1) {
                    SeatTargets distinct;
                    for (std::uint8_t i = 0; i < targets.count; ++i)
                        distinct.remember(targets.seats[i]);
                    if (distinct.count != targets.count) continue;
                }
                const auto id = invocation->skill_id;
                if ((id == SkillId::charm || id == SkillId::disrupt_wolves) && player(targets.seats[0]).delayed_until_day) continue;
                if (id == SkillId::awakened_attack && !instance->enhanced && instance->origin == SkillOrigin::granted && wolf_target_ == targets.seats[0]) continue;
            }
            if (invocation->skill_id == SkillId::wolf_witch_inspection && player(invocation->targets.seats[0]).faction == WOLF_FACTION) continue;
            const std::uint16_t cost = definition.charge == SkillCharge::per_target ? invocation->targets.count : 1;
            if (definition.charge != SkillCharge::deferred && instance->remaining_uses && *instance->remaining_uses < cost) continue;
            // Callbacks own all arguments while executing, but never own other queued skill instances.
            const auto result = found->second.handler(shared_from_this(), invocation, parameters);
            if (result.error != CommandError::none) throw std::runtime_error("skill callback failed");
            if (!result.state_changed) continue;
            if (instance->remaining_uses && definition.charge != SkillCharge::deferred)
                *instance->remaining_uses -= cost;
            if (instance->last_used_window != invocation->window_id) instance->uses_in_window = 0;
            instance->last_used_window = invocation->window_id;
            ++instance->uses_in_window;
            instance->last_used_night = state_.phase.night;
            instance->previous_targets = invocation->targets;
            if (instance->skill_id == SkillId::protect && (instance->origin == SkillOrigin::role || instance->origin == SkillOrigin::granted))
                for (std::uint8_t i = 0; i < invocation->targets.count; ++i)
                    player(invocation->actor).current_guards.remember(invocation->targets.seats[i]);
            if (parameters->once_per_target) {
                const auto& selected = invocation->phase == Phase::night_actions ? invocation->selected_targets : invocation->targets;
                for (std::uint8_t i = 0; i < invocation->targets.count; ++i) {
                    instance->used_targets.remember(invocation->targets.seats[i]);
                    if (invocation->trigger == SkillTrigger::active) instance->selected_used.remember(selected.seats[i]);
                }
            }
        }
    }

    void Game::begin_batch() {
        if (death_batch_.active) return;
        death_batch_.active = true;
        death_batch_.judged = false;
        death_batch_.starting_counts.fill(0);
        death_batch_.starting_foxes.clear();
        death_batch_.death_choices.clear();
        death_batch_.records.clear();
        death_batch_.badges.clear();
        death_batch_.last_words.clear();
        for (const auto& [seat, id] : seats_) {
            (void)id;
            const auto& participant = player(seat);
            if (participant.life != LifeState::eliminated) {
                ++death_batch_.starting_counts[static_cast<std::size_t>(participant.victory_group)];
                if (participant.current_role == RoleId::cursed_fox) death_batch_.starting_foxes.insert(seat);
            }
        }
    }
    DeathSource Game::reserve_death(DeathSource death) {
        if (next_death_ == std::numeric_limits<std::uint64_t>::max()) throw std::overflow_error("death order exhausted");
        death.reserved_order = next_death_++;
        return death;
    }
    std::optional<DeathSource> Game::pending_lethal_source(SeatId seat) const {
        if (death_batch_.pending.empty() || player(seat).life == LifeState::eliminated) return {};
        // Apply the same direct-source and prevention rules as dawn, with virtual resource consumption.
        // A departure itself never spends a shield, opens a death choice or announces another victim.
        auto plan = deferred_dawn_ ? plan_night_protections() : DawnProtectionPlan{death_batch_.pending, {}, {}};
        DeathPreview preview;
        preview.spent = std::move(plan.spent_substitutes);
        for (const auto& hit : plan.hits)
            if (hit.at_night && player(hit.seat).life != LifeState::delayed_elimination) preview.pending_night[hit.seat] = true;
        for (const auto& hit : DeathBatch::direct_candidates(plan.hits)) {
            if (!election_eligible(hit.seat) || preview.eliminated.contains(hit.seat)) continue;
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
    void Game::commit_dawn() {
        if (dawn_committed_) return;
        dawn_committed_ = true;
        for (const auto& death : DeathBatch::direct_candidates(death_batch_.pending))
            if (player(death.seat).availability != Availability::removed) eliminate(death);
        death_batch_.pending.clear();
        // Rescue and replacement can cancel separate lethal effects on the same seat.
        for (auto& participant : state_.players)
            if (participant.life == LifeState::pending_elimination && participant.availability != Availability::removed)
                participant.life = LifeState::alive;
        // Finish dawn follows before sampling the living ring, including when an election is interrupted.
        drain_linked_deaths();
        dawn_replacements_.clear();
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (has_ability(seat, SkillId::detect_neighbor_wolf)) {
                bear_roared_ = false;
                invoke_passive(seat, SkillId::detect_neighbor_wolf, SkillTrigger::dawn, true);
            }
        }
        drain_skills();
    }
    void Game::eliminate(DeathSource death) {
        auto& participant = player(death.seat);
        const bool already_eliminated = participant.life == LifeState::eliminated;
        if (!already_eliminated) {
            if (!death_batch_.active) throw std::logic_error("death outside settlement");
            if (prevent_elimination(death)) return;
        }
        // A night follow still removes a seat from the dawn ring if a public daytime action killed it first.
        if (death.at_night || death.cause == DeathCause::departure) dawn_survivors_[death.seat] = false;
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
        if (!death.reserved_order && next_death_ == std::numeric_limits<std::uint64_t>::max()) throw std::overflow_error("death order exhausted");
        const auto order = death.reserved_order ? *death.reserved_order : next_death_++;
        death_batch_.records.push_back({death, participant.victory_group, participant.faction, order});
        if (death.last_words) death_batch_.last_words.push_back(death.seat);
        if (state_.sheriff.holder == death.seat && death.cause != DeathCause::departure) death_batch_.badges.push_back(death.seat);
        participant.life = LifeState::eliminated;
        std::erase_if(servants_, [&](const auto& servant) { return servant.target == death.seat; });
        participant.death_cause = death.cause;
        participant.death_order = order;
        participant.death_at_night = death.at_night;
        if (definition_.game_template.rules.reveal_eliminated_roles) reveal(death.seat);
        participant.can_speak = false;
        participant.can_vote = false;
        death_batch_.judged = false;
        if (death.cause == DeathCause::exile) previous_exile_ = death.seat;
        enqueue_death_choices(death);
        death_links(death);
        if (death.cause == DeathCause::departure && state_.sheriff.holder == death.seat) {
            change_badge({}, "departure");
        }
        events_.emplace_back(game_sync::DeathAnnounced{death.seat});
    }
    bool Game::finished_elimination(SeatId seat) const {
        if (player(seat).life != LifeState::eliminated) return false;
        if (status() != GameStatus::running) return true;
        // The current choice was already popped. Later choices for this seat can sit behind other actors.
        if (choice_actor_ == seat && (phase() == Phase::death_skill || phase() == Phase::badge_transfer || phase() == Phase::last_words)) return false;
        return std::ranges::none_of(death_batch_.death_choices, [seat](const auto& choice) { return choice.first == seat; }) &&
               std::ranges::find(death_batch_.badges, seat) == death_batch_.badges.end() && std::ranges::find(death_batch_.last_words, seat) == death_batch_.last_words.end();
    }

    void Game::judge_batch() {
        std::ranges::sort(death_batch_.records, {}, &DeathRecord::order);
        auto counts = death_batch_.starting_counts;
        auto foxes = death_batch_.starting_foxes;
        for (const auto& record : death_batch_.records) {
            --counts[static_cast<std::size_t>(record.group)];
            foxes.erase(record.death.seat);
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
            if (definition_.game_template.rules.fox_intercepts_victory && !foxes.empty()) winner = FOX_FACTION;
            GameOutcome outcome;
            outcome.reason = EndReason::victory;
            outcome.winning_factions.push_back(*winner);
            outcome.decisive_death_order = record.order;
            for (const auto& [seat, identity] : seats_) {
                SeatTargets visited;
                auto target = seat;
                while (player(target).idol && !visited.contains(target)) {
                    visited.seats[visited.count++] = target;
                    target = *player(target).idol;
                }
                player(seat).winning_faction = player(target).faction;
                if (*winner == FOX_FACTION ? foxes.contains(target) : player(seat).winning_faction == *winner)
                    outcome.winning_players.push_back(identity);
            }
            state_.outcome = std::move(outcome);
            state_.status = GameStatus::finished;
            state_.phase.phase = Phase::finished;
            state_.phase.deadline.reset();
            state_.voting.reset();
            state_.speaking.reset();
            state_.resolution.decisions.clear();
            choice_actor_.reset();
            death_batch_.clear();
            // The worker publishes the committed outcome together with the dealt cards.
            return;
        }
        death_batch_.judged = true;
    }
    void Game::open_choice(Phase phase, SeatId actor) {
        auto timeout = duration(phase);
        if (phase == Phase::last_words && player(actor).death_cause == DeathCause::self_destruct)
            timeout = definition_.game_template.rules.self_destruct_last_words_duration;
        state_.speaking.reset();
        open_window(phase, timeout, phase == Phase::last_words ? std::optional{actor} : std::nullopt);
        choice_actor_ = actor;
        if (phase == Phase::last_words) return;
        if (next_decision_ == std::numeric_limits<DecisionId>::max()) throw std::overflow_error("decision exhausted");
        PendingDecision decision;
        decision.id = next_decision_++;
        decision.actors.count = 1;
        decision.actors.seats[0] = actor;
        state_.resolution.decisions.push_back(std::move(decision));
    }
    void Game::drain_linked_deaths() {
        while (!death_batch_.follows.empty()) {
            const auto death = death_batch_.follows.front();
            death_batch_.follows.pop_front();
            if (death.at_night) {
                // A redirected hit has already passed its substitute's defenses with the original cause.
                if (death.is_night_follow() && dawn_protections_[death.seat].prevents(death.cause, death.bypass_protection)) continue;
                if (const auto* replacement = night_replacement(death.seat, {})) {
                    replacement->skill->effect_spent = true;
                    if (const auto redirected = replacement_hit(death, *replacement)) death_batch_.follows.push_back(*redirected);
                    continue;
                }
            }
            eliminate(death);
        }
    }
    void Game::continue_resolution() {
        if (state_.status != GameStatus::running) return;
        // Public deaths trigger their links immediately. Unannounced night hits stay in death_batch_.pending.
        drain_linked_deaths();
        if (deferred_dawn_ && continuation_ == Continuation::resume_speech) {
            // Resume the public turn before rescue regardless of the hidden night damage.
            resume_speech();
            return;
        }
        if (continuation_ == Continuation::night) {
            expire_day_delays();
            drain_linked_deaths();
        }
        while (!death_batch_.death_choices.empty()) {
            const auto [seat, weak] = death_batch_.death_choices.front();
            death_batch_.death_choices.pop_front();
            const auto skill = weak.lock();
            if (!owns_skill(seat, skill) || !instance_ready(seat, skill, player(seat).death_at_night) || player(seat).availability == Availability::removed || living().empty()) continue;
            choice_skill_ = skill;
            open_choice(Phase::death_skill, seat);
            return;
        }
        if (!death_batch_.judged) {
            judge_batch();
            if (state_.status != GameStatus::running) return;
        }
        while (!death_batch_.badges.empty()) {
            const auto seat = death_batch_.badges.front();
            death_batch_.badges.pop_front();
            if (player(seat).availability == Availability::removed || state_.sheriff.holder != seat) continue;
            open_choice(Phase::badge_transfer, seat);
            return;
        }
        while (!death_batch_.last_words.empty()) {
            const auto seat = death_batch_.last_words.front();
            death_batch_.last_words.pop_front();
            if (player(seat).availability == Availability::removed) continue;
            open_choice(Phase::last_words, seat);
            return;
        }
        death_batch_.clear();
        state_.resolution.decisions.clear();
        choice_actor_.reset();
        if (continuation_ == Continuation::day)
            begin_day();
        else if (continuation_ == Continuation::resume_speech)
            resume_speech();
        else if (continuation_ == Continuation::exile)
            begin_vote(VoteKind::exile, living(true), 0);
        else
            begin_night();
    }
    void Game::resume_speech() {
        std::vector<SeatId> order;
        if (suspended_speech_)
            for (std::uint8_t index = suspended_speech_->next_index; index < suspended_speech_->order.count; ++index) {
                const auto seat = suspended_speech_->order.seats[index];
                if (eligible_speaker(seat, suspended_phase_)) order.push_back(seat);
            }
        suspended_speech_.reset();
        begin_speeches(std::move(order), suspended_phase_);
    }
    void Game::finish_choice() {
        if (state_.phase.phase == Phase::alchemy) {
            if (!offer_alchemy()) finish_alchemy();
            return;
        }
        if (state_.phase.phase == Phase::before_exile) {
            state_.phase.phase = Phase::exile_vote;
            finish_vote();
            return;
        }
        if (state_.phase.phase == Phase::after_vote) {
            if (offer_vote_skills(Phase::after_vote)) return;
            completed_vote_.reset();
        }
        choice_skill_.reset();
        if (state_.phase.phase == Phase::badge_transfer && state_.sheriff.holder == choice_actor_) {
            change_badge({}, "timeout");
        }
        choice_actor_.reset();
        state_.resolution.decisions.clear();
        continue_resolution();
    }

    void Game::remove_members(std::span<const PlayerId> identities, TimePoint now) noexcept {
        try {
            if (state_.status != GameStatus::running) return;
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
                if (auto earlier = pending_lethal_source(seat)) departure.reserved_order = earlier->reserved_order;
                participant.availability = Availability::removed;
                intents_.erase(seat);
                pending_copies_.erase(seat);
                std::erase_if(night_attacks_, [seat](const auto& hit) { return (!hit.team_attack && hit.actor == seat) || hit.seat == seat; });
                std::erase_if(protections_, [seat](const auto& effect) { return effect.actor == seat || effect.target == seat; });
                // A cast shield can fall back to its caster even when its chosen target leaves.
                std::erase_if(secret_bodies_, [seat](const auto& shield) { return shield.actor == seat; });
                candidates_.erase(seat);
                if (state_.sheriff.holder == seat) {
                    change_badge({}, "departure");
                }
                eliminate(departure);
            }
            std::erase_if(death_batch_.pending, [&](const auto& death) { return player(death.seat).availability == Availability::removed; });
            if (phase() == Phase::night_actions) {
                const auto wounds = antidote_targets();
                std::erase_if(intents_, [&](const auto& entry) {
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
                normalize_departures();
                settle_completed_windows();
            }
        } catch (...) {
            abort(EndReason::resource_failure);
        }
    }
    void Game::normalize_departures() {
        if (phase() == Phase::collaboration) {
            std::erase_if(collaborations_, [&](const auto& group) {
                const auto& invocation = *group.invocation;
                if (alive(invocation.actor) && alive(invocation.targets.seats[0])) return false;
                std::erase_if(state_.resolution.decisions, [&](const auto& decision) { return decision.id == group.decision_id; });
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
        if (state_.voting) prune(*state_.voting);
        if (completed_vote_) prune(*completed_vote_);
        const auto phase = state_.phase.phase;
        if (phase != Phase::sheriff_signup && sheriff_election_window()) {
            std::erase_if(candidates_, [&](SeatId seat) { return !election_eligible(seat); });
            if (candidates_.size() <= 1) {
                finish_election();
                return;
            }
        }
        if (choice_actor_ && player(*choice_actor_).availability == Availability::removed) {
            if (state_.phase.phase == Phase::speech_order)
                begin_day();
            else
                finish_choice();
            return;
        }
        if (state_.speaking) {
            const auto actor = current_actor();
            if (actor && player(*actor).availability == Availability::removed) {
                next_speech();
                return;
            }
        }
        if (state_.voting) {
            auto& voting = *state_.voting;
            if ((state_.phase.phase == Phase::sheriff_vote || state_.phase.phase == Phase::exile_vote || state_.phase.phase == Phase::tie_vote) &&
                std::all_of(voting.votes.begin(), voting.votes.end(), [](const auto& record) { return record.submission != VoteSubmission::pending; })) finish_vote();
        }
    }
} // namespace game_logic
