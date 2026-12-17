#include "../../GAME_DEF/enum_key_index.hpp"
#include "skill.hpp"

#include <algorithm>
#include <utility>

namespace game_logic {
    namespace {
        template <std::size_t... I>
        consteval auto collect_skills(std::index_sequence<I...>) {
            // Instantiating every ID makes a missing specialization a compile error.
            return std::array{Skill<static_cast<SkillId>(I + 1)>::definition...};
        }

        constexpr auto SKILLS = collect_skills(std::make_index_sequence<static_cast<std::size_t>(SkillId::SIZE) - 1>{});

        constexpr bool valid(const SkillDefinition& skill) {
            if (skill.key.empty() || skill.key == "invalid" || skill.key == "SIZE" || !skill.apply || skill.trigger >= SkillTrigger::SIZE || skill.charge >= SkillCharge::SIZE ||
                skill.night_step > NightStep::SIZE || skill.windows.empty()) return false;
            if (skill.targets.min_targets > skill.targets.max_targets || skill.targets.max_targets > MAX_PLAYERS ||
                !skill.first_night || !skill.max_uses_per_window || skill.max_uses_per_game == 0) return false;
            if (skill.charge == SkillCharge::per_target && (!skill.targets.min_targets ||
                                                            (skill.max_uses_per_game && *skill.max_uses_per_game < skill.targets.min_targets))) return false;
            if ((skill.trigger == SkillTrigger::before_elimination) != (skill.prevents != nullptr)) return false;
            if (skill.input == SkillInput::gift && skill.grants.empty()) return false;
            if (skill.input == SkillInput::helpers && (!skill.max_uses_per_game || *skill.max_uses_per_game > MAX_PLAYERS)) return false;
            if (skill.trigger != SkillTrigger::active && (skill.input != SkillInput::ordinary || skill.group != ChoiceGroup::none)) return false;
            if (skill.input == SkillInput::direction && skill.targets.max_targets) return false;
            if (skill.charge == SkillCharge::deferred && !skill.max_uses_per_game) return false;
            if (skill.timeout > SkillTimeout::random_target || skill.input >= SkillInput::SIZE || skill.group > ChoiceGroup::modifier ||
                skill.mapping > TargetMapping::original || skill.response > DeathResponse::any || skill.history > HistoryPolicy::collaboration) return false;
            if (skill.history == HistoryPolicy::collaboration && skill.input != SkillInput::helpers) return false;
            // Ballots share one tally and must map exactly one original seat through the exchange.
            if (skill.history == HistoryPolicy::team_vote &&
                (skill.night_step != NightStep::wolves || !NIGHT_ACTIONS_WINDOW.covers(skill.windows) ||
                 skill.targets.min_targets != 1 || skill.targets.max_targets != 1 || skill.amplify ||
                 skill.input != SkillInput::ordinary || skill.mapping != TargetMapping::exchange)) return false;
            const bool night = skill.trigger == SkillTrigger::active && skill.windows.contains(Phase::night_actions);
            if (night != (skill.night_step != NightStep::SIZE)) return false;
            if ((skill.input == SkillInput::gift || skill.input == SkillInput::helpers || skill.group != ChoiceGroup::none) && !night) return false;
            if ((skill.trigger == SkillTrigger::night_start || skill.trigger == SkillTrigger::exile_report) && !skill.windows.contains(Phase::night_actions)) return false;
            if (skill.trigger == SkillTrigger::self_destruction && !skill.windows.contains(Phase::day_speech)) return false;
            if ((skill.trigger == SkillTrigger::active && skill.windows.contains(Phase::death_skill)) != (skill.response != DeathResponse::none)) return false;
            if (skill.timeout == SkillTimeout::random_target && (!night || skill.targets.min_targets != 1 ||
                                                                 skill.targets.max_targets != 1 || skill.input != SkillInput::ordinary)) return false;
            for (auto id : skill.grants)
                if (id <= SkillId::invalid || id >= SkillId::SIZE) return false;
            for (auto step : skill.extra_windows)
                if (step >= NightStep::SIZE) return false;
            return true;
        }

        static_assert(std::ranges::all_of(SKILLS, valid), "Invalid skill definition");
        constexpr game_def::EnumKeyIndex SKILL_IDS{SkillId::wolf_attack, SKILLS, &SkillDefinition::key};
    } // namespace

    std::span<const SkillDefinition> builtin_skills() noexcept { return SKILLS; }

    std::optional<SkillId> skill_by_key(std::string_view key) noexcept {
        return SKILL_IDS.find(key);
    }
} // namespace game_logic
