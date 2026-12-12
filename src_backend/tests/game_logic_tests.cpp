#include "../src/GAME_SYNC/projection.hpp"
#include "../src/GAME_SYNC/room_feed.hpp"

#include <cstdio>
#include <new>
#include <stdexcept>
#include <utility>

namespace allocation_test {
    void fail_next_allocation() noexcept;
}

namespace {
    using namespace game_logic;
    using namespace game_sync;
    constexpr PlayerId FIRST_PLAYER = 100;
    void require(bool ok, const char* why) {
        if (!ok) throw std::runtime_error(why);
    }
    TemplateKey key(TemplateId id) {
        for (const auto& preset : TEMPLATE_CATALOG)
            if (preset.id == id) return {id, preset.player_count};
        throw std::runtime_error("unknown test preset");
    }
    void callbacks() {
        auto definition = *make_definition(key(TemplateId::six_player_open));
        definition.game_template.deck.front().count = 0;
        require(validate_definition(definition) == CommandError::invalid_template, "invalid deck accepted");
        definition = *make_definition(key(TemplateId::six_player_open));
        auto registry = std::make_shared<SkillRegistry>(*definition.skills);
        registry->at(SkillId::shoot).handler = {};
        definition.skills = registry;
        require(validate_definition(definition) == CommandError::invalid_template, "missing callback accepted");
        registry->at(SkillId::shoot) = SkillCatalog::registry()->at(SkillId::shoot);
        registry->at(SkillId::shoot).charge = SkillCharge::SIZE;
        require(validate_definition(definition) == CommandError::invalid_template, "invalid skill charge accepted");
        definition = *make_definition(key(TemplateId::six_player_open));
        registry = std::make_shared<SkillRegistry>(*definition.skills);
        registry->at(SkillId::inspect_alignment).handler = [](auto, auto, auto) -> SkillResult { throw std::runtime_error("callback failure"); };
        definition.skills = registry;
        SeatMap seats;
        for (SeatId i = 0; i < 6; ++i)
            seats[i] = FIRST_PLAYER + i;
        CommandError error{};
        auto game = Game::create(definition, seats, 200, 45, TimePoint{}, error);
        require(game && error == CommandError::none, "trusted creation failed");
        const auto first_deadline = *Projection::deadline(*game);
        const auto now = first_deadline + std::chrono::hours{1};
        game->advance_time(now);
        require(game->phase() == Phase::night_actions && Projection::deadline(*game) == now + (first_deadline - TimePoint{}), "late timeout shortened the next night window");
        for (SeatId i = 0; i < 6; ++i) {
            game_def::Json self{{"actions", game_def::Json::array()}};
            Projection::player(*game, i, self);
            if (self.at("role") != "seer") continue;
            UseSkill use{{}, SkillId::inspect_alignment, SeatTargets{{static_cast<SeatId>((i + 1) % 6)}, 1}, {}};
            const auto pass = [](const auto& action) { return action.at("action") == "pass"; };
            require(std::any_of(self.at("actions").begin(), self.at("actions").end(), [&](const auto& a) { return pass(a) && a.at("scope") == "remaining"; }), "seer cannot pass before choosing");
            require(game->process_command({200, game->window(), seats.at(i), 0, now, use}).error == CommandError::resource_error, "callback failure missing from closing command");
        }
        require(game->status() == GameStatus::aborted && Projection::outcome(*game).at("reason") == "resource_failure", "callback failure escaped");

        definition = *make_definition(key(TemplateId::cursed_fox_crow));
        registry = std::make_shared<SkillRegistry>(*definition.skills);
        const auto failure = game->last_failure();
        require(failure && failure->kind == FailureKind::skill_callback && failure->skill == SkillId::inspect_alignment && failure->game_id == 200 && failure->phase == Phase::night_actions && failure->actor && failure->location.line(), "lost callback failure context");

        bool opening_passive_ran = false;
        registry->at(SkillId::cursed_fox_survival).handler = [&](auto opening_game, auto, auto) {
            opening_passive_ran = true;
            opening_game->abort(EndReason::resource_failure);
            return SkillResult::ineffective;
        };
        definition.skills = registry;
        for (SeatId seat = 0; seat < definition.game_template.player_count; ++seat)
            seats[seat] = FIRST_PLAYER + seat;
        const auto aborted = Game::create(definition, seats, 201, 45, TimePoint{}, error);
        require(opening_passive_ran && !aborted && error == CommandError::resource_error, "creation published a match aborted by its opening passive");
    }
    void failure_boundaries() {
        SeatMap seats;
        for (SeatId i = 0; i < 6; ++i)
            seats[i] = FIRST_PLAYER + i;
        for (auto kind : {FailureKind::allocation, FailureKind::progression, FailureKind::skill_callback}) {
            auto definition = *make_definition(key(TemplateId::six_player_open));
            auto registry = std::make_shared<SkillRegistry>(*definition.skills);
            registry->at(SkillId::inspect_alignment).handler = [kind](auto game, auto, auto) {
                if (kind == FailureKind::progression) game->advance_time(TimePoint::max());
                return SkillResult::failed;
            };
            definition.skills = std::move(registry);
            CommandError error{};
            auto game = Game::create(definition, seats, 207, 45, TimePoint{}, error, LockedCard{0, RoleId::seer});
            require(game && error == CommandError::none, "diagnostic setup failed");
            const auto now = Projection::deadline(*game).value();
            game->advance_time(now);
            const auto window = game->window();
            const PlayerCommand invalid{207, window, FIRST_PLAYER, 1, now, EndSpeech{}};
            require(game->process_command(invalid).error == CommandError::wrong_phase && !game->last_failure(), "ordinary rejection recorded as fault");
            const PlayerCommand inspect{207, window, FIRST_PLAYER, 1, now, UseSkill{{}, SkillId::inspect_alignment, SeatTargets{{1}, 1}}};
            if (kind == FailureKind::allocation) allocation_test::fail_next_allocation();
            const auto result = game->process_command(inspect);
            const auto fault = game->last_failure();
            require(result.error == CommandError::resource_error && game->status() == GameStatus::aborted && fault &&
                        fault->kind == kind && fault->actor == 0 && fault->game_id == 207 && fault->window == window &&
                        fault->phase == Phase::night_actions && fault->location.line() != 0, "fault lost its original context");
            require(fault->step == (kind == FailureKind::allocation ? FlowStep::command : FlowStep::close_night_step), "wrong failure step");
            require(!Projection::deadline(*game) && Projection::outcome(*game).at("reason") == "resource_failure", "fault changed termination contract");
        }
    }

