#include "rule_match.hpp"

namespace {
    using namespace rule_test;

    void night_follow_before_departure() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::wolf_beauty, 1}, {RoleId::werewolf, 1}, {RoleId::villager, 1}, {RoleId::witch, 1}, {RoleId::seer, 2}};
        definition.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
        definition.game_template.rules.sheriff_enabled = true;
        derive_windows(definition.game_template, definition.roles);
        for (const bool departure : {false, true}) {
            Match match(definition);
            const auto beauty = match.who("wolf_beauty"), villager = match.who("villager"), wolf = match.who("werewolf");
            match.until("night_actions", "bindings");
            match.use(beauty, SkillId::charm, villager);
            match.until("night_actions", "witch");
            match.use(match.who("witch"), SkillId::poison, beauty);
            match.until("sheriff_signup");
            if (departure) match.remove(wolf);
            match.until("finished");
            check(!match.alive(beauty) && !match.alive(villager) && match.alive(wolf) != departure, "unexpected seats in the dawn batch");
            const auto winners = Projection::outcome(*match.game).at("winning_factions");
            check(winners == Json::array({departure ? GOOD_FACTION : WOLF_FACTION}),
                  "under the current ruling the sheriff-signup departure counts before the charm follow");
        }
    }

    void secret_body_on_night_follow() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::wolf_beauty, 1}, {RoleId::werewolf, 1}, {RoleId::awakened_fool, 1}, {RoleId::witch, 1}, {RoleId::villager, 2}};
        derive_windows(definition.game_template, definition.roles);
        for (const bool follow : {false, true}) {
            Match match(definition);
            const auto beauty = match.who("wolf_beauty"), fool = match.who("awakened_fool"), victim = match.who("villager");
            match.until("night_actions", "guard");
            match.use(fool, SkillId::secret_body, victim);
            if (follow) {
                match.until("night_actions", "bindings");
                match.use(beauty, SkillId::charm, victim);
            }
            match.until("night_actions", "witch");
            match.use(match.who("witch"), SkillId::poison, follow ? beauty : victim);
            match.until("day_speech");
            check(match.alive(beauty) != follow, "unexpected charm source life state");
            const auto skills = match.self(fool).at("skills");
            const int expected_remaining = follow ? 1 : 0;
            check(match.alive(victim) == !follow, "under the current ruling the shield saves the poison target but the charm target follows");
            check(skills.size() == 2 && std::ranges::all_of(skills, [expected_remaining](const auto& skill) { return skill.at("remaining") == expected_remaining; }),
                  "the paired shield and exile immunity must retain their shared budget after a charm follow");
        }
    }

    void amplified_reflected_inspection() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::time_wolf_consort, 2}, {RoleId::day_scholar, 1}, {RoleId::seer, 1}, {RoleId::villager, 2}};
        derive_windows(definition.game_template, definition.roles);
        for (const bool both_reflected : {false, true}) {
            Match match(definition);
            const auto seer = match.who("seer"), first = match.who("time_wolf_consort"), second = match.who("time_wolf_consort", 1);
            match.until("night_actions", "redirect", 2);
            match.use(second, SkillId::redirect_to_caster, first);
            if (both_reflected) match.use(first, SkillId::redirect_to_caster, second);
            match.until("night_actions", "modifiers");
            match.use(match.who("day_scholar"), SkillId::amplify, seer);
            match.until("night_actions", "seer");
            match.act(seer, UseSkill{{}, SkillId::inspect_alignment, SeatTargets{{first, second}, 2}});
            match.until("day_speech");
            const auto reports = match.inspections(seer);
            check(reports.size() == 2 && reports[0].at("target") == first && reports[1].at("target") == second,
                  "each originally selected seat must receive its own report");
            check(reports[0].at("faction") == GOOD_FACTION && reports[1].at("faction") == (both_reflected ? GOOD_FACTION : WOLF_FACTION),
                  "each reflected inspection must report the seer's alignment");
        }
    }

    void exiled_beauty_charmed_puffer() {
        Match match(TemplateId::animal_dream);
        const auto beauty = match.who("wolf_beauty"), fish = match.who("pufferfish"), voter = match.who("alpaca");
        match.until("night_actions", "bindings", 2);
        match.use(beauty, SkillId::charm, fish);
        match.until("exile_vote", "", 2);
        match.act(voter, CastVote{fish});
        match.act(match.who("alpaca", 1), CastVote{beauty});
        match.act(match.who("alpaca", 2), CastVote{beauty});
        match.tick();
        // The rulebook leaves the relative order of the vote response and charm follow open.
        check(!match.alive(beauty) && match.alive(fish) && match.game->phase() == Phase::after_vote,
              "expected the current vote response before the queued charm follow");
        match.accept(fish);
        const auto deaths = match.events("death");
        check(deaths.size() == 3 && deaths[0].at("seat") == beauty && deaths[1].at("seat") == voter && deaths[2].at("seat") == fish,
              "expected exile, puffer retaliation, then charm follow under the current ordering");
    }

    void pufferfish_wolf_attack() {
        for (const bool enabled : {true, false}) {
            auto definition = *make_definition({TemplateId::animal_dream, 12});
            if (!enabled) {
                auto parameters = std::make_shared<SkillParameters>(*definition.skills->at(SkillId::retaliate_against_voters).parameters);
                parameters->max_uses_per_window = 0;
                definition.game_template.skill_overrides.push_back({RoleId::pufferfish, SkillId::retaliate_against_voters, parameters});
            }
            Match match(std::move(definition));
            const auto beauty = match.who("wolf_beauty"), fish = match.who("pufferfish"), charmed = match.who("alpaca");
            match.until("night_actions", "bindings", 2);
            match.use(beauty, SkillId::charm, charmed);
            match.until("night_actions", "wolves", 2);
            match.use(match.who("werewolf"), SkillId::wolf_attack, fish);
            match.until("exile_vote", "", 2);
            const auto fish_card = match.room().at("participants").at(fish);
            check(!match.alive(fish) && match.alive(charmed), "the knife must eliminate only the pufferfish");
            check(fish_card.value("role", "") == (enabled ? "pufferfish" : ""), "pufferfish reveal ignored skill availability");
            match.act(charmed, CastVote{beauty});
            match.tick();
            check(!match.alive(beauty) && match.alive(charmed) == enabled, "pufferfish charm suppression ignored skill availability");
        }
    }

    void interrupted_speech_time() {
        using namespace std::chrono_literals;
        Match match(TemplateId::wolf_beauty_knight);
        match.until("day_speech");
        const auto knight = match.who("knight");
        if (match.room().at("speaker") == knight) match.act(knight, EndSpeech{});
        const auto speaker = match.room().at("speaker").get<SeatId>();
        const auto original_deadline = Projection::deadline(*match.game).value();
        match.now = original_deadline - 1s;
        match.use(knight, SkillId::duel, match.who("villager"));
        check(match.game->phase() == Phase::last_words && match.room().at("speaker") == knight,
              "a missed duel must give the knight last words");
        match.now += 10s;
        match.act(knight, EndSpeech{});
        check(match.game->phase() == Phase::day_speech && match.room().at("speaker") == speaker,
              "the interrupted speaker must resume");
        const auto remaining = Projection::deadline(*match.game).value() - match.now;
        check(remaining == 180s, "the resumed speaker must receive the full ordinary speech duration under the current ruling");
        std::puts("Pending ruling: the interrupted speaker had one second left and resumed with 150 seconds.");
    }

    void patrol_without_wolves() {
        using namespace std::chrono_literals;
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::werewolf, 1}, {RoleId::awakened_hunter, 1}, {RoleId::witch, 1}, {RoleId::villager, 3}};
        derive_windows(definition.game_template, definition.roles);
        Match match(std::move(definition));
        const auto wolf = match.who("werewolf"), hunter = match.who("awakened_hunter");
        match.use(wolf, SkillId::wolf_attack, hunter);
        match.use(match.who("witch"), SkillId::poison, wolf);
        check(!match.alive(wolf) && !match.alive(hunter), "the last wolf and hunter must die at the same dawn");
        check(match.game->phase() == Phase::death_skill, "the current ruling still opens the patrol window");
        const auto actions = match.self(hunter).at("actions");
        check(std::ranges::any_of(actions, [](const auto& action) { return action.value("skill", "") == "patrol"; }),
              "expected the hunter's patrol decision");
        check(Projection::deadline(*match.game).value() - match.now == 60s, "the patrol decision must retain its full timeout");
        match.tick();
        check(match.game->status() == GameStatus::finished && Projection::outcome(*match.game).at("winning_factions") == Json::array({GOOD_FACTION}),
              "good must win when the unanswered patrol times out");
        std::puts("Pending ruling: with no living wolf, an unanswered patrol delays victory by 45 seconds.");
    }

    void last_words_departure() {
        for (const bool sheriff : {false, true}) {
            auto definition = *make_definition({TemplateId::six_player_open, 6});
            definition.game_template.rules.sheriff_enabled = sheriff;
            Match match(std::move(definition));
            const auto exiled = match.who("werewolf"), last_wolf = match.who("werewolf", 1);
            if (sheriff) {
                match.until("sheriff_signup");
                match.act(exiled, SheriffCandidacy{true});
            }
            match.until("exile_vote");
            match.act(match.who("villager"), CastVote{exiled});
            match.tick();
            check(match.game->phase() == (sheriff ? Phase::badge_transfer : Phase::last_words), "expected a post-judgment window");
            const auto window = match.game->window();
            match.remove(match.who("villager", 1));
            check(match.game->status() == GameStatus::running && match.game->window() == window, "a nondecisive departure interrupted the pending choice");
            match.remove(last_wolf);
            check(!match.alive(exiled) && !match.alive(last_wolf), "both wolves must have left play");
            check(match.game->status() == GameStatus::finished, "last wolf departed with no death skills pending, but the match stayed open");
            check(Projection::outcome(*match.game).at("winning_factions") == Json::array({GOOD_FACTION}), "eliminating both wolves must award good victory");
        }
    }

    void collaboration_departure() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::awakened_witch, 2}, {RoleId::werewolf, 2}, {RoleId::villager, 2}};
        derive_windows(definition.game_template, definition.roles);
        for (const bool caster_leaves : {true, false}) {
            Match match(definition);
            const auto helper = match.who("werewolf"), target = match.who("villager"), other_target = match.who("villager", 1);
            match.until("night_actions", "witch");
            for (unsigned i = 0; i < 2; ++i) {
                UseSkill proposal{{}, SkillId::cooperative_poison, SeatTargets{{match.who("villager", i)}, 1}};
                proposal.helpers = SeatTargets{{helper}, 1};
                match.act(match.who("awakened_witch", i), proposal);
            }
            match.until("collaboration");
            const auto deadline = Projection::deadline(*match.game);
            const auto actions = match.self(helper).at("actions");
            const auto cancelled = std::find_if(actions.begin(), actions.end(), [&](const auto& a) { return a.at("action") == "decision" && a.at("target") == target; });
            check(cancelled != actions.end(), "helper never received the first poison decision");
            const auto id = std::stoull(cancelled->at("decision_id").get<std::string>());
            match.remove(caster_leaves ? match.who("awakened_witch") : target);
            const auto remaining = match.self(helper).at("actions");
            check(std::ranges::count_if(remaining, [](const auto& a) { return a.at("action") == "decision"; }) == 1, "departure must withdraw only the orphaned invitation");
            const auto reply = match.game->process_command({1, match.game->window(), match.seats.at(helper), ++match.seq, match.now, DecisionResponse{id, Choice::accept, {}}});
            check(reply.error == CommandError::wrong_phase && !reply.state_changed, "cancelled poison decision accepted");
            check(Projection::deadline(*match.game) == deadline, "departure reset the outstanding invitation deadline");
            match.accept(helper);
            check(match.game->phase() != Phase::collaboration, "last reply failed to settle immediately");
            match.until("day_speech");
            check(match.alive(target) == caster_leaves && !match.alive(other_target), "the surviving proposal must resolve independently");
        }
    }

    void passive_first_night() {
        auto definition = *make_definition({TemplateId::dark_knight, 12});
        auto parameters = std::make_shared<SkillParameters>(*definition.skills->at(SkillId::retaliate).parameters);
        parameters->first_night = 2;
        definition.game_template.skill_overrides.push_back({RoleId::dark_knight, SkillId::retaliate, parameters});
        // Isolate the passive's start-night gate using two independent inspectors.
        for (auto& card : definition.game_template.deck)
            if (card.role_id == RoleId::seer) ++card.count;
        std::erase_if(definition.game_template.deck, [](const auto& card) { return card.role_id == RoleId::guard; });
        derive_windows(definition.game_template, definition.roles);
        Match match(std::move(definition));
        const auto knight = match.who("dark_knight");
        for (int night = 1; night <= 2; ++night) {
            match.until("night_actions", "seer", night);
            const auto seer = match.who("seer", night - 1);
            match.use(seer, SkillId::inspect_alignment, knight);
            match.until("day_speech", "", night);
            check(match.alive(seer) == (night == 1), "retaliation must first kill the inspecting seer on its configured second night");
        }
    }

    void night_charm_immunity() {
        // A direct and a substituted night charm carry the same damage type and penetration.
        for (const auto [substitute, suppress] : {std::pair{false, false}, {true, false}, {false, true}, {true, true}}) {
            auto definition = *make_definition({TemplateId::six_player_open, 6});
            definition.game_template.deck = {{RoleId::wolf_beauty, 1}, {RoleId::dark_knight, 1}, {RoleId::witch, 1}, {substitute ? RoleId::awakened_wolf_beauty : RoleId::seer, 1}, {RoleId::villager, 2}};
            if (suppress) {
                definition.game_template.deck.push_back({RoleId::nightmare, 1});
                ++definition.game_template.player_count;
            }
            derive_windows(definition.game_template, definition.roles);
            Match match(std::move(definition));
            const auto beauty = match.who("wolf_beauty"), knight = match.who("dark_knight");
            if (suppress) {
                match.until("night_actions", "fear");
                match.use(match.who("nightmare"), SkillId::fear, knight);
            }
            match.until("night_actions", "bindings");
            if (substitute) {
                const auto replacement = match.who("awakened_wolf_beauty");
                match.use(replacement, SkillId::awakened_charm, knight);
                match.use(beauty, SkillId::charm, replacement);
            } else {
                match.use(beauty, SkillId::charm, knight);
            }
            match.until("night_actions", "witch");
            match.use(match.who("witch"), SkillId::poison, beauty);
            match.tick();
            check(!match.alive(beauty), "poison must kill the source of the night charm");
            check(match.alive(knight) != suppress, "night charm must kill the knight only while its immunity is suppressed");
            check(match.game->status() == GameStatus::running && !match.room().contains("outcome"), "night charm incorrectly ended the game with a surviving wolf");
        }
    }

    void disabled_exile_immunity() {
        auto definition = *make_definition({TemplateId::standard, 12});
        auto parameters = std::make_shared<SkillParameters>(*definition.skills->at(SkillId::exile_immunity).parameters);
        parameters->max_uses_per_window = 0;
        definition.game_template.skill_overrides.push_back({RoleId::fool, SkillId::exile_immunity, parameters});
        Match match(std::move(definition));
        const auto fool = match.who("fool");
        match.until("exile_vote");
        match.act(match.who("villager"), CastVote{fool});
        match.tick();
        check(match.events("vote_result").back().at("seats") == Json::array({fool}), "the fool must be selected for exile");
        check(!match.alive(fool), "a passive configured for zero uses per window still prevented the fool's exile");
    }

    void secret_body_departure() {
        // Both departures happen after the shield has been cast. Only the timing differs.
        for (const bool before_dawn : {false, true}) {
            Match match(TemplateId::awakening_night);
            const auto fool = match.who("awakened_fool"), protected_seat = match.who("villager");
            // Leave one deity in play so losing the fallback also changes the verdict.
            for (const auto role : {"seer", "witch", "demon_hunter"})
                match.remove(match.who(role));
            match.until("night_actions", "guard");
            match.use(fool, SkillId::secret_body, protected_seat);
            match.until("night_actions", "wolves");
            match.use(match.who("werewolf"), SkillId::wolf_attack, fool);
            if (before_dawn) match.remove(protected_seat);
            match.until("sheriff_signup");
            if (!before_dawn) match.remove(protected_seat);
            match.tick();
            check(!match.alive(protected_seat), "the protected seat must have left");
            if (!match.alive(fool) || match.game->status() != GameStatus::running)
                throw std::runtime_error("the shield should save the last deity and keep the match running; outcome=" + match.room().value("outcome", Json{}).dump());
            const auto skills = match.self(fool).at("skills");
            for (const auto& skill : skills)
                if (skill.at("skill") == "secret_body" || skill.at("skill") == "awakened_exile_immunity")
                    check(skill.at("remaining") == 0, "a shield that saved its caster must consume the shared budget");
        }
    }

    void personal_knife_after_weaken() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::werewolf, 1}, {RoleId::raven_claw_wolf, 1}, {RoleId::day_scholar, 1}, {RoleId::villager, 3}};
        derive_windows(definition.game_template, definition.roles);
        for (const auto weakened_role : {RoleId::invalid, RoleId::werewolf, RoleId::raven_claw_wolf}) {
            Match match(definition);
            const auto raven = match.who("raven_claw_wolf"), wolf = match.who("werewolf"), target = match.who("villager");
            match.until("night_actions", "modifiers", 2);
            const bool team_blocked = weakened_role != RoleId::invalid;
            if (team_blocked) match.use(match.who("day_scholar"), SkillId::weaken, weakened_role == RoleId::werewolf ? wolf : raven);
            if (!team_blocked) match.until("night_actions", "wolves", 2);
            const auto actions = match.self(raven).at("actions");
            const bool team_knife = std::ranges::any_of(actions, [](const auto& action) { return action.value("skill", "") == "wolf_attack"; });
            check(team_knife != team_blocked, "weakening either wolf must disable the team knife");
            if (weakened_role != RoleId::raven_claw_wolf) match.until("night_actions", "extra_attack", 2);
            if (weakened_role == RoleId::raven_claw_wolf) {
                const auto result = match.game->process_command({1, match.game->window(), match.seats.at(raven), ++match.seq, match.now,
                                                                  UseSkill{{}, SkillId::awakened_attack, SeatTargets{{target}, 1}}});
                check(result.error != CommandError::none && !result.state_changed, "the weakened raven used its personal knife");
                match.until("day_speech", "", 2);
                check(match.alive(target), "a rejected personal knife dealt damage");
                continue;
            }
            match.use(raven, SkillId::awakened_attack, target);
            match.until("day_speech", "", 2);
            check(!match.alive(target), "the unweakened raven's unlocked personal knife must resolve");
        }
    }

    void ineffective_duel() {
        auto definition = *make_definition({TemplateId::wolf_beauty_knight, 12});
        auto registry = std::make_shared<SkillRegistry>(*definition.skills);
        unsigned calls = 0;
        registry->at(SkillId::duel).handler = [&calls](auto, auto, auto) {
            ++calls;
            return SkillResult::ineffective;
        };
        definition.skills = std::move(registry);
        Match match(std::move(definition));
        match.until("day_speech");
        const auto window = match.game->window();
        const auto deadline = Projection::deadline(*match.game);
        const auto speaker = match.room().at("speaker");
        const auto wolf = match.who("werewolf");
        match.use(match.who("knight"), SkillId::duel, wolf);
        check(calls == 1 && match.alive(wolf) && match.events("public_skill_used").empty(), "expected one ineffective duel callback");
        check(match.game->phase() == Phase::day_speech && match.room().at("speaker") == speaker &&
                  match.game->window() == window && Projection::deadline(*match.game) == deadline,
              "an ineffective duel interrupted the speaking turn");
        // An empty duel batch must not delay a later, independently decisive departure.
        for (unsigned i = 0; i < 3; ++i)
            match.remove(match.who("werewolf", i));
        match.remove(match.who("wolf_beauty"));
        check(match.game->status() == GameStatus::finished && match.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}),
              "an ineffective duel left settlement open after the last wolf departed");
    }

    void election_callback_order() {
        for (const bool stop_at_dawn : {false, true}) {
            auto definition = *make_definition({TemplateId::six_player_open, 6});
            definition.game_template.deck = {{RoleId::white_wolf_king, 1}, {RoleId::werewolf, 1}, {RoleId::bear, 1}, {RoleId::white_cat, 1}, {RoleId::villager, 2}};
            definition.game_template.rules.sheriff_enabled = true;
            derive_windows(definition.game_template, definition.roles);
            auto registry = std::make_shared<SkillRegistry>(*definition.skills);
            bool in_handler = false;
            std::vector<SkillId> calls;
            std::shared_ptr<SkillState> explosion;
            for (auto id : {SkillId::self_destruct_attack, SkillId::detect_neighbor_wolf, SkillId::delay_elimination}) {
                registry->at(id).handler = [&](auto game, auto action, auto parameters) {
                    check(!in_handler, "nested skill callback");
                    in_handler = true;
                    calls.push_back(action->skill_id);
                    if (action->skill_id == SkillId::self_destruct_attack) explosion = action->skill.lock();
                    check(explosion && explosion->remaining_uses == 1, "explosion charged before its passives finished");
                    const auto effect = SkillCatalog::registry()->at(action->skill_id).handler(game, action, parameters);
                    if (stop_at_dawn && action->skill_id == SkillId::detect_neighbor_wolf) game->abort(EndReason::administrator_abort);
                    in_handler = false;
                    return effect;
                };
            }
            definition.skills = std::move(registry);
            Match match(std::move(definition));
            const auto king = match.who("white_wolf_king");
            const auto cat = match.who("white_cat");
            match.until("sheriff_signup");
            match.act(king, SheriffCandidacy{true});
            match.act(cat, SheriffCandidacy{true});
            match.until("sheriff_speech");
            match.use(king, SkillId::self_destruct_attack, cat);
            std::vector<SkillId> expected{SkillId::self_destruct_attack, SkillId::detect_neighbor_wolf};
            if (!stop_at_dawn) expected.push_back(SkillId::delay_elimination);
            check(calls == expected && !match.game->last_failure(), "unexpected callback order or internal failure");
            check(explosion->remaining_uses == (stop_at_dawn ? 1 : 0), "incorrect explosion charge");
            if (stop_at_dawn) {
                check(match.game->status() == GameStatus::aborted && match.events("public_skill_used").empty() &&
                          match.events("death").empty(), "an aborted dawn continued the explosion");
            } else {
                const auto events = match.events("public_skill_used");
                check(events.size() == 2 && events[0].at("skill") == "self_destruct_attack" && events[1].at("skill") == "delay_elimination",
                      "explosion and prevention announcements out of order");
            }
        }
    }

    void abort_in_collaboration() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::awakened_witch, 2}, {RoleId::dark_knight, 1}, {RoleId::werewolf, 1}, {RoleId::villager, 2}};
        definition.game_template.rules.sheriff_enabled = true;
        derive_windows(definition.game_template, definition.roles);
        auto registry = std::make_shared<SkillRegistry>(*definition.skills);
        registry->at(SkillId::retaliate).handler = [](auto game, auto, auto) {
            game->abort(EndReason::administrator_abort);
            return SkillResult::applied;
        };
        definition.skills = std::move(registry);
        Match match(std::move(definition));
        const auto helper = match.who("villager");
        match.until("night_actions", "witch");
        UseSkill proposal{{}, SkillId::cooperative_poison, SeatTargets{{match.who("dark_knight")}, 1}};
        proposal.helpers = SeatTargets{{helper}, 1};
        match.act(match.who("awakened_witch"), proposal);
        match.act(match.who("awakened_witch", 1), proposal);
        match.until("collaboration");
        match.accept(helper);
        const auto window = match.game->window();
        match.accept(helper);
        check(match.game->status() == GameStatus::aborted && Projection::outcome(*match.game).at("reason") == "administrator_abort",
              "the retaliation callback must have terminated the match");
        if (match.game->phase() != Phase::finished || Projection::deadline(*match.game) || match.game->window() != window)
            throw std::runtime_error("an aborted match opened another window; phase=" + match.room().at("phase").dump());
        const auto remaining_skills = match.self(match.who("awakened_witch", 1)).at("skills");
        const auto poison = std::ranges::find_if(remaining_skills, [](const auto& skill) { return skill.at("skill") == "cooperative_poison"; });
        check(poison != remaining_skills.end() && poison->at("remaining") == 3, "the second proposal consumed poison after the first callback ended the match");
    }

    void white_cat_exile_chain() {
        auto definition = *make_definition({TemplateId::six_player_open, 6});
        definition.game_template.deck = {{RoleId::werewolf, 1}, {RoleId::white_cat, 1}, {RoleId::hunter, 1}, {RoleId::villager, 3}};
        definition.game_template.rules.victory_mode = VictoryMode::eliminate_wolves_or_good_group;
        derive_windows(definition.game_template, definition.roles);
        Match match(std::move(definition));
        const auto cat = match.who("white_cat"), hunter = match.who("hunter"), wolf = match.who("werewolf");
        match.until("night_actions", "wolves");
        match.use(wolf, SkillId::wolf_attack, cat);
        match.until("exile_vote");
        check(match.alive(cat) && match.events("death").empty(), "the white cat must have delayed its night death");
        match.act(match.who("villager"), CastVote{hunter});
        match.until("death_skill");
        match.accept(hunter, SeatTargets{{wolf}, 1});
        const auto deaths = match.events("death");
        check(!match.alive(cat) && !match.alive(hunter) && !match.alive(wolf) && deaths.size() == 3, "the same three seats must leave play");
        // The relative timing is pending an official ruling. This daylight chain still uses the first decisive death.
        const auto winners = match.room().at("outcome").at("winning_factions");
        const bool cat_first = deaths[1].at("seat") == cat;
        check(deaths[0].at("seat") == hunter && deaths[1].at("seat") == (cat_first ? cat : wolf) && deaths[2].at("seat") == (cat_first ? wolf : cat),
              "the exile must precede both the delayed death and the hunter's shot");
        check(cat_first && winners == Json::array({WOLF_FACTION}), "the verdict disagrees with the first decisive death");
        std::printf("Pending ruling: hunter, %s; winner=%s\n", cat_first ? "white cat, wolf" : "wolf, white cat", cat_first ? "wolves" : "good");
    }

} // namespace

