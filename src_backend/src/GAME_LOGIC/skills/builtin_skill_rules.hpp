#pragma once

#include <array>
#include <span>

#include "builtin_skill_effects.hpp"

namespace game_logic {
    // Authoring guide: register the public ID in ../skill_ids.hpp and declare the callback in builtin_skill_effects.hpp.
    // Add one row to BUILTIN_SKILL_RULES, implement its named effect in
    // the corresponding skills/effects_*.cpp file, and document observable rules in ../RULES.md.
    // Windows collect choices; trigger and night_step describe when a validated invocation runs.
    // The acting seat's selections and reports are private except for designated packmates and explicit announcements.
    // On a successful effect the acting instance pays the listed charge. A pass or ineffective invocation pays nothing.
    // Per-target limits and private reports use the originally selected seats. Effects apply to the resolved targets.
    // Semantic triggers (e.g. dawn or before elimination) can fire inside a deferred public decision window.
    /** @brief Authoritative schedule, eligibility limits, charge policy and effect for one built-in capability. */
    struct BuiltinSkillRule {
        SkillId id;
        std::string_view key;
        NightStep night_step;
        SkillTrigger trigger;
        std::span<const Phase> windows;
        SkillPriority priority;
        SkillParameters parameters;
        SkillCharge charge;
        BuiltinEffect* effect;
    };
    inline constexpr std::array SPEECH_WINDOWS{Phase::sheriff_speech, Phase::day_speech, Phase::tie_speech};
    inline constexpr std::array DAY_SPEECH_WINDOWS{Phase::day_speech, Phase::tie_speech};
    inline constexpr std::array SETTLEMENT_WINDOWS{
        Phase::night_actions, Phase::night_resolution, Phase::dawn, Phase::exile_vote, Phase::tie_vote, Phase::sheriff_speech, Phase::day_speech, Phase::tie_speech,
        Phase::death_skill, Phase::before_exile, Phase::after_vote, Phase::alchemy, Phase::collaboration,
        Phase::sheriff_signup, Phase::sheriff_vote, Phase::speech_order, Phase::last_words, Phase::badge_transfer};
    inline constexpr std::array NIGHT_ACTIONS_WINDOW{Phase::night_actions};
    inline constexpr std::array INVESTIGATION_OR_POISON_WINDOWS{Phase::night_actions, Phase::collaboration};
    inline constexpr std::array DEATH_SKILL_WINDOW{Phase::death_skill};
    inline constexpr std::array BEFORE_EXILE_WINDOW{Phase::before_exile};
    inline constexpr std::array ALCHEMY_WINDOW{Phase::alchemy};
    inline constexpr std::array AFTER_VOTE_WINDOW{Phase::after_vote};

    inline constexpr TargetPolicy NO_TARGET{};
    inline constexpr TargetPolicy ONE_OTHER{1, 1};
    inline constexpr TargetPolicy ONE_SEAT{1, 1, true};
    inline constexpr TargetPolicy TWO_SEATS{2, 2, true};
    inline constexpr TargetPolicy THREE_SEATS{3, 3, true};
    inline constexpr TargetPolicy UP_TO_TWO_OTHERS{1, 2};
    inline constexpr std::uint16_t ONE_USE = 1;

