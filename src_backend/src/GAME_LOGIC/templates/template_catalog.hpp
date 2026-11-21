#pragma once

#include <array>
#include <string_view>

#include "../game_template.hpp"

namespace game_logic {
    /** @brief Built-in family metadata; executable recipes are validated by make_definition. */
    struct TemplateMetadata {
        TemplateId id;
        std::string_view key;
        std::string_view display_name;
    };

    inline constexpr std::array TEMPLATE_CATALOG{
        TemplateMetadata{TemplateId::standard, "standard", "标准场"},
        TemplateMetadata{TemplateId::wolf_king_guard, "wolf_king_guard", "狼王守卫"},
        TemplateMetadata{TemplateId::white_wolf_king_guard, "white_wolf_king_guard", "白狼王守卫"},
        TemplateMetadata{TemplateId::wolf_king_dream_weaver, "wolf_king_dream_weaver", "狼王摄梦人"},
        TemplateMetadata{TemplateId::wolf_beauty_knight, "wolf_beauty_knight", "狼美人骑士"},
        TemplateMetadata{TemplateId::gargoyle_gravekeeper, "gargoyle_gravekeeper", "石像鬼守墓人"},
        TemplateMetadata{TemplateId::dark_knight, "dark_knight", "恶夜骑士"},
        TemplateMetadata{TemplateId::red_moon_demon_hunter, "red_moon_demon_hunter", "赤月猎魔人"},
        TemplateMetadata{TemplateId::nightmare, "nightmare", "噩梦之影"},
        TemplateMetadata{TemplateId::pure_white_night, "pure_white_night", "纯白夜影"},
        TemplateMetadata{TemplateId::eternal_order, "eternal_order", "永序之轮"},
        TemplateMetadata{TemplateId::mist_raven, "mist_raven", "迷雾鸦影"},
        TemplateMetadata{TemplateId::time_wave, "time_wave", "时波之乱"},
        TemplateMetadata{TemplateId::chasing_sunlight, "chasing_sunlight", "猎日逐光"},
        TemplateMetadata{TemplateId::magician, "magician", "魔术师板子"},
        TemplateMetadata{TemplateId::miracle_merchant, "miracle_merchant", "奇迹商人"},
        TemplateMetadata{TemplateId::lonely_maiden, "lonely_maiden", "孤独少女"},
        TemplateMetadata{TemplateId::mirror_mystery, "mirror_mystery", "镜隐迷踪"},
        TemplateMetadata{TemplateId::awakening_night, "awakening_night", "觉醒之夜"},
        TemplateMetadata{TemplateId::scent_fate, "scent_fate", "寻香识命"},
        TemplateMetadata{TemplateId::awakened_wolf_king, "awakened_wolf_king", "觉醒狼王"},
        TemplateMetadata{TemplateId::awakened_witch, "awakened_witch", "觉醒女巫"},
        TemplateMetadata{TemplateId::night_stars, "night_stars", "暗夜星辰"},
        TemplateMetadata{TemplateId::animal_dream, "animal_dream", "动物梦境"},
        TemplateMetadata{TemplateId::cloud_investigation, "cloud_investigation", "云端探查"},
        TemplateMetadata{TemplateId::salon_night, "salon_night", "沙龙之夜"},
        TemplateMetadata{TemplateId::six_player_open, "six_player_open", "6人明牌场"}
    };

    // Immutable deck recipes; the factory attaches the concrete rules and shared skill table.
    inline constexpr std::array SIX_PLAYER_OPEN_DECK{
        RoleCount{RoleId::werewolf, 2}, RoleCount{RoleId::villager, 2},
        RoleCount{RoleId::seer, 1}, RoleCount{RoleId::hunter, 1}
    };
    inline constexpr std::array STANDARD_12_DECK{
        RoleCount{RoleId::werewolf, 4}, RoleCount{RoleId::villager, 4},
        RoleCount{RoleId::seer, 1}, RoleCount{RoleId::witch, 1},
        RoleCount{RoleId::hunter, 1}, RoleCount{RoleId::fool, 1}
    };
    inline constexpr std::array WOLF_KING_GUARD_12_DECK{
        RoleCount{RoleId::werewolf, 3}, RoleCount{RoleId::wolf_king, 1},
        RoleCount{RoleId::villager, 4}, RoleCount{RoleId::seer, 1},
        RoleCount{RoleId::witch, 1}, RoleCount{RoleId::hunter, 1}, RoleCount{RoleId::guard, 1}
    };
    inline constexpr std::array WHITE_WOLF_KING_GUARD_12_DECK{
        RoleCount{RoleId::werewolf, 3}, RoleCount{RoleId::white_wolf_king, 1},
        RoleCount{RoleId::villager, 4}, RoleCount{RoleId::seer, 1},
        RoleCount{RoleId::witch, 1}, RoleCount{RoleId::hunter, 1}, RoleCount{RoleId::guard, 1}
    };
    /** @brief Build a supported immutable match definition. @param key Exact family and player count. @return Definition, or null for unsupported configuration/allocation failure. */
    std::optional<GameDefinition> make_definition(TemplateKey key) noexcept;
    /** @brief Derive the fixed night schedule and victory capabilities. @param game_template Configured deck. @param roles Registered role definitions. */
    void derive_windows(GameTemplate& game_template, const std::vector<RoleDefinition>& roles);
    /** @brief Validate a trusted definition before use. @param definition Server configuration. @return None on success; invalid_template or unsupported_rule otherwise. */
    CommandError validate_definition(const GameDefinition& definition) noexcept;
} // namespace game_logic
