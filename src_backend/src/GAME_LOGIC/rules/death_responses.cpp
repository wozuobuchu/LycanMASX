#include "../game.hpp"
#include "death_resolver.hpp"

#include <algorithm>

namespace game_logic {
    void DeathBatch::order_deaths() {
        // Only newly appended deaths have order zero. An unchanged batch can span many windows.
        if (confirmed.empty() || records.at(confirmed.back()).value().order != 0) return;
        // An earlier simulated slot can also be occupied after a substitute leaves.
        // Stable ordering gives the already confirmed departure precedence on that tie.
        std::ranges::stable_sort(confirmed, {}, [&](SeatId seat) { return death_of(seat).reserved_order; });
        std::uint64_t order = 0;
        for (std::size_t i = 0; i < before.count; ++i)
            if (!before.seats[i].alive) ++order;
        for (auto seat : confirmed)
            records[seat]->order = ++order;
    }

    bool DeathBatch::pending_response(SeatId seat) const {
        if (records.at(seat) && !scheduled.test(seat)) return true;
        return std::ranges::any_of(death_choices, [seat](const auto& choice) { return choice.first == seat; }) ||
               std::ranges::find(badges, seat) != badges.end() || std::ranges::find(last_words, seat) != last_words.end();
    }

    bool Game::finished_elimination(SeatId seat) const {
        if (player(seat).life != LifeState::eliminated) return false;
        if (status() != GameStatus::running) return true;
        // The current response has already left the queue.
        if (window_.choice_actor == seat && (phase() == Phase::death_skill || phase() == Phase::badge_transfer || phase() == Phase::last_words)) return false;
        return !death_batch_.pending_response(seat);
    }

    void DeathResolver::schedule_skills(const DeathRecord& record) {
        const auto seat = record.death.seat;
        const auto& owner = g.player(seat);
        if (owner.death_skills_disabled) return;
        const auto start = batch.death_choices.size();
        for (const auto& skill : owner.skills) {
            if (DeathRules::offers(record, skill->skill_id))
                batch.death_choices.emplace_back(seat, skill);
        }
        const auto priority = [&](const auto& entry) {
            const auto skill = entry.second.lock();
            return std::pair{-static_cast<std::int64_t>(skill_definition(skill->skill_id).priority), skill->instance_id};
        };
        std::ranges::sort(batch.death_choices.begin() + static_cast<std::ptrdiff_t>(start), batch.death_choices.end(), {}, priority);
    }

    void DeathResolver::schedule_responses() {
        batch.order_deaths();
        for (auto seat : batch.confirmed) {
            if (batch.scheduled.test(seat)) continue;
            batch.scheduled.set(seat);
            const auto& record = *batch.records[seat];
            if (g.player(seat).availability == Availability::removed) continue;
            schedule_skills(record);
            if (g.state_.sheriff.holder == seat) batch.badges.push_back(seat);
            if (record.induced_last_words || batch.induced_exploder == seat || DeathRules::last_words(record.death, g.state_.phase.night)) batch.last_words.push_back(seat);
        }
    }

    bool DeathResolver::should_resume_speech() const {
        // A protected explosion cannot commit the unpublished night in the middle of an election.
        return (g.night_.deferred_dawn || (g.election_.pending && !g.night_.dawn_committed)) &&
               g.resolution_.continuation == Continuation::resume_speech;
    }

    void DeathResolver::settle_pending() {
        drain_follows();
        if (g.status() != GameStatus::running || should_resume_speech()) return;
        if (g.resolution_.continuation == Continuation::night) {
            expire_day_delays();
            drain_follows();
            if (g.status() != GameStatus::running) return;
        }
        if (!batch.pending.empty() || !batch.deferred.empty()) throw RuleFailure{FailureKind::invalid_state};
        schedule_responses();
    }

    bool DeathResolver::offer_death_skill() {
        while (!batch.death_choices.empty()) {
            const auto [seat, weak] = batch.death_choices.front();
            batch.death_choices.pop_front();
            const auto skill = weak.lock();
            const auto& owner = g.player(seat);
            if (owner.availability == Availability::removed || owner.death_skills_disabled || !g.owns_skill(seat, skill)) continue;
            if (!g.instance_ready(seat, skill, batch.death_of(seat).at_night, g.window() + 1) || g.living().empty()) continue;
            g.open_choice(Phase::death_skill, seat, skill);
            return true;
        }
        return false;
    }

    bool DeathResolver::resolve_victory() {
        if (batch.judged) return false;
        if (g.night_.conversion_victory_pending && !g.night_.dawn_committed) return false;
        batch.order_deaths();
        std::array<DeathRecord, MAX_PLAYERS> deaths{};
        std::size_t count = 0;
        for (auto seat : batch.confirmed)
            deaths[count++] = *batch.records[seat];
        batch.judged = true;
        const auto timing = g.night_.conversion_victory_pending ? VictoryTiming::after_conversion : VictoryTiming::each_death;
        auto result = judge_victory(g.victory_rules_, batch.before, std::span{deaths}.first(count), timing);
        g.night_.conversion_victory_pending = false;
        if (!result) return false;
        for (const auto& [seat, id] : g.seats_)
            g.player(seat).winning_faction = result->personal_factions[seat];
        g.finish({EndReason::victory, {result->winner}, std::move(result->winners), result->decisive_death_order});
        return true;
    }

    bool DeathResolver::offer_badge() {
        while (!batch.badges.empty()) {
            const auto seat = batch.badges.front();
            batch.badges.pop_front();
            if (g.player(seat).availability == Availability::removed || g.state_.sheriff.holder != seat) continue;
            g.open_choice(Phase::badge_transfer, seat);
            return true;
        }
        return false;
    }

    bool DeathResolver::offer_last_words() {
        while (!batch.last_words.empty()) {
            const auto seat = batch.last_words.front();
            batch.last_words.pop_front();
            if (g.player(seat).availability == Availability::removed) continue;
            g.open_choice(Phase::last_words, seat);
            return true;
        }
        return false;
    }
} // namespace game_logic
