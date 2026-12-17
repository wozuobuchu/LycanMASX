#include "rule_match.hpp"

#include <algorithm>
#include <charconv>
#include <fstream>
#include <random>

namespace {
    using namespace rule_test;
    using Random = std::mt19937_64;
    constexpr unsigned MAX_WINDOWS = 160;
    constexpr std::uint64_t DEFAULT_SEED = 7890;
    constexpr std::uint64_t DEFAULT_CASES = 8;

    std::size_t pick(Random& random, std::size_t size) {
        check(size != 0, "empty selection");
        return std::uniform_int_distribution<std::size_t>{0, size - 1}(random);
    }

    GameDefinition random_definition(Random& random, std::uint64_t seed, Json& config) {
        auto def = *make_definition({TemplateId::standard, 12});
        auto& t = def.game_template;
        const auto count = seed % 8 == 0 ? 6 : seed % 8 == 1 ? MAX_PLAYERS
                                                             : 6 + pick(random, MAX_PLAYERS - 5);
        t.player_count = static_cast<std::uint8_t>(count);
        std::map<RoleId, std::uint8_t> counts{{RoleId::werewolf, 1}, {RoleId::villager, 1}};
        counts[ROLE_CATALOG[pick(random, ROLE_CATALOG.size())].id] += 2;
        for (std::size_t i = 4; i < count; ++i)
            ++counts[ROLE_CATALOG[pick(random, ROLE_CATALOG.size())].id];
        t.deck.clear();
        for (const auto& role : ROLE_CATALOG) {
            const auto it = counts.find(role.id);
            if (it == counts.end()) continue;
            t.deck.push_back({role.id, it->second});
            config["deck"][role.key] = it->second;
        }
        auto& r = t.rules;
        r.victory_mode = pick(random, 2) ? VictoryMode::eliminate_opposing_faction : VictoryMode::eliminate_wolves_or_good_group;
        r.witch_self_save = static_cast<SelfSavePolicy>(1 + pick(random, 3));
        r.simultaneous_guard_save = pick(random, 2) ? GuardSavePolicy::die : GuardSavePolicy::survive;
        r.first_night_charm = pick(random, 2) != 0;
        r.first_night_attacks = pick(random, 2) != 0;
        r.public_ballots = pick(random, 2) != 0;
        r.sheriff_enabled = pick(random, 2) != 0;
        r.reveal_eliminated_roles = pick(random, 2) != 0;
        r.sheriff_badge_explosion = pick(random, 2) ? BadgeExplosionPolicy::single : BadgeExplosionPolicy::double_explosion;
        constexpr std::array SELF_SAVE{"", "forbidden", "first_night_only", "allowed"};
        config["rules"] = {{"victory", r.victory_mode == VictoryMode::eliminate_opposing_faction ? "eliminate_faction" : "eliminate_group"}, {"witch_self_save", SELF_SAVE.at(static_cast<std::size_t>(r.witch_self_save))}, {"guard_and_save", r.simultaneous_guard_save == GuardSavePolicy::die ? "die" : "survive"}, {"first_night_charm", r.first_night_charm}, {"first_night_attacks", r.first_night_attacks}, {"public_ballots", r.public_ballots}, {"sheriff", r.sheriff_enabled}, {"sheriff_badge_explosion", r.sheriff_badge_explosion == BadgeExplosionPolicy::single ? "single" : "double"}, {"reveal_eliminated_roles", r.reveal_eliminated_roles}};
        derive_windows(t);
        check(validate_definition(def) == CommandError::none, "generated legal deck rejected");
        return def;
    }

    SeatTargets sample_targets(const Json& candidates, std::size_t count, Random& random) {
        auto options = candidates.get<std::vector<SeatId>>();
        check(count <= options.size() && count <= MAX_PLAYERS, "advertised target count exceeds candidates");
        std::shuffle(options.begin(), options.end(), random);
        SeatTargets result;
        result.count = static_cast<std::uint8_t>(count);
        std::copy_n(options.begin(), count, result.seats.begin());
        return result;
    }

