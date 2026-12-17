#include "roles/role.hpp"

#include <stdexcept>

namespace game_logic {
    const RoleDefinition& role_definition(RoleId id) {
        return ROLE_CATALOG.at(static_cast<std::size_t>(id) - 1);
    }

    const SkillDefinition& skill_definition(SkillId id) {
        if (id <= SkillId::invalid || id >= SkillId::SIZE) throw std::out_of_range("skill id");
        return builtin_skills()[static_cast<std::size_t>(id) - 1];
    }
} // namespace game_logic
