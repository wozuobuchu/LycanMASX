#include "template_catalog.hpp"
#include "../../GAME_DEF/enum_key_index.hpp"

#include <algorithm>
#include <array>
#include <set>
#include <span>
#include <stdexcept>

namespace game_logic {
    namespace {
        static_assert(std::ranges::all_of(TEMPLATE_CATALOG, [](const auto& preset) {
            return preset.sheriff_badge_explosion == BadgeExplosionPolicy::single ||
                   preset.sheriff_badge_explosion == BadgeExplosionPolicy::double_explosion;
        }));

        static_assert(TEMPLATE_CATALOG.size() + 1 == static_cast<std::size_t>(TemplateId::SIZE));
        static_assert([] {
            for (std::size_t i = 0; i < TEMPLATE_CATALOG.size(); ++i) {
                const auto& preset = TEMPLATE_CATALOG[i];
                if (static_cast<std::size_t>(preset.id) != i + 1 || preset.key.empty()) return false;
                if (preset.witch_self_save == SelfSavePolicy::unconfigured || preset.witch_self_save >= SelfSavePolicy::SIZE) return false;
                std::array<bool, static_cast<std::size_t>(RoleId::SIZE)> seen{};
                unsigned count = 0;
                for (const auto& card : preset.deck) {
                    if (card.role_id <= RoleId::invalid || card.role_id >= RoleId::SIZE || !card.count || seen[static_cast<std::size_t>(card.role_id)]) return false;
                    seen[static_cast<std::size_t>(card.role_id)] = true;
                    count += card.count;
                }
                if (count != preset.player_count) return false;
            }
            return true;
        }());
        // All supported templates use the standard twelve-player time limits.
        constexpr Duration DECISION_TIMEOUT{60000};
        constexpr Duration NIGHT_TIMEOUT{75000};
        constexpr Duration SPEECH_TIMEOUT{180000};
        constexpr Duration SHERIFF_SPEECH_TIMEOUT{210000};
        constexpr Duration SELF_DESTRUCT_LAST_WORDS_TIMEOUT{75000};
        constexpr auto MAX_PHASE_DURATION = std::chrono::minutes{75};
        constexpr std::array NIGHT_ORDER{NightStep::exchange, NightStep::fear, NightStep::devour, NightStep::redirect, NightStep::modifiers, NightStep::idol, NightStep::copy, NightStep::grant, NightStep::transfer, NightStep::dream, NightStep::guard, NightStep::bindings, NightStep::mist, NightStep::wolves, NightStep::conversion, NightStep::extra_attack, NightStep::seer, NightStep::hunt, NightStep::witch};
        static_assert(NIGHT_ORDER.size() == static_cast<std::size_t>(NightStep::SIZE));
        constexpr EnumOrder<NightStep> NIGHT_RANK{NIGHT_ORDER};
        constexpr std::array TIMED_PHASES{
            PhasePolicy{Phase::night_actions, NIGHT_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::sheriff_signup, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::sheriff_speech, SPEECH_TIMEOUT, TimeoutAction::end_speech},
            PhasePolicy{Phase::sheriff_vote, DECISION_TIMEOUT, TimeoutAction::abstain},
            PhasePolicy{Phase::day_speech, SPEECH_TIMEOUT, TimeoutAction::end_speech},
            PhasePolicy{Phase::exile_vote, DECISION_TIMEOUT, TimeoutAction::abstain},
            PhasePolicy{Phase::tie_speech, SPEECH_TIMEOUT, TimeoutAction::end_speech},
            PhasePolicy{Phase::tie_vote, DECISION_TIMEOUT, TimeoutAction::abstain},
            PhasePolicy{Phase::death_skill, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::last_words, SPEECH_TIMEOUT, TimeoutAction::end_speech},
            PhasePolicy{Phase::badge_transfer, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::speech_order, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::collaboration, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::before_exile, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::after_vote, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::alchemy, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::duel_pursuit, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::induced_explosion, DECISION_TIMEOUT, TimeoutAction::pass},
            PhasePolicy{Phase::dream_execution, DECISION_TIMEOUT, TimeoutAction::pass},
        };
        constexpr auto TIMEOUTS = []() consteval {
            std::array<TimeoutAction, static_cast<std::size_t>(Phase::SIZE)> actions{};
            for (const auto& policy : TIMED_PHASES) {
                auto& action = actions.at(static_cast<std::size_t>(policy.phase));
                if (action != TimeoutAction::unconfigured) throw "Duplicate phase policy";
                action = policy.timeout_action;
            }
            return actions;
        }();

