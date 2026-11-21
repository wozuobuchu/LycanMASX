#pragma once
#include <nlohmann/json.hpp>

namespace game_logic {
    /** @brief Read the public role and preset directory. @return Immutable server-owned catalogue. */
    const nlohmann::json& template_catalog();
    /** @brief Read canonical complete preset documents indexed by key. @return Immutable configurations. */
    const nlohmann::json& preset_configurations();
} // namespace game_logic
