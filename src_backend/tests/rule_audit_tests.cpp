#include "../src/GAME_LOGIC/rules/action_rules.hpp"
#include "rule_match.hpp"
#include "test_catalog.hpp"

#include <algorithm>
#include <array>

namespace {
    using namespace rule_test;

    CommandResult submit(Match& match, SeatId actor, PlayerAction action) {
        match.record_action(actor, action);
        return match.game->process_command({1, match.game->window(), match.seats.at(actor), ++match.seq, match.now, std::move(action)});
    }

    void grant(Match& match, SeatId recipient, SkillId id) {
        match.until("night_actions", "grant");
        UseSkill gift{{}, SkillId::grant_skill, SeatTargets{{recipient}, 1}};
        gift.selected_skill = id;
        match.act(match.who("miracle_merchant"), gift);
    }

    Json owned_skill(Match& match, SeatId actor, std::string_view key, std::string_view origin) {
        const auto skills = match.self(actor).at("skills");
        for (const auto& skill : skills)
            if (skill.at("skill").get_ref<const std::string&>() == key && skill.at("source").at("origin").get_ref<const std::string&>() == origin) return skill;
        throw std::runtime_error("missing " + std::string(origin) + " skill " + std::string(key));
    }

    UseSkill select_instance(const Json& skill, SeatId target) {
        UseSkill use;
        use.instance_id = std::stoull(skill.at("skill_instance_id").get<std::string>());
        use.targets = SeatTargets{{target}, 1};
        return use;
    }

    // The merchant FAQ covers both the native and gifted skills: https://www.taptap.cn/moment/19875502311345790
    void merchant_double_target(bool poison) {
        const auto id = poison ? SkillId::poison : SkillId::inspect_alignment;
        const auto key = poison ? "poison" : "inspect_alignment";
        for (const bool gift_first : {false, true})
            for (const bool repeat : {false, true}) {
                Match match(TemplateId::miracle_merchant);
                const auto holder = match.who(poison ? "witch" : "seer");
                const auto first = match.who("villager"), second = repeat ? first : match.who("villager", 1);
                grant(match, holder, id);
                match.until("night_actions", poison ? "witch" : "seer");
                match.act(holder, select_instance(owned_skill(match, holder, key, gift_first ? "granted" : "role"), first));
                const auto reply = submit(match, holder, select_instance(owned_skill(match, holder, key, gift_first ? "role" : "granted"), second));
                check(reply.error == (repeat ? CommandError::invalid_target : CommandError::none), "unexpected gifted action error");
                match.until("day_speech");
                if (poison) {
                    check(!match.alive(first) && !match.alive(second), "an unprotected poison target survived");
                    check(owned_skill(match, holder, key, gift_first ? "role" : "granted").at("remaining") == (repeat ? 1 : 0), "two poisons were spent on the same player in one night");
                } else {
                    const auto reports = match.inspections(holder);
                    check(reports.size() == (repeat ? 1u : 2u), "the seer received two reports for one player in the same night");
                }
            }
    }

    void check_witch_self_save(GameDefinition definition, int night, bool allowed) {
        Match match(std::move(definition));
        const auto witch = match.who("witch");
        match.until("night_actions", "wolves", night);
        match.use(match.who("werewolf"), SkillId::wolf_attack, witch);
        match.until("night_actions", "witch", night);

        const auto before = match.self(witch);
        check(before.at("rescue_targets") == Json::array({witch}), "self-save policy hid the wound");
        const auto& actions = before.at("actions");
        const auto offer = std::find_if(actions.begin(), actions.end(), [](const Json& action) { return action.value("skill", "") == "antidote"; });
        check((offer != actions.end()) == allowed, "self-save offer ignored the room rule");
        if (allowed) check(offer->at("candidates") == Json::array({witch}), "wrong self-save candidate");
        const auto result = submit(match, witch, select_instance(owned_skill(match, witch, "antidote", "role"), witch));
        check(result.error == (allowed ? CommandError::none : CommandError::invalid_target), "self-save validation disagreed with the offer");
        if (!allowed) check(!result.state_changed && match.self(witch) == before, "rejected self-save changed private state");
        match.until("day_speech");
        check(match.alive(witch) == allowed && owned_skill(match, witch, "antidote", "role").at("remaining") == (allowed ? 0 : 1), "incorrect self-save outcome or cost");
    }

