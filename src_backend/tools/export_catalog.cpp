#include "GAME_LOGIC/templates/template_catalog.hpp"
#include "GAME_NET/template_config.hpp"
#include "GAME_SYNC/encoding.hpp"

#include <array>
#include <fstream>
#include <iostream>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string_view>
#include <utility>

namespace {
    using namespace game_logic;
    using Json = nlohmann::ordered_json;

    Json skill_keys(const SkillList& ids) {
        auto keys = Json::array();
        for (auto id : ids)
            keys.push_back(skill_definition(id).key);
        return keys;
    }

    // Numeric IDs are for offline indexing only. Wire messages keep their string keys.
    template <class Id>
    void validate_ids(const Json& entries, auto lookup) {
        if (entries.size() + 1 != static_cast<std::size_t>(Id::SIZE)) throw std::invalid_argument("Incomplete catalog");
        for (const auto& [key, entry] : entries.items()) {
            const auto id = lookup(key);
            if (!id || entry.at("enumId") != static_cast<unsigned>(*id)) throw std::invalid_argument("Catalog ID mismatch");
        }
    }

    Json roles() {
        constexpr std::array groups{"none", "villager", "deity", "werewolf", "independent"};
        static_assert(groups.size() == static_cast<std::size_t>(VictoryGroup::SIZE));
        auto result = Json::object();
        for (const auto& role : ROLE_CATALOG) {
            auto& entry = result[role.key];
            entry["enumId"] = static_cast<unsigned>(role.id);
            entry["faction"] = role.initial_faction;
            entry["group"] = groups.at(static_cast<std::size_t>(role.victory_group));
            entry["native"] = skill_keys(role.initial_skills);
            entry["copied"] = skill_keys(role.copied_skills());
        }
        validate_ids<RoleId>(result, role_by_key);
        return result;
    }

    Json skills() {
        constexpr std::array triggers{"active", "night_start", "dawn", "before_elimination", "investigated_or_poisoned", "exile_report", "self_destruction"};
        static_assert(triggers.size() == static_cast<std::size_t>(SkillTrigger::SIZE));
        auto result = Json::object();
        for (unsigned id = 1; id < static_cast<unsigned>(SkillId::SIZE); ++id) {
            const auto& skill = skill_definition(static_cast<SkillId>(id));
            auto& entry = result[skill.key];
            entry["enumId"] = id;
            entry["trigger"] = triggers.at(static_cast<std::size_t>(skill.trigger));
            if (skill.trigger == SkillTrigger::active) {
                if (skill.night_step != NightStep::SIZE)
                    entry["night"] = game_sync::wire::STEPS[static_cast<std::size_t>(skill.night_step)];
                // A night step and daytime windows can belong to the same skill instance.
                auto windows = Json::array();
                for (std::size_t i = 0; i < std::size(game_sync::wire::PHASES); ++i) {
                    const auto phase = static_cast<Phase>(i);
                    if (phase != Phase::night_actions && skill.active_in(phase)) windows.push_back(game_sync::wire::PHASES[i]);
                }
                if (!windows.empty()) entry["windows"] = std::move(windows);
            }
            entry["priority"] = skill.priority;
            if (skill.max_uses_per_game) entry["uses"] = *skill.max_uses_per_game;
            if (skill.timeout == SkillTimeout::random_target) entry["randomTarget"] = true;
        }
        validate_ids<SkillId>(result, skill_by_key);
        return result;
    }

    Json presets() {
        auto result = Json::object();
        for (const auto& preset : TEMPLATE_CATALOG) {
            auto deck = Json::array();
            for (const auto& card : preset.deck)
                deck.push_back(Json::array({role_definition(card.role_id).key, card.count}));
            auto& entry = result[preset.key];
            entry["enumId"] = static_cast<unsigned>(preset.id);
            entry["deck"] = std::move(deck);
            entry["sheriff"] = preset.sheriff_enabled;
            entry["sheriffBadgeExplosion"] = preset.sheriff_badge_explosion == BadgeExplosionPolicy::single ? "single" : "double";
            if (preset.victory != VictoryMode::eliminate_opposing_faction && preset.victory != VictoryMode::eliminate_wolves_or_good_group)
                throw std::invalid_argument("Unsupported preset victory mode");
            entry["victory"] = preset.victory == VictoryMode::eliminate_opposing_faction ? "eliminate_faction" : "eliminate_group";
            entry["revealEliminatedRoles"] = preset.reveal_eliminated;
            entry["firstNightActions"] = preset.first_night_actions;
            entry["witchSelfSave"] = game_net::SELF_SAVE.at(static_cast<std::size_t>(preset.witch_self_save) - 1);
        }
        validate_ids<TemplateId>(result, template_by_key);
        return result;
    }

    // Keep one entry per line so a published protocol change has a small, reviewable diff.
    void write_section(std::ostream& out, std::string_view name, const Json& entries) {
        out << "  \"" << name << "\": {\n";
        for (auto it = entries.begin(); it != entries.end(); ++it) {
            if (it != entries.begin()) out << ",\n";
            out << "    " << Json(it.key()).dump() << ": " << it.value().dump();
        }
        out << "\n  }";
    }
} // namespace

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::invalid_argument("Usage: export_catalog OUTPUT");
        std::ofstream out;
        out.exceptions(std::ios::failbit | std::ios::badbit);
        out.open(argv[1], std::ios::binary);
        out << "{\n";
        write_section(out, "roles", roles());
        out << ",\n";
        write_section(out, "skills", skills());
        out << ",\n";
        write_section(out, "presets", presets());
        out << "\n}\n";
        out.close();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