    void election_progress() {
        auto definition = *make_definition(key(TemplateId::six_player_open));
        definition.game_template.rules.sheriff_enabled = true;
        SeatMap seats;
        for (SeatId s = 0; s < 6; ++s)
            seats[s] = FIRST_PLAYER + s;
        CommandError error{};
        auto game = Game::create(definition, seats, 555, 33, TimePoint{}, error);
        require(game && error == CommandError::none, "election creation failed");
        TimePoint now{};
        for (int i = 0; i < 20 && game->phase() != Phase::sheriff_signup; ++i) {
            now = Projection::deadline(*game).value();
            game->advance_time(now);
        }
        require(game->phase() == Phase::sheriff_signup, "expected signup");
        const auto signup = game->window();
        std::uint64_t sequence = 0;
        const auto answer = [&](SeatId seat, bool standing) {
            const auto result = game->process_command({555, game->window(), seats.at(seat), ++sequence, now, SheriffCandidacy{standing}});
            require(result.error == CommandError::none, "candidacy rejected");
        };
        const ActionRules rules(*game);
        require(rules.needs_response(0), "signup did not wait for first response");
        answer(0, false);
        require(!rules.needs_response(0) && rules.menu(0).candidacy == Candidacy::signup, "signup correction blocked the window");
        answer(0, true);
        for (SeatId seat = 1; seat < 5; ++seat)
            answer(seat, seat == 1);
        require(game->window() == signup, "repeated answer counted as another voter");
        game->set_availability(seats.at(5), Availability::disconnected);
        require(game->window() == signup, "temporary disconnect waived a response");
        game->set_availability(seats.at(5), Availability::present);
        answer(5, false);
        require(game->phase() == Phase::sheriff_speech && game->window() > signup, "answered seats blocked signup");
        answer(1, false);
        const auto view = Projection::room(*game);
        require(!game->last_failure(), "normal election reported an internal fault");
        require(game->phase() == Phase::speech_order && view.at("sheriff") == 0, "withdrawal did not elect remaining candidate");
    }

