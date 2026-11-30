#pragma once

#include "skill_definition.hpp"

namespace game_logic {
    /**
     * @brief Apply one validated built-in effect on the owning room worker.
     * @param game Match owning the invocation and its skill instance.
     * @param invocation Resolved targets, original choices, source instance and trigger context.
     * @return A changed result applies the rule's charge policy. An ineffective hit spends nothing.
     */
    using BuiltinEffect = CommandResult(Game& game, const SkillInvocation& invocation);

    /** @brief Entry points for the rules in builtin_skill_rules.hpp. */
    struct BuiltinSkillEffects {
        /** @name Night attacks, protection and rescue
         *  @{
         */
        /** @copydoc BuiltinEffect */
        static BuiltinEffect team_attack;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect personal_attack;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect protect_targets;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect poison_targets;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect propose_poison;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect retaliate;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect hunt;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect reserve_secret_body;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect rescue_team_attack;
        /** @} */

        /** @name Information and control
         *  @{
         */
        /** @copydoc BuiltinEffect */
        static BuiltinEffect inspect;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect fear;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect disrupt_wolves;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect report_exile;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect seal_next_night;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect set_reflection;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect exchange_targets;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect restrict_team_attack;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect mark_modifier;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect report_bear_neighbors;
        /** @} */

        /** @name Persistent effects and ability ownership
         *  @{
         */
        /** @copydoc BuiltinEffect */
        static BuiltinEffect dream;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect bind_players;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect crow_curse;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect set_substitute;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect mark_servant;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect choose_idol;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect mimic;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect give_skill;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect borrow_skills;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect give_claw;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect protect_fox;
        /** @} */

        /** @name Daytime actions and death decisions
         *  @{
         */
        /** @copydoc BuiltinEffect */
        static BuiltinEffect explode;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect carry_on_explosion;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect duel;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect shoot;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect patrol;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect reveal_fool;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect reveal_awakened_fool;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect delay_death;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect restart_ballot;
        /** @copydoc BuiltinEffect */
        static BuiltinEffect retaliate_against_voters;
        /** @} */
    };
} // namespace game_logic