    inline constexpr BuiltinSkillRule BUILTIN_SKILL_RULES[]{
        // Night attacks, defenses and rescue.
        // Lock in the winning pack vote on window close. The team wound survives its representative leaving. Only
        // eligible rescuers learn the wound.
        {SkillId::wolf_attack, "wolf_attack", NightStep::wolves, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         300, {.targets = ONE_SEAT, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::team_attack},
        // The raven's unlocked claw pierces protection. An amplified or copied ordinary personal knife is guardable and
        // belongs to its caster.
        {SkillId::awakened_attack, "awakened_attack", NightStep::extra_attack, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         300, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::personal_attack},
        // Guard the effective seat against ordinary knives. A copied guard also stops poison. Cooldown uses the selected seat.
        {SkillId::protect, "protect", NightStep::guard, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_SEAT, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::protect_targets},
        // Use one bottle on known ordinary knife wounds in the witch window. Apply the configured self-save and
        // simultaneous guard/save rules.
        {SkillId::antidote, "antidote", NightStep::witch, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::protect_targets},
        // From night two, shelter the effective seat against eligible night damage. Cooldown uses the selected seat.
        {SkillId::light_shelter, "light_shelter", NightStep::guard, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         650, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .first_night = 2, .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::protect_targets},
        // Reserve a shield. After alchemy absorb one eligible wound on the target or fall back to the caster. Only
        // absorption spends the original paired budget. Permanent caster departure cancels an unused shield.
        {SkillId::secret_body, "secret_body", NightStep::guard, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::deferred, BuiltinSkillEffects::reserve_secret_body},
        // Privately cancel the outstanding ordinary team knife before announcement. Only its successful rescuer spends a
        // use. Self-rescue requires night one.
        {SkillId::alchemical_antidote, "alchemical_antidote", NightStep::SIZE, SkillTrigger::active, ALCHEMY_WINDOW,
         600, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::rescue_team_attack},
        // The witch spends the original bottle on the effective targets. Immunity may prevent death. A ready dark knight
        // retaliates against the actual poisoner.
        {SkillId::poison, "poison", NightStep::witch, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         200, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::poison_targets},
        // Each explicit reply consumes its selected helper seat. Unanimous approval records the selected poison target.
        {SkillId::cooperative_poison, "cooperative_poison", NightStep::witch, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         200, {.targets = ONE_OTHER, .max_uses_per_game = std::uint16_t{3}, .max_uses_per_window = ONE_USE},
         SkillCharge::deferred, BuiltinSkillEffects::propose_poison},
        // Privately strike the actual investigator or poisoner on the first eligible trigger. Spending retaliation
        // leaves passive night immunity intact.
        {SkillId::retaliate, "retaliate", NightStep::SIZE, SkillTrigger::investigated_or_poisoned, INVESTIGATION_OR_POISON_WINDOWS,
         500, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::retaliate},
        // From night two remove a servant mark first. Otherwise wound the effective wolf target, or the hunter for a
        // nonwolf choice.
        {SkillId::hunt, "hunt", NightStep::hunt, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         300, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .first_night = 2},
         SkillCharge::on_effect, BuiltinSkillEffects::hunt},

        // Information and control.
        // Privately report the effective target's visible faction under the selected seat. An exposed fox can receive
        // inspection damage.
        {SkillId::inspect_alignment, "inspect_alignment", NightStep::seer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         500, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::inspect},
        // Report visible identity under the selected seat. Each report consumes that selection for this holder and skill.
        {SkillId::inspect_role, "inspect_role", NightStep::seer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         500, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .once_per_target = true},
         SkillCharge::on_effect, BuiltinSkillEffects::inspect},
        // Privately report one combined wolf-presence result for two selected seats. Evaluate each effective target's
        // reactions separately.
        {SkillId::inspect_pair, "inspect_pair", NightStep::seer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         500, {.targets = TWO_SEATS, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::inspect},
        // Privately report identity. From night two the native inspection can wound a wolf. The mimic's version only
        // reports identity.
        {SkillId::pure_white_inspection, "pure_white_inspection", NightStep::seer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         400, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::inspect},
        // Check hidden faction at settlement. Privately report a nonwolf's identity and from night two wound a revealed
        // pure white maiden.
        {SkillId::wolf_witch_inspection, "wolf_witch_inspection", NightStep::seer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         450, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::inspect},
        // Report the last actual daytime exile privately at night opening, after fear when present. A suppressed holder
        // receives no report.
        {SkillId::inspect_exiled_player, "inspect_exiled_player", NightStep::SIZE, SkillTrigger::exile_report, NIGHT_ACTIONS_WINDOW,
         500, {.targets = NO_TARGET, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::report_exile},
        // At dawn inspect the two nearest seats on the night-survivor ring after follows. Publish the combined roar of
        // surviving bears.
        {SkillId::detect_neighbor_wolf, "detect_neighbor_wolf", NightStep::SIZE, SkillTrigger::dawn, SETTLEMENT_WINDOWS,
         500, {.targets = NO_TARGET, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::report_bear_neighbors},
        // Suppress the effective seat for this night. Fearing a wolf also suppresses attacks. Cooldown uses the selected seat.
        {SkillId::fear, "fear", NightStep::fear, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_SEAT, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::fear},
        // From night two disrupt the selected wolf's team attack and ordinary beauty charm for the night. Independent
        // abilities retain their own conditions.
        {SkillId::disrupt_wolves, "disrupt_wolves", NightStep::fear, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE,
               .first_night = 2},
         SkillCharge::on_effect, BuiltinSkillEffects::disrupt_wolves},
        // On the apostle's self-destruction seal good-faction night abilities next night, including granted abilities.
        {SkillId::seal_deities, "seal_deities", NightStep::SIZE, SkillTrigger::self_destruction, SPEECH_WINDOWS,
         900, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::seal_next_night},
        // Privately intersect the effective three-seat area with earlier mist. An empty intersection leaves the prior
        // area and this use intact.
        {SkillId::alchemical_mist, "alchemical_mist", NightStep::mist, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         800, {.targets = THREE_SEATS, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::restrict_team_attack},
        // Mark an effective seat for the night. Eligible good effects reflect to the caster. The successful reflector is
        // disabled starting next night.
        {SkillId::redirect_to_caster, "redirect_to_caster", NightStep::redirect, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_SEAT, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::set_reflection},
        // Swap the two selected destinations for this night. Only successful disjoint pairs consume the seats' match-
        // long eligibility.
        {SkillId::exchange_targets, "exchange_targets", NightStep::exchange, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         950, {.targets = TWO_SEATS, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .once_per_target = true},
         SkillCharge::on_effect, BuiltinSkillEffects::exchange_targets},
        // Mark an effective target from night two. Resolve clashes before granting extra native targets or a temporary
        // personal wolf knife.
        {SkillId::amplify, "amplify", NightStep::modifiers, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         800, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE,
               .first_night = 2},
         SkillCharge::on_effect, BuiltinSkillEffects::mark_modifier},
        // Mark an effective target from night two. Resolve clashes before suppression. Weakening a wolf can suppress the
        // team attack.
        {SkillId::weaken, "weaken", NightStep::modifiers, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         800, {.targets = ONE_SEAT, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE,
               .first_night = 2},
         SkillCharge::on_effect, BuiltinSkillEffects::mark_modifier},

        // Persistent effects and skill ownership.
        // Privately select another seat each eligible night. Consecutive effective targets take dream damage.
        // Established dreams survive loan return. Follow damage requires the caster to actually die at night.
        {SkillId::dream, "dream", NightStep::dream, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::dream},
        // The ordinary beauty binds an effective seat until next night. Eligible actual caster death causes a follow. Duel, self-destruction
        // and permanent departure do not trigger it.
        {SkillId::charm, "charm", NightStep::bindings, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::bind_players},
        // Set a substitute on alternate nights. A successful transfer spends the lifetime trigger even when the
        // substitute survives. An ineligible substitute spends nothing.
        {SkillId::awakened_charm, "awakened_charm", NightStep::bindings, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         650, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::set_substitute},
        // The scent phantom binds two effective seats until next night. Their first qualifying death consumes the instance's lifetime
        // follow, even after the caster's death.
        {SkillId::bind_fates, "bind_fates", NightStep::bindings, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = TWO_SEATS, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::bind_players},
        // From night two mark one other seat until the following dawn. Actual elimination releases its mark and permits
        // another selection. A permanently departed caster cannot deal the due damage.
        {SkillId::enslave, "enslave", NightStep::bindings, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .first_night = 2},
         SkillCharge::on_effect, BuiltinSkillEffects::mark_servant},
        // Cooldown tracks the original selection; settlement marks the exchanged seat for this day.
        {SkillId::crow_curse, "crow_curse", NightStep::bindings, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         600, {.targets = ONE_SEAT, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::crow_curse},
        // Privately choose an idol on night one. The effective seat controls personal victory. Keep the original choice
        // private to its holder. Established allegiance survives the idol leaving.
        {SkillId::choose_idol, "choose_idol", NightStep::idol, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::choose_idol},
        // Privately learn the selected card and immediately adopt its displayed identity. Create independent recipe
        // abilities at night end if the mimic has not permanently departed.
        {SkillId::copy_skill, "copy_skill", NightStep::copy, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::mimic},
        // Give an independent one-use skill available in its scheduled window. Giving to a wolf spends the gift and
        // causes merchant backlash. An established gift survives the donor leaving.
        {SkillId::grant_skill, "grant_skill", NightStep::grant, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         800, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::give_skill},
        // Borrow eligible native good skills through night damage calculation. Each holder retains their own selection history.
        {SkillId::devour_skill, "devour_skill", NightStep::devour, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         900, {.targets = ONE_OTHER, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE,
               .first_night = 2, .target_cooldown_nights = 1},
         SkillCharge::on_effect, BuiltinSkillEffects::borrow_skills},
        // Transfer one available claw to a qualified effective wolf as an independent one-shot gun. Only success spends
        // the donor's claw. An established gift belongs to the recipient after the donor leaves.
        {SkillId::transfer_claw, "transfer_claw", NightStep::transfer, SkillTrigger::active, NIGHT_ACTIONS_WINDOW,
         800, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::give_claw},
        // Install ordinary-knife immunity at night start. A copied fox inherits the inspection weakness. Living members of the fox faction
        // intercept victory, including an awakened maiden who inherited it.
        {SkillId::cursed_fox_survival, "cursed_fox_survival", NightStep::SIZE, SkillTrigger::night_start, NIGHT_ACTIONS_WINDOW,
         700, {.targets = NO_TARGET, .max_uses_per_game = std::nullopt, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::protect_fox},

        // Daytime actions and death decisions.
        // Reveal and eliminate the acting wolf in an eligible public speech window. Interrupt the day and apply election
        // and last-word rules.
        {SkillId::self_destruct, "self_destruct", NightStep::SIZE, SkillTrigger::active, SPEECH_WINDOWS,
         300, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::explode},
        // Reveal and eliminate the white king before its chosen victim. A pending dawn cannot cancel an accepted
        // explosion. Neither receives last words.
        {SkillId::self_destruct_attack, "self_destruct_attack", NightStep::SIZE, SkillTrigger::active, SPEECH_WINDOWS,
         300, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::carry_on_explosion},
        // Reveal the knight and challenge a publicly living seat. A wolf hit ends the day. On a miss the knight dies and
        // the interrupted speech resumes.
        {SkillId::duel, "duel", NightStep::SIZE, SkillTrigger::active, DAY_SPEECH_WINDOWS,
         300, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::duel},
        // On an eligible actual death, reveal the shooter and shoot one publicly living target. A pass preserves the
        // target and spends no shot.
        {SkillId::shoot, "shoot", NightStep::SIZE, SkillTrigger::active, DEATH_SKILL_WINDOW,
         300, {.targets = ONE_OTHER, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::shoot},
        // On an eligible actual death reveal the shooter and attack distinct seats. Spend one remaining claw per chosen
        // target.
        {SkillId::awakened_shoot, "awakened_shoot", NightStep::SIZE, SkillTrigger::active, DEATH_SKILL_WINDOW,
         300, {.targets = UP_TO_TWO_OTHERS, .max_uses_per_game = std::uint16_t{2}, .max_uses_per_window = ONE_USE},
         SkillCharge::per_target, BuiltinSkillEffects::shoot},
        // On an eligible actual death reveal and patrol toward the nearest living wolf. Night-death patrol also
        // suppresses that victim's death abilities.
        {SkillId::patrol, "patrol", NightStep::SIZE, SkillTrigger::active, DEATH_SKILL_WINDOW,
         300, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::patrol},
        // On the first effective exile reveal the fool, revoke voting rights and discard any held badge. Other death
        // causes remain eligible.
        {SkillId::exile_immunity, "exile_immunity", NightStep::SIZE, SkillTrigger::before_elimination, SETTLEMENT_WINDOWS,
         700, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::reveal_fool},
        // On effective exile reveal and retain voting rights. Consume the same-source budget shared with secret body.
        {SkillId::awakened_exile_immunity, "awakened_exile_immunity", NightStep::SIZE, SkillTrigger::before_elimination, SETTLEMENT_WINDOWS,
         700, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::reveal_awakened_fool},
        // Defer an eligible white cat death to the designated exile boundary or a final apostle exile to next dawn.
        // Count the seat until actual death. Permanent departure immediately ends the delay.
        {SkillId::delay_elimination, "delay_elimination", NightStep::SIZE, SkillTrigger::before_elimination, SETTLEMENT_WINDOWS,
         800, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::delay_death},
        // Reveal the responding prince before the first exile result. Spend the use, discard the old ballot and open
        // speech for a fresh vote.
        {SkillId::restart_vote, "restart_vote", NightStep::SIZE, SkillTrigger::active, BEFORE_EXILE_WINDOW,
         700, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::restart_ballot},
        // After the effective ballot reveal the pufferfish and eliminate eligible voters in configured faction and seat
        // order.
        {SkillId::retaliate_against_voters, "retaliate_against_voters", NightStep::SIZE, SkillTrigger::active, AFTER_VOTE_WINDOW,
         500, {.targets = NO_TARGET, .max_uses_per_game = ONE_USE, .max_uses_per_window = ONE_USE},
         SkillCharge::on_effect, BuiltinSkillEffects::retaliate_against_voters},

    };
} // namespace game_logic
