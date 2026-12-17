#include "../skill_context.hpp"

#include <algorithm>

namespace game_logic {
    CommandError Skill<SkillId::retaliate_against_voters>::check(const Game& g, SeatId actor, const UseSkill&, const SkillState&) {
        if (!g.day_.completed_vote || std::ranges::none_of(g.day_.completed_vote->votes, [&](const auto& vote) {
                return vote.submission == VoteSubmission::cast && vote.target == actor && g.alive(vote.voter);
            })) return CommandError::skill_unavailable;
        return CommandError::none;
    }

    SkillResult Skill<SkillId::retaliate_against_voters>::apply(SkillContext& context) {
        const auto& game = context.game;
        const auto actor = context.action.actor;
        auto& victims = context.effect.victims;
        if (game.day_.completed_vote)
            for (const auto& vote : game.day_.completed_vote->votes)
                if (vote.target == actor && vote.submission == VoteSubmission::cast && game.alive(vote.voter)) victims.remember(vote.voter);
        std::sort(victims.seats.begin(), victims.seats.begin() + victims.count, [&](SeatId a, SeatId b) {
            const auto wolf_last = [&](SeatId seat) {
                return game.definition_.game_template.rules.puffer_good_first && game.player(seat).faction == WOLF_FACTION;
            };
            return std::pair{wolf_last(a), a} < std::pair{wolf_last(b), b};
        });
        context.effect.cause = DeathCause::retaliation;
        return SkillResult::pending;
    }
} // namespace game_logic
