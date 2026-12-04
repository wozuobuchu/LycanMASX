#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    bool Game::valid_skill_target(SkillId skill, SeatId seat) const {
        if (alive(seat)) return true;
        if (!election_eligible(seat) || player(seat).life != LifeState::pending_elimination) return false;
        return skill == SkillId::duel || skill == SkillId::self_destruct_attack || skill == SkillId::shoot ||
               skill == SkillId::awakened_shoot || skill == SkillId::alchemical_antidote;
    }

    bool Game::has_concealed_night_targets() const noexcept {
        // Use only the public deal schedule: even the absence of an actual swap is private.
        return std::any_of(night_steps_.begin(), night_steps_.end(), [](NightStep step) {
            return step == NightStep::exchange || step == NightStep::redirect || step == NightStep::devour;
        });
    }
    bool Game::shares_merchant_targets(SeatId actor, const SkillState& instance) const {
        if (instance.skill_id != SkillId::inspect_alignment && instance.skill_id != SkillId::poison && instance.skill_id != SkillId::protect) return false;
        if (instance.origin != SkillOrigin::role && instance.origin != SkillOrigin::granted) return false;
        return std::ranges::any_of(player(actor).skills, [&](const auto& other) {
            return other->skill_id == instance.skill_id &&
                   other->origin == (instance.origin == SkillOrigin::role ? SkillOrigin::granted : SkillOrigin::role);
        });
    }
    bool Game::selection_allowed_by_history(SeatId actor, const SkillState& instance, SeatId selected) const {
        if (shares_merchant_targets(actor, instance)) {
            if (instance.skill_id == SkillId::protect && player(actor).previous_guards.contains(selected)) return false;
            for (const auto& other : player(actor).skills)
                if (other->skill_id == instance.skill_id &&
                    (other->origin == SkillOrigin::role || other->origin == SkillOrigin::granted) &&
                    other->selections.last_successful_night[selected] == state_.phase.night) return false;
            const auto [first, last] = intents_.equal_range(actor);
            for (auto it = first; it != last; ++it) {
                const auto& intent = *it->second;
                if (intent.window_id != window() || intent.skill_id != instance.skill_id || !intent.selected_targets.contains(selected)) continue;
                const auto source = intent.skill.lock();
                if (source && (source->origin == SkillOrigin::role || source->origin == SkillOrigin::granted)) return false;
            }
        }
        const auto& limits = *instance.parameters;
        if (limits.once_per_target && instance.selections.used_targets.contains(selected)) return false;
        const auto last_success = instance.selections.last_successful_night[selected];
        return !limits.target_cooldown_nights || !last_success || state_.phase.night - last_success > limits.target_cooldown_nights;
    }
    bool Game::team_target_allowed(SeatId effective) const {
        return alive(effective) && !player(effective).delayed_until_day && (!mist_targets_.count || mist_targets_.contains(effective));
    }
    bool Game::team_attack_allowed() const {
        return !wolf_pack_feared_ && !team_attack_weakened_ && disrupted_wolves_.empty() &&
               (state_.phase.night != 1 || definition_.game_template.rules.first_night_attacks);
    }

    TargetPolicy Game::target_policy(SeatId actor, const SkillState& instance) const {
        auto policy = instance.parameters->targets;
        const auto id = instance.skill_id;
        if (amplified_.contains(actor) && instance.origin == SkillOrigin::role && policy.max_targets == 1 &&
            (id == SkillId::protect || id == SkillId::inspect_alignment || id == SkillId::antidote || id == SkillId::poison)) policy.max_targets = 2;
        if (id == SkillId::antidote) {
            const auto self_save = definition_.game_template.rules.witch_self_save;
            policy.allow_self = self_save == SelfSavePolicy::allowed || (self_save == SelfSavePolicy::first_night_only && state_.phase.night == 1);
        }
        if (definition_.skills->at(id).charge == SkillCharge::per_target && instance.remaining_uses)
            policy.max_targets = static_cast<std::uint8_t>(std::min<std::uint16_t>(policy.max_targets, *instance.remaining_uses));
        return policy;
    }

    std::optional<Game::SkillOptions> Game::skill_options(SeatId actor, const std::shared_ptr<SkillState>& instance) const {
        const auto id = instance->skill_id;
        const auto& def = definition_.skills->at(id);
        const auto phase = this->phase();
        if (std::find(def.windows.begin(), def.windows.end(), phase) == def.windows.end() ||
            std::find(def.triggers.begin(), def.triggers.end(), SkillTrigger::active) == def.triggers.end() ||
            (phase == Phase::night_actions && !night_skill(id)) || !instance_ready(actor, instance, action_at_night(actor))) return {};
        UseSkill probe{instance, id, {}};
        SkillOptions result;
        if (id == SkillId::grant_skill) {
            probe.selected_skill = SkillId::inspect_alignment;
        }
        if (id == SkillId::patrol) probe.direction = Choice::clockwise;
        if (id == SkillId::cooperative_poison) {
            const auto count = 4 - instance->remaining_uses.value_or(3);
            std::vector<SeatId> helpers;
            for (const auto& [seat, unused] : seats_) {
                if (alive(seat) && !instance->selections.used_helpers.contains(seat)) helpers.push_back(seat);
            }
            if (helpers.size() < static_cast<std::size_t>(count)) return {};
            std::copy_n(helpers.begin(), count, probe.helpers.seats.begin());
            probe.helpers.count = static_cast<std::uint8_t>(count);
            result.helper_count = static_cast<std::uint8_t>(count);
            result.helpers = std::move(helpers);
        }
        const auto policy = target_policy(actor, *instance);
        const auto minimum = policy.min_targets;
        const auto maximum = policy.max_targets;
        if (maximum < minimum) return {};
        std::vector<SeatId> candidates;
        // Validate each selectable seat independently, then enforce the required number of distinct candidates.
        if (minimum == 0 && validate_skill(actor, probe, true) != CommandError::none) return {};
        if (maximum) {
            for (const auto& [seat, identity] : seats_) {
                (void)identity;
                probe.targets = SeatTargets{{seat}, 1};
                if (validate_skill(actor, probe, true) == CommandError::none) candidates.push_back(seat);
            }
            if (candidates.size() < minimum) return {};
        }
        result.minimum = minimum;
        result.maximum = maximum;
        result.candidates = std::move(candidates);
        return result;
    }
    CommandError Game::pass_error(SeatId actor) const {
        if (phase() != Phase::night_actions || !alive(actor)) return CommandError::wrong_phase;
        bool optional = false;
        for (const auto& instance : player(actor).skills) {
            if (!skill_options(actor, instance)) continue;
            if (instance->skill_id == SkillId::dream || instance->skill_id == SkillId::choose_idol) return CommandError::invalid_command;
            optional = true;
        }
        if (optional) return CommandError::none;
        return passed_.contains(actor) ? CommandError::duplicate_action : CommandError::wrong_phase;
    }

    CommandError Game::validate_skill(SeatId actor, const UseSkill& action, bool preview) const {
        const auto found = definition_.skills->find(action.skill_id);
        CommandError selection_error{};
        const auto instance = select_skill(actor, action, selection_error);
        if (!instance) return selection_error;
        if (found == definition_.skills->end() || !found->second.handler) return CommandError::skill_unavailable;
        if (action.selected_skill && action.skill_id != SkillId::grant_skill) return CommandError::invalid_command;
        if (action.skill_id == SkillId::grant_skill && (!action.selected_skill ||
                                                        std::find(MERCHANT_GIFTS.begin(), MERCHANT_GIFTS.end(), *action.selected_skill) == MERCHANT_GIFTS.end())) return CommandError::invalid_command;
        if (action.helpers.count && action.skill_id != SkillId::cooperative_poison) return CommandError::invalid_command;
        if (action.direction != Choice::none && action.skill_id != SkillId::patrol) return CommandError::invalid_command;
        const std::weak_ptr<SkillState> empty;
        if (action.skill.owner_before(empty) || empty.owner_before(action.skill))
            if (action.skill.lock() != instance) return CommandError::skill_unavailable;
        const auto& skill = found->second;
        if (std::find(skill.triggers.begin(), skill.triggers.end(), SkillTrigger::active) == skill.triggers.end()) return CommandError::skill_unavailable;
        if (std::find(skill.windows.begin(), skill.windows.end(), state_.phase.phase) == skill.windows.end()) return CommandError::wrong_phase;
        if (action.skill_id == SkillId::shoot || action.skill_id == SkillId::awakened_shoot || action.skill_id == SkillId::patrol) {
            if (state_.phase.phase != Phase::death_skill || choice_actor_ != actor || choice_skill_ != instance) return CommandError::wrong_phase;
        } else if (action.skill_id == SkillId::alchemical_antidote || action.skill_id == SkillId::retaliate_against_voters || action.skill_id == SkillId::restart_vote) {
            if (choice_actor_ != actor || choice_skill_ != instance) return CommandError::wrong_phase;
        } else if (!alive(actor))
            return CommandError::skill_unavailable;
        const auto parameters = instance->parameters;
        if (!parameters) return CommandError::skill_unavailable;
        if (state_.phase.night < parameters->first_night) return CommandError::wrong_phase;
        if (!instance->available_in_window(window())) return CommandError::wrong_phase;
        if (!instance_ready(actor, instance, action_at_night(actor))) return CommandError::resource_exhausted;
        if (state_.phase.phase == Phase::night_actions) {
            if (!night_skill(action.skill_id)) return CommandError::wrong_phase;
            const auto passed = passed_.find(actor);
            if (passed != passed_.end() && passed->second.contains(instance->instance_id)) return CommandError::duplicate_action;
            const bool potion = action.skill_id == SkillId::antidote || action.skill_id == SkillId::poison || action.skill_id == SkillId::cooperative_poison;
            const bool modifier = action.skill_id == SkillId::amplify || action.skill_id == SkillId::weaken;
            for (const auto& [seat, intent] : intents_)
                if (seat == actor && intent->window_id == state_.phase.window_id &&
                    (intent->skill.lock() == instance || ((potion || modifier) && intent->skill.lock() && intent->skill.lock()->origin == instance->origin && intent->skill.lock()->granted_by == instance->granted_by)))
                    return CommandError::duplicate_action;
        }
        const auto policy = target_policy(actor, *instance);
        if (action.targets.count > MAX_PLAYERS || action.targets.count < (preview && policy.min_targets ? 1 : policy.min_targets) || action.targets.count > policy.max_targets) return CommandError::invalid_target;
        const bool concealed = action.skill_id == SkillId::wolf_attack
                                   ? std::ranges::find(night_steps_, NightStep::exchange) != night_steps_.end()
                                   : has_concealed_night_targets();
        for (std::uint8_t index = 0; index < action.targets.count; ++index) {
            const auto selected = action.targets.seats[index];
            if (!seats_.contains(selected) || (!policy.allow_self && selected == actor)) return CommandError::invalid_target;
            if (!policy.allow_eliminated && !valid_skill_target(action.skill_id, selected)) return CommandError::invalid_target;
            for (std::uint8_t previous = 0; previous < index; ++previous)
                if (!policy.allow_duplicates && action.targets.seats[previous] == selected) return CommandError::invalid_target;
            if (!selection_allowed_by_history(actor, *instance, selected)) return CommandError::invalid_target;
            if (action.skill_id == SkillId::transfer_claw && !player(actor).known_wolves.contains(selected)) return CommandError::invalid_target;
            if (!concealed && player(selected).delayed_until_day &&
                (action.skill_id == SkillId::wolf_attack || action.skill_id == SkillId::charm || action.skill_id == SkillId::disrupt_wolves)) return CommandError::invalid_target;
        }
        if (action.skill_id == SkillId::wolf_attack && !team_attack_allowed()) return CommandError::skill_unavailable;
        if ((action.skill_id == SkillId::wolf_attack || action.skill_id == SkillId::awakened_attack) &&
            action.targets.seats[0] == actor && !can_self_attack(actor)) return CommandError::invalid_target;
        // Mist and team votes undergo the same exchange, so the original selectable seats reveal no swap.
        if (action.skill_id == SkillId::wolf_attack && mist_targets_.count && !mist_targets_.contains(exchanged_target(action.targets.seats[0])))
            return CommandError::invalid_target;
        if (action.skill_id == SkillId::awakened_attack && wolf_pack_feared_) return CommandError::skill_unavailable;
        if (action.skill_id == SkillId::awakened_charm && instance->last_used_night &&
            state_.phase.night - *instance->last_used_night <= 1) return CommandError::resource_exhausted;
        if (action.skill_id == SkillId::choose_idol && state_.phase.night != 1) return CommandError::wrong_phase;
        if ((action.skill_id == SkillId::charm || action.skill_id == SkillId::awakened_charm) && !definition_.game_template.rules.first_night_charm && state_.phase.night == 1) return CommandError::wrong_phase;
        if (action.skill_id == SkillId::enslave && std::any_of(servants_.begin(), servants_.end(), [actor](const auto& servant) { return servant.actor == actor; })) return CommandError::skill_unavailable;
        if (action.skill_id == SkillId::transfer_claw && !instance_ready(actor, companion_skill(actor, *instance, SkillId::awakened_shoot), true)) return CommandError::resource_exhausted;
        if (action.skill_id == SkillId::patrol && action.direction != Choice::clockwise && action.direction != Choice::counterclockwise) return CommandError::invalid_command;
        if (action.skill_id == SkillId::duel && (state_.phase.phase == Phase::tie_speech && vote_kind_ == VoteKind::sheriff)) return CommandError::wrong_phase;
        if (action.skill_id == SkillId::cooperative_poison) {
            const auto count = static_cast<std::uint8_t>(4 - instance->remaining_uses.value_or(3));
            if (action.helpers.count != count || action.helpers.count > MAX_PLAYERS) return CommandError::invalid_target;
            std::set<SeatId> unique;
            for (std::uint8_t index = 0; index < action.helpers.count; ++index) {
                const auto helper = action.helpers.seats[index];
                if (!alive(helper) || instance->selections.used_helpers.contains(helper) || !unique.insert(helper).second) return CommandError::invalid_target;
            }
        }
        if (action.skill_id == SkillId::retaliate_against_voters &&
            (!completed_vote_ || std::ranges::none_of(completed_vote_->votes, [&](const auto& vote) {
                return vote.submission == VoteSubmission::cast && vote.target == actor && alive(vote.voter);
            }))) return CommandError::skill_unavailable;
        if (action.skill_id == SkillId::alchemical_antidote && (std::none_of(death_batch_.pending.begin(), death_batch_.pending.end(), [&](const auto& death) { return death.team_attack && death.seat == action.targets.seats[0]; }) || !wolf_target_ || action.targets.seats[0] != *wolf_target_ ||
                                                                (action.targets.seats[0] == actor && state_.phase.night != 1))) return CommandError::invalid_target;
        if (action.skill_id == SkillId::antidote) {
            const auto wounds = antidote_targets();
            for (std::uint8_t index = 0; index < action.targets.count; ++index)
                if (!wounds.contains(action.targets.seats[index])) return CommandError::invalid_target;
        }
        return CommandError::none;
    }

    CommandResult Game::use_skill(SeatId actor, const UseSkill& action) {
        const auto error = validate_skill(actor, action);
        if (error != CommandError::none) return {error, false};
        auto invocation = std::make_shared<SkillInvocation>();
        invocation->skill_id = action.skill_id;
        CommandError selection_error{};
        const auto instance = select_skill(actor, action, selection_error);
        invocation->skill = instance;
        invocation->window_id = state_.phase.window_id;
        invocation->phase = state_.phase.phase;
        invocation->night = state_.phase.night;
        invocation->actor = actor;
        invocation->targets = action.targets;
        invocation->selected_targets = action.targets;
        invocation->helpers = action.helpers;
        invocation->selected_skill = action.selected_skill;
        invocation->direction = action.direction;
        invocation->at_night = action_at_night(actor);
        // Remember the accepted choice before a swap, reflection or team tally changes its targets.
        const auto gift = action.selected_skill ? definition_.skills->at(*action.selected_skill).key : std::string_view{};
        learn(actor, window(), PrivateSkillUse{definition_.skills->at(action.skill_id).key, instance->wire_id, instance->origin, instance->visible_source_seat(),
                                               action.targets, action.helpers, gift, action.direction});
        if (state_.phase.phase == Phase::night_actions) {
            intents_.emplace(actor, std::move(invocation));
            return {CommandError::none, true, action.skill_id == SkillId::wolf_attack};
        }
        const bool explosion = action.skill_id == SkillId::self_destruct || action.skill_id == SkillId::self_destruct_attack;
        const bool duel = action.skill_id == SkillId::duel;
        // A missed duel can turn its good target into a wolf when the duelist dies.
        const bool dueled_wolf = duel && player(action.targets.seats[0]).faction == WOLF_FACTION;
        const bool existing_batch = death_batch_.active;
        if (duel || explosion) begin_batch();
        const auto original_phase = state_.phase.phase;
        const bool during_election = original_phase == Phase::sheriff_speech ||
                                     (original_phase == Phase::tie_speech && vote_kind_ == VoteKind::sheriff);
        queue_skill(std::move(invocation));
        drain_skills();
        if (state_.status != GameStatus::running) return {CommandError::none, true};
        if ((duel || explosion) && instance->last_used_window != window()) {
            if (!existing_batch) death_batch_.clear();
            return {CommandError::none, true};
        }
        if (explosion) {
            if (during_election && !deferred_dawn_) commit_dawn();
            continuation_ = Continuation::night;
            state_.speaking.reset();
            state_.voting.reset();
        }
        if (duel) {
            continuation_ = dueled_wolf ? Continuation::night : Continuation::resume_speech;
            if (continuation_ == Continuation::resume_speech) {
                suspended_phase_ = original_phase;
                suspended_speech_ = state_.speaking;
            }
            state_.speaking.reset();
        }
        if (explosion && during_election) {
            const bool double_explosion = definition_.game_template.rules.sheriff_badge_explosion == BadgeExplosionPolicy::double_explosion;
            ++election_explosions_;
            if (action.skill_id == SkillId::self_destruct_attack || election_explosions_ >= (double_explosion ? 2 : 1)) {
                election_pending_ = false;
                const std::uint16_t round = original_phase == Phase::tie_speech ? 1 : 0;
                events_.emplace_back(game_sync::VoteResult{window(), VoteKind::sheriff, round, "no_sheriff", {}});
                change_badge({}, "election_cancelled");
            }
        }
        if (state_.status == GameStatus::running) {
            if (deferred_dawn_ && (explosion || (duel && continuation_ == Continuation::night))) {
                resume_after_alchemy_ = true;
                if (!offer_alchemy()) finish_alchemy();
                return {CommandError::none, true};
            }
            if (original_phase == Phase::before_exile) {
                // An ineffective restart follows the same ballot path as a declined flip.
                if (instance->last_used_window == window())
                    begin_speeches({actor}, Phase::day_speech);
                else
                    finish_choice();
                return {CommandError::none, true};
            }
            if (original_phase == Phase::alchemy) {
                if (!offer_alchemy()) finish_alchemy();
                return {CommandError::none, true};
            }
            if (original_phase == Phase::after_vote) {
                if (offer_vote_skills(Phase::after_vote)) return {CommandError::none, true};
                completed_vote_.reset();
            }
            state_.resolution.decisions.clear();
            choice_actor_.reset();
            continue_resolution();
        }
        return {CommandError::none, true};
    }

    CommandResult Game::apply_action(SeatId actor, const PlayerAction& action) {
        const auto phase = state_.phase.phase;
        if (const auto* skill = std::get_if<UseSkill>(&action)) {
            if (phase == Phase::death_skill || phase == Phase::before_exile || phase == Phase::after_vote || phase == Phase::alchemy) return {CommandError::wrong_phase, false};
            if (!skill->instance_id) return use_skill(actor, *skill);
            for (const auto& owned : player(actor).skills) {
                if (owned->wire_id != *skill->instance_id) continue;
                auto use = *skill;
                use.skill = owned;
                use.skill_id = owned->skill_id;
                return use_skill(actor, use);
            }
            return {CommandError::skill_unavailable, false};
        }
        if (const auto* vote = std::get_if<CastVote>(&action)) {
            if (!state_.voting || (phase != Phase::exile_vote && phase != Phase::sheriff_vote && phase != Phase::tie_vote)) return {CommandError::wrong_phase, false};
            auto& voting = *state_.voting;
            const auto record = std::find_if(voting.votes.begin(), voting.votes.end(), [actor](const auto& entry) { return entry.voter == actor; });
            if (record == voting.votes.end() || !player(actor).can_vote ||
                !(voting.kind == VoteKind::sheriff ? election_eligible(actor) : alive(actor))) return {CommandError::wrong_phase, false};
            if (record->submission != VoteSubmission::pending) return {CommandError::duplicate_action, false};
            if (vote->target) {
                const auto begin = voting.candidates.seats.begin();
                if (std::find(begin, begin + voting.candidates.count, *vote->target) == begin + voting.candidates.count ||
                    !(voting.kind == VoteKind::sheriff ? election_eligible(*vote->target) : alive(*vote->target))) return {CommandError::invalid_target, false};
            }
            record->target = vote->target;
            record->submission = vote->target ? VoteSubmission::cast : VoteSubmission::abstained;
            if (std::all_of(voting.votes.begin(), voting.votes.end(), [](const auto& entry) { return entry.submission != VoteSubmission::pending; })) finish_vote();
            return {CommandError::none, true};
        }
        if (std::holds_alternative<EndSpeech>(action)) {
            if (current_actor() != actor) return {CommandError::wrong_phase, false};
            if (phase == Phase::last_words)
                finish_choice();
            else if (phase == Phase::day_speech || phase == Phase::sheriff_speech || phase == Phase::tie_speech)
                next_speech();
            else
                return {CommandError::wrong_phase, false};
            return {CommandError::none, true};
        }
        if (std::holds_alternative<PassAction>(action)) {
            const auto error = pass_error(actor);
            if (error != CommandError::none) return {error, false};
            auto& declined = passed_[actor];
            const auto [first, last] = intents_.equal_range(actor);
            for (const auto& skill : player(actor).skills) {
                if (!night_skill(skill->skill_id) || skill->skill_id == SkillId::dream || skill->skill_id == SkillId::choose_idol) continue;
                const bool submitted = std::any_of(first, last, [&](const auto& entry) {
                    return entry.second->window_id == window() && entry.second->skill.lock() == skill;
                });
                if (!submitted) declined.insert(skill->instance_id);
            }
            return {CommandError::none, true, night_skill(SkillId::wolf_attack)};
        }
        if (const auto* candidacy = std::get_if<SheriffCandidacy>(&action)) {
            if (!definition_.game_template.rules.sheriff_enabled || !election_eligible(actor)) return {CommandError::wrong_phase, false};
            if (phase == Phase::sheriff_signup) {
                signup_answers_.remember(actor);
                if (candidacy->standing) {
                    // Withdrawing later does not restore a sheriff ballot.
                    registered_.insert(actor);
                    candidates_.insert(actor);
                } else
                    candidates_.erase(actor);
                return {CommandError::none, true};
            }
            if ((phase == Phase::sheriff_speech || (phase == Phase::tie_speech && vote_kind_ == VoteKind::sheriff)) &&
                !candidacy->standing && candidates_.contains(actor)) {
                candidates_.erase(actor);
                if (candidates_.size() <= 1)
                    finish_election();
                else if (current_actor() == actor)
                    next_speech();
                return {CommandError::none, true};
            }
            return {CommandError::wrong_phase, false};
        }
        if (const auto* answer = std::get_if<DecisionResponse>(&action)) {
            if (phase == Phase::collaboration) return answer_collaboration(actor, *answer);
            if (state_.resolution.decisions.empty() || state_.resolution.decisions.front().id != answer->decision_id || choice_actor_ != actor) return {CommandError::wrong_phase, false};
            if (phase == Phase::speech_order) {
                if ((answer->choice != Choice::clockwise && answer->choice != Choice::counterclockwise) || answer->targets.count != 0) return {CommandError::invalid_command, false};
                begin_day_speech(answer->choice);
                return {CommandError::none, true};
            }
            if (phase == Phase::badge_transfer) {
                std::optional<SeatId> recipient;
                if (answer->choice == Choice::accept && answer->targets.count == 1) {
                    recipient = answer->targets.seats[0];
                    if (!alive(*recipient) || !player(*recipient).can_vote) return {CommandError::invalid_target, false};
                } else if (answer->choice != Choice::reject || answer->targets.count)
                    return {CommandError::invalid_command, false};
                change_badge(recipient, recipient ? "transferred" : "discarded");
                finish_choice();
                return {CommandError::none, true};
            }
            if (phase == Phase::death_skill || phase == Phase::alchemy || phase == Phase::before_exile || phase == Phase::after_vote) {
                if (answer->choice == Choice::reject && !answer->targets.count) {
                    finish_choice();
                    return {CommandError::none, true};
                }
                auto instance = choice_skill_;
                if (!instance) return {CommandError::skill_unavailable, false};
                UseSkill use{instance, instance->skill_id, answer->targets, {}};
                if (use.skill_id == SkillId::patrol) {
                    if (answer->choice != Choice::clockwise && answer->choice != Choice::counterclockwise) return {CommandError::invalid_command, false};
                    use.direction = answer->choice;
                } else if (answer->choice != Choice::accept)
                    return {CommandError::invalid_command, false};
                return use_skill(actor, use);
            }
            return {CommandError::invalid_command, false};
        }
        return {CommandError::invalid_command, false};
    }
} // namespace game_logic
