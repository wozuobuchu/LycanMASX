#pragma once

#include <cstdint>
#include <vector>

#include "roles/role.hpp"
#include "rules/rule_definition.hpp"
#include "templates/template_ids.hpp"

namespace game_logic {
    /** @brief Identifies a template family and its explicit player-count variant. */
    struct TemplateKey {
        TemplateId id = TemplateId::invalid;
        std::uint16_t variant = 0;
    };

    /** @brief Number of copies of a role, including repeated deity or special-wolf cards. */
    struct RoleCount {
        RoleId role_id = RoleId::invalid;
        std::uint8_t count = 0;
    };

    /** @brief Match configuration. The player count excludes spectators. */
    struct GameTemplate {
        std::uint8_t player_count = 0;
        std::vector<RoleCount> deck;
        RuleDefinition rules;
    };

    /** @brief Definitions to validate and freeze before a match. */
    struct GameDefinition {
        GameTemplate game_template;
        std::vector<FactionDefinition> factions;
    };
} // namespace game_logic
