#include "action_rules.hpp"
#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    bool ActionRules::separate_skill() const noexcept {
        const auto phase = g.phase();
        return phase == Phase::death_skill || phase == Phase::before_exile || phase == Phase::after_vote || phase == Phase::alchemy;
    }

    bool ActionRules::speaking(SeatId actor) const {
        const auto phase = g.phase();
        return (phase == Phase::sheriff_speech || phase == Phase::day_speech || phase == Phase::tie_speech || phase == Phase::last_words) &&
               g.current_actor() == actor;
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
        if (!g.day_.voting || (phase != Phase::exile_vote && phase != Phase::sheriff_vote && phase != Phase::tie_vote)) return CommandError::wrong_phase;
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
        if (g.window_.choice_actor != actor) return offer;
        if (g.phase() == Phase::speech_order) {
            offer.choices = {Choice::clockwise, Choice::counterclockwise};
        } else if (g.phase() == Phase::badge_transfer) {
            offer.choices = {Choice::reject};
            offer.recipients = g.living(true);
            if (!offer.recipients.empty()) offer.choices.push_back(Choice::accept);
        } else if (separate_skill() && g.window_.choice_skill) {
            offer.skill = skill_options(actor, g.window_.choice_skill);
            offer.choices = {Choice::reject};
            if (offer.skill) {
                if (g.window_.choice_skill->skill_id == SkillId::patrol)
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
        const auto& decisions = g.window_.decisions;
        if (decisions.empty() || decisions.front().id != answer.decision_id || g.window_.choice_actor != actor) return CommandError::wrong_phase;
        const auto offer = describe_decision(actor, answer.decision_id);
        if (phase == Phase::badge_transfer && answer.choice == Choice::accept && answer.targets.count == 1)
            return std::ranges::find(offer.recipients, answer.targets.seats[0]) == offer.recipients.end() ? CommandError::invalid_target : CommandError::none;
        if (std::ranges::find(offer.choices, answer.choice) == offer.choices.end()) return CommandError::invalid_command;
        if (answer.choice == Choice::reject || phase == Phase::speech_order)
            return answer.targets.count == 0 ? CommandError::none : CommandError::invalid_command;
        if (!offer.skill) return CommandError::invalid_command;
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

    bool ActionRules::needs_response(SeatId actor) const {
        // Optional chat, interrupts and revised signups must not keep a window open.
        if (g.status() != GameStatus::running) return false;
        switch (g.phase()) {
            case Phase::night_actions:
                if (!g.alive(actor)) return false;
                for (const auto& skill : g.player(actor).skills)
                    if (g.night_skill(skill->skill_id) && skill_options(actor, skill)) return true;
                return false;
            case Phase::sheriff_signup:
                return candidacy(actor) == Candidacy::signup && !g.election_.signup_answers.contains(actor);
            case Phase::collaboration: {
                std::size_t index{};
                for (const auto& decision : g.window_.decisions)
                    if (decision.actors.contains(actor) && invitation(actor, decision.id, index) == CommandError::none) return true;
                return false;
            }
            case Phase::alchemy:
            case Phase::before_exile:
            case Phase::after_vote:
            case Phase::death_skill:
                return g.window_.choice_actor == actor && g.window_.choice_skill && skill_options(actor, g.window_.choice_skill).has_value();
            case Phase::badge_transfer:
                return g.window_.choice_actor == actor && !g.living(true).empty();
            case Phase::sheriff_vote:
            case Phase::exile_vote:
            case Phase::tie_vote: {
                std::size_t index{};
                return g.day_.voting && g.day_.voting->candidates.count && ballot(actor, index) == CommandError::none;
            }
            case Phase::speech_order:
                return g.window_.choice_actor == actor;
            case Phase::last_words:
            case Phase::day_speech:
            case Phase::tie_speech:
            case Phase::sheriff_speech:
                return speaking(actor);
            default:
                throw RuleFailure{FailureKind::progression};
        }
    }

    bool ActionRules::awaiting_input() const {
        return std::ranges::any_of(g.seats_, [&](const auto& entry) { return needs_response(entry.first); });
    }
} // namespace game_logic
