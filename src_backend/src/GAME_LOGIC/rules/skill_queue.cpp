#include "../game.hpp"

#include <algorithm>
#include <new>

namespace game_logic {
    void Game::queue_skill(std::shared_ptr<const SkillInvocation> invocation) {
        const auto& definition = definition_.skills->at(invocation->skill_id);
        const auto instance = invocation->skill.lock();
        const auto order = instance ? instance->instance_id : 0;
        const auto actor = invocation->actor;
        resolution_.pending_skills.push({std::move(invocation), definition.priority, order, actor});
    }
    // Queued night actions and passives never suspend for a second settlement.
    void Game::drain_skills() {
        while (status() == GameStatus::running && !resolution_.pending_skills.empty()) {
            SkillExecution execution;
            execution.invocation = resolution_.pending_skills.top().invocation;
            resolution_.pending_skills.pop();
            dispatch_skill(execution);
            if (status() != GameStatus::running) return;
            if (execution.result == SkillResult::ineffective) continue;
            if (execution.result != SkillResult::applied) throw RuleFailure{FailureKind::skill_callback};
            charge_skill(execution);
        }
    }

    void Game::dispatch_skill(SkillExecution& execution) {
        auto& invocation = execution.invocation;
        if (!invocation || !seats_.contains(invocation->actor)) return;
        active_actor_ = invocation->actor;
        active_skill_ = invocation->skill_id;
        const auto instance = invocation->skill.lock();
        if (!instance || !owns_skill(invocation->actor, instance) ||
            player(invocation->actor).availability == Availability::removed || !instance_ready(invocation->actor, instance, invocation->at_night, invocation->window_id)) return;
        const auto found = definition_.skills->find(invocation->skill_id);
        const auto parameters = instance->parameters;
        if (found == definition_.skills->end() || !found->second.handler || !parameters) throw RuleFailure{FailureKind::configuration};
        const auto& definition = found->second;
        if (std::find(definition.windows.begin(), definition.windows.end(), invocation->phase) == definition.windows.end() ||
            std::find(definition.triggers.begin(), definition.triggers.end(), invocation->trigger) == definition.triggers.end()) return;
        if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
            const auto window = night_.windows.find(invocation->window_id);
            if ((state_.phase.phase != Phase::night_resolution && state_.phase.phase != Phase::night_actions) || invocation->night != state_.phase.night ||
                window == night_.windows.end() || !matches_step(invocation->skill_id, window->second) || !alive(invocation->actor)) return;
        } else if (invocation->window_id != state_.phase.window_id || invocation->phase != state_.phase.phase)
            return;
        if (invocation->trigger == SkillTrigger::active && invocation->phase == Phase::death_skill &&
            (window_.choice_actor != invocation->actor || window_.choice_skill != instance)) return;
        // A team attack is executed by a representative; only each voter's own selection is personal.
        if (invocation->trigger == SkillTrigger::active && invocation->skill_id != SkillId::wolf_attack) {
            instance->selections.last_selected_night = state_.phase.night;
            instance->selections.previous_targets = invocation->selected_targets;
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
        if (!targets_valid) return;
        if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
            const auto& targets = invocation->targets;
            const auto id = invocation->skill_id;
            if ((id == SkillId::charm || id == SkillId::disrupt_wolves) && player(targets.seats[0]).delayed_until_day) return;
            if (id == SkillId::awakened_attack && !instance->enhanced && instance->origin == SkillOrigin::granted &&
                night_.selected_wolf_target == invocation->selected_targets.seats[0]) return;
        }
        if (invocation->skill_id == SkillId::wolf_witch_inspection && player(invocation->targets.seats[0]).faction == WOLF_FACTION) return;
        const std::uint16_t cost = definition.charge == SkillCharge::per_target ? invocation->targets.count : 1;
        if (definition.charge != SkillCharge::deferred && instance->remaining_uses && *instance->remaining_uses < cost) return;
        // Callbacks own all arguments while executing, but never own other queued skill instances.
        SkillResult result;
        try {
            result = found->second.handler(shared_from_this(), invocation, parameters);
        } catch (const std::bad_alloc&) {
            throw;
        } catch (...) {
            throw RuleFailure{FailureKind::skill_callback};
        }
        if (status() != GameStatus::running) return;
        if (result == SkillResult::failed) throw RuleFailure{FailureKind::skill_callback};
        execution.instance = instance;
        execution.cost = cost;
        execution.result = result;
    }

    void Game::charge_skill(const SkillExecution& execution) {
        const auto& invocation = execution.invocation;
        if (execution.result == SkillResult::ineffective || invocation->automatic_team_attack) return;
        const auto& instance = execution.instance;
        const auto& parameters = instance->parameters;
        if (instance->remaining_uses && definition_.skills->at(invocation->skill_id).charge != SkillCharge::deferred)
            *instance->remaining_uses -= execution.cost;
        if (instance->last_used_window != invocation->window_id) instance->uses_in_window = 0;
        instance->last_used_window = invocation->window_id;
        ++instance->uses_in_window;
        instance->last_used_night = state_.phase.night;
        instance->previous_effect_targets = invocation->targets;
        // Team votes and cooperative poison record successful selections when their outcomes are known.
        if (invocation->trigger != SkillTrigger::active || invocation->skill_id == SkillId::wolf_attack ||
            invocation->skill_id == SkillId::cooperative_poison) return;
        const auto& selected = invocation->selected_targets;
        for (std::uint8_t i = 0; i < selected.count; ++i) {
            const auto seat = selected.seats[i];
            instance->selections.record_success(seat, state_.phase.night, parameters->once_per_target);
            if (instance->skill_id == SkillId::protect && (instance->origin == SkillOrigin::role || instance->origin == SkillOrigin::granted))
                player(invocation->actor).current_guards.remember(seat);
        }
    }

} // namespace game_logic
