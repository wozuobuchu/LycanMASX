#pragma once

#include "../game_types.hpp"

namespace game_logic {
    // A direct consecutive dream and a follow share a cause, but only the follow can veto a gun.
    enum class DamageKind { direct,
                            follow,
                            transfer };

    /** @brief An independent source retained through rescue. The order travels with a redirected hit. */
    struct DeathSource {
        SeatId seat{};
        DeathCause cause = DeathCause::none;
        bool at_night = false;
        std::optional<SeatId> actor{};
        SkillId skill = SkillId::invalid;
        DamageKind kind = DamageKind::direct;
        bool bypass_protection = false;
        DeathCause original_cause = DeathCause::none;
        std::optional<std::uint64_t> reserved_order{};
        std::uint64_t source_instance{}; // Zero for damage without an instance-specific defense exception.

        /** @brief Transfer a wound without changing priority or piercing. @param target Substitute. @return Incoming wound at the new seat. */
        constexpr DeathSource transferred_to(SeatId target) const noexcept {
            auto hit = *this;
            hit.seat = target;
            hit.kind = DamageKind::transfer;
            if (cause != DeathCause::replacement) hit.original_cause = cause;
            hit.cause = DeathCause::replacement;
            return hit;
        }

        /** @brief Check the victim's death policy. @return True only for the induced actor's own explosion. */
        constexpr bool induced_self_destruction() const noexcept { return cause == DeathCause::self_destruct && skill == SkillId::induce_explosion; }
        /** @brief Identify a rescue target. @return True only for the original pack attack. */
        bool team_attack() const { return cause == DeathCause::wolf_attack && is_team_vote(skill); }
        /** @brief Identify the main cause. @return True for ordinary and piercing knives. */
        constexpr bool is_knife() const noexcept { return cause == DeathCause::wolf_attack || cause == DeathCause::awakened_attack; }
        /** @brief Check suppression. @return True for actual night follows, including a dream follow. */
        constexpr bool is_night_follow() const noexcept { return at_night && kind == DamageKind::follow; }
    };

    struct DeathRecord {
        DeathSource death;
        std::uint64_t order{}; // Unique position among actual deaths. Cancelled sources have no position.
        bool suppress_gun = false;
        bool induced_last_words = false; // A lethal daytime strike can coincide with an earlier, unpublished night death.
    };
} // namespace game_logic
