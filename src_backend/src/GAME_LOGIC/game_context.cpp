#include "game_context.hpp"

#include <algorithm>
#include <atomic>
#include <charconv>
#include <limits>

#include "../GAME_NET/game_protocol.hpp"
#include "../GAME_RT/olroom_model_roomcontext.hpp"
#include "../GAME_SYNC/game_clock.hpp"
#include "skills/skill_registry.hpp"
#include "templates/template_config.hpp"

namespace olroom {
    using namespace game_logic;
    namespace {
        using Json = game_def::Json;
        // This atomic allocates identities only; queues publish match state, and workers never share it.
        std::atomic<GameId> next_game_id{0};
        bool fields(const Json& data, std::initializer_list<std::string_view> allowed) {
            for (const auto& [name, value] : data.items()) {
                (void)value;
                if (std::find(allowed.begin(), allowed.end(), name) == allowed.end()) return false;
            }
            return true;
        }
        bool integer(const Json& value, std::uint64_t maximum, std::uint64_t& result) {
            if (!value.is_number_integer() || (value.is_number_integer() && !value.is_number_unsigned() && value.get<std::int64_t>() < 0)) return false;
            result = value.get<std::uint64_t>();
            return result <= maximum;
        }
        bool optional_seat(const Json& data, std::string_view key, std::optional<SeatId>& result) {
            const auto found = data.find(std::string(key));
            if (found == data.end()) return false;
            if (found->is_null()) {
                result.reset();
                return true;
            }
            std::uint64_t seat{};
            if (!integer(*found, MAX_PLAYERS - 1, seat)) return false;
            result = static_cast<SeatId>(seat);
            return true;
        }
        bool read_targets(const Json& data, SeatTargets& targets, std::string_view key = "targets") {
            const auto found = data.find(std::string(key));
            if (found == data.end() || !found->is_array() || found->size() > MAX_PLAYERS) return false;
            for (const auto& value : *found) {
                std::uint64_t seat{};
                if (!integer(value, MAX_PLAYERS - 1, seat)) return false;
                targets.seats[targets.count++] = static_cast<SeatId>(seat);
            }
            return true;
        }
    } // namespace

