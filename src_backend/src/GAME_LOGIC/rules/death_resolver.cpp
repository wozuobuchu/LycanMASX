#include "death_resolver.hpp"
#include "../game.hpp"

#include <algorithm>
#include <limits>

namespace game_logic {
    DeathResolver::DeathResolver(Game& game) noexcept : g(game), batch(game.death_batch_), rules(game) {}

    void DeathResolver::begin() {
        if (batch.active) return;
        batch.active = true;
        batch.before.count = g.seats_.size();
        for (const auto& [seat, id] : g.seats_) {
            const auto& p = g.player(seat);
            batch.before.seats[seat] = {id, {p.faction, p.victory_group}, p.life != LifeState::eliminated, p.idol, p.dealt_role == RoleId::awakened_lonely_maiden, p.converted};
        }
    }

    DeathSource DeathResolver::ordered(DeathSource hit) {
        if (!hit.reserved_order) {
            if (g.next_death_ == std::numeric_limits<std::uint64_t>::max()) throw RuleFailure{FailureKind::progression};
            hit.reserved_order = g.next_death_++;
        }
        return hit;
    }

    void DeathResolver::reserve(DeathSource hit) {
        batch.pending.push_back(ordered(hit));
    }

    void DeathResolver::announce(SeatId seat) {
        auto& victim = g.player(seat);
        if (victim.death_announced) return;
        victim.death_announced = true;
        victim.can_speak = false;
        victim.can_vote = false;
        // A publicly certain death can precede its final cause while dawn awaits a rescue.
        if (g.election_.pending) g.election_.candidates.erase(seat);
        g.events_.emplace_back(DeathAnnounced{seat});
    }

    bool DeathResolver::defer(const DeathSource& hit) {
        if (hit.at_night || hit.cause == DeathCause::departure || batch.pending.empty()) return false;
        const auto& owner = g.player(hit.seat);
        const auto order = hit.reserved_order.value();
        const bool own_hit = rules.awaits_earlier_death(hit.seat, order, false);
        const bool succession = owner.dealt_role == RoleId::awakened_lonely_maiden && owner.idol && rules.awaits_earlier_death(*owner.idol, order);
        if (!own_hit && !succession) return false;

        // Saving an earlier wound cannot undo a certain daytime death or its fate chain.
        const bool certain = rules.prevention_for(hit).kind == PreventionKind::lethal;
        if (certain) {
            if (hit.induced_self_destruction()) batch.induced_exploder = hit.seat;
            if (g.definition_.game_template.rules.reveal_eliminated_roles && batch.induced_exploder != hit.seat) g.reveal(hit.seat);
            announce(hit.seat);
            expand_links(hit, own_hit);
        }
        batch.deferred.push_back({hit, {}, certain});
        return true;
    }

    void DeathResolver::submit(DeathSource hit) {
        if (!batch.active) throw RuleFailure{FailureKind::invalid_state};
        hit = ordered(hit);
        // Each daytime transfer spends one distinct charm. Resolve it before the next
        // independent hit so it retains its original position, even in a cycle.
        for (std::size_t i = 0; i <= g.persistent_.links.size(); ++i) {
            auto& victim = g.player(hit.seat);
            if (victim.life == LifeState::eliminated) {
                if (hit.at_night) g.night_.dawn_survivors[hit.seat] = false;
                if (auto& record = batch.records[hit.seat]) {
                    // Keep the earlier cause for order and skills. A blocked daytime strike adds no speech.
                    if (record->death.at_night && hit.cause == DeathCause::self_destruct_attack && hit.skill == SkillId::induce_explosion &&
                        rules.prevention_for(hit).kind == PreventionKind::lethal)
                        record->induced_last_words = true;
                    DeathRules::merge_follow(*record, hit);
                }
                return;
            }
            if (defer(hit)) return;
            const auto defense = rules.prevention_for(hit);
            switch (defense.kind) {
                case PreventionKind::blocked:
                    return;
                case PreventionKind::passive: {
                    const auto& skill = defense.passive;
                    const auto previous_uses = skill->last_used_window == g.window() ? skill->uses_in_window : 0;
                    g.queue_passive(hit.seat, skill, SkillTrigger::before_elimination, hit.at_night, {}, hit.cause);
                    g.drain_skills();
                    if (g.status() != GameStatus::running) return;
                    if (skill->last_used_window == g.window() && skill->uses_in_window > previous_uses &&
                        (skill->skill_id != SkillId::delay_elimination || victim.life == LifeState::delayed_elimination)) return;
                    break;
                }
                case PreventionKind::transfer:
                    trigger_substitute(*defense.substitute);
                    hit = hit.transferred_to(defense.substitute->targets.seats[0]);
                    continue;
                case PreventionKind::lethal:
                    break;
                default:
                    throw RuleFailure{FailureKind::invalid_state};
            }
            confirm(hit);
            return;
        }
        throw RuleFailure{FailureKind::progression};
    }