    PlayerAction choose_action(const Json& offer, Random& random) {
        const auto& kind = offer.at("action");
        if (kind == "vote") {
            const auto& options = offer.at("candidates");
            return CastVote{options.at(pick(random, options.size())).get<std::optional<SeatId>>()};
        }
        if (kind == "pass") return PassAction{};
        if (kind == "end_speech") return EndSpeech{};
        if (kind == "sheriff_candidacy") {
            const auto& options = offer.at("standing");
            return SheriffCandidacy{options.at(pick(random, options.size())).get<bool>()};
        }
        const auto targets = [&] {
            const auto minimum = offer.at("min_targets").get<std::size_t>();
            const auto maximum = std::min(offer.at("max_targets").get<std::size_t>(), offer.at("candidates").size());
            check(minimum <= maximum, "advertised target range impossible");
            return sample_targets(offer.at("candidates"), minimum + pick(random, maximum - minimum + 1), random);
        };
        if (kind == "decision") {
            const auto& options = offer.at("choices");
            const auto& chosen = options.at(pick(random, options.size()));
            const auto direction = chosen == "clockwise" ? Choice::clockwise : Choice::counterclockwise;
            const auto choice = chosen == "accept" ? Choice::accept : chosen == "reject" ? Choice::reject
                                                                                         : direction;
            return DecisionResponse{std::stoull(offer.at("decision_id").get<std::string>()), choice, choice == Choice::reject ? SeatTargets{} : targets()};
        }
        check(kind == "use_skill", "unsupported advertised action");
        UseSkill use;
        use.instance_id = std::stoull(offer.at("skill_instance_id").get<std::string>());
        use.targets = targets();
        if (offer.contains("helpers")) use.helpers = sample_targets(offer.at("helpers"), offer.at("helper_count"), random);
        if (offer.contains("selected_skills")) {
            const auto& options = offer.at("selected_skills");
            const auto& selected = options.at(pick(random, options.size())).get_ref<const std::string&>();
            use.selected_skill = skill_by_key(selected);
            check(use.selected_skill.has_value(), "unknown advertised gift");
        }
        return use;
    }

    void expect_rejection(Match& m, SeatId seat, PlayerCommand command, CommandError expected) {
        const auto before = m.self(seat), public_before = m.room();
        m.replay += " reject:" + std::string(command_error_name(expected)) + "/s" + std::to_string(seat) +
                    "/w" + std::to_string(command.window_id) + "/seq" + std::to_string(command.sequence);
        const auto result = m.game->process_command(command);
        check(result.error == expected && !result.state_changed && before == m.self(seat) && public_before == m.room(), "rejection changed sequence, resources or state");
    }

    // Optional deterministic transcript for comparisons on the same toolchain.
    void trace_window(std::ofstream& trace, Match& match, std::size_t& cursor) {
        if (!trace.is_open()) return;
        Json row{{"room", match.room()}, {"commands", match.replay}};
        if (auto deadline = match.game->deadline()) row["deadline"] = deadline->time_since_epoch().count();
        for (const auto& [seat, id] : match.seats)
            row["seats"].push_back(match.self(seat));
        const auto& events = match.game->pending_events();
        while (cursor < events.size())
            row["events"].push_back(Projection::encode(events[cursor++]));
        trace << row.dump() << '\n';
    }

    enum class Result { victory,
                        draw,
                        capped };

