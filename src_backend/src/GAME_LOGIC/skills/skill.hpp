#pragma once

#include "skill_types.hpp"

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
        awakened_protect,
        awakened_duel,
        induce_explosion,
        awakened_dream,
        convert_neighbor,
        SIZE                      // Number of entries; not a valid identifier.
    };

    struct FollowUp;
    template <SkillId>
    struct Skill;

    // Night attacks, defenses and rescue.
    // Lock in the winning pack vote on window close. The team wound survives its representative leaving. Only
    // eligible rescuers learn the wound.
    template <>
    struct Skill<SkillId::wolf_attack> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillReady */
        static bool ready(const Game& g, SeatId actor, const SkillState& instance);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "wolf_attack",
            .night_step = NightStep::wolves,
            .priority = 300,
            .targets = ONE_SEAT,
            .history = HistoryPolicy::team_vote,
            .exclude_delayed = true,
            .ready = &ready,
            .check = &check,
            .apply = &apply,
        };
    };

    // The raven's unlocked claw pierces protection. An amplified or copied ordinary personal knife is guardable and
    // belongs to its caster.
    template <>
    struct Skill<SkillId::awakened_attack> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillReady */
        static bool ready(const Game& g, SeatId actor, const SkillState& instance);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "awakened_attack",
            .night_step = NightStep::extra_attack,
            .priority = 300,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .ready = &ready,
            .check = &check,
            .apply = &apply,
        };
    };

    // Guard the effective seat against ordinary knives. A copied guard also stops poison. Cooldown uses the selected seat.
    template <>
    struct Skill<SkillId::protect> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "protect",
            .night_step = NightStep::guard,
            .priority = 600,
            .targets = ONE_SEAT,
            .target_cooldown_nights = 1,
            .mapping = TargetMapping::reflectable,
            .amplify = true,
            .guard_history = true,
            .apply = &apply,
        };
    };

    // Use one bottle on known ordinary knife wounds in the witch window. Apply the configured self-save and
    // simultaneous guard/save rules.
    template <>
    struct Skill<SkillId::antidote> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "antidote",
            .night_step = NightStep::witch,
            .priority = 600,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .group = ChoiceGroup::potion,
            .mapping = TargetMapping::original,
            .amplify = true,
            .check = &check,
            .apply = &apply,
        };
    };

    // From night two, shelter the effective seat against eligible night damage. Cooldown uses the selected seat.
    template <>
    struct Skill<SkillId::light_shelter> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "light_shelter",
            .night_step = NightStep::guard,
            .priority = 650,
            .targets = ONE_OTHER,
            .first_night = 2,
            .target_cooldown_nights = 1,
            .apply = &apply,
        };
    };

    // Reserve a shield. After alchemy absorb one eligible wound on the target or fall back to the caster. Only
    // absorption spends the original paired budget. Permanent caster departure cancels an unused shield.
    template <>
    struct Skill<SkillId::secret_body> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "secret_body",
            .night_step = NightStep::guard,
            .priority = 600,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .target_cooldown_nights = 1,
            .charge = SkillCharge::deferred,
            .apply = &apply,
        };
    };

    // Privately cancel the outstanding ordinary team knife before announcement. Only its successful rescuer spends a
    // use. Self-rescue requires night one.
    template <>
    struct Skill<SkillId::alchemical_antidote> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "alchemical_antidote",
            .windows = ALCHEMY_WINDOW,
            .priority = 600,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .allow_pending = true,
            .check = &check,
            .apply = &apply,
        };
    };

    // The witch spends the original bottle on the effective targets. Immunity may prevent death. A ready dark knight
    // retaliates against the actual poisoner.
    template <>
    struct Skill<SkillId::poison> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "poison",
            .night_step = NightStep::witch,
            .priority = 200,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .group = ChoiceGroup::potion,
            .mapping = TargetMapping::reflectable,
            .amplify = true,
            .apply = &apply,
        };
    };

    // Each explicit reply consumes its selected helper seat. Unanimous approval records the selected poison target.
    template <>
    struct Skill<SkillId::cooperative_poison> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "cooperative_poison",
            .night_step = NightStep::witch,
            .priority = 200,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{3},
            .charge = SkillCharge::deferred,
            .input = SkillInput::helpers,
            .group = ChoiceGroup::potion,
            .mapping = TargetMapping::reflectable,
            .history = HistoryPolicy::collaboration,
            .apply = &apply,
        };
    };

    // Privately strike the actual investigator or poisoner on the first eligible trigger. Spending retaliation
    // leaves passive night immunity intact.
    template <>
    struct Skill<SkillId::retaliate> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "retaliate",
            .trigger = SkillTrigger::investigated_or_poisoned,
            .windows = INVESTIGATION_OR_POISON_WINDOWS,
            .priority = 500,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .apply = &apply,
        };
    };

    // From night two remove a servant mark first. Otherwise wound the effective wolf target, or the hunter for a
    // nonwolf choice.
    template <>
    struct Skill<SkillId::hunt> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "hunt",
            .night_step = NightStep::hunt,
            .priority = 300,
            .targets = ONE_OTHER,
            .first_night = 2,
            .apply = &apply,
        };
    };

    // Information and control.
    // Privately report the effective target's visible faction under the selected seat. An exposed fox can receive
    // inspection damage.
    template <>
    struct Skill<SkillId::inspect_alignment> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "inspect_alignment",
            .night_step = NightStep::seer,
            .priority = 500,
            .targets = ONE_OTHER,
            .mapping = TargetMapping::reflectable,
            .amplify = true,
            .apply = &apply,
        };
    };

    // Report visible identity under the selected seat. Each report consumes that selection for this holder and skill.
    template <>
    struct Skill<SkillId::inspect_role> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "inspect_role",
            .night_step = NightStep::seer,
            .priority = 500,
            .targets = ONE_OTHER,
            .once_per_target = true,
            .mapping = TargetMapping::reflectable,
            .apply = &apply,
        };
    };

    // Privately report one combined wolf-presence result for two selected seats. Evaluate each effective target's
    // reactions separately.
    template <>
    struct Skill<SkillId::inspect_pair> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "inspect_pair",
            .night_step = NightStep::seer,
            .priority = 500,
            .targets = TWO_SEATS,
            .mapping = TargetMapping::reflectable,
            .apply = &apply,
        };
    };

    // Privately report identity. From night two the native inspection can wound a wolf. The mimic's version only
    // reports identity.
    template <>
    struct Skill<SkillId::pure_white_inspection> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "pure_white_inspection",
            .night_step = NightStep::seer,
            .priority = 400,
            .targets = ONE_OTHER,
            .mapping = TargetMapping::reflectable,
            .apply = &apply,
        };
    };

    // Check hidden faction at settlement. Privately report a nonwolf's identity and from night two wound a revealed
    // pure white maiden.
    template <>
    struct Skill<SkillId::wolf_witch_inspection> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "wolf_witch_inspection",
            .night_step = NightStep::seer,
            .priority = 450,
            .targets = ONE_OTHER,
            .apply = &apply,
        };
    };

    // Report the last actual daytime exile privately at night opening, after fear when present. A suppressed holder
    // receives no report.
    template <>
    struct Skill<SkillId::inspect_exiled_player> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "inspect_exiled_player",
            .trigger = SkillTrigger::exile_report,
            .priority = 500,
            .targets = NO_TARGET,
            .apply = &apply,
        };
    };

    // At dawn inspect the two nearest seats on the night-survivor ring after follows. Publish the combined roar of
    // surviving bears.
    template <>
    struct Skill<SkillId::detect_neighbor_wolf> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "detect_neighbor_wolf",
            .trigger = SkillTrigger::dawn,
            .windows = SETTLEMENT_WINDOWS,
            .priority = 500,
            .targets = NO_TARGET,
            .apply = &apply,
        };
    };

    // Suppress the effective seat for this night. Fearing a wolf also suppresses attacks. Cooldown uses the selected seat.
    template <>
    struct Skill<SkillId::fear> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "fear",
            .night_step = NightStep::fear,
            .priority = 900,
            .targets = ONE_SEAT,
            .target_cooldown_nights = 1,
            .apply = &apply,
        };
    };

    // From night two disrupt the selected wolf's team attack and ordinary beauty charm for the night. Independent
    // abilities retain their own conditions.
    template <>
    struct Skill<SkillId::disrupt_wolves> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "disrupt_wolves",
            .night_step = NightStep::fear,
            .priority = 900,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .first_night = 2,
            .exclude_delayed = true,
            .apply = &apply,
        };
    };

    // On the apostle's self-destruction seal good-faction night abilities next night, including granted abilities.
    template <>
    struct Skill<SkillId::seal_deities> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "seal_deities",
            .trigger = SkillTrigger::self_destruction,
            .windows = SPEECH_WINDOWS,
            .priority = 900,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .apply = &apply,
        };
    };

    // Privately intersect the effective three-seat area with earlier mist. An empty intersection leaves the prior
    // area and this use intact.
    template <>
    struct Skill<SkillId::alchemical_mist> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "alchemical_mist",
            .night_step = NightStep::mist,
            .priority = 800,
            .targets = THREE_SEATS,
            .max_uses_per_game = std::uint16_t{1},
            .apply = &apply,
        };
    };

    // Mark an effective seat for the night. Eligible good effects reflect to the caster. The successful reflector is
    // disabled starting next night.
    template <>
    struct Skill<SkillId::redirect_to_caster> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "redirect_to_caster",
            .night_step = NightStep::redirect,
            .priority = 900,
            .targets = ONE_SEAT,
            .apply = &apply,
        };
    };

    // Swap the two selected destinations for this night. Only successful disjoint pairs consume the seats' match-
    // long eligibility.
    template <>
    struct Skill<SkillId::exchange_targets> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "exchange_targets",
            .night_step = NightStep::exchange,
            .priority = 950,
            .targets = TWO_SEATS,
            .once_per_target = true,
            .mapping = TargetMapping::original,
            .apply = &apply,
        };
    };

    // Mark an effective target from night two. Resolve clashes before granting extra native targets or a temporary
    // personal wolf knife.
    template <>
    struct Skill<SkillId::amplify> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "amplify",
            .night_step = NightStep::modifiers,
            .priority = 800,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .first_night = 2,
            .group = ChoiceGroup::modifier,
            .grants = {SkillId::awakened_attack},
            .apply = &apply,
        };
    };

    // Mark an effective target from night two. Resolve clashes before suppression. Weakening a wolf can suppress the
    // team attack.
    template <>
    struct Skill<SkillId::weaken> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "weaken",
            .night_step = NightStep::modifiers,
            .priority = 800,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .first_night = 2,
            .group = ChoiceGroup::modifier,
            .apply = &apply,
        };
    };

    // Persistent effects and skill ownership.
    // Privately select another seat each eligible night. Consecutive effective targets take dream damage.
    // Established dreams survive loan return. Follow damage requires the caster to actually die at night.
    template <>
    struct Skill<SkillId::dream> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "dream",
            .night_step = NightStep::dream,
            .priority = 600,
            .targets = ONE_OTHER,
            .timeout = SkillTimeout::random_target,
            .apply = &apply,
        };
    };

    // The ordinary beauty binds an effective seat until next night. Eligible actual caster death causes a follow. Duel, self-destruction
    // and permanent departure do not trigger it.
    template <>
    struct Skill<SkillId::charm> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillReady */
        static bool ready(const Game& g, SeatId actor, const SkillState& instance);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "charm",
            .night_step = NightStep::bindings,
            .priority = 600,
            .targets = ONE_OTHER,
            .target_cooldown_nights = 1,
            .exclude_delayed = true,
            .ready = &ready,
            .check = &check,
            .apply = &apply,
        };
    };

    // Set a substitute on alternate nights. A successful transfer spends the lifetime trigger even when the
    // substitute survives. An ineligible substitute spends nothing.
    template <>
    struct Skill<SkillId::awakened_charm> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "awakened_charm",
            .night_step = NightStep::bindings,
            .priority = 650,
            .targets = ONE_OTHER,
            .target_cooldown_nights = 1,
            .check = &check,
            .apply = &apply,
        };
    };

    // The scent phantom binds two effective seats until next night. Their first qualifying death consumes the instance's lifetime
    // follow, even after the caster's death.
    template <>
    struct Skill<SkillId::bind_fates> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "bind_fates",
            .night_step = NightStep::bindings,
            .priority = 600,
            .targets = TWO_SEATS,
            .apply = &apply,
        };
    };

    // From night two mark one other seat until the following dawn. Actual elimination releases its mark and permits
    // another selection. A permanently departed caster cannot deal the due damage.
    template <>
    struct Skill<SkillId::enslave> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "enslave",
            .night_step = NightStep::bindings,
            .priority = 600,
            .targets = ONE_OTHER,
            .first_night = 2,
            .check = &check,
            .apply = &apply,
        };
    };

    // Cooldown tracks the original selection; settlement marks the exchanged seat for this day.
    template <>
    struct Skill<SkillId::crow_curse> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "crow_curse",
            .night_step = NightStep::bindings,
            .priority = 600,
            .targets = ONE_SEAT,
            .target_cooldown_nights = 1,
            .apply = &apply,
        };
    };

    // Privately choose an idol on night one. The effective seat controls personal victory. Keep the original choice
    // private to its holder. Established allegiance survives the idol leaving.
    template <>
    struct Skill<SkillId::choose_idol> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "choose_idol",
            .night_step = NightStep::idol,
            .priority = 900,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .timeout = SkillTimeout::random_target,
            .check = &check,
            .apply = &apply,
        };
    };

    // Privately learn the selected card and immediately adopt its displayed identity. Create independent recipe
    // abilities at night end if the mimic has not permanently departed.
    template <>
    struct Skill<SkillId::copy_skill> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "copy_skill",
            .night_step = NightStep::copy,
            .priority = 900,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .copies_roles = true,
            .extra_windows = {NightStep::guard, NightStep::seer, NightStep::witch, NightStep::extra_attack},
            .apply = &apply,
        };
    };

    // Give an independent one-use skill available in its scheduled window. Giving to a wolf spends the gift and
    // causes merchant backlash. An established gift survives the donor leaving.
    template <>
    struct Skill<SkillId::grant_skill> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "grant_skill",
            .night_step = NightStep::grant,
            .priority = 800,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .input = SkillInput::gift,
            .mapping = TargetMapping::reflectable,
            .grants = {SkillId::inspect_alignment, SkillId::poison, SkillId::protect},
            .apply = &apply,
        };
    };

    // Borrow eligible native good skills through night damage calculation. Each holder retains their own selection history.
    template <>
    struct Skill<SkillId::devour_skill> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "devour_skill",
            .night_step = NightStep::devour,
            .priority = 900,
            .targets = ONE_OTHER,
            .first_night = 2,
            .target_cooldown_nights = 1,
            .apply = &apply,
        };
    };

    // Transfer one available claw to a qualified effective wolf as an independent one-shot gun. Only success spends
    // the donor's claw. An established gift belongs to the recipient after the donor leaves.
    template <>
    struct Skill<SkillId::transfer_claw> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "transfer_claw",
            .night_step = NightStep::transfer,
            .priority = 800,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .grants = {SkillId::shoot},
            .check = &check,
            .apply = &apply,
        };
    };

    // Install ordinary-knife immunity at night start. A copied fox inherits the inspection weakness. Living members of the fox faction
    // intercept victory, including an awakened maiden who inherited it.
    template <>
    struct Skill<SkillId::cursed_fox_survival> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "cursed_fox_survival",
            .trigger = SkillTrigger::night_start,
            .priority = 700,
            .targets = NO_TARGET,
            .apply = &apply,
        };
    };

    // Daytime actions and death decisions.
    // Reveal and eliminate the acting wolf in an eligible public speech window. Interrupt the day and apply election
    // and last-word rules.
    template <>
    struct Skill<SkillId::self_destruct> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "self_destruct",
            .windows = SPEECH_WINDOWS,
            .priority = 300,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .apply = &apply,
        };
    };

    // Reveal and eliminate the white king before its chosen victim. A pending dawn cannot cancel an accepted
    // explosion. Neither receives last words.
    template <>
    struct Skill<SkillId::self_destruct_attack> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "self_destruct_attack",
            .windows = SPEECH_WINDOWS,
            .priority = 300,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .allow_pending = true,
            .allow_committed_target = true,
            .apply = &apply,
        };
    };

    // Reveal the knight and challenge a publicly living seat. A wolf hit ends the day. On a miss the knight dies and
    // the interrupted speech resumes.
    template <>
    struct Skill<SkillId::duel> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "duel",
            .windows = DAY_SPEECH_WINDOWS,
            .priority = 300,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .allow_pending = true,
            .check = &check,
            .apply = &apply,
        };
    };

    // On an eligible actual death, reveal the shooter and shoot one publicly living target. A pass preserves the
    // target and spends no shot.
    template <>
    struct Skill<SkillId::shoot> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "shoot",
            .windows = DEATH_SKILL_WINDOW,
            .priority = 300,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .response = DeathResponse::gun,
            .allow_pending = true,
            .apply = &apply,
        };
    };

    // On an eligible actual death reveal the shooter and attack distinct seats. Spend one remaining claw per chosen
    // target.
    template <>
    struct Skill<SkillId::awakened_shoot> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "awakened_shoot",
            .windows = DEATH_SKILL_WINDOW,
            .priority = 300,
            .targets = UP_TO_TWO_OTHERS,
            .max_uses_per_game = std::uint16_t{2},
            .charge = SkillCharge::per_target,
            .response = DeathResponse::gun,
            .allow_pending = true,
            .apply = &apply,
        };
    };

    // On an eligible actual death reveal and patrol toward the nearest living wolf. Night-death patrol also
    // suppresses that victim's death abilities.
    template <>
    struct Skill<SkillId::patrol> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "patrol",
            .windows = DEATH_SKILL_WINDOW,
            .priority = 300,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .input = SkillInput::direction,
            .response = DeathResponse::any,
            .apply = &apply,
        };
    };

    // On the first effective exile reveal the fool, revoke voting rights and discard any held badge. Other death
    // causes remain eligible.
    template <>
    struct Skill<SkillId::exile_immunity> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc PreventionCheck */
        static bool prevents(const Game& g, const DeathSource& death, const SkillState& instance, const DeathPreview* preview);
        static constexpr SkillDefinition definition{
            .key = "exile_immunity",
            .trigger = SkillTrigger::before_elimination,
            .windows = SETTLEMENT_WINDOWS,
            .priority = 700,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .precedence = 2,
            .prevents = &prevents,
            .apply = &apply,
        };
    };

    // On effective exile reveal and retain voting rights. Consume the same-source budget shared with secret body.
    template <>
    struct Skill<SkillId::awakened_exile_immunity> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc PreventionCheck */
        static bool prevents(const Game& g, const DeathSource& death, const SkillState& instance, const DeathPreview* preview);
        static constexpr SkillDefinition definition{
            .key = "awakened_exile_immunity",
            .trigger = SkillTrigger::before_elimination,
            .windows = SETTLEMENT_WINDOWS,
            .priority = 700,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .precedence = 3,
            .prevents = &prevents,
            .apply = &apply,
        };
    };

    // Defer an eligible white cat death to the designated exile boundary or a final apostle exile to next dawn.
    // Count the seat until actual death. Permanent departure immediately ends the delay.
    template <>
    struct Skill<SkillId::delay_elimination> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc PreventionCheck */
        static bool prevents(const Game& g, const DeathSource& death, const SkillState& instance, const DeathPreview* preview);
        static constexpr SkillDefinition definition{
            .key = "delay_elimination",
            .trigger = SkillTrigger::before_elimination,
            .windows = SETTLEMENT_WINDOWS,
            .priority = 800,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .precedence = 1,
            .prevents = &prevents,
            .apply = &apply,
        };
    };

    // Reveal the responding prince before the first exile result. Spend the use, discard the old ballot and open
    // speech for a fresh vote.
    template <>
    struct Skill<SkillId::restart_vote> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "restart_vote",
            .windows = BEFORE_EXILE_WINDOW,
            .priority = 700,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .apply = &apply,
        };
    };

    // After the effective ballot reveal the pufferfish and eliminate eligible voters in configured faction and seat
    // order.
    template <>
    struct Skill<SkillId::retaliate_against_voters> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "retaliate_against_voters",
            .windows = AFTER_VOTE_WINDOW,
            .priority = 500,
            .targets = NO_TARGET,
            .max_uses_per_game = std::uint16_t{1},
            .check = &check,
            .apply = &apply,
        };
    };

    template <>
    struct Skill<SkillId::awakened_protect> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillReady */
        static bool ready(const Game& g, SeatId actor, const SkillState& instance);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "awakened_protect",
            .night_step = NightStep::guard,
            .windows = {Phase::night_actions, Phase::day_speech, Phase::tie_speech},
            .priority = 600,
            .targets = ONE_SEAT,
            .target_cooldown_nights = 1,
            .mapping = TargetMapping::reflectable,
            .allow_pending = true,
            .ready = &ready,
            .check = &check,
            .apply = &apply,
        };
    };

    template <>
    struct Skill<SkillId::awakened_duel> {
        /** @brief Build one duel before allegiance can change. @param g Current game. @param knight Owner.
         * @param target Validated original seat. @return Damage and continuation of this strike. */
        static FollowUp challenge(const Game& g, SeatId knight, SeatId target);
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "awakened_duel",
            .windows = DAY_SPEECH_WINDOWS,
            .priority = 300,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .once_per_target = true,
            .allow_pending = true,
            .check = &check,
            .apply = &apply,
        };
    };

    template <>
    struct Skill<SkillId::induce_explosion> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "induce_explosion",
            .windows = DAY_SPEECH_WINDOWS,
            .priority = 300,
            .targets = ONE_SEAT,
            .max_uses_per_game = std::uint16_t{1},
            .allow_pending = true,
            .check = &check,
            .apply = &apply,
        };
    };

    template <>
    struct Skill<SkillId::awakened_dream> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        static constexpr SkillDefinition definition{
            .key = "awakened_dream",
            .night_step = NightStep::dream,
            .priority = 600,
            .targets = ONE_OTHER,
            .target_cooldown_nights = 1,
            .timeout = SkillTimeout::random_target,
            .apply = &apply,
        };
    };

    template <>
    struct Skill<SkillId::convert_neighbor> {
        /** @copydoc SkillHandler */
        static SkillResult apply(SkillContext& context);
        /** @copydoc SkillReady */
        static bool ready(const Game& g, SeatId actor, const SkillState& instance);
        /** @copydoc SkillCheck */
        static CommandError check(const Game& g, SeatId actor, const UseSkill& action, const SkillState& instance);
        static constexpr SkillDefinition definition{
            .key = "convert_neighbor",
            .night_step = NightStep::conversion,
            .priority = 600,
            .targets = ONE_OTHER,
            .max_uses_per_game = std::uint16_t{1},
            .timeout = SkillTimeout::random_target,
            .ready = &ready,
            .check = &check,
            .apply = &apply,
        };
    };

    /** @brief Read the fixed definition for a valid skill. Invalid IDs throw. */
    const SkillDefinition& skill_definition(SkillId id);
    /** @brief Identify a pack ballot, including when only the damage source is available. */
    inline bool is_team_vote(SkillId id) {
        return id > SkillId::invalid && id < SkillId::SIZE && skill_definition(id).history == HistoryPolicy::team_vote;
    }
    /** @brief Read built-ins in stable ID order, excluding sentinels. */
    std::span<const SkillDefinition> builtin_skills() noexcept;
    /** @brief Resolve a wire key. Unknown keys are rejected. */
    std::optional<SkillId> skill_by_key(std::string_view key) noexcept;
} // namespace game_logic