    bool GameContext::manages(game_def::RequestPermission permission) noexcept {
        return permission == game_def::RequestPermission::HOST || permission == game_def::RequestPermission::ADMIN;
    }
    RoomMemberSeat* GameContext::member(PlayerId id) noexcept {
        const auto found = std::find_if(seats_.members.begin(), seats_.members.end(), [id](const auto& entry) { return entry.player_id == id; });
        return found == seats_.members.end() ? nullptr : &*found;
    }
    CommandResult GameContext::add_member(PlayerId id) noexcept {
        if (member(id)) return {CommandError::none, false};
        if (seats_.members.size() >= MAX_PLAYERS) return {CommandError::room_full, false};
        try {
            if (running()) feed_.reserve_member_slots();
            if (feed_.last_stream_id == std::numeric_limits<std::uint64_t>::max()) return {CommandError::resource_error, false};
            auto [reader, inserted] = feed_.readers.try_emplace(id);
            reader->second.stream_id = ++feed_.last_stream_id;
            feed_.changed = true;
            try {
                seats_.members.push_back({id, {}, false, Availability::present});
            } catch (...) {
                if (inserted) feed_.readers.erase(reader);
                throw;
            }
            return {CommandError::none, true};
        } catch (...) {
            return {CommandError::resource_error, false};
        }
    }
    void GameContext::set_presence(PlayerId id, bool present) noexcept {
        if (auto* entry = member(id)) {
            const auto availability = present ? Availability::present : Availability::disconnected;
            if (entry->availability != availability) feed_.changed = true;
            entry->availability = availability;
        }
        if (running()) game_->set_availability(id, present ? Availability::present : Availability::disconnected);
    }
    void GameContext::remove_members(std::span<const PlayerId> identities, TimePoint now) noexcept {
        publish_game_phase();
        for (const auto id : identities) {
            feed_.readers.erase(id);
            feed_.changed = true;
            if (auto* entry = member(id); entry && entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
            std::erase_if(seats_.members, [id](const auto& entry) { return entry.player_id == id; });
        }
        if (game_) {
            game_->remove_members(identities, now);
            try {
                collect_events();
            } catch (...) {
                feed_.changed = true;
            }
        }
        reset_preparation();
        publish_game_phase();
    }
    RoomSummary GameContext::summary() const noexcept {
        static_assert(TEMPLATE_CATALOG.size() < RoomSummary::RUNNING_FLAG);
        const auto tag = static_cast<std::uint8_t>(preset_index_ | (running() ? RoomSummary::RUNNING_FLAG : 0));
        auto free = static_cast<std::uint16_t>((1u << selected_->game_template.player_count) - 1u);
        for (const auto& [seat, id] : seats_.playing_seats)
            free &= static_cast<std::uint16_t>(~(1u << seat));
        return {static_cast<std::uint8_t>(seats_.members.size()), static_cast<std::uint8_t>(seats_.playing_seats.size()), selected_->game_template.player_count, tag, free};
    }
    GameContext::StartRequirements GameContext::start_requirements() const noexcept {
        StartRequirements result;
        for (SeatId seat = 0; seat < selected_->game_template.player_count; ++seat)
            if (!seats_.playing_seats.contains(seat)) result.empty.seats[result.empty.count++] = seat;
        for (const auto& entry : seats_.members) {
            if (!entry.seat_id) continue;
            const auto bound = std::find_if(room_.members_.begin(), room_.members_.end(), [&](const auto& m) {
                return m.membership->session->user->user_id == entry.player_id;
            });
            if (entry.availability != Availability::present || bound == room_.members_.end() || !game_def::is_online(bound->membership->session, bound->endpoint))
                result.offline.seats[result.offline.count++] = *entry.seat_id;
            if (!entry.ready) result.unready.seats[result.unready.count++] = *entry.seat_id;
        }
        return result;
    }
    void GameContext::reset_preparation() noexcept {
        if (!running() && !preparation_reset_) {
            for (auto& entry : seats_.members)
                entry.ready = false;
            preparation_reset_ = true;
            deck_reset_at_ = feed_.version + 1;
        }
    }
    CommandResult GameContext::process_lobby(PlayerId actor, game_def::RequestPermission permission, const LobbyAction& action, TimePoint now) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, false};
        if (running()) return {CommandError::game_running, false};
        try {
            auto* entry = member(actor);
            if (const auto* start = std::get_if<Start>(&action)) {
                if (!manages(permission)) return {CommandError::forbidden, false};
                std::optional<LockedCard> card;
                if (start->locked_role) {
                    if (permission != game_def::RequestPermission::ADMIN) return {CommandError::forbidden, false};
                    if (!entry || !entry->seat_id) return {CommandError::spectator_forbidden, false};
                    card = LockedCard{*entry->seat_id, *start->locked_role};
                }
                if (!start_requirements().satisfied()) return {CommandError::not_ready, false};

                auto id = next_game_id.load(std::memory_order_relaxed);
                do {
                    if (id == std::numeric_limits<GameId>::max()) return {CommandError::resource_error, false};
                } while (!next_game_id.compare_exchange_weak(id, id + 1, std::memory_order_relaxed));
                std::uint64_t seed{};
                if (!room_.seed_generator_) return {CommandError::resource_error, false};
                const auto uuid = (*room_.seed_generator_)();
                // UUID bytes outside the version and variant provide 64 random seed bits.
                for (const auto offset : {0, 12})
                    for (int i = 0; i < 4; ++i)
                        seed = (seed << 8) | uuid.data()[offset + i];
                CommandError error{};
                auto game = Game::create(*selected_, seats_.playing_seats, id, seed, now, error, card);
                if (!game) return {error, false};
                // Allocate the frozen roster and configuration before replacing the previous result or journal.
                auto configuration = configuration_;
                auto roster = Json::array();
                for (const auto& [seat, player_id] : seats_.playing_seats) {
                    const auto bound = std::find_if(room_.members_.begin(), room_.members_.end(), [&](const auto& m) {
                        return m.membership->session->user->user_id == player_id;
                    });
                    const auto& user = *bound->membership->session->user;
                    const auto& name = user.display_name;
                    roster.push_back({{"seat", seat}, {"user_id", std::to_string(player_id)}, {"display_name", std::string(name.data(), name.size())}});
                    if (user.avatar) roster.back()["avatar"] = *user.avatar;
                }
                begin_log();
                dealt_configuration_.swap(configuration);
                dealt_roster_.swap(roster);
                game_ = std::move(game);
                preparation_reset_ = false;
                if (!publish_game_phase()) return {CommandError::room_closed, true};
                return {CommandError::none, true};
            }
            if (!entry) return {CommandError::not_member, false};
            if (const auto* sit = std::get_if<Sit>(&action)) {
                if (sit->seat >= selected_->game_template.player_count) return {CommandError::invalid_target, false};
                if (entry->seat_id == sit->seat) return {CommandError::none, false};
                if (seats_.playing_seats.contains(sit->seat)) return {CommandError::seat_occupied, false};
                // Allocate the destination before releasing the old seat, preserving state on failure.
                seats_.playing_seats.emplace(sit->seat, actor);
                if (entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
                entry->seat_id = sit->seat;
                entry->ready = false;
                return {CommandError::none, true};
            }
            if (std::holds_alternative<Spectate>(action)) {
                const bool changed = entry->seat_id.has_value();
                if (entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
                entry->seat_id.reset();
                entry->ready = false;
                return {CommandError::none, changed};
            }
            if (const auto* preparation = std::get_if<SetReady>(&action)) {
                if (!entry->seat_id) return {CommandError::spectator_forbidden, false};
                if (entry->availability != Availability::present) return {CommandError::not_ready, false};
                const bool changed = entry->ready != preparation->ready;
                entry->ready = preparation->ready;
                return {CommandError::none, changed};
            }
            return {CommandError::invalid_command, false};
        } catch (...) {
            return {CommandError::resource_error, false};
        }
    }
    CommandResult GameContext::process_command(const PlayerCommand& command) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, false};
        const auto* entry = member(command.actor);
        if (!entry) return {CommandError::not_member, false};
        if (!entry->seat_id) return {CommandError::spectator_forbidden, false};
        if (!game_) return {CommandError::game_not_running, false};
        const auto window = game_->window();
        const auto phase = game_->phase();
        const auto result = game_->process_command(command, game_sync::game_now());
        if (result.state_changed) {
            const bool personal = (phase == Phase::night_actions && (std::holds_alternative<UseSkill>(command.action) || std::holds_alternative<PassAction>(command.action))) ||
                                  std::holds_alternative<CastVote>(command.action) ||
                                  (phase == Phase::collaboration && std::holds_alternative<DecisionResponse>(command.action));
            if (personal && running() && game_->window() == window) {
                feed_.readers.at(command.actor).full = true;
                if (result.wolf_vote_changed)
                    for (auto& [id, reader] : feed_.readers)
                        if (reader.match_seat && game_->living_packmates(*entry->seat_id, *reader.match_seat)) reader.full = true;
            } else
                feed_.changed = true;
        }
        reset_preparation();
        if (!publish_game_phase()) return {CommandError::room_closed, true};
        return result;
    }
    CommandResult GameContext::process_request(std::uint64_t room_id, game_def::RequestPermission permission, std::shared_ptr<const game_def::RoomRequest> request, Json& receipt) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, false};
        const bool was_running = running();
        const auto result = execute_request(room_id, permission, std::move(request), receipt);
        if (!was_running) feed_.changed |= result.state_changed;
        try {
            if (game_) collect_events();
        } catch (...) {
            feed_.changed = true; // Retained events will be retried independently of command acceptance.
        }
        if (!publish_game_phase()) return {CommandError::room_closed, result.state_changed};
        return result;
    }
    CommandResult GameContext::execute_request(std::uint64_t room_id, game_def::RequestPermission permission, std::shared_ptr<const game_def::RoomRequest> request, Json& receipt) noexcept {
        constexpr CommandResult INVALID{CommandError::invalid_command, false};
        try {
            if (!request || !request->request || !request->session || !request->session->user) return INVALID;
            if (permission != game_def::RequestPermission::ADMIN &&
                (!request->membership || request->membership->room_id != room_id)) return {CommandError::not_member, false};
            const auto actor = request->session->user->user_id;
            const auto& data = request->request->data;
            if (!data.is_object() || !data.contains("action") || !data["action"].is_string()) return INVALID;
            const auto& action = data["action"].get_ref<const std::string&>();
            const auto now = request->request->game_received_at;
            if (action == "spectator_chat") {
                if (!fields(data, {"action", "text"}) || !data.contains("text") || !data["text"].is_string()) return INVALID;
                auto result = process_spectator_chat(actor, data["text"].get_ref<const std::string&>());
                if (result.error != CommandError::none) return {result.error, false};
                result.message->avatar = request->session->user->avatar;
                if (result.message->game_id)
                    stage_chat(prepare_notice(), std::move(*result.message));
                else
                    deliver_idle_chat(*result.message);
                return {CommandError::none, false};
            }
            if (action == "game_chat") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence", "text", "decision_id"}) || !data.contains("text") || !data["text"].is_string()) return INVALID;
                GameChatCommand command;
                command.actor = actor;
                command.received_at = now;
                if (!game_def::read_id(data, "game_id", command.game_id) || !game_def::read_id(data, "window_id", command.window_id) || !game_def::read_id(data, "sequence", command.sequence)) return INVALID;
                if (data.contains("decision_id")) {
                    DecisionId decision{};
                    if (!game_def::read_id(data, "decision_id", decision)) return INVALID;
                    command.decision_id = decision;
                }
                command.text = data["text"].get_ref<const std::string&>();
                if (!game_) return {CommandError::game_not_running, false};
                // Reserve the journal slot and audience before accepting the player's sequence.
                auto& notice = prepare_notice();
                auto result = process_game_chat(command);
                if (!result.message) {
                    feed_.notices.pop_back();
                    return {result.error, false};
                }
                result.message->avatar = request->session->user->avatar;
                stage_chat(notice, std::move(*result.message));
                return {CommandError::none, false};
            }
            if (action == "template_catalog" || action == "get_template") {
                if (!fields(data, action == "template_catalog" ? std::initializer_list<std::string_view>{"action"} : std::initializer_list<std::string_view>{"action", "preset"})) return INVALID;
                if (action == "template_catalog")
                    receipt["catalog"] = template_catalog();
                else if (!data.contains("preset"))
                    receipt["configuration"] = configuration_;
                else {
                    if (!data["preset"].is_string()) return INVALID;
                    const auto& presets = preset_configurations();
                    const auto it = presets.find(data["preset"].get_ref<const std::string&>());
                    if (it == presets.end()) return {CommandError::invalid_template, false};
                    receipt["configuration"] = *it;
                }
                return {CommandError::none, false};
            }
            if (action == "set_template") {
                if (running()) return {CommandError::game_running, false};
                if (!manages(permission)) return {CommandError::forbidden, false};
                const auto result = configure(data, receipt);
                if (result.error == CommandError::none && request->endpoint && request->request->request_id) {
                    const auto reader = feed_.readers.find(actor);
                    if (reader != feed_.readers.end())
                        reader->second.last_template_request = game_sync::AppliedTemplateRequest{request->endpoint->connection_id, *request->request->request_id};
                }
                return result;
            }
            if (action == "sit") {
                std::uint64_t seat{};
                if (!fields(data, {"action", "seat"}) || !data.contains("seat") || !integer(data["seat"], MAX_PLAYERS - 1, seat)) return INVALID;
                return process_lobby(actor, permission, Sit{static_cast<SeatId>(seat)}, now);
            }
            if (action == "start") {
                if (!fields(data, {"action", "locked_role", "observed_version"})) return INVALID;
                Start start;
                if (const auto role = data.find("locked_role"); role != data.end()) {
                    if (permission != game_def::RequestPermission::ADMIN) return {CommandError::forbidden, false};
                    if (!role->is_string()) return INVALID;
                    const auto found = std::ranges::find(ROLE_CATALOG, role->get_ref<const std::string&>(), &RoleMetadata::key);
                    if (found == ROLE_CATALOG.end()) return {CommandError::role_not_in_deck, false};
                    start.locked_role = found->id;
                }
                if (data.contains("observed_version")) {
                    std::uint64_t version{};
                    if (!start.locked_role || !game_def::read_id(data, "observed_version", version)) return INVALID;
                    if (version < deck_reset_at_ || version > feed_.version) return {CommandError::stale_configuration, false};
                }
                return process_lobby(actor, permission, start, game_sync::game_now());
            }
            if (action == "spectate" || action == "ready" || action == "unready") {
                if (!fields(data, {"action"})) return INVALID;
                if (action == "spectate") return process_lobby(actor, permission, Spectate{}, now);
                return process_lobby(actor, permission, SetReady{action == "ready"}, now);
            }
            PlayerCommand command;
            command.actor = actor;
            command.received_at = now;
            if (!game_def::read_id(data, "game_id", command.game_id) || !game_def::read_id(data, "window_id", command.window_id) || !game_def::read_id(data, "sequence", command.sequence)) return INVALID;
            if (action == "use_skill") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence", "skill_instance_id", "targets", "selected_skill", "helpers", "direction"})) return INVALID;
                UseSkill use;
                std::uint64_t instance_id{};
                if (!game_def::read_id(data, "skill_instance_id", instance_id) || !read_targets(data, use.targets)) return INVALID;
                if (!game_) return {CommandError::game_not_running, false};
                use.instance_id = instance_id;
                const auto registry = SkillCatalog::registry();
                if (data.contains("selected_skill")) {
                    if (!data["selected_skill"].is_string()) return INVALID;
                    for (const auto& [id, definition] : *registry)
                        if (definition.key == data["selected_skill"].get_ref<const std::string&>()) use.selected_skill = id;
                    if (!use.selected_skill) return INVALID;
                }
                if (data.contains("helpers") && !read_targets(data, use.helpers, "helpers")) return INVALID;
                if (data.contains("direction")) {
                    if (!data["direction"].is_string()) return INVALID;
                    const auto& direction = data["direction"].get_ref<const std::string&>();
                    if (direction == "clockwise")
                        use.direction = Choice::clockwise;
                    else if (direction == "counterclockwise")
                        use.direction = Choice::counterclockwise;
                    else
                        return INVALID;
                }
                command.action = use;
            } else if (action == "vote") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence", "target"})) return INVALID;
                std::optional<SeatId> target;
                if (!optional_seat(data, "target", target)) return INVALID;
                command.action = CastVote{target};
            } else if (action == "end_speech" || action == "pass") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence"})) return INVALID;
                if (action == "end_speech")
                    command.action = EndSpeech{};
                else
                    command.action = PassAction{};
            } else if (action == "sheriff_candidacy") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence", "standing"}) || !data.contains("standing") || !data["standing"].is_boolean()) return INVALID;
                command.action = SheriffCandidacy{data["standing"].get<bool>()};
            } else if (action == "decision") {
                if (!fields(data, {"action", "game_id", "window_id", "sequence", "decision_id", "choice", "targets"}) || !data.contains("choice") || !data["choice"].is_string()) return INVALID;
                DecisionResponse answer;
                if (!game_def::read_id(data, "decision_id", answer.decision_id) || !read_targets(data, answer.targets)) return INVALID;
                const auto& choice = data["choice"].get_ref<const std::string&>();
                if (choice == "clockwise")
                    answer.choice = Choice::clockwise;
                else if (choice == "counterclockwise")
                    answer.choice = Choice::counterclockwise;
                else if (choice == "accept")
                    answer.choice = Choice::accept;
                else if (choice == "reject")
                    answer.choice = Choice::reject;
                else
                    return INVALID;
                command.action = answer;
            } else
                return INVALID;
            return process_command(command);
        } catch (...) {
            return {CommandError::resource_error, false};
        }
    }
    void GameContext::advance_time(TimePoint now) noexcept {
        if (!publish_game_phase()) return;
        if (game_) game_->advance_time(now);
        reset_preparation();
        publish_game_phase();
        publish(now);
    }
    bool GameContext::abort(EndReason reason) noexcept {
        if (!publish_game_phase()) return false;
        if (game_) {
            game_->abort(reason);
            try {
                collect_events();
            } catch (...) {
                feed_.changed = true;
            }
        }
        reset_preparation();
        return publish_game_phase();
    }
    bool GameContext::publish_game_phase() noexcept {
        auto phase = room_.phase_.load(std::memory_order_relaxed);
        const auto desired = running() ? RoomContext::Phase::running : RoomContext::Phase::idle;
        // Publish lifecycle only, not mutable match data. Concurrent closure always wins
        // the CAS; only this owner worker may inspect or modify the match itself.
        while (RoomContext::is_open_phase(phase)) {
            if (phase == desired || room_.phase_.compare_exchange_weak(phase, desired, std::memory_order_relaxed)) return true;
        }
        if (game_) game_->abort(EndReason::room_closed);
        reset_preparation();
        return false;
    }
} // namespace olroom
