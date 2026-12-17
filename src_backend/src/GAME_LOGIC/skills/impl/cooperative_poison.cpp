#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::cooperative_poison>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        Collaboration collaboration;
        collaboration.invocation = std::make_shared<SkillInvocation>(invocation);
        for (std::uint8_t index = 0; index < invocation.helpers.count; ++index) {
            const auto recipient = invocation.helpers.seats[index];
            if (!game.alive(recipient)) return SkillResult::ineffective;
            // Each swap is its own inverse. Freeze the invitation's original seat for the eventual reply.
            collaboration.responses.emplace(recipient, Collaboration::Response{game.exchanged_target(recipient)});
        }
        game.night_.collaborations.push_back(std::move(collaboration));
        return SkillResult::applied;
    }
} // namespace game_logic