    void witch_self_save() {
        for (int night : {1, 2}) {
            for (const auto policy : {SelfSavePolicy::forbidden, SelfSavePolicy::first_night_only, SelfSavePolicy::allowed}) {
                auto definition = make_definition({TemplateId::standard, 12}).value();
                definition.game_template.rules.witch_self_save = policy;
                check_witch_self_save(std::move(definition), night, policy == SelfSavePolicy::allowed || (policy == SelfSavePolicy::first_night_only && night == 1));
            }
            // The ten-seat variant must not change the twelve-seat game or other ten-seat decks.
            check_witch_self_save(make_definition({TemplateId::ten_miracle_merchant, 10}).value(), night, night == 1);
            check_witch_self_save(make_definition({TemplateId::miracle_merchant, 12}).value(), night, false);
            check_witch_self_save(make_definition({TemplateId::ten_knight_white_wolf_king, 10}).value(), night, false);
        }
        for (const auto id : {TemplateId::ten_miracle_merchant, TemplateId::ten_knight_white_wolf_king}) {
            Match match(id, 10);
            match.until("day_speech");
            const bool election = std::ranges::any_of(match.events("window_opened"), [](const Json& e) { return e.at("phase") == "sheriff_signup"; });
            check(election == (id == TemplateId::ten_miracle_merchant), "wrong first-day election for ten-seat preset");
        }
    }

    void ineffective_prince_vote() {
        auto definition = *make_definition({TemplateId::eternal_order, 12});
        TestCatalog scenario;
        unsigned calls = 0;
        scenario.replace(SkillId::restart_vote) = [&calls](SkillContext&) {
            ++calls;
            return SkillResult::ineffective;
        };
        Match match(std::move(definition));
        const auto prince = match.who("order_prince"), target = match.who("villager");
        match.until("exile_vote");
        const auto original_vote = match.game->window();
        match.act(match.who("werewolf"), CastVote{target});
        match.until("before_exile");
        match.accept(prince);
        check(calls == 1 && owned_skill(match, prince, "restart_vote", "role").at("remaining") == 1, "expected one ineffective flip and an unspent skill");
        check(!match.alive(target), "the original exile vote must take effect as soon as the ineffective flip resolves");
        const auto verdict = match.events("vote_result").back();
        check(verdict.at("window_id") == std::to_string(original_vote) && verdict.at("seats") == Json::array({target}), "the exile result must refer to the original ballot");
    }

    void merchant_guard() {
        for (bool gift_first : {false, true}) {
            Match match(TemplateId::miracle_merchant);
            const auto guard = match.who("guard"), last_villager = match.who("villager");
            for (unsigned index = 1; index < 4; ++index)
                match.remove(match.who("villager", index));
            grant(match, guard, SkillId::protect);
            match.until("night_actions", "guard");
            match.act(guard, select_instance(owned_skill(match, guard, "protect", gift_first ? "granted" : "role"), last_villager));
            const auto duplicate = submit(match, guard, select_instance(owned_skill(match, guard, "protect", gift_first ? "role" : "granted"), last_villager));
            check(duplicate.error == CommandError::invalid_target, "same-night double protection accepted");
            match.until("night_actions", "wolves");
            match.use(match.who("werewolf"), SkillId::wolf_attack, last_villager);
            match.until("day_speech");
            check(match.alive(last_villager), "the gifted guard did not stop the first knife");
            match.until("night_actions", "guard", 2);
            check(owned_skill(match, guard, "protect", "granted").at("remaining") == (gift_first ? 0 : 1), "the first night spent the wrong guard");
            const auto reply = submit(match, guard, select_instance(owned_skill(match, guard, "protect", gift_first ? "role" : "granted"), last_villager));
            check(reply.error == CommandError::invalid_target, "unexpected guard response");
            match.until("night_actions", "wolves", 2);
            match.use(match.who("werewolf"), SkillId::wolf_attack, last_villager);
            match.until("night_actions", "witch", 2);
            match.tick();
            check(!match.alive(last_villager) && match.game->status() == GameStatus::finished && match.room().at("outcome").at("winning_factions") == Json::array({WOLF_FACTION}), "the native guard repeated last night's gifted protection and prevented a wolf victory");
        }
    }

