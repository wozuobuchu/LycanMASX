#pragma once

#include <array>
#include <string_view>

#include "../game_template.hpp"

namespace game_logic {
    /** @brief Built-in family metadata; executable recipes are validated by make_definition. */
    struct TemplateMetadata {
        TemplateId id;
        std::string_view key;
        std::uint8_t player_count;
        bool sheriff_enabled;
        BadgeExplosionPolicy sheriff_badge_explosion;
        FixedList<RoleCount, MAX_PLAYERS> deck;
        VictoryMode victory = VictoryMode::eliminate_wolves_or_good_group;
        bool reveal_eliminated = false;
        bool first_night_actions = true;
        SelfSavePolicy witch_self_save = SelfSavePolicy::forbidden;
    };

    inline constexpr std::array TEMPLATE_CATALOG{
        TemplateMetadata{
            .id = TemplateId::standard,
            .key = "standard",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 4}, {RoleId::villager, 4}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::fool, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::wolf_king_guard,
            .key = "wolf_king_guard",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::wolf_king, 1}, {RoleId::villager, 4}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::white_wolf_king_guard,
            .key = "white_wolf_king_guard",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::white_wolf_king, 1}, {RoleId::villager, 4}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::wolf_king_dream_weaver,
            .key = "wolf_king_dream_weaver",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::dream_weaver, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::wolf_beauty_knight,
            .key = "wolf_beauty_knight",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::knight, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::gargoyle_gravekeeper,
            .key = "gargoyle_gravekeeper",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::gargoyle, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::gravekeeper, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::dark_knight,
            .key = "dark_knight",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::dark_knight, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::red_moon_demon_hunter,
            .key = "red_moon_demon_hunter",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::red_moon_apostle, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::demon_hunter, 1}, {RoleId::fool, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::nightmare,
            .key = "nightmare",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::nightmare, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::dream_weaver, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::pure_white_night,
            .key = "pure_white_night",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_witch, 1}, {RoleId::pure_white_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::eternal_order,
            .key = "eternal_order",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::time_wolf_consort, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::order_prince, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::mist_raven,
            .key = "mist_raven",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::raven_claw_wolf, 1}, {RoleId::seer, 1}, {RoleId::fool, 1}, {RoleId::dream_weaver, 1}, {RoleId::alchemist, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::time_wave,
            .key = "time_wave",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::night_mentor, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::day_scholar, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::chasing_sunlight,
            .key = "chasing_sunlight",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::sun_devouring_maid, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::light_count, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::magician,
            .key = "magician",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::magician, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::miracle_merchant,
            .key = "miracle_merchant",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::miracle_merchant, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::lonely_maiden,
            .key = "lonely_maiden",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 4}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}, {RoleId::lonely_maiden, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::mirror_mystery,
            .key = "mirror_mystery",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_hidden_wolf, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::awakening_night,
            .key = "awakening_night",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::night_noble, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::demon_hunter, 1}, {RoleId::awakened_fool, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::scent_fate,
            .key = "scent_fate",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::scent_phantom, 1}, {RoleId::awakened_seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::awakened_wolf_king,
            .key = "awakened_wolf_king",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::miracle_merchant, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::awakened_witch,
            .key = "awakened_witch",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_king, 1}, {RoleId::seer, 1}, {RoleId::awakened_witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::night_stars,
            .key = "night_stars",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::awakened_hunter, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::animal_dream,
            .key = "animal_dream",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::wolf_beauty, 1}, {RoleId::alpaca, 4}, {RoleId::white_cat, 1}, {RoleId::pufferfish, 1}, {RoleId::bear, 1}, {RoleId::fox, 1}},
            .victory = VictoryMode::eliminate_wolves_or_good_group,
            .reveal_eliminated = false,
            .first_night_actions = false,
        },
        TemplateMetadata{
            .id = TemplateId::cloud_investigation,
            .key = "cloud_investigation",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::awakened_hidden_wolf, 1}, {RoleId::hidden_wolf, 1}, {RoleId::wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::awakened_seer, 1}, {RoleId::pure_white_maiden, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::gravekeeper, 1}, {RoleId::lonely_maiden, 1}, {RoleId::cursed_fox, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::salon_night,
            .key = "salon_night",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 1}, {RoleId::awakened_wolf_beauty, 1}, {RoleId::sun_devouring_maid, 1}, {RoleId::time_wolf_consort, 1}, {RoleId::awakened_seer, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::miracle_merchant, 1}, {RoleId::dream_weaver, 1}, {RoleId::cursed_fox, 1}, {RoleId::demon_hunter, 2}},
            .victory = VictoryMode::eliminate_opposing_faction,
        },
        TemplateMetadata{
            .id = TemplateId::six_player_open,
            .key = "six_player_open",
            .player_count = 6,
            .sheriff_enabled = false,
            .sheriff_badge_explosion = BadgeExplosionPolicy::single,
            .deck = {{RoleId::werewolf, 2}, {RoleId::villager, 2}, {RoleId::seer, 1}, {RoleId::hunter, 1}},
            .victory = VictoryMode::eliminate_opposing_faction,
            .reveal_eliminated = true,
        },
        TemplateMetadata{
            .id = TemplateId::awakened_lonely_maiden,
            .key = "awakened_lonely_maiden",
            .player_count = 10,
            .sheriff_enabled = false,
            .sheriff_badge_explosion = BadgeExplosionPolicy::single,
            .deck = {{RoleId::werewolf, 3}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::awakened_lonely_maiden, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::cursed_fox_crow,
            .key = "cursed_fox_crow",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::single,
            .deck = {{RoleId::werewolf, 2}, {RoleId::wolf_king, 1}, {RoleId::villager, 4}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::crow, 1}, {RoleId::cursed_fox, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::ten_knight_white_wolf_king,
            .key = "ten_knight_white_wolf_king",
            .player_count = 10,
            .sheriff_enabled = false,
            .sheriff_badge_explosion = BadgeExplosionPolicy::single,
            .deck = {{RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::knight, 1}, {RoleId::fool, 1}, {RoleId::villager, 3}, {RoleId::werewolf, 2}, {RoleId::white_wolf_king, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::ten_miracle_merchant,
            .key = "ten_miracle_merchant",
            .player_count = 10,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::miracle_merchant, 1}, {RoleId::villager, 4}, {RoleId::werewolf, 2}, {RoleId::wolf_king, 1}},
            .witch_self_save = SelfSavePolicy::first_night_only,
        },
        TemplateMetadata{
            .id = TemplateId::twelve_awakened_lonely_maiden,
            .key = "twelve_awakened_lonely_maiden",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 4}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::hunter, 1}, {RoleId::awakened_lonely_maiden, 1}},
        },
        TemplateMetadata{
            .id = TemplateId::moonlit_abyss,
            .key = "moonlit_abyss",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::awakened_white_wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::awakened_guard, 1}, {RoleId::villager, 4}},
        },
        TemplateMetadata{
            .id = TemplateId::awakened_knight,
            .key = "awakened_knight",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 3}, {RoleId::awakened_wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::awakened_knight, 1}, {RoleId::awakened_guard, 1}, {RoleId::villager, 4}},
        },
        TemplateMetadata{
            .id = TemplateId::awakened_dream_weaver,
            .key = "awakened_dream_weaver",
            .player_count = 12,
            .sheriff_enabled = true,
            .sheriff_badge_explosion = BadgeExplosionPolicy::double_explosion,
            .deck = {{RoleId::werewolf, 1}, {RoleId::wolf_king, 1}, {RoleId::awakened_gargoyle, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::gravekeeper, 1}, {RoleId::awakened_dream_weaver, 1}, {RoleId::villager, 4}},
        },
    };

    /** @brief Resolve a preset wire key. Unknown keys return nullopt. */
    std::optional<TemplateId> template_by_key(std::string_view key) noexcept;
    /** @brief Build a supported immutable match definition. @param key Exact family and player count. @return Definition, or null for unsupported configuration/allocation failure. */
    std::optional<GameDefinition> make_definition(TemplateKey key) noexcept;
    /** @brief Derive the fixed night schedule and victory capabilities. @param game_template Configured deck. */
    void derive_windows(GameTemplate& game_template);
    /** @brief Validate a trusted definition before use. @param definition Server configuration. @return None on success; invalid_template or unsupported_rule otherwise. */
    CommandError validate_definition(const GameDefinition& definition) noexcept;
} // namespace game_logic
