#include "../GAME_RT/olroom_model_roomcontext.hpp"
#include "projection.hpp"

namespace olroom {
    using namespace game_logic;
    using namespace game_sync;
    using game_def::Json;

    namespace {
        using game_def::FrameGroup;
        using Message = FrameGroup::value_type;
        using game_def::FrozenMessage;
        Payload text(std::string bytes) { return std::make_shared<const std::string>(std::move(bytes)); }
        Payload encode(const Json& value) { return text(value.dump()); }

        void finish_message(FrozenMessage& message, const Json& value) {
            if (message.bytes <= game_def::MAX_MESSAGE_BYTES) {
                if (message.parts.size() > 1) {
                    std::string payload;
                    payload.reserve(message.bytes);
                    for (const auto& part : message.parts)
                        payload.append(*part.text, 0, part.length);
                    message.parts = {{text(std::move(payload)), message.bytes}};
                }
                return;
            }
            message.header = {{"event", "page"}, {"kind", value.at("event")}, {"version", value.at("version")}, {"room_id", value.at("room_id")}, {"game_id", value.at("game_id")}};
            for (const auto field : {"stream", "water", "public_seq", "private_seq", "private_stream_id"})
                if (value.contains(field)) message.header[field] = value.at(field);
        }
        Message snapshot(Json value, const KnowledgeCache* knowledge = nullptr) {
            auto message = std::make_shared<FrozenMessage>();
            if (knowledge) {
                const auto field = value.at("current_game").is_object() ? "current_game" : "last_result";
                auto personal = std::move(value.at(field));
                value.erase(field);
                auto prefix = value.dump();
                prefix.pop_back();
                prefix += ",\"" + std::string(field) + "\":" + personal.dump();
                prefix.pop_back();
                prefix += ",\"knowledge\":[";
                message->append(text(std::move(prefix)));
                for (const auto& block : knowledge->blocks)
                    message->append(block);
                if (!knowledge->tail.empty()) message->append(text(knowledge->tail));
                message->append(text("]}}"));
            } else
                message->append(encode(value));
            finish_message(*message, value);
            return message;
        }
        void send(const Message& message, const std::shared_ptr<game_def::Endpoint>& endpoint, const std::shared_ptr<game_def::Membership>& member) {
            if (message->bytes <= game_def::MAX_MESSAGE_BYTES)
                endpoint->try_push_delivery({.session = member->session, .membership = member, .scoped = true, .shared_message = message->parts.front().text});
            else
                endpoint->try_push_delivery({.session = member->session, .membership = member, .scoped = true, .frames = std::make_shared<const FrameGroup>(1, message)});
        }
        Message batch(const Json& stamp, std::string_view name, const History& history, std::uint64_t water, bool sync) {
            auto result = stamp;
            result["event"] = sync ? "sync_batch" : "event_batch";
            result["stream"] = name;
            result["water"] = std::to_string(water);
            result["truncated"] = history.truncated;
            auto message = std::make_shared<FrozenMessage>();
            auto prefix = result.dump();
            prefix.pop_back();
            prefix += ",\"events\":[";
            message->append(text(std::move(prefix)));
            for (const auto& entry : history.entries) {
                // The journal contains an encoded JSON object. Keep its original bytes
                // and replace only its closing brace with this audience's sequence.
                message->append(entry.data, entry.data->size() - 1);
                std::string suffix = entry.data->size() == 2 ? "" : ",";
                suffix += "\"seq\":\"" + std::to_string(entry.seq) + "\"}";
                if (&entry != &history.entries.back()) suffix.push_back(',');
                message->append(text(std::move(suffix)));
            }
            message->append(text("]}"));
            finish_message(*message, result);
            return message;
        }
    } // namespace
    PendingNotice& GameContext::prepare_notice() {
        PendingNotice notice;
        notice.preceding_rules = feed_.committed_rules + Projection::pending_events(*game_).size();
        notice.audience.reserve(std::max<std::size_t>(1, seats_.members.size()));
        return feed_.notices.emplace_back(std::move(notice));
    }