    void reflected_merchant_poison() {
        auto definition = *make_definition({TemplateId::miracle_merchant, 12});
        for (auto& card : definition.game_template.deck)
            if (card.role_id == RoleId::werewolf && card.count == 3) card.count = 1;
        definition.game_template.deck.push_back({RoleId::time_wolf_consort, 2});
        derive_windows(definition.game_template);
        Match match(std::move(definition));
        const auto witch = match.who("witch"), first = match.who("villager"), second = match.who("villager", 1);
        match.until("night_actions", "redirect");
        match.use(match.who("time_wolf_consort"), SkillId::redirect_to_caster, first);
        match.use(match.who("time_wolf_consort", 1), SkillId::redirect_to_caster, second);
        grant(match, witch, SkillId::poison);
        match.until("night_actions", "witch");
        match.act(witch, select_instance(owned_skill(match, witch, "poison", "granted"), first));
        match.act(witch, select_instance(owned_skill(match, witch, "poison", "role"), second));
        match.until("day_speech");
        check(!match.alive(witch) && match.alive(first) && match.alive(second), "reflected poisons hit the wrong seat");
        const auto remaining = owned_skill(match, witch, "poison", "granted").at("remaining").get<int>() +
                               owned_skill(match, witch, "poison", "role").at("remaining").get<int>();
        check(remaining == 0 && match.events("death").size() == 1, "two successful reflected poisons must spend both bottles and produce one death");
    }

    void propose(Match& match, SeatId witch, SeatId target, SeatTargets helpers) {
        UseSkill poison{{}, SkillId::cooperative_poison, SeatTargets{{target}, 1}};
        poison.helpers = helpers;
        match.act(witch, poison);
    }

    Json poison_action(Match& match, SeatId witch) {
        const auto actions = match.self(witch).at("actions");
        for (const auto& action : actions)
            if (action.value("skill", "") == "cooperative_poison") return action;
        throw std::runtime_error("expected an available poison proposal");
    }

    void rejected_collaboration(bool observe_refund) {
        Match match(TemplateId::awakened_witch);
        const auto witch = match.who("awakened_witch"), helper = match.who("seer"), target = match.who("villager");
        match.until("night_actions", "witch");
        propose(match, witch, target, SeatTargets{{helper}, 1});
        match.until("collaboration");
        const auto actions = match.self(helper).at("actions");
        const auto decision = std::ranges::find_if(actions, [](const auto& action) { return action.at("action") == "decision"; });
        check(decision != actions.end(), "the first helper was not invited");
        match.act(helper, DecisionResponse{std::stoull(decision->at("decision_id").get<std::string>()), Choice::reject, {}});
        match.until("night_actions", "witch", 2);
        check(match.alive(target), "the rejected poison killed its target");
        const auto next = poison_action(match, witch);
        if (observe_refund) {
            const auto remaining = owned_skill(match, witch, "cooperative_poison", "role").at("remaining").get<int>();
            const auto helpers = next.at("helper_count").get<int>();
            check(remaining == 3 && helpers == 1, "remaining poison and next proposal size disagree");
            std::printf("Pending refund ruling: %d doses left, next proposal needs %d helper(s).\n", remaining, helpers);
            return;
        }
        // Use the number requested by the server so this check is independent of the bottle-refund ruling.
        SeatTargets invited{{helper}, 1};
        if (next.at("helper_count") == 2) invited.remember(match.who("guard"));
        UseSkill retry{{}, SkillId::cooperative_poison, SeatTargets{{target}, 1}};
        retry.helpers = invited;
        const auto reply = submit(match, witch, retry);
        check(reply.error == CommandError::invalid_target, "a helper who explicitly answered could be invited again");
        check(std::find(next.at("helpers").begin(), next.at("helpers").end(), helper) == next.at("helpers").end(), "used helper is still offered");
        match.act(witch, PassAction{});
        check(match.game->phase() != Phase::collaboration, "empty invitation opened a response window");
    }