    void round_limit(bool final_vote) {
        const auto definition = *make_definition(key(TemplateId::six_player_open));
        SeatMap seats;
        for (SeatId i = 0; i < 6; ++i)
            seats[i] = FIRST_PLAYER + i;
        CommandError error{};
        auto game = Game::create(definition, seats, 200, 45, TimePoint{}, error);
        require(game && error == CommandError::none, "round limit game creation failed");
        std::vector<SeatId> wolves;
        for (const auto& [seat, id] : seats) {
            game_def::Json self{{"actions", game_def::Json::array()}};
            Projection::player(*game, seat, self);
            if (self.at("role") == "werewolf") wolves.push_back(seat);
        }
        require(!wolves.empty(), "missing wolves");
        if (final_vote) {
            std::vector<PlayerId> leaving;
            for (std::size_t i = 1; i < wolves.size(); ++i)
                leaving.push_back(seats.at(wolves[i]));
            game->remove_members(leaving, TimePoint{});
        }
        bool final_day = false;
        for (unsigned step = 0; step < 3000 && game->status() == GameStatus::running; ++step) {
            const auto room = Projection::room(*game);
            require(room.at("night") <= 16, "opened a 17th night");
            const auto deadline = Projection::deadline(*game).value();
            if (room.at("day") == 16 && game->phase() == Phase::exile_vote) {
                final_day = true;
                if (final_vote) {
                    const auto window = game->window();
                    for (const auto& participant : room.at("participants")) {
                        if (!participant.at("alive").get<bool>()) continue;
                        const auto seat = participant.at("seat").get<SeatId>();
                        const auto cast = game->process_command({200, window, seats.at(seat), 0, deadline - std::chrono::milliseconds(1), CastVote{wolves.front()}});
                        require(cast.error == CommandError::none, "last-day vote rejected");
                    }
                }
            }
            game->advance_time(deadline);
        }
        require(final_day && game->status() == GameStatus::finished && !Projection::deadline(*game), "final day failed to settle");
        const auto outcome = Projection::outcome(*game);
        require(outcome.at("reason") == (final_vote ? "victory" : "round_limit_draw") && outcome.at("cards").size() == seats.size(), "incorrect final outcome");
        require(outcome.at("winning_players").empty() == !final_vote && outcome.at("winning_factions").empty() == !final_vote, "wrong winners");
        game->advance_time(TimePoint::max());
        require(Projection::outcome(*game) == outcome && Projection::room(*game).at("night") == 16, "terminal state advanced");
        const auto next = Game::create(definition, seats, 201, 46, TimePoint{}, error);
        require(next && Projection::room(*next).at("night") == 1, "next game inherited the limit");
    }

    void victory_group_validation() {
        auto definition = *make_definition(key(TemplateId::six_player_open));
        SeatMap seats;
        for (SeatId seat = 0; seat < definition.game_template.player_count; ++seat)
            seats.emplace(seat, FIRST_PLAYER + seat);
        auto& wolf = *std::ranges::find(definition.roles, RoleId::werewolf, &RoleDefinition::id);
        wolf.victory_group = VictoryGroup::villager;
        for (const auto mode : {VictoryMode::eliminate_opposing_faction, VictoryMode::eliminate_wolves_or_good_group}) {
            definition.game_template.rules.victory_mode = mode;
            CommandError error{};
            const auto game = Game::create(definition, seats, 1, 77, TimePoint{}, error);
            require(!game && error == CommandError::invalid_template, "creation accepted wolves counted as villagers");
        }
        wolf.victory_group = VictoryGroup::werewolf;
        auto& seer = *std::ranges::find(definition.roles, RoleId::seer, &RoleDefinition::id);
        seer.victory_group = VictoryGroup::werewolf;
        require(validate_definition(definition) == CommandError::invalid_template, "good role counted as a wolf");
        seer.victory_group = VictoryGroup::villager;
        require(validate_definition(definition) == CommandError::none, "good role could not use the villager group");
        auto& fox = *std::ranges::find(definition.roles, RoleId::cursed_fox, &RoleDefinition::id);
        fox.victory_group = VictoryGroup::deity;
        require(validate_definition(definition) == CommandError::invalid_template, "independent role counted as a deity");
    }

