#pragma once
#include <nlohmann/json.hpp>

namespace network_test {
    inline nlohmann::json template_request(bool six = false) {
        using Json = nlohmann::json;
        Json deck = {{"werewolf", six ? 2 : 4}, {"villager", six ? 2 : 4}, {"hunter", 1}, {"seer", 1}};
        if (!six) {
            deck["witch"] = 1;
            deck["fool"] = 1;
        }
        return {{"action", "set_template"}, {"deck", std::move(deck)}, {"rules", {{"victory", six ? "eliminate_faction" : "eliminate_group"}, {"sheriff", !six}, {"sheriff_badge_explosion", six ? "single" : "double"}, {"reveal_eliminated_roles", six}, {"public_ballots", true}, {"first_night_attacks", true}, {"first_night_charm", true}, {"witch_self_save", "forbidden"}, {"guard_and_save", "die"}}}};
    }
} // namespace network_test
