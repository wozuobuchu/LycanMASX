#include "../game.hpp"
#include "action_rules.hpp"
#include "death_resolver.hpp"

#include <algorithm>
#include <tuple>
#include <utility>

namespace game_logic {
    FlowStep Game::begin_night() {
        // All effects and victory checks from the previous day have settled before this transition.
        if (state_.phase.night >= MAX_GAME_ROUNDS) {
            GameOutcome outcome;
            outcome.reason = EndReason::round_limit_draw;
            finish(std::move(outcome));
            return FlowStep::wait_for_input;
        }
        ++state_.phase.night;
        night_ = {};
        day_ = {};
        if (death_batch_.active || !death_batch_.pending.empty()) throw RuleFailure{FailureKind::invalid_state};
        for (auto& participant : state_.players) {
            participant.previous_guards = participant.current_guards;
            participant.current_guards = {};
        }
        open_window(Phase::night_actions, duration(Phase::night_actions));
        prepare_night();
        return FlowStep::wait_for_input;
    }
    FlowStep Game::close_night_step() {
        const auto step = night_steps()[night_.index];
        // Mandatory targets are server defaults, not LLM-generated reasoning.
        for (auto actor : living()) {
            for (const auto& skill : player(actor).skills) {
                const auto id = skill->skill_id;
                if (!ActionRules::mandatory(id) || !matches_step(id, step)) continue;
                const auto [first, last] = night_.intents.equal_range(actor);
                const auto submitted = std::find_if(first, last, [&](const auto& entry) {
                    return entry.second->window_id == window() && entry.second->skill.lock() == skill;
                });
                SeatTargets selected;
                if (submitted != last) {
                    selected = submitted->second->targets;
                    if (alive(exchanged_target(selected.seats[0]))) continue;
                    // Keep the player's choice private while replacing its departed effect target.
                    night_.intents.erase(submitted);
                }
                const auto candidates = ActionRules(*this).default_targets(actor, skill);
                if (candidates.empty()) continue;
                const auto target = candidates[std::uniform_int_distribution<std::size_t>{0, candidates.size() - 1}(random_)];
                auto invocation = std::make_shared<SkillInvocation>();
                invocation->actor = actor;
                invocation->skill = skill;
                invocation->skill_id = id;
                invocation->phase = Phase::night_actions;
                invocation->at_night = true;
                invocation->window_id = state_.phase.window_id;
                invocation->night = state_.phase.night;
                invocation->targets = SeatTargets{{target}, 1};
                invocation->selected_targets = selected.count ? selected : invocation->targets;
                // A hidden replacement keeps the submitted choice. Only a missing selection needs a new report.
                if (!selected.count)
                    learn(actor, window(), PrivateSkillUse{skill_definition(id).key, skill->wire_id, skill->origin, skill->visible_source_seat(), invocation->selected_targets, {}, {}, Choice::none, true});
                night_.intents.emplace(actor, std::move(invocation));
            }
        }
        std::vector<std::shared_ptr<SkillState>> limited_votes;
        if (step == NightStep::wolves && team_vote_open()) {
            struct Ballot {
                std::size_t count = 0;
                std::shared_ptr<const SkillInvocation> first_vote;
            };
            std::map<SeatId, Ballot> totals;
            for (const auto& [seat, intent] : night_.intents) {
                if (intent->window_id != window() || !is_team_vote(intent->skill_id) || !alive(seat)) continue;
                const auto skill = intent->skill.lock();
                if (!instance_ready(seat, skill, true)) continue;
                night_.acted.remember(seat);
                skill->selections.record_selection(intent->selected_targets, state_.phase.night);
                const auto selected = intent->targets.seats[0];
                if (alive(selected) && team_target_allowed(exchanged_target(selected))) {
                    auto& ballot = totals[selected];
                    ++ballot.count;
                    // Intents are grouped in seat order. Break a same-seat tie by skill instance.
                    if (!ballot.first_vote || (ballot.first_vote->actor == seat && skill->instance_id < ballot.first_vote->skill.lock()->instance_id))
                        ballot.first_vote = intent;
                    if (skill->once_per_target() || skill_definition(skill->skill_id).target_cooldown_nights) limited_votes.push_back(skill);
                }
            }
            std::size_t maximum = 0;
            std::vector<SeatId> candidates;
            for (const auto& [target, ballot] : totals) {
                const auto count = ballot.count;
                if (count > maximum) {
                    maximum = count;
                    candidates.clear();
                }
                if (count == maximum) candidates.push_back(target);
            }
            if (candidates.empty()) {
                // Mist stores effective seats. Queue their original seats so resolution maps them exactly once.
                for (std::uint8_t i = 0; i < night_.mist_targets.count; ++i) {
                    const auto effective = night_.mist_targets.seats[i];
                    const auto original = exchanged_target(effective);
                    if (alive(original) && alive(effective) && !player(effective).delayed_until_day) candidates.push_back(original);
                }
            }
            if (!candidates.empty()) {
                auto selected = candidates.front();
                if (candidates.size() > 1) selected = candidates[std::uniform_int_distribution<std::size_t>{0, candidates.size() - 1}(random_)];
                if (const auto winner = totals.find(selected); winner != totals.end()) {
                    queue_skill(winner->second.first_vote);
                } else {
                    for (auto seat : living()) {
                        const auto& skills = player(seat).skills;
                        const auto voter = std::ranges::find_if(skills, [&](const auto& skill) {
                            return is_team_vote(skill->skill_id) && instance_ready(seat, skill, true);
                        });
                        if (voter == skills.end()) continue;
                        auto attack = std::make_shared<SkillInvocation>();
                        attack->actor = seat;
                        attack->skill_id = (*voter)->skill_id;
                        attack->skill = *voter;
                        attack->phase = Phase::night_actions;
                        attack->at_night = true;
                        attack->automatic_team_attack = true;
                        attack->window_id = state_.phase.window_id;
                        attack->night = state_.phase.night;
                        attack->targets = SeatTargets{{selected}, 1};
                        attack->selected_targets = attack->targets;
                        queue_skill(std::move(attack));
                        break;
                    }
                }
            }
        }
        // A team vote collapses into one attack. Other actions sharing the window remain independent.
        for (const auto& [seat, intent] : night_.intents)
            if (intent->window_id == window() && alive(seat) && !is_team_vote(intent->skill_id))
                queue_skill(intent);
        drain_skills();
        if (status() != GameStatus::running) return FlowStep::wait_for_input;
        if (step == NightStep::wolves) {
            night_.team_knife_settled = true;
            disclose_team_knife();
            // A limited vote consumes only its holder's own selection when that seat wins and the attack succeeds.
            for (const auto& skill : limited_votes)
                if (night_.selected_wolf_target && skill->selections.previous_targets.contains(*night_.selected_wolf_target))
                    skill->selections.record_success(*night_.selected_wolf_target, state_.phase.night, skill->once_per_target());
        }
        if (step == NightStep::modifiers) settle_modifiers();
        ++night_.index;
        if (step == NightStep::fear) {
            update_wolf_knowledge();
            queue_exile_inspections();
            drain_skills();
        }
        if (state_.status != GameStatus::running) return FlowStep::wait_for_input;
        if (night_.index < night_steps().size())
            open_window(Phase::night_actions, duration(Phase::night_actions));
        else if (!night_.collaborations.empty())
            open_collaboration();
        else
            return FlowStep::resolve_night;
        return FlowStep::wait_for_input;
    }
    bool Game::sees_team_knife(SeatId seat) const {
        return night_.team_knife_settled && election_eligible(seat) && skill_ready(seat, SkillId::alchemical_antidote, true);
    }
    void Game::disclose_team_knife() {
        if (!night_.team_knife_settled) return;
        for (const auto& [seat, id] : seats_) {
            if (night_.knife_viewers.contains(seat) || !sees_team_knife(seat)) continue;
            night_.knife_viewers.remember(seat);
            learn(seat, window(), AlchemyWound{night_.wolf_target});
        }
    }
    SeatTargets Game::antidote_targets() const noexcept {
        SeatTargets wounds;
        for (const auto& hit : night_.attacks)
            if (hit.cause == DeathCause::wolf_attack) wounds.remember(hit.seat);
        return wounds;
    }
    void Game::collect_night_damage() {
        for (const auto& servant : persistent_.servants)
            if (servant.due_night <= state_.phase.night && alive(servant.target))
                add_damage(servant.actor, servant.target, DeathCause::servant, SkillId::enslave);
        std::erase_if(persistent_.servants, [&](const auto& servant) { return servant.due_night <= state_.phase.night || !alive(servant.target); });
        for (auto seat : living())
            if (player(seat).delayed_until_night && *player(seat).delayed_until_night <= state_.phase.night)
                add_damage(seat, seat, DeathCause::delayed, SkillId::delay_elimination, true);
        // A devoured shelter still reacts to the borrowed caster's protection in the same night.
        for (const auto& [actor, target] : night_.devoured_targets) {
            if (player(actor).availability == Availability::removed) continue;
            if (std::any_of(night_.protections.begin(), night_.protections.end(), [target](const auto& p) {
                    return p.kind == Defense::shelter && p.target == target;
                })) add_damage(actor, actor, DeathCause::backlash, SkillId::devour_skill);
        }
    }
    FlowStep Game::finish_dream_execution(bool accept) {
        if (night_.dreams.empty()) throw RuleFailure{FailureKind::invalid_state};
        const auto dream = night_.dreams.front();
        night_.dreams.pop_front();
        if (accept && alive(dream.actor) && alive(dream.target) && owns_skill(dream.actor, window_.choice_skill))
            add_damage(dream.actor, dream.target, DeathCause::dream, SkillId::awakened_dream, false, dream.source_instance);
        window_.decisions.clear();
        window_.choice_actor.reset();
        return FlowStep::resolve_night;
    }
    FlowStep Game::resolve_night() {
        // Collaboration has finished. Every dream reads the same activity snapshot and its already mapped target.
        while (!night_.dreams.empty()) {
            const auto& dream = night_.dreams.front();
            const auto& skills = player(dream.actor).skills;
            const auto source = std::ranges::find(skills, dream.source_instance, &SkillState::instance_id);
            if (alive(dream.actor) && source != skills.end()) {
                open_choice(Phase::dream_execution, dream.actor, *source);
                learn(dream.actor, window(), DreamActivity{dream.selected, night_.acted.contains(dream.target)});
                return FlowStep::wait_for_input;
            }
            night_.dreams.pop_front();
        }
        state_.phase.phase = Phase::night_resolution;
        finish_night_abilities();
        state_.phase.day = state_.phase.night;
        resolve_conversions();
        collect_night_damage();
        DeathResolver deaths(*this);
        deaths.freeze_night();
        return_borrowed();
        night_.intents.clear();
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            // Rescue may postpone the roar until after public daytime deaths. Keep the night roster separate.
            night_.dawn_survivors[seat] = alive(seat);
            if (election_eligible(seat))
                for (const auto& skill : player(seat).skills)
                    if (skill_definition(skill->skill_id).active_in(Phase::alchemy) && instance_ready(seat, skill, true, window() + 1))
                        night_.deferred_dawn = true;
        }
        if (election_.pending || night_.deferred_dawn) {
            deaths.prepare_dawn();
            return election_.pending ? FlowStep::begin_election : FlowStep::begin_day;
        }
        resolution_.continuation = Continuation::day;
        deaths.commit_dawn();
        return FlowStep::resolve_deaths;
    }
} // namespace game_logic
