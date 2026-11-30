#include "template_catalog.hpp"

#include <algorithm>
#include <array>
#include <set>

#include "../skills/skill_schedule.hpp"
#include "../skills/skill_registry.hpp"

namespace game_logic {
    namespace {
        static_assert(std::ranges::all_of(TEMPLATE_CATALOG, [](const auto& preset) {
            return preset.sheriff_badge_explosion == BadgeExplosionPolicy::single ||
                   preset.sheriff_badge_explosion == BadgeExplosionPolicy::double_explosion;
        }));

        // All supported templates use the standard twelve-player time limits.
        constexpr Duration DECISION_TIMEOUT{60000};
        constexpr Duration NIGHT_TIMEOUT{75000};
        constexpr Duration SPEECH_TIMEOUT{180000};
        constexpr Duration SHERIFF_SPEECH_TIMEOUT{210000};
        constexpr Duration SELF_DESTRUCT_LAST_WORDS_TIMEOUT{75000};
        constexpr auto MAX_PHASE_DURATION = std::chrono::minutes{75};
        constexpr std::array NIGHT_ORDER{NightStep::exchange, NightStep::fear, NightStep::devour, NightStep::redirect, NightStep::modifiers, NightStep::idol, NightStep::copy, NightStep::grant, NightStep::transfer, NightStep::dream, NightStep::guard, NightStep::bindings, NightStep::mist, NightStep::wolves, NightStep::extra_attack, NightStep::seer, NightStep::hunt, NightStep::witch};
        constexpr std::array TIMED_PHASES{
            Phase::night_actions, Phase::sheriff_signup, Phase::sheriff_speech, Phase::sheriff_vote,
            Phase::day_speech, Phase::exile_vote, Phase::tie_speech, Phase::tie_vote,
            Phase::death_skill, Phase::last_words, Phase::badge_transfer, Phase::speech_order,
            Phase::collaboration, Phase::before_exile, Phase::after_vote, Phase::alchemy
        };
        constexpr bool valid_victory_group(FactionId initial_faction, VictoryGroup group) noexcept {
            return (initial_faction == GOOD_FACTION && (group == VictoryGroup::villager || group == VictoryGroup::deity)) ||
                   (initial_faction == WOLF_FACTION && group == VictoryGroup::werewolf) ||
                   (initial_faction == FOX_FACTION && group == VictoryGroup::independent);
        }
        bool valid_parameters(SkillId id, const SkillParameters& parameters) noexcept {
            const auto catalog = SkillCatalog::registry();
            if (!catalog || !catalog->contains(id)) return false;
            const auto& base = *catalog->at(id).parameters;
            // Callbacks have fixed input shapes; unsupported arities must never reach array access.
            if (parameters.targets.min_targets != base.targets.min_targets || parameters.targets.max_targets != base.targets.max_targets ||
                parameters.targets.allow_duplicates || parameters.targets.allow_eliminated || parameters.first_night == 0 ||
                !parameters.max_uses_per_window || *parameters.max_uses_per_window > 1) return false;
            if ((id == SkillId::cooperative_poison || id == SkillId::secret_body || id == SkillId::awakened_exile_immunity ||
                 id == SkillId::copy_skill || id == SkillId::transfer_claw) &&
                parameters.max_uses_per_game != base.max_uses_per_game) return false;
            if (id == SkillId::awakened_shoot && (!parameters.max_uses_per_game || *parameters.max_uses_per_game > 2)) return false;
            return true;
        }
        std::set<SkillId> deck_skills(const GameTemplate& game_template, const std::vector<RoleDefinition>& roles) {
            std::set<SkillId> skills;
            std::vector<const RoleDefinition*> dealt_roles;
            for (const auto& card : game_template.deck) {
                const auto role = std::find_if(roles.begin(), roles.end(), [&](const auto& entry) { return entry.id == card.role_id; });
                if (role == roles.end()) continue;
                dealt_roles.push_back(&*role);
                skills.insert(role->initial_skills.begin(), role->initial_skills.end());
            }
            const bool has_heir = std::ranges::any_of(dealt_roles, [](const auto* role) { return role->id == RoleId::awakened_lonely_maiden; });
            if (has_heir) skills.insert({SkillId::wolf_attack, SkillId::self_destruct});
            if (skills.contains(SkillId::copy_skill) || has_heir)
                for (const auto* role : dealt_roles) {
                    const auto copied = copied_skills(*role);
                    skills.insert(copied.begin(), copied.end());
                }
            if (skills.contains(SkillId::grant_skill)) skills.insert(MERCHANT_GIFTS.begin(), MERCHANT_GIFTS.end());
            if (skills.contains(SkillId::amplify)) skills.insert(SkillId::awakened_attack);
            if (skills.contains(SkillId::transfer_claw)) skills.insert(SkillId::shoot);
            return skills;
        }
        std::set<NightStep> required_windows(const std::set<SkillId>& skills) {
            std::set<NightStep> slots;
            for (auto id : skills)
                if (const auto step = night_step_for(id); step != NightStep::SIZE) slots.insert(step);
            // Preserve the fixed copy schedule even when this deck cannot grant a particular ability.
            if (skills.contains(SkillId::copy_skill)) {
                slots.insert({NightStep::guard, NightStep::seer, NightStep::witch, NightStep::extra_attack});
            }
            return slots;
        }
    } // namespace

