#include "../skill_context.hpp"

namespace game_logic {
    bool Skill<SkillId::awakened_exile_immunity>::prevents(const Game&, const DeathSource& death, const SkillState&, const DeathPreview*) {
        return death.cause == DeathCause::exile;
    }

    SkillResult Skill<SkillId::awakened_exile_immunity>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        const auto instance = invocation.skill.lock();
        game.announce_skill(invocation);
        game.reveal(actor);
        if (auto body = game.companion_skill(actor, *instance, SkillId::secret_body)) body->remaining_uses = std::uint16_t{0};
        return SkillResult::applied;
    }
} // namespace game_logic
