#include "test_catalog.hpp"
#include "../src/GAME_LOGIC/rules/death_rules.hpp"
#include "rule_match.hpp"
#include <algorithm>
#include <new>

namespace {
    using namespace rule_test;
    using R = RoleId;
    using S = SkillId;

    GameDefinition board(std::initializer_list<R> roles) {
        auto def = *make_definition({TemplateId::standard, 12});
        auto& table = def.game_template;
        table.rules.sheriff_enabled = false;
        table.player_count = static_cast<std::uint8_t>(roles.size());
        table.deck.clear();
        for (const auto role : roles) {
            const auto entry = std::ranges::find_if(table.deck, [role](const auto& card) { return card.role_id == role; });
            if (entry == table.deck.end())
                table.deck.push_back({role, 1});
            else
                ++entry->count;
        }
        derive_windows(table);
        return def;
    }

    void cause_and_order() {
        DeathSource knife{0, DeathCause::wolf_attack, true, 1, S::wolf_attack};
        knife.reserved_order = 1;
        DeathSource extra{1, DeathCause::awakened_attack, true, 1, S::awakened_attack};
        extra.reserved_order = 2;
        DeathSource poison{0, DeathCause::poison, true, 2, S::poison};
        poison.reserved_order = 3;
        auto hits = DeathRules::merge_direct(std::array{knife, extra, poison});
        check(hits.size() == 2 && hits[0].cause == DeathCause::poison && hits[0].reserved_order == 1 && hits[1].seat == 1 && hits[1].reserved_order == 2, "cause replaced order");
        check(!DeathRules::allows_gun({hits[0]}) && DeathRules::allows_gun({extra}) && !DeathRules::allows_gun({knife, 0, true}), "gun eligibility");
        check(!DeathRules::offers({{0, DeathCause::departure}}, S::patrol) && DeathRules::offers({poison}, S::patrol), "patrol eligibility");
        check(DeathRules::last_words(poison, 1) && !DeathRules::last_words(poison, 2), "first night speech");
        check(!DeathRules::last_words({0, DeathCause::self_destruct, false, 0, S::self_destruct_attack}, 1), "king speech");
    }

    void dream_defenses() {
        NightProtection shield;
        shield.dreams.push_back({1, 2, Defense::dream, false, 7});
        DeathSource hit{2, DeathCause::template_specific, true, 1, S::dream};
        hit.source_instance = 7;
        check(!shield.prevents(hit), "instance blocked its own direct effect");
        shield.dreams.push_back({1, 2, Defense::dream, false, 8});
        check(shield.prevents(hit), "another instance from the same actor lost its protection");
        hit.bypass_protection = true;
        check(!shield.prevents(hit), "dream stopped a piercing effect");
        hit.bypass_protection = false;
        hit.cause = DeathCause::dream;
        check(!shield.prevents(hit) && shield.prevents(hit.transferred_to(2)), "ordinary dream exception reached a substitute");

        for (const bool defended : {false, true}) {
            Match m(board({R::dream_weaver, R::dream_weaver, R::awakened_wolf_beauty, R::werewolf, R::villager, R::villager, R::seer}));
            const auto actor = m.who("dream_weaver"), other = m.who("dream_weaver", 1);
            const auto beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager");
            m.until("night_actions", "dream");
            m.use(actor, S::dream, beauty);
            m.use(other, S::dream, m.who("werewolf"));
            m.until("night_actions", "dream", 2);
            m.use(actor, S::dream, beauty);
            m.use(other, S::dream, defended ? substitute : m.who("villager", 1));
            m.until("night_actions", "bindings", 2);
            m.use(beauty, S::awakened_charm, substitute);
            m.until("day_speech", "", 2);
            check(m.alive(beauty) && m.alive(substitute) == defended, "consecutive dream ignored substitute protection");
        }
    }

