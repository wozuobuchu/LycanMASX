#include "rule_match.hpp"

#include <algorithm>
#include <set>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;

    GameDefinition board(std::initializer_list<R> cards) {
        auto def = *make_definition({TemplateId::standard, 12});
        auto& t = def.game_template;
        std::map<R, std::uint8_t> counts;
        for (auto role : cards)
            ++counts[role];
        t.deck.clear();
        for (auto [role, count] : counts)
            t.deck.push_back({role, count});
        t.player_count = static_cast<std::uint8_t>(cards.size());
        t.rules.sheriff_enabled = false;
        t.rules.victory_mode = VictoryMode::eliminate_opposing_faction;
        derive_windows(t);
        return def;
    }

    bool offered(Match& m, SeatId seat, std::string_view key) {
        const auto actions = m.self(seat).at("actions");
        return std::ranges::any_of(actions, [&](const auto& a) { return a.value("skill", "") == key; });
    }

    std::set<SeatId> candidates(Match& m, SeatId caster) {
        const auto actions = m.self(caster).at("actions");
        for (const auto& item : actions)
            if (item.value("skill", "") == "convert_neighbor") return item.at("candidates").get<std::set<SeatId>>();
        throw std::runtime_error("conversion window missing");
    }

    Match adjacent(const GameDefinition& definition, const std::string& role) {
        // Find the same geometry under each standard library's shuffle.
        for (unsigned seed = 0; seed < 128; ++seed) {
            Match m(definition, seed);
            const auto wolf = m.who("awakened_gargoyle"), target = m.who(role);
            if ((wolf + 1) % m.seats.size() == target || (target + 1) % m.seats.size() == wolf) return m;
        }
        throw std::runtime_error("missing adjacent deal");
    }

    void conversion_ring() {
        const auto definition = board({R::awakened_gargoyle, R::werewolf, R::hidden_wolf, R::cursed_fox, R::villager, R::villager, R::villager, R::villager, R::villager, R::villager, R::villager, R::villager});
        std::set<R> timeout_results;
        bool wrapped = false;
        for (unsigned seed = 0; seed < 192; ++seed) {
            Match m(definition, seed);
            const auto caster = m.who("awakened_gargoyle"), wolf = m.who("werewolf");
            const auto hidden = m.who("hidden_wolf"), fox = m.who("cursed_fox");
            m.until("night_actions", "wolves");
            check(offered(m, caster, "wolf_attack") && m.self(caster).at("mutual_wolves") == Json::array({wolf}), "gargoyle missed the meeting");
            m.until("night_actions", "conversion", 1);
            std::set<SeatId> expected;
            for (const auto who : {caster, wolf, hidden}) {
                expected.insert(static_cast<SeatId>((who + 11) % 12));
                expected.insert(static_cast<SeatId>((who + 1) % 12));
                if (who == 0 || who == 11) wrapped = true;
            }
            expected.erase(caster);
            expected.erase(wolf);
            check(candidates(m, caster) == expected, "conversion omitted hidden wolf neighbours or filtered a secret target");
            const auto before = m.self(caster);
            for (const auto who : {caster, wolf}) {
                const auto result = m.game->process_command({1, m.game->window(), m.seats.at(caster), ++m.seq, m.now, UseSkill{{}, S::convert_neighbor, SeatTargets{{who}, 1}}});
                check(result.error == CommandError::invalid_target && !result.state_changed, "known packmate accepted");
            }
            const auto pass = m.game->process_command({1, m.game->window(), m.seats.at(caster), ++m.seq, m.now, PassAction{}});
            check(pass.error == CommandError::invalid_command && m.self(caster) == before, "mandatory conversion could be passed");
            m.tick();
            m.until("day_speech");
            const auto view = m.self(caster);
            const auto& knowledge = view.at("knowledge");
            check(knowledge.size() == 1 && knowledge.front().at("skill") == "convert_neighbor" && knowledge.front().at("automatic") == true, "unexpected conversion report");
            const auto selected = knowledge.front().at("targets").front().get<SeatId>();
            check(expected.contains(selected), "automatic conversion left its candidate set");
            timeout_results.insert(selected == hidden ? R::hidden_wolf : selected == fox ? R::cursed_fox
                                                                                         : R::villager);
            check(view.at("skills").back().at("remaining") == 0, "a failed conversion refunded its charge");
            for (const auto& [seat, id] : m.seats) {
                const auto reports = m.self(seat).at("knowledge");
                const bool received = std::ranges::any_of(reports, [](const auto& report) { return report.value("kind", "") == "converted"; });
                check(received == (seat == selected && selected != hidden && selected != fox), "conversion was rerolled or disclosed to the wrong seat");
            }
            if (timeout_results.size() == 3 && wrapped) return;
        }
        throw std::runtime_error("timeout missed a conversion result or wraparound case");
    }

    void secret_conversion() {
        auto m = adjacent(board({R::awakened_gargoyle, R::werewolf, R::hidden_wolf, R::guard, R::seer, R::seer, R::villager, R::villager}), "guard");
        const auto caster = m.who("awakened_gargoyle"), wolf = m.who("werewolf"), hidden = m.who("hidden_wolf");
        const auto target = m.who("guard"), first = m.who("seer"), second = m.who("seer", 1);
        m.until("night_actions", "conversion");
        m.use(caster, S::convert_neighbor, target);
        m.until("night_actions", "seer");
        check(m.self(target).at("faction") == GOOD_FACTION, "conversion changed the first inspection window");
        m.use(first, S::inspect_alignment, target);
        m.until("day_speech");
        check(m.inspections(first).back().at("faction") == GOOD_FACTION, "first-night inspection observed conversion");
        const auto report = m.self(target).at("knowledge").back();
        check(report.at("kind") == "converted" && report.at("day") == 1 && !report.contains("target"), "conversion notice missing or identified its source");
        check(m.self(target).at("faction") == WOLF_FACTION && m.self(target).at("role") == "guard", "conversion changed the original card");
        check(m.self(caster).at("knowledge").size() == 1 && m.self(caster).at("knowledge").back().at("targets") == Json::array({target}), "caster learned conversion result");
        m.until("night_actions", "guard", 2);
        check(offered(m, target, "protect") && m.self(target).at("known_wolves").empty(), "converted guard lost its power or met the pack");
        m.use(target, S::protect, target);
        m.until("night_actions", "wolves", 2);
        for (const auto actor : {caster, wolf, hidden}) {
            const auto known = m.self(actor).at("known_wolves");
            check(std::find(known.begin(), known.end(), target) == known.end(), "converted player entered a recognition list");
        }
        check(!offered(m, target, "wolf_attack") && !m.self(target).contains("wolf_attack_votes") && !m.self(target).contains("chat"), "converted player gained pack access");
        m.use(caster, S::wolf_attack, target);
        m.until("night_actions", "seer", 2);
        m.use(second, S::inspect_alignment, target);
        m.until("day_speech", "", 2);
        check(m.alive(target) && m.inspections(second).back().at("faction") == WOLF_FACTION, "conversion lost protection or failed to change alignment");
        m.until("night_actions", "wolves", 3);
        m.remove(caster);
        check(!offered(m, target, "wolf_attack"), "premature succession");
        m.remove(wolf);
        check(offered(m, target, "wolf_attack") && offered(m, hidden, "wolf_attack"), "conversion and hidden wolf did not share succession");
        check(m.self(target).at("skills").size() == 1 && m.self(target).at("skills").front().at("skill") == "wolf_attack", "original skills survived succession");
        const auto victim = m.who("villager");
        m.use(target, S::wolf_attack, victim);
        m.until("day_speech", "", 3);
        check(!m.alive(victim), "converted claw did not vote");
    }

    void raven_meeting_after_conversion() {
        auto m = adjacent(board({R::awakened_gargoyle, R::raven_claw_wolf, R::werewolf, R::villager, R::villager, R::villager, R::villager}), "villager");
        const auto caster = m.who("awakened_gargoyle"), raven = m.who("raven_claw_wolf"), target = m.who("villager");
        m.until("night_actions", "conversion");
        m.use(caster, S::convert_neighbor, target);
        m.until("day_speech");
        m.remove(m.who("werewolf"));
        m.until("night_actions", "wolves", 2);
        const auto view = m.self(raven);
        check(view.at("known_wolves").empty() && view.at("mutual_wolves").empty(), "raven recognized the pack while three true wolves survived");
        check(!m.game->living_packmates(caster, raven) && !view.contains("chat") && !view.contains("wolf_attack_votes"), "raven gained early pack chat or ballot access");
        check(!offered(m, raven, "wolf_attack") && m.self(target).at("known_wolves").empty(), "conversion unlocked the raven or disclosed a packmate");
        check(m.reports(raven, "team_vote_acquired").empty(), "raven received a premature voting notice");
        m.until("day_speech", "", 2);
        m.remove(target);
        m.until("night_actions", "wolves", 3);
        check(m.self(raven).at("known_wolves") == Json::array({caster}) && m.game->living_packmates(caster, raven) && offered(m, raven, "wolf_attack"), "raven did not unlock after the third true wolf left");
        m.until("night_actions", "wolves", 4);
        const auto notices = m.reports(raven, "team_vote_acquired");
        check(notices.size() == 1 && notices.front().at("night") == 3, "raven unlock missing or repeated every night");
    }

    void exchange_conversion() {
        auto m = adjacent(board({R::awakened_gargoyle, R::magician, R::villager, R::witch, R::villager, R::villager}), "villager");
        const auto caster = m.who("awakened_gargoyle"), selected = m.who("villager"), target = m.who("witch");
        m.act(m.who("magician"), UseSkill{{}, S::exchange_targets, SeatTargets{{selected, target}, 2}});
        m.until("night_actions", "conversion");
        m.use(caster, S::convert_neighbor, selected);
        m.until("day_speech");
        check(m.self(target).at("faction") == WOLF_FACTION && m.self(selected).at("faction") == GOOD_FACTION, "conversion ignored the exchange");
        const auto view = m.self(caster);
        check(view.at("knowledge").back().at("targets") == Json::array({selected}) && view.at("skills").back().at("previous_targets") == Json::array({selected}), "conversion disclosed an exchanged seat");
    }

    void simultaneous_succession() {
        Match m(board({R::hidden_wolf, R::awakened_hidden_wolf, R::werewolf, R::villager, R::villager, R::villager}));
        const auto first = m.who("hidden_wolf"), second = m.who("awakened_hidden_wolf"), wolf = m.who("werewolf");
        m.until("night_actions", "wolves");
        check(!offered(m, first, "wolf_attack") && !offered(m, second, "wolf_attack"), "waiting wolves voted early");
        check(m.reports(first, "team_vote_acquired").empty() && m.reports(second, "team_vote_acquired").empty(), "premature team vote report");
        m.remove(wolf);
        check(offered(m, first, "wolf_attack") && offered(m, second, "wolf_attack"), "one successor blocked another");
        const auto left = m.who("villager"), right = m.who("villager", 1);
        m.use(first, S::wolf_attack, left);
        m.use(second, S::wolf_attack, right);
        m.until("day_speech");
        check(m.alive(left) != m.alive(right), "successors did not share one pack knife");
        for (const auto successor : {first, second}) {
            const auto reports = m.reports(successor, "team_vote_acquired");
            check(reports.size() == 1 && reports.front().at("lost_skills") == false, "shared succession report missing or repeated");
        }
    }

    void shared_converted_vote() {
        Match m(board({R::awakened_gargoyle, R::awakened_gargoyle, R::guard, R::witch, R::seer, R::villager, R::villager, R::villager}));
        const auto a = m.who("awakened_gargoyle"), b = m.who("awakened_gargoyle", 1);
        m.until("night_actions", "conversion");
        const auto options = candidates(m, a);
        check(options == candidates(m, b) && options.size() >= 2, "converters did not share the same eligible neighbours");
        const auto first = *options.begin(), second = *options.rbegin();
        m.use(a, S::convert_neighbor, first);
        m.use(b, S::convert_neighbor, second);
        m.until("day_speech");
        m.remove(a);
        m.remove(b);
        m.until("night_actions", "wolves", 2);
        for (const auto seat : {first, second}) {
            const auto hand = m.self(seat);
            check(hand.at("skills").size() == 1 && offered(m, seat, "wolf_attack"), "one conversion prevented simultaneous succession");
            check(hand.at("known_wolves").empty() && !hand.contains("chat"), "two converted voters recognized each other");
        }
    }

    void blocked_pack_vote() {
        Match m(board({R::nightmare, R::werewolf, R::hidden_wolf, R::witch, R::alchemist, R::villager, R::villager}));
        const auto wolf = m.who("werewolf"), hidden = m.who("hidden_wolf"), nightmare = m.who("nightmare");
        const auto target = m.who("villager");
        m.until("night_actions", "fear");
        m.use(nightmare, S::fear, wolf);
        m.until("night_actions", "wolves", 1);
        check(!offered(m, hidden, "wolf_attack"), "fear started succession");
        m.use(wolf, S::wolf_attack, target);
        m.use(nightmare, S::wolf_attack, target);
        m.until("night_actions", "witch", 1);
        check(m.self(m.who("witch")).at("rescue_targets").empty() && m.self(m.who("alchemist")).at("team_attack_target").is_null(), "blocked vote produced a wound");
        m.until("day_speech");
        check(m.alive(target), "fear failed to block a voted attack");
    }

    void conversion_victory() {
        {
            auto def = board({R::awakened_gargoyle, R::witch, R::villager, R::villager, R::villager, R::villager});
            def.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            def.game_template.rules.sheriff_enabled = true;
            auto m = adjacent(def, "witch");
            const auto caster = m.who("awakened_gargoyle"), witch = m.who("witch");
            m.until("night_actions", "conversion");
            m.use(caster, S::convert_neighbor, witch);
            m.until("sheriff_signup");
            check(m.self(witch).at("faction") == WOLF_FACTION && m.game->status() == GameStatus::running, "conversion skipped the election");
            m.tick();
            check(m.game->status() == GameStatus::finished && m.events("death").empty(), "peaceful conversion required a fabricated death");
            const auto outcome = m.room().at("outcome");
            const auto& winners = outcome.at("winning_players");
            check(outcome.at("winning_factions") == Json::array({WOLF_FACTION}) && std::find(winners.begin(), winners.end(), std::to_string(m.seats.at(witch))) != winners.end(), "conversion failed to move the last deity to the winning group");
        }
        {
            auto def = board({R::awakened_gargoyle, R::witch, R::cursed_fox, R::villager, R::villager, R::villager});
            def.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            auto m = adjacent(def, "witch");
            const auto caster = m.who("awakened_gargoyle"), witch = m.who("witch"), fox = m.who("cursed_fox");
            m.until("night_actions", "wolves");
            m.use(caster, S::wolf_attack, m.who("villager"));
            m.use(caster, S::convert_neighbor, witch);
            m.until("night_actions", "witch");
            m.use(witch, S::poison, fox);
            check(!m.alive(fox) && m.game->status() == GameStatus::finished && m.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "a poisoned fox intercepted a conversion before dawn finished");
        }
        {
            auto def = board({R::awakened_gargoyle, R::hunter, R::cursed_fox, R::guard, R::seer, R::villager});
            def.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            auto m = adjacent(def, "villager");
            const auto caster = m.who("awakened_gargoyle"), hunter = m.who("hunter"), fox = m.who("cursed_fox");
            m.until("night_actions", "wolves");
            m.use(caster, S::wolf_attack, hunter);
            m.use(caster, S::convert_neighbor, m.who("villager"));
            m.until("death_skill");
            m.accept(hunter, SeatTargets{{fox}, 1});
            check(!m.alive(fox) && m.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "conversion victory ignored a dawn death response");
        }
        {
            auto def = board({R::awakened_gargoyle, R::alchemist, R::villager, R::villager, R::villager, R::villager});
            def.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            auto m = adjacent(def, "alchemist");
            const auto caster = m.who("awakened_gargoyle"), alchemist = m.who("alchemist"), victim = m.who("villager");
            m.until("night_actions", "wolves");
            m.use(caster, S::wolf_attack, victim);
            m.use(caster, S::convert_neighbor, alchemist);
            m.until("alchemy");
            m.accept(alchemist, SeatTargets{{victim}, 1});
            check(m.game->status() == GameStatus::finished && m.alive(victim) && m.events("death").empty(), "conversion preempted rescue or missed its victory");
        }
    }

    void learned_conversion_recipe() {
        for (const bool copy : {true, false}) {
            auto m = adjacent(board({R::awakened_gargoyle, copy ? R::awakened_hidden_wolf : R::awakened_lonely_maiden, R::cursed_fox, R::guard, R::villager, R::villager, R::villager}), "cursed_fox");
            const auto source = m.who("awakened_gargoyle"), fox = m.who("cursed_fox");
            const auto student = m.who(copy ? "awakened_hidden_wolf" : "awakened_lonely_maiden");
            m.until("night_actions", copy ? "copy" : "idol");
            m.use(student, copy ? S::copy_skill : S::choose_idol, source);
            m.until("night_actions", "conversion", 1);
            m.use(source, S::convert_neighbor, fox);
            m.until("day_speech");
            check(m.self(fox).at("faction") == FOX_FACTION && m.self(source).at("skills").back().at("remaining") == 0, "failed conversion was refunded");
            if (copy) {
                check(offered(m, student, "self_destruct"), "copied gargoyle omitted ordinary self-destruction");
                m.until("night_actions", "wolves", 2);
                m.tick();
                check(m.game->phase() != Phase::night_actions, "copied extra knife unlocked without a pack vote");
            }
            m.remove(source);
            const auto victim = m.who("villager");
            const auto night = copy ? 3 : 2;
            m.until("night_actions", "guard", night);
            m.use(m.who("guard"), S::protect, victim);
            m.until("night_actions", "wolves", night);
            check(offered(m, student, "wolf_attack"), "learner missing team vote");
            m.until("night_actions", "extra_attack", night);
            m.use(student, S::awakened_attack, victim);
            m.until("day_speech");
            check(m.alive(victim) && offered(m, student, "self_destruct"), "copied or inherited knife pierced protection or replaced self-destruction");
            const auto skills = m.self(student).at("skills");
            check(std::ranges::none_of(skills, [](const auto& item) { return item.at("skill") == "convert_neighbor"; }) && std::ranges::any_of(skills, [](const auto& item) { return item.at("skill") == "awakened_attack" && item.at("remaining") == 0; }), "learned conversion granted another recruitment or a reusable knife");
        }
    }

    void converted_maiden() {
        for (const bool inherits_first : {false, true}) {
            auto m = adjacent(board({R::awakened_gargoyle, R::awakened_lonely_maiden, R::guard, R::villager, R::villager, R::villager}), "awakened_lonely_maiden");
            const auto caster = m.who("awakened_gargoyle"), maiden = m.who("awakened_lonely_maiden"), guard = m.who("guard");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, guard);
            m.until("night_actions", "conversion");
            m.use(caster, S::convert_neighbor, maiden);
            m.until("day_speech");
            if (inherits_first) {
                m.remove(guard);
                m.until("night_actions", "guard", 2);
                check(m.self(maiden).at("faction") == WOLF_FACTION && offered(m, maiden, "protect"), "maiden lost her converted allegiance or failed to inherit");
                m.use(maiden, S::protect, maiden);
                m.until("night_actions", "wolves");
                check(!offered(m, maiden, "wolf_attack") && m.self(maiden).at("known_wolves").empty(), "converted heir joined the ordinary pack");
                m.remove(caster);
            } else {
                m.remove(caster);
                m.remove(guard);
                m.until("night_actions", "wolves", 2);
            }
            check(m.self(maiden).at("skills").size() == 1 && offered(m, maiden, "wolf_attack"), "idol restored a lost power after takeover");
            const auto reports = m.reports(maiden, "team_vote_acquired");
            check(reports.size() == 1 && reports.front().at("lost_skills") == true, "converted wolf lost its skills without a receipt");
            const auto inherited = m.reports(maiden, "inheritance");
            check(inherited.empty() != inherits_first && (!inherits_first || inherited.front().at("faction") == WOLF_FACTION), "converted heir learned the wrong allegiance");
            m.use(maiden, S::wolf_attack, maiden);
            m.until(inherits_first ? "day_speech" : "finished");
            check(m.alive(maiden) == inherits_first, "succession removed a settled guard or created a new one");
        }
    }

    void converted_bear() {
        auto m = adjacent(board({R::awakened_gargoyle, R::bear, R::seer, R::villager, R::villager, R::villager}), "bear");
        const auto caster = m.who("awakened_gargoyle"), bear = m.who("bear");
        m.until("night_actions", "conversion");
        m.use(caster, S::convert_neighbor, bear);
        m.until("day_speech");
        check(m.room().at("bear_roared") == true, "converted bear did not detect its neighboring wolf");
        m.remove(caster);
        m.until("night_actions", "wolves", 2);
        check(offered(m, bear, "wolf_attack") && m.self(bear).at("skills").size() == 1, "converted bear did not lose its original skill");
        m.until("day_speech", "", 2);
        const auto results = m.events("bear_result");
        check(m.room().at("bear_roared") == false && results.size() == 2 && results.back().at("day") == 2 && results.back().at("roared") == false, "missing silent dawn disclosed a hidden change of skills");
    }

    void alchemy_return_during_window() {
        auto m = adjacent(board({R::awakened_gargoyle, R::awakened_lonely_maiden, R::sun_devouring_maid, R::alchemist, R::seer, R::villager, R::villager}), "awakened_lonely_maiden");
        const auto caster = m.who("awakened_gargoyle"), maiden = m.who("awakened_lonely_maiden"), maid = m.who("sun_devouring_maid");
        const auto alchemist = m.who("alchemist"), target = m.who("villager");
        m.until("night_actions", "idol");
        m.use(maiden, S::choose_idol, maid);
        m.until("night_actions", "conversion");
        m.use(caster, S::convert_neighbor, maiden);
        m.until("day_speech");
        m.remove(maid);
        m.until("night_actions", "devour", 2);
        m.use(maiden, S::devour_skill, alchemist);
        m.until("night_actions", "wolves", 2);
        m.use(caster, S::wolf_attack, target);
        m.until("night_actions", "seer", 2);
        const auto window = m.game->window();
        const auto previous = m.reports(alchemist, "alchemy_wound");
        check(previous.size() == 1 && !m.self(alchemist).contains("team_attack_target") && m.reports(maiden, "alchemy_wound").back().at("target") == target, "knife was not restricted to the current holder");
        m.remove(caster);
        const auto restored = m.reports(alchemist, "alchemy_wound");
        check(m.game->window() == window && m.self(alchemist).at("team_attack_target") == target, "return did not restore same-window visibility");
        check(restored.size() == 2 && restored.back().at("window_id") == std::to_string(window) && restored.back().at("target") == target, "return missed the newly visible knife");
        m.until("day_speech", "", 2);
        check(m.reports(alchemist, "alchemy_wound") == restored, "same knife disclosed twice after a loan");
    }

    void revoke_open_power() {
        const auto check_takeover = [](Match& m, SeatId actor, Json expected) {
            const auto notices = m.reports(actor, "team_vote_acquired");
            check(notices.size() == 1 && notices.front().at("lost_skills") == true, "missing loss of original powers on succession");
            expected.push_back(notices.front());
            check(m.self(actor).at("knowledge") == expected, "revoked power was recorded as a choice or timeout");
        };
        {
            auto m = adjacent(board({R::awakened_gargoyle, R::werewolf, R::awakened_knight, R::villager, R::villager, R::villager}), "awakened_knight");
            const auto caster = m.who("awakened_gargoyle"), knight = m.who("awakened_knight");
            m.until("night_actions", "conversion");
            m.use(caster, S::convert_neighbor, knight);
            m.until("day_speech");
            m.use(knight, S::awakened_duel, m.who("werewolf"));
            check(m.game->phase() == Phase::duel_pursuit, "converted knight could not start pursuit");
            const auto before = m.self(knight).at("knowledge");
            m.remove(caster);
            check_takeover(m, knight, before);
            check(m.game->phase() != Phase::duel_pursuit && m.self(knight).at("skills").size() == 1, "lost duel kept its pursuit window");
            m.until("night_actions", "wolves", 2);
            check(offered(m, knight, "wolf_attack"), "former knight could not vote");
        }
        {
            auto m = adjacent(board({R::awakened_gargoyle, R::awakened_dream_weaver, R::villager, R::villager, R::villager, R::villager}), "awakened_dream_weaver");
            const auto caster = m.who("awakened_gargoyle"), dreamer = m.who("awakened_dream_weaver"), target = m.who("villager");
            m.until("night_actions", "dream");
            m.use(dreamer, S::awakened_dream, caster);
            m.until("night_actions", "conversion");
            m.use(caster, S::convert_neighbor, dreamer);
            m.until("night_actions", "dream", 2);
            m.use(dreamer, S::awakened_dream, target);
            m.use(caster, S::wolf_attack, target);
            check(m.game->phase() == Phase::dream_execution, "converted dreamer lost night-end decision before succession");
            const auto before = m.self(dreamer).at("knowledge");
            m.remove(caster);
            check_takeover(m, dreamer, before);
            check(m.game->phase() == Phase::day_speech && m.alive(target), "succession left a stale dream decision or erased settled protection");
        }
        {
            auto m = adjacent(board({R::awakened_gargoyle, R::alchemist, R::villager, R::villager, R::villager, R::villager}), "alchemist");
            const auto caster = m.who("awakened_gargoyle"), alchemist = m.who("alchemist"), target = m.who("villager");
            m.until("night_actions", "wolves");
            m.use(caster, S::wolf_attack, target);
            m.use(caster, S::convert_neighbor, alchemist);
            m.until("alchemy");
            const auto before = m.self(alchemist).at("knowledge");
            m.remove(caster);
            check_takeover(m, alchemist, before);
            check(m.game->phase() != Phase::alchemy && !m.alive(target), "former alchemist retained the rescue window");
        }
    }
} // namespace

int main() {
    try {
        conversion_ring();
        secret_conversion();
        raven_meeting_after_conversion();
        exchange_conversion();
        simultaneous_succession();
        shared_converted_vote();
        blocked_pack_vote();
        conversion_victory();
        learned_conversion_recipe();
        converted_maiden();
        converted_bear();
        alchemy_return_during_window();
        revoke_open_power();
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
