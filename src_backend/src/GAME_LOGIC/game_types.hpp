#pragma once

#include "roles/role.hpp"

#include <memory>
#include <optional>
#include <string_view>
#include <variant>

namespace game_logic {
    /** @brief Internal skill request; the server resolves the weak handle, never the client. */
    struct UseSkill {
        std::weak_ptr<SkillState> skill;
        SkillId skill_id = SkillId::invalid;
        SeatTargets targets;
        // Used only when the ability requires selecting a skill to grant or acquire.
        std::optional<SkillId> selected_skill{};
        SeatTargets helpers{};
        Choice direction = Choice::none;
        std::optional<std::uint64_t> instance_id{};
    };
    /** @brief A null target is an explicit abstention, not a missing submission. */
    struct CastVote {
        std::optional<SeatId> target;
    };
    /** @brief End the actor's current speaking window. */
    struct EndSpeech {};
    /** @brief Explicitly decline an optional action in the current window. */
    struct PassAction {};
    /** @brief Join or withdraw from the current sheriff election. */
    struct SheriffCandidacy {
        bool standing = false;
    };
    /** @brief Answer a server-created decision, such as a poison collaboration request. */
    struct DecisionResponse {
        DecisionId decision_id{};
        Choice choice = Choice::none;
        SeatTargets targets;
    };

    using PlayerAction = std::variant<std::monostate, UseSkill, CastVote, EndSpeech, PassAction, SheriffCandidacy, DecisionResponse>;

    /** @brief Internal command data; the adapter supplies the actor and server arrival time. */
    struct PlayerCommand {
        GameId game_id{};
        WindowId window_id{};
        PlayerId actor{};
        // Scoped to this game and actor; zero is not an absence sentinel.
        std::uint64_t sequence = 0;
        TimePoint received_at{};
        PlayerAction action;
    };

    /** @brief Internal command outcome; not a network response or a game event. */
    struct CommandResult {
        // A default result must not imply that an unprocessed command succeeded.
        CommandError error = CommandError::invalid_command;
        bool state_changed = false;
        // An empty list refreshes the entire room after a state change.
        SeatTargets private_updates{};
    };

    /** @brief Get a stable receipt error key. @param error Internal result. @return Empty for success, otherwise a static key. */
    std::string_view command_error_name(CommandError error) noexcept;
} // namespace game_logic
