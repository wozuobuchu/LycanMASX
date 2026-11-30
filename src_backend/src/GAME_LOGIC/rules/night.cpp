#include "../game.hpp"

#include <algorithm>
#include <tuple>
#include <utility>

namespace game_logic {
    void Game::begin_night() {
        // All effects and victory checks from the previous day have settled before this transition.
        if (state_.phase.night >= MAX_GAME_ROUNDS) {
            GameOutcome outcome;
            outcome.reason = EndReason::round_limit_draw;
            finish(std::move(outcome));
            return;
        }
        ++state_.phase.night;
        resolving_exile_ = false;
        night_index_ = 0;
        night_windows_.clear();
        intents_.clear();
        passed_.clear();
        wolf_target_.reset();
        selected_wolf_target_.reset();
        team_knife_settled_ = false;
        dawn_committed_ = false;
        death_batch_.pending.clear();
        for (auto& participant : state_.players) {
            participant.previous_guards = participant.current_guards;
            participant.current_guards = {};
        }
        state_.speaking.reset();
        state_.voting.reset();
        open_window(Phase::night_actions, duration(Phase::night_actions));
        prepare_night();
    }
    void Game::close_night_step() {
        const auto step = night_steps_[night_index_];
        // Mandatory targets are server defaults, not LLM-generated reasoning.
        if (step == NightStep::dream || (step == NightStep::idol && state_.phase.night == 1)) {
            const auto id = step == NightStep::dream ? SkillId::dream : SkillId::choose_idol;
            for (auto actor : living()) {
                for (const auto& skill : player(actor).skills) {
                    if (skill->skill_id != id) continue;
                    const auto [first, last] = intents_.equal_range(actor);
                    const auto submitted = std::find_if(first, last, [&](const auto& entry) {
                        return entry.second->window_id == window() && entry.second->skill.lock() == skill;
                    });
                    SeatTargets selected;
                    if (submitted != last) {
                        selected = submitted->second->targets;
                        if (alive(exchanged_target(selected.seats[0]))) continue;
                        // Keep the player's choice private while replacing its departed effect target.
                        intents_.erase(submitted);
                    }
                    auto candidates = living();
                    std::erase_if(candidates, [&](SeatId target) {
                        return !alive(exchanged_target(target)) || validate_skill(actor, UseSkill{skill, id, SeatTargets{{target}, 1}}) != CommandError::none;
                    });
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
                    intents_.emplace(actor, std::move(invocation));
                }
            }
        }
        std::vector<std::shared_ptr<SkillState>> limited_votes;
        if (step == NightStep::wolves && team_attack_allowed()) {
            struct Ballot {
                std::size_t count = 0;
                std::shared_ptr<const SkillInvocation> first_vote;
            };
            std::map<SeatId, Ballot> totals;
            for (const auto& [seat, intent] : intents_) {
                if (intent->window_id != window() || intent->skill_id != SkillId::wolf_attack || !alive(seat)) continue;
                const auto skill = intent->skill.lock();
                if (!instance_ready(seat, skill, true)) continue;
                skill->selections.previous_targets = intent->selected_targets;
                skill->selections.last_selected_night = state_.phase.night;
                const auto selected = intent->targets.seats[0];
                if (alive(selected) && team_target_allowed(exchanged_target(selected))) {
                    auto& ballot = totals[selected];
                    ++ballot.count;
                    // Intents are grouped in seat order. Break a same-seat tie by skill instance.
                    if (!ballot.first_vote || (ballot.first_vote->actor == seat && skill->instance_id < ballot.first_vote->skill.lock()->instance_id))
                        ballot.first_vote = intent;
                    if (skill->parameters->once_per_target || skill->parameters->target_cooldown_nights) limited_votes.push_back(skill);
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
                for (std::uint8_t i = 0; i < mist_targets_.count; ++i) {
                    const auto effective = mist_targets_.seats[i];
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
                        const auto skill = ready_skill(seat, SkillId::wolf_attack, true);
                        if (!skill) continue;
                        auto attack = std::make_shared<SkillInvocation>();
                        attack->actor = seat;
                        attack->skill_id = SkillId::wolf_attack;
                        attack->skill = skill;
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
        } else if (step != NightStep::wolves) {
            for (const auto& [seat, intent] : intents_)
                if (intent->window_id == state_.phase.window_id && alive(seat)) queue_skill(intent);
        }
        drain_skills();
        if (step == NightStep::wolves) {
            team_knife_settled_ = true;
            // A limited vote consumes only its holder's own selection when that seat wins and the attack succeeds.
            for (const auto& skill : limited_votes)
                if (selected_wolf_target_ && skill->selections.previous_targets.contains(*selected_wolf_target_))
                    skill->selections.record_success(*selected_wolf_target_, state_.phase.night, skill->parameters->once_per_target);
        }
        if (step == NightStep::modifiers) settle_modifiers();
        passed_.clear();
        ++night_index_;
        if (step == NightStep::fear) {
            update_wolf_knowledge();
            queue_exile_inspections();
            drain_skills();
        }
        if (state_.status != GameStatus::running) return;
        if (night_index_ < night_steps_.size())
            open_window(Phase::night_actions, duration(Phase::night_actions));
        else if (!collaborations_.empty())
            open_collaboration();
        else
            resolve_night();
    }
    SeatTargets Game::antidote_targets() const noexcept {
        SeatTargets wounds;
        for (const auto& hit : night_attacks_)
            if (hit.cause == DeathCause::wolf_attack) wounds.remember(hit.seat);
        return wounds;
    }
    Game::NightProtection Game::night_protection(SeatId seat) const {
        NightProtection result;
        result.immune = !suppressed_.contains(seat) && has_ability(seat, SkillId::retaliate);
        result.stops_poison = has_ability(seat, SkillId::hunt);
        bool guarded = false, saved = false;
        for (const auto& protection : protections_) {
            if (protection.target != seat || player(protection.actor).availability == Availability::removed) continue;
            if (protection.skill == SkillId::light_shelter) result.immune = true;
            if (protection.skill == SkillId::dream) result.dreaming = true;
            if (protection.skill == SkillId::protect) {
                guarded = true;
                if (protection.enhanced) result.stops_poison = true;
            }
            if (protection.skill == SkillId::antidote) saved = true;
        }
        result.stops_knife = (knife_immune_.contains(seat) && has_ability(seat, SkillId::cursed_fox_survival)) || (guarded != saved) ||
                             (guarded && saved && definition_.game_template.rules.simultaneous_guard_save == GuardSavePolicy::survive);
        return result;
    }
    void Game::finalize_damage() {
        for (const auto& servant : servants_)
            if (servant.due_night <= state_.phase.night && alive(servant.target))
                add_damage(servant.actor, servant.target, DeathCause::servant, SkillId::enslave);
        std::erase_if(servants_, [&](const auto& servant) { return servant.due_night <= state_.phase.night || !alive(servant.target); });
        for (auto seat : living())
            if (player(seat).delayed_until_night && *player(seat).delayed_until_night <= state_.phase.night)
                add_damage(seat, seat, DeathCause::delayed, SkillId::delay_elimination, true);
        // A devoured shelter still reacts to the borrowed caster's protection in the same night.
        for (const auto& [actor, target] : devoured_targets_) {
            if (player(actor).availability == Availability::removed) continue;
            if (std::any_of(protections_.begin(), protections_.end(), [target](const auto& p) {
                    return p.skill == SkillId::light_shelter && p.target == target;
                })) add_damage(actor, actor, DeathCause::backlash, SkillId::devour_skill);
        }
        struct NightCandidate {
            DeathSource hit;
            std::optional<std::size_t> substitute;
        };
        std::vector<NightCandidate> effective;
        // Direct wounds, replacements and follows share the defenses in force before night abilities return.
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            dawn_protections_[seat] = night_protection(seat);
        }
        for (const auto& hit : night_attacks_) {
            if (!alive(hit.seat) || (!hit.team_attack && hit.actor && player(*hit.actor).availability == Availability::removed)) continue;
            if (!dawn_protections_[hit.seat].prevents(hit.cause, hit.bypass_protection)) effective.push_back({hit, {}});
        }
        night_attacks_.clear();

        for (const auto& link : links_) {
            if (link.skill != SkillId::awakened_charm) continue;
            const auto skill = replacement_skill(link);
            if (!skill) continue;
            const auto target = link.targets.seats[0];
            // Reserve the substitute's slot before rescue changes its incoming hit.
            effective.push_back({{target, DeathCause::replacement, true, state_.phase.night == 1, link.actor, link.skill}, dawn_replacements_.size()});
            dawn_replacements_.push_back({link.actor, target, skill, {}});
        }

        const auto& order = definition_.game_template.rules.death_resolution_order;
        const auto priority = [&](const NightCandidate& candidate) {
            const auto& hit = candidate.hit;
            // Even a guardable personal knife uses the personal-attack slot. Wolf-witch inspections go first within theirs.
            const auto slot = hit.skill == SkillId::awakened_attack ? DeathCause::awakened_attack : hit.cause;
            const auto rank = std::distance(order.begin(), std::ranges::find(order, slot));
            const bool later_inspection = hit.cause == DeathCause::inspection && hit.skill != SkillId::wolf_witch_inspection;
            return std::tuple{rank, later_inspection, hit.actor, hit.seat};
        };
        std::ranges::stable_sort(effective, {}, priority);
        for (const auto& candidate : effective) {
            const auto hit = reserve_death(candidate.hit);
            if (candidate.substitute)
                dawn_replacements_[*candidate.substitute].reserved_death = hit;
            else
                death_batch_.pending.push_back(hit);
        }
    }
    Game::DawnProtectionPlan Game::plan_night_protections() const {
        DawnProtectionPlan plan{death_batch_.pending, {}, {}};
        const auto first_hit = [&](SeatId seat) {
            if (!player(seat).in_play() || player(seat).delayed_until_day) return plan.hits.end();
            return std::ranges::find_if(plan.hits, [seat](const DeathSource& hit) {
                return hit.seat == seat && hit.at_night && !hit.bypass_protection;
            });
        };
        for (const auto& shield : secret_bodies_) {
            if (!shield.body || shield.body->remaining_uses == 0 ||
                std::ranges::find(plan.spent_shields, shield.body) != plan.spent_shields.end()) continue;
            auto hit = first_hit(shield.target);
            if (hit == plan.hits.end()) hit = first_hit(shield.actor);
            if (hit == plan.hits.end()) continue;
            plan.hits.erase(hit);
            plan.spent_shields.push_back(shield.body);
            if (shield.immunity) plan.spent_shields.push_back(shield.immunity);
        }
        if (!dawn_replacements_.empty()) {
            auto incoming = std::move(plan.hits);
            plan.hits.clear();
            // Each transfer consumes one distinct budget. Appending handles chains without recursion.
            for (std::size_t index = 0; index < incoming.size(); ++index) {
                const auto hit = incoming[index];
                const auto* replacement = hit.at_night ? night_replacement(hit.seat, plan.spent_substitutes) : nullptr;
                if (!replacement) {
                    plan.hits.push_back(hit);
                    continue;
                }
                plan.spent_substitutes.push_back(replacement->skill);
                if (const auto redirected = replacement_hit(hit, *replacement)) incoming.push_back(*redirected);
            }
        }
        std::ranges::stable_sort(plan.hits, {}, &DeathSource::reserved_order);
        return plan;
    }
    void Game::resolve_night_protections() {
        auto plan = plan_night_protections();
        for (const auto& shield : plan.spent_shields) shield->remaining_uses = std::uint16_t{0};
        for (const auto& source : plan.spent_substitutes) source->effect_spent = true;
        death_batch_.pending = std::move(plan.hits);
        secret_bodies_.clear();
    }
    const Game::DawnReplacement* Game::night_replacement(SeatId seat, std::span<const std::shared_ptr<SkillState>> spent) const {
        for (const auto& link : dawn_replacements_) {
            if (link.actor == seat && can_replace_at_dawn(link) &&
                std::ranges::find(spent, link.skill) == spent.end()) return &link;
        }
        return nullptr;
    }
    bool Game::can_replace_at_dawn(const DawnReplacement& link) const {
        return player(link.actor).in_play() && !player(link.actor).death_skills_disabled && !link.skill->effect_spent && player(link.target).in_play();
    }
    std::optional<DeathSource> Game::replacement_hit(const DeathSource& hit, const DawnReplacement& link) const noexcept {
        const auto original = hit.cause == DeathCause::replacement ? hit.original_cause : hit.cause;
        // The substitute is not the consecutive dream target. Dream protection covers replacement damage.
        const auto cause = original == DeathCause::dream ? DeathCause::replacement : original;
        if (dawn_protections_[link.target].prevents(cause, hit.bypass_protection)) return {};
        auto redirected = link.reserved_death;
        redirected.original_cause = original;
        redirected.actor = hit.actor;
        redirected.skill = hit.skill;
        redirected.bypass_protection = hit.bypass_protection;
        // A follow arises after direct hits, so its substitute receives a fresh death order.
        if (!hit.reserved_order) redirected.reserved_order.reset();
        return redirected;
    }
    void Game::update_pending_night_deaths() {
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& life = player(seat).life;
            if (life != LifeState::alive && life != LifeState::pending_elimination) continue;
            const bool hit = std::any_of(death_batch_.pending.begin(), death_batch_.pending.end(), [seat](const DeathSource& death) { return death.at_night && death.seat == seat; });
            life = hit ? LifeState::pending_elimination : LifeState::alive;
        }
    }
    void Game::resolve_night() {
        state_.phase.phase = Phase::night_resolution;
        finish_night_abilities();
        finalize_damage();
        return_borrowed();
        intents_.clear();
        state_.phase.day = state_.phase.night;
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            // Rescue may postpone the roar until after public daytime deaths. Keep the night roster separate.
            dawn_survivors_[seat] = alive(seat);
            if (election_eligible(seat) && ready_skill(seat, SkillId::alchemical_antidote, true, window() + 1)) deferred_dawn_ = true;
        }
        // Keep the original knife available through every alchemist's response, then apply shields and replacements.
        if (!deferred_dawn_) resolve_night_protections();
        if (!death_batch_.pending.empty()) {
            begin_batch();
            update_pending_night_deaths();
        }
        if (election_pending_)
            begin_election();
        else if (deferred_dawn_)
            begin_day();
        else {
            begin_batch();
            continuation_ = Continuation::day;
            commit_dawn();
            continue_resolution();
        }
    }
} // namespace game_logic