int main(int argc, char** argv) {
    try {
        rule_test::check(argc == 2 && game_logic::SkillCatalog::initialize(), "expected one scenario and an initialized registry");
        const std::string_view scenario = argv[1];
        if (scenario == "night_follow_before_departure")
            night_follow_before_departure();
        else if (scenario == "secret_body_on_night_follow")
            secret_body_on_night_follow();
        else if (scenario == "amplified_reflected_inspection")
            amplified_reflected_inspection();
        else if (scenario == "exiled_beauty_charmed_puffer")
            exiled_beauty_charmed_puffer();
        else if (scenario == "pufferfish_wolf_attack")
            pufferfish_wolf_attack();
        else if (scenario == "interrupted_speech_time")
            interrupted_speech_time();
        else if (scenario == "patrol_without_wolves")
            patrol_without_wolves();
        else if (scenario == "last_words_departure")
            last_words_departure();
        else if (scenario == "collaboration_departure")
            collaboration_departure();
        else if (scenario == "passive_first_night")
            passive_first_night();
        else if (scenario == "night_charm_immunity")
            night_charm_immunity();
        else if (scenario == "disabled_exile_immunity")
            disabled_exile_immunity();
        else if (scenario == "secret_body_departure")
            secret_body_departure();
        else if (scenario == "personal_knife_after_weaken")
            personal_knife_after_weaken();
        else if (scenario == "ineffective_duel")
            ineffective_duel();
        else if (scenario == "election_callback_order")
            election_callback_order();
        else if (scenario == "abort_in_collaboration")
            abort_in_collaboration();
        else if (scenario == "white_cat_exile_chain")
            white_cat_exile_chain();
        else
            throw std::runtime_error("unknown settlement scenario");
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
    return 0;
}
