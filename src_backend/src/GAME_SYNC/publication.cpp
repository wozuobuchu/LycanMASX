#include "publication.hpp"
#include "frames.hpp"
#include "room_snapshot.hpp"
namespace game_sync {
    using namespace game_logic;
    namespace {
        using Member = olroom::RoomAccess::Member;
        using Result = game_def::Endpoint::PushResult;
        using game_def::FrozenMessage;
        bool reachable(const Member& m) noexcept {
            return m.endpoint && !m.endpoint->outbox_closed() && m.endpoint->connected.load(std::memory_order_relaxed) &&
                   game_def::is_current(m.membership->session, m.endpoint) && m.membership->state.load(std::memory_order_relaxed) == game_def::MembershipState::joined;
        }
        bool needs_update(const olroom::RoomAccess& room, const RoomFeed& feed) {
            for (const auto& [id, reader] : feed.readers) {
                if (!reader.requested && !reader.full && (reader.sync.empty() || !reader.active_sync.expired())) continue;
                for (const auto& m : room.members)
                    if (m.membership->session->user->user_id == id && reachable(m)) return true;
            }
            return false;
        }

        // Idle notices have no sequence. Finish their non-throwing fanout before building any private snapshot.
        void broadcast_idle(const olroom::RoomAccess& room, RoomFeed& feed) {
            if (feed.lobby_notifications.empty()) return;
            const auto& pending = feed.lobby_notifications;
            auto all = std::make_shared<FrameGroup>();
            all->reserve(pending.size());
            for (const auto& notice : pending) {
                auto message = std::make_shared<FrozenMessage>();
                message->append(notice.body);
                all->push_back(std::move(message));
            }
            // A membership created after a notice is never entitled to that notice, even for the same user ID.
            std::array<std::shared_ptr<const FrameGroup>, MAX_PLAYERS> groups{};
            for (std::size_t i = 0; i < room.members.size(); ++i) {
                const auto& m = room.members[i];
                if (!reachable(m)) continue;
                const auto stream = feed.readers.at(m.membership->session->user->user_id).stream_id;
                if (pending.front().last_stream >= stream)
                    groups[i] = all;
                else if (pending.back().last_stream >= stream) {
                    const auto first = std::ranges::lower_bound(pending, stream, {}, &RoomFeed::IdleNotice::last_stream);
                    groups[i] = std::make_shared<FrameGroup>(all->begin() + (first - pending.begin()), all->end());
                }
            }
            for (std::size_t i = 0; i < room.members.size(); ++i) {
                const auto& m = room.members[i];
                if (groups[i]) m.endpoint->try_push_delivery({.session = m.membership->session, .membership = m.membership, .scoped = true, .frames = std::move(groups[i]), .mode = game_def::DeliveryMode::hint});
            }
            feed.lobby_notifications.clear();
        }
        struct Round {
            const RoomSnapshot view;
            const bool calibrate;
            Json stamp{};
            Message shared_snapshot{};
            std::map<std::tuple<std::uint64_t, bool, bool>, Message> broadcasts{};

