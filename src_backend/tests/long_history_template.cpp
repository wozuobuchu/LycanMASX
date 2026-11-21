#include "../src/GAME_LOGIC/skills/skill_registry.hpp"
#include "../src/GAME_LOGIC/templates/template_catalog.hpp"

namespace game_logic {
    // The fixture links the unmodified built-in catalogue under this name.
    std::optional<GameDefinition> make_builtin_definition(TemplateKey key) noexcept;

    std::optional<GameDefinition> make_definition(TemplateKey key) noexcept {
        try {
            auto result = make_builtin_definition(key);
            if (!result) return {};
            auto registry = std::make_shared<SkillRegistry>(*result->skills);
            // Seed a long knowledge history using the ordinary inspection effect. The
            // client still requests and receives the result through the real room and I/O loops.
            registry->at(SkillId::inspect_alignment).handler = [](auto game, auto action, auto parameters) {
                constexpr std::size_t OBSERVATIONS = 16000;
                for (std::size_t i = 0; i < OBSERVATIONS; ++i) {
                    auto observed = SkillCatalog::registry()->at(action->skill_id).handler(game, action, parameters);
                    if (observed.error != CommandError::none) return observed;
                }
                return CommandResult{CommandError::none, true};
            };
            result->skills = std::move(registry);
            return result;
        } catch (...) {
            return {};
        }
    }
} // namespace game_logic
