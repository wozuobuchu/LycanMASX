#include "GAME_LOGIC/rules/victory.hpp"
#include <cstdio>
#include <stdexcept>

namespace {
    using namespace game_logic;
    constexpr Allegiance WOLF{WOLF_FACTION, VictoryGroup::werewolf};
    constexpr Allegiance VILLAGER{GOOD_FACTION, VictoryGroup::villager};
    constexpr Allegiance DEITY{GOOD_FACTION, VictoryGroup::deity};
    constexpr Allegiance FOX{FOX_FACTION, VictoryGroup::independent};

    void check(bool condition) {
        if (!condition) throw std::runtime_error("incorrect victory prefix");
    }

    void prefixes() {
        VictoryRules rules{VictoryMode::eliminate_wolves_or_good_group, true, {}};
        rules.initial_groups.set(static_cast<std::size_t>(VictoryGroup::villager));
        VictorySnapshot before;
        before.count = 4;
        before.seats[0] = {10, WOLF, true};
        before.seats[1] = {11, VILLAGER, true};
        before.seats[2] = {12, VILLAGER, true};
        before.seats[3] = {13, FOX, true};
        const std::array deaths{DeathRecord{{1, DeathCause::wolf_attack}, 1}, DeathRecord{{0, DeathCause::shot}, 2}, DeathRecord{{3, DeathCause::poison}, 3}};
        check(!judge_victory(rules, before, std::span{deaths}.first(1)));
        auto unordered = deaths;
        unordered[1].order = unordered[0].order;
        bool rejected = false;
        try {
            judge_victory(rules, before, unordered);
        } catch (const std::logic_error&) {
            rejected = true;
        }
        check(rejected);
        const auto intercepted = judge_victory(rules, before, deaths);
        check(intercepted && intercepted->winner == FOX_FACTION && intercepted->winners == std::vector<PlayerId>{13} && intercepted->decisive_death_order == 2);
        check(before.seats[0].alive && before.seats[1].alive);

        before.seats[3].alive = false;
        before.seats[2].allegiance = DEITY;
        check(judge_victory(rules, before, std::span{deaths}.first(2)).value().winner == WOLF_FACTION);
        rules.mode = VictoryMode::eliminate_opposing_faction;
        check(judge_victory(rules, before, std::span{deaths}.first(2)).value().winner == GOOD_FACTION);
    }

    void surviving_deity_and_foxes() {
        VictoryRules rules{VictoryMode::eliminate_wolves_or_good_group, true, {}};
        rules.initial_groups.set(static_cast<std::size_t>(VictoryGroup::deity));
        rules.initial_groups.set(static_cast<std::size_t>(VictoryGroup::villager));
        VictorySnapshot before;
        before.count = 6;
        before.seats[0] = {10, WOLF, true};
        before.seats[1] = {11, DEITY, true};
        before.seats[2] = {12, VILLAGER, true, 1, true};
        before.seats[3] = {13, VILLAGER, true};
        before.seats[4] = {14, FOX, true};
        before.seats[5] = {15, FOX, true};
        const std::array deaths{DeathRecord{{1, DeathCause::poison}, 1}, DeathRecord{{0, DeathCause::hunt}, 2}, DeathRecord{{4, DeathCause::shot}, 3}};
        check(!judge_victory(rules, before, std::span{deaths}.first(1)));
        const auto result = judge_victory(rules, before, deaths).value();
        check(result.decisive_death_order == 2 && result.winner == FOX_FACTION && result.winners == std::vector<PlayerId>{14, 15});
        rules.fox_intercepts = false;
        check(judge_victory(rules, before, deaths).value().winner == GOOD_FACTION);
        before.seats[2].inherits = false;
        check(judge_victory(rules, before, deaths).value().winner == WOLF_FACTION);
    }

    void inheritance() {
        const VictoryRules rules{VictoryMode::eliminate_opposing_faction, true, {}};
        VictorySnapshot before;
        before.count = 6;
        before.seats[0] = {10, WOLF, true};
        before.seats[1] = {11, VILLAGER, true, 0, true};
        before.seats[2] = {12, VILLAGER, true, 1, true};
        before.seats[3] = {13, VILLAGER, true, 2};
        before.seats[4] = {14, VILLAGER, true, 3};
        before.seats[5] = {15, DEITY, true};
        const std::array deaths{DeathRecord{{0, DeathCause::departure}, 1}, DeathRecord{{1, DeathCause::poison}, 2}, DeathRecord{{2, DeathCause::shot}, 3}};
        check(!judge_victory(rules, before, std::span{deaths}.first(2)));
        const auto won = judge_victory(rules, before, deaths);
        check(won && won->winner == GOOD_FACTION && won->winners == std::vector<PlayerId>{15} && won->personal_factions[4] == WOLF_FACTION);
        before.seats[3].idol = 4;
        check(judge_victory(rules, before, deaths).value().winners == std::vector<PlayerId>{13, 14, 15});
        before.seats[1].alive = false;
        check(judge_victory(rules, before, std::span{deaths}.first(1)).value().personal_factions[1] == GOOD_FACTION);
        check(inherited_allegiance(DEITY, DeathCause::exile).group == VictoryGroup::werewolf);
    }
} // namespace

int main() {
    try {
        prefixes();
        inheritance();
        surviving_deity_and_foxes();
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
