#pragma once

#include "../GAME_LOGIC/game_basics.hpp"
#include <optional>
#include <string_view>

namespace game_def {
    using game_logic::Choice;
    struct ChoiceKey {
        Choice choice;
        std::string_view key;
        bool direction;
    };
    inline constexpr ChoiceKey CHOICES[]{
        {Choice::accept, "accept", false},
        {Choice::reject, "reject", false},
        {Choice::clockwise, "clockwise", true},
        {Choice::counterclockwise, "counterclockwise", true},
    };
    /** @brief Parse a decision choice or a direction-only field. @return Empty for an invalid spelling or domain. */
    constexpr std::optional<Choice> parse_choice(std::string_view key, bool direction_only = false) noexcept {
        for (const auto& row : CHOICES)
            if (row.key == key && (!direction_only || row.direction)) return row.choice;
        return {};
    }
    /** @brief Encode a permitted decision choice. @return Empty for a non-wire choice. */
    constexpr std::string_view choice_name(Choice choice) noexcept {
        for (const auto& row : CHOICES)
            if (row.choice == choice) return row.key;
        return {};
    }
} // namespace game_def
