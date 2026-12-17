#pragma once

#include "../src/GAME_LOGIC/skills/skill_context.hpp"
#include <functional>

namespace rule_test {
    /** @brief Replace definitions for one synchronous scenario. Nested scopes inherit and restore their parent. */
    struct TestCatalog {
        using Hook = std::function<game_logic::SkillHandler>;
        TestCatalog();
        TestCatalog(const TestCatalog&) = delete;
        TestCatalog& operator=(const TestCatalog&) = delete;
        ~TestCatalog();

        game_logic::RoleDefinition& role(game_logic::RoleId id) { return roles.at(static_cast<std::size_t>(id) - 1); }
        game_logic::SkillDefinition& skill(game_logic::SkillId id) { return skills.at(static_cast<std::size_t>(id) - 1); }
        Hook& replace(game_logic::SkillId id);
        static game_logic::SkillResult original(game_logic::SkillContext& context);

    private:
        TestCatalog* parent;
        std::array<game_logic::RoleDefinition, game_logic::ROLE_CATALOG.size()> roles;
        std::array<game_logic::SkillDefinition, static_cast<std::size_t>(game_logic::SkillId::SIZE) - 1> skills{};
        std::array<Hook, static_cast<std::size_t>(game_logic::SkillId::SIZE)> hooks{};
    };
} // namespace rule_test