    void DeathResolver::trigger_substitute(const Link& link) {
        // Charge the actual transfer even if protection later saves the substitute.
        link.instance->effect_spent = true;
        const auto skill = skill_definition(link.instance->skill_id).key;
        g.learn(link.actor, g.window(), SkillTriggered{skill, link.wire_id});
        g.reveal(link.actor);
        g.events_.emplace_back(PublicSkillUsed{g.window(), skill, link.actor, {}});
    }

    void DeathResolver::confirm(const DeathSource& hit) {
        auto& victim = g.player(hit.seat);
        if (victim.life == LifeState::eliminated || batch.records[hit.seat]) throw RuleFailure{FailureKind::invalid_state};
        batch.records[hit.seat] = DeathRecord{hit};
        batch.confirmed.push_back(hit.seat);
        batch.judged = false;

        victim.life = LifeState::eliminated;
        std::erase_if(g.persistent_.servants, [&](const auto& servant) { return servant.target == hit.seat; });
        if (hit.at_night || hit.cause == DeathCause::departure) g.night_.dawn_survivors[hit.seat] = false;
        if (hit.cause == DeathCause::exile) g.persistent_.previous_exile = hit.seat;
        if (hit.induced_self_destruction()) batch.induced_exploder = hit.seat;
        if (batch.induced_exploder == hit.seat)
            victim.death_skills_disabled = true;
        else if (g.definition_.game_template.rules.reveal_eliminated_roles)
            g.reveal(hit.seat);

        for (const auto& [seat, id] : g.seats_) {
            const auto& heir = batch.before.seats[seat];
            if (!heir.alive || !heir.inherits || heir.idol != hit.seat) continue;
            if (rules.awaits_earlier_death(seat, hit.reserved_order.value()))
                batch.deferred.push_back({hit, seat});
            else
                inherit(seat, hit);
        }
        g.transfer_team_vote();
        expand_links(hit);
        announce(hit.seat);
    }

    void DeathResolver::inherit(SeatId heir, const DeathSource& death) {
        // An earlier death outranks a later public announcement, including a departure.
        const auto& own = batch.records[heir];
        if (own && own->death.reserved_order <= death.reserved_order) return;
        // Removing the idol's last wound can unblock succession before a certain
        // daytime death has moved from the dawn queue to the confirmed records.
        if (std::ranges::any_of(batch.deferred, [&](const DawnEffect& effect) {
                return effect.confirmed && effect.death.seat == heir && effect.death.reserved_order < death.reserved_order;
            })) return;
        g.inherit_idol(heir, death);
    }

    void DeathResolver::drain_follows() {
        // A newly confirmed seat expands at most once and each established link adds at most one follow.
        auto budget = batch.follows.size() + g.persistent_.links.size();
        while (g.status() == GameStatus::running && !batch.follows.empty()) {
            if (budget == 0) throw RuleFailure{FailureKind::progression};
            --budget;
            auto hit = batch.follows.front();
            batch.follows.pop_front();
            if (hit.at_night) {
                if (g.night_.dawn_protections[hit.seat].prevents(hit)) continue;
                std::vector<Link> spent;
                const auto result = rules.redirect(hit, spent);
                for (const auto& link : spent)
                    trigger_substitute(link);
                if (!result) continue;
                hit = *result;
            }
            submit(hit);
        }
    }
    void DeathResolver::settle_public_follows() {
        drain_follows();
    }
} // namespace game_logic