    Result play(std::string_view group, std::uint64_t seed, Json& configuration, std::ofstream& trace, std::uint64_t windows) {
        std::size_t cursor = 0;
        Random random(seed);
        Match m(random_definition(random, seed, configuration), seed);
        Json dealt = Json::object();
        std::vector<SeatId> order;
        const auto initial_room = m.room();
        for (const auto& [seat, id] : m.seats) {
            check(!initial_room.at("participants").at(seat).contains("role"), "public deal revealed a hand");
            const auto role = m.self(seat).at("dealt_role").get<std::string>();
            dealt[role] = dealt.value(role, 0) + 1;
            order.push_back(seat);
        }
        check(configuration.at("deck") == dealt, "deal differs from configured counts");
        std::set<SeatId> removed;
        const auto removal_step = 4 + pick(random, 9);
        for (std::uint64_t step = 0; step < windows && m.game->status() == GameStatus::running; ++step) {
            trace_window(trace, m, cursor);
            const auto window = m.game->window();
            const auto view = m.room();
            const auto& players = view.at("participants");
            check(players.size() == order.size() && !view.contains("wolf_attack_votes"), "public projection inconsistent");
            std::shuffle(order.begin(), order.end(), random);
            for (auto seat : order) {
                if (m.game->status() != GameStatus::running || m.game->window() != window) break;
                const auto& player = players.at(seat);
                check(player.at("seat") == seat && player.at("user_id") == std::to_string(m.seats.at(seat)), "frozen seat changed");
                if (removed.contains(seat)) {
                    check(player.at("alive") == false, "removed seat resumed play");
                    continue;
                }
                if (group == "disruptions" && step == removal_step && seat == order.front()) {
                    removed.insert(seat);
                    m.remove(seat);
                    break;
                }
                const auto self = m.self(seat);
                if (self.contains("wolf_attack_votes")) {
                    check(view.value("night_step", "") == "wolves" && self.at("faction") == WOLF_FACTION && player.at("alive") == true, "pack votes leaked");
                    const auto& team = self.at("mutual_wolves");
                    for (const auto& vote : self.at("wolf_attack_votes"))
                        check(std::find(team.begin(), team.end(), vote.at("seat")) != team.end(), "one-way wolf saw a vote");
                }
                PlayerCommand command{1, window, m.seats.at(seat), ++m.seq, m.now, {}};
                if (group == "disruptions" && seat == order.front()) {
                    m.replay += " disconnect/reconnect:" + std::to_string(seat);
                    m.game->set_availability(command.actor, Availability::disconnected);
                    expect_rejection(m, seat, command, CommandError::not_participant);
                    m.game->set_availability(command.actor, Availability::present);
                    auto stale = command;
                    --stale.window_id;
                    expect_rejection(m, seat, stale, CommandError::stale_window);
                }
                auto offers = self.at("actions").get<std::vector<Json>>();
                std::erase_if(offers, [&](const auto& offer) {
                    const auto& name = offer.at("action");
                    return name == "game_chat" || (group == "templates" && name != "vote" && offer.value("skill", "") != "wolf_attack");
                });
                if (offers.empty() || pick(random, 7) == 0) continue;
                const auto& offer = offers.at(pick(random, offers.size()));
                command.action = choose_action(offer, random);
                if (group == "disruptions" && offer.at("action") == "vote") {
                    auto bad = command;
                    bad.action = CastVote{static_cast<SeatId>(MAX_PLAYERS)};
                    expect_rejection(m, seat, bad, CommandError::invalid_target);
                }
                m.record_action(seat, command.action);
                m.replay += "/seq" + std::to_string(command.sequence);
                const auto public_before = m.room();
                const auto result = m.game->process_command(command);
                if (result.error != CommandError::none) {
                    m.replay += "/" + std::string(command_error_name(result.error));
                    // Some targets are advertised without revealing hidden alignments or effective exchanges.
                    const auto* use = std::get_if<UseSkill>(&command.action);
                    const auto* decision = std::get_if<DecisionResponse>(&command.action);
                    const bool chose_skill_target = (use && use->targets.count) || (decision && decision->targets.count);
                    check(chose_skill_target && offer.contains("skill") && offer.at("skill") != "wolf_attack" && result.error == CommandError::invalid_target, "advertised command unexpectedly rejected");
                    check(!result.state_changed && self == m.self(seat) && public_before == m.room(), "rejected target changed sequence, resources or state");
                } else if (group == "disruptions" && m.game->status() == GameStatus::running && window == m.game->window())
                    expect_rejection(m, seat, command, CommandError::duplicate_action);
            }
            if (m.game->status() == GameStatus::running && m.game->window() == window) {
                m.tick();
                check(m.game->window() > window || m.game->status() != GameStatus::running, "deadline did not advance match");
            }
        }
        trace_window(trace, m, cursor);
        if (m.game->status() == GameStatus::running) {
            const auto view = m.room();
            std::printf("capped seed=%llu window=%s phase=%s\n", static_cast<unsigned long long>(seed), view.at("window_id").get_ref<const std::string&>().c_str(), view.at("phase").get_ref<const std::string&>().c_str());
            return Result::capped;
        }
        check(m.game->status() == GameStatus::finished && !m.game->last_failure(), "unexpected abort");
        const auto outcome = Projection::outcome(*m.game);
        if (outcome.at("reason") == "round_limit_draw") {
            check(m.room().at("night") == MAX_GAME_ROUNDS && m.room().at("day") == MAX_GAME_ROUNDS && outcome.at("winning_players").empty() && outcome.at("winning_factions").empty() && outcome.at("cards").size() == m.seats.size(), "the drawn match did not reach a valid round-limit outcome");
            bool wolves = false, good = false;
            for (const auto& [seat, id] : m.seats) {
                if (!m.alive(seat)) continue;
                const auto faction = m.self(seat).at("faction");
                wolves |= faction == WOLF_FACTION;
                good |= faction == GOOD_FACTION;
            }
            check(wolves && good, "both sides must survive a draw");
            return Result::draw;
        }
        check(outcome.at("reason") == "victory" && outcome.at("winning_factions").size() == 1, "unexpected terminal reason");
        return Result::victory;
    }

