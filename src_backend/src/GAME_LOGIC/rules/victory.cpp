#include "victory.hpp"

#include <stdexcept>

namespace game_logic {
    namespace {
        void apply_death(std::span<VictorySeat> roster, const DeathSource& death) {
            if (death.seat >= roster.size() || !roster[death.seat].alive) throw std::logic_error("Invalid victory record");
            auto& victim = roster[death.seat];
            victim.alive = false;
            for (auto& heir : roster)
                if (heir.alive && heir.inherits && !heir.converted && heir.idol == death.seat)
                    heir.allegiance = inherited_allegiance(victim.allegiance, death.cause);
        }

        FactionId ordinary_winner(const VictoryRules& rules, std::span<const VictorySeat> roster) {
            // At most sixteen seats. Recounting also covers group changes caused by succession.
            VictoryGroups surviving;
            for (const auto& seat : roster)
                if (seat.alive) surviving.set(static_cast<std::size_t>(seat.allegiance.group));
            const auto wolves = static_cast<std::size_t>(VictoryGroup::werewolf);
            const auto villagers = static_cast<std::size_t>(VictoryGroup::villager);
            const auto deities = static_cast<std::size_t>(VictoryGroup::deity);
            if (!surviving.test(wolves)) return GOOD_FACTION;
            switch (rules.mode) {
                case VictoryMode::eliminate_opposing_faction:
                    if (!surviving.test(villagers) && !surviving.test(deities)) return WOLF_FACTION;
                    break;
                case VictoryMode::eliminate_wolves_or_good_group: {
                    const auto extinct = rules.initial_groups & ~surviving;
                    if (extinct.test(villagers) || extinct.test(deities)) return WOLF_FACTION;
                    break;
                }
                default:
                    throw std::logic_error("Unsupported victory mode");
            }
            return UNASSIGNED_FACTION;
        }

        FactionId intercept(const VictoryRules& rules, std::span<const VictorySeat> roster, FactionId winner) {
            if (rules.fox_intercepts)
                for (const auto& seat : roster)
                    if (seat.alive && seat.allegiance.faction == FOX_FACTION) return FOX_FACTION;
            return winner;
        }

        const VictorySeat& personal_target(std::span<const VictorySeat> roster, SeatId seat) {
            std::bitset<MAX_PLAYERS> seen;
            auto current = seat;
            while (!roster[current].inherits && !roster[current].converted && roster[current].idol) {
                if (seen.test(current)) return roster[seat];
                seen.set(current);
                current = *roster[current].idol;
                if (current >= roster.size()) throw std::logic_error("Invalid idol");
            }
            return roster[current];
        }

        VictoryResult personal_results(std::span<const VictorySeat> roster, FactionId winner, std::optional<std::uint64_t> order) {
            VictoryResult result;
            result.winner = winner;
            result.decisive_death_order = order;
            for (SeatId seat = 0; seat < roster.size(); ++seat) {
                const auto& target = personal_target(roster, seat);
                result.personal_factions[seat] = target.allegiance.faction;
                if (target.allegiance.faction == winner && (winner != FOX_FACTION || target.alive))
                    result.winners.push_back(roster[seat].id);
            }
            return result;
        }
    } // namespace

    std::optional<VictoryResult> judge_victory(const VictoryRules& rules, const VictorySnapshot& before, std::span<const DeathRecord> deaths, VictoryTiming timing) {
        if (before.count > MAX_PLAYERS) throw std::logic_error("Invalid victory roster");
        auto seats = before.seats;
        const std::span roster{seats.data(), before.count};
        std::uint64_t previous_order = 0;
        for (const auto& record : deaths) {
            if (record.order <= previous_order) throw std::logic_error("Unordered deaths");
            previous_order = record.order;
            apply_death(roster, record.death);
            if (timing == VictoryTiming::after_conversion) continue;
            const auto winner = ordinary_winner(rules, roster);
            if (winner != UNASSIGNED_FACTION)
                return personal_results(roster, intercept(rules, roster, winner), record.order);
        }
        if (timing == VictoryTiming::after_conversion) {
            const auto winner = ordinary_winner(rules, roster);
            if (winner != UNASSIGNED_FACTION)
                return personal_results(roster, intercept(rules, roster, winner), {});
        }
        return {};
    }
} // namespace game_logic
