#pragma once

#include <array>
#include <string_view>
#include <vector>

#include "../game_types.hpp"

namespace game_logic {
    /**
     * @brief Role composition; skill behavior is defined separately.
     * Text must refer to immutable static storage with program lifetime.
     */
    struct RoleDefinition {
        RoleId id = RoleId::invalid;
        std::string_view key;
        std::string_view display_name;
        FactionId initial_faction = UNASSIGNED_FACTION;
        VictoryGroup victory_group = VictoryGroup::none;
        // Repeated skill IDs create separate skill-state objects for the player.
        std::vector<SkillId> initial_skills;
    };

    /** @brief Static naming metadata, not a playable role definition; views refer to literals. */
    struct RoleMetadata {
        RoleId id;
        std::string_view key;
        std::string_view display_name;
    };

    inline constexpr std::array ROLE_CATALOG{
        RoleMetadata{RoleId::villager, "villager", "平民"},
        RoleMetadata{RoleId::werewolf, "werewolf", "狼人"},
        RoleMetadata{RoleId::seer, "seer", "预言家"},
        RoleMetadata{RoleId::witch, "witch", "女巫"},
        RoleMetadata{RoleId::hunter, "hunter", "猎人"},
        RoleMetadata{RoleId::fool, "fool", "愚者"},
        RoleMetadata{RoleId::guard, "guard", "守卫"},
        RoleMetadata{RoleId::wolf_king, "wolf_king", "狼王"},
        RoleMetadata{RoleId::white_wolf_king, "white_wolf_king", "白狼王"},
        RoleMetadata{RoleId::knight, "knight", "骑士"},
        RoleMetadata{RoleId::dream_weaver, "dream_weaver", "摄梦人"},
        RoleMetadata{RoleId::gravekeeper, "gravekeeper", "守墓人"},
        RoleMetadata{RoleId::wolf_beauty, "wolf_beauty", "狼美人"},
        RoleMetadata{RoleId::nightmare, "nightmare", "噩梦之影"},
        RoleMetadata{RoleId::gargoyle, "gargoyle", "石像鬼"},
        RoleMetadata{RoleId::dark_knight, "dark_knight", "恶夜骑士"},
        RoleMetadata{RoleId::red_moon_apostle, "red_moon_apostle", "赤月使徒"},
        RoleMetadata{RoleId::demon_hunter, "demon_hunter", "猎魔人"},
        RoleMetadata{RoleId::pure_white_maiden, "pure_white_maiden", "纯白之女"},
        RoleMetadata{RoleId::wolf_witch, "wolf_witch", "狼巫"},
        RoleMetadata{RoleId::order_prince, "order_prince", "定序王子"},
        RoleMetadata{RoleId::time_wolf_consort, "time_wolf_consort", "蚀时狼妃"},
        RoleMetadata{RoleId::alchemist, "alchemist", "炼金魔女"},
        RoleMetadata{RoleId::raven_claw_wolf, "raven_claw_wolf", "狼鸦之爪"},
        RoleMetadata{RoleId::day_scholar, "day_scholar", "白昼学者"},
        RoleMetadata{RoleId::night_mentor, "night_mentor", "寂夜导师"},
        RoleMetadata{RoleId::light_count, "light_count", "流光伯爵"},
        RoleMetadata{RoleId::sun_devouring_maid, "sun_devouring_maid", "蚀日侍女"},
        RoleMetadata{RoleId::magician, "magician", "魔术师"},
        RoleMetadata{RoleId::miracle_merchant, "miracle_merchant", "奇迹商人"},
        RoleMetadata{RoleId::lonely_maiden, "lonely_maiden", "孤独少女"},
        RoleMetadata{RoleId::mirror_maiden, "mirror_maiden", "魔镜少女"},
        RoleMetadata{RoleId::awakened_hidden_wolf, "awakened_hidden_wolf", "觉醒隐狼"},
        RoleMetadata{RoleId::awakened_fool, "awakened_fool", "觉醒愚者"},
        RoleMetadata{RoleId::night_noble, "night_noble", "夜之贵族"},
        RoleMetadata{RoleId::awakened_seer, "awakened_seer", "觉醒预言家"},
        RoleMetadata{RoleId::scent_phantom, "scent_phantom", "寻香魅影"},
        RoleMetadata{RoleId::awakened_wolf_king, "awakened_wolf_king", "觉醒狼王"},
        RoleMetadata{RoleId::awakened_witch, "awakened_witch", "觉醒女巫"},
        RoleMetadata{RoleId::awakened_hunter, "awakened_hunter", "觉醒猎人"},
        RoleMetadata{RoleId::awakened_wolf_beauty, "awakened_wolf_beauty", "觉醒狼美人"},
        RoleMetadata{RoleId::alpaca, "alpaca", "羊驼"},
        RoleMetadata{RoleId::white_cat, "white_cat", "白猫"},
        RoleMetadata{RoleId::pufferfish, "pufferfish", "河豚"},
        RoleMetadata{RoleId::bear, "bear", "熊"},
        RoleMetadata{RoleId::fox, "fox", "子狐"},
        RoleMetadata{RoleId::cursed_fox, "cursed_fox", "咒狐"},
        RoleMetadata{RoleId::hidden_wolf, "hidden_wolf", "隐狼"},
        RoleMetadata{RoleId::awakened_lonely_maiden, "awakened_lonely_maiden", "觉醒孤独少女"},
        RoleMetadata{RoleId::crow, "crow", "乌鸦"}
    };
    /** @brief Build independent definitions for the all implemented cards. @return Basic role compositions; allocation failure propagates to the definition factory. */
    std::vector<RoleDefinition> make_roles();
    /** @brief Skills offered by a merchant's gift. */
    inline constexpr std::array MERCHANT_GIFTS{SkillId::inspect_alignment, SkillId::poison, SkillId::protect};
    /** @brief Determine the abilities acquired when mimicking a dealt role.
     * @param role Frozen role definition for the copied card.
     * @return Skill IDs in acquisition order. */
    std::vector<SkillId> copied_skills(const RoleDefinition& role);
} // namespace game_logic
