#include "game.hpp"

#include <algorithm>
#include <limits>

namespace game_logic {
    std::string_view command_error_name(CommandError error) noexcept {
        constexpr std::array<std::string_view, static_cast<std::size_t>(CommandError::SIZE)> NAMES{
            "", "invalid_command", "invalid_template", "unsupported_rule", "not_participant",
            "spectator_forbidden", "wrong_game", "stale_window", "wrong_phase", "invalid_target",
            "skill_unavailable", "resource_exhausted", "duplicate_action", "deadline_passed",
            "game_not_running", "resource_error", "forbidden", "not_member", "seat_occupied",
            "not_ready", "game_running", "room_full", "room_closed", "ambiguous_skill", "message_too_large",
            "role_not_in_deck", "stale_configuration"
        };
        const auto index = static_cast<std::size_t>(error);
        return index < NAMES.size() ? NAMES[index] : "invalid_command";
    }

    void Game::assign_skill_ids(SeatId owner, SkillState& skill) {
        auto& ordinal = issued_skills_.at(owner);
        constexpr auto LIMIT = std::numeric_limits<std::uint64_t>::max();
        if (next_skill_instance_ == LIMIT || ordinal > (LIMIT - 1 - owner) / MAX_PLAYERS)
            throw RuleFailure{FailureKind::progression};
        // Each seat owns its residue class, including after a loan expires.
        skill.wire_id = 1 + owner + ordinal++ * MAX_PLAYERS;
        skill.instance_id = next_skill_instance_++;
    }

    Game::Game(GameDefinition definition, SeatMap seats, std::uint64_t random_seed)
        : definition_(std::move(definition)), rule_index_(definition_.game_template.rules), seats_(std::move(seats)), random_(random_seed) {}

    std::shared_ptr<Game> Game::create(GameDefinition definition, SeatMap seats, GameId game_id, std::uint64_t random_seed, TimePoint now, CommandError& error, std::optional<LockedCard> locked_card) noexcept {
        error = validate_definition(definition);
        if (error != CommandError::none) return {};
        std::shared_ptr<Game> game;
        try {
            if (seats.size() != definition.game_template.player_count) {
                error = CommandError::not_ready;
                return {};
            }
            std::set<PlayerId> identities;
            for (std::size_t index = 0; index < seats.size(); ++index)
                if (!seats.contains(static_cast<SeatId>(index)) || !identities.insert(seats.at(static_cast<SeatId>(index))).second) {
                    error = CommandError::invalid_target;
                    return {};
                }
            game = std::shared_ptr<Game>(new Game(std::move(definition), std::move(seats), random_seed));
            game->now_ = now;
            game->state_.game_id = game_id;
            std::vector<RoleId> deck;
            for (const auto& card : game->definition_.game_template.deck)
                deck.insert(deck.end(), card.count, card.role_id);
            if (locked_card) {
                if (!game->seats_.contains(locked_card->seat)) {
                    error = CommandError::invalid_target;
                    return {};
                }
                const auto card = std::ranges::find(deck, locked_card->role);
                if (card == deck.end()) {
                    error = CommandError::role_not_in_deck;
                    return {};
                }
                deck.erase(card);
            }
            // Shuffle only the unassigned cards so duplicate roles remain uniformly distributed.
            std::shuffle(deck.begin(), deck.end(), game->random_);
            if (locked_card) deck.insert(deck.begin() + locked_card->seat, locked_card->role);
            // Seats were validated as dense and are never reassigned, even after a permanent departure.
            game->state_.players.resize(game->seats_.size());
            for (const auto& [seat, id] : game->seats_) {
                const auto& role = role_definition(deck[seat]);
                auto& participant = game->state_.players[seat];
                participant.player_id = id;
                participant.dealt_role = participant.current_role = role.id;
                game->events_.emplace_back(CardDealt{id, role.id});
                participant.faction = participant.winning_faction = role.initial_faction;
                participant.observed_role = role.id;
                participant.victory_group = role.victory_group;
                for (const auto skill_id : role.initial_skills) {
                    const auto instance = game->grant_skill(seat, skill_id, SkillOrigin::role, {});
                    instance->native_unique_targets = role.unique_native_targets == skill_id;
                    instance->enhanced = role.enhanced_native == skill_id;
                }
            }
            const auto& rules = game->definition_.game_template.rules;
            game->victory_rules_.mode = rules.victory_mode;
            game->victory_rules_.fox_intercepts = rules.fox_intercepts_victory;
            for (const auto& participant : game->state_.players)
                game->victory_rules_.initial_groups.set(static_cast<std::size_t>(participant.victory_group));
            if (game->night_steps().empty()) {
                error = CommandError::invalid_template;
                return {};
            }
            game->election_.pending = game->definition_.game_template.rules.sheriff_enabled;
            game->state_.status = GameStatus::running;
            game->run_until_waiting(FlowStep::begin_night);
            if (game->status() == GameStatus::aborted) {
                error = CommandError::resource_error;
                return {};
            }
            error = CommandError::none;
            return game;
        } catch (...) {
            if (game) game->abort_failure();
            error = CommandError::resource_error;
            return {};
        }
    }

