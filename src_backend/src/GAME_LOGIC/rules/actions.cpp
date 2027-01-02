#include "../game.hpp"
#include "action_rules.hpp"

#include <algorithm>
#include <utility>

namespace game_logic {
    CommandResult Game::process_command(const PlayerCommand& command, std::optional<TimePoint> processed_at) noexcept {
        SeatId seat{};
        ValidatedAction validated;
        try {
            if (driving_) throw RuleFailure{FailureKind::progression};
            const auto validation = validate_command(command, seat);
            if (validation != CommandError::none) return {validation, false};
            const auto error = ActionRules(*this).validate(seat, command.action, validated);
            if (error != CommandError::none) return {error, false};
            now_ = std::max(now_, processed_at.value_or(command.received_at));
            const auto progress = apply_action(seat, validated);
            player(seat).last_command_sequence = command.sequence;
            run_until_waiting(progress.next);
            if (state_.status == GameStatus::aborted && state_.outcome->reason == EndReason::resource_failure) return {CommandError::resource_error, true};
            CommandResult result{CommandError::none, true};
            if (status() == GameStatus::running && window() == command.window_id && progress.audience != ActionProgress::Audience::room) {
                result.private_updates.remember(seat);
                if (progress.audience == ActionProgress::Audience::pack)
                    for (const auto& [other, id] : seats_)
                        if (living_packmates(seat, other)) result.private_updates.remember(other);
            }
            return result;
        } catch (...) {
            if (!driving_) {
                step_ = FlowStep::command;
                active_actor_ = seat;
                active_skill_ = validated.instance ? validated.instance->skill_id : SkillId::invalid;
            }
            abort_failure();
            return {CommandError::resource_error, true};
        }
    }

    bool Game::valid_skill_target(SkillId skill, SeatId seat) const {
        if (alive(seat)) return true;
        if (!election_eligible(seat) || player(seat).life != LifeState::pending_elimination) return false;
        return skill_definition(skill).allow_pending;
    }

    bool Game::team_target_allowed(SeatId effective) const {
        return alive(effective) && !player(effective).delayed_until_day && (!night_.mist_targets.count || night_.mist_targets.contains(effective));
    }

    Game::ActionProgress Game::use_skill(SeatId actor, const UseSkill& action, const std::shared_ptr<SkillState>& instance) {
        auto invocation = std::make_shared<SkillInvocation>();
        invocation->skill_id = action.skill_id;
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
        const auto gift = action.selected_skill ? skill_definition(*action.selected_skill).key : std::string_view{};
        learn(actor, window(), PrivateSkillUse{skill_definition(action.skill_id).key, instance->wire_id, instance->origin, instance->visible_source_seat(), action.targets, action.helpers, gift, action.direction});
        if (state_.phase.phase == Phase::night_actions) {
            night_.intents.emplace(actor, std::move(invocation));
            return {FlowStep::wait_for_input, is_team_vote(action.skill_id) ? ActionProgress::Audience::pack : ActionProgress::Audience::actor};
        }
        resolution_.immediate.invocation = std::move(invocation);
        const auto audience = action.skill_id == SkillId::awakened_protect ? ActionProgress::Audience::actor : ActionProgress::Audience::room;
        return {FlowStep::resolve_skill, audience};
    }

    FlowStep Game::resolve_skill() {
        auto& execution = resolution_.immediate;
        if (!execution.invocation || !resolution_.pending_skills.empty()) throw RuleFailure{FailureKind::invalid_state};
        dispatch_skill(execution);
        return execution.result == SkillResult::pending ? FlowStep::apply_follow_up_effect : FlowStep::finish_skill;
    }

    FlowStep Game::finish_skill() {
        const auto execution = std::exchange(resolution_.immediate, {});
        const auto& action = *execution.invocation;
        const auto actor = action.actor;
        const auto original_phase = action.phase;
        const auto& effect = execution.effect;
        // Prevention has finished. Spend the active skill before processing remaining passives.
        charge_skill(execution);
        drain_skills();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        const bool applied = execution.result != SkillResult::ineffective;
        if (!effect.interrupt && SPEECH_WINDOWS.contains(original_phase))
            return FlowStep::wait_for_input;
        if (effect.interrupt) return continue_interrupt(effect);
        if (original_phase == Phase::before_exile) {
            // An ineffective restart follows the same ballot path as a declined flip.
            if (applied) return open_speeches({actor}, Phase::day_speech);
            return FlowStep::finish_choice;
        }
        if (original_phase == Phase::alchemy || original_phase == Phase::after_vote) return FlowStep::finish_choice;
        window_.decisions.clear();
        window_.choice_actor.reset();
        return FlowStep::resolve_deaths;
    }

