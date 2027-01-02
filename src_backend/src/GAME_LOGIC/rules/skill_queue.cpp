#include "../game.hpp"
#include "../skills/skill_context.hpp"

#include <new>

namespace game_logic {
    void Game::queue_skill(std::shared_ptr<const SkillInvocation> invocation) {
        const auto& definition = skill_definition(invocation->skill_id);
        const auto instance = invocation->skill.lock();
        const auto order = instance ? instance->instance_id : 0;
        const auto actor = invocation->actor;
        resolution_.pending_skills.push({std::move(invocation), definition.priority, order, actor});
    }
    // Queued night actions and passives never suspend for a second settlement.
    void Game::drain_skills() {
        if (resolution_.in_callback) throw RuleFailure{FailureKind::skill_callback};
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
        if (!invocation || invocation->actor >= state_.players.size()) return;
        active_actor_ = invocation->actor;
        active_skill_ = invocation->skill_id;
        const auto instance = invocation->skill.lock();
        if (!instance || !owns_skill(invocation->actor, instance) ||
            player(invocation->actor).availability == Availability::removed || !instance_ready(invocation->actor, instance, invocation->at_night, invocation->window_id)) return;
        const auto& definition = skill_definition(invocation->skill_id);
        if (!definition.windows.contains(invocation->phase) ||
            definition.trigger != invocation->trigger) return;
        if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
            const auto window = night_.windows.find(invocation->window_id);
            if ((state_.phase.phase != Phase::night_resolution && state_.phase.phase != Phase::night_actions) || invocation->night != state_.phase.night ||
                window == night_.windows.end() || !matches_step(invocation->skill_id, window->second) || !alive(invocation->actor)) return;
        } else if (invocation->window_id != state_.phase.window_id || invocation->phase != state_.phase.phase)
            return;
        if (invocation->trigger == SkillTrigger::active && invocation->phase == Phase::death_skill &&
            (window_.choice_actor != invocation->actor || window_.choice_skill != instance)) return;
        // A team attack is executed by a representative; only each voter's own selection is personal.
        if (invocation->trigger == SkillTrigger::active && definition.history != HistoryPolicy::team_vote)
            instance->selections.record_selection(invocation->selected_targets, state_.phase.night);
        if (invocation->phase == Phase::night_actions && invocation->trigger == SkillTrigger::active) {
            // A valid active choice counts even when mapping or another effect defeats its target.
            night_.acted.remember(invocation->actor);
            auto resolved = std::make_shared<SkillInvocation>(*invocation);
            if (definition.mapping != TargetMapping::original)
                for (std::uint8_t i = 0; i < resolved->targets.count; ++i)
                    resolved->targets.seats[i] = effect_target(resolved->actor, resolved->targets.seats[i], resolved->skill_id);
            for (std::uint8_t i = 0; i < resolved->helpers.count; ++i)
                resolved->helpers.seats[i] = exchanged_target(resolved->helpers.seats[i]);
            invocation = std::move(resolved);
        }
        bool targets_valid = invocation->targets.count <= MAX_PLAYERS;
        // A committed dawn may eliminate the king's accepted target before the explosion resolves.
        for (std::uint8_t index = 0; targets_valid && index < invocation->targets.count; ++index)
            targets_valid = definition.targets.allow_eliminated || definition.allow_committed_target ||
                            valid_skill_target(invocation->skill_id, invocation->targets.seats[index]);
        if (!targets_valid) return;
        if (definition.exclude_delayed && definition.history != HistoryPolicy::team_vote)
            for (std::uint8_t i = 0; i < invocation->targets.count; ++i)
                if (player(invocation->targets.seats[i]).delayed_until_day) return;
        const std::uint16_t cost = definition.charge == SkillCharge::per_target ? invocation->targets.count : 1;
        if (definition.charge != SkillCharge::deferred && instance->remaining_uses && *instance->remaining_uses < cost) return;
        // The owner keeps the instance and invocation alive throughout this synchronous call.
        SkillResult result;
        try {
            SkillContext context{*this, *invocation};
            resolution_.in_callback = true;
            result = definition.apply(context);
            resolution_.in_callback = false;
            if (result == SkillResult::pending) execution.effect = context.effect;
        } catch (const std::bad_alloc&) {
            resolution_.in_callback = false;
            throw;
        } catch (...) {
            resolution_.in_callback = false;
            throw RuleFailure{FailureKind::skill_callback};
        }
        if (status() != GameStatus::running) return;
        if (result == SkillResult::failed || result >= SkillResult::SIZE) throw RuleFailure{FailureKind::skill_callback};
        execution.instance = instance;
        execution.cost = cost;
        execution.result = result;
    }

    void Game::charge_skill(const SkillExecution& execution) {
        const auto& invocation = execution.invocation;
        if (execution.result == SkillResult::ineffective || invocation->automatic_team_attack) return;
        const auto& instance = execution.instance;
        const auto& definition = skill_definition(invocation->skill_id);
        if (instance->remaining_uses && definition.charge != SkillCharge::deferred)
            *instance->remaining_uses -= execution.cost;
        if (instance->last_used_window != invocation->window_id) instance->uses_in_window = 0;
        instance->last_used_window = invocation->window_id;
        ++instance->uses_in_window;
        instance->last_used_night = state_.phase.night;
        instance->previous_effect_targets = invocation->targets;
        // Team votes and cooperative poison record successful selections when their outcomes are known.
        if (invocation->trigger != SkillTrigger::active || definition.history != HistoryPolicy::ordinary) return;
        const auto& selected = invocation->selected_targets;
        for (std::uint8_t i = 0; i < selected.count; ++i) {
            const auto seat = selected.seats[i];
            instance->selections.record_success(seat, state_.phase.night, instance->once_per_target());
            if (definition.guard_history && (instance->origin == SkillOrigin::role || instance->origin == SkillOrigin::granted))
                player(invocation->actor).current_guards.remember(seat);
        }
    }

} // namespace game_logic
