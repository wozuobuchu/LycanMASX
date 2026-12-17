#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::seal_deities>::apply(SkillContext& context) {
        auto& game = context.game;
        game.persistent_.sealed_night = static_cast<std::uint16_t>(game.state_.phase.night + 1);
        return SkillResult::applied;
    }
} // namespace game_logic