    void helper_chat() {
        Match match(TemplateId::awakened_witch);
        const auto witch = match.who("awakened_witch"), seer = match.who("seer"), guard = match.who("guard");
        match.until("night_actions", "witch");
        propose(match, witch, match.who("werewolf"), SeatTargets{{match.who("hunter")}, 1});
        match.until("collaboration");
        match.accept(match.who("hunter"));
        match.until("night_actions", "witch", 2);
        propose(match, witch, match.who("werewolf", 1), SeatTargets{{seer, guard}, 2});
        match.until("collaboration");
        for (const auto helper : {seer, guard}) {
            const auto actions = match.self(helper).at("actions");
            check(std::ranges::any_of(actions, [](const auto& action) { return action.at("action") == "decision"; }), "missing helper invitation");
        }
        const auto offers = match.self(seer).at("actions");
        const auto chat = std::ranges::find_if(offers, [](const auto& offer) { return offer.value("channel", "") == "collaboration"; });
        check(chat != offers.end(), "authorized helper chat was not advertised");
        const auto id = std::stoull(chat->at("decision_id").get<std::string>());
        const auto outsider = match.game->process_chat({1, match.game->window(), match.seats.at(witch), ++match.seq, match.now, "Read?", id});
        check(!outsider.message && outsider.error == CommandError::forbidden, "caster gained admission to helper chat");
        const auto result = match.game->process_chat({1, match.game->window(), match.seats.at(seer), ++match.seq, match.now, "Discuss the proposed target.", id});
        if (!result.message) throw std::runtime_error("invited seer cannot discuss with invited guard: " + std::string(command_error_name(result.error)));
        const auto& message = *result.message;
        const std::array expected{match.seats.at(seer), match.seats.at(guard)};
        check(message.recipient_count == expected.size() && std::is_permutation(expected.begin(), expected.end(), message.recipients.begin()), "the collaboration discussion did not reach exactly its two helpers");

        auto route = message;
        const ActionRules rules(*match.game);
        const auto wolf = match.who("werewolf", 1);
        check(rules.audience(wolf, {}, route) == CommandError::none && route.channel == ChatChannel::faction && !route.decision_id, "switching to wolf chat retained the invitation");
        check(route.recipient_count >= 2 && std::none_of(route.recipients.begin(), route.recipients.begin() + route.recipient_count, [&](PlayerId recipient) { return std::ranges::find(expected, recipient) != expected.end(); }), "wolf chat retained helper recipients");
        check(rules.audience(seer, id, route) == CommandError::none && route.recipient_count == expected.size() && std::is_permutation(expected.begin(), expected.end(), route.recipients.begin()), "switching back to helper chat retained wolf recipients");
        check(rules.audience(witch, id, route) == CommandError::forbidden && route.recipient_count == 0 && !route.decision_id && route.channel == ChatChannel::spectator && route.recipients == decltype(route.recipients){}, "denied chat retained a previous route");
        check(route.sender == message.sender && route.text == message.text && route.seat == message.seat && route.game_id == message.game_id && route.window_id == message.window_id, "audience query changed the message payload");

        const auto window = std::to_string(match.game->window());
        auto seer_reports = match.self(seer).at("knowledge");
        auto guard_reports = match.self(guard).at("knowledge");
        Json answer{{"kind", "decision_choice"}, {"phase", "collaboration"}, {"decision_id", std::to_string(id)}, {"window_id", window}, {"day", 1}, {"night", 2}, {"target", wolf}, {"helpers", {seer, guard}}, {"choice", "accept"}, {"targets", Json::array()}};
        match.accept(seer);
        seer_reports.push_back(answer);
        check(match.self(seer).at("knowledge") == seer_reports && match.self(guard).at("knowledge") == guard_reports, "helper response was lost or shared");
        match.game->set_availability(match.seats.at(guard), Availability::disconnected);
        match.tick();
        answer["choice"] = "timeout";
        guard_reports.push_back(answer);
        check(match.self(guard).at("knowledge") == guard_reports && match.self(seer).at("knowledge") == seer_reports, "deadline recorded a timeout for the wrong helper");
    }