    void GameContext::notify(std::string_view event, PlayerId player) noexcept {
        feed_.changed = true;
        if (running()) {
            feed_.stage_member(event, player, feed_.committed_rules + Projection::pending_events(*game_).size());
            return;
        }
        try {
            if (feed_.lobby_notifications.size() < LOG_CAPACITY)
                feed_.lobby_notifications.push_back(encode({{"event", event}, {"user_id", std::to_string(player)}, {"room_id", std::to_string(room_.room_id_)}}));
        } catch (...) {
            // Idle membership notifications are best effort; the snapshot is authoritative.
        }
    }

    void GameContext::begin_log() {
        if (game_) collect_events();
        feed_.reserve_member_slots();
        std::map<PlayerId, Audience> streams;
        for (const auto& [seat, id] : seats_.playing_seats)
            streams.emplace(id, feed_.readers.at(id).stream);
        feed_.match_streams.swap(streams);
        feed_.committed_rules = 0;
        feed_.log.clear();
        *feed_.shared = {};
        feed_.terminal = false;
        for (auto& [id, r] : feed_.readers) {
            *r.stream = {};
            r.spectator_history_granted = false;
            r.sent = {};
            r.knowledge = {};
            r.full = true;
            r.match_seat = member(id)->seat_id;
        }
        feed_.changed = true;
    }
    void GameContext::collect_events() {
        if (!game_) return;
        auto& rules = Projection::pending_events(*game_);
        feed_.flush_events(rules, [](const RuleEvent& event) { return encode(Projection::encode(event)); }, [&](const PendingNotice& notice) {
                Json body;
                if (const auto* member = std::get_if<MemberNotice>(&notice.body))
                    body = {{"event", member->name}, {"user_id", std::to_string(member->player)}, {"room_id", std::to_string(room_.room_id_)}};
                else
                    body = chat_payload(std::get<ChatMessage>(notice.body));
                return encode(body); });
        if (!running()) feed_.finish([&] { return encode(Projection::outcome(*game_)); });
        if (feed_.changed) {
            // Include disconnected memberships so their recovery cursor covers the same admission point.
            for (auto& [id, reader] : feed_.readers) {
                if (!reader.match_seat || reader.spectator_history_granted || !game_->finished_elimination(*reader.match_seat)) continue;
                feed_.log.grant_spectator_history(*reader.stream);
                reader.spectator_history_granted = true;
                reader.full = true;
            }
        }
    }
    void GameContext::resume_reader(PlayerId id) {
        feed_.readers.at(id).full = true;
    }
    std::string_view GameContext::request_view(PlayerId id, std::uint64_t generation, const game_def::Request& request, Json& receipt) {
        auto& reader = feed_.readers.at(id);
        reader.bind_generation(generation);
        receipt["after_version"] = std::to_string(feed_.version);
        if (request.operation == game_def::Operation::room_snapshot) {
            reader.requested = true;
            return {};
        }
        const auto& data = request.data;
        SyncRequest sync;
        if (!data.is_object() || data.size() != 4 || !game_def::read_id(data, "private_stream_id", sync.stream_id) || !game_def::read_id(data, "game_id", sync.game_id) ||
            !game_def::read_id(data, "public_seq", sync.after.public_seq) || !game_def::read_id(data, "private_seq", sync.after.private_seq))
            return "invalid_request";
        if (reader.sync.size() == Reader::SYNC_CAPACITY) return "busy";
        reader.sync.push_back(sync);
        return {};
    }
    Json GameContext::preview() const {
        std::vector<SeatId> free;
        for (SeatId i = 0; i < selected_->game_template.player_count; ++i)
            if (!seats_.playing_seats.contains(i)) free.push_back(i);
        const auto sample = summary();
        const auto preset = sample.preset_index();
        const Json key = preset < TEMPLATE_CATALOG.size() ? Json(TEMPLATE_CATALOG[preset].key) : Json(nullptr);
        return {{"room_id", std::to_string(room_.room_id_)}, {"preset_key", key}, {"join_state", Projection::join_state(sample, MAX_PLAYERS)}, {"player_count", selected_->game_template.player_count}, {"running", running()}, {"capacity", MAX_PLAYERS}, {"member_count", seats_.members.size()}, {"free_seats", std::move(free)}};
    }
    Json GameContext::public_snapshot(const StartRequirements& start) const {
        auto out = preview();
        out["configuration"] = configuration_;
        out["host_id"] = std::to_string(room_.host_id_);
        out["room_state"] = running() ? "running" : "idle";
        out["current_game"] = nullptr;
        out["last_result"] = nullptr;
        if (!running()) {
            const auto seats = [](const SeatTargets& list) { return std::vector<SeatId>(list.seats.begin(), list.seats.begin() + list.count); };
            out["start_requirements"] = {{"satisfied", start.satisfied()}, {"empty_seats", seats(start.empty)}, {"offline_seats", seats(start.offline)}, {"unready_seats", seats(start.unready)}};
        }
        auto& members = out["members"] = Json::array();
        for (const auto& m : room_.members_) {
            const auto& user = *m.membership->session->user;
            const auto it = std::find_if(seats_.members.begin(), seats_.members.end(), [&](const auto& x) { return x.player_id == user.user_id; });
            if (it == seats_.members.end()) continue;
            const bool online = !running() && it->seat_id ? !start.offline.contains(*it->seat_id) : it->availability == Availability::present;
            members.push_back({{"user_id", std::to_string(it->player_id)}, {"name", std::string(user.display_name.data(), user.display_name.size())}, {"seat", it->seat_id}, {"ready", it->ready}, {"online", online}});
            if (user.avatar) members.back()["avatar"] = *user.avatar;
        }
        if (game_) {
            auto match = Projection::room(*game_);
            match["configuration"] = dealt_configuration_;
            for (auto& participant : match.at("participants"))
                participant.update(dealt_roster_.at(participant.at("seat").get<SeatId>()));
            out[running() ? "current_game" : "last_result"] = std::move(match);
        }
        return out;
    }
    Json GameContext::private_snapshot(PlayerId id, const StartRequirements& start) {
        auto& reader = feed_.readers.at(id);
        const auto it = std::find_if(seats_.members.begin(), seats_.members.end(), [&](const auto& m) { return m.player_id == id; });
        Json out{{"user_id", std::to_string(id)}, {"seat", it->seat_id}, {"private_stream_id", std::to_string(reader.stream_id)}, {"current_game", nullptr}, {"last_result", nullptr}, {"actions", Json::array()}, {"chat", Json::object()}};
        if (const auto& apply = reader.last_template_request)
            out["last_template_request"] = {{"connection_id", std::to_string(apply->connection_id)}, {"request_id", std::to_string(apply->request_id)}};
        auto& actions = out["actions"];
        if (can_use_spectator_chat(*it)) {
            actions.push_back({{"action", "spectator_chat"}});
            out["chat"]["spectator"] = "write";
        }
        if (running()) out["chat"]["game"] = "read";
        const auto rm = std::find_if(room_.members_.begin(), room_.members_.end(), [&](const auto& m) { return m.membership->session->user->user_id == id; });
        const auto authority = rm->membership->session->user->permission;
        const auto permission = authority == game_def::RequestPermission::USER && id == room_.host_id_ ? game_def::RequestPermission::HOST : authority;
        auto& operations = out["room_operations"] = Json::array();
        for (const auto op : {game_def::Operation::leave_room, game_def::Operation::close_room, game_def::Operation::kick_member, game_def::Operation::force_kick, game_def::Operation::force_abort}) {
            if (!game_def::permits(permission, op) || (running() && !game_def::permits_while_running(permission, op))) continue;
            Json item{{"op", game_def::operation_name(op)}};
            if (op == game_def::Operation::kick_member || op == game_def::Operation::force_kick) {
                auto& targets = item["target_ids"] = Json::array();
                for (const auto& member : seats_.members)
                    targets.push_back(std::to_string(member.player_id));
            }
            operations.push_back(std::move(item));
        }
        if (!running()) {
            auto free = preview().at("free_seats");
            if (!free.empty()) actions.push_back({{"action", "sit"}, {"seats", std::move(free)}});
            if (it->seat_id) {
                actions.push_back({{"action", "spectate"}});
                actions.push_back({{"action", it->ready ? "unready" : "ready"}});
            }
            if (manages(permission)) {
                actions.push_back({{"action", "set_template"}});
                if (start.satisfied()) actions.push_back({{"action", "start"}});
            }
        }
        if (game_ && reader.match_seat) {
            auto& match = out[running() ? "current_game" : "last_result"];
            match = {{"seat", *reader.match_seat}, {"game_id", std::to_string(game_->identity())}, {"last_sequence", nullptr}, {"actions", Json::array()}, {"chat", Json::object()}};
            Projection::player(*game_, *reader.match_seat, match, &reader.knowledge);
            for (auto& action : match.at("actions"))
                actions.push_back(std::move(action));
            out["chat"].update(match.at("chat"));
            match.erase("actions");
            match.erase("chat");
        }
        return out;
    }
    void GameContext::publish(TimePoint now) noexcept {
        try {
            collect_events();
            const bool calibrate = now >= feed_.calibration;
            if (calibrate) feed_.calibration = now + std::chrono::seconds{1};
            if (!feed_.changed && !feed_.logged && !calibrate && std::none_of(feed_.readers.begin(), feed_.readers.end(), [](const auto& x) { return x.second.requested || x.second.full || (!x.second.sync.empty() && x.second.active_sync.expired()); })) return;
            ++feed_.version;
            Json stamp{{"version", std::to_string(feed_.version)}, {"room_id", std::to_string(room_.room_id_)}, {"game_id", game_ ? Json(std::to_string(game_->identity())) : Json(nullptr)}};
            if (game_) stamp["window_id"] = std::to_string(game_->window());
            const auto deadline = game_ ? Projection::deadline(*game_) : std::nullopt;
            stamp["remaining_ms"] = deadline ? Json(std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(*deadline - now).count())) : Json(nullptr);
            stamp["public_seq"] = std::to_string(feed_.shared->water);
            std::shared_ptr<FrameGroup> notices;
            if (!feed_.lobby_notifications.empty()) {
                notices = std::make_shared<FrameGroup>();
                for (const auto& body : feed_.lobby_notifications) {
                    auto message = std::make_shared<FrozenMessage>();
                    message->append(body);
                    notices->push_back(std::move(message));
                }
            }
            const auto start = running() ? StartRequirements{} : start_requirements();
            Message shared_snapshot;
            std::map<std::tuple<std::uint64_t, bool, bool>, Message> broadcasts;
            for (const auto& m : room_.members_) {
                if (!m.endpoint || m.endpoint->outbox_closed() || !m.endpoint->connected.load(std::memory_order_relaxed) || !game_def::is_current(m.membership->session, m.endpoint) ||
                    m.membership->state.load(std::memory_order_relaxed) != game_def::MembershipState::joined) continue;
                if (notices) m.endpoint->try_push_delivery({.session = m.membership->session, .membership = m.membership, .scoped = true, .frames = notices});
                const auto id = m.membership->session->user->user_id;
                auto& r = feed_.readers.at(id);
                r.bind_generation(m.endpoint->connection_id);
                // Replay the last invalidation on a new admin connection, including changes missed offline.
                if (!running() && r.sent_deck_reset != deck_reset_at_ && m.membership->session->user->permission == game_def::RequestPermission::ADMIN) {
                    auto reset = encode({{"event", "deck_reset"}, {"room_id", std::to_string(room_.room_id_)}, {"version", std::to_string(deck_reset_at_)}});
                    if (m.endpoint->try_push_delivery({.session = m.membership->session, .membership = m.membership, .scoped = true, .shared_message = std::move(reset)}) == game_def::Endpoint::PushResult::queued)
                        r.sent_deck_reset = deck_reset_at_;
                }
                const bool sync = !r.sync.empty() && r.active_sync.expired();
                FrameGroup explicit_frames;
                const bool reset = sync && (!game_ || r.sync.front().game_id != game_->identity());
                const auto from = sync ? r.sync.front().after : r.sent;
                bool full = r.full || r.requested || feed_.changed || sync;
                if (sync || from.public_seq != feed_.shared->water) {
                    const auto key = std::tuple{from.public_seq, reset, sync};
                    auto [it, inserted] = broadcasts.try_emplace(key);
                    if (inserted) {
                        const auto history = feed_.log.read(feed_.shared, from.public_seq, reset);
                        it->second = batch(stamp, "public", history, feed_.shared->water, sync);
                    }
                    if (sync)
                        explicit_frames.push_back(it->second);
                    else
                        send(it->second, m.endpoint, m.membership);
                }
                if (sync || from.private_seq != r.stream->water) {
                    auto private_stamp = stamp;
                    private_stamp["private_stream_id"] = std::to_string(r.stream_id);
                    const bool reset_private = reset || (sync && r.sync.front().stream_id != r.stream_id);
                    auto personal_batch = batch(private_stamp, "private", feed_.log.read(r.stream, from.private_seq, reset_private), r.stream->water, sync);
                    if (sync)
                        explicit_frames.push_back(std::move(personal_batch));
                    else
                        send(personal_batch, m.endpoint, m.membership);
                }
                if (full) {
                    auto priv = private_snapshot(id, start);
                    if (!shared_snapshot) {
                        auto shared = public_snapshot(start);
                        shared.update(stamp);
                        shared["event"] = "room_snapshot";
                        shared_snapshot = snapshot(std::move(shared));
                    }
                    priv.update(stamp);
                    priv["event"] = "private_snapshot";
                    priv["private_seq"] = std::to_string(r.stream->water);
                    auto frames = std::make_shared<FrameGroup>(std::move(explicit_frames));
                    frames->push_back(shared_snapshot);
                    frames->push_back(snapshot(std::move(priv), game_ && r.match_seat ? &r.knowledge : nullptr));
                    if (sync) r.active_sync = frames;
                    if (r.requested || sync)
                        m.endpoint->try_push_delivery({.session = m.membership->session, .membership = m.membership, .scoped = true, .frames = std::move(frames)});
                    else if (m.calibration)
                        m.endpoint->publish_latest(m.calibration->snapshot, {.session = m.membership->session, .membership = m.membership, .scoped = true, .frames = std::move(frames)});
                }
                if (calibrate && m.calibration) {
                    auto timing = stamp;
                    timing["private_stream_id"] = std::to_string(r.stream_id);
                    timing["event"] = "calibration";
                    timing["private_seq"] = std::to_string(r.stream->water);
                    m.endpoint->publish_latest(m.calibration->latest, {.session = m.membership->session, .membership = m.membership, .scoped = true, .shared_message = encode(timing)});
                }
                r.sent = {feed_.shared->water, r.stream->water};
                r.full = false;
                r.requested = false;
                if (sync) r.sync.pop_front();
            }
            feed_.changed = false;
            feed_.logged = false;
            feed_.lobby_notifications.clear();
        } catch (...) {
            feed_.changed = true;
        }
    }
} // namespace olroom
