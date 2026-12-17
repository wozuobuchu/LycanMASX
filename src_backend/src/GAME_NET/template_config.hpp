#pragma once
#include "../GAME_LOGIC/templates/template_catalog.hpp"
#include <nlohmann/json.hpp>

namespace game_net {
    using game_logic::BadgeExplosionPolicy;
    using game_logic::GameDefinition;
    using game_logic::GameTemplate;
    using game_logic::SelfSavePolicy;
    using game_logic::TEMPLATE_CATALOG;
    inline constexpr auto SELF_SAVE = std::to_array<std::string_view>({"forbidden", "first_night_only", "allowed"});
    inline constexpr auto BADGE_EXPLOSION = std::to_array<std::string_view>({"single", "double"});
    static_assert(SELF_SAVE.size() + 1 == static_cast<std::size_t>(SelfSavePolicy::SIZE));
    static_assert(BADGE_EXPLOSION.size() + 1 == static_cast<std::size_t>(BadgeExplosionPolicy::SIZE));

    /** @brief Encode a validated template for the public configuration API. */
    nlohmann::json encode_config(const GameDefinition& definition);
    /** @brief Read the default immutable match configuration. */
    std::shared_ptr<const GameDefinition> default_definition();
    /** @brief Match a validated deck and canonical rules. Return the catalog size for a custom configuration. */
    std::size_t preset_index(const GameTemplate& game, const nlohmann::json& configuration);
    /** @brief Read the immutable arrays of role and preset keys in catalog order. */
    const nlohmann::json& template_catalog();
    using PresetConfigurations = std::array<nlohmann::json, TEMPLATE_CATALOG.size()>;
    /** @brief Read canonical preset documents in the same order as the static template catalog. */
    const PresetConfigurations& preset_configurations();
    /** @brief Validate wire configuration and derive a new definition without changing a lobby.
     * @param data Template action. @param receipt Field-level error detail. @param definition Output on success.
     * @return The first validation error or none. */
    game_logic::CommandError decode_config(const nlohmann::json& data, nlohmann::json& receipt, std::shared_ptr<const GameDefinition>& definition);
} // namespace game_net
