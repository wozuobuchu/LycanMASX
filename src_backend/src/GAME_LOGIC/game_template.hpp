#pragma once

#include <cstdint>
#include <memory>
#include <string_view>
#include <vector>

#include "roles/role_definition.hpp"
#include "rules/rule_definition.hpp"
#include "skills/skill_registry.hpp"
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

    /** @brief Replaces parameters for a role/skill binding without changing the shared definition. */
    struct SkillOverride {
        RoleId role_id = RoleId::invalid;
        SkillId skill_id = SkillId::invalid;
        std::shared_ptr<const SkillParameters> parameters;
    };

    /**
     * @brief Match configuration; player_count excludes every spectator.
     * Text must refer to immutable static storage with program lifetime.
     */
    struct GameTemplate {
        std::string_view display_name;
        std::uint8_t player_count = 0;
        std::vector<RoleCount> deck;
        std::vector<SkillOverride> skill_overrides;
        RuleDefinition rules;
    };

    /** @brief Definitions to validate and freeze before a match; text refers to immutable static storage. */
    struct GameDefinition {
        GameTemplate game_template;
        std::vector<FactionDefinition> factions;
        std::vector<RoleDefinition> roles;
        // Shared immutable registry; null means unconfigured.
        std::shared_ptr<const SkillRegistry> skills;
    };
} // namespace game_logic
