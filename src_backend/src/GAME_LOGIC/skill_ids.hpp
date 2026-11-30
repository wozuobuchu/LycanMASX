#pragma once

#include <cstdint>

namespace game_logic {
    /** @brief Sequential capability identifiers, independent of the roles that grant them; SIZE is a sentinel. */
    enum class SkillId : std::uint16_t {
        invalid,                  // No skill is selected.
        wolf_attack,              // Submit the wolf team's night attack.
        self_destruct,            // Reveal and eliminate the acting wolf.
        inspect_alignment,        // Inspect a target's alignment.
        inspect_role,             // Inspect a target's character card.
        antidote,                 // Rescue a target according to the antidote policy.
        poison,                   // Apply a poison elimination effect.
        shoot,                    // Select a target for an allowed shot.
        protect,                  // Protect a target under the configured guard rules.
        exile_immunity,           // Apply immunity to an exile result.
        self_destruct_attack,     // Select a victim when using a self-destruct attack.
        duel,                     // Challenge a player during an allowed daytime window.
        dream,                    // Select the player affected by a dream.
        charm,                    // Select a player for charm.
        fear,                     // Apply fear to a target's actions.
        inspect_exiled_player,    // Inspect information about the exiled player.
        retaliate,                // Apply a triggered retaliation.
        seal_deities,             // Suppress deity actions under the selected rule configuration.
        hunt,                     // Select a night-hunt target.
        pure_white_inspection,    // Use the pure white maiden's inspection.
        wolf_witch_inspection,    // Use the wolf witch's inspection.
        restart_vote,             // Request another voting window.
        redirect_to_caster,       // Redirect affected abilities back to their casters.
        alchemical_mist,          // Select targets for alchemical mist.
        alchemical_antidote,      // Use the alchemist's antidote ability.
        awakened_attack,          // Use an awakened wolf attack.
        amplify,                  // Grant the target an additional action.
        weaken,                   // Weaken the target's action capability.
        light_shelter,            // Apply the light count's night shelter.
        devour_skill,             // Acquire an ability through devouring.
        exchange_targets,         // Exchange the destinations of affected actions.
        grant_skill,              // Grant a selected ability to a player.
        choose_idol,              // Choose a player used to determine allegiance.
        copy_skill,               // Acquire a copy of a selected player's ability.
        awakened_exile_immunity,  // Use the awakened fool's exile-related ability.
        enslave,                  // Select a player as a servant.
        inspect_pair,             // Inspect two players together.
        bind_fates,               // Link two players under the configured fate rules.
        awakened_shoot,           // Use the awakened wolf king's shooting ability.
        cooperative_poison,       // Request poison resolution with player collaboration.
        patrol,                   // Use the awakened hunter's patrol ability.
        awakened_charm,           // Use the awakened wolf beauty's charm ability.
        delay_elimination,        // Postpone a player's elimination.
        retaliate_against_voters, // Affect players who voted for the acting player.
        detect_neighbor_wolf,     // Check living neighboring seats for wolves.
        disrupt_wolves,           // Disrupt wolf actions through the fox's ability.
        cursed_fox_survival,      // Apply the cursed fox's survival rules.
        secret_body,              // Share one damage shield with awakened exile immunity.
        transfer_claw,            // Transfer one remaining wolf-king claw to a teammate.
        crow_curse,               // Add an anonymous ordinary vote at the following exile.
        SIZE                      // Number of entries; not a valid identifier.
    };
} // namespace game_logic