        std::vector<SkillId> deck_skills(const GameTemplate& game_template) {
            // Newly granted skills may themselves add capabilities. Each ID enters the work list once.
            EnumSet<SkillId> seen;
            std::vector<SkillId> pending;
            pending.reserve(static_cast<std::size_t>(SkillId::SIZE));
            const auto add = [&](SkillId id) {
                if (id == SkillId::invalid || id >= SkillId::SIZE) throw std::invalid_argument("Invalid derived skill");
                if (seen.insert(id)) pending.push_back(id);
            };
            bool inherits = false;
            for (const auto& card : game_template.deck) {
                const auto& role = role_definition(card.role_id);
                for (auto id : role.initial_skills)
                    add(id);
                inherits |= role.id == RoleId::awakened_lonely_maiden;
            }
            if (inherits) {
                add(SkillId::wolf_attack);
                add(SkillId::self_destruct);
            }
            const auto add_copies = [&] {
                for (const auto& card : game_template.deck)
                    for (auto id : role_definition(card.role_id).copied_skills())
                        add(id);
            };
            if (inherits) add_copies();
            for (std::size_t i = 0; i < pending.size(); ++i) {
                const auto& skill = skill_definition(pending[i]);
                if (skill.copies_roles) add_copies();
                for (auto id : skill.grants)
                    add(id);
            }
            return pending;
        }
        EnumSet<NightStep> required_windows(std::span<const SkillId> skills) {
            EnumSet<NightStep> slots;
            for (auto id : skills) {
                const auto& skill = skill_definition(id);
                if (skill.night_step != NightStep::SIZE) slots.insert(skill.night_step);
                for (auto step : skill.extra_windows)
                    slots.insert(step);
            }
            return slots;
        }
    } // namespace

    std::optional<TemplateId> template_by_key(std::string_view key) noexcept {
        static constexpr game_def::EnumKeyIndex TEMPLATE_IDS{TemplateId::standard, TEMPLATE_CATALOG, &TemplateMetadata::key};
        return TEMPLATE_IDS.find(key);
    }

    void derive_windows(GameTemplate& game_template) {
        auto& rules = game_template.rules;
        rules.night_windows.clear();
        rules.fox_intercepts_victory = false;
        const auto slots = required_windows(deck_skills(game_template));
        for (const auto& card : game_template.deck)
            if (card.role_id == RoleId::cursed_fox) rules.fox_intercepts_victory = true;
        for (auto step : NIGHT_ORDER)
            if (slots.contains(step)) rules.night_windows.push_back(step);
    }

    std::optional<GameDefinition> make_definition(TemplateKey key) noexcept {
        try {
            if (key.id <= TemplateId::invalid || key.id >= TemplateId::SIZE) return {};
            const auto& metadata = TEMPLATE_CATALOG[static_cast<std::size_t>(key.id) - 1];
            if (key.variant != metadata.player_count) return {};
            GameDefinition definition;
            definition.factions = {{GOOD_FACTION, FactionKind::good, "good"}, {WOLF_FACTION, FactionKind::werewolf, "werewolf"}, {FOX_FACTION, FactionKind::independent, "cursed_fox"}};
            auto& game_template = definition.game_template;
            game_template.player_count = metadata.player_count;
            game_template.rules.sheriff_badge_explosion = metadata.sheriff_badge_explosion;
            game_template.deck.assign(metadata.deck.begin(), metadata.deck.end());
            auto& rules = game_template.rules;
            rules.victory_mode = metadata.victory;
            rules.witch_self_save = metadata.witch_self_save;
            rules.simultaneous_guard_save = GuardSavePolicy::die;
            rules.exile_tie = rules.sheriff_tie = TiePolicy::revote;
            rules.unavailable_player = UnavailablePolicy::eliminate_removed;
            rules.sheriff_enabled = metadata.sheriff_enabled;
            rules.reveal_eliminated_roles = metadata.reveal_eliminated;
            rules.death_resolution_order = {DeathCause::wolf_attack, DeathCause::awakened_attack, DeathCause::poison, DeathCause::inspection, DeathCause::hunt, DeathCause::retaliation, DeathCause::backlash, DeathCause::conflict, DeathCause::dream, DeathCause::servant, DeathCause::delayed};
            rules.first_night_attacks = metadata.first_night_actions;
            rules.first_night_charm = metadata.first_night_actions;
            derive_windows(game_template);
            rules.sheriff_speech_duration = SHERIFF_SPEECH_TIMEOUT;
            rules.self_destruct_last_words_duration = SELF_DESTRUCT_LAST_WORDS_TIMEOUT;
            rules.phases.assign(TIMED_PHASES.begin(), TIMED_PHASES.end());
            if (validate_definition(definition) != CommandError::none) return {};
            return definition;
        } catch (...) {
            return {};
        }
    }

