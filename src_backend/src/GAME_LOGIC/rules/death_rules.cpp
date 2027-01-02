#include "death_rules.hpp"
#include "../game.hpp"

#include <algorithm>
#include <tuple>

namespace game_logic {
    namespace {
        enum class Words { never,
                           always,
                           first_night };
        struct CauseRule {
            DeathCause cause;
            bool gun;
            Words words;
            bool preventable = true;
        };

        // Keep the enum and the table in lockstep. A missing row must fail the build.
        constexpr CauseRule CAUSES[]{
            {DeathCause::none, false, Words::never, false},
            {DeathCause::wolf_attack, true, Words::first_night},
            {DeathCause::poison, false, Words::first_night},
            {DeathCause::exile, true, Words::always},
            {DeathCause::shot, true, Words::always},
            {DeathCause::self_destruct, false, Words::always},
            {DeathCause::duel, false, Words::always},
            {DeathCause::hunt, false, Words::first_night},
            {DeathCause::dream, false, Words::first_night},
            {DeathCause::charm, false, Words::never},
            {DeathCause::linked_fate, false, Words::never},
            {DeathCause::retaliation, false, Words::always},
            {DeathCause::inspection, false, Words::first_night},
            {DeathCause::sacrifice, false, Words::first_night},
            {DeathCause::curse, false, Words::first_night},
            {DeathCause::template_specific, false, Words::never},
            {DeathCause::departure, false, Words::never, false},
            {DeathCause::self_destruct_attack, true, Words::never},
            {DeathCause::awakened_attack, true, Words::first_night},
            {DeathCause::backlash, false, Words::first_night},
            {DeathCause::conflict, false, Words::first_night},
            {DeathCause::servant, false, Words::first_night},
            {DeathCause::delayed, false, Words::never, false},
            {DeathCause::replacement, false, Words::first_night},
            {DeathCause::patrol, true, Words::always},
        };
        static_assert(std::size(CAUSES) == static_cast<std::size_t>(DeathCause::SIZE));
        static_assert([] {
            for (std::size_t i = 0; i < std::size(CAUSES); ++i)
                if (static_cast<std::size_t>(CAUSES[i].cause) != i) return false;
            return true;
        }());

        const CauseRule& rule(DeathCause cause) {
            if (cause <= DeathCause::none || cause >= DeathCause::SIZE) throw RuleFailure{FailureKind::invalid_state};
            return CAUSES[static_cast<std::size_t>(cause)];
        }
    } // namespace

    void DeathRules::merge_follow(DeathRecord& record, const DeathSource& follow) {
        if (!follow.is_night_follow()) return;
        record.suppress_gun = true;
        // A direct poison or daytime cause keeps its own speech policy.
        if (!record.death.is_knife()) return;
        const auto order = record.death.reserved_order;
        record.death = follow;
        record.death.reserved_order = order;
    }

    bool DeathRules::offers(const DeathRecord& record, SkillId id) {
        if (record.death.cause == DeathCause::departure || record.death.induced_self_destruction()) return false;
        const auto response = skill_definition(id).response;
        return response == DeathResponse::any || (response == DeathResponse::gun && allows_gun(record));
    }

    bool DeathRules::allows_gun(const DeathRecord& record) {
        return rule(record.death.cause).gun && !record.suppress_gun;
    }

    bool DeathRules::last_words(const DeathSource& death, std::uint16_t night) {
        if (death.skill == SkillId::induce_explosion && death.cause == DeathCause::self_destruct_attack) return true;
        if (death.cause == DeathCause::self_destruct && death.skill == SkillId::self_destruct_attack) return false;
        if (death.cause == DeathCause::retaliation && death.at_night) return night == 1;
        const auto words = rule(death.cause).words;
        return words == Words::always || (words == Words::first_night && death.at_night && night == 1);
    }

    std::vector<DeathSource> DeathRules::merge_direct(std::span<const DeathSource> hits) {
        std::vector<DeathSource> result;
        result.reserve(hits.size());
        std::array<std::optional<std::size_t>, MAX_PLAYERS> positions{};
        for (const auto& hit : hits) {
            auto& position = positions.at(hit.seat);
            if (!hit.at_night || !position) {
                if (hit.at_night) position = result.size();
                result.push_back(hit);
                continue;
            }
            auto& first = result[*position];
            if (first.is_knife() && !hit.is_knife()) {
                const auto order = first.reserved_order;
                first = hit;
                first.reserved_order = order;
            }
        }
        return result;
    }

