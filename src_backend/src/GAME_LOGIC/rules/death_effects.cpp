#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    std::shared_ptr<SkillState> Game::replacement_skill(const Link& link, const DeathPreview* preview) const {
        const auto skill = link.instance;
        const auto target = link.targets.seats[0];
        if (!skill || skill->effect_spent || player(link.actor).death_skills_disabled) return {};
        if (preview) {
            if (!election_eligible(target) || preview->eliminated.contains(target) || preview->pending_night[target] ||
                std::ranges::find(preview->spent, skill) != preview->spent.end()) return {};
        } else if (!alive(target))
            return {};
        return skill;
    }
    std::shared_ptr<SkillState> Game::elimination_delay(const DeathSource& death, const DeathPreview* preview) const {
        const auto& victim = player(death.seat);
        if (victim.death_skills_disabled || death.cause == DeathCause::departure || death.cause == DeathCause::delayed) return {};
        for (const auto& instance : victim.skills) {
            if (instance->skill_id != SkillId::delay_elimination || !instance_ready(death.seat, instance, death.at_night)) continue;
            if (preview && std::ranges::find(preview->spent, instance) != preview->spent.end()) continue;
            if (instance->origin_role != RoleId::white_cat) {
                if (instance->origin_role != RoleId::red_moon_apostle || death.cause != DeathCause::exile) continue;
                const auto survivors = living();
                if (std::any_of(survivors.begin(), survivors.end(), [&](auto seat) { return seat != death.seat && player(seat).faction == WOLF_FACTION; })) continue;
            }
            return instance;
        }
        return {};
    }
    Game::Prevention Game::prevention_for(const DeathSource& death, const DeathPreview* preview) const {
        if (death.cause == DeathCause::departure || death.cause == DeathCause::delayed) return {};
        const auto& victim = player(death.seat);
        if ((victim.delayed_until_day && victim.life == LifeState::delayed_elimination) ||
            (preview && preview->delayed.contains(death.seat))) return {true, {}, nullptr};
        if (death.cause == DeathCause::exile) {
            for (const auto id : {SkillId::awakened_exile_immunity, SkillId::exile_immunity})
                if (auto immunity = ready_skill(death.seat, id, false)) return {false, immunity, nullptr};
        }
        if (auto delay = elimination_delay(death, preview)) return {false, delay, nullptr};
        if (!death.at_night)
            for (const auto& link : persistent_.links)
                if (link.actor == death.seat && link.skill == SkillId::awakened_charm && replacement_skill(link, preview))
                    return {false, {}, &link};
        return {};
    }

    bool Game::prevent_elimination(const DeathSource& death) {
        const auto decision = prevention_for(death);
        if (decision.delayed) return true;
        if (decision.passive) {
            queue_passive(death.seat, decision.passive, SkillTrigger::before_elimination, death.at_night, {}, death.cause);
            drain_skills();
            return decision.passive->last_used_window == window() &&
                   (decision.passive->skill_id != SkillId::delay_elimination || player(death.seat).life == LifeState::delayed_elimination);
        }
        if (const auto* link = decision.substitute) {
            link->instance->effect_spent = true;
            if (death.cause == DeathCause::exile) reveal(death.seat);
            DeathSource transferred{link->targets.seats[0], DeathCause::replacement, false, false, death.actor, death.skill};
            transferred.original_cause = death.original_cause == DeathCause::none ? death.cause : death.original_cause;
            death_batch_.follows.push_back(transferred);
            return true;
        }
        return false;
    }
    void Game::enqueue_death_choices(const DeathSource& death) {
        const auto& victim = player(death.seat);
        if (death.cause == DeathCause::departure || victim.death_skills_disabled) return;
        for (const auto& skill : victim.skills) {
            if (skill->skill_id == SkillId::patrol || (death.allows_gun() && (skill->skill_id == SkillId::shoot || skill->skill_id == SkillId::awakened_shoot)))
                death_batch_.death_choices.emplace_back(death.seat, skill);
        }
    }
    void Game::death_links(const DeathSource& death) {
        if (death.cause == DeathCause::departure) return;
        if ((death.cause == DeathCause::wolf_attack || death.cause == DeathCause::awakened_attack) &&
            !player(death.seat).death_skills_disabled && skill_ready(death.seat, SkillId::retaliate_against_voters, death.at_night)) {
            reveal(death.seat);
            for (auto& participant : state_.players)
                if (participant.current_role == RoleId::wolf_beauty) participant.death_skills_disabled = true;
        }
        for (auto& link : persistent_.links) {
            // Dreaming is an already resolved night status, including after a borrowed ability returns.
            if (link.skill == SkillId::dream && link.actor == death.seat && death.at_night && link.expires_night == state_.phase.night) {
                death_batch_.follows.push_back({link.targets.seats[0], DeathCause::dream, true, state_.phase.night == 1, link.actor, link.skill});
            }
            const auto skill = link.instance;
            if (!skill || skill->effect_spent) continue;
            if (link.skill == SkillId::charm && !player(link.actor).death_skills_disabled && link.actor == death.seat && death.cause != DeathCause::duel && death.cause != DeathCause::self_destruct) {
                reveal(link.actor);
                death_batch_.follows.push_back({link.targets.seats[0], DeathCause::charm, death.at_night, false, link.actor, link.skill});
            }
            if (link.skill == SkillId::bind_fates) {
                for (std::uint8_t index = 0; index < link.targets.count; ++index)
                    if (link.targets.seats[index] == death.seat) {
                        skill->effect_spent = true;
                        death_batch_.follows.push_back({link.targets.seats[1 - index], DeathCause::linked_fate, death.at_night, false, link.actor, link.skill});
                    }
            }
        }
    }
    void Game::expire_day_delays() {
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& victim = player(seat);
            if (victim.life == LifeState::delayed_elimination && victim.delayed_until_day && *victim.delayed_until_day <= state_.phase.day) {
                victim.delayed_until_day.reset();
                eliminate({seat, DeathCause::delayed, false, false, seat, SkillId::delay_elimination});
            }
        }
    }
} // namespace game_logic