    void alchemist_information() {
        // The same deal covers two ordinary targets, an empty night and a dream-protected knife target.
        for (int index = 0; index < 4; ++index) {
            Match match(TemplateId::mist_raven);
            const auto alchemist = match.who("alchemist"), protected_target = match.who("seer");
            const auto target = index < 2 ? match.who("villager", index) : protected_target;
            match.until("night_actions", "dream");
            match.use(match.who("dream_weaver"), SkillId::dream, protected_target);
            match.until("night_actions", "wolves");
            check(!match.self(alchemist).contains("team_attack_target"), "unsettled knife leaked");
            check(match.reports(alchemist, "alchemy_wound").empty(), "premature knife report");
            if (index != 2) match.use(match.who("werewolf"), SkillId::wolf_attack, target);
            match.tick();
            const auto expected = index == 2 ? Json(nullptr) : Json(target);
            check(match.self(alchemist).at("team_attack_target") == expected, "incorrect locked team knife");
            const auto reports = match.reports(alchemist, "alchemy_wound");
            check(reports.size() == 1 && reports.front().at("target") == expected && reports.front().at("night") == 1, "incorrect locked knife history");
            match.until("day_speech");
            check(match.self(alchemist).at("team_attack_target") == expected && !match.self(protected_target).contains("team_attack_target"), "speech snapshot disclosed the wrong knife or audience");
            check(match.reports(alchemist, "alchemy_wound") == reports && match.reports(protected_target, "alchemy_wound").empty() && match.events("bear_result").empty(), "repeated or misdirected knife or bear report");
            if (index < 2) {
                match.until("alchemy");
                check(match.self(alchemist).at("rescue_targets") == Json::array({target}), "wrong rescue candidates");
            } else {
                const auto first = match.events("window_opened").size();
                match.until("exile_vote");
                const auto events = match.events("window_opened");
                for (std::size_t i = first; i < events.size(); ++i)
                    check(events.at(i).at("phase") != "alchemy", "empty rescue window was announced");
            }
        }
    }

    void standard_seer(TemplateId board) {
        // The WPL exempts a missed check when every living seat has been checked: https://langrensha.com/20260710/31012_1307230.html
        Match match(board);
        const auto seer = match.who("seer");
        int night = 1;
        for (const auto& [seat, identity] : match.seats) {
            (void)identity;
            if (seat == seer) continue;
            match.until("night_actions", "seer", night++);
            if (night == 3) {
                const auto previous = match.inspections(seer).front().at("target").get<SeatId>();
                const auto action = match.self(seer).at("actions").front();
                check(std::find(action.at("candidates").begin(), action.at("candidates").end(), previous) == action.at("candidates").end(), "checked seat still selectable");
                check(submit(match, seer, UseSkill{{}, SkillId::inspect_alignment, SeatTargets{{previous}, 1}}).error == CommandError::invalid_target, "direct command rechecked a known seat");
            }
            match.use(seer, SkillId::inspect_alignment, seat);
        }
        match.until("night_actions", "wolves", night);
        match.tick();
        check(match.room().value("night_step", "") != "seer", "empty seer window was offered");
        check(match.inspections(seer).size() == match.seats.size() - 1, "repeat inspection produced a report");
    }