    CommandError validate_definition(const GameDefinition& definition) noexcept {
        try {
            const auto& game_template = definition.game_template;
            const auto& rules = game_template.rules;
            if (game_template.player_count < MIN_PLAYERS ||
                game_template.player_count > MAX_PLAYERS) return CommandError::invalid_template;
            if ((rules.victory_mode != VictoryMode::eliminate_opposing_faction && rules.victory_mode != VictoryMode::eliminate_wolves_or_good_group) ||
                rules.witch_self_save == SelfSavePolicy::unconfigured || rules.witch_self_save >= SelfSavePolicy::SIZE ||
                rules.simultaneous_guard_save == GuardSavePolicy::unconfigured || rules.simultaneous_guard_save >= GuardSavePolicy::SIZE ||
                rules.sheriff_badge_explosion == BadgeExplosionPolicy::unconfigured || rules.sheriff_badge_explosion >= BadgeExplosionPolicy::SIZE ||
                rules.exile_tie != TiePolicy::revote || rules.sheriff_tie != TiePolicy::revote ||
                rules.unavailable_player != UnavailablePolicy::eliminate_removed) return CommandError::unsupported_rule;
            if (!rules.ignore_initially_empty_victory_groups) return CommandError::unsupported_rule;
            const auto valid_duration = [](Duration duration) { return duration > Duration::zero() && duration <= MAX_PHASE_DURATION; };
            if (!rules.ordinary_vote_units || !rules.sheriff_vote_units || !valid_duration(rules.sheriff_speech_duration) ||
                !valid_duration(rules.self_destruct_last_words_duration) || rules.night_windows.empty()) return CommandError::invalid_template;
            EnumSet<NightStep> windows;
            for (auto step : rules.night_windows)
                if (!windows.insert(step)) return CommandError::invalid_template;
            if (!std::ranges::is_sorted(rules.night_windows, {}, [](NightStep step) { return NIGHT_RANK[step]; }))
                return CommandError::unsupported_rule;
            EnumSet<DeathCause> causes;
            for (auto cause : rules.death_resolution_order)
                if (cause == DeathCause::none || !causes.insert(cause)) return CommandError::invalid_template;
            if (!causes.contains(DeathCause::wolf_attack) || !causes.contains(DeathCause::poison)) return CommandError::invalid_template;
            EnumSet<Phase> phases;
            for (const auto& policy : rules.phases) {
                if (!phases.insert(policy.phase) || !valid_duration(policy.duration)) return CommandError::invalid_template;
                const auto expected = TIMEOUTS[static_cast<std::size_t>(policy.phase)];
                if (expected == TimeoutAction::unconfigured) return CommandError::invalid_template;
                if (policy.timeout_action != expected) return CommandError::unsupported_rule;
            }
            if (rules.phases.size() != TIMED_PHASES.size()) return CommandError::invalid_template;
            std::set<FactionId> factions;
            for (const auto& faction : definition.factions)
                if (!factions.insert(faction.id).second || faction.id == UNASSIGNED_FACTION ||
                    faction.kind == FactionKind::unassigned || faction.kind >= FactionKind::SIZE ||
                    (faction.id == GOOD_FACTION ? faction.kind != FactionKind::good : faction.id == WOLF_FACTION ? faction.kind != FactionKind::werewolf
                                                                                  : faction.id == FOX_FACTION    ? faction.kind != FactionKind::independent
                                                                                                                 : true)) return CommandError::invalid_template;
            if (!factions.contains(GOOD_FACTION) || !factions.contains(WOLF_FACTION) ||
                (rules.fox_intercepts_victory && !factions.contains(FOX_FACTION))) return CommandError::invalid_template;
            std::size_t total = 0, wolf_count = 0, good_count = 0;
            EnumSet<RoleId> deck_ids;
            for (const auto& card : game_template.deck) {
                if (card.count == 0 || !deck_ids.insert(card.role_id)) return CommandError::invalid_template;
                if (card.role_id == RoleId::invalid) return CommandError::invalid_template;
                const auto& role = role_definition(card.role_id);
                if (!valid_role(role) || !factions.contains(role.initial_faction)) return CommandError::invalid_template;
                total += card.count;
                if (role.initial_faction == WOLF_FACTION) wolf_count += card.count;
                if (role.initial_faction == GOOD_FACTION) good_count += card.count;
            }
            if (total != game_template.player_count || !wolf_count || !good_count) return CommandError::invalid_template;
            const auto skills = deck_skills(game_template);
            for (auto id : skills) {
                const auto& skill = skill_definition(id);
                if (!skill.apply || skill.charge >= SkillCharge::SIZE) return CommandError::invalid_template;
            }
            if (!windows.covers(required_windows(skills))) return CommandError::invalid_template;
            if (deck_ids.contains(RoleId::cursed_fox) && !rules.fox_intercepts_victory) return CommandError::invalid_template;

            return CommandError::none;
        } catch (...) {
            return CommandError::resource_error;
        }
    }
} // namespace game_logic
