#include "template_config.hpp"
#include "../game_context.hpp"

namespace game_logic {
    namespace {
        using Json = nlohmann::json;
        constexpr std::array<std::string_view, 4> SELF_SAVE{"", "forbidden", "first_night_only", "allowed"};
        constexpr std::array<std::string_view, 3> BADGE_EXPLOSION{"", "single", "double"};

        Json encode_config(const GameDefinition& definition) {
            const auto& t = definition.game_template;
            const auto& r = t.rules;
            Json deck = Json::object();
            for (const auto& card : t.deck) {
                const auto role = std::find_if(ROLE_CATALOG.begin(), ROLE_CATALOG.end(), [&](const auto& entry) { return entry.id == card.role_id; });
                deck[role->key] = card.count;
            }
            Json rules{
                {"victory", r.victory_mode == VictoryMode::eliminate_opposing_faction ? "eliminate_faction" : "eliminate_group"},
                {"sheriff", r.sheriff_enabled},
                {"sheriff_badge_explosion", BADGE_EXPLOSION.at(static_cast<unsigned>(r.sheriff_badge_explosion))},
                {"reveal_eliminated_roles", r.reveal_eliminated_roles},
                {"public_ballots", r.public_ballots},
                {"first_night_attacks", r.first_night_attacks},
                {"first_night_charm", r.first_night_charm},
                {"witch_self_save", SELF_SAVE.at(static_cast<unsigned>(r.witch_self_save))},
                {"guard_and_save", r.simultaneous_guard_save == GuardSavePolicy::die ? "die" : "survive"}};
            return {{"deck", std::move(deck)}, {"rules", std::move(rules)}};
        }

        std::shared_ptr<const GameDefinition> default_definition() {
            static const auto definition = std::make_shared<const GameDefinition>(make_definition({TemplateId::standard, 12}).value());
            return definition;
        }
    } // namespace
    const Json& preset_configurations() {
        static const auto presets = [] {
            Json result = Json::object();
            for (const auto& entry : TEMPLATE_CATALOG) {
                result[entry.key] = encode_config(make_definition({entry.id, entry.player_count}).value());
            }
            return result;
        }();
        return presets;
    }
    const Json& template_catalog() {
        static const auto catalog = [] {
            Json roles = Json::array(), presets = Json::array();
            for (const auto& entry : ROLE_CATALOG)
                roles.push_back({{"key", entry.key}, {"name", entry.display_name}});
            for (const auto& entry : TEMPLATE_CATALOG)
                presets.push_back({{"key", entry.key}, {"name", entry.display_name}});
            return Json{{"roles", std::move(roles)}, {"presets", std::move(presets)}};
        }();
        return catalog;
    }
} // namespace game_logic

namespace olroom {
    using namespace game_logic;
    static_assert(TEMPLATE_CATALOG.front().id == TemplateId::standard && TEMPLATE_CATALOG.size() <= UINT8_MAX);
    bool GameContext::initialize() noexcept {
        if (!SkillCatalog::initialize()) return false;
        try {
            // Freeze and validate the shared definitions before starting any room workers.
            (void)default_definition();
            (void)preset_configurations();
            (void)template_catalog();
            return true;
        } catch (...) {
            return false;
        }
    }
    GameContext::GameContext(RoomContext& room) : room_(room), selected_(default_definition()), configuration_(encode_config(*selected_)) {}

