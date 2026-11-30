#include "skill_registry.hpp"
#include "builtin_skill_rules.hpp"
#include "skill_schedule.hpp"

namespace game_logic {
    namespace {
        // Gameplay groups can be reordered in the authoring table without changing ID lookup.
        constexpr auto BY_ID = [] {
            std::array<const BuiltinSkillRule*, static_cast<std::size_t>(SkillId::SIZE)> index{};
            for (const auto& rule : BUILTIN_SKILL_RULES) index.at(static_cast<std::size_t>(rule.id)) = &rule;
            return index;
        }();
        static_assert(std::size(BUILTIN_SKILL_RULES) + 1 == BY_ID.size());
        static_assert([] {
            if (BY_ID.front()) return false;
            for (std::size_t i = 1; i < BY_ID.size(); ++i) {
                if (!BY_ID[i]) return false;
                const auto& rule = *BY_ID[i];
                if (!rule.effect || rule.key.empty() || rule.windows.empty() || rule.trigger >= SkillTrigger::SIZE ||
                    rule.charge >= SkillCharge::SIZE || rule.night_step > NightStep::SIZE) return false;
                for (const auto window : rule.windows)
                    if (window >= Phase::SIZE) return false;
                for (std::size_t j = 1; j < i; ++j)
                    if (BY_ID[i]->key == BY_ID[j]->key) return false;
            }
            return true;
        }(), "Invalid built-in skill ID, key, effect, schedule or charge policy");
    } // namespace

    bool SkillCatalog::initialize() noexcept {
        static const bool initialized = []() noexcept {
            try {
                auto table = std::make_shared<SkillRegistry>();
                for (const auto& rule : BUILTIN_SKILL_RULES) {
                    auto [it, inserted] = table->try_emplace(rule.id);
                    if (!inserted) return false;

                    auto& entry = it->second;
                    entry.id = rule.id;
                    entry.key = rule.key;
                    entry.display_name = rule.key;
                    entry.priority = rule.priority;
                    entry.triggers = {rule.trigger};
                    entry.windows.assign(rule.windows.begin(), rule.windows.end());
                    entry.parameters = std::make_shared<const SkillParameters>(rule.parameters);
                    entry.handler = [effect = rule.effect](std::shared_ptr<Game> game, std::shared_ptr<const SkillInvocation> invocation,
                                                           std::shared_ptr<const SkillParameters>) {
                        return effect(*game, *invocation);
                    };
                    entry.charge = rule.charge;
                }

                registry_ = std::move(table);
                return true;
            } catch (...) {
                return false;
            }
        }();
        return initialized;
    }
    NightStep night_step_for(SkillId id) noexcept {
        const auto index = static_cast<std::size_t>(id);
        return index < BY_ID.size() && BY_ID[index] ? BY_ID[index]->night_step : NightStep::SIZE;
    }
} // namespace game_logic
