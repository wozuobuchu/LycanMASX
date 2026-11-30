#include "role_definition.hpp"
#include "../game.hpp"

namespace game_logic {
    std::vector<RoleDefinition> make_roles() {
        std::vector<RoleDefinition> result;
        for (const auto& metadata : ROLE_CATALOG) {
            RoleDefinition role{metadata.id, metadata.key, metadata.display_name, GOOD_FACTION, VictoryGroup::deity, {}};
            switch (metadata.id) {
                case RoleId::villager:
                    role.victory_group = VictoryGroup::villager;
                    role.initial_skills = {};
                    break;
                case RoleId::werewolf:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct};
                    break;
                case RoleId::seer:
                    role.initial_skills = {SkillId::inspect_alignment};
                    break;
                case RoleId::witch:
                    role.initial_skills = {SkillId::antidote, SkillId::poison};
                    break;
                case RoleId::hunter:
                    role.initial_skills = {SkillId::shoot};
                    break;
                case RoleId::fool:
                    role.initial_skills = {SkillId::exile_immunity};
                    break;
                case RoleId::guard:
                    role.initial_skills = {SkillId::protect};
                    break;
                case RoleId::wolf_king:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::shoot};
                    break;
                case RoleId::white_wolf_king:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::self_destruct_attack};
                    break;
                case RoleId::knight:
                    role.initial_skills = {SkillId::duel};
                    break;
                case RoleId::dream_weaver:
                    role.initial_skills = {SkillId::dream};
                    break;
                case RoleId::gravekeeper:
                    role.initial_skills = {SkillId::inspect_exiled_player};
                    break;
                case RoleId::wolf_beauty:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::charm};
                    break;
                case RoleId::nightmare:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::fear};
                    break;
                case RoleId::gargoyle:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::inspect_role};
                    break;
                case RoleId::dark_knight:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::retaliate};
                    break;
                case RoleId::red_moon_apostle:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::seal_deities, SkillId::delay_elimination};
                    break;
                case RoleId::demon_hunter:
                    role.initial_skills = {SkillId::hunt};
                    break;
                case RoleId::pure_white_maiden:
                    role.initial_skills = {SkillId::pure_white_inspection};
                    break;
                case RoleId::wolf_witch:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::wolf_witch_inspection};
                    break;
                case RoleId::order_prince:
                    role.initial_skills = {SkillId::restart_vote};
                    break;
                case RoleId::time_wolf_consort:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::redirect_to_caster};
                    break;
                case RoleId::alchemist:
                    role.initial_skills = {SkillId::alchemical_mist, SkillId::alchemical_antidote};
                    break;
                case RoleId::raven_claw_wolf:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::awakened_attack};
                    break;
                case RoleId::day_scholar:
                    role.initial_skills = {SkillId::amplify, SkillId::weaken};
                    break;
                case RoleId::night_mentor:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::amplify, SkillId::weaken};
                    break;
                case RoleId::light_count:
                    role.initial_skills = {SkillId::light_shelter};
                    break;
                case RoleId::sun_devouring_maid:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::devour_skill};
                    break;
                case RoleId::magician:
                    role.initial_skills = {SkillId::exchange_targets};
                    break;
                case RoleId::miracle_merchant:
                    role.initial_skills = {SkillId::grant_skill};
                    break;
                case RoleId::awakened_lonely_maiden:
                case RoleId::lonely_maiden:
                    role.victory_group = VictoryGroup::villager;
                    role.initial_skills = {SkillId::choose_idol};
                    break;
                case RoleId::mirror_maiden:
                    role.initial_skills = {SkillId::inspect_role};
                    break;
                case RoleId::awakened_hidden_wolf:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::copy_skill};
                    break;
                case RoleId::awakened_fool:
                    role.initial_skills = {SkillId::secret_body, SkillId::awakened_exile_immunity};
                    break;
                case RoleId::night_noble:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::enslave};
                    break;
                case RoleId::awakened_seer:
                    role.initial_skills = {SkillId::inspect_pair};
                    break;
                case RoleId::scent_phantom:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::bind_fates};
                    break;
                case RoleId::awakened_wolf_king:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::self_destruct, SkillId::awakened_shoot, SkillId::transfer_claw};
                    break;
                case RoleId::awakened_witch:
                    role.initial_skills = {SkillId::antidote, SkillId::cooperative_poison};
                    break;
                case RoleId::awakened_hunter:
                    role.initial_skills = {SkillId::patrol};
                    break;
                case RoleId::awakened_wolf_beauty:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack, SkillId::awakened_charm};
                    break;
                case RoleId::alpaca:
                    role.victory_group = VictoryGroup::villager;
                    role.initial_skills = {};
                    break;
                case RoleId::white_cat:
                    role.initial_skills = {SkillId::delay_elimination};
                    break;
                case RoleId::pufferfish:
                    role.initial_skills = {SkillId::retaliate_against_voters};
                    break;
                case RoleId::crow:
                    role.initial_skills = {SkillId::crow_curse};
                    break;
                case RoleId::bear:
                    role.initial_skills = {SkillId::detect_neighbor_wolf};
                    break;
                case RoleId::fox:
                    role.initial_skills = {SkillId::disrupt_wolves};
                    break;
                case RoleId::cursed_fox:
                    role.initial_faction = FOX_FACTION;
                    role.victory_group = VictoryGroup::independent;
                    role.initial_skills = {SkillId::cursed_fox_survival};
                    break;
                case RoleId::hidden_wolf:
                    role.initial_faction = WOLF_FACTION;
                    role.victory_group = VictoryGroup::werewolf;
                    role.initial_skills = {SkillId::wolf_attack};
                    break;
                default:
                    break;
            }
            result.push_back(std::move(role));
        }
        return result;
    }
    std::vector<SkillId> copied_skills(const RoleDefinition& role) {
        switch (role.id) {
            case RoleId::witch:
                return {SkillId::poison};
            case RoleId::guard:
                return {SkillId::protect};
            case RoleId::hunter:
                return {SkillId::shoot};
            case RoleId::seer:
                return {SkillId::inspect_alignment};
            case RoleId::awakened_seer:
                return {SkillId::inspect_pair};
            case RoleId::mirror_maiden:
                return {SkillId::inspect_role};
            case RoleId::pure_white_maiden:
                return {SkillId::pure_white_inspection};
            case RoleId::gravekeeper:
                return {SkillId::inspect_exiled_player};
            case RoleId::wolf_beauty:
                return {SkillId::charm};
            case RoleId::cursed_fox:
                return {SkillId::cursed_fox_survival};
            case RoleId::werewolf:
                return {SkillId::awakened_attack};
            case RoleId::hidden_wolf:
            case RoleId::villager:
            case RoleId::awakened_lonely_maiden:
            case RoleId::lonely_maiden:
                return {};
            default: {
                auto skills = role.initial_skills;
                std::erase(skills, SkillId::wolf_attack);
                return skills;
            }
        }
    }
} // namespace game_logic
