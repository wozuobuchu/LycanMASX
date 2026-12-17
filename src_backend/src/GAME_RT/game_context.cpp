#include "game_context.hpp"
#include "../GAME_NET/template_config.hpp"
#include "../GAME_SYNC/publication.hpp"
#include <limits>
namespace olroom {
    using namespace game_logic;
    using game_def::Json;
    namespace {
        // The worker publishes game state separately. Only identity uniqueness needs this atomic.
        std::atomic<GameId> next_game_id{0};
    } // namespace
    static_assert(TEMPLATE_CATALOG.front().id == TemplateId::standard && TEMPLATE_CATALOG.size() <= UINT8_MAX);
    bool GameContext::initialize() noexcept {
        try {
            // Prepare immutable preset documents before starting any room workers.
            (void)game_net::default_definition();
            (void)game_net::preset_configurations();
            (void)game_net::template_catalog();
            return true;
        } catch (...) {
            return false;
        }
    }
    GameContext::GameContext(RoomAccess room) : room_(room) {}
    void GameContext::collect() noexcept {
        try {
            feed_.collect(game_.get(), room_.room_id);
        } catch (...) {
            feed_.changed = true;
        }
    }
    CommandResult GameContext::add_member(PlayerId id) noexcept {
        if (lobby_.member(id)) return {CommandError::none, false};
        if (lobby_.seats().members.size() >= MAX_PLAYERS) return {CommandError::room_full, false};
        try {
            if (running()) feed_.reserve_member_slots();
            if (feed_.last_stream_id == std::numeric_limits<std::uint64_t>::max()) return {CommandError::resource_error, false};
            auto [reader, inserted] = feed_.readers.try_emplace(id);
            reader->second.stream_id = ++feed_.last_stream_id;
            feed_.changed = true;
            try {
                lobby_.add(id);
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
        feed_.changed |= lobby_.set_presence(id, present);
        if (running()) game_->set_availability(id, present ? Availability::present : Availability::disconnected);
    }
    void GameContext::remove_members(std::span<const PlayerId> identities, TimePoint now) noexcept {
        publish_game_phase();
        for (const auto id : identities) {
            feed_.readers.erase(id);
            feed_.changed = true;
            lobby_.remove(id);
        }
        if (game_) {
            game_->remove_members(identities, now);
            collect();
        }
        if (!running()) lobby_.settled(feed_.version + 1);
        publish_game_phase();
    }
    void GameContext::notify(std::string_view event, PlayerId player) noexcept {
        feed_.changed = true;
        if (running()) {
            feed_.stage_member(event, player, feed_.committed_rules + game_->pending_events().size());
            return;
        }
        feed_.stage_idle(event, player, room_.room_id);
    }

    std::string_view GameContext::request_view(PlayerId id, std::uint64_t generation, const game_def::Request& request, Json& receipt) {
        auto& reader = feed_.readers.at(id);
        reader.bind_generation(generation);
        receipt["after_version"] = std::to_string(feed_.version);
        if (request.operation == game_def::Operation::room_snapshot) {
            reader.requested = true;
            return {};
        }
        const auto sync = game_net::decode_sync(request.data);
        if (!sync) return "invalid_request";
        if (reader.sync.size() == game_sync::Reader::SYNC_CAPACITY) return "busy";
        reader.sync.push_back(*sync);
        return {};
    }
    CommandResult GameContext::start_match(PlayerId actor, game_def::RequestPermission permission, const game_net::Start& start) {
        if (start.observed_version && (*start.observed_version < lobby_.reset_version() || *start.observed_version > feed_.version)) return {CommandError::stale_configuration, false};
        const auto now = game_sync::game_now();
        if (running()) return {CommandError::game_running, false};
        if (!game_def::manages_lobby(permission)) return {CommandError::forbidden, false};
        const auto* entry = lobby_.member(actor);
        std::optional<LockedCard> card;
        if (start.locked_role) {
            if (!entry || !entry->seat_id) return {CommandError::spectator_forbidden, false};
            card = LockedCard{*entry->seat_id, *start.locked_role};
        }
        if (!lobby_.start_requirements(room_).satisfied()) return {CommandError::not_ready, false};

        auto id = next_game_id.load(std::memory_order_relaxed);
        do {
            if (id == std::numeric_limits<GameId>::max()) return {CommandError::resource_error, false};
        } while (!next_game_id.compare_exchange_weak(id, id + 1, std::memory_order_relaxed));
        std::uint64_t seed{};
        if (!room_.seed_generator) return {CommandError::resource_error, false};
        const auto uuid = (*room_.seed_generator)();
        // UUID bytes outside the version and variant provide 64 random seed bits.
        for (const auto offset : {0, 12})
            for (int i = 0; i < 4; ++i)
                seed = (seed << 8) | uuid.data()[offset + i];
        CommandError error{};
        auto game = Game::create(lobby_.definition(), lobby_.seats().playing_seats, id, seed, now, error, card);
        if (!game) return {error, false};
        feed_.begin(room_, lobby_, game_.get());
        game_ = std::move(game);
        lobby_.started();
        return {CommandError::none, true};
    }
    CommandResult GameContext::process_command(const PlayerCommand& command) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, false};
        const auto* entry = lobby_.member(command.actor);
        if (!entry) return {CommandError::not_member, false};
        if (!entry->seat_id) return {CommandError::spectator_forbidden, false};
        if (!game_) return {CommandError::game_not_running, false};
        const auto result = game_->process_command(command, game_sync::game_now());
        if (result.state_changed) {
            if (!result.private_updates.count)
                feed_.changed = true;
            else
                for (auto& [id, reader] : feed_.readers)
                    if (reader.match_seat && result.private_updates.contains(*reader.match_seat)) reader.full = true;
        }
        return result;
    }
    struct GameContext::Dispatch {
        GameContext& owner;
        const game_def::RoomRequest& request;
        const game_net::RequestContext& caller;
        Json& receipt;
        CommandResult operator()(CommandError error) const { return {error, false}; }
        CommandResult operator()(const PlayerCommand& command) const { return owner.process_command(command); }
        CommandResult operator()(game_net::Catalog) const {
            receipt["catalog"] = game_net::template_catalog();
            return {CommandError::none, false};
        }
        CommandResult operator()(game_net::GetTemplate query) const {
            receipt["configuration"] = query.preset ? game_net::preset_configurations()[static_cast<std::size_t>(*query.preset) - 1] : owner.lobby_.configuration();
            return {CommandError::none, false};
        }
        CommandResult operator()(const game_net::ApplyTemplate& apply) const {
            auto& feed = owner.feed_;
            const auto actor = caller.actor;
            const auto result = owner.lobby_.configure(apply, receipt, feed.version + 1);
            if (result.error == CommandError::none && request.endpoint && request.request->request_id) {
                const auto reader = feed.readers.find(actor);
                if (reader != feed.readers.end())
                    reader->second.last_template_request = game_sync::AppliedTemplateRequest{request.endpoint->connection_id, *request.request->request_id};
            }
            return result;
        }
        CommandResult operator()(const game_net::Start& start) const { return owner.start_match(caller.actor, caller.permission, start); }
        CommandResult operator()(game_net::SpectatorChat chat) const {
            auto result = owner.process_spectator_chat(caller.actor, chat.text);
            if (!result.message) return {result.error, false};
            result.message->avatar = request.session->user->avatar;
            if (result.message->game_id)
                owner.feed_.stage_chat(owner.feed_.prepare_notice(*owner.game_), std::move(*result.message));
            else
                game_sync::RoomFeed::deliver_idle_chat(owner.room_, *result.message);
            return {CommandError::none, false};
        }
        CommandResult operator()(const GameChatCommand& command) const {
            if (!owner.game_) return {CommandError::game_not_running, false};
            // Reserve both the journal node and its audience before accepting a sequence.
            auto& notice = owner.feed_.prepare_notice(*owner.game_);
            auto result = owner.process_game_chat(command);
            if (!result.message) {
                owner.feed_.notices.pop_back();
                return {result.error, false};
            }
            result.message->avatar = request.session->user->avatar;
            owner.feed_.stage_chat(notice, std::move(*result.message));
            return {CommandError::none, false};
        }
        template <class T>
        CommandResult operator()(T change) const {
            if (caller.running) return {CommandError::game_running, false};
            return owner.lobby_.change(caller.actor, change);
        }
    };
    CommandResult GameContext::process_request(game_def::RequestPermission permission, const game_def::RoomRequest& request, Json& receipt) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, false};
        if (permission != game_def::RequestPermission::ADMIN && (!request.membership || request.membership->room_id != room_.room_id)) return {CommandError::not_member, false};
        const auto& input = *request.request;
        const game_net::RequestContext caller{request.session->user->user_id, permission, input.game_received_at, running(), bool(game_)};
        CommandResult result{};
        try {
            const auto command = game_net::decode_action(input.data, caller, receipt);
            result = std::visit(Dispatch{*this, request, caller, receipt}, command);
        } catch (...) {
            return {CommandError::resource_error, false};
        }
        if (!caller.running) feed_.changed |= result.state_changed;
        if (!running()) lobby_.settled(feed_.version + 1);
        collect();
        if (!publish_game_phase()) return {CommandError::room_closed, result.state_changed};
        return result;
    }
    void GameContext::advance_time(TimePoint now) noexcept {
        if (!publish_game_phase()) return;
        if (game_) game_->advance_time(now);
        if (!running()) lobby_.settled(feed_.version + 1);
        publish_game_phase();
        game_sync::publish(room_, lobby_, game_.get(), feed_, now);
    }
    bool GameContext::abort(EndReason reason) noexcept {
        if (!publish_game_phase()) return false;
        if (game_) {
            game_->abort(reason);
            collect();
        }
        if (!running()) lobby_.settled(feed_.version + 1);
        return publish_game_phase();
    }
    bool GameContext::publish_game_phase() noexcept {
        auto phase = room_.phase.load(std::memory_order_relaxed);
        const auto desired = running() ? RoomAccess::Phase::running : RoomAccess::Phase::idle;
        // Publish lifecycle only, not mutable match data. Concurrent closure always wins
        // the CAS; only this owner worker may inspect or modify the match itself.
        while (RoomAccess::is_open_phase(phase)) {
            if (phase == desired || room_.phase.compare_exchange_weak(phase, desired, std::memory_order_relaxed)) return true;
        }
        if (game_) game_->abort(EndReason::room_closed);
        if (!running()) lobby_.settled(feed_.version + 1);
        return false;
    }
} // namespace olroom
