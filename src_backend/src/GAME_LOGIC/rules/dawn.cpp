#include "../game.hpp"
#include "death_resolver.hpp"

#include <algorithm>

namespace game_logic {
    void DeathResolver::freeze_night() {
        for (const auto& [seat, identity] : g.seats_)
            g.night_.dawn_protections[seat] = rules.protection(seat);
        for (const auto& link : g.persistent_.links) {
            if (link.kind != LinkKind::substitute) continue;
            if (const auto skill = rules.replacement_skill(link))
                g.night_.dawn_replacements.push_back({link.actor, link.targets.seats[0], skill});
        }
        rules.sort_night_hits(g.night_.attacks);
        for (const auto& hit : g.night_.attacks) {
            if (!g.alive(hit.seat) || (!hit.team_attack() && hit.actor && g.player(*hit.actor).availability == Availability::removed)) continue;
            if (!g.night_.dawn_protections[hit.seat].prevents(hit.cause, hit.bypass_protection))
                reserve(hit);
        }
        g.night_.attacks.clear();
    }

    void DeathResolver::mark_pending(std::span<const DeathSource> hits) {
        std::bitset<MAX_PLAYERS> wounded;
        for (const auto& hit : hits)
            if (hit.at_night) wounded.set(hit.seat);
        for (const auto& [seat, id] : g.seats_) {
            auto& life = g.player(seat).life;
            if (life == LifeState::alive || life == LifeState::pending_elimination)
                life = wounded.test(seat) ? LifeState::pending_elimination : LifeState::alive;
        }
    }

    void DeathResolver::prepare_dawn() {
        if (!batch.pending.empty()) begin();
        // Preserve the original knife through rescue. An election alone can still
        // invalidate a substitute or shield, so never charge the preview.
        if (g.night_.deferred_dawn)
            mark_pending(batch.pending);
        else
            mark_pending(rules.dawn_plan().hits);
    }

    bool DeathResolver::rescue(SeatId target) {
        const auto removed = std::erase_if(batch.pending, [target](const auto& hit) { return hit.seat == target && hit.team_attack(); });
        if (removed) mark_pending(batch.pending);
        return removed != 0;
    }

    void DeathResolver::commit_dawn() {
        if (g.night_.dawn_committed) return;
        begin();
        g.night_.dawn_committed = true;
        auto plan = rules.dawn_plan();
        for (const auto& shield : plan.spent_shields)
            shield->remaining_uses = std::uint16_t{0};
        for (const auto& skill : plan.spent_substitutes)
            skill->effect_spent = true;
        g.night_.secret_bodies.clear();
        mark_pending(plan.hits);

        auto effects = std::exchange(batch.deferred, {});
        for (const auto& hit : DeathRules::merge_direct(plan.hits))
            if (g.player(hit.seat).availability != Availability::removed) effects.push_back({hit, {}});
        batch.pending.clear();
        std::ranges::stable_sort(effects, {}, [](const auto& effect) { return effect.death.reserved_order; });
        for (const auto& effect : effects) {
            if (effect.heir)
                inherit(*effect.heir, effect.death);
            else if (effect.confirmed && !batch.records[effect.death.seat])
                confirm(effect.death);
            else
                submit(effect.death);
            if (g.status() != GameStatus::running) return;
        }
        for (auto& participant : g.state_.players)
            if (participant.life == LifeState::pending_elimination && participant.availability != Availability::removed)
                participant.life = LifeState::alive;
        drain_follows();
        if (g.status() != GameStatus::running) return;
        // Only the night fatalities and departures alter the bear's frozen ring.
        g.night_.dawn_replacements.clear();
        for (const auto& [seat, id] : g.seats_) {
            if (g.has_ability(seat, SkillId::detect_neighbor_wolf)) g.persistent_.bear_roared = false;
            g.invoke_passive(seat, SkillTrigger::dawn, true);
        }
        g.drain_skills();
    }
} // namespace game_logic
