#include "../src/GAME_DEF/enum_key_index.hpp"
#include "../src/GAME_LOGIC/templates/template_catalog.hpp"

#include <algorithm>
#include <stdexcept>
#include <type_traits>

using namespace game_logic;

static_assert(std::is_same_v<decltype(skill_definition(SkillId::dream)), const SkillDefinition&>);
static_assert(std::is_same_v<decltype(role_definition(RoleId::seer)), const RoleDefinition&>);

namespace {
    // Sorting the lookup index must not change numeric IDs, including ID zero.
    constexpr auto KEYS = std::to_array<std::string_view>({"z", "a", "abc", "ab"});
    constexpr game_def::EnumKeyIndex IDS{NightStep::guard, KEYS};
    static_assert(IDS.find("z") == NightStep::guard && IDS.find("a") == NightStep::wolves);
    static_assert(IDS.find("ab") == NightStep::witch && IDS.find("abc") == NightStep::seer);
    static_assert(!IDS.find("") && !IDS.find("A") && !IDS.find("b") && !IDS.find("zz"));

    void check(bool ok) {
        if (!ok) throw std::runtime_error("inconsistent built-in catalog");
    }

    template <class Id>
    void reject_sentinels(const auto& lookup) {
        for (auto id : {Id::invalid, Id::SIZE}) {
            try {
                lookup(id);
                check(false);
            } catch (const std::out_of_range&) {
            }
        }
    }
} // namespace

int main() {
    reject_sentinels<SkillId>(skill_definition);
    reject_sentinels<RoleId>(role_definition);
    for (const auto key : {"", "invalid", "SIZE", "!", "zzzzzz"}) {
        check(!skill_by_key(key) && !role_by_key(key) && !template_by_key(key));
    }
    check(!skill_by_key(std::string_view{"dream\0suffix", 12}) && !role_by_key("Seer") && !template_by_key("standard "));
    check(!make_definition({TemplateId::invalid, 12}) && !make_definition({TemplateId::SIZE, 12}));

    const auto skills = builtin_skills();
    check(skills.size() + 1 == static_cast<std::size_t>(SkillId::SIZE));
    for (std::size_t i = 0; i < skills.size(); ++i) {
        const auto id = static_cast<SkillId>(i + 1);
        const auto& entry = skill_definition(id);
        check(&entry == &skills[i] && skill_by_key(entry.key) == id && entry.apply);
    }
    for (const auto& role : ROLE_CATALOG) {
        check(role_by_key(role.key) == role.id && &role_definition(role.id) == &role);
        for (auto id : role.initial_skills)
            check(skill_definition(id).apply != nullptr);
        for (auto id : role.copied_skills())
            check(skill_definition(id).apply != nullptr);
    }
    for (const auto& preset : TEMPLATE_CATALOG) {
        check(template_by_key(preset.key) == preset.id);
        const auto definition = make_definition({preset.id, preset.player_count});
        check(definition && validate_definition(*definition) == CommandError::none);
        const auto& game = definition->game_template;
        const RuleIndex index(game.rules);
        for (std::size_t i = 0; i < game.rules.night_windows.size(); ++i)
            check(index.night[game.rules.night_windows[i]] == i);
        for (const auto& policy : game.rules.phases)
            check(index.durations.at(static_cast<std::size_t>(policy.phase)) == policy.duration);
        check(std::ranges::equal(game.deck, preset.deck, [](const auto& a, const auto& b) {
            return a.role_id == b.role_id && a.count == b.count;
        }));
        check(game.rules.sheriff_enabled == preset.sheriff_enabled && game.rules.victory_mode == preset.victory);
        check(game.rules.sheriff_badge_explosion == preset.sheriff_badge_explosion);
        check(game.rules.witch_self_save == preset.witch_self_save);
        check(game.rules.reveal_eliminated_roles == preset.reveal_eliminated);
        check(game.rules.first_night_attacks == preset.first_night_actions && game.rules.first_night_charm == preset.first_night_actions);
        check(!make_definition({preset.id, 0}) && !preset.deck.empty());
    }

    auto definition = make_definition({TemplateId::six_player_open, 6}).value();
    auto& rules = definition.game_template.rules;
    rules.death_resolution_order = {DeathCause::poison, DeathCause::wolf_attack};
    std::ranges::reverse(rules.phases);
    rules.phases.front().duration = Duration{4567};
    check(validate_definition(definition) == CommandError::none);
    const RuleIndex custom(rules);
    check(custom.deaths[DeathCause::poison] < custom.deaths[DeathCause::wolf_attack]);
    check(custom.deaths[DeathCause::hunt] == custom.deaths[DeathCause::inspection]);
    check(custom.deaths[DeathCause::hunt] > custom.deaths[DeathCause::wolf_attack]);
    check(custom.durations[static_cast<std::size_t>(rules.phases.front().phase)] == Duration{4567});
    check(!custom.night.contains(NightStep::fear) && !custom.night.contains(NightStep::SIZE));
    auto duplicate = definition;
    duplicate.game_template.rules.phases.back() = rules.phases.front();
    check(validate_definition(duplicate) == CommandError::invalid_template);
    rules.phases.front().phase = Phase::SIZE;
    check(validate_definition(definition) == CommandError::invalid_template);
}
