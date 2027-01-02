#include "rule_match.hpp"

#include <algorithm>
#include <map>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;

    GameDefinition board(std::initializer_list<R> cards) {
        auto definition = *make_definition({TemplateId::standard, 12});
        auto& table = definition.game_template;
        table.rules.sheriff_enabled = false;
        table.rules.victory_mode = VictoryMode::eliminate_opposing_faction;
        table.player_count = static_cast<std::uint8_t>(cards.size());
        std::map<R, std::uint8_t> counts;
        for (const auto role : cards)
            ++counts[role];
        table.deck.clear();
        for (const auto& [role, count] : counts)
            table.deck.push_back({role, count});
        derive_windows(table);
        return definition;
    }

    CommandResult submit(Match& m, SeatId actor, PlayerAction action) {
        return m.game->process_command({1, m.game->window(), m.seats.at(actor), ++m.seq, m.now, std::move(action)});
    }

    void blocked(Match& m, SeatId actor, S skill, SeatId seat, CommandError error = CommandError::invalid_target) {
        const auto before = m.self(actor);
        const auto response = submit(m, actor, UseSkill{{}, skill, SeatTargets{{seat}, 1}});
        check(response.error == error && !response.state_changed && before == m.self(actor), "illegal action accepted or consumed a resource");
    }

    DecisionId execution(Match& m, SeatId actor, SeatId selected, bool acted) {
        check(m.game->phase() == Phase::dream_execution && m.room().at("speaker").is_null(), "missing private night-end window");
        const auto view = m.self(actor);
        const auto& report = view.at("knowledge").back();
        check(report.at("kind") == "dream_activity" && report.at("target") == selected && report.at("acted") == acted && report.at("window_id") == std::to_string(m.game->window()) && !report.contains("skill"), "dream report lost the original seat, disclosed an action or used the wrong snapshot");
        const auto& answer = view.at("actions").at(0);
        check(answer.at("action") == "decision" && answer.at("candidates").empty() && !answer.contains("target") && answer.at("max_targets") == 0, "dream execution exposed a target or allowed retargeting");
        return std::stoull(answer.at("decision_id").get<std::string>());
    }

    void guard_rounds() {
        Match m(board({R::awakened_guard, R::magician, R::werewolf, R::villager, R::villager, R::seer}));
        const auto guard = m.who("awakened_guard"), wolf = m.who("werewolf");
        const auto selected = m.who("villager"), actual = m.who("villager", 1);
        m.until("night_actions", "exchange");
        m.act(m.who("magician"), UseSkill{{}, S::exchange_targets, SeatTargets{{selected, actual}, 2}});
        m.until("night_actions", "guard");
        m.use(guard, S::awakened_protect, selected);
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, selected);
        m.until("day_speech");
        check(m.alive(actual), "night guard did not follow the exchange");
        blocked(m, guard, S::awakened_protect, guard, CommandError::resource_exhausted);
        m.until("exile_vote");
        m.act(wolf, CastVote{actual});
        m.until("night_actions", "guard", 2);
        check(m.alive(actual), "night guard expired before daytime exile");
        blocked(m, guard, S::awakened_protect, selected);
        m.use(guard, S::awakened_protect, actual);
        m.until("night_actions", "wolves", 2);
        m.use(wolf, S::wolf_attack, actual);
        m.until("day_speech", "", 2);
        check(m.alive(actual), "repeat effective hit was rejected");
        m.until("day_speech", "", 3);
        blocked(m, guard, S::awakened_protect, actual);
        const auto old_window = m.game->window();
        const auto deadline = m.game->deadline();
        const auto room = m.room();
        const auto response = submit(m, guard, UseSkill{{}, S::awakened_protect, SeatTargets{{selected}, 1}});
        check(response.error == CommandError::none && response.private_updates.count == 1 && response.private_updates.contains(guard) && m.room() == room && m.game->window() == old_window && m.game->deadline() == deadline && m.events("public_skill_used").empty(), "day guard interrupted speech or leaked its use");
        m.tick();
        blocked(m, guard, S::awakened_protect, wolf, CommandError::resource_exhausted);
        m.until("night_actions", "guard", 4);
        blocked(m, guard, S::awakened_protect, selected);
        m.until("day_speech", "", 4);
        blocked(m, guard, S::awakened_protect, selected);
        m.until("night_actions", "guard", 5);
        m.use(guard, S::awakened_protect, selected);
    }

    void late_guard() {
        Match m(board({R::awakened_guard, R::alchemist, R::werewolf, R::villager, R::villager, R::seer}));
        const auto target = m.who("villager");
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, target);
        m.until("day_speech");
        m.use(m.who("awakened_guard"), S::awakened_protect, target);
        m.until("alchemy");
        m.tick();
        m.until("exile_vote");
        check(!m.alive(target), "new day guard retroactively stopped a pending night wound");
    }

    void penetrating_and_linked_damage() {
        for (const bool awake : {false, true}) {
            Match m(board({R::raven_claw_wolf, R::werewolf, R::guard, R::awakened_guard, R::villager, R::witch}));
            const auto target = m.who("villager");
            m.until("night_actions", "guard");
            m.use(m.who(awake ? "awakened_guard" : "guard"), awake ? S::awakened_protect : S::protect, target);
            m.until("night_actions", "extra_attack");
            m.use(m.who("raven_claw_wolf"), S::awakened_attack, target);
            m.until("day_speech");
            check(m.alive(target) == awake, "wrong guard stopped a piercing claw");
        }
        for (const bool transfer : {false, true}) {
            Match m(board({R::awakened_guard, R::awakened_wolf_beauty, R::wolf_beauty, R::witch, R::villager, R::seer}));
            const auto target = m.who("villager"), beauty = m.who(transfer ? "awakened_wolf_beauty" : "wolf_beauty");
            m.until("night_actions", "guard");
            m.use(m.who("awakened_guard"), S::awakened_protect, target);
            m.until("night_actions", "bindings");
            m.use(beauty, transfer ? S::awakened_charm : S::charm, target);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, beauty);
            m.until("day_speech");
            check(m.alive(beauty) == transfer && m.alive(target), "night follow or transfer bypassed awakened guard");
        }
    }

    void servant_expiry() {
        for (const bool guard : {false, true}) {
            Match m(board({R::awakened_guard, R::awakened_dream_weaver, R::night_noble, R::villager, R::villager, R::seer}));
            const auto dreamer = m.who("awakened_dream_weaver"), target = m.who("villager");
            m.until("night_actions", "dream");
            m.use(dreamer, S::awakened_dream, target);
            m.until("night_actions", "dream", 2);
            m.use(dreamer, S::awakened_dream, m.who("seer"));
            m.until("night_actions", "bindings", 2);
            m.use(m.who("night_noble"), S::enslave, target);
            m.until("night_actions", "dream", 3);
            m.use(dreamer, S::awakened_dream, target);
            m.until("night_actions", "guard", 3);
            if (guard) m.use(m.who("awakened_guard"), S::awakened_protect, target);
            m.until("day_speech", "", 3);
            check(m.alive(target) == guard, "wrong immunity at servant expiry");
        }
    }

    void mandatory_and_swap() {
        Match m(board({R::awakened_dream_weaver, R::magician, R::werewolf, R::villager, R::villager, R::seer}));
        const auto dreamer = m.who("awakened_dream_weaver"), selected = m.who("villager"), actual = m.who("seer");
        m.until("night_actions", "dream");
        blocked(m, dreamer, S::awakened_dream, dreamer);
        check(submit(m, dreamer, PassAction{}).error == CommandError::invalid_command, "mandatory dream could pass");
        m.use(dreamer, S::awakened_dream, actual);
        m.until("night_actions", "exchange", 2);
        check(m.self(dreamer).at("knowledge").size() == 1, "first night reported activity");
        m.act(m.who("magician"), UseSkill{{}, S::exchange_targets, SeatTargets{{selected, actual}, 2}});
        m.until("night_actions", "dream", 2);
        blocked(m, dreamer, S::awakened_dream, actual);
        m.use(dreamer, S::awakened_dream, selected);
        m.until("night_actions", "seer", 2);
        m.use(actual, S::inspect_alignment, m.who("werewolf"));
        m.until("dream_execution");
        const auto decision = execution(m, dreamer, selected, true);
        const auto before = m.self(dreamer).at("knowledge");
        check(m.self(selected).at("knowledge").empty() && m.self(actual).at("actions").empty(), "recipient learned the private dream");
        check(submit(m, dreamer, DecisionResponse{decision, Choice::accept, SeatTargets{{selected}, 1}}).error == CommandError::invalid_command, "execution was retargetable");
        check(submit(m, actual, DecisionResponse{decision, Choice::accept, {}}).error == CommandError::wrong_phase, "recipient could execute the dream");
        check(m.self(dreamer).at("knowledge") == before, "invalid execution polluted private knowledge");
        m.accept(dreamer);
        m.until("day_speech", "", 2);
        const auto reports = m.self(dreamer).at("knowledge");
        const Json expected{{"kind", "decision_choice"}, {"phase", "dream_execution"}, {"decision_id", std::to_string(decision)}, {"choice", "accept"}, {"day", 1}, {"night", 2}, {"window_id", before.back().at("window_id")}, {"targets", Json::array()}};
        check(reports.size() == before.size() + 1 && reports.back() == expected, "execution leaked the mapped seat or lost the activity window");
        check(!m.alive(actual) && m.alive(selected), "dream execution mapped the sleeper twice");
        m.until("night_actions", "dream", 3);
        m.tick();
        const auto choice = m.self(dreamer).at("knowledge").back();
        check(choice.at("kind") == "skill_choice" && choice.at("automatic") == true && choice.at("targets").at(0) != selected && choice.at("targets").at(0) != dreamer, "dream timeout did not use the legal seat set");
        m.until("dream_execution", "", 3);
        m.tick();
        m.until("day_speech", "", 3);
        check(m.self(dreamer).at("knowledge").back().at("choice") == "timeout", "dream timeout was recorded as a deliberate choice");
        check(m.events("death").size() == 1, "dream timeout executed a sleeper");
    }

    void dream_target_departure() {
        for (bool before_choice : {false, true}) {
            for (bool remove_actual : {false, true}) {
                Match m(board({R::awakened_dream_weaver, R::magician, R::werewolf, R::villager, R::villager, R::seer}));
                const auto dreamer = m.who("awakened_dream_weaver"), selected = m.who("villager"), actual = m.who("villager", 1);
                m.until("night_actions", "dream");
                m.use(dreamer, S::awakened_dream, m.who("seer"));
                m.until("night_actions", "exchange", 2);
                m.act(m.who("magician"), UseSkill{{}, S::exchange_targets, SeatTargets{{selected, actual}, 2}});
                m.until("night_actions", "dream", 2);
                m.use(dreamer, S::awakened_dream, selected);
                m.until("night_actions", "seer", 2);
                if (!before_choice) m.until("dream_execution");
                m.remove(remove_actual ? actual : selected);
                if (before_choice) m.tick();
                if (remove_actual) {
                    check(m.game->phase() == Phase::day_speech, "execution waited for a departed sleeper");
                    const auto report = m.self(dreamer).at("knowledge").back();
                    check(report.at("kind") == "dream_activity" && report.at("target") == selected, "cancellation lost the report or recorded a reply");
                } else {
                    execution(m, dreamer, selected, false);
                    m.accept(dreamer);
                    check(!m.alive(actual), "the original seat's departure canceled a valid execution");
                }
            }
        }
    }

    void team_activity() {
        for (const bool attack : {false, true}) {
            for (const bool sealed : {false, true}) {
                Match m(board({R::awakened_dream_weaver, R::nightmare, R::werewolf, R::werewolf, R::villager, R::villager, R::seer}));
                const auto dreamer = m.who("awakened_dream_weaver"), sleeping = m.who("werewolf");
                const auto other = m.who("werewolf", 1), target = m.who("villager");
                m.until("night_actions", "dream");
                m.use(dreamer, S::awakened_dream, target);
                m.until("night_actions", "fear", 2);
                if (sealed) m.use(m.who("nightmare"), S::fear, other);
                m.until("night_actions", "dream", 2);
                m.use(dreamer, S::awakened_dream, sleeping);
                m.until("night_actions", "wolves", 2);
                m.act(sleeping, PassAction{});
                if (attack) m.use(other, S::wolf_attack, target);
                m.until("dream_execution");
                const auto decision = execution(m, dreamer, sleeping, attack);
                m.act(dreamer, DecisionResponse{decision, Choice::reject, {}});
                m.until("day_speech", "", 2);
                check(m.self(dreamer).at("knowledge").back().at("choice") == "reject", "spared sleeper was recorded as a timeout");
                check(m.alive(sleeping) && m.alive(target) == (!attack || sealed), "team activity changed the actual knife");
            }
        }
    }

    void activity_after_collaboration() {
        for (const bool observe_helper : {false, true}) {
            Match m(board({R::awakened_dream_weaver, R::awakened_witch, R::werewolf, R::villager, R::villager, R::seer}));
            const auto dreamer = m.who("awakened_dream_weaver"), witch = m.who("awakened_witch"), helper = m.who("villager");
            const auto sleeper = observe_helper ? helper : witch;
            m.until("night_actions", "dream");
            m.use(dreamer, S::awakened_dream, m.who("seer"));
            m.until("night_actions", "dream", 2);
            m.use(dreamer, S::awakened_dream, sleeper);
            m.until("night_actions", "witch", 2);
            UseSkill poison{{}, S::cooperative_poison, SeatTargets{{dreamer}, 1}};
            poison.helpers = SeatTargets{{helper}, 1};
            m.act(witch, poison);
            m.until("collaboration");
            check(m.self(dreamer).at("knowledge").back().at("kind") == "skill_choice", "activity reported before collaboration");
            m.accept(helper);
            execution(m, dreamer, sleeper, !observe_helper);
            if (observe_helper)
                m.accept(dreamer);
            else
                m.tick();
            m.until("day_speech", "", 2);
            check(!m.alive(dreamer) && m.alive(sleeper) != observe_helper, "pending poison cancelled execution or caused a spurious follow");
        }
    }

    void independent_dreams() {
        Match m(board({R::awakened_dream_weaver, R::awakened_dream_weaver, R::dream_weaver, R::werewolf, R::witch, R::villager, R::villager}));
        const auto first = m.who("awakened_dream_weaver"), second = m.who("awakened_dream_weaver", 1);
        const auto ordinary = m.who("dream_weaver"), target = m.who("villager");
        m.until("night_actions", "dream");
        m.use(first, S::awakened_dream, second);
        m.use(second, S::awakened_dream, first);
        m.use(ordinary, S::dream, target);
        m.until("night_actions", "dream", 2);
        m.use(first, S::awakened_dream, target);
        m.use(second, S::awakened_dream, target);
        m.use(ordinary, S::dream, target);
        m.until("night_actions", "wolves", 2);
        m.use(m.who("werewolf"), S::wolf_attack, target);
        m.until("night_actions", "witch", 2);
        m.use(m.who("witch"), S::poison, target);
        m.until("dream_execution");
        const auto earlier = execution(m, first, target, false);
        m.accept(first);
        const auto later = execution(m, second, target, false);
        check(later != earlier && submit(m, second, DecisionResponse{earlier, Choice::accept, {}}).error == CommandError::wrong_phase, "dream decisions reused an id or accepted a stale response");
        m.accept(second);
        m.until("day_speech", "", 2);
        for (const auto actor : {first, second}) {
            const auto reports = m.self(actor).at("knowledge");
            check(reports.size() == 4 && reports.back().at("decision_id") == std::to_string(actor == first ? earlier : later), "another dreamer's decision entered the private record");
            check(reports.back().at("window_id") == reports.at(2).at("window_id"), "dream response lost its activity report");
        }
        check(m.alive(target), "coexisting dream defenses did not stop consecutive dream, knife, poison or execution");
    }

    void execution_defenses() {
        for (const auto defense : {R::guard, R::awakened_guard, R::awakened_fool, R::light_count, R::awakened_dream_weaver, R::dream_weaver}) {
            Match m(board({R::awakened_dream_weaver, defense, R::werewolf, R::villager, R::villager, R::seer}));
            const auto actor = m.who("awakened_dream_weaver"), target = m.who("villager"), other = m.who("villager", 1);
            const bool more_dreams = defense == R::awakened_dream_weaver || defense == R::dream_weaver;
            const auto helper = m.who(std::string(role_definition(defense).key), defense == R::awakened_dream_weaver);
            const auto skill = role_definition(defense).initial_skills.front();
            m.until("night_actions", "dream");
            m.use(actor, S::awakened_dream, other);
            if (more_dreams) m.use(helper, skill, other);
            m.until("night_actions", "dream", 2);
            m.use(actor, S::awakened_dream, target);
            if (!more_dreams) m.until("night_actions", "guard", 2);
            m.use(helper, skill, target);
            m.until("dream_execution");
            execution(m, actor, target, false);
            m.accept(actor);
            m.until("day_speech", "", 2);
            check(m.self(actor).at("knowledge").back().at("choice") == "accept", "prevention erased an accepted execution");
            check(m.alive(target) == (defense != R::guard), "dream execution bypassed the wrong defense");
        }
    }

    void execution_transfer() {
        for (const bool defended : {false, true}) {
            Match m(board({R::awakened_dream_weaver, R::awakened_guard, R::awakened_wolf_beauty, R::werewolf, R::villager, R::villager}));
            const auto dreamer = m.who("awakened_dream_weaver"), beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager");
            m.until("night_actions", "dream");
            m.use(dreamer, S::awakened_dream, substitute);
            m.until("night_actions", "dream", 2);
            m.use(dreamer, S::awakened_dream, beauty);
            m.until("night_actions", "guard", 2);
            if (defended) m.use(m.who("awakened_guard"), S::awakened_protect, substitute);
            m.until("night_actions", "bindings", 2);
            m.use(beauty, S::awakened_charm, substitute);
            m.until("dream_execution");
            execution(m, dreamer, beauty, true);
            m.accept(dreamer);
            m.until("day_speech", "", 2);
            check(m.alive(beauty) && m.alive(substitute) == defended, "dream execution did not resolve through the substitute");
        }
    }

    void borrowed_dream_and_suppression() {
        Match m(board({R::awakened_dream_weaver, R::sun_devouring_maid, R::nightmare, R::werewolf, R::villager, R::villager, R::seer}));
        const auto dreamer = m.who("awakened_dream_weaver"), maid = m.who("sun_devouring_maid"), target = m.who("villager");
        m.until("night_actions", "dream");
        m.use(dreamer, S::awakened_dream, target);
        m.until("night_actions", "devour", 2);
        m.use(maid, S::devour_skill, dreamer);
        m.until("night_actions", "dream", 2);
        check(m.self(dreamer).at("actions").empty(), "lender could use a borrowed dream");
        m.use(maid, S::awakened_dream, target);
        m.until("dream_execution");
        execution(m, maid, target, false);
        m.accept(maid);
        m.until("night_actions", "fear", 3);
        check(!m.alive(target) && m.self(dreamer).at("knowledge").size() == 1, "loan returned before execution or leaked the borrower report");
        m.use(m.who("nightmare"), S::fear, dreamer);
        m.until("day_speech", "", 3);
        check(m.self(dreamer).at("knowledge").size() == 1, "sealed mandatory dream received a random default");
    }

    void independent_acquisitions() {
        for (const bool guard : {false, true}) {
            Match m(board({R::awakened_hidden_wolf, R::awakened_lonely_maiden, R::werewolf, R::seer, R::villager, R::villager, guard ? R::awakened_guard : R::awakened_dream_weaver}));
            const auto mimic = m.who("awakened_hidden_wolf"), heir = m.who("awakened_lonely_maiden");
            const auto owner = m.who(guard ? "awakened_guard" : "awakened_dream_weaver"), target = m.who("villager");
            const auto skill = guard ? S::awakened_protect : S::awakened_dream;
            m.until("night_actions", "idol");
            m.use(heir, S::choose_idol, owner);
            m.until("night_actions", "copy");
            m.use(mimic, S::copy_skill, owner);
            m.until("night_actions", guard ? "guard" : "dream");
            m.use(owner, skill, target);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, owner);
            m.until("day_speech");
            check(!m.alive(owner) && m.alive(target), "awakened dream created a follow");
            if (!guard) m.until("night_actions", "dream", 2);
            m.use(heir, skill, target);
            m.use(mimic, skill, target);
            if (guard) {
                m.until("night_actions", "guard", 2);
                blocked(m, heir, skill, target);
                blocked(m, mimic, skill, target);
            } else {
                m.until("dream_execution");
                for (const auto actor : {std::min(heir, mimic), std::max(heir, mimic)}) {
                    execution(m, actor, target, false);
                    m.accept(actor);
                }
                m.until("day_speech", "", 2);
                check(m.alive(target), "copied dreams lost their independent sources");
            }
        }
    }

    void prior_delays() {
        for (const bool apostle : {false, true}) {
            Match m(board({R::villager, R::villager, R::awakened_guard, R::seer, apostle ? R::red_moon_apostle : R::werewolf, apostle ? R::villager : R::white_cat}));
            const auto target = m.who(apostle ? "red_moon_apostle" : "white_cat");
            m.until("exile_vote");
            m.act(m.who("villager"), CastVote{target});
            m.until("night_actions", "guard", 2);
            check(m.alive(target), "delay was never established");
            m.use(m.who("awakened_guard"), S::awakened_protect, target);
            if (apostle)
                m.until("finished");
            else
                m.until("night_actions", "guard", 3);
            check(!m.alive(target), "guard erased an earlier delay at expiry");
        }
    }
} // namespace

int main() {
    try {
        guard_rounds();
        late_guard();
        penetrating_and_linked_damage();
        servant_expiry();
        mandatory_and_swap();
        dream_target_departure();
        team_activity();
        activity_after_collaboration();
        independent_dreams();
        execution_defenses();
        execution_transfer();
        borrowed_dream_and_suppression();
        independent_acquisitions();
        prior_delays();
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