    std::uint64_t number(std::string_view value) {
        std::uint64_t n{};
        const auto end = value.data() + value.size();
        const auto parsed = std::from_chars(value.data(), end, n);
        check(parsed.ec == std::errc{} && parsed.ptr == end, "invalid unsigned integer");
        return n;
    }
} // namespace

int main(int argc, char** argv) {
    std::uint64_t seed = DEFAULT_SEED, cases = DEFAULT_CASES, windows = MAX_WINDOWS;
    Json configuration;
    std::ofstream trace;
    try {
        check(argc >= 2 && argc % 2 == 0, "expected group [--seed N] [--cases N] [--windows N] [--trace path]");
        const std::string_view group = argv[1];
        check(group == "templates" || group == "actions" || group == "disruptions", "unknown group");
        for (int i = 2; i < argc; i += 2) {
            const std::string_view key = argv[i];
            if (key == "--seed")
                seed = number(argv[i + 1]);
            else if (key == "--cases")
                cases = number(argv[i + 1]);
            else if (key == "--windows")
                windows = number(argv[i + 1]);
            else if (key == "--trace") {
                trace.exceptions(std::ios::failbit | std::ios::badbit);
                trace.open(argv[i + 1]);
            } else
                throw std::runtime_error("unknown option");
        }
        check(windows > 0 && cases > 0 && cases - 1 <= UINT64_MAX - seed, "invalid range");
        std::uint64_t victories = 0, draws = 0;
        for (std::uint64_t i = 0; i < cases; ++i, ++seed) {
            configuration = Json::object();
            const auto result = play(group, seed, configuration, trace, windows);
            victories += result == Result::victory;
            draws += result == Result::draw;
        }
        if (trace.is_open()) trace.close();
        std::printf("%s cases=%llu victory=%llu draw=%llu capped=%llu\n", argv[1], static_cast<unsigned long long>(cases), static_cast<unsigned long long>(victories), static_cast<unsigned long long>(draws), static_cast<unsigned long long>(cases - victories - draws));
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "group=%s seed=%llu configuration=%s: %s\n", argc > 1 ? argv[1] : "", static_cast<unsigned long long>(seed), configuration.dump().c_str(), e.what());
        return 1;
    }
}
