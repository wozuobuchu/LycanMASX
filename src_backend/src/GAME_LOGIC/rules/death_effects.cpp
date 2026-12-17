#include "../game.hpp"
#include "death_resolver.hpp"

#include <algorithm>

namespace game_logic {
    void DeathResolver::expand_links(const DeathSource& death, bool cause_pending) {
        if (death.cause == DeathCause::departure || batch.expanded.test(death.seat)) return;
        if (!cause_pending) {
            batch.expanded.set(death.seat);
            if ((death.cause == DeathCause::wolf_attack || death.cause == DeathCause::awakened_attack) &&
                !g.player(death.seat).death_skills_disabled && g.skill_ready(death.seat, SkillId::retaliate_against_voters, death.at_night)) {
                g.reveal(death.seat);
                for (auto& participant : g.state_.players)
                    if (participant.current_role == RoleId::wolf_beauty) participant.death_skills_disabled = true;
            }
        }
        for (auto& link : g.persistent_.links) {
            // Fate depends only on elimination. Its spent instance prevents a replay when dawn settles the cause.
            if (cause_pending && link.kind != LinkKind::fate) continue;
            const auto& skill = link.instance;
            if (!skill) continue;
            // Dreaming is an already resolved night status, including after a borrowed ability returns.
            if (link.kind == LinkKind::dream && link.actor == death.seat && death.at_night && link.expires_night == g.state_.phase.night) {
                batch.follows.push_back({link.targets.seats[0], DeathCause::dream, true, link.actor, skill->skill_id, DamageKind::follow});
            }
            if (skill->effect_spent) continue;
            if (link.kind == LinkKind::charm && !g.player(link.actor).death_skills_disabled && link.actor == death.seat && death.cause != DeathCause::duel && death.cause != DeathCause::self_destruct) {
                g.reveal(link.actor);
                batch.follows.push_back({link.targets.seats[0], DeathCause::charm, death.at_night, link.actor, skill->skill_id, DamageKind::follow});
            }
            if (link.kind == LinkKind::fate) {
                for (std::uint8_t index = 0; index < link.targets.count; ++index)
                    if (link.targets.seats[index] == death.seat) {
                        skill->effect_spent = true;
                        batch.follows.push_back({link.targets.seats[1 - index], DeathCause::linked_fate, death.at_night, link.actor, skill->skill_id, DamageKind::follow});
                    }
            }
        }
    }
    void DeathResolver::expire_day_delays() {
        for (const auto& [seat, identity] : g.seats_) {
            (void)identity;
            auto& victim = g.player(seat);
            if (victim.life == LifeState::delayed_elimination && victim.delayed_until_day && *victim.delayed_until_day <= g.state_.phase.day) {
                victim.delayed_until_day.reset();
                submit({seat, DeathCause::delayed, false, seat, SkillId::delay_elimination});
            }
        }
    }
} // namespace game_logic
