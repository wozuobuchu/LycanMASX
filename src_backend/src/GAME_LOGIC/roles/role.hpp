#pragma once

#include "../fixed_list.hpp"
#include "../game_basics.hpp"
#include "../skills/skill.hpp"

namespace game_logic {
    /** @brief Sequential role identifiers; append new cards before SIZE without reordering existing entries. */
    enum class RoleId : std::uint16_t {
        invalid,                // No role has been assigned.
        villager,               // Ordinary villager role.
        werewolf,               // Ordinary werewolf role.
        seer,                   // Seer role with alignment inspection.
        witch,                  // Witch role with antidote and poison.
        hunter,                 // Hunter role with an elimination-triggered shot.
        fool,                   // Fool role with exile immunity.
        guard,                  // Guard role with night protection.
        wolf_king,              // Wolf king role, distinct from the white wolf king.
        white_wolf_king,        // White wolf king role with a self-destruct attack.
        knight,                 // Knight role with a daytime duel.
        dream_weaver,           // Dream weaver role.
        gravekeeper,            // Gravekeeper role with information about an exiled player.
        wolf_beauty,            // Wolf beauty role with charm.
        nightmare,              // Nightmare role with fear.
        gargoyle,               // Gargoyle role with role inspection.
        dark_knight,            // Dark knight role with retaliation.
        red_moon_apostle,       // Red moon apostle role.
        demon_hunter,           // Demon hunter role with night hunting.
        pure_white_maiden,      // Pure white maiden role.
        wolf_witch,             // Wolf witch role.
        order_prince,           // Order prince role with a repeated vote.
        time_wolf_consort,      // Time wolf consort role with target redirection.
        alchemist,              // Alchemist role with mist and alchemical antidote.
        raven_claw_wolf,        // Raven claw wolf role.
        day_scholar,            // Day scholar role with amplification and weakening.
        night_mentor,           // Night mentor role with amplification and weakening.
        light_count,            // Light count role with night shelter.
        sun_devouring_maid,     // Sun-devouring maid role with acquired abilities.
        magician,               // Magician role with target exchange.
        miracle_merchant,       // Miracle merchant role with skill granting.
        lonely_maiden,          // Lonely maiden role with an allegiance choice.
        mirror_maiden,          // Mirror maiden role with role inspection.
        awakened_hidden_wolf,   // Awakened hidden wolf role with skill copying.
        awakened_fool,          // Awakened fool, separate from the ordinary fool.
        night_noble,            // Night noble role with servants.
        awakened_seer,          // Awakened seer role with paired inspection.
        scent_phantom,          // Scent phantom role linking player fates.
        awakened_wolf_king,     // Awakened wolf king, separate from the ordinary wolf king.
        awakened_witch,         // Awakened witch role with collaborative poison.
        awakened_hunter,        // Awakened hunter role with patrol.
        awakened_wolf_beauty,   // Awakened wolf beauty, separate from the ordinary wolf beauty.
        alpaca,                 // Animal-template villager role.
        white_cat,              // White cat role with delayed elimination.
        pufferfish,             // Pufferfish role with retaliation against voters.
        bear,                   // Bear role with neighboring-wolf detection.
        fox,                    // Fox role with disruption of wolf actions.
        cursed_fox,             // Cursed fox role with independent victory rules.
        hidden_wolf,            // Hidden wolf with alignment camouflage and conditional attack.
        awakened_lonely_maiden, // Good villager who inherits a fallen idol.
        crow,                   // Good deity who secretly adds an exile vote.
        awakened_guard,
        awakened_knight,
        awakened_white_wolf_king,
        awakened_dream_weaver,
        awakened_gargoyle,
        SIZE                    // Number of entries; not a valid identifier.
    };

    enum class PackAttack { ordinary,
                            successor,
                            raven };
    enum class Recognition { meeting,
                             none,
                             all,
                             random_one,
                             SIZE };
    using SkillList = FixedList<SkillId, 8>;

