#pragma once

#include <algorithm>
#include <array>
#include <bitset>
#include <deque>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <utility>
#include <vector>

#include "../game_types.hpp"

namespace game_logic {
    /** @brief One independent cause of a possible elimination, retained through rescue and selection. */
    struct DeathSource {
        SeatId seat{};
        DeathCause cause = DeathCause::none;
        bool at_night = false;
        bool last_words = false;
        std::optional<SeatId> actor{};
        SkillId skill = SkillId::invalid;
        std::optional<std::uint64_t> reserved_order{};
        bool team_attack = false;
        bool bypass_protection = false;
        DeathCause original_cause = DeathCause::none;

        /** @brief Identify a knife for simultaneous main-cause selection. @return True for either knife cause. */
        constexpr bool is_knife() const noexcept {
            return cause == DeathCause::wolf_attack || cause == DeathCause::awakened_attack;
        }
        /** @brief Identify a night follow that vetoes a coincident ordinary gun. @return True for dream, charm or fate at night. */
        constexpr bool is_night_follow() const noexcept {
            return at_night && (cause == DeathCause::charm || cause == DeathCause::linked_fate || cause == DeathCause::dream);
        }
        /** @brief Check the main cause's ordinary shooting entitlement. @return True for causes admitting guns before suppression. */
        constexpr bool allows_gun() const noexcept {
            return is_knife() || cause == DeathCause::exile || cause == DeathCause::shot ||
                   cause == DeathCause::self_destruct_attack || cause == DeathCause::patrol;
        }
    };

    struct DeathRecord {
        DeathSource death; // Effective main cause, including a late same-night follow.
        std::uint64_t order = 0; // Actual registration order for victory, independent of a later change of cause.
    };

    // A reserved dawn hit can precede a public death while an alchemist can still cancel it.
    struct OrderedDeathEffect {
        DeathSource death;
        std::optional<SeatId> heir; // Set for succession; empty for the actual elimination.
        bool links_settled = false;
    };

    /** @brief Worker-owned pending sources, actual deaths and post-death obligations for one batch. */
    struct DeathBatch {
        std::vector<DeathSource> pending;
        std::vector<OrderedDeathEffect> deferred_effects;
        std::deque<DeathSource> follows;
        std::vector<DeathRecord> records;
        std::deque<std::pair<SeatId, std::weak_ptr<SkillState>>> death_choices;
        std::deque<SeatId> badges;
        std::deque<SeatId> last_words;
        std::array<VictoryGroup, MAX_PLAYERS> starting_groups{};
        std::array<FactionId, MAX_PLAYERS> starting_factions{};
        std::bitset<MAX_PLAYERS> starting_alive;
        bool active = false;
        bool judged = false;

        /**
         * @brief Select one direct night cause per seat and retain all independent daytime hits in rule order.
         * @param sources Effective hits in reserved order after rescue and replacement.
         * @return Owned candidates. Non-knife night hits outrank knives; ties retain their first rule position.
         */
        static std::vector<DeathSource> direct_candidates(std::span<const DeathSource> sources) {
            std::array<const DeathSource*, MAX_PLAYERS> selected{};
            for (const auto& hit : sources) {
                if (!hit.at_night) continue;
                auto& first = selected.at(hit.seat);
                if (!first || (first->is_knife() && !hit.is_knife())) first = &hit;
            }
            std::vector<DeathSource> candidates;
            for (const auto& hit : sources)
                if (!hit.at_night || selected.at(hit.seat) == &hit) candidates.push_back(hit);
            return candidates;
        }

        /** @brief Release data from a completed or aborted batch without allocating. */
        void clear() noexcept {
            active = judged = false;
            pending.clear();
            deferred_effects.clear();
            follows.clear();
            records.clear();
            death_choices.clear();
            badges.clear();
            last_words.clear();
            starting_alive = {};
        }
    };
} // namespace game_logic