    void Game::remember_decision(SeatId actor, const DecisionResponse& response) {
        if (phase() == Phase::badge_transfer) return;
        // At the deadline a helper may already have answered one of several invitations or left the game.
        const auto offer = ActionRules(*this).describe_decision(actor, response.decision_id);
        if (offer.choices.empty()) return;
        // Only copy fields visible in this seat's offer. Successful skill decisions already went through use_skill.
        PrivateDecisionChoice decision{phase(), response};
        if (offer.skill) {
            decision.skill = skill_definition(offer.skill->instance.skill_id).key;
            decision.wire_id = offer.skill->instance.wire_id;
        }
        decision.target = offer.target;
        decision.helpers = offer.helpers;
        learn(actor, window(), decision);
    }

    Game::ActionProgress Game::apply_action(SeatId actor, const ValidatedAction& validated) {
        const auto& action = validated.action;
        if (const auto* skill = std::get_if<UseSkill>(&action)) return use_skill(actor, *skill, validated.instance);
        if (const auto* vote = std::get_if<CastVote>(&action)) {
            auto& record = day_.voting->votes.at(validated.index);
            record.target = vote->target;
            record.submission = vote->target ? VoteSubmission::cast : VoteSubmission::abstained;
            return {FlowStep::wait_for_input, ActionProgress::Audience::actor};
        } else if (std::holds_alternative<EndSpeech>(action)) {
            return {ActionRules::closing_step(phase())};
        } else if (std::holds_alternative<PassAction>(action)) {
            auto& declined = window_.passed[actor];
            const auto [first, last] = night_.intents.equal_range(actor);
            for (const auto& skill : player(actor).skills) {
                if (!night_skill(skill->skill_id) || ActionRules::mandatory(skill->skill_id)) continue;
                const bool submitted = std::any_of(first, last, [&](const auto& entry) {
                    return entry.second->window_id == window() && entry.second->skill.lock() == skill;
                });
                if (!submitted) declined.insert(skill->instance_id);
            }
            return {FlowStep::wait_for_input, in_night_step(NightStep::wolves) ? ActionProgress::Audience::pack : ActionProgress::Audience::actor};
        } else if (const auto* candidacy = std::get_if<SheriffCandidacy>(&action)) {
            if (phase() == Phase::sheriff_signup) {
                election_.signup_answers.remember(actor);
                if (candidacy->standing) {
                    // Withdrawing later does not restore a sheriff ballot.
                    election_.registered.insert(actor);
                    election_.candidates.insert(actor);
                } else
                    election_.candidates.erase(actor);
            } else {
                election_.candidates.erase(actor);
                if (election_.candidates.size() <= 1)
                    return {FlowStep::finish_election};
                else if (current_actor() == actor)
                    return {FlowStep::next_speech};
            }
        } else if (const auto* answer = std::get_if<DecisionResponse>(&action)) {
            remember_decision(actor, *answer);
            if (phase() == Phase::dream_execution) return {finish_dream_execution(answer->choice == Choice::accept)};
            if (phase() == Phase::duel_pursuit && answer->choice == Choice::accept) return {pursue_duel(answer->targets.seats[0])};
            if (phase() == Phase::induced_explosion && answer->choice == Choice::accept) return {answer_induction(actor, answer->targets.seats[0])};
            if (phase() == Phase::collaboration) {
                auto& group = night_.collaborations.at(validated.index);
                auto& response = group.responses.at(actor);
                response.choice = answer->choice;
                if (const auto skill = group.invocation->skill.lock()) skill->selections.used_helpers.remember(response.selected_seat);
                return {FlowStep::wait_for_input, ActionProgress::Audience::actor};
            } else if (phase() == Phase::speech_order) {
                day_.direction = answer->choice;
                return {FlowStep::begin_day_speech};
            } else {
                if (phase() == Phase::badge_transfer) {
                    const bool accept = answer->choice == Choice::accept;
                    change_badge(accept ? std::optional{answer->targets.seats[0]} : std::nullopt, accept ? "transferred" : "discarded");
                }
                return {FlowStep::finish_choice};
            }
        } else
            throw RuleFailure{FailureKind::invalid_state};
        return {};
    }
} // namespace game_logic