    void guard_cooldown() {
        Match m(board({R::guard, R::guard, R::werewolf, R::villager, R::villager, R::seer}));
        const auto first = m.who("guard"), second = m.who("guard", 1), seat = m.who("villager");
        m.until("night_actions", "guard");
        m.use(first, S::protect, seat);
        m.until("night_actions", "guard", 2);
        const auto rejected = m.game->process_command({1, m.game->window(), m.seats.at(first), ++m.seq, m.now, UseSkill{{}, S::protect, SeatTargets{{seat}, 1}}});
        check(rejected.error == CommandError::invalid_target, "consecutive target accepted");
        m.use(second, S::protect, seat);
        m.until("night_actions", "guard", 3);
        m.use(first, S::protect, seat);
        m.until("night_actions", "wolves", 3);
        m.use(m.who("werewolf"), S::wolf_attack, seat);
        m.until("day_speech", "", 3);
        check(m.alive(seat), "another holder or a rejected selection extended the cooldown");
    }

    void shared_position() {
        DeathBatch batch;
        batch.before.count = 4;
        for (SeatId seat : {SeatId{0}, SeatId{1}, SeatId{2}})
            batch.before.seats[seat].alive = true;
        // The departing substitute and the original target share one intended position.
        batch.confirmed = {1, 0, 2};
        batch.records[1] = DeathRecord{{1, DeathCause::departure}};
        batch.records[0] = DeathRecord{{0, DeathCause::wolf_attack}};
        batch.records[2] = DeathRecord{{2, DeathCause::poison}};
        batch.records[1]->death.reserved_order = batch.records[0]->death.reserved_order = 5;
        batch.records[2]->death.reserved_order = 4;
        batch.order_deaths();
        check(batch.records[2]->order == 2 && batch.records[1]->order == 3 && batch.records[0]->order == 4, "cancelled wounds or tied source positions changed actual death numbers");
    }