    void DeathRules::sort_night_hits(std::vector<DeathSource>& hits) const {
        const auto priority = [&](const DeathSource& hit) {
            const auto slot = hit.skill == SkillId::awakened_attack ? DeathCause::awakened_attack : hit.cause;
            const auto rank = g.rule_index_.deaths[slot];
            const bool later_inspection = hit.cause == DeathCause::inspection && hit.skill != SkillId::wolf_witch_inspection;
            return std::tuple{rank, later_inspection, hit.actor, hit.seat};
        };
        std::ranges::stable_sort(hits, {}, priority);
    }

    bool DeathRules::can_replace(const Link& link) const {
        const auto& owner = g.player(link.actor);
        return owner.in_play() && !owner.death_skills_disabled && !link.instance->effect_spent && g.player(link.targets.seats[0]).in_play();
    }

    std::optional<DeathSource> DeathRules::transfer(const DeathSource& hit, const Link& link) const {
        const auto transferred = hit.transferred_to(link.targets.seats[0]);
        if (g.night_.dawn_protections[transferred.seat].prevents(transferred)) return {};
        return transferred;
    }

    std::optional<DeathSource> DeathRules::redirect(DeathSource hit, std::vector<Link>& spent) const {
        const auto& links = g.night_.dawn_replacements;
        // Finish this hit before the next one can consume a substitute further down the chain.
        for (std::size_t i = 0; i <= links.size(); ++i) {
            const auto next = std::ranges::find_if(links, [&](const auto& link) {
                return link.actor == hit.seat && can_replace(link) && std::ranges::find(spent, link.instance, &Link::instance) == spent.end();
            });
            if (next == links.end()) return hit;
            spent.push_back(*next);
            auto redirected = transfer(hit, *next);
            if (!redirected) return {};
            hit = *redirected;
        }
        throw RuleFailure{FailureKind::progression};
    }

    NightProtection DeathRules::protection(SeatId seat) const {
        NightProtection result;
        result.immune = !g.night_.suppressed.contains(seat) && g.has_ability(seat, SkillId::retaliate);
        result.stops_poison = g.has_ability(seat, SkillId::hunt);
        bool guarded = false, saved = false;
        for (const auto& protection : g.night_.protections) {
            if (protection.target != seat || g.player(protection.actor).availability == Availability::removed) continue;
            if (protection.kind == Defense::shelter) result.immune = true;
            if (protection.kind == Defense::awakened_guard) result.awakened_guard = true;
            if (protection.kind == Defense::dream || protection.kind == Defense::awakened_dream) result.dreams.push_back(protection);
            if (protection.kind == Defense::guard) {
                guarded = true;
                if (protection.enhanced) result.stops_poison = true;
            }
            if (protection.kind == Defense::antidote) saved = true;
        }
        result.stops_knife = (g.night_.knife_immune.contains(seat) && g.has_ability(seat, SkillId::cursed_fox_survival)) || (guarded != saved) ||
                             (guarded && saved && g.definition_.game_template.rules.simultaneous_guard_save == GuardSavePolicy::survive);
        return result;
    }
    DawnPlan DeathRules::dawn_plan() const {
        DawnPlan plan{g.death_batch_.pending, {}, {}};
        const auto first_hit = [&](SeatId seat) {
            if (!g.player(seat).in_play() || g.player(seat).delayed_until_day) return plan.hits.end();
            return std::ranges::find_if(plan.hits, [seat](const DeathSource& hit) {
                return hit.seat == seat && hit.at_night && !hit.bypass_protection;
            });
        };
        for (const auto& shield : g.night_.secret_bodies) {
            if (!shield.body || shield.body->remaining_uses == 0 ||
                std::ranges::find(plan.spent_shields, shield.body) != plan.spent_shields.end()) continue;
            auto hit = first_hit(shield.target);
            if (hit == plan.hits.end()) hit = first_hit(shield.actor);
            if (hit == plan.hits.end()) continue;
            plan.hits.erase(hit);
            plan.spent_shields.push_back(shield.body);
            if (shield.immunity) plan.spent_shields.push_back(shield.immunity);
        }
        auto incoming = std::move(plan.hits);
        plan.hits.clear();
        for (const auto& hit : incoming) {
            if (!hit.at_night)
                plan.hits.push_back(hit);
            else if (auto redirected = redirect(hit, plan.spent_substitutes))
                plan.hits.push_back(*redirected);
        }
        return plan;
    }
    std::shared_ptr<SkillState> DeathRules::replacement_skill(const Link& link, const DeathPreview* preview) const {
        const auto skill = link.instance;
        const auto target = link.targets.seats[0];
        if (!skill || skill->effect_spent || g.player(link.actor).death_skills_disabled) return {};
        if (preview) {
            if (!g.election_eligible(target) || preview->eliminated.contains(target) ||
                std::ranges::find(preview->spent, skill) != preview->spent.end()) return {};
        } else if (!g.alive(target))
            return {};
        return skill;
    }
    Prevention DeathRules::prevention_for(const DeathSource& death, const DeathPreview* preview) const {
        if (!rule(death.cause).preventable) return {};
        // Dawn can be committed during speech. Only genuinely daytime damage sees a new daytime guard.
        if (!death.at_night && g.day_protected(death.seat)) return {PreventionKind::blocked, {}, nullptr};
        const auto& victim = g.player(death.seat);
        if ((victim.delayed_until_day && victim.life == LifeState::delayed_elimination) ||
            (preview && preview->delayed.contains(death.seat))) return {PreventionKind::blocked, {}, nullptr};
        // Prevention precedence differs from queue priority. A tie keeps instance order.
        std::shared_ptr<SkillState> chosen;
        for (const auto& instance : victim.skills) {
            const auto& rule = skill_definition(instance->skill_id);
            if (!rule.prevents || !rule.windows.contains(g.phase())) continue;
            if (chosen && rule.precedence <= skill_definition(chosen->skill_id).precedence) continue;
            if (!g.instance_ready(death.seat, instance, death.at_night)) continue;
            if (preview && std::ranges::find(preview->spent, instance) != preview->spent.end()) continue;
            if (rule.prevents(g, death, *instance, preview)) chosen = instance;
        }
        if (chosen) return {PreventionKind::passive, chosen, nullptr};
        if (!death.at_night)
            for (const auto& link : g.persistent_.links)
                if (link.actor == death.seat && link.kind == LinkKind::substitute && replacement_skill(link, preview))
                    return {PreventionKind::transfer, {}, &link};
        return {};
    }