    CommandResult GameContext::configure(const game_def::Json& data, game_def::Json& receipt) {
        const auto invalid = [&](std::string field, std::string_view reason) {
            receipt["field"] = std::move(field);
            receipt["reason"] = reason;
            return CommandResult{CommandError::invalid_template, false};
        };
        for (const auto& [key, unused] : data.items())
            if (key != "action" && key != "deck" && key != "rules") return invalid(key, "unknown_field");
        if (!data.contains("deck") || !data["deck"].is_object()) return invalid("deck", "expected_role_counts");
        if (!data.contains("rules") || !data["rules"].is_object()) return invalid("rules", "expected_object");
        const auto& rules = data.at("rules");
        const auto& defaults = configuration_.at("rules");
        for (const auto& [key, value] : rules.items())
            if (!defaults.contains(key)) return invalid("rules." + key, "unknown_field");
        for (const auto& [key, value] : defaults.items()) {
            if (!rules.contains(key)) return invalid("rules." + key, "missing_field");
            if (rules.at(key).type() != value.type()) return invalid("rules." + key, "wrong_type");
        }
        auto definition = std::make_shared<GameDefinition>(*default_definition());
        auto& t = definition->game_template;
        t.deck.clear();
        t.display_name = "custom";
        unsigned total = 0;
        bool wolf = false, good = false;
        for (const auto& [key, count] : data.at("deck").items()) {
            const auto role = std::find_if(definition->roles.begin(), definition->roles.end(), [&](const auto& entry) { return entry.key == key; });
            if (role == definition->roles.end()) return invalid("deck." + key, "unknown_role");
            if (!count.is_number_integer() || count < 1 || count > MAX_PLAYERS) return invalid("deck." + key, "invalid_count");
            const auto n = count.get<std::uint8_t>();
            t.deck.push_back({role->id, n});
            total += n;
            wolf |= role->initial_faction == WOLF_FACTION;
            good |= role->initial_faction == GOOD_FACTION;
        }
        if (total < MIN_PLAYERS || total > MAX_PLAYERS) return invalid("deck", "expected_4_to_16_players");
        if (!wolf || !good) return invalid("deck", "requires_good_and_wolves");
        t.player_count = static_cast<std::uint8_t>(total);
        auto& r = t.rules;
        if (rules.at("victory") == "eliminate_faction")
            r.victory_mode = VictoryMode::eliminate_opposing_faction;
        else if (rules.at("victory") == "eliminate_group")
            r.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
        else
            return invalid("rules.victory", "unknown_value");
        const auto self_save = std::find(SELF_SAVE.begin() + 1, SELF_SAVE.end(), rules.at("witch_self_save").get_ref<const std::string&>());
        if (self_save == SELF_SAVE.end()) return invalid("rules.witch_self_save", "unknown_value");
        r.witch_self_save = static_cast<SelfSavePolicy>(self_save - SELF_SAVE.begin());
        const auto badge = std::find(BADGE_EXPLOSION.begin() + 1, BADGE_EXPLOSION.end(), rules.at("sheriff_badge_explosion").get_ref<const std::string&>());
        if (badge == BADGE_EXPLOSION.end()) return invalid("rules.sheriff_badge_explosion", "unknown_value");
        r.sheriff_badge_explosion = static_cast<BadgeExplosionPolicy>(badge - BADGE_EXPLOSION.begin());
        if (rules.at("guard_and_save") == "survive")
            r.simultaneous_guard_save = GuardSavePolicy::survive;
        else if (rules.at("guard_and_save") == "die")
            r.simultaneous_guard_save = GuardSavePolicy::die;
        else
            return invalid("rules.guard_and_save", "unknown_value");
        r.public_ballots = rules.at("public_ballots").get<bool>();
        r.sheriff_enabled = rules.at("sheriff").get<bool>();
        r.reveal_eliminated_roles = rules.at("reveal_eliminated_roles").get<bool>();
        r.first_night_attacks = rules.at("first_night_attacks").get<bool>();
        r.first_night_charm = rules.at("first_night_charm").get<bool>();
        derive_windows(t, definition->roles);
        const auto error = validate_definition(*definition);
        if (error != CommandError::none) return {error, false};
        auto config = encode_config(*definition);
        receipt["configuration"] = config;
        if (configuration_ == config) {
            // Reapplying expires private card selections, while preserving seats and readiness.
            deck_reset_at_ = feed_.version + 1;
            return {CommandError::none, true};
        }
        const auto& presets = preset_configurations();
        const auto match = std::find_if(TEMPLATE_CATALOG.begin(), TEMPLATE_CATALOG.end(), [&](const auto& preset) {
            return presets.at(preset.key) == config;
        });
        // The end index denotes a custom configuration, including a preset with edited rules.
        preset_index_ = static_cast<std::uint8_t>(match - TEMPLATE_CATALOG.begin());
        selected_ = std::move(definition);
        configuration_.swap(config);
        deck_reset_at_ = feed_.version + 1;
        for (auto& participant : seats_.members) {
            participant.ready = false;
            if (participant.seat_id && *participant.seat_id >= total) {
                seats_.playing_seats.erase(*participant.seat_id);
                participant.seat_id.reset();
            }
        }
        return {CommandError::none, true};
    }
} // namespace olroom