            void prepare(TimePoint now) {
                const auto& feed = view.feed;
                const auto* game = view.game;
                const auto& room = view.room;
                stamp = {{"version", std::to_string(feed.version)}, {"room_id", std::to_string(room.room_id)}, {"game_id", game ? Json(std::to_string(game->identity())) : Json(nullptr)}};
                if (game) stamp["window_id"] = std::to_string(game->window());
                const auto deadline = game ? game->deadline() : std::nullopt;
                stamp["remaining_ms"] = deadline ? Json(std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(*deadline - now).count())) : Json(nullptr);
                stamp["public_seq"] = std::to_string(feed.shared->water);
            }
            bool events(const Member& m, Reader& r, bool sync, FrameGroup& explicit_frames) {
                const auto& feed = view.feed;
                const auto* game = view.game;
                const bool reset = sync && (!game || r.sync.front().game_id != game->identity());
                const auto from = sync ? r.sync.front().after : r.sent;
                if (sync || from.public_seq != feed.shared->water) {
                    const auto key = std::tuple{from.public_seq, reset, sync};
                    auto [it, inserted] = broadcasts.try_emplace(key);
                    if (inserted) {
                        const auto history = feed.log.read(feed.shared, from.public_seq, reset);
                        it->second = batch(stamp, "public", history, feed.shared->water, sync);
                    }
                    if (sync)
                        explicit_frames.push_back(it->second);
                    else {
                        if (!send(it->second, m.endpoint, m.membership)) return false;
                        r.sent.public_seq = feed.shared->water;
                    }
                }
                if (sync || from.private_seq != r.stream->water) {
                    auto private_stamp = stamp;
                    private_stamp["private_stream_id"] = std::to_string(r.stream_id);
                    const bool reset_private = reset || (sync && r.sync.front().stream_id != r.stream_id);
                    auto personal_batch = batch(private_stamp, "private", feed.log.read(r.stream, from.private_seq, reset_private), r.stream->water, sync);
                    if (sync)
                        explicit_frames.push_back(std::move(personal_batch));
                    else {
                        if (!send(personal_batch, m.endpoint, m.membership)) return false;
                        r.sent.private_seq = r.stream->water;
                    }
                }
                return true;
            }
            bool snapshots(const Member& m, Reader& r, bool sync, FrameGroup explicit_frames) {
                auto priv = view.personal(*m.membership->session->user, r);
                if (!shared_snapshot) {
                    auto shared = view.shared();
                    shared.update(stamp);
                    shared["event"] = "room_snapshot";
                    shared_snapshot = snapshot(std::move(shared));
                }
                priv.update(stamp);
                priv["event"] = "private_snapshot";
                priv["private_seq"] = std::to_string(r.stream->water);
                auto frames = std::make_shared<FrameGroup>(std::move(explicit_frames));
                frames->push_back(shared_snapshot);
                frames->push_back(snapshot(std::move(priv), view.game && r.match_seat ? &r.knowledge : nullptr));
                game_def::Delivery item{.session = m.membership->session, .membership = m.membership, .scoped = true, .frames = frames};
                if (r.requested || sync) {
                    if (m.endpoint->try_push_delivery(std::move(item)) != Result::queued) return false;
                } else if (!m.calibration || m.endpoint->publish_latest(m.calibration->snapshot, std::move(item)) != Result::queued)
                    return false;
                if (sync) {
                    r.active_sync = frames;
                    r.sync.pop_front();
                    r.sent = {view.feed.shared->water, r.stream->water};
                }
                r.requested = false;
                r.full = false;
                return true;
            }

            void deliver(const Member& m, Reader& r) {
                const auto& room = view.room;
                const auto deck_reset_at = view.lobby.reset_version();
                r.bind_generation(m.endpoint->connection_id);
                // Replay the last invalidation on a new admin connection, including changes missed offline.
                if ((!view.game || view.game->status() != GameStatus::running) && r.sent_deck_reset != deck_reset_at && m.membership->session->user->permission == game_def::RequestPermission::ADMIN) {
                    auto reset = encode({{"event", "deck_reset"}, {"room_id", std::to_string(room.room_id)}, {"version", std::to_string(deck_reset_at)}});
                    if (m.endpoint->try_push_delivery({.session = m.membership->session, .membership = m.membership, .scoped = true, .shared_message = std::move(reset)}) == game_def::Endpoint::PushResult::queued)
                        r.sent_deck_reset = deck_reset_at;
                    else {
                        r.full = true;
                        return;
                    }
                }
                const bool sync = !r.sync.empty() && r.active_sync.expired();
                FrameGroup explicit_frames;
                if (!events(m, r, sync, explicit_frames)) {
                    r.full = true;
                    return;
                }
                if (r.full || r.requested || view.feed.changed || sync) {
                    if (!snapshots(m, r, sync, std::move(explicit_frames))) {
                        r.full = true;
                        return;
                    }
                }
                if (calibrate && m.calibration) {
                    auto timing = stamp;
                    timing["private_stream_id"] = std::to_string(r.stream_id);
                    timing["event"] = "calibration";
                    timing["private_seq"] = std::to_string(r.stream->water);
                    m.endpoint->publish_latest(m.calibration->latest, {.session = m.membership->session, .membership = m.membership, .scoped = true, .shared_message = encode(timing)});
                }
            }
        };
    } // namespace
    void publish(const olroom::RoomAccess& room, const olroom::Lobby& lobby, Game* game, RoomFeed& feed, TimePoint now) noexcept {
        try {
            feed.collect(game, room.room_id);
            const bool calibrate = now >= feed.calibration;
            if (calibrate) feed.calibration = now + std::chrono::seconds{1};
            if (!feed.changed && !feed.logged && !calibrate && !needs_update(room, feed)) return;
            ++feed.version;
            const bool running = game && game->status() == GameStatus::running;
            Round round{{room, lobby, game, feed, running ? olroom::StartRequirements{} : lobby.start_requirements(room)}, calibrate};
            round.prepare(now);
            broadcast_idle(room, feed);
            for (const auto& m : room.members) {
                if (!reachable(m)) continue;
                round.deliver(m, feed.readers.at(m.membership->session->user->user_id));
            }
            feed.changed = false;
            feed.logged = false;
        } catch (...) {
            feed.changed = true;
        }
    }
} // namespace game_sync