    void derive_windows(GameTemplate& game_template, const std::vector<RoleDefinition>& roles) {
        auto& rules = game_template.rules;
        rules.night_windows.clear();
        rules.fox_intercepts_victory = false;
        const auto slots = required_windows(deck_skills(game_template, roles));
        for (const auto& card : game_template.deck)
            if (card.role_id == RoleId::cursed_fox) rules.fox_intercepts_victory = true;
        for (auto step : NIGHT_ORDER)
            if (slots.contains(step)) rules.night_windows.push_back(step);
    }

    std::optional<GameDefinition> make_definition(TemplateKey key) noexcept {
        try {
            const auto metadata = std::ranges::find(TEMPLATE_CATALOG, key.id, &TemplateMetadata::id);
            if (metadata == TEMPLATE_CATALOG.end() || key.variant != metadata->player_count || !SkillCatalog::registry()) return {};
            GameDefinition definition;
            definition.skills = SkillCatalog::registry();
            definition.roles = make_roles();
            definition.factions = {{GOOD_FACTION, FactionKind::good, "good"}, {WOLF_FACTION, FactionKind::werewolf, "werewolf"}, {FOX_FACTION, FactionKind::independent, "cursed_fox"}};
            auto& game_template = definition.game_template;
            game_template.player_count = metadata->player_count;
            game_template.display_name = metadata->display_name;
            game_template.rules.sheriff_badge_explosion = metadata->sheriff_badge_explosion;
            if (key.id == TemplateId::standard) game_template.deck.assign(STANDARD_12_DECK.begin(), STANDARD_12_DECK.end());
            if (key.id == TemplateId::wolf_king_guard) game_template.deck.assign(WOLF_KING_GUARD_12_DECK.begin(), WOLF_KING_GUARD_12_DECK.end());
            if (key.id == TemplateId::white_wolf_king_guard) game_template.deck.assign(WHITE_WOLF_KING_GUARD_12_DECK.begin(), WHITE_WOLF_KING_GUARD_12_DECK.end());
            if (key.id == TemplateId::six_player_open) game_template.deck.assign(SIX_PLAYER_OPEN_DECK.begin(), SIX_PLAYER_OPEN_DECK.end());
            switch (key.id) {
                case TemplateId::wolf_king_dream_weaver:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::dream_weaver, 1}};
                    break;
                case TemplateId::wolf_beauty_knight:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::knight, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::gargoyle_gravekeeper:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::gargoyle, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::gravekeeper, 1}};
                    break;
                case TemplateId::dark_knight:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::dark_knight, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::red_moon_demon_hunter:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::red_moon_apostle, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::demon_hunter, 1}, {RoleId::fool, 1}};
                    break;
                case TemplateId::nightmare:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::nightmare, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::dream_weaver, 1}};
                    break;
                case TemplateId::pure_white_night:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_witch, 1}, {RoleId::pure_white_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::eternal_order:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::time_wolf_consort, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::order_prince, 1}};
                    break;
                case TemplateId::mist_raven:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::raven_claw_wolf, 1}, {RoleId::seer, 1}, {RoleId::fool, 1}, {RoleId::dream_weaver, 1}, {RoleId::alchemist, 1}};
                    break;
                case TemplateId::time_wave:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::night_mentor, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::day_scholar, 1}};
                    break;
                case TemplateId::chasing_sunlight:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::sun_devouring_maid, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::light_count, 1}};
                    break;
                case TemplateId::magician:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::magician, 1}};
                    break;
                case TemplateId::miracle_merchant:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::miracle_merchant, 1}};
                    break;
                case TemplateId::mirror_mystery:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_hidden_wolf, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::awakening_night:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::night_noble, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::demon_hunter, 1}, {RoleId::awakened_fool, 1}};
                    break;
                case TemplateId::scent_fate:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::scent_phantom, 1}, {RoleId::awakened_seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::awakened_wolf_king:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_king, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::miracle_merchant, 1}};
                    break;
                case TemplateId::awakened_witch:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_king, 1}, {RoleId::seer, 1}, {RoleId::awakened_witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}};
                    break;
                case TemplateId::night_stars:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 4}, {RoleId::awakened_wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::guard, 1}, {RoleId::awakened_hunter, 1}};
                    break;
                case TemplateId::lonely_maiden:
                    game_template.deck = {{RoleId::werewolf, 4}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::guard, 1}, {RoleId::lonely_maiden, 1}};
                    break;
                case TemplateId::animal_dream:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::wolf_beauty, 1}, {RoleId::alpaca, 4}, {RoleId::white_cat, 1}, {RoleId::pufferfish, 1}, {RoleId::bear, 1}, {RoleId::fox, 1}};
                    break;
                case TemplateId::cloud_investigation:
                    game_template.deck = {{RoleId::awakened_hidden_wolf, 1}, {RoleId::hidden_wolf, 1}, {RoleId::wolf_beauty, 1}, {RoleId::seer, 1}, {RoleId::awakened_seer, 1}, {RoleId::pure_white_maiden, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::gravekeeper, 1}, {RoleId::lonely_maiden, 1}, {RoleId::cursed_fox, 1}};
                    break;
                case TemplateId::salon_night:
                    game_template.deck = {{RoleId::werewolf, 1}, {RoleId::awakened_wolf_beauty, 1}, {RoleId::sun_devouring_maid, 1}, {RoleId::time_wolf_consort, 1}, {RoleId::awakened_seer, 1}, {RoleId::mirror_maiden, 1}, {RoleId::witch, 1}, {RoleId::miracle_merchant, 1}, {RoleId::dream_weaver, 1}, {RoleId::cursed_fox, 1}, {RoleId::demon_hunter, 2}};
                    break;
                case TemplateId::awakened_lonely_maiden:
                    game_template.deck = {{RoleId::werewolf, 3}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::awakened_lonely_maiden, 1}};
                    break;
                case TemplateId::twelve_awakened_lonely_maiden:
                    game_template.deck = {{RoleId::werewolf, 4}, {RoleId::villager, 3}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::dream_weaver, 1}, {RoleId::hunter, 1}, {RoleId::awakened_lonely_maiden, 1}};
                    break;
                case TemplateId::cursed_fox_crow:
                    game_template.deck = {{RoleId::werewolf, 2}, {RoleId::wolf_king, 1}, {RoleId::villager, 4}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::hunter, 1}, {RoleId::crow, 1}, {RoleId::cursed_fox, 1}};
                    break;
                case TemplateId::ten_knight_white_wolf_king:
                    game_template.deck = {{RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::knight, 1}, {RoleId::fool, 1}, {RoleId::villager, 3}, {RoleId::werewolf, 2}, {RoleId::white_wolf_king, 1}};
                    break;
                case TemplateId::ten_miracle_merchant:
                    game_template.deck = {{RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::miracle_merchant, 1}, {RoleId::villager, 4}, {RoleId::werewolf, 2}, {RoleId::wolf_king, 1}};
                    break;
                default:
                    break;
            }
            const bool small = key.id == TemplateId::six_player_open;
            auto& rules = game_template.rules;
            rules.victory_mode = small ? VictoryMode::eliminate_opposing_faction : VictoryMode::eliminate_wolves_or_good_group;
            rules.witch_self_save = SelfSavePolicy::forbidden;
            rules.simultaneous_guard_save = GuardSavePolicy::die;
            rules.exile_tie = rules.sheriff_tie = TiePolicy::revote;
            rules.unavailable_player = UnavailablePolicy::eliminate_removed;
            rules.sheriff_enabled = metadata->sheriff_enabled;
            rules.reveal_eliminated_roles = small;
            rules.death_resolution_order = {DeathCause::wolf_attack, DeathCause::awakened_attack, DeathCause::poison, DeathCause::inspection, DeathCause::hunt, DeathCause::retaliation, DeathCause::backlash, DeathCause::conflict, DeathCause::dream, DeathCause::servant, DeathCause::delayed};
            rules.first_night_attacks = key.id != TemplateId::animal_dream;
            rules.first_night_charm = key.id != TemplateId::animal_dream;
            derive_windows(game_template, definition.roles);
            rules.sheriff_speech_duration = SHERIFF_SPEECH_TIMEOUT;
            rules.self_destruct_last_words_duration = SELF_DESTRUCT_LAST_WORDS_TIMEOUT;
            for (const auto phase : TIMED_PHASES) {
                auto timeout = DECISION_TIMEOUT;
                auto action = TimeoutAction::pass;
                if (phase == Phase::night_actions) timeout = NIGHT_TIMEOUT;
                if (phase == Phase::day_speech || phase == Phase::sheriff_speech || phase == Phase::tie_speech || phase == Phase::last_words) {
                    timeout = SPEECH_TIMEOUT;
                    action = TimeoutAction::end_speech;
                }
                if (phase == Phase::sheriff_vote || phase == Phase::exile_vote || phase == Phase::tie_vote) action = TimeoutAction::abstain;
                rules.phases.push_back({phase, timeout, action});
            }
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
            if (!definition.skills || game_template.player_count < MIN_PLAYERS ||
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
            std::set<NightStep> windows;
            for (auto step : rules.night_windows)
                if (step >= NightStep::SIZE || !windows.insert(step).second) return CommandError::invalid_template;
            if (!std::is_sorted(rules.night_windows.begin(), rules.night_windows.end(), [](auto left, auto right) {
                    return std::find(NIGHT_ORDER.begin(), NIGHT_ORDER.end(), left) < std::find(NIGHT_ORDER.begin(), NIGHT_ORDER.end(), right);
                })) return CommandError::unsupported_rule;
            std::set<DeathCause> causes;
            for (auto cause : rules.death_resolution_order)
                if (cause <= DeathCause::none || cause >= DeathCause::SIZE || !causes.insert(cause).second) return CommandError::invalid_template;
            if (!causes.contains(DeathCause::wolf_attack) || !causes.contains(DeathCause::poison)) return CommandError::invalid_template;
            std::set<Phase> phases;
            for (const auto& policy : rules.phases) {
                if (std::find(TIMED_PHASES.begin(), TIMED_PHASES.end(), policy.phase) == TIMED_PHASES.end() ||
                    !phases.insert(policy.phase).second || !valid_duration(policy.duration)) return CommandError::invalid_template;
                const auto expected = policy.phase == Phase::sheriff_vote || policy.phase == Phase::exile_vote || policy.phase == Phase::tie_vote ? TimeoutAction::abstain : policy.phase == Phase::day_speech || policy.phase == Phase::sheriff_speech || policy.phase == Phase::tie_speech || policy.phase == Phase::last_words ? TimeoutAction::end_speech
                                                                                                                                                                                                                                                                                                                                  : TimeoutAction::pass;
                if (policy.timeout_action != expected) return CommandError::unsupported_rule;
            }
            if (phases.size() != TIMED_PHASES.size()) return CommandError::invalid_template;
            std::set<FactionId> factions;
            for (const auto& faction : definition.factions)
                if (!factions.insert(faction.id).second || faction.id == UNASSIGNED_FACTION ||
                    faction.kind == FactionKind::unassigned || faction.kind >= FactionKind::SIZE ||
                    (faction.id == GOOD_FACTION ? faction.kind != FactionKind::good : faction.id == WOLF_FACTION ? faction.kind != FactionKind::werewolf
                                                                                  : faction.id == FOX_FACTION    ? faction.kind != FactionKind::independent
                                                                                                                 : true)) return CommandError::invalid_template;
            if (!factions.contains(GOOD_FACTION) || !factions.contains(WOLF_FACTION) ||
                (rules.fox_intercepts_victory && !factions.contains(FOX_FACTION))) return CommandError::invalid_template;
            for (const auto& [id, skill] : *definition.skills)
                if (id <= SkillId::invalid || id >= SkillId::SIZE || id != skill.id || !skill.handler || !skill.parameters ||
                    skill.charge >= SkillCharge::SIZE || !valid_parameters(id, *skill.parameters) || skill.key.empty() || skill.triggers.empty() || skill.windows.empty() ||
                    std::any_of(skill.windows.begin(), skill.windows.end(), [](auto phase) { return phase >= Phase::SIZE; }) ||
                    std::any_of(skill.triggers.begin(), skill.triggers.end(), [](auto trigger) { return trigger >= SkillTrigger::SIZE; })) return CommandError::invalid_template;
            std::set<RoleId> role_ids;
            for (const auto& role : definition.roles) {
                if (role.id <= RoleId::invalid || role.id >= RoleId::SIZE || !role_ids.insert(role.id).second ||
                    !factions.contains(role.initial_faction) || !valid_victory_group(role.initial_faction, role.victory_group))
                    return CommandError::invalid_template;
                std::set<SkillId> bindings;
                for (auto id : role.initial_skills)
                    if (!definition.skills->contains(id) || !bindings.insert(id).second) return CommandError::invalid_template;
            }
            std::size_t total = 0, wolf_count = 0, good_count = 0;
            std::set<RoleId> deck_ids;
            for (const auto& card : game_template.deck) {
                if (card.count == 0 || !deck_ids.insert(card.role_id).second) return CommandError::invalid_template;
                const auto role = std::find_if(definition.roles.begin(), definition.roles.end(), [&](const auto& entry) { return entry.id == card.role_id; });
                if (role == definition.roles.end()) return CommandError::invalid_template;
                total += card.count;
                if (role->initial_faction == WOLF_FACTION) wolf_count += card.count;
                if (role->initial_faction == GOOD_FACTION) good_count += card.count;
            }
            if (total != game_template.player_count || !wolf_count || !good_count) return CommandError::invalid_template;
            const auto skills = deck_skills(game_template, definition.roles);
            for (auto id : skills)
                if (!definition.skills->contains(id)) return CommandError::invalid_template;
            for (auto step : required_windows(skills))
                if (!windows.contains(step)) return CommandError::invalid_template;
            if (deck_ids.contains(RoleId::cursed_fox) && !rules.fox_intercepts_victory) return CommandError::invalid_template;

            std::set<std::pair<RoleId, SkillId>> overrides;
            for (const auto& entry : game_template.skill_overrides) {
                const auto role = std::find_if(definition.roles.begin(), definition.roles.end(), [&](const auto& item) { return item.id == entry.role_id; });
                if (role == definition.roles.end() || std::find(role->initial_skills.begin(), role->initial_skills.end(), entry.skill_id) == role->initial_skills.end() ||
                    !entry.parameters || !valid_parameters(entry.skill_id, *entry.parameters) || !overrides.emplace(entry.role_id, entry.skill_id).second) return CommandError::invalid_template;
            }
            return CommandError::none;
        } catch (...) {
            return CommandError::resource_error;
        }
    }
} // namespace game_logic
