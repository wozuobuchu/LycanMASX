#include "../game.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>

namespace game_logic {
    void Game::open_collaboration() {
        open_window(Phase::collaboration, duration(Phase::collaboration));
        for (auto& collaboration : collaborations_) {
            if (next_decision_ == std::numeric_limits<DecisionId>::max()) throw std::overflow_error("decision exhausted");
            collaboration.decision_id = next_decision_++;
            state_.resolution.decisions.push_back({collaboration.decision_id, collaboration.invocation->helpers});
        }
    }
    CommandResult Game::answer_collaboration(SeatId actor, const DecisionResponse& answer) {
        if (answer.targets.count || (answer.choice != Choice::accept && answer.choice != Choice::reject)) return {CommandError::invalid_command, false};
        for (auto& collaboration : collaborations_)
            if (collaboration.decision_id == answer.decision_id) {
                const auto found = collaboration.responses.find(actor);
                if (found == collaboration.responses.end() || !alive(actor)) return {CommandError::wrong_phase, false};
                auto& response = found->second;
                if (response.choice != Choice::none) return {CommandError::duplicate_action, false};
                response.choice = answer.choice;
                if (const auto skill = collaboration.invocation->skill.lock()) skill->selections.used_helpers.remember(response.selected_seat);
                return {CommandError::none, true};
            }
        return {CommandError::wrong_phase, false};
    }
    void Game::finish_collaborations() {
        for (const auto& collaboration : collaborations_) {
            const auto& invocation = *collaboration.invocation;
            const auto instance = invocation.skill.lock();
            if (!owns_skill(invocation.actor, instance) || !instance_ready(invocation.actor, instance, true) ||
                !alive(invocation.actor) || !alive(invocation.targets.seats[0])) continue;
            const bool approved = std::all_of(collaboration.responses.begin(), collaboration.responses.end(), [&](const auto& entry) {
                return entry.second.choice == Choice::accept && alive(entry.first);
            });
            if (approved || !definition_.game_template.rules.cooperative_refund_on_rejection) {
                --*instance->remaining_uses;
            }
            learn(invocation.actor, window(), CooperativePoisonResult{invocation.selected_targets.seats[0], approved});
            if (approved) {
                apply_poison(invocation.actor, invocation.targets.seats[0], SkillId::cooperative_poison);
                instance->selections.record_success(invocation.selected_targets.seats[0], invocation.night, instance->parameters->once_per_target);
                // Resolve the response in its original window before settling another collaboration.
                drain_skills();
                if (state_.status != GameStatus::running) {
                    collaborations_.clear();
                    return;
                }
            }
        }
        collaborations_.clear();
        resolve_night();
    }
    bool Game::delayed_speaker(SeatId seat) const {
        return alive(seat) || (deferred_dawn_ && election_eligible(seat));
    }
    bool Game::offer_alchemy() {
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (!election_eligible(seat)) continue;
            for (const auto& skill : player(seat).skills) {
                if (skill->skill_id != SkillId::alchemical_antidote || !instance_ready(seat, skill, true, window() + 1) || !offered_instances_.insert(skill->instance_id).second) continue;
                choice_skill_ = skill;
                open_choice(Phase::alchemy, seat);
                return true;
            }
        }
        return false;
    }
    void Game::finish_alchemy() {
        deferred_dawn_ = false;
        resolve_night_protections();
        update_pending_night_deaths();
        begin_batch();
        continuation_ = resume_after_alchemy_ ? Continuation::night : Continuation::exile;
        resume_after_alchemy_ = false;
        commit_dawn();
        continue_resolution();
    }
    bool Game::offer_vote_skills(Phase phase) {
        if (!completed_vote_) return false;
        const bool prince = phase == Phase::before_exile;
        const auto id = prince ? SkillId::restart_vote : SkillId::retaliate_against_voters;
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (!prince && std::none_of(completed_vote_->votes.begin(), completed_vote_->votes.end(), [seat](const auto& v) { return v.submission == VoteSubmission::cast && v.target == seat; })) continue;
            const bool just_exiled = !prince && std::any_of(death_batch_.records.begin(), death_batch_.records.end(), [seat](const auto& r) { return r.death.seat == seat && r.death.cause == DeathCause::exile; });
            if (!alive(seat) && !just_exiled) continue;
            for (const auto& skill : player(seat).skills) {
                if (skill->skill_id != id || !instance_ready(seat, skill, false, window() + 1) || !offered_instances_.insert(skill->instance_id).second) continue;
                choice_skill_ = skill;
                open_choice(phase, seat);
                return true;
            }
        }
        if (prince) prince_offered_ = true;
        return false;
    }
} // namespace game_logic
