#pragma once

#include <cstdint>

namespace game_logic {
    /** @brief Sequential role identifiers; append new cards before SIZE without reordering existing entries. */
    enum class RoleId : std::uint16_t {
        invalid,              // No role has been assigned.
        villager,             // Ordinary villager role.
        werewolf,             // Ordinary werewolf role.
        seer,                 // Seer role with alignment inspection.
        witch,                // Witch role with antidote and poison.
        hunter,               // Hunter role with an elimination-triggered shot.
        fool,                 // Fool role with exile immunity.
        guard,                // Guard role with night protection.
        wolf_king,            // Wolf king role, distinct from the white wolf king.
        white_wolf_king,      // White wolf king role with a self-destruct attack.
        knight,               // Knight role with a daytime duel.
        dream_weaver,         // Dream weaver role.
        gravekeeper,          // Gravekeeper role with information about an exiled player.
        wolf_beauty,          // Wolf beauty role with charm.
        nightmare,            // Nightmare role with fear.
        gargoyle,             // Gargoyle role with role inspection.
        dark_knight,          // Dark knight role with retaliation.
        red_moon_apostle,     // Red moon apostle role.
        demon_hunter,         // Demon hunter role with night hunting.
        pure_white_maiden,    // Pure white maiden role.
        wolf_witch,           // Wolf witch role.
        order_prince,         // Order prince role with a repeated vote.
        time_wolf_consort,    // Time wolf consort role with target redirection.
        alchemist,            // Alchemist role with mist and alchemical antidote.
        raven_claw_wolf,      // Raven claw wolf role.
        day_scholar,          // Day scholar role with amplification and weakening.
        night_mentor,         // Night mentor role with amplification and weakening.
        light_count,          // Light count role with night shelter.
        sun_devouring_maid,   // Sun-devouring maid role with acquired abilities.
        magician,             // Magician role with target exchange.
        miracle_merchant,     // Miracle merchant role with skill granting.
        lonely_maiden,        // Lonely maiden role with an allegiance choice.
        mirror_maiden,        // Mirror maiden role with role inspection.
        awakened_hidden_wolf, // Awakened hidden wolf role with skill copying.
        awakened_fool,        // Awakened fool, separate from the ordinary fool.
        night_noble,          // Night noble role with servants.
        awakened_seer,        // Awakened seer role with paired inspection.
        scent_phantom,        // Scent phantom role linking player fates.
        awakened_wolf_king,   // Awakened wolf king, separate from the ordinary wolf king.
        awakened_witch,       // Awakened witch role with collaborative poison.
        awakened_hunter,      // Awakened hunter role with patrol.
        awakened_wolf_beauty, // Awakened wolf beauty, separate from the ordinary wolf beauty.
        alpaca,               // Animal-template villager role.
        white_cat,            // White cat role with delayed elimination.
        pufferfish,           // Pufferfish role with retaliation against voters.
        bear,                 // Bear role with neighboring-wolf detection.
        fox,                  // Fox role with disruption of wolf actions.
        cursed_fox,           // Cursed fox role with independent victory rules.
        hidden_wolf,          // Hidden wolf with alignment camouflage and conditional attack.
        awakened_lonely_maiden, // Good villager who inherits a fallen idol.
        crow,                  // Good deity who secretly adds an exile vote.
        SIZE                  // Number of entries; not a valid identifier.
    };
} // namespace game_logic