    void ineffective_explosion() {
        auto definition = *make_definition({TemplateId::standard, 12});
        TestCatalog scenario;
        unsigned calls = 0;
        scenario.replace(SkillId::self_destruct) = [&calls](SkillContext&) {
            ++calls;
            return SkillResult::ineffective;
        };
        Match match(std::move(definition));
        match.until("day_speech");
        const auto wolf = match.who("werewolf"), window_speaker = match.room().at("speaker").get<SeatId>();
        const auto window = match.game->window();
        const auto deadline = match.game->deadline();
        match.act(wolf, UseSkill{{}, SkillId::self_destruct, {}});
        check(calls == 1 && match.alive(wolf) && match.events("public_skill_used").empty(), "expected one ineffective self-destruction");
        check(match.game->phase() == Phase::day_speech && match.game->window() == window && match.game->deadline() == deadline && match.room().at("speaker") == window_speaker, "an ineffective explosion skipped the day's remaining speeches and exile vote");
    }

    void ineffective_election_explosion() {
        for (bool carry : {false, true}) {
            auto definition = *make_definition({TemplateId::white_wolf_king_guard, 12});
            const auto id = carry ? SkillId::self_destruct_attack : SkillId::self_destruct;
            TestCatalog scenario;
            unsigned calls = 0;
            scenario.replace(id) = [&](SkillContext&) {
                ++calls;
                return SkillResult::ineffective;
            };
            Match match(std::move(definition));
            const auto victim = match.who("villager"), wolf = match.who("werewolf");
            match.until("night_actions", "wolves");
            match.use(wolf, SkillId::wolf_attack, victim);
            match.until("sheriff_signup");
            match.act(victim, SheriffCandidacy{true});
            match.act(wolf, SheriffCandidacy{true});
            match.until("sheriff_speech");
            const auto before = match.room();
            const auto window = match.game->window();
            const auto deadline = match.game->deadline();
            const auto actor = carry ? match.who("white_wolf_king") : wolf;
            match.act(actor, UseSkill{{}, id, carry ? SeatTargets{{victim}, 1} : SeatTargets{}});
            check(calls == 1 && match.room() == before && match.game->deadline() == deadline && match.events("death").empty() && match.events("public_skill_used").empty(), "ineffective election explosion committed the dawn or changed the ballot");
            check(match.game->process_command({1, window, match.seats.at(actor), match.seq, match.now, EndSpeech{}}).error == CommandError::duplicate_action, "acknowledged explosion sequence was reusable");
            match.until("day_speech");
            check(!match.alive(victim), "ineffective explosion discarded pending dawn damage");
        }
    }

    void custom_collaboration() {
        auto definition = *make_definition({TemplateId::standard, 12});
        TestCatalog scenario;
        scenario.role(RoleId::witch).initial_skills = {SkillId::antidote, SkillId::cooperative_poison};
        auto& limits = scenario.skill(SkillId::cooperative_poison);
        limits.target_cooldown_nights = 1;
        definition.game_template.rules.cooperative_refund_on_rejection = false;
        derive_windows(definition.game_template);
        Match match(std::move(definition));
        const auto witch = match.who("witch"), helper = match.who("seer"), target = match.who("villager");
        match.until("night_actions", "witch");
        propose(match, witch, target, SeatTargets{{helper}, 1});
        check(match.game->phase() == Phase::collaboration, "a valid cooperative poison proposal was skipped because the deck has no awakened witch card");
        match.tick();
        match.until("night_actions", "witch", 2);
        check(owned_skill(match, witch, "cooperative_poison", "role").at("remaining") == 2, "timed-out proposal should spend a bottle under the no-refund rule");
        const auto other_helper = match.who("hunter");
        propose(match, witch, target, SeatTargets{{helper, other_helper}, 2});
        match.until("collaboration");
        match.accept(helper);
        match.accept(other_helper);
        match.until("day_speech");
        check(!match.alive(target), "approved poison failed to eliminate the unprotected target");
    }

