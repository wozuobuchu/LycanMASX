#include "rule_match.hpp"
#include "test_catalog.hpp"
#include <set>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;
    std::set<S> dispatched;
    GameDefinition deck(std::initializer_list<R> cards) {
        auto def = *make_definition({TemplateId::standard, 12});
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
        derive_windows(t);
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
            Match m(preset.id, preset.player_count);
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
        check(count == ROLE_CATALOG.size() * (ROLE_CATALOG.size() + 1) / 2, "incomplete role matrix");
        for (const auto& role : ROLE_CATALOG) {
            Match m(deck({R::awakened_hidden_wolf, role.id, R::werewolf, R::villager, R::villager, R::villager, R::guard}));
            auto mimic = m.who("awakened_hidden_wolf"), other = m.who(std::string(role.key), role.id == R::awakened_hidden_wolf);
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, other);
            m.close_action_window();
            check(m.self(mimic).at("copy_source") == other && m.self(mimic).at("knowledge").back().at("role").get_ref<const std::string&>() == role.key, "mimic identity");
            m.until("day_speech");
            auto expected = std::set<S>{};
            const auto& defs = ROLE_CATALOG;
            const auto def = std::find_if(defs.begin(), defs.end(), [&](const auto& r) { return r.id == role.id; });
            for (auto id : def->initial_skills)
                if (id != S::wolf_attack) expected.insert(id);
            switch (role.id) {
                case R::awakened_gargoyle:
                    expected = {S::self_destruct, S::awakened_attack};
                    break;
                case R::werewolf:
                    expected = {S::awakened_attack};
                    break;
                case R::witch:
                    expected = {S::poison};
                    break;
                case R::awakened_lonely_maiden:
                case R::lonely_maiden:
                    expected = {};
                    break;
                default:
                    break;
            }
            std::set<std::string> actual, names;
            for (auto id : expected)
                names.emplace(skill_definition(id).key);
            const auto self = m.self(mimic);
            std::set<std::uint64_t> instance_ids;
            for (const auto& s : self.at("skills")) {
                const auto id = std::stoull(s.at("skill_instance_id").get<std::string>());
                check(id > 0 && (id - 1) % MAX_PLAYERS == mimic && instance_ids.insert(id).second, "copy failed to allocate a distinct ID in the holder's seat");
                if (s.at("source").at("origin") == "copied") actual.insert(s.at("skill").get<std::string>());
            }
            check(actual == names && self.at("faction") == WOLF_FACTION, "incorrect copy recipe");
            const auto learned = m.reports(mimic, "skill_acquired");
            check(learned.size() == actual.size(), "copy history differs from the role mapping");
            for (const auto& receipt : learned) {
                const auto key = receipt.at("skill").get<std::string>();
                check(actual.contains(key) && receipt.at("duration") == "permanent" && receipt.at("source") == Json{{"origin", "copied"}, {"seat", other}}, "incorrect copied skill receipt");
            }
        }
        std::puts("all role pairs and mimic targets passed");
    }
    void awakened_dispatch() {
        Match m(deck({R::awakened_dream_weaver, R::awakened_guard, R::awakened_white_wolf_king, R::awakened_knight, R::werewolf, R::villager, R::villager, R::villager}));
        const auto wolf = m.who("werewolf"), guest = m.who("villager");
        m.use(m.who("awakened_dream_weaver"), S::awakened_dream, guest);
        m.until("night_actions", "guard");
        m.use(m.who("awakened_guard"), S::awakened_protect, wolf);
        m.until("day_speech");
        m.use(m.who("awakened_white_wolf_king"), S::induce_explosion, guest);
        reject(m, guest);
        m.use(m.who("awakened_knight"), S::awakened_duel, wolf);
        check(m.game->phase() == Phase::duel_pursuit && m.alive(wolf), "guarded duel did not permit pursuit");
        Match conversion(TemplateId::awakened_dream_weaver);
        conversion.until("night_actions", "conversion");
        conversion.tick();
        conversion.until("day_speech");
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
                const auto swap = m.self(a).at("knowledge").back();
                check(swap.at("kind") == "skill_choice" && swap.at("skill") == "exchange_targets" && swap.at("targets") == Json::array({x, y}), "missing private exchange report");
                check(m.self(b).at("knowledge").back().at("targets") == Json::array({overlap ? x : z, w}) && m.self(x).at("knowledge").empty(), "exchange recorded a hidden outcome or reached a swapped seat");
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
        const auto before_departure = departure.self(rescuer).at("knowledge");
        departure.remove(victim);
        check(departure.game->phase() != Phase::alchemy && !departure.self(rescuer).contains("rescue_targets"), "departed knife target remained selectable");
        check(departure.self(rescuer).at("knowledge") == before_departure, "cancelled rescue recorded a timeout");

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
    void copied_and_granted_knives() {
        for (const auto source : {R::werewolf, R::raven_claw_wolf}) {
            Match m(deck({R::awakened_hidden_wolf, source, R::day_scholar, R::guard, R::villager, R::villager}));
            const auto mimic = m.who("awakened_hidden_wolf"), wolf = m.who(std::string(role_definition(source).key));
            const auto guard = m.who("guard"), first = m.who("villager"), second = m.who("villager", 1);
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, wolf);
            m.until("night_actions", "modifiers", 2);
            m.use(m.who("day_scholar"), S::amplify, mimic);
            m.until("night_actions", "guard", 2);
            m.use(guard, S::protect, first);
            m.until("night_actions", "extra_attack", 2);
            UseSkill gift{{}, S::awakened_attack, targets({first})};
            const auto actions = m.self(mimic).at("actions");
            for (const auto& offer : actions) {
                if (offer.value("skill", "") != "awakened_attack") continue;
                check(!gift.instance_id && offer.at("source").at("origin") == "granted", "copied knife unlocked before team vote");
                gift.instance_id = std::stoull(offer.at("skill_instance_id").get<std::string>());
            }
            check(gift.instance_id.has_value(), "team vote restriction blocked an independent amplified knife");
            const auto receipts = m.reports(mimic, "skill_acquired");
            const auto& amplified = receipts.back();
            check(amplified.at("skill_instance_id") == std::to_string(*gift.instance_id) && amplified.at("duration") == "night" && amplified.at("source") == Json{{"origin", "granted"}, {"seat", m.who("day_scholar")}}, "temporary knife confused with the copied knife");
            m.act(mimic, gift);
            m.until("day_speech");
            check(m.alive(first), "amplified knife inherited the copied piercing effect");
            m.remove(wolf);
            m.until("night_actions", "guard", 3);
            m.use(guard, S::protect, second);
            m.until("night_actions", "extra_attack", 3);
            m.use(mimic, S::awakened_attack, second);
            m.until("day_speech");
            check(m.alive(second) == (source == R::werewolf), "copied knife used the wrong protection policy after takeover");
        }
    }
    void wolf_attack_eligibility() {
        for (const bool use_mist : {false, true}) {
            auto definition = deck({R::werewolf, R::werewolf, R::werewolf, R::werewolf, R::alchemist, R::villager, R::villager, R::villager});
            TestCatalog scenario;
            auto& limits = scenario.skill(S::wolf_attack);
            limits.max_uses_per_game = std::uint16_t{1};
            limits.once_per_target = true;
            Match m(std::move(definition));
            const auto alchemist = m.who("alchemist"), victim = m.who("villager"), other = m.who("villager", 1);
            if (use_mist) {
                m.until("night_actions", "mist");
                use(m, alchemist, S::alchemical_mist, {victim, other, m.who("villager", 2)});
            }
            m.until("night_actions", "wolves");
            if (!use_mist) {
                m.use(m.who("werewolf", 3), S::wolf_attack, victim);
                m.use(m.who("werewolf", 1), S::wolf_attack, other);
                m.use(m.who("werewolf", 2), S::wolf_attack, victim);
            }
            m.until("alchemy");
            const auto wounds = m.self(alchemist).at("rescue_targets");
            check(wounds.size() == 1 && (use_mist || wounds.front() == victim), "wrong team knife");
            for (unsigned i = 0; i < 4; ++i) {
                const auto knife = skill(m, m.who("werewolf", i), "wolf_attack");
                check(knife.at("remaining") == (i == 2 && !use_mist ? 0 : 1), "team knife charged the wrong voter");
                check(knife.at("used_targets") == (i >= 2 && !use_mist ? Json::array({victim}) : Json::array()), "team knife consumed the wrong target");
            }
        }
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
            check(m.self(witch).at("knowledge").at(1).at("targets") == wounds, "recorded wounds differ from opening disclosure");
            if (already_submitted)
                check(wounds.size() == 2 && wounds == before_departure.at("rescue_targets"), "departure rewrote the witch's opening information");
            else
                check(wounds == Json::array({team_target}), "cancelled knife disclosed at potion opening");
            check(m.self(witch).at("submitted").empty(), "withdrawn wound retained the potion intent");
            const auto stale = m.game->process_command({1, m.game->window(), m.seats.at(witch), ++m.seq, m.now, UseSkill{{}, S::antidote, targets({extra_target})}});
            check(stale.error == CommandError::invalid_target, "a withdrawn personal wound accepted antidote");
            const auto reports = m.self(witch).at("knowledge");
            check(reports.size() == (already_submitted ? 3u : 2u) && (!already_submitted || reports.back().at("targets") == Json::array({extra_target})), "invalid retry added a choice or a formerly accepted choice disappeared");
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
        const auto potion_window = std::to_string(m.game->window());
        const Json wounds{{"kind", "witch_wounds"}, {"targets", {saved}}, {"window_id", potion_window}, {"day", 0}, {"night", 1}};
        check(m.self(witch).at("knowledge") == Json::array({wounds}), "missing private opening knife report");
        m.use(witch, S::antidote, saved);
        m.use(witch2, S::poison, poisoned);
        m.until("day_speech");
        check(m.alive(saved) && !m.alive(poisoned) && !m.alive(seer) && m.alive(dark), "potions or inspection retaliation");
        const Json save{{"kind", "skill_choice"}, {"source", {{"origin", "role"}}}, {"skill_instance_id", skill(m, witch, "antidote").at("skill_instance_id")}, {"skill", "antidote"}, {"targets", {saved}}, {"window_id", potion_window}, {"day", 0}, {"night", 1}};
        const Json poison{{"kind", "skill_choice"}, {"source", {{"origin", "role"}}}, {"skill_instance_id", skill(m, witch2, "poison").at("skill_instance_id")}, {"skill", "poison"}, {"targets", {poisoned}}, {"window_id", potion_window}, {"day", 0}, {"night", 1}};
        check(m.self(witch).at("knowledge") == Json::array({wounds, save}) && m.self(witch2).at("knowledge") == Json::array({wounds, poison}), "witches lost or shared private potion histories");
        check(m.self(saved).at("knowledge").empty() && m.self(poisoned).at("knowledge").empty() && !m.room().contains("knowledge"), "potion report disclosed outside its owner");
        check(m.self(seer)["knowledge"].back()["faction"] == WOLF_FACTION && m.self(gargoyle)["knowledge"].back()["role"] == "witch", "private inspection outcomes");
        const auto k = m.self(joint)["knowledge"].back();
        check(k["contains_wolf"] == true && !k.contains("faction"), "joint inspection disclosed individual alignment");
        m.until("night_actions", "seer", 2);
        m.use(pure, S::pure_white_inspection, ww);
        m.use(ww, S::wolf_witch_inspection, pure);
        m.until("day_speech", "", 2);
        const auto next_night = m.self(witch2).at("knowledge");
        check(m.self(witch).at("knowledge") == Json::array({wounds, save}) && next_night.size() == 3 && next_night.back().at("kind") == "witch_wounds" && next_night.back().at("night") == 2 && next_night.back().at("targets").empty(), "empty knife was lost or disclosed with a spent antidote");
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
        const auto claw = m.reports(w, "skill_acquired");
        check(claw.size() == 1 && claw.front().at("source") == Json{{"origin", "granted"}, {"seat", king}} && claw.front().at("duration") == "permanent" && claw.front().at("skill_instance_id") == skill(m, w, "shoot").at("skill_instance_id"), "missing permanent claw receipt");
        check(m.reports(w2, "skill_acquired").empty(), "another wolf received the claw receipt");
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
        const auto patrol_history = m.self(patrol).at("knowledge");
        const auto& direction = patrol_history.back();
        check(patrol_history.size() == 1 && direction.at("kind") == "skill_choice" && direction.at("skill") == "patrol" && direction.at("targets").empty() && direction.at("direction") == "clockwise", "lost or duplicated a direction-only skill decision");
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
        // Match the deal across both definitions and exercise a seer after a changed seat.
        for (unsigned seed = 0; seed < 128; ++seed) {
            Match first(original, seed);
            const auto seer = first.who("seer");
            if (seer < first.who("villager")) continue;
            TestCatalog scenario;
            scenario.role(R::villager).initial_skills.push_back(S::inspect_alignment);
            derive_windows(changed.game_template);
            Match second(changed, seed);
            check(second.who("seer") == seer && skill(first, seer, "inspect_alignment").at("skill_instance_id") == skill(second, seer, "inspect_alignment").at("skill_instance_id"), "earlier seat's skills changed the viewer's wire ID");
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
            std::optional<SkillInvocation> selected;
            TestCatalog scenario;
            if (charm_at_rescue) {
                scenario.replace(S::awakened_charm) = [&](SkillContext& context) {
                    selected = context.action;
                    return SkillResult::applied;
                };
                scenario.replace(S::alchemical_antidote) = [&](SkillContext& context) {
                    check(static_cast<bool>(selected), "missing charm selection");
                    SkillContext delayed{context.game, *selected};
                    TestCatalog::original(delayed);
                    return TestCatalog::original(context);
                };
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
            for (const auto& event : m.game->pending_events())
                if (const auto* death = std::get_if<game_logic::DeathAnnounced>(&event)) announced.push_back(death->seat);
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
        for (const auto role : {"hidden_wolf", "wolf_beauty", "witch"}) {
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
        for (const auto next_inspection : {S::inspect_alignment, S::inspect_pair}) {
            Match m(TemplateId::cloud_investigation);
            const auto mimic = m.who("awakened_hidden_wolf"), fox = m.who("cursed_fox");
            const auto seer = m.who("seer"), joint = m.who("awakened_seer");
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, fox);
            m.until("night_actions", "seer");
            // Switch inspectors on night two so the seer's once-per-target rule is respected.
            const bool single_next = next_inspection == S::inspect_alignment;
            m.use(seer, S::inspect_alignment, single_next ? fox : mimic);
            use(m, joint, S::inspect_pair, {single_next ? mimic : fox, seer});
            m.until("day_speech", "", 1);
            check(m.self(seer).at("knowledge").back().at("faction") == GOOD_FACTION && m.self(joint).at("knowledge").back().at("contains_wolf") == false && m.self(mimic).at("faction") == WOLF_FACTION, "copying a fox changed the inspection report or the mimic's true faction");
            check(m.alive(mimic) && !m.alive(fox), "inspection on the copy night should kill only the original fox");
            m.until("night_actions", "seer", 2);
            if (single_next)
                m.use(seer, S::inspect_alignment, mimic);
            else
                use(m, joint, S::inspect_pair, {mimic, seer});
            m.until("day_speech", "", 2);
            check(!m.alive(mimic), "inspection missed the mimic after it acquired fox survival");
        }
    }
    void fox_disruption() {
        Match m(deck({R::wolf_witch, R::raven_claw_wolf, R::fox, R::villager, R::villager, R::villager}));
        const auto witch = m.who("wolf_witch"), raven = m.who("raven_claw_wolf"), victim = m.who("villager");
        m.until("night_actions", "fear", 2);
        m.use(m.who("fox"), S::disrupt_wolves, witch);
        m.until("night_actions", "wolves", 2);
        const auto protected_seat = m.who("villager", 1);
        check(offered(m, raven, "wolf_attack") && offered(m, witch, "wolf_attack"), "disruption suppressed the ballot");
        m.use(raven, S::wolf_attack, protected_seat);
        m.use(witch, S::wolf_attack, protected_seat);
        m.until("night_actions", "extra_attack", 2);
        check(offered(m, raven, "awakened_attack"), "fox blocked personal attack");
        m.use(raven, S::awakened_attack, victim);
        m.until("night_actions", "seer", 2);
        check(offered(m, witch, "wolf_witch_inspection"), "fox blocked wolf witch inspection");
        m.use(witch, S::wolf_witch_inspection, victim);
        m.until("day_speech", "", 2);
        check(!m.alive(victim) && m.self(witch).at("knowledge").back().at("role") == "villager", "personal abilities failed at settlement");
        check(m.alive(protected_seat), "disrupted team attack dealt damage");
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
                const auto reports = m.self(witch).at("knowledge");
                check(reports.size() == 3 && reports[1].at("skill") == "cooperative_poison" && reports[1].at("targets") == Json::array({knight}) && reports[1].at("helpers") == Json::array({helper}) && reports.back().at("kind") == "cooperative_poison_result" && reports.back().at("approved") == approved && reports.back().at("target") == knight, "cooperative poison choice or approval was lost");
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
            check(m.alive(knight) == (attack == S::inspect_alignment) && m.alive(witch) && m.alive(maiden) && m.alive(seer) && skill(m, knight, "retaliate").at("remaining") == 1, "night suppression must disable immunity and preserve the retaliation charge");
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
    void derived_capabilities() {
        {
            auto def = deck({R::awakened_lonely_maiden, R::wolf_beauty, R::villager, R::villager});
            TestCatalog inheritance;
            inheritance.role(R::wolf_beauty).initial_skills = {S::charm};
            derive_windows(def.game_template);
            Match valid(def);
            for (const auto required : {S::self_destruct, S::wolf_attack}) {
                auto incomplete = def;
                TestCatalog scenario;
                scenario.skill(required).apply = nullptr;
                CommandError error{};
                check(!Game::create(incomplete, valid.seats, 1, 7890, valid.now, error) && error == CommandError::invalid_template, "missing inherited wolf ability accepted");
            }
            std::erase(def.game_template.rules.night_windows, NightStep::wolves);
            check(validate_definition(def) == CommandError::invalid_template, "missing inherited team knife window accepted");
        }
        for (auto [role, required] : {std::pair{R::miracle_merchant, S::protect}, {R::day_scholar, S::awakened_attack}, {R::awakened_hidden_wolf, S::awakened_attack}, {R::awakened_wolf_king, S::shoot}}) {
            auto def = deck({role, R::werewolf, R::werewolf, R::villager, R::villager, R::villager});
            TestCatalog scenario;
            // Only native and explicitly producible capabilities are available to this deck.
            std::set<S> available{required};
            for (const auto& card : def.game_template.deck)
                for (auto id : role_definition(card.role_id).initial_skills)
                    available.insert(id);
            if (role == R::miracle_merchant) available.insert({S::inspect_alignment, S::poison});
            for (const auto& skill : builtin_skills()) {
                const auto id = skill_by_key(skill.key).value();
                if (!available.contains(id)) scenario.skill(id).apply = nullptr;
            }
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
            scenario.skill(required).apply = nullptr;
            CommandError error{};
            check(!Game::create(def, valid.seats, 1, 7890, valid.now, error) && error == CommandError::invalid_template, "incomplete skill set accepted");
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
        const auto submitted = repair.self(maiden).at("knowledge");
        repair.remove(departed);
        check(repair.self(maiden).at("submitted").front().at("targets") == Json::array({selected}), "hidden departure cleared original choice");
        repair.tick();
        check(repair.self(maiden).at("idol") == selected && skill(repair, maiden, "choose_idol").at("previous_targets") == Json::array({selected}), "mandatory fallback exposed replacement seat");
        check(repair.self(maiden).at("knowledge") == submitted, "hidden idol replacement added a second choice");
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
            const auto reports = m.inspections(actor);
            check(reports.size() == 2 && reports[0].at("target") == selected && reports[1].at("target") == wolf, "lost a report on a previously hit player");
            for (const auto& report : reports)
                check(actor == seer ? report.at("faction") == WOLF_FACTION : report.at("role") == "werewolf", "inspection used the wrong identity");
        }
        m.until("day_speech", "", 2);
        check(!m.alive(wolf) && m.alive(selected), "consecutive dreams on the same actual player did not trigger dream damage");
    }
    void swapped_guard_and_helpers() {
        auto definition = deck({R::magician, R::guard, R::miracle_merchant, R::awakened_witch, R::werewolf, R::villager, R::villager, R::villager});
        TestCatalog scenario;
        auto& poison_limits = scenario.skill(S::cooperative_poison);
        poison_limits.once_per_target = true;
        Match m(std::move(definition));
        const auto guard = m.who("guard"), witch = m.who("awakened_witch"), wolf = m.who("werewolf");
        const auto magician = m.who("magician"), merchant = m.who("miracle_merchant");
        const auto selected = m.who("villager"), hit = m.who("villager", 1), poison_target = m.who("villager", 2);
        use(m, magician, S::exchange_targets, {selected, hit});
        m.until("night_actions", "grant");
        m.act(m.who("miracle_merchant"), UseSkill{{}, S::grant_skill, targets({guard}), S::protect});
        const auto gift = m.self(merchant).at("knowledge").back();
        check(gift.at("targets") == Json::array({guard}) && gift.at("selected_skill") == "protect", "gift lost its original recipient or selected skill");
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
        const auto declined = m.self(hit).at("knowledge").back();
        check(declined.at("choice") == "reject" && declined.at("helpers") == Json::array({hit}) && m.self(selected).at("knowledge").empty(), "helper history disclosed the original invitation");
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
        check(m.self(witch).at("knowledge").back().at("target") == poison_target, "poison report disclosed the swapped victim");
        check(m.self(hit).at("knowledge").back().at("target") == merchant, "helper report disclosed the caster's original selection");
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
        const auto borrowed = m.reports(maid, "skill_acquired");
        check(borrowed.size() == 1 && borrowed.front().at("duration") == "night" && borrowed.front().at("source") == Json{{"origin", "borrowed"}, {"seat", owner}} && borrowed.front().at("skill_instance_id") == std::to_string(*loan.instance_id), "wrong borrower receipt or source");
        m.act(maid, loan);
        m.close_action_window();
        check(skill(m, maid, "inspect_role").at("used_targets") == Json::array({other}), "missing borrowed selection");
        check(m.self(owner).at("knowledge").size() == 2 && skill(m, owner, "inspect_role").at("previous_targets") == Json::array({original}), "lender saw the active borrower's selection or report");
        m.until("night_actions", "seer", 3);
        const auto stale = m.game->process_command({1, m.game->window(), m.seats.at(maid), ++m.seq, m.now, loan});
        check(stale.error == CommandError::skill_unavailable, "expired loan wire ID still accepted");
        check(m.reports(maid, "skill_acquired") == borrowed && m.reports(owner, "skill_acquired").empty(), "expired loan history lost or leaked");
        const auto foreign = m.game->process_command({1, m.game->window(), m.seats.at(owner), ++m.seq, m.now, loan});
        check(foreign.error == CommandError::skill_unavailable, "another owner's loan wire ID accepted");
        check(skill(m, owner, "inspect_role") == own_skill, "returning loan overwrote private history");
        check_blocked_selection(m, owner, S::inspect_role, "inspect_role", original);
        m.use(owner, S::inspect_role, other);
        m.close_action_window();
        check(m.self(owner).at("knowledge").size() == 4 && skill(m, owner, "inspect_role").at("used_targets") == Json::array({original, other}), "borrower's selection blocked the owner");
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
            check(m.inspections(witch).empty() == changed, "inspection failed to check resolved faction");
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
            for (unsigned i = 0; i < 2; ++i)
                m.remove(m.who("werewolf", i));
            for (unsigned i = 1; i < 4; ++i)
                m.remove(m.who("villager", i));
            m.use(m.who("day_scholar"), S::amplify, wolf);
            m.until("night_actions", "wolves");
            m.use(wolf, S::wolf_attack, wolf);
            m.until("night_actions", "extra_attack");
            m.use(wolf, S::awakened_attack, villager);
            m.until("finished");
            const auto deaths = m.events("death");
            check(deaths.at(deaths.size() - 2).at("seat") == wolf && deaths.back().at("seat") == villager && m.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}), "personal knife preempted the decisive team knife");
            return;
        }
        throw std::runtime_error("no deal put the extra-attack target before the team target");
    }
    void night_modifiers() {
        for (const bool mentor_amplifies : {false, true}) {
            Match match(TemplateId::time_wave);
            const auto mentor = match.who("night_mentor"), wolf = match.who("werewolf"), victim = match.who("villager");
            match.until("night_actions", "modifiers", 2);
            match.use(match.who("day_scholar"), S::weaken, mentor);
            if (mentor_amplifies)
                match.use(mentor, S::amplify, wolf);
            else
                match.act(mentor, PassAction{});

            match.until("night_actions", "guard", 2);
            match.tick();
            // A conflict cancels both marks. The ballot remains open even if weakening succeeds.
            match.use(wolf, S::wolf_attack, victim);
            match.close_action_window();
            check(match.room().value("night_step", "") == "seer", "weakening or a modifier conflict opened a personal knife");
            match.until("day_speech", "", 2);
            check(match.alive(mentor) == !mentor_amplifies, "the mentor must die only when both modifiers target wolves");
            check(match.alive(victim) == !mentor_amplifies, "only a cancelled weakening may leave the team knife available");
        }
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
        check(m.alive(v) && !m.alive(w) && m.inspections(seer).size() == 2, "hunt or amplified inspection");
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
    void anonymous_merchant_receipts() {
        Match m(deck({R::magician, R::villager, R::villager, R::werewolf, R::miracle_merchant, R::miracle_merchant, R::miracle_merchant, R::miracle_merchant, R::miracle_merchant}));
        const auto original = m.who("villager"), recipient = m.who("villager", 1), wolf = m.who("werewolf");
        m.until("night_actions", "exchange");
        use(m, m.who("magician"), S::exchange_targets, {original, recipient});
        m.until("night_actions", "grant");
        const auto window = std::to_string(m.game->window());
        const std::array gifts{S::inspect_alignment, S::protect, S::poison, S::poison};
        for (unsigned i = 0; i < gifts.size(); ++i)
            m.act(m.who("miracle_merchant", i), UseSkill{{}, S::grant_skill, targets({original}), gifts[i]});
        const auto unlucky = m.who("miracle_merchant", 4);
        m.act(unlucky, UseSkill{{}, S::grant_skill, targets({wolf}), S::protect});
        m.until("night_actions", "guard");

        const Json anonymous{{"origin", "granted"}};
        const auto hand = m.self(recipient);
        const auto& receipts = hand.at("knowledge");
        check(receipts.size() == gifts.size() && hand.at("skills").size() == gifts.size(), "missing or duplicated merchant gift");
        std::set<std::string> ids;
        std::multiset<std::string> names;
        for (const auto& instance : hand.at("skills")) {
            const auto& id = instance.at("skill_instance_id");
            const Json expected{{"kind", "skill_received"}, {"skill", instance.at("skill")}, {"skill_instance_id", id}, {"window_id", window}, {"day", 0}, {"night", 1}};
            check(std::ranges::count(receipts, expected) == 1 && instance.at("source") == anonymous, "receipt or held skill exposed its merchant");
            ids.insert(id.get<std::string>());
            names.insert(instance.at("skill").get<std::string>());
        }
        check(ids.size() == gifts.size() && names == std::multiset<std::string>{"inspect_alignment", "protect", "poison", "poison"}, "merchant gift identities changed");
        unsigned delivered = 0;
        for (const auto& event : m.game->pending_events()) {
            const auto body = Projection::encode(event);
            if (body.value("kind", "") != "skill_received") continue;
            const auto* learned = std::get_if<game_logic::Learned>(&event);
            check(learned && learned->owner == m.seats.at(recipient), "receipt entered another player's or the public stream");
            ++delivered;
        }
        check(delivered == gifts.size(), "incorrect number of private receipt events");
        for (const auto& [seat, player_id] : m.seats) {
            if (seat == recipient) continue;
            const auto other = m.self(seat).at("knowledge");
            check(std::ranges::none_of(other, [](const Json& k) { return k.value("kind", "") == "skill_received"; }), "receipt leaked in a private snapshot");
        }

        m.until("night_actions", "witch");
        const auto actions = m.self(recipient).at("actions");
        unsigned poisons = 0;
        for (const auto& action : actions) {
            if (action.value("skill", "") != "poison") continue;
            check(action.at("source") == anonymous && ids.contains(action.at("skill_instance_id").get<std::string>()), "gift action exposed its merchant");
            UseSkill use_poison;
            use_poison.instance_id = std::stoull(action.at("skill_instance_id").get<std::string>());
            use_poison.targets = targets({m.who("miracle_merchant", poisons++)});
            m.act(recipient, use_poison);
            if (poisons == 1) check(m.self(recipient).at("submitted").front().at("source") == anonymous, "submitted gift exposed its merchant");
        }
        m.until("day_speech");
        const auto recovered = m.self(recipient);
        check(poisons == 2 && !m.alive(unlucky), "independent gifts or backlash did not resolve");
        const auto& history = recovered.at("knowledge");
        check(history.size() == receipts.size() + 2 && std::equal(receipts.begin(), receipts.end(), history.begin()), "spent gift receipts missing from recovered history");
        for (const auto& report : history)
            if (report.at("kind") == "skill_choice") check(report.at("source") == anonymous, "skill-use history exposed its merchant");
    }
    void feast_and_gifts() {
        {
            Match m(deck({R::sun_devouring_maid, R::sun_devouring_maid, R::witch, R::werewolf, R::villager, R::villager}));
            const auto first = m.who("sun_devouring_maid"), second = m.who("sun_devouring_maid", 1), witch = m.who("witch");
            m.until("night_actions", "devour", 2);
            m.use(second, S::devour_skill, witch);
            m.use(first, S::devour_skill, witch);
            m.until("night_actions", "witch", 2);
            check(offered(m, first, "poison") && !offered(m, second, "poison"), "contested loan granted to the wrong maid");
            check(skill(m, second, "devour_skill").at("previous_targets") == Json::array({witch}), "failed loan lost its private selection");
            m.until("night_actions", "devour", 3);
            check_blocked_selection(m, first, S::devour_skill, "devour_skill", witch);
            m.use(second, S::devour_skill, witch);
            m.until("night_actions", "witch", 3);
            check(offered(m, second, "poison"), "contested loan consumed the losing maid's target");
        }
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
        check(ids.size() == 3 && m.inspections(seer).size() == 3, "same-name gifts overwrote an instance");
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
        const auto offers = m.self(seer).at("actions");
        auto expected = m.self(seer).at("knowledge");
        for (const auto& offer : offers)
            if (offer.at("action") == "decision")
                expected.push_back(Json{{"kind", "decision_choice"}, {"phase", "collaboration"}, {"choice", "accept"}, {"targets", Json::array()}, {"window_id", std::to_string(m.game->window())}, {"day", 0}, {"night", 1}, {"decision_id", offer.at("decision_id")}, {"target", offer.at("target")}, {"helpers", offer.at("helpers")}});
        m.accept(seer);
        m.accept(seer);
        m.until("day_speech");
        check(!m.alive(v) && !m.alive(v2) && skill(m, a, "cooperative_poison")["remaining"] == 2 && skill(m, b, "cooperative_poison")["remaining"] == 2, "collaborations interfered");
        check(m.self(seer).at("knowledge") == expected, "overlapping proposals lost a response or disclosed hidden information");
        const auto report = m.inspections(seer).back();
        check(report.at("target") == w && skill(m, seer, "inspect_alignment").at("previous_targets") == Json::array({w}) && report.at("faction") == GOOD_FACTION, "reflection did not return inspection");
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
        check(m.events("bear_result") == Json::array({Json{{"event", "bear_result"}, {"day", 1}, {"night", 1}, {"roared", expected}}}), "bear result split the group or revealed a seat");
        m.until("night_actions", "fear", 2);
        m.use(fox, S::disrupt_wolves, beauty);
        check(m.room().value("night_step", "") == "wolves", "disrupted charm window remained open or pack ballot vanished");
        check(!offered(m, beauty, "charm"), "fox failed to block beauty");
        m.use(wolf, S::wolf_attack, fox);
        m.until("day_speech");
        check(m.alive(fox), "fox failed to block team damage");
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
        while (m.game->phase() == Phase::day_speech)
            m.tick();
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
        check(loan.alive(maid) && loan.alive(victim) && skill(loan, fool, "secret_body").at("remaining") == 0 && skill(loan, fool, "awakened_exile_immunity").at("remaining") == 0, "returned shield lost its effect or charged the wrong owner");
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
            check(table.events("bear_result").empty(), "unsettled bear result was announced");
            if (rescue)
                table.accept(rescuer, targets({charmer}));
            else
                table.tick();
            const auto announced = table.events("death");
            check(announced.size() == (rescue ? 2 : 3) && announced.front().at("seat") == attacker && announced.back().at("seat") == target, "delayed explosion reordered or duplicated a death");
            check(table.alive(charmer) == rescue && table.room().at("bear_roared") == rescue, "deferred roar did not distinguish the night follow from the daytime explosion");
            check(table.events("bear_result").size() == 1 && table.events("bear_result").front().at("roared") == rescue, "deferred bear result differs from snapshot");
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
        const auto roars = m.events("bear_result");
        check(roars.size() == 2 && roars.front().at("roared") == true && roars.back().at("day") == 2 && roars.back().at("roared") == false, "bear history lost a silent dawn");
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
        for (const bool rescue : {false, true}) {
            for (const auto& [poisoned, leave_after_follow] : {std::pair{false, false}, std::pair{true, false}, std::pair{true, true}}) {
                Match day(deck({R::scent_phantom, R::scent_phantom, R::knight, R::alchemist, R::awakened_lonely_maiden, R::wolf_king, R::witch, R::villager}));
                const auto heir = day.who("awakened_lonely_maiden"), king = day.who("wolf_king"), knight = day.who("knight");
                const auto rescuer = day.who("alchemist");
                day.until("night_actions", "idol");
                day.use(heir, S::choose_idol, king);
                day.until("night_actions", "bindings");
                use(day, day.who("scent_phantom"), S::bind_fates, {knight, heir});
                const auto follower = day.who("villager");
                use(day, day.who("scent_phantom", 1), S::bind_fates, {heir, follower});
                day.until("night_actions", "wolves");
                day.use(king, S::wolf_attack, king);
                if (poisoned) {
                    day.until("night_actions", "witch");
                    day.use(day.who("witch"), S::poison, heir);
                }
                day.until("day_speech");
                const auto interrupted = poisoned ? follower : heir;
                while (day.game->phase() == Phase::day_speech && day.room().at("speaker") != interrupted)
                    day.tick();
                day.use(knight, S::duel, follower);
                check(day.game->process_chat({1, day.game->window(), day.seats.at(follower), ++day.seq, day.now, "hello"}).error != CommandError::none && day.game->process_command({1, day.game->window(), day.seats.at(follower), ++day.seq, day.now, EndSpeech{}}).error != CommandError::none, "second fate follower could resume speaking after the missed duel");
                const auto deaths = day.events("death");
                check(deaths.size() == 3 && deaths.front().at("seat") == knight && deaths.at(1).at("seat") == heir && !day.alive(heir) && day.alive(king) && day.room()["speaker"] != heir, "public follow waited for the idol's rescue");
                check(!day.alive(follower) && deaths.back().at("seat") == follower && day.self(follower).at("actions").empty(), "second public fate link waited for dawn");
                check(day.self(heir).at("actions").empty() && day.self(heir).at("faction") == GOOD_FACTION && day.game->process_chat({1, day.game->window(), day.seats.at(heir), ++day.seq, day.now, "hello"}).error != CommandError::none, "unsettled heir could act or learned the idol's fate early");
                if (leave_after_follow) day.remove(heir);
                day.until("alchemy");
                if (rescue)
                    day.accept(rescuer, targets({king}));
                else
                    reject(day, rescuer);
                check(day.events("death").size() == (rescue ? 3u : 4u) && day.alive(king) == rescue && !day.alive(heir) && !day.alive(follower) && day.self(heir).at("faction") == (rescue ? GOOD_FACTION : WOLF_FACTION), "dawn duplicated the follow or settled inheritance out of order");
                bool spoke = false;
                while (day.game->phase() == Phase::death_skill || day.game->phase() == Phase::last_words) {
                    check(day.room()["speaker"] != follower, "daytime fate follower received last words");
                    if (day.game->phase() == Phase::last_words && day.room().at("speaker") == heir) spoke = true;
                    day.tick();
                }
                check(spoke == (poisoned && !leave_after_follow), "the public follow displaced the heir's earlier night cause");
            }
        }
        Match m(deck({R::scent_phantom, R::knight, R::alchemist, R::werewolf, R::villager, R::villager, R::villager}));
        const auto knight = m.who("knight"), wolf = m.who("werewolf"), victim = m.who("villager");
        m.until("night_actions", "bindings");
        use(m, m.who("scent_phantom"), S::bind_fates, {knight, wolf});
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, victim);
        m.until("day_speech");
        // Interrupt the wolf's turn so resuming must also skip the newly eliminated speaker.
        while (m.room().at("speaker") != wolf)
            m.tick();
        m.use(knight, S::duel, victim);
        const auto deaths = m.events("death");
        check(deaths.size() == 2 && deaths.front().at("seat") == knight && deaths.back().at("seat") == wolf && m.room().at("speaker") != wolf && m.alive(victim), "duel resumed before settling the public fate link");
        auto result = m.game->process_command({1, m.game->window(), m.seats.at(wolf), ++m.seq, m.now, UseSkill{{}, S::self_destruct, {}}});
        check(result.error != CommandError::none, "bound wolf could interrupt the day after following the knight");
        m.until("alchemy");
        m.accept(m.who("alchemist"), targets({victim}));
        check(m.alive(victim) && m.game->phase() == Phase::last_words && m.room().at("speaker") == knight, "duel lost rescue or the knight's last words");
    }
    void duel_with_bound_dream_weaver() {
        for (const bool poisoned : {false, true}) {
            Match m(deck({R::scent_phantom, R::scent_phantom, R::werewolf, R::knight, R::alchemist, R::dream_weaver, R::witch, R::villager, R::seer}));
            const auto knight = m.who("knight"), weaver = m.who("dream_weaver"), follower = m.who("villager"), sleeper = m.who("seer");
            const auto witch = m.who("witch");
            m.until("night_actions", "dream");
            m.use(weaver, S::dream, sleeper);
            m.until("night_actions", "bindings");
            use(m, m.who("scent_phantom"), S::bind_fates, {knight, weaver});
            use(m, m.who("scent_phantom", 1), S::bind_fates, {weaver, follower});
            m.until("night_actions", "wolves", 1);
            m.use(m.who("werewolf"), S::wolf_attack, witch);
            if (poisoned) {
                m.until("night_actions", "witch");
                m.use(witch, S::poison, weaver);
            }
            m.until("day_speech", "", 1);
            m.use(knight, S::duel, sleeper);
            const auto order = m.room().at("speech").at("order");
            check(std::ranges::find(order, Json(follower)) == order.end() && !m.alive(follower) && m.alive(sleeper), "resumed speech did not distinguish the public fate chain from the pending dream");
            while (m.game->phase() == Phase::day_speech) {
                check(m.room().at("speaker") != follower, "fate follower got a turn before alchemy");
                m.tick();
            }
            check(m.game->phase() == Phase::alchemy && m.events("death").size() == 3, "duel exposed the pending night cause");
            m.accept(m.who("alchemist"), targets({witch}));
            check(m.alive(witch) && m.alive(sleeper) == !poisoned && m.events("death").size() == (poisoned ? 4u : 3u), "dawn lost the night dream or repeated the daytime fate chain");
        }
    }
    void explosion_with_bound_alchemist() {
        Match m(deck({R::scent_phantom, R::werewolf, R::alchemist, R::villager, R::villager, R::villager}));
        const auto wolf = m.who("werewolf"), rescuer = m.who("alchemist");
        m.until("night_actions", "bindings");
        use(m, m.who("scent_phantom"), S::bind_fates, {wolf, rescuer});
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, m.who("villager"));
        m.until("day_speech");
        use(m, wolf, S::self_destruct, {});
        check(!m.alive(rescuer), "the public daytime fate follow was not settled before rescue");
        check(m.game->phase() != Phase::alchemy, "a determined public follow held the rescue window");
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
            check(m.reports(beauty, "skill_triggered").size() == 1 && m.room().at("participants").at(beauty).at("role") == "awakened_wolf_beauty", "night follow did not reveal the holder when the substitute was protected");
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
        check(chain.alive(first) && chain.alive(second) && deaths.size() == 3 && deaths[0].at("seat") == source && deaths[1].at("seat") == last && deaths[2].at("seat") == bound, "chained night replacements lost the follow order");
    }
    void direct_replacement_protection() {
        struct Scenario {
            S attack;
            const char* substitute_role;
            bool guard;
            bool survives;
        };
        for (const auto& scenario : {Scenario{S::wolf_attack, "villager", true, true}, Scenario{S::wolf_attack, "cursed_fox", false, true}, Scenario{S::poison, "villager", true, false}, Scenario{S::awakened_attack, "cursed_fox", true, false}}) {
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
        check(std::ranges::none_of(m.events("knowledge"), [](const auto& e) { return e.contains("faction"); }) && m.self(blocked).at("knowledge").empty() && m.self(observer).at("knowledge").empty(), "gravekeeper report was visible before fear settled");
        m.use(m.who("nightmare"), S::fear, observer);
        const auto report = m.self(observer).at("knowledge");
        check(std::ranges::count_if(m.events("knowledge"), [](const auto& e) { return e.contains("faction"); }) == 1 && m.self(blocked).at("knowledge").empty() && report.size() == 1 && report.front().at("target") == first_exile && report.front().at("faction") == GOOD_FACTION, "fear did not withhold exactly the effective target's report");

        m.until("exile_vote", "", 2);
        m.act(observer, CastVote{second_exile});
        m.close_action_window();
        m.until("night_actions", "wolves", 3);
        const auto recovered = m.self(blocked).at("knowledge");
        check(recovered.size() == 1 && recovered.front().at("target") == second_exile && m.self(observer).at("knowledge").size() == 2, "gravekeeper did not resume with the most recent exile after fear expired");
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
            const auto& events = m.game->pending_events();
            check(std::count_if(events.begin(), events.end(), [&](const auto& e) {auto* d=std::get_if<game_logic::DeathAnnounced>(&e);return d&&d->seat==seat; }) == 1, "cycle announced a duplicate death");
        }
        m.until("day_speech", "", 3);
        check(!m.alive(v), "servant did not die at next dawn");
    }
    void crow_ballots() {
        for (const bool public_ballots : {false, true}) {
            auto definition = deck({R::crow, R::crow, R::order_prince, R::pufferfish, R::werewolf, R::werewolf, R::villager, R::villager});
            definition.game_template.rules.public_ballots = public_ballots;
            definition.game_template.rules.sheriff_enabled = true;
            Match m(std::move(definition));
            const auto a = m.who("crow"), b = m.who("crow", 1), fish = m.who("pufferfish"), rival = m.who("villager"), prince = m.who("order_prince");
            m.until("night_actions", "bindings");
            m.use(a, S::crow_curse, fish);
            m.use(b, S::crow_curse, fish);
            m.until("sheriff_signup");
            m.remove(a);
            m.act(fish, SheriffCandidacy{true});
            m.act(rival, SheriffCandidacy{true});
            m.until("sheriff_vote");
            m.act(b, CastVote{fish});
            m.act(prince, CastVote{rival});
            m.until("tie_vote");
            m.tick();
            m.until("exile_vote");
            check(m.events("crow_votes_added").empty(), "crow affected the sheriff election or runoff");
            m.tick();
            m.accept(prince);
            check(m.events("crow_votes_added").empty(), "voided prince ballot announced the curse");
            m.until("exile_vote");
            m.act(b, CastVote{rival});
            m.act(prince, CastVote{rival});
            m.until("tie_vote");
            m.tick(); // All eligible humans abstain. Only the two ordinary anonymous votes remain.
            const auto bonuses = m.events("crow_votes_added");
            check(bonuses.size() == 2 && !m.alive(fish) && m.game->phase() != Phase::after_vote, "crow stacking, runoff or pufferfish attribution");
            for (unsigned round = 0; round < 2; ++round) {
                const auto& bonus = bonuses.at(round);
                check(bonus == Json{{"event", "crow_votes_added"}, {"window_id", bonus.at("window_id")}, {"round", round}, {"target", fish}, {"extra_votes", 2}}, "crow bonus disclosed source or wrong count");
            }
            check(m.events("ballots").empty() != public_ballots, "ordinary ballots ignored room visibility");
        }
        Match m(deck({R::crow, R::magician, R::werewolf, R::werewolf, R::villager, R::villager, R::seer}));
        const auto crow = m.who("crow"), effective = m.who("villager"), wolf = m.who("werewolf");
        m.until("night_actions", "exchange");
        use(m, m.who("magician"), S::exchange_targets, {crow, effective});
        m.until("night_actions", "bindings");
        m.use(crow, S::crow_curse, crow);
        m.until("exile_vote");
        m.tick();
        check(!m.alive(effective) && m.events("crow_votes_added").back().at("target") == effective, "self curse did not map to the exchanged seat");
        m.until("night_actions", "bindings", 2);
        const auto actions = m.self(crow).at("actions");
        const auto curse = std::ranges::find_if(actions, [](const auto& a) { return a.value("skill", "") == "crow_curse"; });
        check(curse != actions.end() && std::find(curse->at("candidates").begin(), curse->at("candidates").end(), crow) == curse->at("candidates").end(), "consecutive original seat was offered");
        m.use(crow, S::crow_curse, wolf);
        m.until("day_speech", "", 2);
        m.act(m.who("werewolf", 1), UseSkill{{}, S::self_destruct, {}});
        m.until("night_actions", "bindings", 3);
        m.act(crow, PassAction{});
        m.until("exile_vote", "", 3);
        m.tick();
        check(m.alive(wolf) && m.events("crow_votes_added").size() == 1, "skipped exile carried curse into the next day");
        m.until("night_actions", "bindings", 4);
        m.use(crow, S::crow_curse, wolf); // A skipped night breaks the original-seat cooldown.
    }

    void awakened_idol() {
        for (const auto idol_role : {R::werewolf, R::seer, R::hidden_wolf, R::cursed_fox}) {
            auto definition = deck({R::awakened_lonely_maiden, idol_role, R::seer, R::villager, R::villager, R::werewolf});
            definition.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            Match m(std::move(definition));
            const auto maiden = m.who("awakened_lonely_maiden");
            const auto idol = m.who(idol_role == R::werewolf ? "werewolf" : idol_role == R::seer      ? "seer"
                                                                        : idol_role == R::hidden_wolf ? "hidden_wolf"
                                                                                                      : "cursed_fox");
            const auto seer = m.who("seer", idol_role == R::seer);
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, idol);
            m.until("day_speech");
            m.game->set_availability(m.seats.at(idol), Availability::disconnected);
            check(m.self(maiden).at("faction") == GOOD_FACTION && !m.self(maiden).contains("observed_role"), "disconnect triggered inheritance");
            m.remove(idol);
            const auto faction = idol_role == R::cursed_fox ? FOX_FACTION : idol_role == R::seer ? GOOD_FACTION
                                                                                                 : WOLF_FACTION;
            const auto hand = m.self(maiden);
            check(hand.at("faction") == faction && hand.at("observed_role") == m.self(idol).at("dealt_role") && !m.room().at("participants").at(maiden).contains("role"), "incorrect or publicly revealed inheritance");
            if (faction == WOLF_FACTION) {
                const auto teammate = m.who("werewolf", idol_role == R::werewolf);
                check(hand.at("mutual_wolves") == Json::array({teammate}), "inherited wolf did not meet its pack");
                m.until("night_actions", "wolves", 2);
                check(offered(m, maiden, "wolf_attack"), "missing inherited team knife");
            }
            if (faction == FOX_FACTION) {
                m.until("night_actions", "wolves", 2);
                m.use(m.who("werewolf"), S::wolf_attack, maiden);
                m.until("day_speech", "", 2);
                check(m.alive(maiden), "inherited fox died from an ordinary knife");
            }
            const int inspection_night = faction == FOX_FACTION ? 3 : 2;
            m.until("night_actions", "seer", inspection_night);
            m.use(seer, S::inspect_alignment, maiden);
            m.close_action_window();
            check(m.self(seer).at("knowledge").back().at("faction") == faction, "inspection masked inherited allegiance");
            if (faction == FOX_FACTION) {
                m.until("day_speech", "", inspection_night);
                check(!m.alive(maiden), "inherited fox survived inspection");
            }
        }
        for (const bool rescue : {false, true}) {
            Match m(deck({R::awakened_lonely_maiden, R::wolf_king, R::alchemist, R::seer, R::villager, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), king = m.who("wolf_king"), alchemist = m.who("alchemist");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, king);
            m.until("night_actions", "wolves");
            m.use(king, S::wolf_attack, maiden);
            m.until("day_speech");
            m.act(king, UseSkill{{}, S::self_destruct, {}});
            m.until("alchemy");
            check(m.self(maiden).at("faction") == GOOD_FACTION, "unsettled dawn exposed future succession");
            if (rescue)
                m.accept(alchemist, targets({maiden}));
            else
                reject(m, alchemist);
            const auto hand = m.self(maiden);
            check(m.alive(maiden) == rescue && hand.at("faction") == (rescue ? WOLF_FACTION : GOOD_FACTION) && hand.contains("observed_role") == rescue, "succession ignored the rescued or earlier lethal hit");
            check(std::ranges::any_of(hand.at("skills"), [](const auto& s) { return s.at("skill") == "shoot"; }) == rescue, "wrong inherited death gun");
            if (!rescue) {
                check(m.game->status() == GameStatus::finished && hand.at("winning_faction") == hand.at("faction"), "earlier victim won with a different faction");
            }
        }
        {
            Match m(deck({R::awakened_lonely_maiden, R::magician, R::seer, R::werewolf, R::werewolf, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), nominal = m.who("seer"), idol = m.who("werewolf");
            m.until("night_actions", "exchange");
            use(m, m.who("magician"), S::exchange_targets, {nominal, idol});
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, nominal);
            m.until("day_speech");
            m.remove(nominal);
            check(!m.self(maiden).contains("observed_role"), "original seat triggered a swapped idol");
            m.remove(idol);
            check(m.self(maiden).at("faction") == WOLF_FACTION && m.self(maiden).at("copy_source") == nominal, "swapped succession lost its effective or private original seat");
            check(m.reports(maiden, "inheritance").front().at("target") == nominal, "inheritance disclosed the exchanged idol");
        }
        // Last member of an edge dies: inheritance must count before checking that death.
        for (const auto id : {R::werewolf, R::seer, R::cursed_fox}) {
            auto definition = deck({R::awakened_lonely_maiden, R::werewolf, R::seer, R::villager, R::villager, R::cursed_fox});
            definition.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
            Match m(std::move(definition));
            const auto maiden = m.who("awakened_lonely_maiden"), wolf = m.who("werewolf");
            const auto idol = id == R::werewolf ? wolf : id == R::seer ? m.who("seer")
                                                                       : m.who("cursed_fox");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, idol);
            m.until("exile_vote");
            if (id == R::werewolf) {
                m.act(maiden, CastVote{idol});
                m.tick();
                check(m.self(maiden).at("role") == "werewolf" && skill(m, maiden, "self_destruct").is_object(), "exile did not create an ordinary wolf");
            } else
                m.remove(idol);
            check(m.game->status() == GameStatus::running, "last wolf or deity judged before succession");
            const auto inherited = m.reports(maiden, "inheritance");
            check(inherited.size() == 1 && inherited.front().at("target") == idol && inherited.front().at("role") == m.self(maiden).at("role") && inherited.front().at("faction") == m.self(maiden).at("faction"), "incorrect resulting identity in succession");
            check(m.inspections(maiden).empty() == (id == R::werewolf), "exile disclosed the idol or non-exile lost the inspection");
            if (id == R::cursed_fox) {
                m.remove(wolf);
                const auto result = Projection::outcome(*m.game);
                check(result.at("winning_players") == Json::array({std::to_string(m.seats.at(maiden))}), "living fox successor did not intercept");
            }
        }
        for (bool maiden_first : {false, true}) {
            Match m(deck({R::awakened_lonely_maiden, R::werewolf, R::werewolf, R::villager, R::seer, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden");
            // Bulk departures are registered in seat order.
            const auto target = maiden_first ? std::max(m.who("werewolf"), m.who("werewolf", 1)) : std::min(m.who("werewolf"), m.who("werewolf", 1));
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, target);
            m.until("day_speech");
            m.game->remove_members(std::array{m.seats.at(maiden), m.seats.at(target)}, m.now);
            check(m.self(maiden).at("faction") == (maiden < target ? GOOD_FACTION : WOLF_FACTION), "dead maiden inherited out of order");
        }
        for (const auto role : {R::fool, R::white_cat}) {
            Match m(deck({R::awakened_lonely_maiden, role, R::werewolf, R::villager, R::seer, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), idol = m.who(role == R::fool ? "fool" : "white_cat");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, idol);
            m.until("exile_vote");
            m.act(maiden, CastVote{idol});
            m.until("day_speech", "", 2);
            check(m.alive(idol) && !m.self(maiden).contains("observed_role"), "prevented exile triggered inheritance");
            if (role == R::white_cat) {
                m.until("day_speech", "", 3);
                check(!m.alive(idol) && m.self(maiden).at("observed_role") == "white_cat" && m.self(maiden).at("faction") == GOOD_FACTION, "delayed death treated as exile");
            }
        }
        for (const bool maiden_copies : {false, true}) {
            Match m(deck({R::awakened_lonely_maiden, R::awakened_hidden_wolf, R::awakened_hidden_wolf, R::werewolf, R::villager, R::seer, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), hidden = m.who("awakened_hidden_wolf"), target = m.who("awakened_hidden_wolf", 1);
            const auto actor = maiden_copies ? maiden : hidden;
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, hidden);
            m.until("night_actions", "copy");
            if (maiden_copies) m.remove(hidden);
            if (maiden_copies) check(!offered(m, maiden, "copy_skill"), "inherited active skill opened in its acquisition window");
            const int first_night = maiden_copies ? 2 : 1;
            for (int night = first_night; night < first_night + 3; ++night) {
                m.until("night_actions", "copy", night);
                const auto actions = m.self(actor).at("actions");
                const auto offer = std::find_if(actions.begin(), actions.end(), [](const auto& a) { return a.value("skill", "") == "copy_skill"; });
                check(offer != actions.end(), "new mimic instance unavailable");
                UseSkill copy{{}, S::copy_skill, SeatTargets{{night == first_night + 2 ? m.who("seer") : target}, 1}};
                copy.instance_id = std::stoull(offer->at("skill_instance_id").get<std::string>());
                m.act(actor, copy);
                m.until("day_speech", "", night);
            }
            check(m.self(actor).at("faction") == WOLF_FACTION && skill(m, actor, "inspect_alignment").is_object(), "repeat mimic changed allegiance or lost skills");
        }
    }

    void idol_substitute() {
        for (const bool rescue : {false, true}) {
            Match m(deck({R::awakened_lonely_maiden, R::awakened_wolf_beauty, R::awakened_wolf_beauty, R::wolf_king, R::alchemist, R::villager, R::villager, R::seer}));
            const auto maiden = m.who("awakened_lonely_maiden"), beauty = m.who("awakened_wolf_beauty"), second_beauty = m.who("awakened_wolf_beauty", 1), king = m.who("wolf_king");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, king);
            m.until("night_actions", "bindings");
            m.use(beauty, S::awakened_charm, second_beauty);
            m.use(second_beauty, S::awakened_charm, maiden);
            m.until("night_actions", "wolves");
            m.use(king, S::wolf_attack, beauty);
            m.until("day_speech");
            m.act(king, UseSkill{{}, S::self_destruct, {}});
            m.until("alchemy");
            check(m.self(maiden).at("faction") == GOOD_FACTION && !m.self(maiden).contains("observed_role"), "substitute inherited before the rescue decision");
            const auto alchemist = m.who("alchemist");
            if (rescue)
                m.accept(alchemist, targets({beauty}));
            else
                reject(m, alchemist);
            const auto hand = m.self(maiden);
            check(m.alive(beauty) && m.alive(second_beauty) && m.alive(maiden) == rescue && hand.at("faction") == (rescue ? WOLF_FACTION : GOOD_FACTION), "substitute inherited out of death order");
            check(std::ranges::any_of(hand.at("skills"), [](const auto& s) { return s.at("skill") == "shoot"; }) == rescue, "substitute received the wrong death skill");
        }
    }

    void idol_duel() {
        Match m(deck({R::awakened_lonely_maiden, R::awakened_hidden_wolf, R::knight, R::werewolf, R::villager, R::villager, R::seer}));
        const auto maiden = m.who("awakened_lonely_maiden"), idol = m.who("awakened_hidden_wolf");
        m.until("night_actions", "idol");
        m.use(maiden, S::choose_idol, idol);
        m.until("night_actions", "copy");
        m.use(idol, S::copy_skill, m.who("knight"));
        m.until("day_speech");
        m.use(idol, S::duel, maiden);
        check(!m.alive(idol) && m.alive(maiden) && m.self(maiden).at("faction") == WOLF_FACTION, "duel or subsequent inheritance chose the wrong player");
        m.until("last_words");
        m.tick();
        check(m.game->phase() == Phase::day_speech && m.room().at("day") == 1, "duel against a good target skipped the remaining speeches");
        m.until("exile_vote", "", 1);
    }

    void idol_skill_window() {
        {
            Match m(deck({R::awakened_lonely_maiden, R::dark_knight, R::seer, R::witch, R::werewolf, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), idol = m.who("dark_knight"), seer = m.who("seer"), witch = m.who("witch");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, idol);
            m.until("night_actions", "seer");
            m.remove(idol);
            m.use(seer, S::inspect_alignment, maiden);
            m.until("night_actions", "witch");
            check(skill(m, maiden, "retaliate").at("remaining") == 1, "new retaliation was spent in its acquisition window");
            m.use(witch, S::poison, maiden);
            m.until("day_speech");
            check(m.alive(seer) && m.alive(maiden) && !m.alive(witch), "retaliation did not first trigger in the following legal window");
        }
        {
            Match m(deck({R::awakened_lonely_maiden, R::werewolf, R::alchemist, R::seer, R::villager, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), wolf = m.who("werewolf"), alchemist = m.who("alchemist");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, wolf);
            m.until("night_actions", "mist");
            use(m, alchemist, S::alchemical_mist, {m.who("seer"), m.who("villager"), m.who("villager", 1)});
            m.until("night_actions", "wolves");
            m.remove(wolf);
            m.until("day_speech");
            check(m.self(alchemist).at("team_attack_target").is_null(), "mist used a newly inherited team knife");
            m.until("night_actions", "wolves", 2);
            m.use(maiden, S::wolf_attack, m.who("seer"));
            m.until("day_speech", "", 2);
            check(m.self(alchemist).at("team_attack_target") == m.who("seer"), "inherited team knife unavailable on the next night");
        }
        {
            Match m(deck({R::awakened_lonely_maiden, R::werewolf, R::alchemist, R::seer, R::villager, R::villager}));
            const auto maiden = m.who("awakened_lonely_maiden"), alchemist = m.who("alchemist"), victim = m.who("villager");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, alchemist);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, victim);
            m.until("day_speech");
            // Inherit during the last speech. The very next window must offer the new rescue.
            check(m.reports(maiden, "alchemy_wound").empty(), "heir saw the wound before acquiring the snake");
            while (!m.room().at("speech").at("next").is_null())
                m.tick();
            m.remove(alchemist);
            m.until("alchemy");
            const auto wounds = m.reports(maiden, "alchemy_wound");
            check(wounds.size() == 1 && wounds.front().at("target") == victim, "late alchemist missed the first visible knife");
            m.accept(maiden, targets({victim}));
            check(m.alive(victim) && m.game->phase() == Phase::exile_vote, "new rescue missed its first legal decision window");
        }
    }

    void idol_departure() {
        for (const bool rescue : {false, true}) {
            Match m(deck({R::awakened_lonely_maiden, R::awakened_lonely_maiden, R::wolf_king, R::werewolf, R::alchemist, R::villager, R::seer}));
            const auto maiden = m.who("awakened_lonely_maiden"), heir = m.who("awakened_lonely_maiden", 1), king = m.who("wolf_king"), alchemist = m.who("alchemist");
            m.until("night_actions", "idol");
            m.use(maiden, S::choose_idol, king);
            m.use(heir, S::choose_idol, maiden);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, king);
            m.until("day_speech");
            m.remove(maiden);
            const auto deaths = m.events("death");
            check(!m.alive(maiden) && deaths.size() == 1 && deaths.front().at("seat") == maiden, "permanent departure did not immediately announce exactly one death");
            check(!m.self(heir).contains("observed_role"), "departure disclosed the unresolved allegiance to the next heir");
            m.until("alchemy");
            if (rescue)
                m.accept(alchemist, targets({king}));
            else
                reject(m, alchemist);
            const auto faction = rescue ? GOOD_FACTION : WOLF_FACTION;
            check(m.self(maiden).at("faction") == faction && m.self(heir).at("faction") == faction, "departure did not preserve allegiance at its death order");
            check(m.alive(king) == rescue && !m.alive(maiden) && m.events("death").size() == (rescue ? 1u : 2u), "dawn duplicated or lost a public death");
            m.until("exile_vote", "", 1);
            m.remove(m.who("werewolf"));
            m.remove(rescue ? king : heir);
            const auto winners = Projection::outcome(*m.game).at("winning_players");
            const bool maiden_won = std::find(winners.begin(), winners.end(), std::to_string(m.seats.at(maiden))) != winners.end();
            check(m.self(maiden).at("winning_faction") == faction && maiden_won == rescue, "final verdict disagreed with the departed maiden's allegiance");
        }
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
        TestCatalog monitor;
        for (const auto& skill : builtin_skills()) {
            const auto id = skill_by_key(skill.key).value();
            monitor.replace(id) = [id](SkillContext& context) {
                auto result = TestCatalog::original(context);
                if (result != SkillResult::failed && result != SkillResult::ineffective) dispatched.insert(id);
                return result;
            };
        }
        if (argc == 2 && std::string_view(argv[1]) == "matrix")
            matrix();
        else if (argc == 2 && std::string_view(argv[1]) == "borrowed_selection_history")
            borrowed_inspection_history();
        else if (argc == 2 && std::string_view(argv[1]) == "idol_substitute")
            idol_substitute();
        else if (argc == 2 && std::string_view(argv[1]) == "idol_duel")
            idol_duel();
        else if (argc == 2 && std::string_view(argv[1]) == "idol_skill_window")
            idol_skill_window();
        else if (argc == 2 && std::string_view(argv[1]) == "idol_departure")
            idol_departure();
        else {
            awakened_dispatch();
            exchanges();
            exchange_lifetime();
            first_night_rules();
            wolf_attack_eligibility();
            copied_and_granted_knives();
            night_attack_victory_order();
            suppression_at_dawn();
            duel_with_bound_player();
            duel_with_bound_dream_weaver();
            explosion_with_bound_alchemist();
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
            crow_ballots();
            awakened_idol();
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
            derived_capabilities();
            reflection_visibility();
            swapped_inspection_history();
            swapped_guard_and_helpers();
            hidden_night_conditions();
            night_modifiers();
            anonymous_merchant_receipts();
            feast_and_gifts();
            reflection_and_collaboration();
            animal_powers();
            for (const auto& entry : builtin_skills())
                if (!dispatched.contains(skill_by_key(entry.key).value())) throw std::runtime_error("missing successful dispatch: " + std::string(entry.key));
            std::printf("%zu skills dispatched and their interaction scenarios passed\n", dispatched.size());
        }
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
