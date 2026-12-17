#include "../src/GAME_LOGIC/skills/skill_context.hpp"

namespace game_logic {
    const RoleDefinition& role_definition(RoleId id) {
        return ROLE_CATALOG.at(static_cast<std::size_t>(id) - 1);
    }
    const SkillDefinition& skill_definition(SkillId id) {
        if (id <= SkillId::invalid || id >= SkillId::SIZE) throw std::out_of_range("skill id");
        // Only this network fixture links the long-history provider. Workers share immutable definitions.
        static constexpr auto inspection = [] {
            auto skill = Skill<SkillId::inspect_alignment>::definition;
            skill.apply = [](SkillContext& context) {
                constexpr std::size_t OBSERVATIONS = 16000;
                for (std::size_t i = 0; i < OBSERVATIONS; ++i)
                    if (Skill<SkillId::inspect_alignment>::apply(context) == SkillResult::failed) return SkillResult::failed;
                return SkillResult::applied;
            };
            return skill;
        }();
        return id == SkillId::inspect_alignment ? inspection : builtin_skills()[static_cast<std::size_t>(id) - 1];
    }
} // namespace game_logic
