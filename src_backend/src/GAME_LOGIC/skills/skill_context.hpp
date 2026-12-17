#pragma once

#include "../game.hpp"

namespace game_logic {
    enum class Inspection { alignment,
                            role,
                            pair };

    /** @brief Synchronous worker-local view. Queued effects retain the invocation, never this context. */
    struct SkillContext {
        Game& game;
        const SkillInvocation& action;
        FollowUp effect{};

        /** @brief Announce the selected targets and submit their deaths after this callback exits. */
        SkillResult strike(DeathCause cause);

        /** @brief Register a defense for each effective target. */
        SkillResult protect_targets(Defense kind) const;
        /** @brief Bind the effective targets until next night. Fail unless fate has two seats and other links one. */
        SkillResult bind(LinkKind kind) const;
        /** @brief Resolve private reports and target reactions. @param mode Report format. @param lethal Apply inspection damage to the inspected target. */
        SkillResult inspect(Inspection mode, bool lethal = false) const;
        /** @brief Remember an amplification or weakening for the end of its window. */
        SkillResult mark_modifier(ModifierKind kind) const;
    };
} // namespace game_logic
