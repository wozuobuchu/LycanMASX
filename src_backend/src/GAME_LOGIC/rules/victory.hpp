#pragma once

#include <array>
#include <bitset>
#include <optional>
#include <span>
#include <vector>

#include "death_types.hpp"
#include "rule_definition.hpp"

namespace game_logic {
    struct Allegiance {
        FactionId faction{};
        VictoryGroup group{};
    };

    using VictoryGroups = std::bitset<static_cast<std::size_t>(VictoryGroup::SIZE)>;

    struct VictoryRules {
        VictoryMode mode{};
        bool fox_intercepts{};
        VictoryGroups initial_groups;
    };

    // The snapshot is indexed by frozen seat, independently of player storage order.
    struct VictorySeat {
        PlayerId id{};
        Allegiance allegiance;
        bool alive{};
        std::optional<SeatId> idol{};
        bool inherits{};
        bool converted{};
    };
    struct VictorySnapshot {
        std::array<VictorySeat, MAX_PLAYERS> seats{};
        std::size_t count{};
    };

    struct VictoryResult {
        FactionId winner{};
        std::optional<std::uint64_t> decisive_death_order;
        std::array<FactionId, MAX_PLAYERS> personal_factions{};
        std::vector<PlayerId> winners;
    };

    /** @brief Resolve succession for both live play and victory replay.
     * @param idol Allegiance immediately before the idol died. @param cause Actual death cause.
     * @return An ordinary wolf after exile, otherwise the idol's allegiance. */
    constexpr Allegiance inherited_allegiance(Allegiance idol, DeathCause cause) noexcept {
        return cause == DeathCause::exile ? Allegiance{WOLF_FACTION, VictoryGroup::werewolf} : idol;
    }

    enum class VictoryTiming { each_death,
                               after_conversion };

    /** @brief Find the first decisive prefix or resolve a pending conversion victory.
     * @param rules Frozen victory conditions. @param before Roster at batch entry.
     * @param deaths Confirmed unique eliminations in ascending death order.
     * @param timing A decisive conversion waits for every dawn death, including death skills.
     * @return Winners or empty if play continues. Throws on malformed records or allocation failure. */
    std::optional<VictoryResult> judge_victory(const VictoryRules& rules, const VictorySnapshot& before, std::span<const DeathRecord> deaths, VictoryTiming timing = VictoryTiming::each_death);
} // namespace game_logic
