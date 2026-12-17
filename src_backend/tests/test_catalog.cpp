#include "test_catalog.hpp"

#include <algorithm>

namespace {
    thread_local rule_test::TestCatalog* current = nullptr;
}
namespace rule_test {
    using namespace game_logic;
    TestCatalog::TestCatalog() : parent(current), roles(parent ? parent->roles : ROLE_CATALOG) {
        if (parent) {
            skills = parent->skills;
            hooks = parent->hooks;
        } else {
            std::ranges::copy(builtin_skills(), skills.begin());
        }
        current = this;
    }
    TestCatalog::~TestCatalog() { current = parent; }
    TestCatalog::Hook& TestCatalog::replace(SkillId id) {
        skill(id).apply = [](SkillContext& context) {
            return current->hooks.at(static_cast<std::size_t>(context.action.skill_id))(context);
        };
        return hooks.at(static_cast<std::size_t>(id));
    }
    SkillResult TestCatalog::original(SkillContext& context) {
        return builtin_skills()[static_cast<std::size_t>(context.action.skill_id) - 1].apply(context);
    }
} // namespace rule_test

namespace game_logic {
    const RoleDefinition& role_definition(RoleId id) {
        return current ? current->role(id) : ROLE_CATALOG.at(static_cast<std::size_t>(id) - 1);
    }
    const SkillDefinition& skill_definition(SkillId id) {
        if (id <= SkillId::invalid || id >= SkillId::SIZE) throw std::out_of_range("skill id");
        return current ? current->skill(id) : builtin_skills()[static_cast<std::size_t>(id) - 1];
    }
} // namespace game_logic