    void consort_cooldown() {
        Match match(TemplateId::eternal_order);
        const auto consort = match.who("time_wolf_consort"), target = match.who("werewolf"), seer = match.who("seer");
        match.until("night_actions", "redirect");
        match.use(consort, SkillId::redirect_to_caster, target);
        match.until("night_actions", "redirect", 2);
        const auto reply = submit(match, consort, UseSkill{{}, SkillId::redirect_to_caster, SeatTargets{{target}, 1}});
        check(reply.error == CommandError::none, "unused reflection prevented a second seal on the same seat");
        match.until("night_actions", "seer", 2);
        match.use(seer, SkillId::inspect_alignment, target);
        match.tick();
        const auto reports = match.inspections(seer);
        check(reports.size() == 1 && reports.front().at("target") == target, "the seer must receive a report for the selected seat");
        const auto faction = reports.front().at("faction").get<FactionId>();
        check(faction == GOOD_FACTION, "unexpected inspection result");
        std::printf("Pending consecutive seal ruling: second inspection %s.\n", faction == GOOD_FACTION ? "reflected" : "not reflected");
    }

    void apostle_reveal() {
        Match match(TemplateId::red_moon_demon_hunter);
        const auto apostle = match.who("red_moon_apostle");
        for (unsigned index = 0; index < 3; ++index)
            match.remove(match.who("werewolf", index));
        match.until("exile_vote");
        match.act(match.who("villager"), CastVote{apostle});
        match.until("night_actions", "wolves", 2);
        check(match.alive(apostle) && match.events("vote_result").back().at("seats") == Json::array({apostle}), "the last apostle must have survived the exile");
        const auto participant = match.room().at("participants").at(apostle);
        const bool revealed = participant.contains("role");
        check(!revealed, "the last apostle revealed before its delayed death");
        match.until("finished");
        check(!match.alive(apostle) && match.room().at("outcome").at("winning_factions") == Json::array({GOOD_FACTION}), "the delayed apostle must die at dawn");
        std::printf("Pending last-apostle reveal ruling: card %s during the extra night.\n", revealed ? "revealed" : "hidden");
    }
} // namespace

int main(int argc, char** argv) {
    try {
        rule_test::check(argc == 2, "expected one scenario");
        const std::string_view scenario = argv[1];
        if (scenario == "merchant_inspection")
            merchant_double_target(false);
        else if (scenario == "ineffective_prince_vote")
            ineffective_prince_vote();
        else if (scenario == "merchant_poison") {
            merchant_double_target(true);
            reflected_merchant_poison();
        } else if (scenario == "merchant_guard")
            merchant_guard();
        else if (scenario == "helper_reuse")
            rejected_collaboration(false);
        else if (scenario == "poison_refund")
            rejected_collaboration(true);
        else if (scenario == "helper_chat")
            helper_chat();
        else if (scenario == "alchemist_information")
            alchemist_information();
        else if (scenario == "witch_self_save")
            witch_self_save();
        else if (scenario == "standard_seer") {
            standard_seer(TemplateId::standard);
            standard_seer(TemplateId::eternal_order);
        } else if (scenario == "ineffective_explosion") {
            ineffective_explosion();
            ineffective_election_explosion();
        } else if (scenario == "custom_collaboration")
            custom_collaboration();
        else if (scenario == "consort_cooldown")
            consort_cooldown();
        else if (scenario == "apostle_reveal")
            apostle_reveal();
        else
            throw std::runtime_error("unknown audit scenario");
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
    return 0;
}
