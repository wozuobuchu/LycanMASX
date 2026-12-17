#include "template_config.hpp"
#include "../GAME_DEF/enum_key_index.hpp"

#include <algorithm>
#include <utility>

namespace game_net {
    using namespace game_logic;
    namespace {
        using Json = nlohmann::json;

        // Requests contain role counts, not the original deal order or preset ID.
        constexpr auto deck_key(const auto& deck) {
            std::array<std::uint8_t, static_cast<std::size_t>(RoleId::SIZE)> counts{};
            for (const auto& card : deck)
                counts.at(static_cast<std::size_t>(card.role_id)) = card.count;
            return counts;
        }

        constexpr auto PRESETS_BY_DECK = []() consteval {
            using Entry = std::pair<decltype(deck_key(TEMPLATE_CATALOG.front().deck)), std::size_t>;
            std::array<Entry, TEMPLATE_CATALOG.size()> index{};
            for (std::size_t i = 0; i < index.size(); ++i)
                index[i] = {deck_key(TEMPLATE_CATALOG[i].deck), i};
            // Break ties by catalog order, just as the original first-match lookup did.
            std::ranges::sort(index);
            return index;
        }();
    } // namespace

    Json encode_config(const GameDefinition& definition) {
        const auto& t = definition.game_template;
        const auto& r = t.rules;
        Json deck = Json::object();
        for (const auto& card : t.deck)
            deck[role_definition(card.role_id).key] = card.count;
        Json rules{
            {"victory", r.victory_mode == VictoryMode::eliminate_opposing_faction ? "eliminate_faction" : "eliminate_group"},
            {"sheriff", r.sheriff_enabled},
            {"sheriff_badge_explosion", BADGE_EXPLOSION.at(static_cast<std::size_t>(r.sheriff_badge_explosion) - 1)},
            {"reveal_eliminated_roles", r.reveal_eliminated_roles},
            {"public_ballots", r.public_ballots},
            {"first_night_attacks", r.first_night_attacks},
            {"first_night_charm", r.first_night_charm},
            {"witch_self_save", SELF_SAVE.at(static_cast<std::size_t>(r.witch_self_save) - 1)},
            {"guard_and_save", r.simultaneous_guard_save == GuardSavePolicy::die ? "die" : "survive"}
        };
        return {{"deck", std::move(deck)}, {"rules", std::move(rules)}};
    }

    std::shared_ptr<const GameDefinition> default_definition() {
        static const auto definition = std::make_shared<const GameDefinition>(make_definition({TemplateId::standard, 12}).value());
        return definition;
    }

    const PresetConfigurations& preset_configurations() {
        static const auto presets = [] {
            PresetConfigurations result;
            for (std::size_t i = 0; i < TEMPLATE_CATALOG.size(); ++i) {
                const auto& entry = TEMPLATE_CATALOG[i];
                result[i] = encode_config(make_definition({entry.id, entry.player_count}).value());
            }
            return result;
        }();
        return presets;
    }
    std::size_t preset_index(const GameTemplate& game, const Json& configuration) {
        const auto key = deck_key(game.deck);
        const auto candidates = std::ranges::equal_range(PRESETS_BY_DECK, key, {}, [](const auto& entry) -> const auto& { return entry.first; });
        for (const auto& entry : candidates)
            if (preset_configurations()[entry.second] == configuration) return entry.second;
        return TEMPLATE_CATALOG.size();
    }

    const Json& template_catalog() {
        static const auto catalog = [] {
            Json roles = Json::array(), presets = Json::array();
            for (const auto& entry : ROLE_CATALOG)
                roles.emplace_back(entry.key);
            for (const auto& entry : TEMPLATE_CATALOG)
                presets.emplace_back(entry.key);
            return Json{{"roles", std::move(roles)}, {"presets", std::move(presets)}};
        }();
        return catalog;
    }
    CommandError decode_config(const Json& data, Json& receipt, std::shared_ptr<const GameDefinition>& output) {
        const auto invalid = [&](std::string field, std::string_view reason) {
            receipt["field"] = std::move(field);
            receipt["reason"] = reason;
            return CommandError::invalid_template;
        };
        for (const auto& [key, unused] : data.items())
            if (key != "action" && key != "deck" && key != "rules") return invalid(key, "unknown_field");
        if (!data.contains("deck") || !data["deck"].is_object()) return invalid("deck", "expected_role_counts");
        if (!data.contains("rules") || !data["rules"].is_object()) return invalid("rules", "expected_object");
        const auto& rules = data.at("rules");
        const auto& defaults = preset_configurations().front().at("rules");
        for (const auto& [key, value] : rules.items())
            if (!defaults.contains(key)) return invalid("rules." + key, "unknown_field");
        for (const auto& [key, value] : defaults.items()) {
            if (!rules.contains(key)) return invalid("rules." + key, "missing_field");
            if (rules.at(key).type() != value.type()) return invalid("rules." + key, "wrong_type");
        }
        auto definition = std::make_shared<GameDefinition>(*default_definition());
        auto& t = definition->game_template;
        t.deck.clear();
        unsigned total = 0;
        bool wolf = false, good = false;
        for (const auto& [key, count] : data.at("deck").items()) {
            const auto role = role_by_key(key);
            if (!role) return invalid("deck." + key, "unknown_role");
            const auto faction = role_definition(*role).initial_faction;
            if (!count.is_number_integer() || count < 1 || count > MAX_PLAYERS) return invalid("deck." + key, "invalid_count");
            const auto n = count.get<std::uint8_t>();
            t.deck.push_back({*role, n});
            total += n;
            wolf |= faction == WOLF_FACTION;
            good |= faction == GOOD_FACTION;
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
        static constexpr game_def::EnumKeyIndex SELF_SAVE_IDS{SelfSavePolicy::forbidden, SELF_SAVE};
        static constexpr game_def::EnumKeyIndex BADGE_IDS{BadgeExplosionPolicy::single, BADGE_EXPLOSION};
        const auto self_save = SELF_SAVE_IDS.find(rules.at("witch_self_save").get_ref<const std::string&>());
        if (!self_save) return invalid("rules.witch_self_save", "unknown_value");
        r.witch_self_save = *self_save;
        const auto badge = BADGE_IDS.find(rules.at("sheriff_badge_explosion").get_ref<const std::string&>());
        if (!badge) return invalid("rules.sheriff_badge_explosion", "unknown_value");
        r.sheriff_badge_explosion = *badge;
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
        derive_windows(t);
        const auto error = validate_definition(*definition);
        if (error != CommandError::none) return error;

        output = std::move(definition);
        return CommandError::none;
    }
} // namespace game_net