    std::optional<DeathSource> DeathRules::pending_lethal_source(SeatId seat) const {
        if (g.death_batch_.pending.empty() || g.player(seat).life == LifeState::eliminated) return {};
        // Apply the same direct-source and prevention rules as dawn, with virtual resource consumption.
        // A departure itself never spends a shield, opens a death choice or announces another victim.
        auto plan = dawn_plan();
        DeathPreview preview;
        for (const auto& link : plan.spent_substitutes)
            preview.spent.push_back(link.instance);
        // Daytime attempts follow all night wounds, so their substitutes only need
        // the simulated survivors, never the provisional roster shown before rescue.
        for (auto hit : merge_direct(plan.hits)) {
            auto transfers_left = g.persistent_.links.size();
            while (g.player(hit.seat).in_play() && !preview.eliminated.contains(hit.seat)) {
                const auto decision = prevention_for(hit, &preview);
                if (decision.kind == PreventionKind::blocked) break;
                if (decision.passive) {
                    preview.spent.push_back(decision.passive);
                    if (decision.passive->skill_id == SkillId::delay_elimination && decision.passive->origin_role == RoleId::white_cat)
                        preview.delayed.remember(hit.seat);
                    break;
                }
                if (const auto* link = decision.substitute) {
                    if (!transfers_left) throw RuleFailure{FailureKind::progression};
                    --transfers_left;
                    preview.spent.push_back(link->instance);
                    hit = hit.transferred_to(link->targets.seats[0]);
                    continue;
                }
                if (hit.seat == seat) return hit;
                preview.eliminated.remember(hit.seat);
                break;
            }
        }
        return {};
    }

    bool DeathRules::awaits_earlier_death(SeatId seat, std::uint64_t order, bool include_idols) const {
        if (g.night_.dawn_committed || g.death_batch_.pending.empty()) return false;
        SeatTargets lineage;
        while (!lineage.contains(seat)) {
            lineage.remember(seat);
            const auto& owner = g.player(seat);
            if (!include_idols || owner.dealt_role != RoleId::awakened_lonely_maiden || !owner.idol) break;
            seat = *owner.idol;
        }
        const auto precedes_succession = [&](const DeathSource& hit) {
            return hit.reserved_order && *hit.reserved_order < order && lineage.contains(hit.seat);
        };
        for (const auto& hit : g.death_batch_.pending) {
            if (precedes_succession(hit)) return true;
            if (!hit.at_night || g.night_.dawn_replacements.empty()) continue;
            // Rescue or departure can change which hit spends a shield or substitute. Follow
            // possible transfers with this hit's defenses and the original reserved order.
            SeatTargets reachable;
            reachable.remember(hit.seat);
            for (std::size_t i = 0; i < reachable.count; ++i) {
                for (const auto& link : g.night_.dawn_replacements) {
                    if (link.actor != reachable.seats[i] || !can_replace(link)) continue;
                    if (const auto redirected = transfer(hit, link)) {
                        if (precedes_succession(*redirected)) return true;
                        reachable.remember(redirected->seat);
                    }
                }
            }
        }
        return false;
    }
} // namespace game_logic