    /** @brief Static card recipe. Copying normally omits the team vote. */
    struct RoleDefinition {
        RoleId id;
        std::string_view key;
        FactionId initial_faction;
        VictoryGroup victory_group;
        SkillList initial_skills;
        std::optional<SkillList> copy_override{};
        PackAttack attack = PackAttack::ordinary;
        Recognition recognition = Recognition::meeting;
        bool hidden_from_pack = false;
        bool forbid_self_attack = false;
        bool appears_good = false;
        bool mimics_alignment = false;
        SkillId enhanced_native = SkillId::invalid;
        SkillId enhanced_copy = SkillId::invalid;
        SkillId unique_native_targets = SkillId::invalid;
        bool extra_attack_requires_vote = false;

        /** @brief Get the acquired capabilities in deterministic instance order. */
        constexpr SkillList copied_skills() const {
            if (copy_override) return *copy_override;
            SkillList result;
            for (auto skill : initial_skills)
                if (skill != SkillId::wolf_attack) result.push_back(skill);
            return result;
        }
    };

    inline constexpr std::array ROLE_CATALOG{
        RoleDefinition{
            .id = RoleId::villager,
            .key = "villager",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::villager,
            .initial_skills = {},
        },
        RoleDefinition{
            .id = RoleId::werewolf,
            .key = "werewolf",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct},
            .copy_override = SkillList{SkillId::awakened_attack},
            .extra_attack_requires_vote = true,
        },
        RoleDefinition{
            .id = RoleId::seer,
            .key = "seer",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::inspect_alignment},
            .unique_native_targets = SkillId::inspect_alignment,
        },
        RoleDefinition{
            .id = RoleId::witch,
            .key = "witch",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::antidote, SkillId::poison},
            .copy_override = SkillList{SkillId::poison},
        },
        RoleDefinition{
            .id = RoleId::hunter,
            .key = "hunter",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::shoot},
        },
        RoleDefinition{
            .id = RoleId::fool,
            .key = "fool",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::exile_immunity},
        },
        RoleDefinition{
            .id = RoleId::guard,
            .key = "guard",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::protect},
            .enhanced_copy = SkillId::protect,
        },
        RoleDefinition{
            .id = RoleId::wolf_king,
            .key = "wolf_king",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::shoot},
        },
        RoleDefinition{
            .id = RoleId::white_wolf_king,
            .key = "white_wolf_king",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::self_destruct_attack},
        },
        RoleDefinition{
            .id = RoleId::knight,
            .key = "knight",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::duel},
        },
        RoleDefinition{
            .id = RoleId::dream_weaver,
            .key = "dream_weaver",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::dream},
        },
        RoleDefinition{
            .id = RoleId::gravekeeper,
            .key = "gravekeeper",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::inspect_exiled_player},
        },
        RoleDefinition{
            .id = RoleId::wolf_beauty,
            .key = "wolf_beauty",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::charm},
            .forbid_self_attack = true,
        },
        RoleDefinition{
            .id = RoleId::nightmare,
            .key = "nightmare",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::fear},
        },
        RoleDefinition{
            .id = RoleId::gargoyle,
            .key = "gargoyle",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::inspect_role},
            .attack = PackAttack::successor,
            .recognition = Recognition::none,
            .hidden_from_pack = true,
        },
        RoleDefinition{
            .id = RoleId::dark_knight,
            .key = "dark_knight",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::retaliate},
            .forbid_self_attack = true,
        },
        RoleDefinition{
            .id = RoleId::red_moon_apostle,
            .key = "red_moon_apostle",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::seal_deities, SkillId::delay_elimination},
        },
        RoleDefinition{
            .id = RoleId::demon_hunter,
            .key = "demon_hunter",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::hunt},
        },
        RoleDefinition{
            .id = RoleId::pure_white_maiden,
            .key = "pure_white_maiden",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::pure_white_inspection},
            .enhanced_copy = SkillId::pure_white_inspection,
        },
        RoleDefinition{
            .id = RoleId::wolf_witch,
            .key = "wolf_witch",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::wolf_witch_inspection},
        },
        RoleDefinition{
            .id = RoleId::order_prince,
            .key = "order_prince",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::restart_vote},
        },
        RoleDefinition{
            .id = RoleId::time_wolf_consort,
            .key = "time_wolf_consort",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::redirect_to_caster},
        },
        RoleDefinition{
            .id = RoleId::alchemist,
            .key = "alchemist",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::alchemical_mist, SkillId::alchemical_antidote},
        },
        RoleDefinition{
            .id = RoleId::raven_claw_wolf,
            .key = "raven_claw_wolf",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::awakened_attack},
            .attack = PackAttack::raven,
            .enhanced_native = SkillId::awakened_attack,
            .enhanced_copy = SkillId::awakened_attack,
            .extra_attack_requires_vote = true,
        },
        RoleDefinition{
            .id = RoleId::day_scholar,
            .key = "day_scholar",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::amplify, SkillId::weaken},
        },
        RoleDefinition{
            .id = RoleId::night_mentor,
            .key = "night_mentor",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::amplify, SkillId::weaken},
            .attack = PackAttack::successor,
            .recognition = Recognition::none,
        },
        RoleDefinition{
            .id = RoleId::light_count,
            .key = "light_count",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::light_shelter},
        },
        RoleDefinition{
            .id = RoleId::sun_devouring_maid,
            .key = "sun_devouring_maid",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::devour_skill},
            .attack = PackAttack::successor,
            .recognition = Recognition::all,
            .hidden_from_pack = true,
        },
        RoleDefinition{
            .id = RoleId::magician,
            .key = "magician",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::exchange_targets},
        },
        RoleDefinition{
            .id = RoleId::miracle_merchant,
            .key = "miracle_merchant",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::grant_skill},
        },
        RoleDefinition{
            .id = RoleId::lonely_maiden,
            .key = "lonely_maiden",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::villager,
            .initial_skills = {SkillId::choose_idol},
            .copy_override = SkillList{},
        },
        RoleDefinition{
            .id = RoleId::mirror_maiden,
            .key = "mirror_maiden",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::inspect_role},
        },
        RoleDefinition{
            .id = RoleId::awakened_hidden_wolf,
            .key = "awakened_hidden_wolf",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::copy_skill},
            .attack = PackAttack::successor,
            .recognition = Recognition::none,
            .hidden_from_pack = true,
            .mimics_alignment = true,
        },
        RoleDefinition{
            .id = RoleId::awakened_fool,
            .key = "awakened_fool",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::secret_body, SkillId::awakened_exile_immunity},
        },
        RoleDefinition{
            .id = RoleId::night_noble,
            .key = "night_noble",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::enslave},
        },
        RoleDefinition{
            .id = RoleId::awakened_seer,
            .key = "awakened_seer",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::inspect_pair},
        },
        RoleDefinition{
            .id = RoleId::scent_phantom,
            .key = "scent_phantom",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::bind_fates},
            .attack = PackAttack::successor,
            .recognition = Recognition::random_one,
            .hidden_from_pack = true,
        },
        RoleDefinition{
            .id = RoleId::awakened_wolf_king,
            .key = "awakened_wolf_king",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::awakened_shoot, SkillId::transfer_claw},
        },
        RoleDefinition{
            .id = RoleId::awakened_witch,
            .key = "awakened_witch",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::antidote, SkillId::cooperative_poison},
        },
        RoleDefinition{
            .id = RoleId::awakened_hunter,
            .key = "awakened_hunter",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::patrol},
        },
        RoleDefinition{
            .id = RoleId::awakened_wolf_beauty,
            .key = "awakened_wolf_beauty",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::awakened_charm},
            .forbid_self_attack = true,
        },
        RoleDefinition{
            .id = RoleId::alpaca,
            .key = "alpaca",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::villager,
            .initial_skills = {},
        },
        RoleDefinition{
            .id = RoleId::white_cat,
            .key = "white_cat",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::delay_elimination},
        },
        RoleDefinition{
            .id = RoleId::pufferfish,
            .key = "pufferfish",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::retaliate_against_voters},
        },
        RoleDefinition{
            .id = RoleId::bear,
            .key = "bear",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::detect_neighbor_wolf},
        },
        RoleDefinition{
            .id = RoleId::fox,
            .key = "fox",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::disrupt_wolves},
        },
        RoleDefinition{
            .id = RoleId::cursed_fox,
            .key = "cursed_fox",
            .initial_faction = FOX_FACTION,
            .victory_group = VictoryGroup::independent,
            .initial_skills = {SkillId::cursed_fox_survival},
            .appears_good = true,
        },
        RoleDefinition{
            .id = RoleId::hidden_wolf,
            .key = "hidden_wolf",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack},
            .attack = PackAttack::successor,
            .recognition = Recognition::all,
            .hidden_from_pack = true,
            .appears_good = true,
        },
        RoleDefinition{
            .id = RoleId::awakened_lonely_maiden,
            .key = "awakened_lonely_maiden",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::villager,
            .initial_skills = {SkillId::choose_idol},
            .copy_override = SkillList{},
        },
        RoleDefinition{
            .id = RoleId::crow,
            .key = "crow",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::crow_curse},
        },
        RoleDefinition{
            .id = RoleId::awakened_guard,
            .key = "awakened_guard",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::awakened_protect},
        },
        RoleDefinition{
            .id = RoleId::awakened_knight,
            .key = "awakened_knight",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::awakened_duel},
        },
        RoleDefinition{
            .id = RoleId::awakened_white_wolf_king,
            .key = "awakened_white_wolf_king",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::induce_explosion},
        },
        RoleDefinition{
            .id = RoleId::awakened_dream_weaver,
            .key = "awakened_dream_weaver",
            .initial_faction = GOOD_FACTION,
            .victory_group = VictoryGroup::deity,
            .initial_skills = {SkillId::awakened_dream},
        },
        RoleDefinition{
            .id = RoleId::awakened_gargoyle,
            .key = "awakened_gargoyle",
            .initial_faction = WOLF_FACTION,
            .victory_group = VictoryGroup::werewolf,
            .initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::convert_neighbor},
            .copy_override = SkillList{SkillId::self_destruct, SkillId::awakened_attack},
            .extra_attack_requires_vote = true,
        },

    };

    /** @brief Check affiliation and skill recipes, including explicitly empty copies. */
    constexpr bool valid_role(const RoleDefinition& role) {
        const auto group = role.victory_group;
        if (role.id <= RoleId::invalid || role.id >= RoleId::SIZE || role.key.empty()) return false;
        if (!(role.initial_faction == GOOD_FACTION && (group == VictoryGroup::deity || group == VictoryGroup::villager)) &&
            !(role.initial_faction == WOLF_FACTION && group == VictoryGroup::werewolf) &&
            !(role.initial_faction == FOX_FACTION && group == VictoryGroup::independent)) return false;
        for (const auto& list : {role.initial_skills, role.copied_skills()}) {
            std::array<bool, static_cast<std::size_t>(SkillId::SIZE)> seen{};
            for (auto id : list) {
                if (id <= SkillId::invalid || id >= SkillId::SIZE || seen[static_cast<std::size_t>(id)]) return false;
                seen[static_cast<std::size_t>(id)] = true;
            }
        }
        return true;
    }
    static_assert(ROLE_CATALOG.size() + 1 == static_cast<std::size_t>(RoleId::SIZE));
    static_assert([] {
        for (std::size_t i = 0; i < ROLE_CATALOG.size(); ++i) {
            const auto& role = ROLE_CATALOG[i];
            const auto bound = [](SkillId id, const SkillList& list) {
                if (id == SkillId::invalid) return true;
                for (auto entry : list)
                    if (entry == id) return true;
                return false;
            };
            if (!bound(role.enhanced_native, role.initial_skills) || !bound(role.unique_native_targets, role.initial_skills) ||
                !bound(role.enhanced_copy, role.copied_skills())) return false;
            if (role.extra_attack_requires_vote && !bound(SkillId::awakened_attack, role.initial_skills) &&
                !bound(SkillId::awakened_attack, role.copied_skills())) return false;
            if (!valid_role(role) || static_cast<std::size_t>(role.id) != i + 1) return false;
        }
        return true;
    }());

    /** @brief Resolve a wire key to its role ID. Unknown keys return nullopt. */
    std::optional<RoleId> role_by_key(std::string_view key) noexcept;
    /** @brief Look up a valid dealt role. Throws for sentinels or an unknown ID. */
    const RoleDefinition& role_definition(RoleId id);
} // namespace game_logic