    PlayerState& Game::player(SeatId seat) {
        return state_.players.at(seat);
    }
    const PlayerState& Game::player(SeatId seat) const {
        return state_.players.at(seat);
    }
    std::optional<SeatId> Game::seat_of(PlayerId id) const noexcept {
        for (const auto& [seat, identity] : seats_)
            if (identity == id) return seat;
        return {};
    }
    std::shared_ptr<SkillState> Game::ready_skill(SeatId seat, SkillId id, bool at_night, std::optional<WindowId> use_window) const {
        for (const auto& skill : player(seat).skills)
            if (skill->skill_id == id && instance_ready(seat, skill, at_night, use_window)) return skill;
        return {};
    }
    std::shared_ptr<SkillState> Game::companion_skill(SeatId seat, const SkillState& source, SkillId id) const {
        for (const auto& skill : player(seat).skills)
            if (skill->skill_id == id && skill->origin == source.origin && skill->granted_by == source.granted_by && skill->origin_role == source.origin_role) return skill;
        return {};
    }
    bool Game::alive(SeatId seat) const {
        return election_eligible(seat) && player(seat).life != LifeState::pending_elimination;
    }
    bool Game::mutual_wolves(SeatId first, SeatId second) const {
        return player(first).known_wolves.contains(second) && player(second).known_wolves.contains(first);
    }
    bool Game::living_packmates(SeatId first, SeatId second) const {
        return first != second && alive(first) && alive(second) &&
               player(first).faction == WOLF_FACTION && player(second).faction == WOLF_FACTION &&
               mutual_wolves(first, second);
    }
    bool Game::election_eligible(SeatId seat) const {
        if (seat >= state_.players.size()) return false;
        const auto& participant = player(seat);
        return participant.in_play() && (night_.dawn_committed || !participant.death_announced);
    }
    bool Game::skill_ready(SeatId seat, SkillId id, bool at_night) const {
        return static_cast<bool>(ready_skill(seat, id, at_night));
    }
    bool Game::in_night_step(NightStep step) const {
        return phase() == Phase::night_actions && night_.index < night_steps().size() && night_steps()[night_.index] == step;
    }
    std::vector<SeatId> Game::living(bool voting) const {
        std::vector<SeatId> result;
        for (const auto& [seat, id] : seats_) {
            (void)id;
            if (alive(seat) && (!voting || player(seat).can_vote)) result.push_back(seat);
        }
        return result;
    }
    Duration Game::duration(Phase phase) const {
        const auto index = static_cast<std::size_t>(phase);
        if (index >= rule_index_.durations.size() || rule_index_.durations[index] == Duration::zero()) throw RuleFailure{FailureKind::configuration};
        return rule_index_.durations[index];
    }
    void Game::reveal(SeatId seat) {
        auto& owner = player(seat);
        if (owner.role_revealed) return;
        owner.role_revealed = true;
        events_.emplace_back(CardRevealed{seat, owner.current_role});
    }
    void Game::open_window(Phase phase, Duration timeout, std::optional<SeatId> speaker) {
        if (state_.phase.window_id == std::numeric_limits<WindowId>::max() || now_ > TimePoint::max() - timeout) throw RuleFailure{FailureKind::progression};
        window_ = {};
        ++state_.phase.window_id;
        state_.phase.phase = phase;
        window_.deadline = now_ + timeout;
        window_.opening = WindowOpened{window(), phase, state_.phase.day, state_.phase.night, speaker};
        window_.opening_event_index = events_.size();
        window_.started = now_;
        if (phase == Phase::night_actions) {
            const auto step = night_steps()[night_.index];
            night_.windows.emplace(state_.phase.window_id, step);
            if (step == NightStep::witch)
                for (const auto& [seat, identity] : seats_) {
                    (void)identity;
                    if (alive(seat) && skill_ready(seat, SkillId::antidote, true))
                        learn(seat, window(), WitchWounds{antidote_targets()});
                }
        }
    }
    std::optional<SeatId> Game::current_actor() const noexcept {
        if (window_.choice_actor) return window_.choice_actor;
        if (day_.speaking && day_.speaking->next_index < day_.speaking->order.count)
            return day_.speaking->order.seats[day_.speaking->next_index];
        return {};
    }

