#pragma once

#include <cstdint>

namespace game_logic {
    /** @brief Sequential template family identifiers; player-count variants are separate, and SIZE is a sentinel. */
    enum class TemplateId : std::uint16_t {
        invalid,                // No template family is selected.
        standard,               // Standard seer, witch, hunter and fool family.
        wolf_king_guard,        // Wolf king and guard family.
        white_wolf_king_guard,  // White wolf king and guard family.
        wolf_king_dream_weaver, // Wolf king and dream weaver family.
        wolf_beauty_knight,     // Wolf beauty and knight family.
        gargoyle_gravekeeper,   // Gargoyle and gravekeeper family.
        dark_knight,            // Dark knight family.
        red_moon_demon_hunter,  // Red moon apostle and demon hunter family.
        nightmare,              // Nightmare and dream weaver family.
        pure_white_night,       // Pure white maiden and wolf witch family.
        eternal_order,          // Order prince and time wolf consort family.
        mist_raven,             // Alchemist and raven claw wolf family.
        time_wave,              // Day scholar and night mentor family.
        chasing_sunlight,       // Light count and sun-devouring maid family.
        magician,               // Magician family.
        miracle_merchant,       // Miracle merchant family.
        lonely_maiden,          // Lonely maiden family.
        mirror_mystery,         // Mirror maiden and awakened hidden wolf family.
        awakening_night,        // Awakened fool and night noble family.
        scent_fate,             // Awakened seer and scent phantom family.
        awakened_wolf_king,     // Awakened wolf king family.
        awakened_witch,         // Awakened witch family.
        night_stars,            // Awakened hunter and awakened wolf beauty family.
        animal_dream,           // Animal roles including alpaca, bear and fox.
        cloud_investigation,    // Multi-faction cloud investigation activity.
        salon_night,            // Salon activity including the independent cursed fox.
        six_player_open,        // Six-player open-card, no-sheriff, eliminate-all-good family.
        awakened_lonely_maiden,      // Ten-player awakened lonely maiden family.
        cursed_fox_crow,             // Cursed fox and crow family.
        ten_knight_white_wolf_king,  // Ten-player knight and white wolf king family.
        ten_miracle_merchant,        // Ten-player miracle merchant family.
        twelve_awakened_lonely_maiden, // Twelve-player awakened lonely maiden family.
        moonlit_abyss,
        awakened_knight,
        awakened_dream_weaver,
        SIZE                    // Number of entries; not a valid identifier.
    };
} // namespace game_logic
