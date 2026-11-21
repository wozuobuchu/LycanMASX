#pragma once
#include "skill_definition.hpp"
#include <map>

namespace game_logic {
    /** @brief Every implemented handler, validated and frozen before room workers start. */
    using SkillRegistry = std::map<SkillId, SkillDefinition>;
    /** @brief Startup registry shared read-only; initialization runs outside every AOP scope. */
    class SkillCatalog {
    public:
        /** @brief Build and validate once, caching failure. @return False on any incomplete registration or allocation failure. */
        static bool initialize() noexcept;
        /** @brief Read the startup map. @return Immutable registry or null before successful initialization. */
        static std::shared_ptr<const SkillRegistry> registry() noexcept { return registry_; }

    private:
        inline static std::shared_ptr<const SkillRegistry> registry_;
    };
} // namespace game_logic