    CommandError Game::validate_command(const PlayerCommand& command, SeatId& seat) const {
        if (state_.status != GameStatus::running) return CommandError::game_not_running;
        if (command.game_id != state_.game_id) return CommandError::wrong_game;
        const auto found = seat_of(command.actor);
        if (!found) return CommandError::not_participant;
        seat = *found;
        const auto& actor = player(seat);
        if (actor.availability != Availability::present) return CommandError::not_participant;
        if (command.window_id != state_.phase.window_id || command.received_at < window_.started) return CommandError::stale_window;
        if (window_.deadline && command.received_at >= *window_.deadline) return CommandError::deadline_passed;
        if (actor.last_command_sequence && command.sequence <= *actor.last_command_sequence) return CommandError::duplicate_action;
        return CommandError::none;
    }

    void Game::advance_time(TimePoint now) noexcept {
        try {
            if (driving_) throw RuleFailure{FailureKind::progression};
            if (now < now_) return;
            now_ = now;
            if (state_.status == GameStatus::running && window_.deadline && now >= *window_.deadline) {
                // Automatic closure after loss of eligibility is not a timeout.
                for (const auto& decision : window_.decisions)
                    for (std::uint8_t i = 0; i < decision.actors.count; ++i)
                        remember_decision(decision.actors.seats[i], {decision.id, Choice::none, {}});
                run_until_waiting(FlowStep::close_window);
            }
        } catch (...) {
            abort_failure();
        }
    }
    void Game::set_availability(PlayerId id, Availability availability) noexcept {
        if (availability != Availability::present && availability != Availability::disconnected) return;
        const auto seat = seat_of(id);
        if (seat && player(*seat).availability != Availability::removed) player(*seat).availability = availability;
    }
    // Called only from a catch block. The failure record itself cannot allocate.
    void Game::record_failure(std::source_location site) noexcept {
        auto kind = FailureKind::invalid_state;
        try {
            throw;
        } catch (const RuleFailure& failure) {
            kind = failure.kind;
            site = failure.location;
        } catch (const std::bad_alloc&) {
            kind = FailureKind::allocation;
        } catch (...) {
            // Unclassified internal exceptions still retain the active step and command.
        }
        failure_ = GameFailure{identity(), window(), phase(), step_, kind, site, active_actor_, active_skill_};
    }

    void Game::abort_failure(std::source_location site) noexcept {
        record_failure(site);
        driving_ = false;
        abort(EndReason::resource_failure);
    }

    void Game::abort(EndReason reason) noexcept {
        if (state_.status != GameStatus::running) return;
        state_.status = GameStatus::aborted;
        state_.phase.phase = Phase::finished;
        window_.deadline.reset();
        state_.outcome.emplace();
        if (reason == EndReason::victory || reason == EndReason::round_limit_draw || reason >= EndReason::SIZE)
            reason = EndReason::administrator_abort;
        state_.outcome->reason = reason;
        day_.voting.reset();
        day_.speaking.reset();
        window_.choice_actor.reset();
        window_.decisions.clear();
        while (!resolution_.pending_skills.empty())
            resolution_.pending_skills.pop();
        night_.intents.clear();
        death_batch_.clear();
        // The owner publishes the terminal reason after the settlement completes.
    }
} // namespace game_logic
