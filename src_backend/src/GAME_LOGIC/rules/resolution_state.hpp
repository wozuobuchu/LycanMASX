#pragma once

#include <cstdint>
#include <memory>
#include <queue>
#include <vector>

#include "../skills/skill_definition.hpp"

namespace game_logic {

    /** @brief Current-stage work item; its invocation owns only a weak handle to the skill instance. */
    struct PendingSkill {
        std::shared_ptr<const SkillInvocation> invocation;
        // Snapshot from the registered definition; higher values resolve first.
        SkillPriority priority = 0;
        // Smaller values break ties first; assigned by rule order, never network arrival order.
        std::uint64_t order = 0;
        SeatId actor{};
    };

    /** @brief Order one settlement stage by descending priority and ascending rule-assigned order. */
    struct PendingSkillLater {
        /** @brief Compare queue entries. @param left First entry. @param right Second entry. @return True when left must run later. */
        constexpr bool operator()(const PendingSkill& left, const PendingSkill& right) const noexcept {
            if (left.priority != right.priority) return left.priority < right.priority;
            return left.actor != right.actor ? left.actor > right.actor : left.order > right.order;
        }
    };

    /** @brief Outstanding player choices for the active window. */
    struct PendingDecision {
        DecisionId id{};
        SeatTargets actors;
    };

    /** @brief Working data for the current settlement only; processed invocations are not retained as logs. */
    struct ResolutionState {
        std::priority_queue<PendingSkill, std::vector<PendingSkill>, PendingSkillLater> pending_skills;
        std::vector<PendingDecision> decisions;
    };
} // namespace game_logic
