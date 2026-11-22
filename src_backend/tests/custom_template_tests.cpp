#include "rule_match.hpp"
#include <set>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;
    std::set<S> dispatched;
    GameDefinition deck(std::initializer_list<R> cards) {
        auto def = *make_definition({TemplateId::standard, 12});
        auto registry = std::make_shared<SkillRegistry>(*def.skills);
        for (auto& [id, entry] : *registry) {
            entry.handler = [id](auto game, auto invocation, auto parameters) {
                auto result = SkillCatalog::registry()->at(invocation->skill_id).handler(game, invocation, parameters);
                if (result.state_changed && result.error == CommandError::none) dispatched.insert(id);
                return result;
            };
        }
        def.skills = std::move(registry);
        auto& t = def.game_template;
        std::map<R, unsigned> counts;
        for (auto r : cards)
            ++counts[r];
        t.deck.clear();
        for (auto [r, n] : counts)
            t.deck.push_back({r, static_cast<std::uint8_t>(n)});
        t.player_count = static_cast<std::uint8_t>(cards.size());
        t.rules.sheriff_enabled = false;
        t.rules.victory_mode = VictoryMode::eliminate_opposing_faction;
        derive_windows(t, def.roles);
        return def;
    }
    Json skill(Match& m, SeatId seat, std::string_view key) {
        const auto all = m.self(seat).at("skills");
        for (const auto& s : all)
            if (s.at("skill").get_ref<const std::string&>() == key) return s;
        throw std::runtime_error("missing skill " + std::string(key));
    }
    SeatTargets targets(std::initializer_list<SeatId> selected) {
        SeatTargets t;
        for (const auto s : selected)
            t.seats[t.count++] = s;
        return t;
    }
    void use(Match& m, SeatId seat, S skill_id, std::initializer_list<SeatId> selected) {
        m.act(seat, UseSkill{{}, skill_id, targets(selected)});
    }
    void reject(Match& m, SeatId seat) {
        const auto actions = m.self(seat).at("actions");
        for (const auto& act : actions)
            if (act.at("action") == "decision") {
                m.act(seat, DecisionResponse{std::stoull(act.at("decision_id").get<std::string>()), Choice::reject, {}});
                return;
            }
        throw std::runtime_error("missing choice");
    }
    void matrix() {
        for (const auto& preset : TEMPLATE_CATALOG) {
            Match m(preset.id, preset.id == TemplateId::six_player_open ? 6 : 12);
            m.until("day_speech");
            check(m.game->status() == GameStatus::running, "preset did not reach its first day");
        }
        unsigned count = 0;
        for (const auto& a : ROLE_CATALOG)
            for (const auto& b : ROLE_CATALOG) {
                if (b.id < a.id) continue;
                Match m(deck({R::werewolf, R::villager, R::villager, R::villager, a.id, b.id}));
                const auto public_view = m.room();
                check(public_view.at("participants").size() == 6, "deal size");
                const auto x = m.who(std::string(a.key)), y = m.who(std::string(b.key), a.id == b.id);
                check(x != y, "two cards dealt to one seat");
                for (const auto& p : public_view.at("participants"))
                    check(!p.contains("role"), "private card in public deal");
                m.until("day_speech");
                check(m.game->status() == GameStatus::running, "legal pair aborted");
                ++count;
            }
        check(count == 1176, "incomplete role matrix");
        for (const auto& role : ROLE_CATALOG) {
            Match m(deck({R::awakened_hidden_wolf, role.id, R::werewolf, R::villager, R::villager, R::villager, R::guard}));
            auto mimic = m.who("awakened_hidden_wolf"), other = m.who(std::string(role.key), role.id == R::awakened_hidden_wolf);
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, other);
            m.close_action_window();
            check(m.self(mimic).at("copy_source") == other && m.self(mimic).at("knowledge").back().at("role").get_ref<const std::string&>() == role.key, "mimic identity");
            m.until("day_speech");
            auto expected = std::set<S>{};
            const auto defs = make_roles();
            const auto def = std::find_if(defs.begin(), defs.end(), [&](const auto& r) { return r.id == role.id; });
            for (auto id : def->initial_skills)
                if (id != S::copy_skill && id != S::wolf_attack) expected.insert(id);
            switch (role.id) {
                case R::werewolf:
                    expected = {S::awakened_attack};
                    break;
                case R::witch:
                    expected = {S::poison};
                    break;
                case R::lonely_maiden:
                    expected = {};
                    break;
                default:
                    break;
            }
            std::set<std::string> actual, names;
            for (auto id : expected)
                names.emplace(SkillCatalog::registry()->at(id).key);
            const auto self = m.self(mimic);
            std::set<std::uint64_t> instance_ids;
            for (const auto& s : self.at("skills")) {
                const auto id = std::stoull(s.at("skill_instance_id").get<std::string>());
                check(id > 0 && (id - 1) % MAX_PLAYERS == mimic && instance_ids.insert(id).second, "copy failed to allocate a distinct ID in the holder's seat");
                if (s.at("source").at("origin") == "copied") actual.insert(s.at("skill").get<std::string>());
            }
            check(actual == names && self.at("faction") == WOLF_FACTION, "incorrect copy recipe");
        }
        std::puts("1176 role pairs; 48 mimic targets");
    }
    void exchanges() {
        for (bool reverse : {false, true})
            for (bool overlap : {false, true}) {
                Match m(deck({R::magician, R::magician, R::nightmare, R::awakened_hidden_wolf, R::lonely_maiden, R::seer, R::villager, R::guard, R::werewolf, R::villager}));
                auto a = m.who("magician"), b = m.who("magician", 1), x = m.who("guard"), y = m.who("seer"), z = m.who("villager"), w = m.who("werewolf");
                check(m.room().at("night_step") == "exchange", "exchange must open first");
                const auto first = [&] { use(m, a, S::exchange_targets, {x, y}); };
                const auto second = [&] { use(m, b, S::exchange_targets, {overlap ? x : z, w}); };
                if (reverse) {
                    second();
                    first();
                } else {
                    first();
                    second();
                }
                m.close_action_window();
                check(skill(m, a, "exchange_targets").at("used_targets").size() == 2 && skill(m, b, "exchange_targets").at("used_targets").size() == (overlap ? 0 : 2), "exchange conflict charged wrong caster");
                m.use(m.who("nightmare"), S::fear, a);
                m.until("night_actions", "idol");
                auto girl = m.who("lonely_maiden");
                m.use(girl, S::choose_idol, z);
                m.until("night_actions", "copy");
                auto mimic = m.who("awakened_hidden_wolf");
                m.use(mimic, S::copy_skill, x);
                m.close_action_window();
                check(m.self(mimic).at("copy_source") == x && m.self(mimic).at("knowledge").back().at("role") == "seer" && m.self(girl).at("idol") == z, "exchange disclosed resolved seat or copied the wrong role");
                m.until("night_actions", "guard");
                m.use(x, S::protect, x);
                m.until("night_actions", "wolves");
                m.use(w, S::wolf_attack, x);
                m.until("day_speech");
                check(m.alive(y) && m.alive(x), "mapped protection failed");
            }
        Match m(deck({R::magician, R::werewolf, R::werewolf, R::villager, R::villager, R::villager}));
        const auto left = m.who("villager"), mapped = m.who("villager", 1), valid = m.who("villager", 2);
        const auto wolf = m.who("werewolf"), peer = m.who("werewolf", 1);
        use(m, m.who("magician"), S::exchange_targets, {left, mapped});
        m.until("night_actions", "wolves");
        m.remove(left);
        const auto before = m.self(wolf);
        PlayerCommand vote{1, m.game->window(), m.seats.at(wolf), ++m.seq, m.now, UseSkill{{}, S::wolf_attack, targets({left})}};
        check(m.game->process_command(vote).error == CommandError::invalid_target, "wolf attack accepted a departed seat after exchange");
        check(m.self(wolf) == before && m.self(peer).at("wolf_attack_votes").empty(), "invalid attack consumed the vote or reached the pack");
        const auto& actions = before.at("actions");
        const auto attack = std::find_if(actions.begin(), actions.end(), [](const auto& action) { return action.value("skill", "") == "wolf_attack"; });
        check(attack != actions.end(), "departure suppressed ordinary wolf attacks");
        const auto& candidates = attack->at("candidates");
        const auto offered = [&](SeatId seat) { return std::find(candidates.begin(), candidates.end(), seat) != candidates.end(); };
        check(offered(valid) && !offered(left) && offered(mapped), "wolf attack candidates disagree with the tally after departure");
        vote.action = UseSkill{{}, S::wolf_attack, targets({valid})};
        check(m.game->process_command(vote).error == CommandError::none, "corrected attack rejected");
        check(m.self(peer).at("wolf_attack_votes") == Json::array({{{"seat", wolf}, {"target", valid}}}), "corrected attack did not reach the pack");
    }
    void mist_and_snakes() {
        Match m(deck({R::alchemist, R::alchemist, R::alchemist, R::werewolf, R::villager, R::villager, R::villager, R::villager, R::villager, R::seer}));
        auto a = m.who("alchemist"), b = m.who("alchemist", 1), c = m.who("alchemist", 2), x = m.who("villager"), y = m.who("villager", 1);
        m.until("night_actions", "mist");
        use(m, c, S::alchemical_mist, {a, b, c});
        use(m, b, S::alchemical_mist, {y, m.who("villager", 3), m.who("villager", 4)});
        use(m, a, S::alchemical_mist, {x, y, m.who("villager", 2)});
        m.close_action_window();
        auto wolf = m.who("werewolf");
        auto acts = m.self(wolf).at("actions");
        for (const auto& act : acts)
            if (act.value("skill", "") == "wolf_attack") check(act.at("candidates") == Json::array({y}), "mist intersection");
        check(skill(m, c, "alchemical_mist").at("remaining") == 1, "disjoint mist charged");
        m.act(wolf, PassAction{});
        m.until("alchemy");
        check(m.self(a).at("rescue_targets") == Json::array({y}) && !m.self(c).contains("rescue_targets"), "rescue target exposed to the wrong alchemist");
        reject(m, a);
        m.accept(b, targets({y}));
        check(m.game->phase() != Phase::alchemy && skill(m, b, "alchemical_antidote").at("remaining") == 0, "second snake did not close the final usable rescue");
        check(m.alive(y) && skill(m, c, "alchemical_antidote").at("remaining") == 1, "rescued team knife twice");

        Match departure(deck({R::alchemist, R::werewolf, R::villager, R::villager, R::villager, R::seer}));
        const auto victim = departure.who("villager"), rescuer = departure.who("alchemist");
        departure.until("night_actions", "wolves");
        departure.use(departure.who("werewolf"), S::wolf_attack, victim);
        departure.until("alchemy");
        departure.remove(victim);
        check(departure.game->phase() != Phase::alchemy && !departure.self(rescuer).contains("rescue_targets"), "departed knife target remained selectable");

        for (auto special : {R::time_wolf_consort, R::sun_devouring_maid, R::magician}) {
            Match game(deck({special, R::werewolf, R::alchemist, R::witch, R::villager, R::villager, R::villager}));
            const auto voter = game.who("werewolf"), outside = game.who("witch");
            const auto area = targets({game.who("villager"), game.who("villager", 1), game.who("villager", 2)});
            if (special == R::magician) use(game, game.who("magician"), S::exchange_targets, {area.seats[0], outside});
            game.until("night_actions", "mist");
            game.act(game.who("alchemist"), UseSkill{{}, S::alchemical_mist, area});
            game.until("night_actions", "wolves");
            const auto before = game.self(voter);
            const auto& actions = before.at("actions");
            const auto attack = std::find_if(actions.begin(), actions.end(), [](const auto& action) { return action.value("skill", "") == "wolf_attack"; });
            check(attack != actions.end() && attack->at("candidates") == Json::array({area.seats[0], area.seats[1], area.seats[2]}), "mist did not restrict the original selectable seats");
            PlayerCommand vote{1, game.game->window(), game.seats.at(voter), ++game.seq, game.now, UseSkill{{}, S::wolf_attack, targets({outside})}};
            check(game.game->process_command(vote).error == CommandError::invalid_target && game.self(voter) == before, "out-of-mist vote consumed an action");
            vote.action = UseSkill{{}, S::wolf_attack, targets({area.seats[0]})};
            check(game.game->process_command(vote).error == CommandError::none, "valid mist vote could not reuse the sequence");
            game.until("night_actions", "witch");
            check(game.self(outside).at("rescue_targets") == Json::array({special == R::magician ? outside : area.seats[0]}), "mist vote hit the wrong effective seat");
        }

        const auto check_mist_attack = [](unsigned remaining, bool cast_votes) {
            Match game(deck({R::werewolf, R::werewolf, R::werewolf, R::witch, R::alchemist, R::magician, R::villager, R::villager, R::villager}));
            const auto magician = game.who("magician");
            const std::array selected{game.who("villager"), game.who("villager", 1), game.who("villager", 2)};
            use(game, magician, S::exchange_targets, {selected[0], magician});
            game.until("night_actions", "mist");
            use(game, game.who("alchemist"), S::alchemical_mist, {selected[0], selected[1], selected[2]});
            game.until("night_actions", "wolves");
            for (std::size_t i = remaining; i < selected.size(); ++i)
                game.remove(selected[i]);
            if (cast_votes) {
                game.use(game.who("werewolf"), S::wolf_attack, selected[1]);
                game.use(game.who("werewolf", 1), S::wolf_attack, selected[0]);
                game.use(game.who("werewolf", 2), S::wolf_attack, selected[0]);
            }
            game.until("night_actions", "witch");
            const auto attack = game.self(game.who("witch")).at("rescue_targets");
            const std::array effective{magician, selected[1], selected[2]};
            if (!remaining)
                check(attack == Json::array(), "mist attacked without an eligible seat");
            else if (cast_votes)
                check(attack == Json::array({magician}), "mist overrode the highest vote total");
            else
                check(std::any_of(effective.begin(), effective.begin() + remaining, [&](auto seat) { return attack == Json::array({seat}); }), "zero-vote mist attack missed its eligible area");
        };
        check_mist_attack(3, true);
        check_mist_attack(2, false);
        check_mist_attack(1, false);
        check_mist_attack(0, false);
    }
    bool offered(Match& m, SeatId seat, std::string_view key) {
        const auto actions = m.self(seat).at("actions");
        return std::any_of(actions.begin(), actions.end(), [&](const auto& a) { return a.value("skill", "") == key; });
    }
    void wolf_attack_eligibility() {
        Match raven(deck({R::raven_claw_wolf, R::nightmare, R::werewolf, R::villager, R::villager, R::villager}));
        const auto claw = raven.who("raven_claw_wolf");
        raven.until("night_actions", "fear");
        raven.remove(raven.who("werewolf"));
        raven.until("night_actions", "wolves", 1);
        check(!offered(raven, claw, "wolf_attack"), "raven gained a team vote after nightfall");
        check(raven.self(claw).at("known_wolves") == Json::array({raven.who("nightmare")}), "departure changed recognition at the end of fear");
        raven.tick();
        check(raven.game->phase() != Phase::night_actions && !offered(raven, claw, "awakened_attack"), "fear refreshed the raven's night-start wolf count");
        raven.until("night_actions", "wolves", 2);
        check(offered(raven, claw, "wolf_attack"), "two wolves at nightfall did not unlock the raven's team vote");
        raven.until("night_actions", "extra_attack", 2);
        raven.use(claw, S::awakened_attack, raven.who("villager"));

        Match copied(deck({R::awakened_hidden_wolf, R::werewolf, R::seer, R::villager, R::villager, R::villager}));
        const auto mimic = copied.who("awakened_hidden_wolf"), source = copied.who("werewolf"), copy_target = copied.who("villager");
        copied.until("night_actions", "copy");
        copied.use(mimic, S::copy_skill, source);
        copied.until("night_actions", "wolves", 2);
        check(!offered(copied, mimic, "awakened_attack"), "copied ordinary knife unlocked while its teammate lived");
        copied.remove(source);
        copied.until("night_actions", "extra_attack", 2);
        copied.use(mimic, S::awakened_attack, copy_target);
        copied.until("day_speech");
        check(!copied.alive(copy_target), "copied knife did not resolve after the last teammate left");

        for (const auto step : {"guard", "wolves"}) {
            Match m(deck({R::gargoyle, R::werewolf, R::guard, R::villager, R::villager, R::villager}));
            const auto gargoyle = m.who("gargoyle"), wolf = m.who("werewolf"), victim = m.who("villager");
            m.until("night_actions", step);
            m.game->set_availability(m.seats.at(wolf), Availability::disconnected);
            check(!offered(m, gargoyle, "wolf_attack"), "temporary disconnect transferred the knife");
            m.remove(wolf);
            m.until("night_actions", "wolves");
            check(offered(m, gargoyle, "wolf_attack"), "last wolf did not inherit the open team attack");
            m.use(gargoyle, S::wolf_attack, victim);
            m.until("day_speech");
            check(!m.alive(victim), "inherited attack was lost during the tally");
        }
    }
    void night_choices_after_departure() {
        Match seer_game(deck({R::seer, R::seer, R::werewolf, R::werewolf, R::villager, R::villager}));
        const auto seer = seer_game.who("seer"), original = seer_game.who("villager"), other = seer_game.who("werewolf");
        seer_game.until("night_actions", "seer");
        seer_game.use(seer, S::inspect_alignment, original);
        seer_game.game->set_availability(seer_game.seats.at(original), Availability::disconnected);
        check(seer_game.self(seer).at("submitted").size() == 1, "disconnect cancelled inspection");
        seer_game.remove(original);
        check(seer_game.self(seer).at("submitted").empty() && offered(seer_game, seer, "inspect_alignment"), "departure did not reopen inspection");
        seer_game.use(seer, S::inspect_alignment, other);
        seer_game.tick();
        check(seer_game.self(seer).at("knowledge").back().at("target") == other, "replacement inspection was lost");

        for (bool already_submitted : {false, true}) {
            Match m(deck({R::day_scholar, R::werewolf, R::werewolf, R::witch, R::witch, R::seer, R::villager, R::villager}));
            const auto attacker = m.who("werewolf"), witch = m.who("witch");
            const auto team_target = m.who("villager"), extra_target = m.who("villager", 1);
            m.until("night_actions", "modifiers", 2);
            m.use(m.who("day_scholar"), S::amplify, attacker);
            m.until("night_actions", "wolves");
            m.use(attacker, S::wolf_attack, team_target);
            m.until("night_actions", "extra_attack");
            m.use(attacker, S::awakened_attack, extra_target);
            m.until("night_actions", already_submitted ? "witch" : "seer");
            const auto before_departure = m.self(witch);
            if (already_submitted) m.use(witch, S::antidote, extra_target);
            m.remove(attacker);
            m.until("night_actions", "witch");
            const auto wounds = m.self(witch).at("rescue_targets");
            if (already_submitted)
                check(wounds.size() == 2 && wounds == before_departure.at("rescue_targets"), "departure rewrote the witch's opening information");
            else
                check(wounds == Json::array({team_target}), "cancelled knife disclosed at potion opening");
            check(m.self(witch).at("submitted").empty(), "withdrawn wound retained the potion intent");
            const auto stale = m.game->process_command({1, m.game->window(), m.seats.at(witch), ++m.seq, m.now, UseSkill{{}, S::antidote, targets({extra_target})}});
            check(stale.error == CommandError::invalid_target, "a withdrawn personal wound accepted antidote");
            if (!already_submitted) m.use(witch, S::antidote, team_target);
            m.until("day_speech");
            check(m.alive(extra_target) && m.alive(team_target) == !already_submitted && skill(m, witch, "antidote").at("remaining") == (already_submitted ? 1 : 0), "wrong survivor or potion balance after departure");
        }
    }
    void poison_and_knowledge() {
        Match m(deck({R::seer, R::gargoyle, R::awakened_seer, R::pure_white_maiden, R::wolf_witch, R::dark_knight, R::witch, R::witch, R::werewolf, R::villager, R::villager, R::hunter}));
        auto wolf = m.who("werewolf"), saved = m.who("villager"), poisoned = m.who("villager", 1), witch = m.who("witch"), witch2 = m.who("witch", 1);
        auto seer = m.who("seer"), dark = m.who("dark_knight"), gargoyle = m.who("gargoyle"), joint = m.who("awakened_seer"), pure = m.who("pure_white_maiden"), ww = m.who("wolf_witch");
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, saved);
        m.until("night_actions", "seer");
        m.use(seer, S::inspect_alignment, dark);
        m.use(gargoyle, S::inspect_role, witch);
        use(m, joint, S::inspect_pair, {wolf, saved});
        m.until("night_actions", "witch");
        m.use(witch, S::antidote, saved);
        m.use(witch2, S::poison, poisoned);
        m.until("day_speech");
        check(m.alive(saved) && !m.alive(poisoned) && !m.alive(seer) && m.alive(dark), "potions or inspection retaliation");
        check(m.self(seer)["knowledge"].back()["faction"] == WOLF_FACTION && m.self(gargoyle)["knowledge"].back()["role"] == "witch", "private inspection outcomes");
        const auto k = m.self(joint)["knowledge"].back();
        check(k["contains_wolf"] == true && !k.contains("faction"), "joint inspection disclosed individual alignment");
        m.until("night_actions", "seer", 2);
        m.use(pure, S::pure_white_inspection, ww);
        m.use(ww, S::wolf_witch_inspection, pure);
        m.until("day_speech", "", 2);
        check(!m.alive(ww) && !m.alive(pure), "simultaneous lethal inspections");
    }
    void dream_and_bindings() {
        Match m(deck({R::dream_weaver, R::wolf_beauty, R::scent_phantom, R::awakened_wolf_beauty, R::witch, R::werewolf, R::villager, R::villager, R::villager, R::villager, R::villager}));
        auto dream = m.who("dream_weaver"), ordinary = m.who("wolf_beauty"), scent = m.who("scent_phantom"), aw = m.who("awakened_wolf_beauty");
        auto a = m.who("villager"), b = m.who("villager", 1), c = m.who("villager", 2), d = m.who("villager", 3);
        m.until("night_actions", "dream");
        m.use(dream, S::dream, a);
        m.until("night_actions", "bindings");
        m.use(ordinary, S::charm, b);
        use(m, scent, S::bind_fates, {b, c});
        m.use(aw, S::awakened_charm, d);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, a);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::poison, ordinary);
        m.until("day_speech");
        check(m.alive(a) && !m.alive(ordinary) && !m.alive(b) && !m.alive(c), "dream protection or linked deaths");
        m.until("exile_vote");
        m.act(a, CastVote{aw});
        m.close_action_window();
        check(m.alive(aw) && !m.alive(d), "daytime replacement");
    }
    void ballot_skills() {
        Match m(deck({R::order_prince, R::order_prince, R::pufferfish, R::pufferfish, R::white_cat, R::fool, R::awakened_fool, R::gravekeeper, R::werewolf, R::villager, R::villager}));
        auto first = m.who("order_prince"), second = m.who("order_prince", 1), fish = m.who("pufferfish"), fish2 = m.who("pufferfish", 1), cat = m.who("white_cat"), fool = m.who("fool");
        auto v = m.who("villager"), v2 = m.who("villager", 1), grave = m.who("gravekeeper");
        m.until("exile_vote");
        m.act(v, CastVote{fool});
        m.close_action_window();
        reject(m, first);
        m.accept(second);
        check(m.events("vote_result").empty() && m.events("ballots").empty() && m.events("public_skill_used").back().at("skill") == "restart_vote", "void ballot appeared in public history");
        m.until("exile_vote");
        m.act(cat, CastVote{fish});
        m.act(fool, CastVote{fish});
        m.act(v, CastVote{fish2});
        m.close_action_window();
        m.accept(fish);
        m.accept(fish2);
        check(!m.alive(fish) && m.alive(cat) && !m.alive(fool) && !m.alive(v) && skill(m, first, "restart_vote")["remaining"] == 1, "two pufferfish or vote restart");
        m.until("night_actions", "guard", 2);
        check(m.self(grave)["knowledge"].back()["faction"] == GOOD_FACTION, "gravekeeper lost actual exile");
        auto aw = m.who("awakened_fool");
        m.use(aw, S::secret_body, v2);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, v2);
        m.until("day_speech", "", 2);
        check(m.alive(v2) && skill(m, aw, "awakened_exile_immunity")["remaining"] == 0, "secret body did not share immunity budget");
        m.until("exile_vote", "", 2);
        m.tick();
        m.until("night_actions", "", 3);
        check(!m.alive(cat), "cat delay deadline");
        Match immune(deck({R::fool, R::awakened_fool, R::werewolf, R::werewolf, R::villager, R::villager}));
        for (const auto name : {"fool", "awakened_fool"}) {
            auto seat = immune.who(name);
            immune.until("exile_vote");
            immune.act(immune.who("villager"), CastVote{seat});
            immune.tick();
            const auto verdict = immune.events("vote_result").back();
            check(verdict.at("result") == "exile_selected" && verdict.at("seats") == Json::array({seat}), "immunity changed the vote verdict");
            check(immune.alive(seat) && immune.room()["participants"][seat]["role"] == name, "exile immunity");
            check(!immune.game->finished_elimination(seat), "immune player gained observer history");
        }
        check(skill(immune, immune.who("awakened_fool"), "secret_body")["remaining"] == 0, "exile failed to consume secret body");
    }
    void guns_and_duels() {
        Match m(deck({R::awakened_wolf_king, R::hunter, R::awakened_hunter, R::knight, R::werewolf, R::werewolf, R::villager, R::villager, R::villager, R::villager}));
        auto king = m.who("awakened_wolf_king"), hunter = m.who("hunter"), patrol = m.who("awakened_hunter"), w = m.who("werewolf"), w2 = m.who("werewolf", 1);
        m.until("night_actions", "transfer");
        m.use(king, S::transfer_claw, w);
        m.until("night_actions", "wolves");
        m.use(w, S::wolf_attack, hunter);
        m.until("death_skill");
        m.accept(hunter, targets({king}));
        m.accept(king, targets({w}));
        m.accept(w, targets({patrol}));
        const auto actions = m.self(patrol)["actions"];
        for (const auto& action : actions)
            if (action.value("skill", "") == "patrol")
                m.act(patrol, DecisionResponse{std::stoull(action["decision_id"].get<std::string>()), Choice::clockwise, {}});
        check(!m.alive(w2) && !m.alive(king) && !m.alive(hunter) && !m.alive(patrol) && m.game->status() == GameStatus::finished, "gun chain, transferred claw or patrol");
        Match x(deck({R::knight, R::white_wolf_king, R::red_moon_apostle, R::seer, R::villager, R::villager, R::werewolf, R::werewolf}));
        auto knight = x.who("knight"), red = x.who("red_moon_apostle"), white = x.who("white_wolf_king"), seer = x.who("seer");
        x.until("day_speech");
        const auto challenged = x.who("werewolf");
        const auto window = std::to_string(x.game->window());
        x.use(knight, S::duel, challenged);
        check(x.events("public_skill_used").back() == Json{{"event", "public_skill_used"}, {"window_id", window}, {"skill", "duel"}, {"actor", knight}, {"targets", {challenged}}} && !x.room().at("participants").at(challenged).contains("role"), "duel broadcast lost its target or exposed the card");
        x.until("day_speech", "", 2);
        x.act(red, UseSkill{{}, S::self_destruct, {}});
        x.until("night_actions", "wolves", 3);
        x.tick();
        check(x.room().value("night_step", "") != "seer", "sealed inspection window was opened");
        check(!x.alive(red) && !offered(x, seer, "inspect_alignment") && skill(x, knight, "duel")["remaining"] == 0, "duel or red-moon seal");
        x.until("day_speech", "", 3);
        x.use(white, S::self_destruct_attack, seer);
        check(!x.alive(white) && !x.alive(seer), "white wolf king double elimination");
    }
    void visible_skill_ids() {
        auto original = deck({R::werewolf, R::villager, R::villager, R::seer, R::hunter, R::witch});
        auto changed = original;
        const auto villager = std::find_if(changed.roles.begin(), changed.roles.end(), [](const auto& role) { return role.id == R::villager; });
        villager->initial_skills.push_back(S::inspect_alignment);
        derive_windows(changed.game_template, changed.roles);
        // Match the deal across both definitions and exercise a seer after a changed seat.
        for (unsigned seed = 0; seed < 128; ++seed) {
            Match first(original, seed);
            const auto seer = first.who("seer");
            if (seer < first.who("villager")) continue;
            Match second(changed, seed);
            check(second.who("seer") == seer && skill(first, seer, "inspect_alignment").at("skill_instance_id") ==
                      skill(second, seer, "inspect_alignment").at("skill_instance_id"), "earlier seat's skills changed the viewer's wire ID");
            return;
        }
        throw std::runtime_error("no matching deal exercised wire ID isolation");
    }

    void public_skills_before_dawn() {
        for (const bool linked : {false, true}) {
            Match m(deck({R::white_wolf_king, R::wolf_beauty, R::werewolf, R::alchemist, R::hunter, R::witch, R::villager, R::villager}));
            const auto hunter = m.who("hunter"), beauty = m.who("wolf_beauty");
            m.until("night_actions", "bindings");
            if (linked) m.use(beauty, S::charm, hunter);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, hunter);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, beauty);
            m.until("day_speech");
            m.use(m.who("white_wolf_king"), S::self_destruct_attack, hunter);
            m.accept(m.who("alchemist"), targets({hunter}));
            check(std::ranges::count_if(m.events("death"), [&](const auto& death) { return death.at("seat") == hunter; }) == 1, "overlap changed the hunter death count");
            check((m.game->phase() == Phase::death_skill) == !linked, "night follow did not determine ordinary gun eligibility");
            if (!linked) m.accept(hunter, targets({m.who("villager")}));
        }
        for (bool duel : {false, true}) {
            auto definition = deck({R::knight, R::white_wolf_king, R::alchemist, R::werewolf, R::villager, R::villager, R::villager});
            Match m(definition);
            const auto wolf = m.who("werewolf"), victim = duel ? wolf : m.who("villager");
            m.until("night_actions", "wolves");
            m.use(wolf, S::wolf_attack, victim);
            m.until("day_speech");
            const auto actor = duel ? m.who("knight") : m.who("white_wolf_king");
            const std::string key = duel ? "duel" : "self_destruct_attack";
            const auto actions = m.self(actor).at("actions");
            const auto action = std::find_if(actions.begin(), actions.end(), [&](const auto& a) { return a.value("skill", "") == key; });
            check(action != actions.end() && std::ranges::find(action->at("candidates"), Json(victim)) != action->at("candidates").end(), "hidden night victim missing from public action");
            m.use(actor, duel ? S::duel : S::self_destruct_attack, victim);
            check(m.game->phase() == Phase::alchemy, "public skill skipped rescue");
            m.accept(m.who("alchemist"), targets({victim}));
            const auto deaths = m.events("death");
            check(std::ranges::count_if(deaths, [&](const auto& d) { return d.at("seat") == victim; }) == 1 && !m.alive(victim), "rescue erased independent death or published it twice");
            check(duel || !m.alive(actor), "white wolf king survived its own action");
            const auto events = m.events("public_skill_used");
            check(std::ranges::count_if(events, [&](const auto& e) { return e.at("skill") == key && e.at("targets") == Json::array({victim}); }) == 1, "missing public skill announcement");
        }
        auto election = deck({R::white_wolf_king, R::werewolf, R::villager, R::villager, R::villager, R::seer});
        election.game_template.rules.sheriff_enabled = true;
        Match m(election);
        const auto king = m.who("white_wolf_king"), victim = m.who("villager");
        m.until("night_actions", "wolves");
        m.use(king, S::wolf_attack, victim);
        m.until("sheriff_signup");
        m.act(m.who("seer"), SheriffCandidacy{true});
        m.act(victim, SheriffCandidacy{true});
        m.until("sheriff_speech");
        m.use(king, S::self_destruct_attack, victim);
        check(m.room().at("candidates").empty(), "cancelled sheriff election still advertised candidates");
        const auto deaths = m.events("death");
        check(deaths.size() == 2 && deaths[0].at("seat") == victim && deaths[1].at("seat") == king, "committed dawn prevented self-destruction or changed death order");
    }

    void replacement_at_dawn() {
        for (bool charm_at_rescue : {false, true}) {
            auto definition = deck({R::awakened_wolf_beauty, R::white_wolf_king, R::alchemist, R::werewolf, R::villager, R::villager, R::villager});
            // The standard case establishes the link at night and redirects the king's daytime hit.
            // The custom case activates the link at rescue so the beauty herself first faces a pending knife.
            std::shared_ptr<const SkillInvocation> selected;
            if (charm_at_rescue) {
                auto registry = std::make_shared<SkillRegistry>(*definition.skills);
                registry->at(S::awakened_charm).handler = [&](auto, auto invocation, auto) {
                    selected = invocation;
                    return CommandResult{CommandError::none, true};
                };
                registry->at(S::alchemical_antidote).handler = [&](auto game, auto invocation, auto parameters) {
                    check(static_cast<bool>(selected), "missing charm selection");
                    SkillCatalog::registry()->at(selected->skill_id).handler(game, selected, selected->skill.lock()->parameters);
                    return SkillCatalog::registry()->at(invocation->skill_id).handler(game, invocation, parameters);
                };
                definition.skills = std::move(registry);
            }
            Match m(definition);
            const auto beauty = m.who("awakened_wolf_beauty"), linked = m.who("villager"), king = m.who("white_wolf_king");
            const auto knife = charm_at_rescue ? beauty : linked;
            m.until("night_actions", "bindings");
            m.use(beauty, S::awakened_charm, linked);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, knife);
            m.until("day_speech");
            m.use(king, S::self_destruct_attack, beauty);
            m.accept(m.who("alchemist"), targets({knife}));
            const auto deaths = m.events("death");
            check(deaths.size() == 2 && deaths[0].at("seat") == king && deaths[1].at("seat") == linked && m.alive(beauty), "wrong deaths after rescue and replacement");
            m.until("day_speech", "", 2);
            while (m.game->phase() == Phase::day_speech && m.room().at("speaker") != beauty)
                m.tick();
            check(m.game->phase() == Phase::day_speech, "surviving beauty missed her speaking turn");
            m.act(beauty, EndSpeech{});
            m.until("exile_vote");
            m.act(beauty, CastVote{m.who("villager", 1)});
        }
    }
    void duel_before_dawn() {
        for (bool rescue : {false, true}) {
            Match m(deck({R::knight, R::alchemist, R::werewolf, R::werewolf, R::villager, R::villager, R::villager}));
            const auto victim = m.who("villager"), wolf = m.who("werewolf"), alchemist = m.who("alchemist");
            m.until("night_actions", "wolves");
            m.use(wolf, S::wolf_attack, victim);
            m.until("day_speech");
            m.use(m.who("knight"), S::duel, wolf);
            check(m.game->phase() == Phase::alchemy && m.alive(wolf) && m.alive(victim), "duel published deaths before rescue");
            if (rescue)
                m.accept(alchemist, targets({victim}));
            else
                reject(m, alchemist);
            m.until("night_actions", "wolves", 2);
            check(!m.alive(wolf) && m.alive(victim) == rescue, "duel lost the dawn batch");
            std::vector<SeatId> announced;
            for (const auto& event : Projection::pending_events(*m.game))
                if (const auto* death = std::get_if<game_sync::DeathAnnounced>(&event)) announced.push_back(death->seat);
            const std::vector<SeatId> expected = rescue ? std::vector<SeatId>{wolf} : std::vector<SeatId>{victim, wolf};
            check(announced == expected, "duel deaths announced out of order or more than once");
            if (rescue) m.use(m.who("werewolf", 1), S::wolf_attack, victim);
        }
        auto definition = deck({R::knight, R::alchemist, R::werewolf, R::villager, R::witch, R::seer});
        definition.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
        Match lethal(definition);
        lethal.until("night_actions", "witch");
        lethal.use(lethal.who("witch"), S::poison, lethal.who("villager"));
        lethal.until("day_speech");
        lethal.use(lethal.who("knight"), S::duel, lethal.who("werewolf"));
        check(lethal.game->phase() != Phase::alchemy, "empty rescue held the decisive poison");
        check(lethal.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "daytime duel overrode earlier decisive poison");

        for (const bool attacked : {false, true}) {
            Match miss(definition);
            const auto pending = miss.who("villager");
            miss.until("night_actions", "wolves");
            if (attacked) miss.use(miss.who("werewolf"), S::wolf_attack, pending);
            miss.until("day_speech");
            while (miss.game->phase() == Phase::day_speech && miss.room().at("speaker") != pending)
                miss.tick();
            miss.use(miss.who("knight"), S::duel, pending);
            check(miss.room().at("speaker") == pending && !miss.alive(miss.who("knight")), "missed duel skipped the pending speaker");
            const auto resumed = miss.room().at("speech");
            check(resumed.at("current") == pending && resumed.at("order").at(resumed.at("index").get<std::size_t>()) == pending, "resumed panel lost its current speaker");
            if (!resumed.at("next").is_null()) {
                miss.tick();
                check(miss.room().at("speaker") == resumed.at("next"), "duel recovery advertised a different next seat");
            }
            if (attacked) {
                miss.until("alchemy");
                miss.accept(miss.who("alchemist"), targets({pending}));
            } else {
                miss.until("last_words");
            }
            check(miss.game->phase() == Phase::last_words && miss.room().at("speaker") == miss.who("knight"), "duel last words must follow rescue even on a quiet night");
            miss.until("exile_vote");
            check(miss.alive(pending), "rescue after resumed speeches failed");
        }
    }
    void mimic_inspections() {
        for (const auto role : {"hidden_wolf", "wolf_beauty", "witch", "cursed_fox"}) {
            Match m(TemplateId::cloud_investigation);
            const auto mimic = m.who("awakened_hidden_wolf"), seer = m.who("seer"), joint = m.who("awakened_seer");
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, m.who(role));
            m.until("night_actions", "seer");
            m.use(seer, S::inspect_alignment, mimic);
            use(m, joint, S::inspect_pair, {mimic, seer});
            m.close_action_window();
            const bool shows_wolf = std::string_view(role) == "wolf_beauty";
            check(m.self(seer).at("knowledge").back().at("faction") == (shows_wolf ? WOLF_FACTION : GOOD_FACTION) && m.self(joint).at("knowledge").back().at("contains_wolf") == shows_wolf && m.self(mimic).at("faction") == WOLF_FACTION, "mimicked alignment or true faction changed");
        }
    }
    void fox_disruption() {
        Match m(deck({R::wolf_witch, R::raven_claw_wolf, R::fox, R::villager, R::villager, R::villager}));
        const auto witch = m.who("wolf_witch"), raven = m.who("raven_claw_wolf"), victim = m.who("villager");
        m.until("night_actions", "fear", 2);
        m.use(m.who("fox"), S::disrupt_wolves, witch);
        m.until("night_actions", "extra_attack", 2);
        check(!offered(m, raven, "wolf_attack") && !offered(m, witch, "wolf_attack"), "team attack offered during disruption");
        check(m.game->process_command({1, m.game->window(), m.seats.at(raven), ++m.seq, m.now, UseSkill{{}, S::wolf_attack, targets({victim})}}).error == CommandError::wrong_phase, "blocked team attack accepted");
        m.until("night_actions", "extra_attack", 2);
        check(offered(m, raven, "awakened_attack"), "fox blocked personal attack");
        m.use(raven, S::awakened_attack, victim);
        m.until("night_actions", "seer", 2);
        check(offered(m, witch, "wolf_witch_inspection"), "fox blocked wolf witch inspection");
        m.use(witch, S::wolf_witch_inspection, victim);
        m.until("day_speech", "", 2);
        check(!m.alive(victim) && m.self(witch).at("knowledge").back().at("role") == "villager", "personal abilities failed at settlement");
        m.until("night_actions", "wolves", 3);
        check(offered(m, witch, "wolf_attack"), "disruption leaked into the following night");
    }
    void collaborative_retaliation() {
        for (auto answer : {Choice::accept, Choice::reject, Choice::none}) {
            for (bool investigate : {false, true}) {
                Match m(deck({R::dark_knight, R::werewolf, R::awakened_witch, R::seer, R::villager, R::villager}));
                const auto knight = m.who("dark_knight"), witch = m.who("awakened_witch"), helper = m.who("villager"), seer = m.who("seer");
                m.until("night_actions", "seer");
                if (investigate) m.use(seer, S::inspect_alignment, knight);
                m.until("night_actions", "witch");
                UseSkill poison{{}, S::cooperative_poison, targets({knight})};
                poison.helpers = targets({helper});
                m.act(witch, poison);
                m.until("collaboration");
                if (answer == Choice::accept) m.accept(helper);
                if (answer == Choice::reject) reject(m, helper);
                m.until("day_speech");
                const bool approved = answer == Choice::accept;
                check(m.alive(knight) && m.alive(helper) && m.alive(seer) == !investigate && m.alive(witch) == (!approved || investigate), "wrong retaliation victim");
                check(skill(m, witch, "cooperative_poison").at("remaining") == (approved ? 2 : 3) && skill(m, knight, "retaliate").at("remaining") == (approved || investigate ? 0 : 1), "wrong poison or retaliation budget");
            }
        }
    }
    void feared_dark_knight() {
        for (const auto attack : {S::poison, S::pure_white_inspection, S::hunt, S::inspect_alignment}) {
            Match m(deck({R::nightmare, R::dark_knight, R::day_scholar, R::witch, R::seer, R::pure_white_maiden, R::demon_hunter, R::seer, R::villager, R::villager}));
            const auto knight = m.who("dark_knight"), seer = m.who("seer"), witch = m.who("witch"), maiden = m.who("pure_white_maiden");
            if (attack == S::hunt) {
                m.until("night_actions", "modifiers", 2);
                m.use(m.who("day_scholar"), S::weaken, knight);
                m.until("night_actions", "hunt", 2);
                m.use(m.who("demon_hunter"), attack, knight);
            } else {
                m.until("night_actions", "fear", 2);
                m.use(m.who("nightmare"), S::fear, knight);
                if (attack == S::poison) {
                    m.until("night_actions", "witch", 2);
                    m.use(witch, attack, knight);
                } else {
                    m.until("night_actions", "seer", 2);
                    m.use(attack == S::inspect_alignment ? seer : maiden, attack, knight);
                }
            }
            m.until("day_speech", "", 2);
            check(m.alive(knight) == (attack == S::inspect_alignment) && m.alive(witch) && m.alive(maiden) && m.alive(seer) &&
                      skill(m, knight, "retaliate").at("remaining") == 1, "night suppression must disable immunity and preserve the retaliation charge");
            if (attack == S::inspect_alignment) {
                m.until("night_actions", "seer", 3);
                const auto second_seer = m.who("seer", 1);
                m.use(second_seer, S::inspect_alignment, knight);
                m.until("night_actions", "witch", 3);
                m.use(witch, S::poison, knight);
                m.until("day_speech", "", 3);
                check(m.alive(knight) && !m.alive(second_seer) && m.alive(witch), "night immunity and retaliation must resume after fear expires");
            }
        }
    }
    void dynamic_registry() {
        for (auto [role, required] : {std::pair{R::miracle_merchant, S::protect}, {R::day_scholar, S::awakened_attack}, {R::awakened_hidden_wolf, S::awakened_attack}, {R::awakened_wolf_king, S::shoot}}) {
            auto def = deck({role, R::werewolf, R::werewolf, R::villager, R::villager, R::villager});
            std::erase_if(def.roles, [&](const auto& entry) { return entry.id != role && entry.id != R::werewolf && entry.id != R::villager; });
            auto registry = std::make_shared<SkillRegistry>();
            for (const auto& entry : def.roles)
                for (auto id : entry.initial_skills)
                    registry->emplace(id, def.skills->at(id));
            if (role == R::miracle_merchant)
                for (auto id : {S::inspect_alignment, S::poison})
                    registry->emplace(id, def.skills->at(id));
            registry->emplace(required, def.skills->at(required));
            def.skills = registry;
            Match valid(def);
            if (role == R::miracle_merchant) {
                const auto recipient = valid.who("villager");
                valid.until("night_actions", "grant");
                UseSkill grant{{}, S::grant_skill, targets({recipient})};
                grant.selected_skill = required;
                valid.act(valid.who("miracle_merchant"), grant);
                valid.until("night_actions", "guard");
                valid.use(recipient, S::protect, recipient);
            }
            registry->erase(required);
            CommandError error{};
            check(!Game::create(def, valid.seats, 1, 7890, valid.now, error) && error == CommandError::invalid_template, "incomplete dynamic registry accepted");
        }
    }
    void reflection_visibility() {
        auto definition = deck({R::time_wolf_consort, R::mirror_maiden, R::werewolf, R::dream_weaver, R::witch, R::villager, R::villager, R::villager});
        Match normal(definition), reflected(definition);
        const auto wolf = normal.who("werewolf"), mirror = normal.who("mirror_maiden");
        Json choices, history;
        for (auto* fixture : {&normal, &reflected}) {
            auto& m = *fixture;
            m.until("night_actions", "redirect");
            if (fixture == &reflected) m.use(m.who("time_wolf_consort"), S::redirect_to_caster, wolf);
            m.until("night_actions", "seer");
            const auto available = m.self(mirror).at("actions");
            if (fixture == &normal)
                choices = available;
            else
                check(choices == available, "reflection changed candidate list");
            m.use(mirror, S::inspect_role, wolf);
            m.close_action_window();
            const auto held = skill(m, mirror, "inspect_role");
            const auto report = m.self(mirror).at("knowledge").back();
            check(report.at("target") == wolf && report.at("role") == (fixture == &normal ? "werewolf" : "mirror_maiden"), "incorrect reflected report");
            if (fixture == &normal)
                history = held;
            else
                check(held == history && held.at("used_targets") == Json::array({wolf}), "reflection disclosed effect history");
        }
        Match repair(deck({R::magician, R::lonely_maiden, R::werewolf, R::seer, R::villager, R::villager, R::villager, R::lonely_maiden}));
        const auto selected = repair.who("villager"), departed = repair.who("villager", 1), maiden = repair.who("lonely_maiden");
        use(repair, repair.who("magician"), S::exchange_targets, {selected, departed});
        repair.until("night_actions", "idol");
        repair.use(maiden, S::choose_idol, selected);
        repair.remove(departed);
        check(repair.self(maiden).at("submitted").front().at("targets") == Json::array({selected}), "hidden departure cleared original choice");
        repair.tick();
        check(repair.self(maiden).at("idol") == selected && skill(repair, maiden, "choose_idol").at("previous_targets") == Json::array({selected}), "mandatory fallback exposed replacement seat");
    }
    void check_blocked_selection(Match& m, SeatId actor, S id, const char* key, SeatId seat) {
        const auto before = m.self(actor);
        const auto& actions = before.at("actions");
        const auto action = std::find_if(actions.begin(), actions.end(), [&](const auto& entry) { return entry.value("skill", "") == key; });
        check(action != actions.end(), "expected a skill with other eligible targets");
        const auto& candidates = action->at("candidates");
        check(std::find(candidates.begin(), candidates.end(), seat) == candidates.end(), "previous selection still offered");
        const auto reply = m.game->process_command({1, m.game->window(), m.seats.at(actor), ++m.seq, m.now, UseSkill{{}, id, targets({seat})}});
        check(reply.error == CommandError::invalid_target && m.self(actor) == before, "previous selection accepted or consumed the action");
    }
    void swapped_inspection_history() {
        Match m(deck({R::magician, R::seer, R::gargoyle, R::dream_weaver, R::werewolf, R::villager, R::villager}));
        const auto seer = m.who("seer"), gargoyle = m.who("gargoyle"), wolf = m.who("werewolf"), selected = m.who("villager");
        const auto dreamer = m.who("dream_weaver");
        use(m, m.who("magician"), S::exchange_targets, {selected, wolf});
        m.until("night_actions", "dream");
        m.use(dreamer, S::dream, selected);
        m.until("night_actions", "seer");
        m.use(seer, S::inspect_alignment, selected);
        m.use(gargoyle, S::inspect_role, selected);
        m.until("night_actions", "dream", 2);
        m.use(dreamer, S::dream, wolf);
        m.until("night_actions", "seer", 2);
        check_blocked_selection(m, seer, S::inspect_alignment, "inspect_alignment", selected);
        check_blocked_selection(m, gargoyle, S::inspect_role, "inspect_role", selected);
        m.use(seer, S::inspect_alignment, wolf);
        m.use(gargoyle, S::inspect_role, wolf);
        m.close_action_window();
        for (const auto actor : {seer, gargoyle}) {
            const auto reports = m.self(actor).at("knowledge");
            check(reports.size() == 2 && reports[0].at("target") == selected && reports[1].at("target") == wolf, "lost a report on a previously hit player");
            for (const auto& report : reports)
                check(actor == seer ? report.at("faction") == WOLF_FACTION : report.at("role") == "werewolf", "inspection used the wrong identity");
        }
        m.until("day_speech", "", 2);
        check(!m.alive(wolf) && m.alive(selected), "consecutive dreams on the same actual player did not trigger dream damage");
    }
    void swapped_guard_and_helpers() {
        auto definition = deck({R::magician, R::guard, R::miracle_merchant, R::awakened_witch, R::werewolf, R::villager, R::villager, R::villager});
        auto poison_limits = std::make_shared<SkillParameters>(*definition.skills->at(S::cooperative_poison).parameters);
        poison_limits->once_per_target = true;
        definition.game_template.skill_overrides.push_back({R::awakened_witch, S::cooperative_poison, poison_limits});
        Match m(std::move(definition));
        const auto guard = m.who("guard"), witch = m.who("awakened_witch"), wolf = m.who("werewolf");
        const auto magician = m.who("magician"), merchant = m.who("miracle_merchant");
        const auto selected = m.who("villager"), hit = m.who("villager", 1), poison_target = m.who("villager", 2);
        use(m, magician, S::exchange_targets, {selected, hit});
        m.until("night_actions", "grant");
        m.act(m.who("miracle_merchant"), UseSkill{{}, S::grant_skill, targets({guard}), S::protect});
        m.until("night_actions", "guard");
        const auto skills = m.self(guard).at("skills");
        for (const auto& s : skills)
            if (s.at("source").at("origin") == "granted") {
                UseSkill protection{{}, S::protect, targets({selected})};
                protection.instance_id = std::stoull(s.at("skill_instance_id").get<std::string>());
                m.act(guard, protection);
            }
        m.until("night_actions", "witch");
        UseSkill invitation{{}, S::cooperative_poison, targets({poison_target})};
        invitation.helpers = targets({selected});
        m.act(witch, invitation);
        m.until("collaboration");
        const auto pending = skill(m, witch, "cooperative_poison");
        check(pending.at("previous_targets") == Json::array({poison_target}) && pending.at("used_targets").empty(), "pending invitation consumed its poison target");
        reject(m, hit);
        m.until("night_actions", "exchange", 2);
        use(m, magician, S::exchange_targets, {poison_target, merchant});
        m.until("night_actions", "guard", 2);
        // Both protect instances still exist. Address the native skill by its wire ID.
        const auto actions = m.self(guard).at("actions");
        const auto protect = std::find_if(actions.begin(), actions.end(), [](const auto& a) { return a.value("skill", "") == "protect"; });
        check(protect != actions.end(), "missing native guard action");
        const auto& candidates = protect->at("candidates");
        check(std::find(candidates.begin(), candidates.end(), selected) == candidates.end(), "native guard offered the gifted guard's previous selection");
        UseSkill protection;
        protection.instance_id = std::stoull(protect->at("skill_instance_id").get<std::string>());
        protection.targets = targets({selected});
        check(m.game->process_command({1, m.game->window(), m.seats.at(guard), ++m.seq, m.now, protection}).error == CommandError::invalid_target, "native guard repeated the gifted selection");
        protection.targets = targets({hit});
        m.act(guard, protection);
        m.until("night_actions", "wolves", 2);
        m.use(wolf, S::wolf_attack, hit);
        m.until("night_actions", "witch", 2);
        const auto witch_actions = m.self(witch).at("actions");
        const auto poison = std::find_if(witch_actions.begin(), witch_actions.end(), [](const auto& a) { return a.value("skill", "") == "cooperative_poison"; });
        check(poison != witch_actions.end(), "missing second invitation");
        const auto& poison_candidates = poison->at("candidates");
        check(std::find(poison_candidates.begin(), poison_candidates.end(), poison_target) != poison_candidates.end(), "rejected poison target missing from candidates");
        const auto& helpers = poison->at("helpers");
        check(std::find(helpers.begin(), helpers.end(), selected) == helpers.end() && std::find(helpers.begin(), helpers.end(), hit) != helpers.end(), "helper choices disclosed the swapped recipient");
        check(m.game->process_command({1, m.game->window(), m.seats.at(witch), ++m.seq, m.now, invitation}).error == CommandError::invalid_target, "reused invitation selection accepted");
        invitation.helpers = targets({hit});
        m.act(witch, invitation);
        m.until("collaboration");
        m.accept(hit);
        m.until("day_speech", "", 2);
        check(m.alive(hit) && m.alive(poison_target) && !m.alive(merchant), "protection or swapped poison hit the wrong player");
        const auto approved = skill(m, witch, "cooperative_poison");
        check(approved.at("used_targets") == Json::array({poison_target}) && approved.at("remaining") == 2, "approved poison did not consume its original selection and one bottle");
        m.until("night_actions", "witch", 3);
        invitation.helpers = targets({guard, magician});
        const auto repeat = m.game->process_command({1, m.game->window(), m.seats.at(witch), ++m.seq, m.now, invitation});
        check(repeat.error == CommandError::invalid_target, "approved original poison target accepted again");
    }
    void borrowed_inspection_history() {
        Match m(deck({R::magician, R::mirror_maiden, R::sun_devouring_maid, R::werewolf, R::witch, R::villager, R::villager, R::villager}));
        const auto magician = m.who("magician"), owner = m.who("mirror_maiden"), maid = m.who("sun_devouring_maid");
        const auto wolf = m.who("werewolf"), original = m.who("villager"), other = m.who("villager", 1);
        use(m, magician, S::exchange_targets, {wolf, original});
        m.until("night_actions", "seer");
        m.use(owner, S::inspect_role, original);
        m.close_action_window();
        const auto own_skill = skill(m, owner, "inspect_role");
        check(own_skill.at("used_targets") == Json::array({original}) && own_skill.at("previous_targets") == Json::array({original}) && m.self(owner).at("knowledge").back().at("role") == "werewolf", "inspection history exposed resolved seat");
        m.until("night_actions", "devour", 2);
        m.use(maid, S::devour_skill, owner);
        m.until("night_actions", "seer", 2);
        check(skill(m, maid, "inspect_role").at("used_targets").empty(), "borrower inherited private selections");
        UseSkill loan{{}, S::inspect_role, targets({other})};
        loan.instance_id = std::stoull(skill(m, maid, "inspect_role").at("skill_instance_id").get<std::string>());
        check(skill(m, maid, "inspect_role").at("skill_instance_id") != own_skill.at("skill_instance_id"), "loan reused the owner wire ID");
        m.act(maid, loan);
        m.close_action_window();
        check(skill(m, maid, "inspect_role").at("used_targets") == Json::array({other}), "missing borrowed selection");
        check(m.self(owner).at("knowledge").size() == 1 &&
              skill(m, owner, "inspect_role").at("previous_targets") == Json::array({original}),
              "lender saw the active borrower's selection or report");
        m.until("night_actions", "seer", 3);
        const auto stale = m.game->process_command({1, m.game->window(), m.seats.at(maid), ++m.seq, m.now, loan});
        check(stale.error == CommandError::skill_unavailable, "expired loan wire ID still accepted");
        const auto foreign = m.game->process_command({1, m.game->window(), m.seats.at(owner), ++m.seq, m.now, loan});
        check(foreign.error == CommandError::skill_unavailable, "another owner's loan wire ID accepted");
        check(skill(m, owner, "inspect_role") == own_skill, "returning loan overwrote private history");
        check_blocked_selection(m, owner, S::inspect_role, "inspect_role", original);
        m.use(owner, S::inspect_role, other);
        m.close_action_window();
        check(m.self(owner).at("knowledge").size() == 2 && skill(m, owner, "inspect_role").at("used_targets") == Json::array({original, other}), "borrower's selection blocked the owner");
        m.until("night_actions", "devour", 4);
        m.use(maid, S::devour_skill, owner);
        m.until("night_actions", "seer", 4);
        check(skill(m, maid, "inspect_role").at("used_targets") == Json::array({other}), "repeat loan forgot the borrower's previous selection");
        check_blocked_selection(m, maid, S::inspect_role, "inspect_role", other);
        m.use(maid, S::inspect_role, original);
        m.close_action_window();
        check(skill(m, maid, "inspect_role").at("used_targets") == Json::array({other, original}), "owner's selection blocked the borrower");
    }
    void hidden_night_conditions() {
        auto config = deck({R::magician, R::awakened_wolf_king, R::wolf_witch, R::sun_devouring_maid, R::day_scholar, R::werewolf, R::seer, R::villager, R::villager, R::villager, R::villager, R::villager});
        Match normal(config), swapped(config);
        auto verify = [&](Match& m, SeatId actor, S id, const char* key, SeatId target) {
            auto view = m.self(actor);
            const auto& actions = view.at("actions");
            const auto found = std::find_if(actions.begin(), actions.end(), [&](const auto& a) { return a.value("skill", "") == key; });
            check(found != actions.end(), "hidden condition removed skill");
            const auto options = found->at("candidates");
            check(std::find(options.begin(), options.end(), target) != options.end(), "hidden condition removed candidate");
            m.use(actor, id, target);
            const auto sequence = std::to_string(m.seq);
            check(m.self(actor).at("last_sequence") == sequence, "accepted selection did not consume sequence");
            const auto duplicate = m.game->process_command({1, m.last_action_window, m.seats.at(actor), ++m.seq, m.now, UseSkill{{}, id, targets({target})}});
            check(duplicate.error == (m.game->window() == m.last_action_window ? CommandError::duplicate_action : CommandError::stale_window) && m.self(actor).at("last_sequence") == sequence, "fruitless submission reopened action");
            return options;
        };
        const auto v = normal.who("seer"), wolf = normal.who("werewolf"), king = normal.who("awakened_wolf_king");
        const auto witch = normal.who("wolf_witch"), maid = normal.who("sun_devouring_maid");
        std::vector<Json> first;
        for (auto* fixture : {&normal, &swapped}) {
            auto& m = *fixture;
            const bool changed = fixture == &swapped;
            m.until("night_actions", "exchange", 2);
            if (changed) use(m, m.who("magician"), S::exchange_targets, {v, wolf});
            m.until("night_actions", "devour", 2);
            std::vector<Json> offers{verify(m, maid, S::devour_skill, "devour_skill", v)};
            m.until("night_actions", "modifiers", 2);
            const auto held = m.self(maid).at("skills");
            const auto borrowed = std::find_if(held.begin(), held.end(), [](const auto& item) { return item.at("skill") == "inspect_alignment"; });
            check((borrowed != held.end()) != changed, "devour ignored resolved faction");
            m.use(m.who("day_scholar"), S::amplify, witch);
            m.until("night_actions", "transfer", 2);
            offers.push_back(verify(m, king, S::transfer_claw, "transfer_claw", wolf));
            m.until("night_actions", "wolves", 2);
            check(skill(m, king, "transfer_claw").at("remaining") == (changed ? 1 : 0), "invalid transfer charged a claw");
            const auto knife = m.who("villager", 1);
            m.use(wolf, S::wolf_attack, changed ? knife : m.who("villager", 2));
            m.until("night_actions", "extra_attack", 2);
            offers.push_back(verify(m, witch, S::awakened_attack, "awakened_attack", knife));
            m.until("night_actions", "seer", 2);
            check(skill(m, witch, "awakened_attack").at("remaining") == (changed ? 1 : 0), "colliding knife consumed the gift");
            offers.push_back(verify(m, witch, S::wolf_witch_inspection, "wolf_witch_inspection", v));
            m.close_action_window();
            check(m.self(witch).at("knowledge").empty() == changed, "inspection failed to check resolved faction");
            if (!changed)
                first = std::move(offers);
            else
                check(first == offers, "hidden swap or team knife changed visible candidate lists");
            m.until("night_actions", "devour", 3);
            check(skill(m, maid, "devour_skill").at("previous_targets") == Json::array({v}), "last selection lost after devour settlement");
            if (changed) {
                m.use(maid, S::devour_skill, v);
                m.close_action_window();
                check(skill(m, maid, "inspect_alignment").at("source").at("origin") == "borrowed", "failed devour consumed its selected seat");
            } else {
                check_blocked_selection(m, maid, S::devour_skill, "devour_skill", v);
            }
        }
    }
    void night_attack_victory_order() {
        auto definition = *make_definition({TemplateId::time_wave, 12});
        for (unsigned seed = 0; seed < 100; ++seed) {
            Match m(definition, seed);
            const auto wolf = m.who("werewolf", 2), villager = m.who("villager");
            if (wolf < villager) continue;
            m.until("night_actions", "modifiers", 2);
            m.remove(m.who("night_mentor"));
            for (unsigned i = 0; i < 2; ++i) m.remove(m.who("werewolf", i));
            for (unsigned i = 1; i < 4; ++i) m.remove(m.who("villager", i));
            m.use(m.who("day_scholar"), S::amplify, wolf);
            m.until("night_actions", "wolves");
            m.use(wolf, S::wolf_attack, wolf);
            m.until("night_actions", "extra_attack");
            m.use(wolf, S::awakened_attack, villager);
            m.until("finished");
            const auto deaths = m.events("death");
            check(deaths.at(deaths.size() - 2).at("seat") == wolf && deaths.back().at("seat") == villager &&
                  m.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}), "personal knife preempted the decisive team knife");
            return;
        }
        throw std::runtime_error("no deal put the extra-attack target before the team target");
    }
    void night_modifiers() {
        Match m(deck({R::day_scholar, R::night_mentor, R::seer, R::witch, R::night_noble, R::demon_hunter, R::raven_claw_wolf, R::werewolf, R::villager, R::villager, R::villager}));
        auto scholar = m.who("day_scholar"), mentor = m.who("night_mentor"), seer = m.who("seer"), witch = m.who("witch"), noble = m.who("night_noble"), hunter = m.who("demon_hunter");
        auto v = m.who("villager"), w = m.who("werewolf"), raven = m.who("raven_claw_wolf");
        m.until("night_actions", "modifiers", 2);
        m.use(scholar, S::amplify, seer);
        m.use(mentor, S::weaken, witch);
        m.until("night_actions", "bindings", 2);
        m.use(noble, S::enslave, v);
        m.until("night_actions", "seer", 2);
        use(m, seer, S::inspect_alignment, {w, v});
        m.until("night_actions", "hunt", 2);
        m.use(hunter, S::hunt, w);
        check(m.room().value("night_step", "") != "witch", "empty witch step opened");
        check(!offered(m, witch, "poison"), "weakened witch can act");
        m.until("day_speech", "", 2);
        check(m.alive(v) && !m.alive(w) && m.self(seer)["knowledge"].size() == 2, "hunt or amplified inspection");
        m.remove(noble);
        m.until("day_speech", "", 3);
        // Removing the source before its due night cancels the servant's personal damage.
        check(m.alive(v), "removed servant source still dealt damage");
        m.remove(mentor);
        m.until("night_actions", "extra_attack", 4);
        m.use(raven, S::awakened_attack, v);
        m.until("day_speech", "", 4);
        check(!m.alive(v) && skill(m, raven, "awakened_attack")["remaining"] == 0, "raven claw failed");
    }
    void feast_and_gifts() {
        Match m(deck({R::sun_devouring_maid, R::sun_devouring_maid, R::magician, R::witch, R::light_count, R::miracle_merchant, R::miracle_merchant, R::seer, R::werewolf, R::villager, R::villager, R::villager}));
        auto a = m.who("sun_devouring_maid"), b = m.who("sun_devouring_maid", 1), mg = m.who("magician"), witch = m.who("witch"), count = m.who("light_count"), seer = m.who("seer"), wolf = m.who("werewolf"), v = m.who("villager");
        m.until("night_actions", "grant");
        for (unsigned i = 0; i < 2; ++i)
            m.act(m.who("miracle_merchant", i), UseSkill{{}, S::grant_skill, targets({seer}), S::inspect_alignment});
        m.until("night_actions", "seer");
        auto actions = m.self(seer)["actions"];
        std::set<std::string> ids;
        for (const auto& act : actions)
            if (act.value("skill", "") == "inspect_alignment") {
                const auto id = act["skill_instance_id"].get<std::string>();
                ids.insert(id);
                UseSkill u;
                u.instance_id = std::stoull(id);
                const std::array choices{wolf, witch, count};
                u.targets = targets({choices.at(ids.size() - 1)});
                m.act(seer, u);
            }
        m.close_action_window();
        check(ids.size() == 3 && m.self(seer)["knowledge"].size() == 3, "same-name gifts overwrote an instance");
        m.until("night_actions", "exchange", 2);
        use(m, mg, S::exchange_targets, {v, witch});
        m.until("night_actions", "devour", 2);
        m.use(b, S::devour_skill, v);
        m.use(a, S::devour_skill, v);
        m.until("night_actions", "guard", 2);
        m.use(count, S::light_shelter, v);
        m.until("night_actions", "wolves", 2);
        m.use(wolf, S::wolf_attack, v);
        m.until("night_actions", "witch", 2);
        check(offered(m, a, "poison") && !offered(m, b, "poison") && !offered(m, witch, "poison"), "borrowed owner or exchange");
        m.use(a, S::poison, seer);
        m.until("day_speech", "", 2);
        check(skill(m, witch, "poison").at("previous_targets").empty(), "borrower disclosed poison selection to lender");
        check(m.alive(witch) && !m.alive(seer) && !m.alive(a) && skill(m, witch, "poison")["remaining"] == 0, "shelter, backlash or borrowed supply");
    }
    void reflection_and_collaboration() {
        Match m(deck({R::time_wolf_consort, R::time_wolf_consort, R::awakened_witch, R::awakened_witch, R::seer, R::villager, R::villager, R::werewolf}));
        auto r = m.who("time_wolf_consort"), r2 = m.who("time_wolf_consort", 1), a = m.who("awakened_witch"), b = m.who("awakened_witch", 1), v = m.who("villager"), v2 = m.who("villager", 1), w = m.who("werewolf"), seer = m.who("seer");
        m.until("night_actions", "redirect");
        m.use(r2, S::redirect_to_caster, w);
        m.use(r, S::redirect_to_caster, w);
        m.until("night_actions", "seer");
        m.use(seer, S::inspect_alignment, w);
        m.until("night_actions", "witch");
        for (auto [caster, target] : {std::pair{a, v}, std::pair{b, v2}}) {
            UseSkill u{{}, S::cooperative_poison, targets({target})};
            u.helpers = targets({seer});
            m.act(caster, u);
        }
        m.until("collaboration");
        m.accept(seer);
        m.accept(seer);
        m.until("day_speech");
        check(!m.alive(v) && !m.alive(v2) && skill(m, a, "cooperative_poison")["remaining"] == 2 && skill(m, b, "cooperative_poison")["remaining"] == 2, "collaborations interfered");
        check(m.self(seer)["knowledge"].back()["target"] == w && skill(m, seer, "inspect_alignment").at("previous_targets") == Json::array({w}) && m.self(seer)["knowledge"].back()["faction"] == GOOD_FACTION, "reflection did not return inspection");
        m.until("night_actions", "redirect", 2);
        check(!offered(m, r, "redirect_to_caster") && offered(m, r2, "redirect_to_caster"), "wrong reflector disabled");
    }
    void animal_powers() {
        Match m(deck({R::bear, R::bear, R::fox, R::cursed_fox, R::wolf_beauty, R::werewolf, R::villager, R::villager}));
        auto wolf = m.who("werewolf"), cursed = m.who("cursed_fox"), beauty = m.who("wolf_beauty"), fox = m.who("fox");
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, cursed);
        m.until("day_speech");
        bool expected = false;
        for (unsigned i = 0; i < 2; ++i) {
            const auto b = m.who("bear", i);
            for (auto n : {(b + 7) % 8, (b + 1) % 8})
                expected |= n == wolf || n == beauty;
        }
        check(m.alive(cursed) && m.room()["bear_roared"] == expected, "fox immunity or multi-bear roar");
        m.until("night_actions", "fear", 2);
        m.use(fox, S::disrupt_wolves, beauty);
        check(m.game->phase() != Phase::night_actions, "disrupted empty night windows were opened");
        check(!offered(m, beauty, "charm"), "fox failed to block beauty");
        check(!offered(m, wolf, "wolf_attack"), "fox failed to block team attack");
    }
    void first_night_rules() {
        for (bool attacks : {false, true}) {
            for (bool charm : {false, true}) {
                auto definition = deck({R::wolf_beauty, R::werewolf, R::villager, R::villager, R::villager, R::seer});
                definition.game_template.rules.first_night_attacks = attacks;
                definition.game_template.rules.first_night_charm = charm;
                Match m(std::move(definition));
                if (charm) m.until("night_actions", "bindings", 1);
                check(offered(m, m.who("wolf_beauty"), "charm") == charm, "first-night charm policy");
                if (attacks) m.until("night_actions", "wolves", 1);
                check(offered(m, m.who("werewolf"), "wolf_attack") == attacks, "first-night attack policy");
            }
        }
        auto definition = deck({R::raven_claw_wolf, R::werewolf, R::seer, R::villager, R::villager, R::villager});
        definition.game_template.rules.first_night_attacks = false;
        Match raven(std::move(definition));
        const auto attacker = raven.who("raven_claw_wolf"), victim = raven.who("villager");
        raven.until("night_actions", "extra_attack", 1);
        check(!offered(raven, attacker, "wolf_attack"), "raven bypassed the first-night team attack policy");
        raven.until("night_actions", "extra_attack");
        check(offered(raven, attacker, "awakened_attack"), "first-night team attack policy blocked the personal knife");
        raven.use(attacker, S::awakened_attack, victim);
        raven.until("day_speech");
        check(!raven.alive(victim), "raven's first-night personal knife did not resolve");
    }
    void interrupted_prince_speech() {
        Match m(deck({R::order_prince, R::alchemist, R::werewolf, R::werewolf, R::villager, R::villager, R::villager}));
        m.until("exile_vote");
        m.tick();
        m.accept(m.who("order_prince"));
        m.act(m.who("werewolf"), UseSkill{{}, S::self_destruct, {}});
        m.until("night_actions", "wolves", 2);
        const auto victim = m.who("villager"), alchemist = m.who("alchemist");
        m.use(m.who("werewolf", 1), S::wolf_attack, victim);
        m.until("day_speech", "", 2);
        while (m.game->phase() == Phase::day_speech) m.tick();
        check(m.game->phase() == Phase::alchemy && m.self(alchemist).at("rescue_targets") == Json::array({victim}), "interrupted revote bypassed the next day's rescue");
        reject(m, alchemist);
        m.until("exile_vote", "", 2);
        check(!m.alive(victim) && m.events("death").back().at("seat") == victim, "interrupted revote lost the next dawn's death");
    }
    void poisoned_delayed_cat() {
        Match m(deck({R::white_cat, R::witch, R::werewolf, R::werewolf, R::villager, R::villager, R::villager}));
        const auto cat = m.who("white_cat");
        m.until("exile_vote");
        m.act(m.who("villager"), CastVote{cat});
        m.close_action_window();
        m.until("night_actions", "witch", 2);
        m.use(m.who("witch"), S::poison, cat);
        m.until("exile_vote", "", 2);
        check(m.alive(cat) && m.events("death").empty(), "poison ended the cat's delay before the next exile");
        const auto exiled = m.who("villager", 1);
        m.act(cat, CastVote{exiled});
        m.close_action_window();
        m.until("night_actions", "", 3);
        const auto deaths = m.events("death");
        check(!m.alive(cat) && !m.alive(exiled) && deaths.size() == 2 && deaths.back().at("seat") == cat, "delayed cat did not expire once after the next exile");
    }
    void alchemy_before_secret_body() {
        for (bool rescue : {false, true}) {
            for (bool poison : {false, true}) {
                Match m(deck({R::awakened_fool, R::alchemist, R::witch, R::werewolf, R::werewolf, R::villager, R::villager}));
                const auto fool = m.who("awakened_fool"), protected_seat = m.who("villager"), alchemist = m.who("alchemist");
                m.until("night_actions", "guard");
                m.use(fool, S::secret_body, protected_seat);
                m.until("night_actions", "wolves");
                m.use(m.who("werewolf"), S::wolf_attack, protected_seat);
                m.until("night_actions", "witch");
                if (poison) m.use(m.who("witch"), S::poison, fool);
                m.until("alchemy");
                check(m.self(alchemist).at("rescue_targets") == Json::array({protected_seat}), "secret body hid a rescuable team knife");
                if (rescue)
                    m.accept(alchemist, targets({protected_seat}));
                else
                    reject(m, alchemist);
                check(m.alive(protected_seat) && m.alive(fool) == (rescue || !poison), "secret body selected the wrong remaining wound");
                const int remaining = rescue && !poison ? 1 : 0;
                check(skill(m, fool, "secret_body").at("remaining") == remaining && skill(m, fool, "awakened_exile_immunity").at("remaining") == remaining, "secret body charged the wrong shared budget");
            }
        }
        for (bool rescue : {false, true}) {
            Match m(deck({R::awakened_fool, R::alchemist, R::witch, R::awakened_wolf_beauty, R::werewolf, R::villager, R::villager}));
            const auto beauty = m.who("awakened_wolf_beauty"), linked = m.who("villager"), alchemist = m.who("alchemist");
            m.until("night_actions", "guard");
            m.use(m.who("awakened_fool"), S::secret_body, beauty);
            m.until("night_actions", "bindings");
            m.use(beauty, S::awakened_charm, linked);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, beauty);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, beauty);
            m.until("alchemy");
            if (rescue)
                m.accept(alchemist, targets({beauty}));
            else
                reject(m, alchemist);
            check(m.alive(beauty) && m.alive(linked) == rescue, "replacement must absorb only damage left after rescue and secret body");
        }
        Match loan(deck({R::sun_devouring_maid, R::awakened_fool, R::alchemist, R::witch, R::werewolf, R::villager, R::villager}));
        const auto maid = loan.who("sun_devouring_maid"), fool = loan.who("awakened_fool"), victim = loan.who("villager");
        loan.until("night_actions", "devour", 2);
        loan.use(maid, S::devour_skill, fool);
        loan.until("night_actions", "guard", 2);
        loan.use(maid, S::secret_body, victim);
        loan.until("night_actions", "wolves", 2);
        loan.use(loan.who("werewolf"), S::wolf_attack, victim);
        loan.until("night_actions", "witch", 2);
        loan.use(loan.who("witch"), S::poison, maid);
        loan.until("alchemy");
        loan.accept(loan.who("alchemist"), targets({victim}));
        check(loan.alive(maid) && loan.alive(victim) && skill(loan, fool, "secret_body").at("remaining") == 0 &&
              skill(loan, fool, "awakened_exile_immunity").at("remaining") == 0, "returned shield lost its effect or charged the wrong owner");
    }
    void bear_after_daytime_explosion() {
        Match linked(deck({R::bear, R::wolf_beauty, R::werewolf, R::werewolf, R::werewolf, R::villager}));
        const auto bear = linked.who("bear"), beauty = linked.who("wolf_beauty");
        linked.until("night_actions", "bindings");
        linked.use(beauty, S::charm, bear);
        linked.until("night_actions", "wolves");
        linked.use(linked.who("werewolf"), S::wolf_attack, beauty);
        linked.until("day_speech");
        check(!linked.alive(bear) && linked.room().at("bear_roared") == false, "a bear killed by a dawn follow still roared");

        auto definition = deck({R::bear, R::seer, R::white_wolf_king, R::werewolf, R::werewolf, R::werewolf});
        definition.game_template.rules.sheriff_enabled = true;
        Match election(definition);
        const auto candidate = election.who("bear"), king = election.who("white_wolf_king");
        election.until("sheriff_signup");
        election.act(candidate, SheriffCandidacy{true});
        election.act(election.who("seer"), SheriffCandidacy{true});
        election.until("sheriff_speech");
        election.use(king, S::self_destruct_attack, candidate);
        const auto deaths = election.events("death");
        check(deaths.size() == 2 && deaths[0].at("seat") == king && deaths[1].at("seat") == candidate, "sheriff explosion changed the king's death order");
        check(election.room().at("bear_roared") == true, "sheriff explosion killed the bear before its dawn roar");

        for (bool rescue : {false, true}) {
            auto delayed = deck({R::bear, R::alchemist, R::white_wolf_king, R::wolf_beauty, R::werewolf, R::werewolf});
            delayed.game_template.rules.sheriff_enabled = true;
            Match table(delayed);
            const auto target = table.who("bear"), attacker = table.who("white_wolf_king"), rescuer = table.who("alchemist"), charmer = table.who("wolf_beauty");
            table.until("night_actions", "bindings");
            table.use(charmer, S::charm, target);
            table.until("night_actions", "wolves");
            table.use(table.who("werewolf"), S::wolf_attack, charmer);
            table.until("sheriff_signup");
            table.act(target, SheriffCandidacy{true});
            table.act(rescuer, SheriffCandidacy{true});
            table.until("sheriff_speech");
            table.use(attacker, S::self_destruct_attack, target);
            check(table.game->phase() == Phase::alchemy && table.room().at("bear_roared").is_null(), "delayed dawn revealed the roar before rescue");
            if (rescue)
                table.accept(rescuer, targets({charmer}));
            else
                table.tick();
            const auto announced = table.events("death");
            check(announced.size() == (rescue ? 2 : 3) && announced.front().at("seat") == attacker && announced.back().at("seat") == target, "delayed explosion reordered or duplicated a death");
            check(table.alive(charmer) == rescue && table.room().at("bear_roared") == rescue, "deferred roar did not distinguish the night follow from the daytime explosion");
        }

        // A king can already be publicly dead when rescue closes, even if its target never affected the bear.
        bool checked_neighbor = false;
        const auto single_wolf = deck({R::bear, R::white_wolf_king, R::alchemist, R::villager, R::villager, R::villager});
        for (unsigned seed = 0; seed < 128 && !checked_neighbor; ++seed) {
            Match table(single_wolf, seed);
            const auto neighbor = table.who("white_wolf_king"), observer = table.who("bear");
            if ((observer + 1) % 6 != neighbor && (observer + 5) % 6 != neighbor) continue;
            table.until("day_speech");
            table.use(neighbor, S::self_destruct_attack, table.who("villager"));
            check(table.game->phase() != Phase::alchemy, "empty rescue delayed the roar");
            check(!table.alive(neighbor) && table.room().at("bear_roared") == true, "daytime death of the only wolf neighbor changed the deferred roar");
            checked_neighbor = true;
        }
        check(checked_neighbor, "no deal placed the king beside the bear");

        Match m(deck({R::bear, R::seer, R::werewolf, R::werewolf, R::werewolf, R::villager}));
        m.remove(m.who("villager")); // With only two good seats left, the bear must have a wolf neighbor.
        m.until("day_speech");
        check(m.room().at("bear_roared") == true, "missing first-dawn roar");
        m.remove(m.who("bear"));
        m.act(m.who("werewolf"), UseSkill{{}, S::self_destruct, {}});
        check(m.game->phase() == Phase::last_words && m.room().at("bear_roared") == true, "daytime explosion changed the published roar");
        m.until("day_speech", "", 2);
        check(m.room().at("bear_roared") == false, "next dawn retained the departed bear's roar");
    }
    void alchemy_and_replacement() {
        for (bool rescue : {false, true}) {
            Match m(deck({R::awakened_wolf_beauty, R::werewolf, R::alchemist, R::seer, R::villager, R::villager}));
            const auto beauty = m.who("awakened_wolf_beauty"), linked = m.who("villager"), alchemist = m.who("alchemist");
            m.until("night_actions", "bindings");
            m.use(beauty, S::awakened_charm, linked);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, beauty);
            m.until("alchemy");
            check(m.self(alchemist).at("rescue_targets") == Json::array({beauty}), "replacement hid the team knife in a game without secret body");
            if (rescue)
                m.accept(alchemist, targets({beauty}));
            else
                reject(m, alchemist);
            check(m.alive(beauty) && m.alive(linked) == rescue, "wrong replacement after alchemy");
            m.until("exile_vote");
            m.act(m.who("seer"), CastVote{beauty});
            m.close_action_window();
            check(m.alive(beauty) == rescue && !m.alive(linked), "rescue or replacement spent the charm at the wrong time");
        }
    }
    void duel_with_bound_player() {
        Match m(deck({R::scent_phantom, R::knight, R::alchemist, R::werewolf, R::villager, R::villager, R::villager}));
        const auto knight = m.who("knight"), wolf = m.who("werewolf"), victim = m.who("villager");
        m.until("night_actions", "bindings");
        use(m, m.who("scent_phantom"), S::bind_fates, {knight, wolf});
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, victim);
        m.until("day_speech");
        // Interrupt the wolf's turn so resuming must also skip the newly eliminated speaker.
        while (m.room().at("speaker") != wolf) m.tick();
        m.use(knight, S::duel, victim);
        const auto deaths = m.events("death");
        check(deaths.size() == 2 && deaths.front().at("seat") == knight && deaths.back().at("seat") == wolf &&
              m.room().at("speaker") != wolf && m.alive(victim), "duel resumed before settling the public fate link");
        auto result = m.game->process_command({1, m.game->window(), m.seats.at(wolf), ++m.seq, m.now, UseSkill{{}, S::self_destruct, {}}});
        check(result.error != CommandError::none, "bound wolf could interrupt the day after following the knight");
        m.until("alchemy");
        m.accept(m.who("alchemist"), targets({victim}));
        check(m.alive(victim) && m.game->phase() == Phase::last_words && m.room().at("speaker") == knight, "duel lost rescue or the knight's last words");
    }
    void suppression_at_dawn() {
        for (bool election : {false, true}) {
            auto definition = deck({R::nightmare, R::werewolf, R::white_cat, R::hunter, R::villager, R::villager});
            definition.game_template.rules.sheriff_enabled = election;
            for (const auto role : {"white_cat", "hunter"}) {
                Match m(definition);
                const auto target = m.who(role);
                m.until("night_actions", "fear");
                m.use(m.who("nightmare"), S::fear, target);
                m.until("night_actions", "wolves");
                m.use(m.who("werewolf"), S::wolf_attack, target);
                m.until("day_speech");
                check(!m.alive(target), "election restored a suppressed night death passive");
                for (const auto& event : m.events("window_opened"))
                    check(event.at("phase") != "death_skill", "suppressed night gun opened an empty choice");
            }
        }
        Match m(deck({R::nightmare, R::werewolf, R::alchemist, R::alchemist, R::villager, R::villager}));
        const auto blocked = m.who("alchemist"), rescuer = m.who("alchemist", 1), victim = m.who("villager");
        m.until("night_actions", "fear");
        m.use(m.who("nightmare"), S::fear, blocked);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, victim);
        m.until("alchemy");
        check(!m.self(blocked).contains("rescue_targets") && m.self(rescuer).at("rescue_targets") == Json::array({victim}), "another alchemist reopened a suppressed rescue");
        m.accept(rescuer, targets({victim}));
        check(m.game->phase() == Phase::exile_vote && m.alive(victim), "unexpected second rescue window");

        Match day(deck({R::nightmare, R::werewolf, R::hunter, R::alchemist, R::villager, R::villager}));
        const auto hunter = day.who("hunter"), wolf = day.who("werewolf");
        day.until("night_actions", "fear");
        day.use(day.who("nightmare"), S::fear, hunter);
        day.until("exile_vote");
        day.act(wolf, CastVote{hunter});
        day.tick();
        day.accept(hunter, targets({wolf}));
        check(!day.alive(wolf), "last night's fear blocked a daytime exile gun");
    }
    void night_follow_replacement() {
        for (bool protected_target : {false, true}) {
            Match m(deck({R::wolf_beauty, R::awakened_wolf_beauty, R::dream_weaver, R::witch, R::villager, R::villager, R::werewolf}));
            const auto charmer = m.who("wolf_beauty"), beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager");
            m.until("night_actions", "dream");
            m.use(m.who("dream_weaver"), S::dream, protected_target ? substitute : m.who("villager", 1));
            m.until("night_actions", "bindings");
            m.use(charmer, S::charm, beauty);
            m.use(beauty, S::awakened_charm, substitute);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, charmer);
            m.until("day_speech");
            check(!m.alive(charmer) && m.alive(beauty) && m.alive(substitute) == protected_target, "night follow bypassed replacement or the substitute's protection");
            m.until("exile_vote");
            m.act(m.who("witch"), CastVote{beauty});
            m.close_action_window();
            check(!m.alive(beauty), "redirecting a night follow left another replacement");
        }
        Match left(deck({R::wolf_beauty, R::awakened_wolf_beauty, R::alchemist, R::witch, R::villager, R::villager, R::werewolf}));
        const auto charmer = left.who("wolf_beauty"), beauty = left.who("awakened_wolf_beauty"), substitute = left.who("villager");
        left.until("night_actions", "bindings");
        left.use(charmer, S::charm, beauty);
        left.use(beauty, S::awakened_charm, substitute);
        left.until("night_actions", "witch");
        left.use(left.who("witch"), S::poison, charmer);
        left.until("day_speech");
        left.remove(substitute);
        left.until("exile_vote");
        check(!left.alive(beauty) && left.events("death").size() == 3, "a departed substitute absorbed a night follow");

        Match chain(deck({R::wolf_beauty, R::awakened_wolf_beauty, R::awakened_wolf_beauty, R::scent_phantom, R::witch, R::villager, R::villager, R::villager}));
        const auto source = chain.who("wolf_beauty"), first = chain.who("awakened_wolf_beauty", 1), second = chain.who("awakened_wolf_beauty");
        const auto last = chain.who("villager"), bound = chain.who("villager", 1);
        chain.until("night_actions", "bindings");
        chain.use(source, S::charm, first);
        chain.use(first, S::awakened_charm, second);
        chain.use(second, S::awakened_charm, last);
        use(chain, chain.who("scent_phantom"), S::bind_fates, {last, bound});
        chain.until("night_actions", "witch");
        chain.use(chain.who("witch"), S::poison, source);
        chain.until("day_speech");
        const auto deaths = chain.events("death");
        check(chain.alive(first) && chain.alive(second) && deaths.size() == 3 && deaths[0].at("seat") == source &&
              deaths[1].at("seat") == last && deaths[2].at("seat") == bound, "chained night replacements lost the follow order");
    }
    void direct_replacement_protection() {
        struct Scenario {
            S attack;
            const char* substitute_role;
            bool guard;
            bool survives;
        };
        for (const auto& scenario : {Scenario{S::wolf_attack, "villager", true, true},
                                     Scenario{S::wolf_attack, "cursed_fox", false, true},
                                     Scenario{S::poison, "villager", true, false},
                                     Scenario{S::awakened_attack, "cursed_fox", true, false}}) {
            Match m(deck({R::awakened_wolf_beauty, R::raven_claw_wolf, R::guard, R::witch, R::cursed_fox, R::villager}));
            const auto beauty = m.who("awakened_wolf_beauty"), substitute = m.who(scenario.substitute_role), raven = m.who("raven_claw_wolf");
            if (scenario.guard) {
                m.until("night_actions", "guard");
                m.use(m.who("guard"), S::protect, substitute);
            }
            m.until("night_actions", "bindings");
            m.use(beauty, S::awakened_charm, substitute);
            if (scenario.attack == S::poison) {
                m.until("night_actions", "witch");
                m.use(m.who("witch"), S::poison, beauty);
            } else {
                m.until("night_actions", scenario.attack == S::wolf_attack ? "wolves" : "extra_attack");
                m.use(raven, scenario.attack, beauty);
            }
            m.until("day_speech");
            check(m.alive(beauty) && m.alive(substitute) == scenario.survives, "replacement lost the incoming damage type or piercing property");
            m.until("exile_vote");
            m.act(raven, CastVote{beauty});
            m.close_action_window();
            check(!m.alive(beauty), "a protected substitute refunded the replacement");
        }

        // An independent personal knife gives the witch a legal antidote target on the substitute.
        Match m(deck({R::day_scholar, R::werewolf, R::awakened_wolf_beauty, R::witch, R::villager, R::villager}));
        const auto wolf = m.who("werewolf"), beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager");
        m.until("night_actions", "modifiers", 2);
        m.use(m.who("day_scholar"), S::amplify, wolf);
        m.until("night_actions", "bindings");
        m.use(beauty, S::awakened_charm, substitute);
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, beauty);
        m.until("night_actions", "extra_attack");
        m.use(wolf, S::awakened_attack, substitute);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::antidote, substitute);
        m.until("day_speech");
        check(m.alive(beauty) && m.alive(substitute), "the antidote failed to stop both ordinary knife hits on the substitute");
    }
    void pending_secret_body() {
        for (bool owner_leaves : {false, true}) {
            Match m(deck({R::awakened_fool, R::alchemist, R::witch, R::werewolf, R::werewolf, R::villager, R::villager}));
            const auto fool = m.who("awakened_fool"), target = m.who("villager"), alchemist = m.who("alchemist");
            m.until("night_actions", "guard");
            m.use(fool, S::secret_body, target);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, target);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, fool);
            m.until("alchemy");
            m.remove(owner_leaves ? fool : target);
            if (owner_leaves)
                reject(m, alchemist);
            else
                check(m.game->phase() != Phase::alchemy, "empty rescue still awaited a decision");
            check(!m.alive(target) && m.alive(fool) != owner_leaves, "departure did not cancel the caster's shield or allow fallback from a departed target");
            check(skill(m, fool, "secret_body").at("remaining") == (owner_leaves ? 1 : 0), "departure charged the wrong shield budget");
        }
        Match m(deck({R::awakened_fool, R::alchemist, R::raven_claw_wolf, R::werewolf, R::witch, R::villager, R::villager}));
        const auto fool = m.who("awakened_fool"), target = m.who("villager");
        m.until("night_actions", "guard");
        m.use(fool, S::secret_body, target);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, target);
        m.until("night_actions", "extra_attack");
        m.use(m.who("raven_claw_wolf"), S::awakened_attack, target);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::poison, fool);
        m.until("alchemy");
        m.accept(m.who("alchemist"), targets({target}));
        check(!m.alive(target) && m.alive(fool), "piercing knife incorrectly consumed secret body instead of the caster's poison");
    }
    void exchange_lifetime() {
        Match m(deck({R::magician, R::awakened_hidden_wolf, R::sun_devouring_maid, R::nightmare, R::awakened_seer, R::werewolf, R::villager, R::villager, R::villager}));
        auto magician = m.who("magician"), mimic = m.who("awakened_hidden_wolf"), maid = m.who("sun_devouring_maid"), night = m.who("nightmare"), oracle = m.who("awakened_seer"), v = m.who("villager"), w = m.who("werewolf");
        m.act(magician, PassAction{});
        m.until("night_actions", "copy");
        m.use(mimic, S::copy_skill, magician);
        m.until("night_actions", "exchange", 2);
        check(offered(m, mimic, "exchange_targets"), "night-end copy missed the next first window");
        use(m, mimic, S::exchange_targets, {v, w});
        m.until("night_actions", "fear", 2);
        m.use(night, S::fear, magician);
        m.until("night_actions", "devour", 2);
        m.use(maid, S::devour_skill, magician);
        m.close_action_window();
        const auto own = m.self(maid).at("skills");
        check(std::any_of(own.begin(), own.end(), [](const auto& s) { return s.at("skill") == "exchange_targets" && s.at("source").at("origin") == "borrowed"; }) && !offered(m, maid, "exchange_targets"), "borrow reopened a closed first window");
        m.until("night_actions", "seer", 2);
        use(m, oracle, S::inspect_pair, {v, magician});
        m.close_action_window();
        auto report = m.self(oracle).at("knowledge").back();
        check(skill(m, oracle, "inspect_pair").at("previous_targets") == Json::array({v, magician}) && report.at("target") == v && report.at("paired_target") == magician && report.at("contains_wolf") == true, "joint targets mapped twice or exchange revoked after control");
        m.until("night_actions", "exchange", 3);
        use(m, magician, S::exchange_targets, {v, w});
        m.close_action_window();
        check(skill(m, magician, "exchange_targets").at("used_targets").empty(), "secretly spent exchange seats charged a second magician");
    }
    void gravekeepers_after_fear() {
        Match m(deck({R::nightmare, R::werewolf, R::gravekeeper, R::gravekeeper, R::magician, R::villager, R::villager}));
        const auto blocked = m.who("gravekeeper"), observer = m.who("gravekeeper", 1);
        const auto first_exile = m.who("villager"), second_exile = m.who("villager", 1);
        m.until("exile_vote");
        m.act(observer, CastVote{first_exile});
        m.close_action_window();
        m.until("night_actions", "exchange", 2);
        use(m, m.who("magician"), S::exchange_targets, {blocked, observer});
        m.until("night_actions", "fear", 2);
        check(m.events("knowledge").empty() && m.self(blocked).at("knowledge").empty() && m.self(observer).at("knowledge").empty(),
              "gravekeeper report was visible before fear settled");
        m.use(m.who("nightmare"), S::fear, observer);
        const auto report = m.self(observer).at("knowledge");
        check(m.events("knowledge").size() == 1 && m.self(blocked).at("knowledge").empty() &&
                  report.size() == 1 && report.front().at("target") == first_exile && report.front().at("faction") == GOOD_FACTION,
              "fear did not withhold exactly the effective target's report");

        m.until("exile_vote", "", 2);
        m.act(observer, CastVote{second_exile});
        m.close_action_window();
        m.until("night_actions", "wolves", 3);
        const auto recovered = m.self(blocked).at("knowledge");
        check(recovered.size() == 1 && recovered.front().at("target") == second_exile && m.self(observer).at("knowledge").size() == 2,
              "gravekeeper did not resume with the most recent exile after fear expired");
    }
    void servant_after_elimination() {
        Match m(deck({R::night_noble, R::night_noble, R::werewolf, R::werewolf, R::villager, R::villager, R::villager, R::seer}));
        const auto noble = m.who("night_noble"), exiled = m.who("villager"), departing = m.who("villager", 1), replacement = m.who("villager", 2);
        m.until("night_actions", "bindings", 2);
        m.use(noble, S::enslave, exiled);
        m.until("exile_vote", "", 2);
        m.act(noble, CastVote{exiled});
        m.close_action_window();
        m.until("night_actions", "bindings", 3);
        check(!m.alive(exiled) && offered(m, noble, "enslave"), "exiled servant still occupied the next night");
        m.use(noble, S::enslave, departing);
        m.until("night_actions", "bindings", 4);
        check(!offered(m, noble, "enslave"), "living servant allowed a second mark");
        m.remove(departing);
        check(offered(m, noble, "enslave"), "departed servant still occupied the current window");
        m.use(noble, S::enslave, replacement);
        m.until("day_speech", "", 4);
        check(m.alive(replacement), "new servant inherited the old mark's deadline");
        m.until("day_speech", "", 5);
        check(!m.alive(replacement), "new servant did not expire at its own deadline");
    }
    void servant_and_cycle() {
        Match m(deck({R::night_noble, R::scent_phantom, R::scent_phantom, R::witch, R::werewolf, R::villager, R::villager, R::villager}));
        auto noble = m.who("night_noble"), a = m.who("scent_phantom"), b = m.who("scent_phantom", 1), witch = m.who("witch"), v = m.who("villager"), v2 = m.who("villager", 1), v3 = m.who("villager", 2);
        m.until("night_actions", "bindings", 2);
        m.use(noble, S::enslave, v);
        use(m, a, S::bind_fates, {v2, v3});
        use(m, b, S::bind_fates, {v3, v2});
        m.until("night_actions", "witch", 2);
        m.remove(a);
        m.remove(b);
        m.use(witch, S::poison, v2);
        m.until("day_speech", "", 2);
        check(m.alive(v) && !m.alive(v2) && !m.alive(v3), "fate cycle or early servant death");
        for (auto seat : {v2, v3}) {
            const auto& events = Projection::pending_events(*m.game);
            check(std::count_if(events.begin(), events.end(), [&](const auto& e) {auto* d=std::get_if<game_sync::DeathAnnounced>(&e);return d&&d->seat==seat; }) == 1, "cycle announced a duplicate death");
        }
        m.until("day_speech", "", 3);
        check(!m.alive(v), "servant did not die at next dawn");
    }
    void personal_victory() {
        for (bool cycle : {false, true}) {
            Match m(deck({R::cursed_fox, R::cursed_fox, R::lonely_maiden, R::lonely_maiden, R::werewolf, R::villager, R::seer}));
            auto f = m.who("cursed_fox"), f2 = m.who("cursed_fox", 1), a = m.who("lonely_maiden"), b = m.who("lonely_maiden", 1), wolf = m.who("werewolf");
            m.until("night_actions", "idol");
            m.use(b, S::choose_idol, cycle ? a : f2);
            m.use(a, S::choose_idol, b);
            m.close_action_window();
            m.remove(f);
            if (cycle) m.remove(f2);
            m.remove(wolf);
            auto outcome = Projection::outcome(*m.game);
            const auto winners = outcome.at("winning_players");
            const auto won = [&](SeatId s) { return std::find(winners.begin(), winners.end(), std::to_string(m.seats.at(s))) != winners.end(); };
            check(won(a) && won(b) && !won(f) && won(f2) != cycle, "personal victory or idol cycle");
        }
    }
} // namespace

