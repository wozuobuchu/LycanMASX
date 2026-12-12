#include "../game.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>

namespace game_logic {
    void Game::open_collaboration() {
        open_window(Phase::collaboration, duration(Phase::collaboration));
        for (auto& collaboration : night_.collaborations) {
            if (next_decision_ == std::numeric_limits<DecisionId>::max()) throw RuleFailure{FailureKind::progression};
            collaboration.decision_id = next_decision_++;
            window_.decisions.push_back({collaboration.decision_id, collaboration.invocation->helpers});
        }
    }
    FlowStep Game::finish_collaborations() {
        for (const auto& collaboration : night_.collaborations) {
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
                    night_.collaborations.clear();
                    return FlowStep::wait_for_input;
                }
            }
        }
        night_.collaborations.clear();
        return FlowStep::resolve_night;
    }
    bool Game::delayed_speaker(SeatId seat) const {
        return alive(seat) || (night_.deferred_dawn && election_eligible(seat));
    }
    bool Game::offer_alchemy() {
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (!election_eligible(seat)) continue;
            for (const auto& skill : player(seat).skills) {
                if (skill->skill_id != SkillId::alchemical_antidote || !instance_ready(seat, skill, true, window() + 1) || !day_.offered_instances.insert(skill->instance_id).second) continue;
                open_choice(Phase::alchemy, seat, skill);
                return true;
            }
        }
        return false;
    }
    FlowStep Game::finish_alchemy() {
        night_.deferred_dawn = false;
        resolve_night_protections();
        update_pending_night_deaths();
        begin_batch();
        resolution_.continuation = night_.resume_after_alchemy ? Continuation::night : Continuation::exile;
        night_.resume_after_alchemy = false;
        commit_dawn();
        return FlowStep::resolve_deaths;
    }
    bool Game::offer_vote_skills(Phase phase) {
        if (!day_.completed_vote) return false;
        const bool prince = phase == Phase::before_exile;
        const auto id = prince ? SkillId::restart_vote : SkillId::retaliate_against_voters;
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            if (!prince && std::none_of(day_.completed_vote->votes.begin(), day_.completed_vote->votes.end(), [seat](const auto& v) { return v.submission == VoteSubmission::cast && v.target == seat; })) continue;
            const bool just_exiled = !prince && std::any_of(death_batch_.records.begin(), death_batch_.records.end(), [seat](const auto& r) { return r.death.seat == seat && r.death.cause == DeathCause::exile; });
            if (!alive(seat) && !just_exiled) continue;
            for (const auto& skill : player(seat).skills) {
                if (skill->skill_id != id || !instance_ready(seat, skill, false, window() + 1) || !day_.offered_instances.insert(skill->instance_id).second) continue;
                open_choice(phase, seat, skill);
                return true;
            }
        }
        if (prince) day_.prince_offered = true;
        return false;
    }
} // namespace game_logic
