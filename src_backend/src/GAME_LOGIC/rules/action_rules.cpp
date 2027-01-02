#include "action_rules.hpp"
#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    bool ActionRules::separate_skill() const noexcept {
        return policy(g.phase()).kind == WindowKind::skill;
    }

    bool ActionRules::speaking(SeatId actor) const {
        return is_speech(g.phase()) && g.current_actor() == actor;
    }

    Candidacy ActionRules::candidacy(SeatId actor) const {
        if (!g.definition_.game_template.rules.sheriff_enabled || !g.election_eligible(actor)) return Candidacy::unavailable;
        if (g.phase() == Phase::sheriff_signup) return Candidacy::signup;
        if ((g.phase() == Phase::sheriff_speech || (g.phase() == Phase::tie_speech && g.day_.vote_kind == VoteKind::sheriff)) &&
            g.election_.candidates.contains(actor)) return Candidacy::withdraw;
        return Candidacy::unavailable;
    }

    bool ActionRules::eligible_voter(SeatId actor, const VoteState& voting) const {
        if (!g.player(actor).can_vote) return false;
        // Withdrawal does not restore a sheriff ballot. Exile PK excludes the tied candidates.
        if (voting.kind == VoteKind::sheriff) return g.election_eligible(actor) && !g.election_.registered.contains(actor);
        return g.alive(actor) && (!voting.round || !voting.candidates.contains(actor));
    }

    CommandError ActionRules::ballot(SeatId actor, std::size_t& index) const {
        const auto phase = g.phase();
        if (!g.day_.voting || !is_ballot(phase)) return CommandError::wrong_phase;
        const auto& voting = *g.day_.voting;
        const auto record = std::ranges::find(voting.votes, actor, &VoteRecord::voter);
        if (record == voting.votes.end() || !eligible_voter(actor, voting)) return CommandError::wrong_phase;
        if (record->submission != VoteSubmission::pending) return CommandError::duplicate_action;
        index = static_cast<std::size_t>(record - voting.votes.begin());
        return CommandError::none;
    }

    CommandError ActionRules::pass_error(SeatId actor, std::vector<SkillOffer>* offers) const {
        if (g.phase() != Phase::night_actions || !g.alive(actor)) return CommandError::wrong_phase;
        bool available = false;
        bool required = false;
        for (const auto& instance : g.player(actor).skills) {
            auto option = skill_options(actor, instance);
            if (!option) continue;
            available = true;
            required |= mandatory(instance->skill_id);
            if (offers) offers->push_back(std::move(*option));
        }
        if (required) return CommandError::invalid_command;
        if (available) return CommandError::none;
        return g.window_.passed.contains(actor) ? CommandError::duplicate_action : CommandError::wrong_phase;
    }

    CommandError ActionRules::invitation(SeatId actor, DecisionId id, std::size_t& index) const {
        const auto& groups = g.night_.collaborations;
        const auto group = std::ranges::find(groups, id, &Collaboration::decision_id);
        if (group == groups.end() || !g.alive(actor)) return CommandError::wrong_phase;
        const auto reply = group->responses.find(actor);
        if (reply == group->responses.end()) return CommandError::wrong_phase;
        index = static_cast<std::size_t>(group - groups.begin());
        return reply->second.choice == Choice::none ? CommandError::none : CommandError::duplicate_action;
    }

    DecisionOffer ActionRules::describe_decision(SeatId actor, DecisionId id) const {
        DecisionOffer offer;
        offer.id = id;
        if (g.phase() == Phase::collaboration) {
            std::size_t index{};
            const auto error = invitation(actor, id, index);
            ChatMessage message;
            offer.chat = audience(actor, id, message) == CommandError::none;
            if (error != CommandError::none) return offer;
            const auto& group = g.night_.collaborations[index];
            offer.choices = {Choice::reject, Choice::accept};
            offer.target = group.invocation->targets.seats[0];
            offer.helpers = group.invocation->helpers;
            return offer;
        }
        const auto& decisions = g.window_.decisions;
        if (decisions.empty() || decisions.front().id != id || g.window_.choice_actor != actor) return offer;
        if (g.phase() == Phase::speech_order) {
            offer.choices = {Choice::clockwise, Choice::counterclockwise};
        } else if (g.phase() == Phase::dream_execution) {
            offer.choices = {Choice::reject, Choice::accept};
        } else if (g.phase() == Phase::induced_explosion || g.phase() == Phase::duel_pursuit) {
            offer.choices = {Choice::reject};
            auto& candidates = offer.recipients.emplace();
            for (const auto& [seat, identity] : g.seats_) {
                if (seat == actor || !g.election_eligible(seat)) continue;
                if (g.phase() == Phase::duel_pursuit && g.day_.pursuit->skill->selections.used_targets.contains(seat)) continue;
                candidates.push_back(seat);
            }
            if (!candidates.empty()) offer.choices.push_back(Choice::accept);
        } else if (g.phase() == Phase::badge_transfer) {
            offer.choices = {Choice::reject};
            offer.recipients = g.living(true);
            if (!offer.recipients->empty()) offer.choices.push_back(Choice::accept);
        } else if (separate_skill() && g.window_.choice_skill) {
            offer.skill = skill_options(actor, g.window_.choice_skill);
            offer.choices = {Choice::reject};
            if (offer.skill) {
                if (skill_definition(g.window_.choice_skill->skill_id).input == SkillInput::direction)
                    offer.choices = {Choice::clockwise, Choice::counterclockwise, Choice::reject};
                else
                    offer.choices.push_back(Choice::accept);
            }
        }
        return offer;
    }

    ActionMenu ActionRules::menu(SeatId actor) const {
        ActionMenu result;
        if (g.status() != GameStatus::running) return result;
        if (g.phase() == Phase::night_actions)
            result.pass = pass_error(actor, &result.skills) == CommandError::none;
        else if (!separate_skill())
            for (const auto& skill : g.player(actor).skills)
                if (auto option = skill_options(actor, skill)) result.skills.push_back(std::move(*option));
        ChatMessage message;
        if (audience(actor, {}, message) == CommandError::none) {
            result.faction_chat = message.channel == ChatChannel::faction;
            result.game_chat = message.channel == ChatChannel::game;
        }
        result.end_speech = speaking(actor);
        result.candidacy = candidacy(actor);
        std::size_t index{};
        if (ballot(actor, index) == CommandError::none) result.ballot = g.day_.voting->candidates;
        for (const auto& item : g.window_.decisions)
            if (item.actors.contains(actor)) result.decisions.push_back(describe_decision(actor, item.id));
        return result;
    }

    CommandError ActionRules::decision(SeatId actor, const DecisionResponse& answer, ValidatedAction& out) const {
        const auto phase = g.phase();
        if (phase == Phase::collaboration) {
            if (answer.targets.count || (answer.choice != Choice::accept && answer.choice != Choice::reject)) return CommandError::invalid_command;
            return invitation(actor, answer.decision_id, out.index);
        }
        const auto offer = describe_decision(actor, answer.decision_id);
        if (offer.choices.empty()) return CommandError::wrong_phase;
        if (offer.recipients && answer.choice == Choice::accept) {
            if (answer.targets.count != 1) return CommandError::invalid_command;
            return std::ranges::find(*offer.recipients, answer.targets.seats[0]) == offer.recipients->end() ? CommandError::invalid_target : CommandError::none;
        }
        if (std::ranges::find(offer.choices, answer.choice) == offer.choices.end()) return CommandError::invalid_command;
        if (answer.choice == Choice::reject || !offer.skill)
            return answer.targets.count == 0 ? CommandError::none : CommandError::invalid_command;
        out.instance = g.window_.choice_skill;
        UseSkill use{out.instance, out.instance->skill_id, answer.targets};
        if (answer.choice != Choice::accept) use.direction = answer.choice;
        out.action = use;
        return validate_skill(actor, use, out.instance);
    }

    CommandError ActionRules::validate(SeatId actor, const PlayerAction& input, ValidatedAction& out) const {
        out = {};
        out.action = input;
        if (auto* use = std::get_if<UseSkill>(&out.action)) {
            if (separate_skill()) return CommandError::wrong_phase;
            if (use->instance_id) {
                for (const auto& owned : g.player(actor).skills)
                    if (owned->wire_id == *use->instance_id) {
                        out.instance = owned;
                        use->skill = owned;
                        use->skill_id = owned->skill_id;
                        break;
                    }
                if (!out.instance) return CommandError::skill_unavailable;
            } else {
                CommandError error{};
                out.instance = select_skill(actor, *use, error);
                if (!out.instance) return error;
            }
            return validate_skill(actor, *use, out.instance);
        }
        if (const auto* vote = std::get_if<CastVote>(&input)) {
            const auto error = ballot(actor, out.index);
            if (error != CommandError::none || !vote->target) return error;
            const auto& voting = *g.day_.voting;
            if (!voting.candidates.contains(*vote->target) ||
                !(voting.kind == VoteKind::sheriff ? g.election_eligible(*vote->target) : g.alive(*vote->target))) return CommandError::invalid_target;
            return CommandError::none;
        }
        if (std::holds_alternative<EndSpeech>(input)) return speaking(actor) ? CommandError::none : CommandError::wrong_phase;
        if (std::holds_alternative<PassAction>(input)) return pass_error(actor);
        if (const auto* stand = std::get_if<SheriffCandidacy>(&input)) {
            const auto option = candidacy(actor);
            return option == Candidacy::signup || (option == Candidacy::withdraw && !stand->standing) ? CommandError::none : CommandError::wrong_phase;
        }
        if (const auto* reply = std::get_if<DecisionResponse>(&input)) return decision(actor, *reply, out);
        return CommandError::invalid_command;
    }

} // namespace game_logic