int main(int argc, char** argv) {
    try {
        check(SkillCatalog::initialize(), "registry");
        if (argc == 2 && std::string_view(argv[1]) == "matrix")
            matrix();
        else if (argc == 2 && std::string_view(argv[1]) == "borrowed_selection_history")
            borrowed_inspection_history();
        else {
            exchanges();
            exchange_lifetime();
            first_night_rules();
            wolf_attack_eligibility();
            night_attack_victory_order();
            suppression_at_dawn();
            duel_with_bound_player();
            night_follow_replacement();
            direct_replacement_protection();
            night_choices_after_departure();
            interrupted_prince_speech();
            poisoned_delayed_cat();
            alchemy_before_secret_body();
            alchemy_and_replacement();
            pending_secret_body();
            bear_after_daytime_explosion();
            gravekeepers_after_fear();
            servant_after_elimination();
            servant_and_cycle();
            mist_and_snakes();
            personal_victory();
            poison_and_knowledge();
            dream_and_bindings();
            ballot_skills();
            guns_and_duels();
            visible_skill_ids();
            public_skills_before_dawn();
            replacement_at_dawn();
            duel_before_dawn();
            mimic_inspections();
            fox_disruption();
            collaborative_retaliation();
            feared_dark_knight();
            dynamic_registry();
            reflection_visibility();
            swapped_inspection_history();
            swapped_guard_and_helpers();
            hidden_night_conditions();
            night_modifiers();
            feast_and_gifts();
            reflection_and_collaboration();
            animal_powers();
            for (const auto& [id, entry] : *SkillCatalog::registry())
                if (!dispatched.contains(id)) throw std::runtime_error("missing successful dispatch: " + std::string(entry.key));
            std::puts("48 skills dispatched and their interaction scenarios passed");
        }
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