    void first_lethal_hit() {
        for (bool rescue : {false, true}) {
            Match m(board({R::raven_claw_wolf, R::villager, R::witch, R::alchemist, R::seer}));
            const auto wolf = m.who("raven_claw_wolf"), villager = m.who("villager");
            m.until("night_actions", "wolves");
            m.use(wolf, S::wolf_attack, villager);
            m.until("night_actions", "extra_attack");
            m.use(wolf, S::awakened_attack, wolf);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, villager);
            m.until("alchemy");
            if (rescue) m.accept(m.who("alchemist"), SeatTargets{{villager}, 1});
            m.until("finished");
            const auto deaths = m.events("death");
            check(deaths.size() == 2 && deaths[0].at("seat") == (rescue ? wolf : villager), "rescued knife retained its position");
            check(Projection::outcome(*m.game).at("winning_factions") == Json::array({rescue ? GOOD_FACTION : WOLF_FACTION}), "earliest effective wound lost");
        }
    }

    void overlapping_follows() {
        for (const bool poison : {false, true}) {
            Match m(board({R::wolf_beauty, R::werewolf, R::hunter, R::witch, R::witch, R::villager, R::seer}));
            const auto beauty = m.who("wolf_beauty"), hunter = m.who("hunter");
            m.until("night_actions", "bindings");
            m.use(beauty, S::charm, hunter);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, hunter);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, beauty);
            if (poison) m.use(m.who("witch", 1), S::poison, hunter);
            m.close_action_window();
            check(m.events("death").size() == 2 && !m.alive(hunter) && m.game->phase() == Phase::last_words, "night follow duplicated death or opened a gun");
            check((m.room().at("speaker") == hunter) == poison, "wrong final cause or speech position");
        }
    }

    void check_substitution(Match& m, SeatId actor, bool triggered) {
        const auto reports = m.reports(actor, "skill_triggered");
        const auto reveals = m.events("card_revealed");
        const auto announcements = m.events("public_skill_used");
        const auto count = triggered ? 1 : 0;
        check(reports.size() == static_cast<std::size_t>(count), "wrong substitute trigger count");
        check(std::count_if(reveals.begin(), reveals.end(), [&](const auto& e) {
                  return e.at("seat") == actor && e.at("role") == m.self(actor).at("role");
              }) == count,
              "substitute did not reveal the holder's real card exactly once");
        check(std::count_if(announcements.begin(), announcements.end(), [&](const auto& e) {
                  return e.at("actor") == actor && e.at("skill") == "awakened_charm" && e.at("targets").empty();
              }) == count,
              "missing or premature substitute announcement");
        if (!triggered) return;
        const auto choices = m.reports(actor, "skill_choice");
        const auto choice = std::find_if(choices.begin(), choices.end(), [](const auto& entry) { return entry.at("skill") == "awakened_charm"; });
        const auto& trigger = reports.front();
        check(choice != choices.end() && trigger.at("skill") == "awakened_charm" && trigger.at("skill_instance_id") == choice->at("skill_instance_id") && trigger.size() == 6, "trigger disclosed the hit or lost its instance");
    }

    void copied_substitute() {
        Match m(board({R::awakened_hidden_wolf, R::awakened_wolf_beauty, R::werewolf, R::knight, R::villager, R::villager, R::villager}));
        const auto mimic = m.who("awakened_hidden_wolf"), beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager");
        m.until("night_actions", "copy");
        m.use(mimic, S::copy_skill, beauty);
        m.until("night_actions", "bindings", 2);
        m.use(mimic, S::awakened_charm, substitute);
        m.until("day_speech", "", 2);
        check_substitution(m, mimic, false);
        m.use(m.who("knight"), S::duel, mimic);
        check_substitution(m, mimic, true);
        check_substitution(m, beauty, false);
        check(m.alive(mimic) && !m.alive(substitute) && m.reports(substitute, "skill_triggered").empty(), "copied trigger reached another seat");
    }

    void replacement_cycle() {
        Match m(board({R::awakened_wolf_beauty, R::awakened_wolf_beauty, R::werewolf, R::villager, R::witch, R::seer}));
        const auto first = m.who("awakened_wolf_beauty"), other = m.who("awakened_wolf_beauty", 1);
        m.until("night_actions", "bindings");
        m.use(first, S::awakened_charm, other);
        m.use(other, S::awakened_charm, first);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, first);
        m.until("day_speech");
        check(!m.alive(first) && m.alive(other) && m.events("death").size() == 1 && !m.game->last_failure(), "transfer cycle failed to terminate");
        check_substitution(m, first, true);
        check_substitution(m, other, true);
    }

    void substitute_leaves() {
        auto def = board({R::awakened_wolf_beauty, R::werewolf, R::villager, R::seer, R::witch});
        def.game_template.rules.sheriff_enabled = true;
        Match m(std::move(def));
        const auto beauty = m.who("awakened_wolf_beauty"), substitute = m.who("villager"), wolf = m.who("werewolf");
        m.until("night_actions", "bindings");
        m.use(beauty, S::awakened_charm, substitute);
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, beauty);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::poison, wolf);
        m.until("sheriff_signup");
        m.remove(substitute);
        check(m.alive(beauty) && m.events("death").size() == 1, "preview exposed a pending victim");
        m.until("finished");
        const auto deaths = m.events("death");
        check(deaths.size() == 3 && deaths[0].at("seat") == substitute && deaths[1].at("seat") == beauty && deaths[2].at("seat") == wolf, "departure consumed charm or reordered the original hit");
        check(Projection::outcome(*m.game).at("winning_factions") == Json::array({WOLF_FACTION}), "departure lost its confirmed position");
        check_substitution(m, beauty, false);
    }

    void transfer_then_follow() {
        enum class Mode { hit,
                          rescue,
                          guard };
        for (const auto mode : {Mode::hit, Mode::rescue, Mode::guard}) {
            Match m(board({R::awakened_wolf_beauty, R::awakened_wolf_beauty, R::scent_phantom, R::guard, R::alchemist, R::villager, R::villager, R::villager, R::villager, R::witch}));
            const auto a = m.who("awakened_wolf_beauty"), b = m.who("awakened_wolf_beauty", 1);
            const auto c = m.who("villager"), d = m.who("villager", 1), e = m.who("villager", 2);
            const auto binder = m.who("scent_phantom");
            m.until("night_actions", "guard");
            if (mode == Mode::guard) m.use(m.who("guard"), S::protect, c);
            m.until("night_actions", "bindings");
            m.use(a, S::awakened_charm, b);
            m.use(b, S::awakened_charm, c);
            m.act(binder, UseSkill{{}, S::bind_fates, SeatTargets{{c, d}, 2}});
            m.until("night_actions", "wolves");
            m.use(b, S::wolf_attack, a);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, e);
            m.until("alchemy");
            check_substitution(m, a, false);
            check_substitution(m, b, false);
            if (mode == Mode::rescue) m.accept(m.who("alchemist"), SeatTargets{{a}, 1});
            m.until("last_words");
            check_substitution(m, a, mode != Mode::rescue);
            check_substitution(m, b, mode != Mode::rescue);
            check(m.reports(c, "skill_triggered").empty(), "substitute learned the private trigger");
            const auto deaths = m.events("death");
            check(m.alive(a) && m.alive(b) && !m.alive(e), "incorrect transfer recipients");
            if (mode == Mode::hit)
                check(deaths.size() == 3 && deaths[0].at("seat") == c && deaths[1].at("seat") == e && deaths[2].at("seat") == d, "transfers and follow broke direct-hit ordering");
            else
                check(deaths.size() == 1 && m.alive(c) && m.alive(d), "rescued or protected source expanded a binding");
        }
    }

    void shield_preview() {
        auto def = board({R::awakened_fool, R::werewolf, R::villager, R::villager, R::seer});
        def.game_template.rules.sheriff_enabled = true;
        Match m(std::move(def));
        const auto fool = m.who("awakened_fool"), target = m.who("villager");
        m.until("night_actions", "guard");
        m.use(fool, S::secret_body, target);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, target);
        const auto verify = [&](int remaining) {
            auto skills = m.self(fool).at("skills");
            check(skills.size() == 2 && skills.at(0).at("remaining") == remaining && skills.at(1).at("remaining") == remaining, "shared shield charged outside dawn");
        };
        m.until("sheriff_signup");
        verify(1);
        m.tick();
        check(m.game->phase() == Phase::day_speech && m.alive(target) && m.events("death").empty(), "shield did not protect target");
        verify(0);
    }

    void protected_idol_departure() {
        for (const bool hit_heir : {false, true}) {
            Match m(board({R::awakened_lonely_maiden, R::alchemist, R::werewolf, R::awakened_fool, R::villager, R::witch}));
            const auto heir = m.who("awakened_lonely_maiden"), idol = m.who("alchemist"), victim = m.who("villager");
            m.until("night_actions", "idol");
            m.use(heir, S::choose_idol, idol);
            m.until("night_actions", "guard");
            m.use(m.who("awakened_fool"), S::secret_body, idol);
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, hit_heir ? heir : victim);
            m.until("night_actions", "witch");
            m.use(m.who("witch"), S::poison, idol);
            m.until("day_speech");
            m.remove(idol);
            if (hit_heir) {
                check(m.self(heir).at("copy_source").is_null() && m.alive(heir), "the heir's pending wound was exposed or discarded");
                m.until("exile_vote");
                check(!m.alive(heir) && m.self(heir).at("copy_source").is_null(), "the heir inherited after an earlier death");
            } else {
                check(m.self(heir).at("copy_source") == idol && m.alive(victim), "discarded poison delayed inheritance from the departed alchemist");
                m.until("alchemy");
                m.accept(heir, SeatTargets{{victim}, 1});
                check(m.alive(victim) && m.game->phase() == Phase::exile_vote && m.events("death").size() == 1, "inherited rescue missed its first legal window");
            }
        }
    }

    void announced_heir_before_idol_departure() {
        for (const bool shielded : {false, true}) {
            Match m(board({R::awakened_lonely_maiden, R::wolf_king, R::scent_phantom, R::alchemist, R::knight, R::awakened_fool, R::villager}));
            const auto heir = m.who("awakened_lonely_maiden"), idol = m.who("wolf_king"), knight = m.who("knight");
            const auto phantom = m.who("scent_phantom");
            m.until("night_actions", "idol");
            m.use(heir, S::choose_idol, idol);
            m.until("night_actions", "guard");
            if (shielded) m.use(m.who("awakened_fool"), S::secret_body, idol);
            m.until("night_actions", "bindings");
            m.act(phantom, UseSkill{{}, S::bind_fates, SeatTargets{{knight, heir}, 2}});
            m.until("night_actions", "wolves");
            m.use(idol, S::wolf_attack, idol);
            m.until("day_speech");
            m.use(knight, S::duel, m.who("villager"));
            check(!m.alive(heir) && m.alive(idol) && m.inspections(heir).empty(), "unsettled idol exposed before departure");

            // Only a lethal knife puts the idol's departure before the public fate death.
            m.remove(idol);
            const auto faction = shielded ? GOOD_FACTION : WOLF_FACTION;
            check(m.self(heir).at("faction") == faction && m.inspections(heir).empty() == shielded, "departure ignored the heir's announced death");
            m.until("exile_vote");
            m.remove(phantom);
            check(m.game->status() == GameStatus::finished && m.self(heir).at("winning_faction") == faction, "the next batch used the wrong inherited faction");
            const auto winners = Projection::outcome(*m.game).at("winning_players");
            const bool heir_won = std::find(winners.begin(), winners.end(), std::to_string(m.seats.at(heir))) != winners.end();
            check(heir_won == shielded, "the published winners disagreed with the heir's death order");
        }
    }

    void earlier_than_announcement() {
        Match m(board({R::werewolf, R::werewolf, R::alchemist, R::villager, R::villager, R::seer}));
        const auto wolf = m.who("werewolf"), target = m.who("villager");
        m.until("night_actions", "wolves");
        m.use(wolf, S::wolf_attack, target);
        m.until("day_speech");
        m.act(wolf, UseSkill{{}, S::self_destruct, {}});
        m.until("alchemy");
        check(m.events("death").size() == 1 && !m.alive(wolf) && m.alive(target) && !m.game->finished_elimination(wolf), "public death leaked a pending wound or opened spectator chat");
        m.tick();
        check(m.game->phase() == Phase::last_words && m.room().at("speaker") == target && m.events("death").size() == 2 && m.events("death")[1].at("seat") == target && !m.game->finished_elimination(wolf), "speeches followed publication instead of effective source order");
        m.tick();
        check(m.room().at("speaker") == wolf && m.game->finished_elimination(target), "missing second speech");
    }

    void heir_hit_first() {
        Match m(board({R::raven_claw_wolf, R::awakened_lonely_maiden, R::villager, R::villager, R::witch, R::seer}));
        const auto heir = m.who("awakened_lonely_maiden"), idol = m.who("seer"), raven = m.who("raven_claw_wolf");
        m.until("night_actions", "idol");
        m.use(heir, S::choose_idol, idol);
        m.until("night_actions", "wolves");
        m.use(raven, S::wolf_attack, heir);
        m.until("night_actions", "extra_attack");
        m.use(raven, S::awakened_attack, idol);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::poison, heir);
        m.until("last_words");
        check(m.room().at("speaker") == heir && m.inspections(heir).empty() && m.self(heir).at("copy_source").is_null() && !m.self(heir).contains("observed_role"), "poison moved an earlier death behind the idol's death");
    }

    void passive_boundaries() {
        for (const auto fault : std::array<std::optional<FailureKind>, 4>{FailureKind::allocation, FailureKind::skill_callback, FailureKind::progression, std::nullopt}) {
            auto def = board({R::werewolf, R::white_cat, R::witch, R::villager});
            std::weak_ptr<SkillState> passive;
            TestCatalog scenario;
            scenario.replace(S::delay_elimination) = [fault, &passive](SkillContext& context) {
                passive = context.action.skill;
                if (fault == FailureKind::allocation) throw std::bad_alloc{};
                if (fault == FailureKind::skill_callback) throw std::runtime_error("passive failed");
                if (fault == FailureKind::progression) context.game.advance_time(TimePoint::max());
                return SkillResult::ineffective;
            };
            Match m(std::move(def));
            auto cat = m.who("white_cat");
            m.until("night_actions", "wolves");
            m.use(m.who("werewolf"), S::wolf_attack, cat);
            m.until("night_actions", "witch");
            m.tick();
            if (!fault) {
                check(!m.alive(cat) && !m.game->last_failure() && m.events("death").size() == 1, "ineffective delay prevented death");
                continue;
            }
            auto failure = m.game->last_failure();
            check(m.game->status() == GameStatus::aborted && failure && failure->kind == fault && failure->actor == cat && failure->skill == S::delay_elimination && m.events("death").empty() && Projection::outcome(*m.game).at("reason") == "resource_failure", "a failed prevention continued the batch or lost diagnostics");
            check(!passive.expired(), "failed passive missing from aborted match");
            m.game.reset();
            check(passive.expired(), "failed passive outlived the aborted match");
        }
    }

    void response_order() {
        auto def = board({R::raven_claw_wolf, R::werewolf, R::hunter, R::hunter, R::villager, R::seer});
        TestCatalog scenario;
        scenario.role(R::hunter).initial_skills.push_back(S::patrol);
        scenario.skill(S::patrol).priority = 400;
        Match m(std::move(def));
        const auto first = m.who("hunter", 1), second = m.who("hunter"), raven = m.who("raven_claw_wolf");
        m.until("night_actions", "wolves");
        m.use(raven, S::wolf_attack, first);
        m.until("night_actions", "extra_attack");
        m.use(raven, S::awakened_attack, second);
        m.until("death_skill");
        for (const auto seat : {first, second}) {
            for (const auto skill : {"patrol", "shoot"}) {
                check(m.game->phase() == Phase::death_skill && m.self(seat).at("actions").at(0).at("skill") == skill && !m.game->finished_elimination(seat), "wrong skill priority or duplicate response");
                m.tick();
            }
        }
        for (const auto seat : {first, second}) {
            check(m.room().at("speaker") == seat && !m.game->finished_elimination(seat), "wrong speech order");
            m.tick();
            check(m.game->finished_elimination(seat), "observer access blocked after final speech");
        }
    }

    void transferred_hit() {
        Match m(board({R::awakened_wolf_beauty, R::werewolf, R::villager, R::villager, R::villager, R::witch, R::seer}));
        auto beauty = m.who("awakened_wolf_beauty"), target = m.who("villager"), second = m.who("villager", 1);
        m.until("night_actions", "bindings");
        m.use(beauty, S::awakened_charm, target);
        m.until("night_actions", "wolves");
        m.use(m.who("werewolf"), S::wolf_attack, beauty);
        m.until("night_actions", "witch");
        m.use(m.who("witch"), S::poison, second);
        m.until("last_words");
        const auto deaths = m.events("death");
        check(deaths.size() == 2 && deaths[0].at("seat") == target && deaths[1].at("seat") == second && m.room().at("speaker") == target, "substitute lost original knife order");
    }
} // namespace

int main() {
    try {
        cause_and_order();
        dream_defenses();
        guard_cooldown();
        shared_position();
        first_lethal_hit();
        transferred_hit();
        overlapping_follows();
        replacement_cycle();
        copied_substitute();
        substitute_leaves();
        response_order();
        transfer_then_follow();
        shield_preview();
        protected_idol_departure();
        announced_heir_before_idol_departure();
        earlier_than_announcement();
        heir_hit_first();
        passive_boundaries();
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
