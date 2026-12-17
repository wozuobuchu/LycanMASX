#include "room_feed.hpp"
#include "../GAME_RT/lobby.hpp"
#include "frames.hpp"
#include "projection.hpp"
namespace game_sync {
    using namespace game_logic;
    using olroom::RoomAccess;
    static game_def::Json chat_payload(std::uint64_t room_id, const ChatMessage& message) {
        game_def::Json output{{"event", "chat"}, {"channel", chat_channel_name(message.channel)}, {"room_id", std::to_string(room_id)}, {"sender", std::to_string(message.sender)}, {"text", message.text}};
        if (message.avatar) output["avatar"] = *message.avatar;
        if (message.decision_id) output["decision_id"] = std::to_string(*message.decision_id);
        if (message.seat) output["seat"] = *message.seat;
        if (message.game_id) output["game_id"] = std::to_string(*message.game_id);
        if (message.window_id) output["window_id"] = std::to_string(*message.window_id);
        return output;
    }

    void RoomFeed::stage_chat(game_sync::PendingNotice& notice, ChatMessage message) {
        if (message.channel == ChatChannel::game)
            notice.audience.push_back(shared);
        else
            for (std::size_t i = 0; i < message.recipient_count; ++i)
                notice.audience.push_back(readers.at(message.recipients[i]).stream);
        if (message.seat) readers.at(message.sender).full = true;
        notice.body = std::move(message);
    }

    void RoomFeed::deliver_idle_chat(const RoomAccess& room, const ChatMessage& message) {
        const auto encoded = std::make_shared<const std::string>(chat_payload(room.room_id, message).dump());
        for (const auto& recipient : room.members) {
            if (!RoomAccess::is_open_phase(room.phase.load(std::memory_order_acquire))) return;
            const auto& membership = recipient.membership;
            if (!membership || !membership->session || !membership->session->user ||
                membership->state.load(std::memory_order_relaxed) != game_def::MembershipState::joined ||
                !recipient.endpoint || !recipient.endpoint->connected.load(std::memory_order_relaxed) ||
                !game_def::is_current(membership->session, recipient.endpoint)) continue;
            const auto identity = membership->session->user->user_id;
            if (std::find(message.recipients.begin(), message.recipients.begin() + message.recipient_count, identity) == message.recipients.begin() + message.recipient_count) continue;
            recipient.endpoint->try_push_delivery({.session = membership->session, .membership = membership, .scoped = true, .shared_message = encoded});
        }
    }
    PendingNotice& RoomFeed::prepare_notice(const Game& game) {
        PendingNotice notice;
        notice.preceding_rules = committed_rules + game.pending_events().size();
        notice.audience.reserve(std::max<std::size_t>(1, readers.size()));
        return notices.emplace_back(std::move(notice));
    }

    void RoomFeed::stage_idle(std::string_view event, PlayerId player, std::uint64_t room_id) noexcept {
        try {
            if (lobby_notifications.size() < LOG_CAPACITY)
                lobby_notifications.push_back({last_stream_id, encode({{"event", event}, {"user_id", std::to_string(player)}, {"room_id", std::to_string(room_id)}})});
        } catch (...) {
            // The next snapshot remains authoritative if an idle hint cannot be allocated.
        }
    }
    void RoomFeed::begin(const RoomAccess& room, const olroom::Lobby& lobby, Game* previous) {
        collect(previous, room.room_id);
        const auto& seats = lobby.seats();
        // Allocate the frozen roster and configuration before replacing the previous result or journal.
        auto configuration = lobby.configuration();
        auto roster = Json::array();
        for (const auto& [seat, player_id] : seats.playing_seats) {
            const auto bound = std::find_if(room.members.begin(), room.members.end(), [&](const auto& m) {
                return m.membership->session->user->user_id == player_id;
            });
            const auto& user = *bound->membership->session->user;
            const auto& name = user.display_name;
            roster.push_back({{"seat", seat}, {"user_id", std::to_string(player_id)}, {"display_name", std::string(name.data(), name.size())}});
            if (user.avatar) roster.back()["avatar"] = *user.avatar;
        }
        reserve_member_slots();
        std::map<PlayerId, Audience> streams;
        for (const auto& [seat, id] : seats.playing_seats)
            streams.emplace(id, readers.at(id).stream);
        dealt_configuration.swap(configuration);
        dealt_roster.swap(roster);
        match_streams.swap(streams);
        committed_rules = 0;
        log.clear();
        *shared = {};
        terminal = false;
        for (auto& [id, r] : readers) {
            *r.stream = {};
            r.spectator_history_granted = false;
            r.sent = {};
            r.knowledge = {};
            r.full = true;
            r.match_seat = lobby.member(id)->seat_id;
        }
        changed = true;
    }
    void RoomFeed::collect(Game* game, std::uint64_t room_id) {
        if (!game) return;
        auto& rules = game->pending_events();
        flush_events(rules, [&] { game->acknowledge_event(); }, [](const RuleEvent& event) { return encode(Projection::encode(event)); }, [&](const PendingNotice& notice) {
                Json body;
                if (const auto* member = std::get_if<MemberNotice>(&notice.body))
                    body = {{"event", member->name}, {"user_id", std::to_string(member->player)}, {"room_id", std::to_string(room_id)}};
                else
                    body = chat_payload(room_id, std::get<ChatMessage>(notice.body));
                return encode(body); });
        if (game->status() != GameStatus::running) finish([&] { return encode(Projection::outcome(*game)); });
        if (changed) {
            // Include disconnected memberships so their recovery cursor covers the same admission point.
            for (auto& [id, reader] : readers) {
                if (!reader.match_seat || reader.spectator_history_granted || !game->finished_elimination(*reader.match_seat)) continue;
                log.grant_spectator_history(*reader.stream);
                reader.spectator_history_granted = true;
                reader.full = true;
            }
        }
    }
} // namespace game_sync
