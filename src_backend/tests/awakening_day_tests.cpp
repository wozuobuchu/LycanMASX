#include "rule_match.hpp"

#include <algorithm>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;

    GameDefinition deck(std::initializer_list<R> cards, bool election = false) {
        auto definition = *make_definition({TemplateId::standard, 12});
        auto& table = definition.game_template;
        table.deck.clear();
        std::map<R, std::uint8_t> counts;
        for (auto role : cards)
            ++counts[role];
        for (auto [role, count] : counts)
            table.deck.push_back({role, count});
        table.player_count = static_cast<std::uint8_t>(cards.size());
        table.rules.sheriff_enabled = election;
        table.rules.victory_mode = VictoryMode::eliminate_opposing_faction;
        derive_windows(table);
        return definition;
    }

    Json decision(Match& m, SeatId actor) {
        const auto actions = m.self(actor).at("actions");
        for (const auto& action : actions)
            if (action.at("action") == "decision") return action;
        throw std::runtime_error("no personal response");
    }

    void reject(Match& m, SeatId actor) {
        m.act(actor, DecisionResponse{std::stoull(decision(m, actor).at("decision_id").get<std::string>()), Choice::reject, {}});
    }

    bool offered(Match& m, SeatId actor, std::string_view key) {
        const auto actions = m.self(actor).at("actions");
        return std::ranges::any_of(actions, [&](const auto& a) { return a.value("skill", "") == key; });
    }

    void guard_and_explosion() {
        using namespace std::chrono_literals;
        Match m(deck({R::awakened_guard, R::white_wolf_king, R::werewolf, R::villager, R::hunter, R::villager}));
        const auto guard = m.who("awakened_guard"), king = m.who("white_wolf_king");
        m.until("day_speech");
        const auto speaker = m.room().at("speaker");
        const auto window = m.game->window();
        m.now = m.game->deadline().value() - 1s;
        m.use(guard, S::awakened_protect, king);
        check(m.game->window() == window && !offered(m, guard, "awakened_protect"), "day protection interrupted or recharged");
        check(m.events("public_skill_used").empty(), "day guard was disclosed");
        m.act(king, UseSkill{{}, S::self_destruct, {}});
        check(m.alive(king) && !offered(m, king, "self_destruct") && offered(m, king, "self_destruct_attack"), "wrong explosion balance");
        check(m.room().at("speaker") == speaker && m.game->deadline().value() == m.now + 180s, "explosion lost the interrupted turn");
        check(m.room().at("participants").at(king).at("role") == "white_wolf_king", "saved explosion failed to reveal");
    }

    void protected_apostle_keeps_seal() {
        for (bool guarded : {false, true}) {
            Match m(deck({R::awakened_guard, R::red_moon_apostle, R::werewolf, R::seer, R::villager, R::villager}));
            const auto apostle = m.who("red_moon_apostle"), seer = m.who("seer");
            m.until("day_speech");
            if (guarded) m.use(m.who("awakened_guard"), S::awakened_protect, apostle);
            m.act(apostle, UseSkill{{}, S::self_destruct, {}});
            check(m.alive(apostle) == guarded, "unexpected apostle explosion result");
            const auto skills = m.self(apostle).at("skills");
            const auto remaining = [&](std::string_view name) {
                const auto it = std::ranges::find_if(skills, [&](const auto& skill) { return skill.value("skill", "") == name; });
                check(it != skills.end(), "missing apostle skill");
                return it->at("remaining");
            };
            check(remaining("self_destruct") == 0, "the explosion was not spent");
            check(remaining("seal_deities") == (guarded ? 1 : 0), "wrong seal balance after the apostle's explosion");
            m.until("night_actions", "wolves", 2);
            m.tick();
            check(offered(m, seer, "inspect_alignment") == guarded, "wrong inspection availability after the apostle's explosion");
        }
    }

    void independent_explosion_damage() {
        for (bool induced : {false, true}) {
            for (int mask = 0; mask < 4; ++mask) {
                Match m(deck({R::awakened_guard, R::awakened_guard, R::white_wolf_king, R::awakened_white_wolf_king, R::werewolf, R::villager, R::villager, R::villager, R::seer}));
                const auto king = m.who("awakened_white_wolf_king");
                const auto actor = induced ? m.who("villager") : m.who("white_wolf_king"), target = m.who("seer");
                m.until("day_speech");
                if (mask & 1) m.use(m.who("awakened_guard"), S::awakened_protect, actor);
                if (mask & 2) m.use(m.who("awakened_guard", 1), S::awakened_protect, target);
                const auto speaker = m.room().at("speaker");
                if (induced) {
                    check(!offered(m, king, "self_destruct"), "awakened king can explode directly");
                    const auto window = std::to_string(m.game->window());
                    m.use(king, S::induce_explosion, actor);
                    check(m.events("explosion_invitation") == Json::array({Json{{"event", "explosion_invitation"}, {"window_id", window}, {"target", actor}}}), "invitation source leaked");
                    check(m.events("public_skill_used").empty() && m.game->phase() == Phase::induced_explosion, "bad invitation timing");
                    const auto offer = decision(m, actor);
                    check(!offer.contains("skill_instance_id") && !offer.contains("source") && !offer.contains("skill"), "private source leaked to guest");
                    const auto id = std::stoull(offer.at("decision_id").get<std::string>());
                    for (auto seat : {king, actor}) {
                        const auto result = m.game->process_command({1, m.game->window(), m.seats.at(seat), ++m.seq, m.now, DecisionResponse{id, Choice::accept, {{actor}, 1}}});
                        check(result.error != CommandError::none, "another seat replied or guest selected self");
                    }
                    m.accept(actor, {{target}, 1});
                    check(m.events("card_revealed").empty() && m.events("induced_explosion").size() == 1, "induced explosion exposed a card");
                } else {
                    m.use(actor, S::self_destruct_attack, target);
                    check(m.room().at("participants").at(actor).at("role") == "white_wolf_king", "missing king reveal");
                }
                check(m.alive(actor) == bool(mask & 1) && m.alive(target) == bool(mask & 2), "coupled explosion wounds");
                std::vector<SeatId> words;
                while (m.game->phase() == Phase::last_words) {
                    words.push_back(m.room().at("speaker").get<SeatId>());
                    m.tick();
                }
                check(words.size() == (induced ? unsigned(!(mask & 1)) + unsigned(!(mask & 2)) : 0u), "wrong final speeches");
                if (mask & 1) {
                    check(m.game->phase() == Phase::day_speech && offered(m, king, "induce_explosion") != induced, "survivor did not resume day or recharge error");
                    if (speaker != target || (mask & 2)) check(m.room().at("speaker") == speaker, "did not resume interrupted seat");
                } else
                    check(m.room().at("night") == 2, "dead exploder did not end day");
            }
        }
    }

    void decline_or_timeout() {
        using namespace std::chrono_literals;
        for (bool timeout : {false, true}) {
            Match m(deck({R::awakened_white_wolf_king, R::werewolf, R::seer, R::villager, R::villager, R::villager}));
            m.until("day_speech");
            const auto king = m.who("awakened_white_wolf_king");
            const auto speaker = m.room().at("speaker");
            m.now = m.game->deadline().value() - 1s;
            m.use(king, S::induce_explosion, king);
            const auto invitation = decision(m, king);
            const auto window = std::to_string(m.game->window());
            if (timeout)
                m.tick();
            else
                reject(m, king);
            const auto reports = m.self(king).at("knowledge");
            const auto& answer = reports.back();
            check(reports.size() == 2 && reports.front().at("kind") == "skill_choice" && answer.at("kind") == "decision_choice", "self-invitation lost a private record");
            check(answer.at("phase") == "induced_explosion" && answer.at("decision_id") == invitation.at("decision_id") && answer.at("window_id") == window, "wrong invitation window");
            check(answer.at("choice") == (timeout ? "timeout" : "reject") && answer.at("targets") == Json::array(), "rejection confused with timeout");
            check(m.game->phase() == Phase::day_speech && m.room().at("speaker") == speaker && m.game->deadline() == m.now + 180s, "decline did not restore full turn");
            check(!offered(m, king, "induce_explosion") && m.events("explosion_invitation").size() == 1, "decline refunded or hid induction");
        }
    }

    void death_skill_eligibility() {
        Match m(deck({R::awakened_white_wolf_king, R::werewolf, R::awakened_hunter, R::awakened_hunter, R::villager, R::villager}));
        m.until("day_speech");
        const auto actor = m.who("awakened_hunter"), victim = m.who("awakened_hunter", 1);
        m.use(m.who("awakened_white_wolf_king"), S::induce_explosion, actor);
        m.accept(actor, {{victim}, 1});
        check(m.game->phase() == Phase::death_skill && decision(m, victim).at("skill") == "patrol", "wrong patrol owner");
        reject(m, victim);
        check(m.game->phase() == Phase::last_words && m.room().at("speaker") == actor, "exploder received a death skill or lost last words");
    }

    void declined_skill_decisions() {
        for (bool timeout : {false, true}) {
            Match m(deck({R::alchemist, R::awakened_hunter, R::order_prince, R::pufferfish, R::werewolf, R::villager, R::villager}));
            const auto hunter = m.who("awakened_hunter"), fish = m.who("pufferfish");
            const auto decline = [&](SeatId actor, const char* phase) {
                m.until(phase);
                const auto offer = decision(m, actor);
                auto expected = m.self(actor).at("knowledge");
                expected.push_back(Json{{"kind", "decision_choice"}, {"phase", phase}, {"window_id", std::to_string(m.game->window())}, {"day", 1}, {"night", 1}, {"decision_id", offer.at("decision_id")}, {"choice", timeout ? "timeout" : "reject"}, {"targets", Json::array()}, {"skill", offer.at("skill")}, {"skill_instance_id", offer.at("skill_instance_id")}});
                if (timeout)
                    m.tick();
                else
                    reject(m, actor);
                check(m.self(actor).at("knowledge") == expected, "declined skill lost its window, instance or answer");
            };
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, hunter);
            decline(m.who("alchemist"), "alchemy");
            decline(hunter, "death_skill");
            m.until("exile_vote");
            m.act(m.who("villager"), CastVote{fish});
            decline(m.who("order_prince"), "before_exile");
            decline(fish, "after_vote");
        }
    }

    void challenge_chain() {
        for (bool miss : {false, true}) {
            Match m(deck({R::awakened_knight, R::awakened_guard, R::werewolf, R::werewolf, R::werewolf, R::hunter, R::villager, R::villager, R::villager}, true));
            const auto knight = m.who("awakened_knight"), first = m.who("werewolf"), second = m.who("werewolf", 1);
            m.until("sheriff_signup");
            m.act(second, SheriffCandidacy{true});
            m.until("day_speech");
            m.use(m.who("awakened_guard"), S::awakened_protect, first);
            m.use(knight, S::awakened_duel, first);
            check(m.alive(first) && m.game->phase() == Phase::duel_pursuit, "guarded wolf ended pursuit");
            const auto offer = decision(m, knight);
            const auto& seats = offer.at("candidates");
            check(std::find(seats.begin(), seats.end(), first) == seats.end(), "repeatable duel");
            const auto id = std::stoull(offer.at("decision_id").get<std::string>());
            const auto window = std::to_string(m.game->window());
            const auto before = m.self(knight).at("knowledge");
            const auto bad = m.game->process_command({1, m.game->window(), m.seats.at(knight), ++m.seq, m.now, DecisionResponse{id, Choice::accept, {{first}, 1}}});
            check(bad.error == CommandError::invalid_target && m.game->phase() == Phase::duel_pursuit, "accepted repeated target");
            check(m.self(knight).at("knowledge") == before, "invalid pursuit left a private answer");
            m.accept(knight, {{second}, 1});
            const auto answer = m.self(knight).at("knowledge").back();
            check(answer.at("kind") == "decision_choice" && answer.at("phase") == "duel_pursuit" && answer.at("choice") == "accept", "missing pursuit decision");
            check(answer.at("decision_id") == offer.at("decision_id") && answer.at("window_id") == window && answer.at("targets") == Json::array({second}), "pursuit lost the selected seat or original offer");
            check(!m.alive(second) && m.game->phase() == Phase::duel_pursuit && m.room().at("sheriff") == second, "premature badge handoff");
            const auto next = decision(m, knight);
            const auto good = m.who("villager");
            if (miss) {
                m.accept(knight, {{good}, 1});
                check(!m.alive(good) && !m.alive(knight), "a mistaken challenge must strike both");
            } else
                m.tick();
            check(m.game->phase() == Phase::badge_transfer, "missing final badge decision");
            const auto reports = m.self(knight).at("knowledge");
            check(reports.size() == before.size() + 2 && reports.back().at("decision_id") == next.at("decision_id"), "successive pursuits overlapped");
            check(reports.back().at("choice") == (miss ? "accept" : "timeout") && reports.back().at("targets") == (miss ? Json::array({good}) : Json::array()), "lost the final decision");
            const auto sheriff_reports = m.self(second).at("knowledge");
            m.accept(second, {{first}, 1});
            check(m.self(second).at("knowledge") == sheriff_reports, "badge transfer wrote an unrelated private decision");
            check(m.room().at("sheriff") == first && m.room().at("speaker") == second, "badge and speeches were reordered");
            int count = 0;
            while (m.game->phase() == Phase::last_words) {
                ++count;
                m.tick();
            }
            check(count == (miss ? 3 : 1), "incorrect duel last words");
            check(miss ? m.game->phase() == Phase::day_speech : m.room().at("night") == 2, "wrong end of pursuit");
        }
    }

    void pursuit_without_candidates() {
        Match m(deck({R::awakened_knight, R::awakened_guard, R::werewolf, R::villager, R::villager, R::villager}));
        const auto knight = m.who("awakened_knight"), guard = m.who("awakened_guard"), wolf = m.who("werewolf");
        m.until("day_speech");
        m.use(guard, S::awakened_protect, wolf);
        m.use(knight, S::awakened_duel, wolf);
        const auto original = decision(m, knight);
        check(original.at("candidates").size() == 4, "wrong initial pursuit candidates");
        for (auto seat : {guard, m.who("villager"), m.who("villager", 1), m.who("villager", 2)})
            m.remove(seat);
        const auto remaining = decision(m, knight);
        check(remaining.at("decision_id") == original.at("decision_id") && remaining.at("candidates").empty(), "unexpected pursuit update");
        check(remaining.at("choices") == Json::array({"reject"}), "an exhausted pursuit offered an invalid challenge");
        reject(m, knight);
        check(m.room().at("night") == 2, "sheathing without candidates failed to start the next night");
    }

    void challenge_responses() {
        Match m(deck({R::awakened_knight, R::awakened_wolf_beauty, R::werewolf, R::villager, R::villager, R::villager, R::awakened_hunter, R::seer}));
        const auto knight = m.who("awakened_knight"), beauty = m.who("awakened_wolf_beauty"), hunter = m.who("awakened_hunter");
        m.until("night_actions", "bindings");
        m.use(beauty, S::awakened_charm, hunter);
        m.until("day_speech");
        m.use(knight, S::awakened_duel, beauty);
        check(m.alive(beauty) && !m.alive(hunter) && m.game->phase() == Phase::death_skill, "substitution skipped the death skill");
        reject(m, hunter);
        check(m.game->phase() == Phase::duel_pursuit, "substitution failed to allow another challenge");
        const auto candidates = decision(m, knight).at("candidates");
        check(std::find(candidates.begin(), candidates.end(), beauty) == candidates.end(), "substituted wolf still selectable");
        m.accept(knight, {{m.who("werewolf")}, 1});
        reject(m, knight);
        const auto sheathed = m.self(knight).at("knowledge").back();
        check(sheathed.at("choice") == "reject" && sheathed.at("targets").empty(), "sheathing was recorded as timeout or another hit");
        check(m.game->phase() == Phase::last_words && m.room().at("speaker") == m.who("werewolf"), "wrong deferred words after sheathing");

        Match win(deck({R::awakened_knight, R::werewolf, R::werewolf, R::villager, R::villager, R::villager}));
        const auto k = win.who("awakened_knight");
        win.until("day_speech");
        win.use(k, S::awakened_duel, win.who("werewolf"));
        win.accept(k, {{win.who("werewolf", 1)}, 1});
        check(win.game->status() == GameStatus::finished && win.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}), "victory did not preempt pursuit");
    }

    void saved_election() {
        Match m(deck({R::white_wolf_king, R::awakened_guard, R::awakened_knight, R::awakened_white_wolf_king, R::villager, R::villager, R::villager, R::seer}, true));
        const auto king = m.who("white_wolf_king"), guest = m.who("villager"), other = m.who("villager", 1);
        m.use(m.who("awakened_guard"), S::awakened_protect, king);
        m.until("sheriff_signup");
        for (auto seat : {king, guest, other})
            m.act(seat, SheriffCandidacy{true});
        m.tick();
        const auto speaker = m.room().at("speaker");
        check(!offered(m, m.who("awakened_knight"), "awakened_duel") && !offered(m, m.who("awakened_white_wolf_king"), "induce_explosion"), "exile abilities allowed in election");
        m.act(king, UseSkill{{}, S::self_destruct, {}});
        check(m.game->phase() == Phase::sheriff_speech && m.room().at("speaker") == speaker && !m.room().at("badge_discarded").get<bool>(), "guarded explosion interrupted election");
        m.use(king, S::self_destruct_attack, guest);
        check(m.alive(king) && !m.alive(guest) && m.room().at("candidates").size() == 2, "saved king cancelled election or retained victim");
        m.until("sheriff_vote");
        m.act(m.who("seer"), CastVote{other});
        m.until("day_speech");
        check(m.room().at("sheriff") == other, "guarded explosions swallowed the badge");
    }

    void runoff_and_exile() {
        Match m(deck({R::werewolf, R::awakened_white_wolf_king, R::awakened_guard, R::awakened_knight, R::villager, R::villager, R::villager}));
        const auto knight = m.who("awakened_knight"), wolf = m.who("werewolf"), king = m.who("awakened_white_wolf_king");
        const auto other = m.who("villager");
        m.until("exile_vote");
        m.act(knight, CastVote{wolf});
        m.act(king, CastVote{other});
        m.tick();
        check(m.game->phase() == Phase::tie_speech && offered(m, knight, "awakened_duel"), "missing runoff opportunity");
        const auto vote = m.room().at("vote");
        m.use(m.who("awakened_guard"), S::awakened_protect, wolf);
        m.act(wolf, UseSkill{{}, S::self_destruct, {}});
        m.use(king, S::induce_explosion, knight);
        reject(m, knight);
        check(m.game->phase() == Phase::tie_speech && m.room().at("vote") == vote, "runoff candidates or round lost");
        m.until("tie_vote");
        m.act(knight, CastVote{wolf});
        m.tick();
        check(m.alive(wolf) && m.room().at("night") == 2 && m.events("death").empty(), "protected exile removed the candidate");
    }

    void protected_challenges_and_guns() {
        for (int mask = 1; mask < 4; ++mask) {
            Match m(deck({R::awakened_guard, R::awakened_guard, R::awakened_knight, R::villager, R::villager, R::werewolf}));
            const auto knight = m.who("awakened_knight"), other = m.who("villager");
            m.until("day_speech");
            if (mask & 1) m.use(m.who("awakened_guard"), S::awakened_protect, knight);
            if (mask & 2) m.use(m.who("awakened_guard", 1), S::awakened_protect, other);
            m.use(knight, S::awakened_duel, other);
            check(m.alive(knight) == bool(mask & 1) && m.alive(other) == bool(mask & 2), "missed challenge coupled both wounds");
            check(m.room().at("participants").at(knight).at("role") == "awakened_knight", "protected challenger was hidden");
            if (mask == 3)
                check(m.game->phase() == Phase::day_speech && !offered(m, knight, "awakened_duel"), "guarded miss did not consume skill");
        }
        Match gun(deck({R::awakened_guard, R::hunter, R::villager, R::villager, R::werewolf, R::werewolf}));
        const auto hunter = gun.who("hunter"), target = gun.who("villager");
        gun.until("day_speech");
        gun.use(gun.who("awakened_guard"), S::awakened_protect, target);
        gun.until("exile_vote");
        gun.act(target, CastVote{hunter});
        gun.tick();
        gun.accept(hunter, {{target}, 1});
        check(gun.alive(target) && gun.events("death").size() == 1, "day shot pierced guard");
    }

    void copied_challenge_and_induction() {
        for (bool duel : {false, true}) {
            Match m(deck({R::awakened_hidden_wolf, R::awakened_white_wolf_king, R::awakened_knight, R::werewolf, R::villager, R::villager, R::villager, R::seer}));
            const auto mimic = m.who("awakened_hidden_wolf");
            const auto original = m.who(duel ? "awakened_knight" : "awakened_white_wolf_king");
            const auto name = duel ? "awakened_duel" : "induce_explosion";
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, original);
            m.until("day_speech");
            check(offered(m, mimic, name) && offered(m, original, name), "missing copied speech skill");
            if (duel) {
                m.use(mimic, S::awakened_duel, m.who("werewolf"));
                check(m.game->phase() == Phase::duel_pursuit, "copied challenge lost pursuit");
            } else {
                m.use(mimic, S::induce_explosion, original);
                reject(m, original);
                check(!offered(m, mimic, name) && offered(m, original, name), "copies shared charges");
            }
        }
    }

    void guarded_election_with_pending_wound() {
        Match m(deck({R::awakened_guard, R::white_wolf_king, R::werewolf, R::seer, R::villager, R::villager, R::villager}, true));
        const auto king = m.who("white_wolf_king"), target = m.who("villager"), other = m.who("seer");
        m.use(m.who("awakened_guard"), S::awakened_protect, king);
        m.until("night_actions", "wolves");
        m.use(king, S::wolf_attack, target);
        m.until("sheriff_signup");
        for (auto seat : {target, other, king})
            m.act(seat, SheriffCandidacy{true});
        m.tick();
        m.use(king, S::self_destruct_attack, target);
        const auto view = m.room();
        const auto& candidates = view.at("candidates");
        check(candidates.size() == 2 && std::find(candidates.begin(), candidates.end(), target) == candidates.end(), "a publicly eliminated candidate with an earlier night wound remained eligible");
        m.until("sheriff_vote");
        m.act(m.who("villager", 1), CastVote{other});
        m.until("day_speech");
        check(m.room().at("sheriff") == other && m.events("death").size() == 1, "dawn duplicated a known death or cancelled election");
    }

    void induced_before_rescue() {
        auto def = deck({R::alchemist, R::awakened_white_wolf_king, R::werewolf, R::hunter, R::awakened_guard, R::villager, R::villager, R::villager});
        def.game_template.rules.reveal_eliminated_roles = true;
        Match m(def);
        const auto hunter = m.who("hunter"), guest = m.who("villager");
        m.until("night_actions", "wolves", 2);
        m.use(m.who("werewolf"), S::wolf_attack, hunter);
        m.until("day_speech", "", 2);
        m.use(m.who("awakened_white_wolf_king"), S::induce_explosion, hunter);
        m.accept(hunter, {{guest}, 1});
        // The certain public death removed the only legal rescue target.
        check(m.game->phase() == Phase::last_words && m.room().at("speaker") == hunter, "earlier wound enabled a gun or suppressed induced words");
        check(!m.room().at("participants").at(hunter).contains("role"), "prior wound revealed the induced hunter");
        m.tick();
        check(m.game->phase() == Phase::last_words && m.room().at("speaker") == guest, "missing carried player's speech");
        m.tick();
        check(m.room().at("night") == 3, "induction did not resume the night schedule");

        for (bool guard : {false, true}) {
            for (bool rescue : {false, true}) {
                Match table(def);
                const auto carried = table.who("hunter"), actor = table.who("villager"), alchemist = table.who("alchemist");
                table.until("night_actions", "wolves", 2);
                table.use(table.who("werewolf"), S::wolf_attack, carried);
                table.until("day_speech", "", 2);
                if (guard) table.use(table.who("awakened_guard"), S::awakened_protect, carried);
                table.use(table.who("awakened_white_wolf_king"), S::induce_explosion, actor);
                table.accept(actor, {{carried}, 1});
                check(table.game->phase() == Phase::alchemy, "reserved strike bypassed rescue");
                if (rescue)
                    table.accept(alchemist, {{carried}, 1});
                else
                    reject(table, alchemist);
                if (!guard || !rescue) {
                    check(table.game->phase() == Phase::death_skill, "carried hunter was denied a gun");
                    reject(table, carried);
                } else
                    check(table.alive(carried), "day guard and alchemy did not prevent both hits");
                std::vector<SeatId> words;
                while (table.game->phase() == Phase::last_words) {
                    words.push_back(table.room().at("speaker").get<SeatId>());
                    table.tick();
                }
                std::vector<SeatId> expected{actor};
                if (!guard) expected.insert(rescue ? expected.end() : expected.begin(), carried);
                check(words == expected && table.room().at("night") == 3, "induced strike and pending knife produced incorrect speeches");
            }
        }
    }
} // namespace

int main() {
    try {
        guard_and_explosion();
        protected_apostle_keeps_seal();
        independent_explosion_damage();
        decline_or_timeout();
        death_skill_eligibility();
        declined_skill_decisions();
        challenge_chain();
        pursuit_without_candidates();
        challenge_responses();
        saved_election();
        runoff_and_exile();
        protected_challenges_and_guns();
        copied_challenge_and_induction();
        guarded_election_with_pending_wound();
        induced_before_rescue();
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
