#pragma once

#include <array>
#include <bitset>
#include <deque>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

#include "victory.hpp"

namespace game_logic {
    // An announced daytime death or succession can still depend on a rescuable earlier hit.
    struct DawnEffect {
        DeathSource death;
        std::optional<SeatId> heir; // Empty for elimination, set for succession.
        bool confirmed = false;
    };

    /** @brief Worker-owned facts and obligations retained until the batch finishes. */
    struct DeathBatch {
        VictorySnapshot before;
        bool active = false;
        bool judged = false;
        // A certain induced explosion keeps its public policy even if an earlier night hit wins the death order.
        std::optional<SeatId> induced_exploder;

        std::vector<DeathSource> pending;
        std::vector<DawnEffect> deferred;
        std::deque<DeathSource> follows;
        std::bitset<MAX_PLAYERS> expanded;

        // Seats own records. The index list preserves confirmation order for equal source keys.
        std::array<std::optional<DeathRecord>, MAX_PLAYERS> records{};
        std::vector<SeatId> confirmed;
        std::bitset<MAX_PLAYERS> scheduled;
        std::deque<std::pair<SeatId, std::weak_ptr<SkillState>>> death_choices;
        std::deque<SeatId> badges;
        std::deque<SeatId> last_words;

        /** @brief Read the final cause for a response. @param seat Responding seat.
         * @return The confirmed source. Throws if the seat has no record in this batch. */
        const DeathSource& death_of(SeatId seat) const { return records.at(seat).value().death; }

        /** @brief Order by first effective source and assign contiguous positions across the match. */
        void order_deaths();
        /** @brief Inspect a seat's outstanding obligations. @param seat Dealt seat. @return True before or during response scheduling. */
        bool pending_response(SeatId seat) const;
        /** @brief Release a completed or aborted batch without allocating. */
        void clear() noexcept {
            active = judged = false;
            before = {};
            induced_exploder.reset();
            pending.clear();
            deferred.clear();
            follows.clear();
            expanded.reset();
            records = {};
            confirmed.clear();
            scheduled.reset();
            death_choices.clear();
            badges.clear();
            last_words.clear();
        }
    };
} // namespace game_logic
