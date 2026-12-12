#include "../game.hpp"

#include <algorithm>
#include <utility>

namespace game_logic {
    // Each branch runs after the initiating callback has returned. Any death prevention
    // can now drain passives before the next victim or the original skill's charge.
    FlowStep Game::apply_follow_up_effect() {
        const auto& execution = resolution_.immediate;
        const auto& action = *execution.invocation;
        const auto actor = action.actor;
        const auto id = action.skill_id;
        active_actor_ = actor;
        active_skill_ = id;
        switch (execution.result) {
            case SkillResult::explode:
            case SkillResult::carry_on_explosion: {
                const bool carry = execution.result == SkillResult::carry_on_explosion;
                if (id != (carry ? SkillId::self_destruct_attack : SkillId::self_destruct)) throw RuleFailure{FailureKind::skill_callback};
                begin_batch();
                // Dawn must precede the announcement, but only after a successful interrupt.
                if (sheriff_election_window() && !night_.deferred_dawn) commit_dawn();
                if (status() != GameStatus::running) break;
                announce_skill(action, carry ? action.targets : SeatTargets{});
                reveal(actor);
                if (!carry && has_ability(actor, SkillId::seal_deities))
                    invoke_passive(actor, SkillId::seal_deities, SkillTrigger::self_destruction, false);
                eliminate({actor, DeathCause::self_destruct, false, !carry, actor, id});
                if (!carry || status() != GameStatus::running) break;
                const DeathSource death{action.targets.seats[0], DeathCause::self_destruct_attack, false, false, actor, id};
                if (night_.deferred_dawn)
                    death_batch_.pending.push_back(reserve_death(death));
                else
                    eliminate(death);
                break;
            }
            case SkillResult::duel: {
                if (id != SkillId::duel) throw RuleFailure{FailureKind::skill_callback};
                begin_batch();
                announce_skill(action, action.targets);
                reveal(actor);
                const DeathSource death{execution.dueled_wolf ? action.targets.seats[0] : actor, DeathCause::duel, false, true, actor, id};
                if (execution.dueled_wolf && night_.deferred_dawn)
                    death_batch_.pending.push_back(reserve_death(death));
                else
                    eliminate(death);
                break;
            }
            case SkillResult::shoot:
                if (id != SkillId::shoot && id != SkillId::awakened_shoot) throw RuleFailure{FailureKind::skill_callback};
                announce_skill(action, action.targets);
                reveal(actor);
                for (std::uint8_t index = 0; index < action.targets.count && status() == GameStatus::running; ++index)
                    eliminate({action.targets.seats[index], DeathCause::shot, false, true, actor, id});
                break;
            case SkillResult::patrol: {
                if (id != SkillId::patrol) throw RuleFailure{FailureKind::skill_callback};
                announce_skill(action);
                reveal(actor);
                for (std::size_t distance = 1; distance < seats_.size(); ++distance) {
                    const auto next = static_cast<SeatId>((actor + (action.direction == Choice::counterclockwise ? seats_.size() - distance : distance)) % seats_.size());
                    if (!alive(next) || player(next).faction != WOLF_FACTION) continue;
                    if (player(actor).death_at_night) player(next).death_skills_disabled = true;
                    eliminate({next, DeathCause::patrol, false, true, actor, id});
                    break;
                }
                break;
            }
            case SkillResult::retaliate_against_voters: {
                if (id != SkillId::retaliate_against_voters) throw RuleFailure{FailureKind::skill_callback};
                announce_skill(action);
                reveal(actor);
                std::vector<SeatId> victims;
                if (day_.completed_vote)
                    for (const auto& vote : day_.completed_vote->votes)
                        if (vote.target == actor && vote.submission == VoteSubmission::cast && alive(vote.voter)) victims.push_back(vote.voter);
                const auto wolf_last = [&](SeatId seat) {
                    return definition_.game_template.rules.puffer_good_first && player(seat).faction == WOLF_FACTION;
                };
                std::ranges::sort(victims, {}, [&](SeatId seat) { return std::pair{wolf_last(seat), seat}; });
                for (auto victim : victims) {
                    if (status() != GameStatus::running) break;
                    eliminate({victim, DeathCause::retaliation, false, true, actor, id});
                }
                break;
            }
            default:
                throw RuleFailure{FailureKind::skill_callback};
        }
        return FlowStep::finish_skill;
    }
} // namespace game_logic