    void definition_errors() {
        auto definition = *make_definition(key(TemplateId::mirror_mystery));
        definition.game_template.deck.back().role_id = RoleId::knight;
        require(validate_definition(definition) == CommandError::none, "cross-template copy rejected");
        auto& rules = definition.game_template.rules;
        for (auto* duration : {&rules.phases.front().duration, &rules.sheriff_speech_duration, &rules.self_destruct_last_words_duration}) {
            const auto original = *duration;
            *duration = std::chrono::minutes{75};
            require(validate_definition(definition) == CommandError::none, "maximum phase duration rejected");
            *duration += Duration{1};
            require(validate_definition(definition) == CommandError::invalid_template, "oversized phase duration accepted");
            *duration = Duration::zero();
            require(validate_definition(definition) == CommandError::invalid_template, "zero phase duration accepted");
            *duration = original;
        }
        definition = *make_definition(key(TemplateId::salon_night));
        definition.game_template.rules.night_windows.clear();
        require(validate_definition(definition) == CommandError::invalid_template, "empty schedule enabled");
        definition = *make_definition(key(TemplateId::salon_night));
        auto registry = std::make_shared<SkillRegistry>(*definition.skills);
        registry->erase(SkillId::devour_skill);
        definition.skills = registry;
        require(validate_definition(definition) == CommandError::invalid_template, "missing extension callback enabled");
        definition = *make_definition(key(TemplateId::standard));
        definition.factions[0].kind = FactionKind::werewolf;
        require(validate_definition(definition) == CommandError::invalid_template, "inconsistent faction kind accepted");
        definition = *make_definition(key(TemplateId::miracle_merchant));
        std::erase(definition.game_template.rules.night_windows, NightStep::witch);
        require(validate_definition(definition) == CommandError::invalid_template, "gift window dependency not checked");
        definition = *make_definition(key(TemplateId::standard));
        auto custom_parameters = std::make_shared<SkillParameters>(*definition.skills->at(SkillId::poison).parameters);
        definition.game_template.skill_overrides.push_back({RoleId::witch, SkillId::poison, custom_parameters});
        SeatMap seats;
        for (SeatId seat = 0; seat < 12; ++seat)
            seats.emplace(seat, FIRST_PLAYER + seat);
        CommandError creation_error{};
        const auto frozen = Game::create(definition, seats, 1, 77, TimePoint{}, creation_error);
        require(frozen && creation_error == CommandError::none, "trusted override rejected");
        custom_parameters->max_uses_per_game = std::uint16_t{9};
        bool tested = false;
        for (SeatId seat = 0; seat < 12; ++seat) {
            game_def::Json self{{"actions", game_def::Json::array()}};
            game_sync::Projection::player(*frozen, seat, self);
            for (const auto& skill : self.at("skills"))
                if (skill.at("skill") == "poison") {
                    require(skill.at("remaining") == 1, "frozen override lost initial resources");
                    tested = true;
                }
        }
        require(tested, "witch missing from trusted override");
    }
    void remaining_night_actions(bool target_leaves) {
        auto definition = *make_definition(key(TemplateId::six_player_open));
        for (auto& role : definition.roles)
            if (role.id == RoleId::seer || role.id == RoleId::hunter) role.initial_skills.push_back(SkillId::inspect_role);
        SeatMap seats;
        for (SeatId seat = 0; seat < 6; ++seat)
            seats[seat] = FIRST_PLAYER + seat;
        CommandError error{};
        auto game = Game::create(std::move(definition), seats, 91, 45, TimePoint{}, error);
        require(game && error == CommandError::none, "multi-skill table setup failed");
        const auto now = *Projection::deadline(*game);
        game->advance_time(now);
        for (const auto& [seat, id] : seats) {
            game_def::Json self{{"actions", game_def::Json::array()}};
            Projection::player(*game, seat, self);
            if (self.at("role") != "seer") continue;
            SeatTargets target{{static_cast<SeatId>((seat + 1) % 6)}, 1};
            require(game->process_command({91, game->window(), id, 1, now, UseSkill{{}, SkillId::inspect_alignment, target}}).error == CommandError::none, "first inspection rejected");
            require(game->process_command({91, game->window(), id, 2, now, PassAction{}}).error == CommandError::none, "could not abandon remaining inspection");
            require(game->process_command({91, game->window(), id, 3, now, PassAction{}}).error == CommandError::duplicate_action, "duplicate pass was accepted");
            self = {{"actions", game_def::Json::array()}};
            Projection::player(*game, seat, self);
            require(self.at("submitted").size() == 2 && self.at("submitted")[1].at("scope") == "remaining", "pass erased a submitted skill");
            if (target_leaves) {
                game->remove_members(std::array{seats.at(target.seats[0])}, now);
                target.seats[0] = static_cast<SeatId>((seat + 2) % 6);
                require(game->process_command({91, game->window(), id, 4, now, UseSkill{{}, SkillId::inspect_role, target}}).error == CommandError::duplicate_action, "departure reopened the declined inspection");
                require(game->process_command({91, game->window(), id, 5, now, UseSkill{{}, SkillId::inspect_alignment, target}}).error == CommandError::none, "pass blocked replacement of the submitted inspection");
            }
            game->advance_time(*Projection::deadline(*game));
            self = {{"actions", game_def::Json::array()}};
            Projection::player(*game, seat, self);
            require(!self.at("knowledge").empty() && self.at("knowledge").back().at("target") == target.seats[0], "pass cancelled committed inspection");
            return;
        }
        throw std::runtime_error("missing multi-skill actor");
    }
    void duel_and_departure(bool pk) {
        const auto definition = *make_definition(key(TemplateId::wolf_beauty_knight));
        SeatMap seats;
        for (SeatId seat = 0; seat < 12; ++seat)
            seats.emplace(seat, FIRST_PLAYER + seat);
        CommandError error{};
        auto now = TimePoint{};
        auto game = Game::create(definition, seats, 901, 17, now, error);
        require(game && error == CommandError::none, "duel table setup failed");
        const auto advance_to = [&](Phase phase) {
            for (int i = 0; i < 64 && game->phase() != phase; ++i) {
                const auto deadline = Projection::deadline(*game);
                require(deadline.has_value(), "duel unexpectedly ended match");
                now = *deadline;
                game->advance_time(now);
            }
            require(game->phase() == phase, "unexpected continuation after duel");
        };
        const auto view = [&](SeatId seat) {
            game_def::Json self{{"actions", game_def::Json::array()}};
            Projection::player(*game, seat, self);
            return self;
        };
        advance_to(Phase::day_speech);
        SeatId knight{}, good{};
        for (const auto& [seat, id] : seats) {
            (void)id;
            const auto self = view(seat);
            if (self.at("role") == "knight") knight = seat;
            if (self.at("role") == "villager") good = seat;
        }
        std::array<std::uint64_t, 12> sequences{};
        const auto act = [&](SeatId seat, PlayerAction action) {
            return game->process_command({game->identity(), game->window(), seats.at(seat), ++sequences[seat], now, std::move(action)}).error;
        };
        SeatId second = 0;
        while (second == good || second == knight)
            ++second;
        if (pk) {
            advance_to(Phase::exile_vote);
            for (const auto& [seat, id] : seats) {
                (void)id;
                require(act(seat, CastVote{seat % 2 ? good : second}) == CommandError::none, "tie setup rejected");
            }
            require(game->phase() == Phase::tie_speech, "two candidates did not tie");
        }
        require(act(knight, UseSkill{{}, SkillId::duel, SeatTargets{{good}, 1}}) == CommandError::none, "duel rejected");
        advance_to(pk ? Phase::tie_vote : Phase::exile_vote);
        const auto candidates = Projection::room(*game).at("vote").at("candidates");
        require(candidates.size() == (pk ? 2 : 11) && std::find(candidates.begin(), candidates.end(), good) != candidates.end(), "duel changed original vote");
        game->set_availability(seats.at(good), Availability::disconnected);
        require(Projection::room(*game).at("vote").at("candidates") == candidates, "temporary disconnect removed candidate");
        game->remove_members(std::array{seats.at(good)}, now);
        const auto remaining = Projection::room(*game).at("vote").at("candidates");
        require(remaining.size() + 1 == candidates.size() && std::find(remaining.begin(), remaining.end(), good) == remaining.end(), "departed candidate remains public");
        for (const auto& [seat, id] : seats) {
            (void)id;
            const auto self = view(seat);
            for (const auto& action : self.at("actions")) {
                if (action.at("action") != "vote") continue;
                const auto& targets = action.at("candidates");
                require(std::find(targets.begin(), targets.end(), good) == targets.end() && act(seat, CastVote{good}) == CommandError::invalid_target, "private vote still accepts departure");
                return;
            }
        }
        throw std::runtime_error("no voter remained");
    }
    void journal_retry() {
        RoomFeed feed;
        const auto original = std::make_shared<Stream>();
        feed.match_streams.emplace(FIRST_PLAYER, original);
        std::deque<RuleEvent> events{DeathAnnounced{0}, CardDealt{FIRST_PLAYER, RoleId::seer}, DeathAnnounced{1}};
        feed.reserve_member_slots();
        feed.stage_member("member_left", FIRST_PLAYER, 2);
        // Rejoining creates a new membership while the old private event is still pending.
        const auto replacement = feed.readers[FIRST_PLAYER].stream;
        const auto payload = [](std::string value) { return std::make_shared<const std::string>(std::move(value)); };
        bool fail = true;
        const auto rule = [&](const RuleEvent& event) {
            auto encoded = payload(Projection::encode(event).dump());
            // Arm after encoding so the next allocation belongs to EventLog::append.
            if (std::holds_alternative<CardDealt>(event) && std::exchange(fail, false)) allocation_test::fail_next_allocation();
            return encoded;
        };
        const auto notice = [&](const PendingNotice& n) { return payload(std::string(std::get<MemberNotice>(n.body).name)); };
        try {
            feed.flush_events(events, rule, notice);
            require(false, "journal failed to surface allocation failure");
        } catch (const std::bad_alloc&) {
            require(feed.shared->water == 1 && original->water == 0 && events.size() == 2, "failed suffix was consumed or numbered");
        }
        feed.flush_events(events, rule, notice);
        try {
            feed.finish([]() -> Payload { throw std::bad_alloc(); });
        } catch (const std::bad_alloc&) {
            require(!feed.terminal, "unpublished outcome was marked committed");
        }
        feed.finish([&] { return payload("outcome"); });
        feed.finish([&] { return payload("duplicate"); });
        const auto history = feed.log.read(feed.shared, 0);
        require(history.entries.size() == 4 && *history.entries[1].data == "member_left" && *history.entries[3].data == "outcome" && history.entries[3].seq == 4, "journal retry reordered or duplicated records");
        require(original->water == 1 && replacement->water == 0 && events.empty(), "private event followed a replacement membership");
    }
    void history() {
        EventLog log;
        const auto pub = std::make_shared<Stream>(), priv = std::make_shared<Stream>();
        pub->water = UINT64_MAX - 2;
        const auto body = std::make_shared<const std::string>("{}");
        for (int i = 0; i < 64; ++i)
            log.append(body, std::array{pub});
        auto exact = log.read(pub, UINT64_MAX - 2);
        require(!exact.truncated && exact.entries.size() == 64 && exact.entries[2].seq == 0, "modular 64-entry boundary");
        log.append(body, std::array{pub});
        require(log.read(pub, UINT64_MAX - 2).truncated, "65-entry window not truncated");
        for (std::size_t i = 0; i < LOG_CAPACITY; ++i)
            log.append(body, std::array{priv});
        const auto overwritten = log.read(pub, pub->water - 1);
        require(overwritten.truncated && overwritten.entries.empty(), "overwritten public record replayed");
        require(log.read(priv, priv->water + 1).truncated && log.read(priv, priv->water + 1).entries.size() == 64, "future cursor accepted");

        log.clear();
        const auto reader = std::make_shared<Stream>();
        log.grant_spectator_history(*reader);
        require(reader->water == 0 && !log.read(reader, 0).truncated, "empty observer history advanced a cursor");
        for (std::size_t i = 0; i < SYNC_WINDOW; ++i)
            log.append(std::make_shared<const std::string>(std::to_string(i)), std::array{priv}, true);
        log.append(body, std::array{reader});
        log.grant_spectator_history(*reader);
        auto granted = log.read(reader, 1);
        require(!granted.truncated && granted.entries.size() == 64 && *granted.entries.front().data == "0" && granted.entries.back().seq == 65, "grant reordered observations or renumbered prior private events");
        log.append(body, std::array{priv}, true);
        const auto later = std::make_shared<Stream>();
        log.grant_spectator_history(*later);
        granted = log.read(later, 0);
        require(granted.truncated && granted.entries.size() == 64 && *granted.entries.front().data == "1" && later->water == 65, "65 observer messages did not yield a truncated 64-message grant");
        for (std::size_t i = 0; i < LOG_CAPACITY; ++i)
            log.append(body, std::array{pub});
        const auto offline = std::make_shared<Stream>();
        log.grant_spectator_history(*offline);
        granted = log.read(offline, 0);
        require(granted.truncated && granted.entries.empty() && offline->water == 65, "expired observer history was retained by the index");
        log.append(body, std::array{offline}, true);
        require(!log.read(offline, 65).truncated && log.read(offline, 65).entries.front().seq == 66, "failed to resume after an empty truncated grant");
    }
} // namespace
int main() {
    try {
        require(SkillCatalog::initialize(), "skill registry startup");
        callbacks();
        failure_boundaries();
        election_progress();
        victory_group_validation();
        definition_errors();
        round_limit(false);
        round_limit(true);
        history();
        journal_retry();
        remaining_night_actions(false);
        remaining_night_actions(true);
        duel_and_departure(false);
        duel_and_departure(true);
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "%s\n", e.what());
        return 1;
    }
}
