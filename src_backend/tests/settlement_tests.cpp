#include "rule_match.hpp"
#include "test_catalog.hpp"
#include <algorithm>
#include <set>
namespace {
    using namespace rule_test;
    void team_attack_tally() {
        constexpr unsigned WOLVES = 5;
        auto definition = *make_definition({TemplateId::standard, 12});
        auto& board = definition.game_template;
        board.deck = {{RoleId::werewolf, WOLVES}, {RoleId::villager, 5}, {RoleId::witch, 1}, {RoleId::guard, 1}};
        board.rules.sheriff_enabled = false;
        derive_windows(board);

        std::set<unsigned> tied_winners;
        for (unsigned seed = 0; seed < 16; ++seed) {
            const auto settle = [&](std::array<unsigned, 3> votes, bool pass_remaining, std::initializer_list<unsigned> expected) {
                Match m(definition, seed);
                const std::array targets{m.who("villager"), m.who("villager", 1), m.who("villager", 2)};
                m.until("night_actions", "guard");
                m.use(m.who("guard"), SkillId::protect, targets[0]);
                m.until("night_actions", "wolves");
                unsigned voter = 0;
                for (std::size_t i = 0; i < votes.size(); ++i)
                    for (unsigned n = 0; n < votes[i]; ++n)
                        m.use(m.who("werewolf", voter++), SkillId::wolf_attack, targets[i]);
                while (pass_remaining && voter < WOLVES)
                    m.act(m.who("werewolf", voter++), PassAction{});

                m.until("night_actions", "witch");
                const auto attack = m.self(m.who("witch")).at("rescue_targets");
                if (expected.size() == 0)
                    check(attack == Json::array(), "zero votes produced an ordinary wolf attack");
                else {
                    const auto winner = std::find_if(expected.begin(), expected.end(), [&](unsigned i) { return attack == Json::array({targets[i]}); });
                    check(winner != expected.end(), "wolf attack missed the highest vote total");
                    if (expected.size() > 1) tied_winners.insert(*winner);
                }
                m.until("day_speech");
                return m.room().at("speaker").get<SeatId>();
            };
            // Protection leaves the same speakers alive; a unique winner must preserve the next random draw.
            const auto quiet_night = settle({0, 0, 0}, false, {});
            check(settle({2, 1, 1}, true, {0}) == quiet_night, "unique plurality consumed randomness");
            settle({2, 2, 1}, false, {0, 1});
            settle({0, 0, 1}, true, {2});
            settle({0, 0, 0}, true, {});
        }
        check(tied_winners.size() == 2, "fixed seeds never selected one of the tied leaders");
    }
    void team_attack() {
        for (bool closed : {false, true})
            for (bool voter_leaves : {false, true}) {
                Match m(TemplateId::six_player_open, 6);
                auto voter = m.who("werewolf", 1), victim = m.who("villager");
                const auto peer = m.who("werewolf");
                m.use(voter, SkillId::wolf_attack, victim);
                check(m.self(peer).at("wolf_attack_votes") == Json::array({{{"seat", voter}, {"target", victim}}}), "packmate could not see submitted attack");
                if (closed) m.tick();
                m.remove(voter_leaves ? voter : peer);
                check(!m.self(peer).contains("wolf_attack_votes") && !m.self(voter).contains("wolf_attack_votes"), "departed or solitary wolf retained team view");
                m.until("day_speech");
                check(m.alive(victim) == (!closed && voter_leaves), "team vote changed across departure");
            }

        Match m(TemplateId::standard);
        m.until("night_actions", "wolves");
        const auto voter = m.who("werewolf"), abstainer = m.who("werewolf", 1), observer = m.who("werewolf", 2);
        m.use(voter, SkillId::wolf_attack, m.who("villager"));
        m.act(abstainer, PassAction{});
        const auto both = m.self(observer).at("wolf_attack_votes");
        check(both.size() == 2, "missing attack or abstention before disconnect");
        m.game->set_availability(m.seats.at(voter), Availability::disconnected);
        check(m.self(observer).at("wolf_attack_votes") == both, "disconnect withdrew an accepted attack");
        m.game->set_availability(m.seats.at(voter), Availability::present);
        check(m.self(observer).at("wolf_attack_votes") == both, "reconnect changed the pack vote");
        m.remove(voter);
        check(m.self(observer).at("wolf_attack_votes") == Json::array({{{"seat", abstainer}, {"target", nullptr}}}), "departure should withdraw only that wolf's attack");
    }
    void alternate_pack_ballot() {
        // Exercise the same ballot policy under a different ID, including the zero-vote mist fallback.
        TestCatalog scenario;
        auto& ballot = scenario.skill(SkillId::awakened_attack);
        const auto key = ballot.key;
        ballot = scenario.skill(SkillId::wolf_attack);
        ballot.key = key;
        scenario.role(RoleId::werewolf).initial_skills = {SkillId::awakened_attack};
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        auto& board = definition.game_template;
        board.deck = {{RoleId::werewolf, 2}, {RoleId::villager, 3}, {RoleId::alchemist, 1}};
        derive_windows(board);
        for (bool cast_vote : {true, false}) {
            Match m(definition);
            const auto rescuer = m.who("alchemist"), voter = m.who("werewolf"), peer = m.who("werewolf", 1);
            const SeatTargets area{{m.who("villager"), m.who("villager", 1), m.who("villager", 2)}, 3};
            m.until("night_actions", "mist");
            m.act(rescuer, UseSkill{{}, SkillId::alchemical_mist, area});
            m.until("night_actions", "wolves");
            if (cast_vote) {
                m.use(voter, SkillId::awakened_attack, area.seats[0]);
                check(m.self(peer).at("wolf_attack_votes") == Json::array({{{"seat", voter}, {"target", area.seats[0]}}}), "alternate pack vote missing");
            }
            m.until("alchemy");
            const auto targets = m.self(rescuer).at("rescue_targets");
            check(targets.size() == 1, "alternate pack attack did not produce one rescuable wound");
            const auto victim = targets.at(0).get<SeatId>();
            check(cast_vote ? victim == area.seats[0] : area.contains(victim), "alternate ballot selected the wrong victim");
            m.accept(rescuer, SeatTargets{{victim}, 1});
            m.until("day_speech");
            check(m.alive(victim), "alternate pack attack could not be rescued");
        }
    }
    void malformed_fate_link() {
        TestCatalog scenario;
        scenario.replace(SkillId::wolf_attack) = [](SkillContext& context) { return context.bind(LinkKind::fate); };
        Match m(TemplateId::six_player_open, 6);
        m.use(m.who("werewolf"), SkillId::wolf_attack, m.who("villager"));
        m.tick();
        const auto fault = m.game->last_failure();
        check(m.game->status() == GameStatus::aborted && fault && fault->kind == FailureKind::skill_callback && fault->skill == SkillId::wolf_attack, "single-target skill stored a malformed fate link");
    }
    void dawn_order() {
        Match m(TemplateId::standard);
        auto victim = m.who("villager");
        for (unsigned i = 1; i < 4; ++i)
            m.remove(m.who("villager", i));
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), SkillId::wolf_attack, victim);
        m.until("sheriff_signup");
        std::array<PlayerId, 4> wolves;
        for (unsigned i = 0; i < wolves.size(); ++i)
            wolves[i] = m.seats.at(m.who("werewolf", i));
        m.game->remove_members(wolves, m.now);
        m.tick();
        check(m.game->status() == GameStatus::finished && !m.alive(victim) && Projection::outcome(*m.game).at("winning_factions") == Json::array({WOLF_FACTION}), "election departure stole the earlier night victory");

        Match removed(TemplateId::six_player_open, 6);
        auto target = removed.who("villager");
        removed.use(removed.who("werewolf"), SkillId::wolf_attack, target);
        removed.tick();
        removed.remove(target);
        removed.until("day_speech");
        const auto& events = removed.game->pending_events();
        const auto deaths = std::count_if(events.begin(), events.end(), [&](const auto& event) {
            const auto* notice = std::get_if<game_logic::DeathAnnounced>(&event);
            return notice && notice->seat == target;
        });
        check(!removed.alive(target) && deaths == 1, "pending attack duplicated a departure death");
    }
    void departure_before_dawn_announcement() {
        auto definition = *make_definition({TemplateId::standard, 12});
        auto& board = definition.game_template;
        board.player_count = 6;
        board.deck = {{RoleId::werewolf, 1}, {RoleId::villager, 1}, {RoleId::witch, 1}, {RoleId::seer, 3}};
        derive_windows(board);
        for (const bool leaves : {false, true}) {
            Match m(definition);
            const auto wolf = m.who("werewolf"), victim = m.who("villager");
            m.until("night_actions", "wolves");
            m.use(wolf, SkillId::wolf_attack, victim);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), SkillId::poison, wolf);
            m.until("sheriff_signup");
            if (leaves) {
                m.remove(victim);
                check(!m.alive(victim) && m.alive(wolf), "departure exposed another pending death");
            }
            m.tick();
            check(m.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "departure reordered the decisive night kill");
            const auto notices = m.events("death");
            check(notices.size() == 2 && notices[0].at("seat") == victim && notices[1].at("seat") == wolf, "a settled victim was announced twice or out of order");
        }

        board.deck = {{RoleId::werewolf, 1}, {RoleId::villager, 1}, {RoleId::witch, 1}, {RoleId::seer, 1}, {RoleId::alchemist, 2}};
        derive_windows(board);
        for (const bool rescued : {false, true}) {
            Match m(definition);
            const auto wolf = m.who("werewolf"), victim = m.who("villager");
            m.until("night_actions", "wolves");
            m.use(wolf, SkillId::wolf_attack, victim);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), SkillId::poison, wolf);
            m.until("alchemy");
            if (rescued) m.accept(m.who("alchemist"), SeatTargets{{victim}, 1});
            m.remove(victim);
            m.until("finished");
            check(m.room().at("outcome").at("winning_factions") == Json::array({rescued ? GOOD_FACTION : WOLF_FACTION}), "departure ignored a remaining knife or restored a rescued one");
        }

        board.deck = {{RoleId::werewolf, 1}, {RoleId::villager, 1}, {RoleId::witch, 1}, {RoleId::awakened_fool, 1}, {RoleId::alchemist, 2}};
        derive_windows(board);
        for (const bool shielded : {false, true}) {
            Match m(definition);
            const auto wolf = m.who("werewolf"), victim = m.who("villager"), fool = m.who("awakened_fool");
            m.until("night_actions", "guard");
            if (shielded) m.use(fool, SkillId::secret_body, victim);
            m.until("night_actions", "wolves");
            m.use(wolf, SkillId::wolf_attack, victim);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), SkillId::poison, wolf);
            m.until("alchemy");
            m.remove(victim);
            const auto self = m.self(fool);
            for (const auto& skill : self.at("skills"))
                if (skill.at("skill") == "secret_body" || skill.at("skill") == "awakened_exile_immunity")
                    check(skill.at("remaining") == 1, "preview spent the absent target's shared shield");
            m.until("finished");
            check(m.room().at("outcome").at("winning_factions") == Json::array({shielded ? GOOD_FACTION : WOLF_FACTION}), "departure inherited a night wound that a pending shield would prevent");
        }

        board.deck = {{RoleId::werewolf, 1}, {RoleId::white_cat, 1}, {RoleId::villager, 4}};
        derive_windows(board);
        Match delayed(definition);
        const auto wolf = delayed.who("werewolf"), cat = delayed.who("white_cat");
        delayed.use(wolf, SkillId::wolf_attack, cat);
        delayed.until("sheriff_signup");
        delayed.remove(wolf);
        delayed.remove(cat);
        delayed.tick();
        check(delayed.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}), "departure backdated a hit the white cat would have delayed");
    }
    void departure_after_daytime_attack() {
        auto definition = *make_definition({TemplateId::standard, 12});
        auto& board = definition.game_template;
        board.player_count = 7;
        board.deck = {{RoleId::villager, 1}, {RoleId::werewolf, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::white_wolf_king, 1}, {RoleId::alchemist, 2}};
        board.rules.sheriff_enabled = false;
        derive_windows(board);
        for (const bool villager_leaves : {false, true}) {
            Match m(definition, 4951);
            const auto villager = m.who("villager"), wolf = m.who("werewolf"), king = m.who("white_wolf_king");
            m.until("night_actions", "wolves");
            m.use(wolf, SkillId::wolf_attack, villager);
            m.until("day_speech");
            m.use(king, SkillId::self_destruct_attack, villager);
            // Keep the second rescue pending while departure competes with the king's reserved hit.
            const auto response = m.self(m.who("alchemist")).at("actions").front();
            m.act(m.who("alchemist"), DecisionResponse{std::stoull(response.at("decision_id").get<std::string>()), Choice::reject, {}});
            check(m.game->phase() == Phase::alchemy, "the second alchemist lost the live knife");
            m.remove(wolf);
            if (villager_leaves)
                m.remove(villager);
            else
                m.accept(m.who("alchemist", 1), SeatTargets{{villager}, 1});
            m.until("finished");

            // Departures are announced immediately, but the king's earlier hit on the last villager decides victory.
            const auto notices = m.events("death");
            check(notices.size() == 3 && notices[0].at("seat") == king && notices[1].at("seat") == wolf && notices[2].at("seat") == villager, "daytime attack and departure lost, duplicated, or reordered a death announcement");
            check(m.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "departure reordered the decisive daytime attack");
        }

        board.player_count = 6;
        board.deck = {{RoleId::awakened_wolf_beauty, 1}, {RoleId::villager, 1}, {RoleId::knight, 1}, {RoleId::seer, 1}, {RoleId::witch, 1}, {RoleId::alchemist, 1}};
        derive_windows(board);
        for (const bool has_substitute : {false, true}) {
            Match m(definition);
            const auto beauty = m.who("awakened_wolf_beauty"), substitute = m.who("seer");
            m.until("night_actions", "bindings");
            if (has_substitute) m.use(beauty, SkillId::awakened_charm, substitute);
            m.until("night_actions", "wolves");
            m.use(beauty, SkillId::wolf_attack, m.who("witch"));
            m.until("day_speech");
            m.use(m.who("knight"), SkillId::duel, beauty);
            check(m.game->phase() == Phase::alchemy, "duel closed the rescue window");
            m.remove(m.who("villager"));
            m.remove(beauty);
            m.until("finished");
            check(m.alive(substitute) && m.room().at("outcome").at("winning_factions") == Json::array({has_substitute ? WOLF_FACTION : GOOD_FACTION}), "departure applied a substitute or inherited a duel it would have redirected");
        }
    }
    void hunter_damage() {
        for (bool poison : {false, true}) {
            Match m(TemplateId::standard);
            auto hunter = m.who("hunter");
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), SkillId::wolf_attack, hunter);
            m.until("night_actions", "witch");
            if (poison) m.use(m.who("witch"), SkillId::poison, hunter);
            m.until("sheriff_signup");
            m.tick();
            check(!m.alive(hunter) && (m.game->phase() == Phase::death_skill) == !poison, "knife/poison overlap changed hunter's death skill");
        }
    }
    void cat_delay() {
        for (bool explode : {false, true}) {
            Match m(TemplateId::animal_dream);
            auto cat = m.who("white_cat"), fish = m.who("pufferfish");
            m.until("exile_vote");
            m.act(cat, CastVote{fish});
            m.tick();
            m.accept(fish);
            m.until("day_speech", "", 2);
            check(m.alive(cat) && m.room()["participants"][cat]["role"] == "white_cat", "retaliation ended cat delay early");
            check(!m.game->finished_elimination(cat), "delayed white cat gained observer history");
            if (explode)
                m.act(m.who("werewolf"), UseSkill{{}, SkillId::self_destruct, {}});
            else {
                m.until("exile_vote", "", 2);
                m.tick();
            }
            m.until("night_actions", "", 3);
            check(!m.alive(cat), "cat survived the following exile or skipped day");
        }
    }
    void raven_attack() {
        Match m(TemplateId::mist_raven);
        auto wolf = m.who("werewolf"), raven = m.who("raven_claw_wolf"), victim = m.who("villager"), alchemist = m.who("alchemist"), dream = m.who("dream_weaver");
        m.until("night_actions", "dream");
        m.use(dream, SkillId::dream, m.who("villager", 1));
        m.until("exile_vote");
        m.remove(m.who("werewolf", 1));
        m.remove(m.who("werewolf", 2));
        m.until("night_actions", "dream", 2);
        m.use(dream, SkillId::dream, m.who("villager", 2));
        m.until("night_actions", "wolves", 2);
        m.use(wolf, SkillId::wolf_attack, victim);
        m.until("night_actions", "extra_attack", 2);
        m.use(raven, SkillId::awakened_attack, victim);
        m.until("alchemy");
        m.accept(alchemist, SeatTargets{{victim}, 1});
        check(!m.alive(victim), "alchemy cancelled the piercing knife");
    }
    void charm() {
        for (bool removed : {false, true}) {
            std::weak_ptr<SkillState> charm_instance;
            auto definition = *make_definition({TemplateId::night_stars, 12});
            TestCatalog scenario;
            scenario.replace(SkillId::awakened_charm) = [&](SkillContext& context) {
                charm_instance = context.action.skill;
                return TestCatalog::original(context);
            };
            Match m(std::move(definition));
            auto beauty = m.who("awakened_wolf_beauty"), victim = m.who("villager"), witch = m.who("witch");
            m.until("night_actions", "bindings");
            m.use(beauty, SkillId::awakened_charm, victim);
            m.tick();
            if (removed)
                m.remove(victim);
            else
                m.game->set_availability(m.seats.at(victim), Availability::disconnected);
            m.until("night_actions", "witch");
            m.use(witch, SkillId::poison, beauty);
            m.until("day_speech");
            check(!m.alive(victim) && m.alive(beauty) != removed, "invalid charm replacement");
            {
                const auto instance = charm_instance.lock();
                check(instance && instance->effect_spent == !removed, "invalid target consumed a replacement");
            }
            // The persistent substitute link must release its skill with the match.
            m.game.reset();
            check(charm_instance.expired(), "substitute skill outlived the match");
        }
    }
    void sheriff(bool choose_direction) {
        Match m(TemplateId::mist_raven);
        auto victim = m.who("villager"), dream = m.who("dream_weaver");
        m.until("night_actions", "dream");
        m.use(dream, SkillId::dream, m.who("villager", 1));
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), SkillId::wolf_attack, victim);
        m.until("sheriff_signup");
        m.act(victim, SheriffCandidacy{true});
        check(m.room().at("candidates") == Json::array({victim}), "active candidate missing from signup");
        m.tick();
        check(m.room().at("candidates").empty(), "elected sheriff remained a candidate");
        check(m.room()["sheriff"] == victim && m.room()["phase"] == "speech_order", "pending sheriff cannot select direction");
        const auto actions = m.self(victim).at("actions");
        const auto direction = std::find_if(actions.begin(), actions.end(), [](const auto& action) { return action.at("action") == "decision"; });
        check(direction != actions.end(), "pending sheriff missing direction decision");
        auto expected = m.self(victim).at("knowledge");
        expected.push_back(Json{{"kind", "decision_choice"}, {"phase", "speech_order"}, {"window_id", std::to_string(m.game->window())}, {"day", 1}, {"night", 1}, {"decision_id", direction->at("decision_id")}, {"choice", choose_direction ? "counterclockwise" : "timeout"}, {"targets", Json::array()}});
        if (choose_direction)
            m.act(victim, DecisionResponse{std::stoull(direction->at("decision_id").get<std::string>()), Choice::counterclockwise, {}});
        else
            m.tick();
        check(m.self(victim).at("knowledge") == expected, "speaker order did not distinguish a chosen direction from a timeout");
        const auto first = (victim + (choose_direction ? 11 : 1)) % 12;
        check(m.room().at("speaker") == first, "sheriff direction ignored");
        SeatId last{};
        while (m.game->phase() == Phase::day_speech) {
            last = m.room().at("speaker");
            m.tick();
        }
        check(last == victim, "pending sheriff did not speak last");
        m.until("alchemy");
        if (choose_direction) {
            m.tick();
            check(!m.alive(victim) && m.game->phase() == Phase::badge_transfer, "dead sheriff retained badge without transfer");
            m.accept(victim, SeatTargets{{dream}, 1});
            const auto badges = m.events("badge_changed");
            check(badges.size() == 2 && badges.front().at("reason") == "elected" && badges.front().at("holder") == victim && badges.back().at("previous") == victim && badges.back().at("holder") == dream && badges.back().at("reason") == "transferred", "badge change journal");
            check(m.events("vote_result").front().at("result") == "elected", "single candidate verdict missing");
            check(m.room().at("sheriff") == dream, "badge transfer after failed rescue lost");
            m.until("night_actions", "", 2);
            check(m.room().at("sheriff") == dream && m.room().at("candidates").empty(), "badge transfer restored a former candidate");
            return;
        }
        m.accept(m.who("alchemist"), SeatTargets{{victim}, 1});
        check(m.alive(victim) && m.room()["sheriff"] == victim, "rescued sheriff lost badge");
    }
    void sheriff_speech_departures() {
        Match m(TemplateId::standard);
        m.until("sheriff_signup");
        for (SeatId seat = 0; seat < 5; ++seat)
            m.act(seat, SheriffCandidacy{true});
        m.tick();
        const auto order = m.room().at("speech").at("order");
        check(order.size() == 5, "missing sheriff candidates");
        m.act(order.at(1), SheriffCandidacy{false});
        check(m.room().at("speech").at("next") == order.at(2), "withdrawn candidate remained next");
        m.remove(order.at(2));
        const Json expected{order.at(0), order.at(3), order.at(4)};
        check(m.room().at("speech").at("order") == expected, "departed candidate remained on the panel");
        m.tick();
        check(m.room().at("speech") == Json{{"order", expected}, {"index", 1}, {"current", order.at(3)}, {"next", order.at(4)}}, "speech panel diverged after skipped seats");
        m.until("exile_vote");
        const auto target = m.who("villager") == order.at(2) ? m.who("villager", 1) : m.who("villager");
        m.act(target, CastVote{target});
        m.tick();
        check(m.room().at("phase") == "last_words" && m.room().at("speech") == Json{{"order", {target}}, {"index", 0}, {"current", target}, {"next", nullptr}}, "last words need a single-speaker panel");
    }
    void sheriff_signup_withdrawal() {
        for (const bool all_answer : {true, false}) {
            Match m(TemplateId::standard);
            const auto withdrawn = m.who("villager"), first = m.who("seer"), second = m.who("witch");
            const auto voter = m.who("villager", 1), other_voter = m.who("villager", 2);
            m.until("sheriff_signup");
            m.act(withdrawn, SheriffCandidacy{true});
            m.act(withdrawn, SheriffCandidacy{false});
            m.act(first, SheriffCandidacy{true});
            m.act(second, SheriffCandidacy{true});
            if (all_answer) {
                for (const auto& [seat, identity] : m.seats)
                    if (seat != withdrawn && seat != first && seat != second) m.act(seat, SheriffCandidacy{false});
            } else
                m.tick();
            check(m.game->phase() == Phase::sheriff_speech, "signup did not close with two candidates");

            for (const bool runoff : {false, true}) {
                m.until(runoff ? "tie_vote" : "sheriff_vote");
                const auto actions = m.self(withdrawn).at("actions");
                m.record_action(withdrawn, CastVote{second});
                const auto result = m.game->process_command({1, m.game->window(), m.seats.at(withdrawn), ++m.seq, m.now, CastVote{second}});
                m.act(voter, CastVote{first});
                if (!runoff) m.act(other_voter, CastVote{second});
                m.tick();
                if (runoff)
                    check(m.room().at("sheriff") == first, "withdrawn candidate cancelled the deciding runoff vote");
                else
                    check(m.game->phase() == Phase::tie_speech, "withdrawn candidate broke a 1-1 tie in the sheriff election");
                check(result.error == CommandError::wrong_phase, "withdrawn candidate's vote was accepted");
                check(std::ranges::none_of(actions, [](const auto& action) { return action.at("action") == "vote"; }), "withdrawn candidate was offered a vote");
            }
        }
    }
    void sheriff_election_explosions() {
        struct Scenario {
            std::uint8_t players;
            BadgeExplosionPolicy policy;
            bool postpone_first;
        };
        for (const auto [count, policy, postpone_first] : {
                 Scenario{11, BadgeExplosionPolicy::single, false}, Scenario{12, BadgeExplosionPolicy::double_explosion, true},
                 Scenario{12, BadgeExplosionPolicy::single, false}, Scenario{11, BadgeExplosionPolicy::double_explosion, true}
             }) {
            auto definition = *make_definition({TemplateId::white_wolf_king_guard, 12});
            auto& board = definition.game_template;
            board.player_count = count;
            board.rules.sheriff_badge_explosion = policy;
            board.deck = {{RoleId::white_wolf_king, 1}, {RoleId::werewolf, 3}, {RoleId::seer, 1}, {RoleId::villager, static_cast<std::uint8_t>(count - 5)}};
            derive_windows(board);
            for (const bool carry : {false, true}) {
                Match m(definition);
                const auto first = m.who("villager"), second = m.who("seer");
                m.until("sheriff_signup");
                // Leave before the first explosion so a twelve-player deal has only eleven survivors.
                m.remove(m.who("villager", 1));
                const auto campaign = [&] {
                    m.act(first, SheriffCandidacy{true});
                    m.act(second, SheriffCandidacy{true});
                    m.until("sheriff_speech");
                };
                campaign();
                if (carry)
                    m.use(m.who("white_wolf_king"), SkillId::self_destruct_attack, first);
                else
                    m.act(m.who("werewolf"), UseSkill{{}, SkillId::self_destruct, {}});

                const bool postponed = postpone_first && !carry;
                if (postponed) {
                    check(!m.room().at("badge_discarded").get<bool>() && m.events("badge_changed").empty() && m.events("vote_result").empty(), "first explosion cancelled a double-explosion election");
                    m.until("sheriff_signup", "", 2);
                    campaign();
                    m.until("sheriff_vote");
                    m.act(m.who("werewolf", 1), CastVote{first});
                    m.act(m.who("werewolf", 2), CastVote{second});
                    m.until("tie_speech");
                    m.act(m.who("werewolf", 1), UseSkill{{}, SkillId::self_destruct, {}});
                }
                const auto results = m.events("vote_result");
                check(results.size() == (postponed ? 2u : 1u), "missing or repeated sheriff verdict");
                const auto& verdict = results.back();
                const auto badges = m.events("badge_changed");
                check(m.room().at("badge_discarded").get<bool>() && verdict.at("kind") == "sheriff" && verdict.at("result") == "no_sheriff" && verdict.at("round") == (postponed ? 1 : 0), "wrong explosion election verdict");
                check(badges.size() == 1 && badges.front().at("reason") == "election_cancelled", "missing or repeated badge cancellation");
            }
            Match elected(definition);
            const auto holder = elected.who("villager");
            elected.until("sheriff_signup");
            elected.act(holder, SheriffCandidacy{true});
            elected.until("day_speech");
            elected.act(elected.who("werewolf"), UseSkill{{}, SkillId::self_destruct, {}});
            check(elected.room().at("sheriff") == holder && elected.events("badge_changed").size() == 1, "daytime explosion swallowed an elected sheriff's badge");
        }
    }

    void sheriff_departure_verdicts() {
        for (const auto phase : {"sheriff_speech", "sheriff_vote", "tie_speech", "tie_vote"}) {
            for (const bool both_leave : {false, true}) {
                Match m(TemplateId::standard);
                m.until("sheriff_signup");
                auto first = m.who("villager"), second = m.who("villager", 1);
                m.act(first, SheriffCandidacy{true});
                check(m.game->phase() == Phase::sheriff_signup, "signup closed early");
                m.act(second, SheriffCandidacy{true});
                const bool pk = std::string_view(phase).starts_with("tie");
                if (pk) {
                    m.until("sheriff_vote");
                    m.act(m.who("werewolf"), CastVote{first});
                    m.act(m.who("werewolf", 1), CastVote{second});
                    m.tick();
                }
                m.until(phase);
                const auto window = m.game->window();
                m.game->set_availability(m.seats.at(first), Availability::disconnected);
                check(m.game->window() == window && m.room().at("candidates").size() == 2, "disconnect changed election");
                if (both_leave)
                    m.game->remove_members(std::array{m.seats.at(first), m.seats.at(second)}, m.now);
                else
                    m.remove(first);
                const auto results = m.events("vote_result"), badges = m.events("badge_changed");
                check(results.size() == (pk ? 2 : 1) && badges.size() == 1, "departure verdict published more than once");
                check(results.back().at("round") == (pk ? 1 : 0) && results.back().at("result") == (both_leave ? "no_sheriff" : "elected") && results.back().at("window_id") == std::to_string(window) && badges.back().at("holder") == (both_leave ? Json(nullptr) : Json(second)), "incorrect immediate departure verdict");
            }
        }
    }
    void tie_snapshot() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.rules.public_ballots = false;
        Match m(std::move(definition));
        m.until("exile_vote");
        auto first = m.who("villager"), second = m.who("villager", 1);
        m.act(first, CastVote{second});
        m.act(second, CastVote{first});
        check(m.self(first)["submitted"].size() == 1, "current ballot missing");
        m.tick();
        check(m.game->phase() == Phase::tie_speech && m.self(first)["submitted"].empty(), "PK restored a stale ballot");
        const auto pk = m.room();
        check(pk.at("speech").at("next") == pk.at("speech").at("order").at(1) && pk.at("vote").at("round") == 1, "PK speech panel");
        m.until("tie_vote");
        const auto window = std::to_string(m.game->window());
        m.act(m.who("werewolf"), CastVote{first});
        m.act(m.who("werewolf", 1), CastVote{second});
        m.tick();
        const auto results = m.events("vote_result");
        check(m.events("ballots").empty() && results.size() == 2 && results.front().at("result") == "pk" && results.front().at("seats") == pk.at("vote").at("candidates") && results.front().size() == 6, "hidden PK ballot disclosure");
        check(results.back() == Json{{"event", "vote_result"}, {"kind", "exile"}, {"window_id", window}, {"round", 1}, {"result", "no_exile"}, {"seats", Json::array()}}, "second tie disclosed ballots or lost verdict");

        Match duel(TemplateId::wolf_beauty_knight);
        const auto knight = duel.who("knight"), rival = duel.who("villager");
        duel.until("exile_vote");
        duel.act(rival, CastVote{knight});
        duel.act(knight, CastVote{rival});
        duel.tick();
        const auto original_tie = duel.events("vote_result").back();
        check(original_tie.at("result") == "pk" && original_tie.at("seats").size() == 2, "missing original PK verdict");
        duel.use(knight, SkillId::duel, rival);
        duel.until("tie_speech");
        const auto panel = duel.room();
        check(!duel.alive(knight) && panel.at("speech").at("current") == rival && panel.at("vote").at("candidates") == Json::array({rival}), "resumed PK still shows the eliminated knight");
        duel.until("tie_vote");
        check(duel.room().at("vote") == panel.at("vote") && duel.events("vote_result").back() == original_tie, "PK ballot and resumed panel disagree or the original tie changed");
    }
    void dream_gate() {
        auto def = *make_definition({TemplateId::wolf_king_dream_weaver, 12});
        TestCatalog scenario;
        auto& params = scenario.skill(SkillId::dream);
        params.first_night = 2;
        Match m(std::move(def));
        auto dream = m.who("dream_weaver");
        m.until("night_actions", "wolves", 1);
        auto action = m.game->process_command({1, m.game->window(), m.seats.at(dream), 1, m.now, UseSkill{{}, SkillId::dream, SeatTargets{{m.who("villager")}, 1}}});
        check(action.error == CommandError::wrong_phase, "dream available too early");
        m.tick();
        auto skills = m.self(dream).at("skills");
        for (const auto& skill : skills)
            if (skill.at("skill") == "dream") check(skill.at("last_used_night").is_null(), "mandatory timeout bypassed first night");
        m.until("night_actions", "dream", 2);
        check(m.self(dream).at("knowledge").empty(), "unavailable dream received a random choice");
        const auto window = std::to_string(m.game->window());
        m.tick();
        const auto view = m.self(dream);
        const auto& instance = view.at("skills").front();
        const Json expected{{"kind", "skill_choice"}, {"skill", "dream"}, {"skill_instance_id", instance.at("skill_instance_id")}, {"source", instance.at("source")}, {"targets", instance.at("previous_targets")}, {"window_id", window}, {"day", 1}, {"night", 2}, {"automatic", true}};
        check(instance.at("previous_targets").size() == 1 && view.at("knowledge") == Json::array({expected}), "ordinary dream lost its random original choice");
    }
    void idol() {
        for (bool reselect : {false, true}) {
            auto definition = *make_definition({TemplateId::lonely_maiden, 12});
            for (auto& card : definition.game_template.deck) {
                if (card.role_id == RoleId::lonely_maiden) ++card.count;
                if (card.role_id == RoleId::villager) --card.count;
            }
            Match m(std::move(definition));
            auto maiden = m.who("lonely_maiden"), target = m.who("werewolf"), other = m.who("villager");
            m.until("night_actions", "idol");
            m.use(maiden, SkillId::choose_idol, target);
            m.game->set_availability(m.seats.at(target), Availability::disconnected);
            check(m.self(maiden)["submitted"].size() == 1, "disconnect erased idol choice");
            m.remove(target);
            check(m.self(maiden)["submitted"].empty(), "invalid idol choice retained");
            if (reselect) m.use(maiden, SkillId::choose_idol, other);
            m.tick();
            auto chosen = m.self(maiden)["idol"];
            check(!chosen.is_null() && chosen != target && (!reselect || chosen == other), "invalid idol assigned");
            const auto history = m.self(maiden).at("knowledge");
            check(history.size() == 2 && history.front().at("targets") == Json::array({target}) && !history.front().contains("automatic"), "the invalidated idol submission was overwritten");
            const auto& last = history.back();
            check(last.at("kind") == "skill_choice" && last.at("skill") == "choose_idol" && last.at("targets") == Json::array({chosen}) && (reselect ? !last.contains("automatic") : last.at("automatic") == true), "idol reselection and random fallback were indistinguishable");
            m.remove(chosen.get<SeatId>());
            check(m.self(maiden)["idol"] == chosen, "established idol lost");
        }
    }
} // namespace
int main() {
    try {
        team_attack_tally();
        team_attack();
        alternate_pack_ballot();
        malformed_fate_link();
        dawn_order();
        departure_before_dawn_announcement();
        departure_after_daytime_attack();
        hunter_damage();
        cat_delay();
        raven_attack();
        charm();
        sheriff(false);
        sheriff(true);
        sheriff_speech_departures();
        sheriff_signup_withdrawal();
        sheriff_departure_verdicts();
        sheriff_election_explosions();
        tie_snapshot();
        dream_gate();
        idol();
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
    return 0;
}
