#include "GAME_NET/template_config.hpp"
#include "GAME_RT/lobby.hpp"
#include "GAME_SYNC/frames.hpp"
#include "GAME_SYNC/publication.hpp"
#include <cstdio>
#include <stdexcept>

namespace {
    using namespace game_def;
    using namespace game_net;
    using namespace game_sync;
    using game_logic::CommandError;
    void check(bool ok, const char* what) {
        if (!ok) throw std::runtime_error(what);
    }

    void operations() {
        Json cases = Json::parse(R"([
        {"op":"register","display_name":"test","avatar":255,"bot":false,"admin":false},
        {"op":"reconnect","user_id":"9","token":""},{"op":"logout"},{"op":"create_room"},{"op":"join_room"},
        {"op":"leave_room"},{"op":"game_request","data":{}},{"op":"close_room"},{"op":"kick_member","target_id":"0"},
        {"op":"force_abort"},{"op":"switch_room","room_id":"18446744073709551615"},{"op":"room_snapshot"},
        {"op":"sync_events","data":{}},{"op":"list_rooms"}
    ])");
        cases[1]["token"] = std::string(MAX_TOKEN_BYTES, 'e');
        check(cases.size() == static_cast<std::size_t>(Operation::invalid), "operation coverage");
        std::string error;
        for (std::size_t i = 0; i < cases.size(); ++i) {
            auto& doc = cases[i];
            doc["request_id"] = "87";
            const auto good = parse_request(doc.dump(), error);
            check(good && good->operation == static_cast<Operation>(i) && good->request_id == 87 && operation_name(good->operation) == doc.at("op").get_ref<const std::string&>(), "operation dispatch");
            for (const auto* unknown : {"", "actor", "received_at", "permission"}) {
                doc[unknown] = true;
                Request rejected;
                check(!parse_request(doc.dump(), error, &rejected) && error == "invalid_request" && rejected.operation == good->operation && rejected.request_id == 87, "unknown field or lost correlation");
                doc.erase(unknown);
            }
        }
        auto doc = cases[10];
        for (const auto& bad : Json::parse(R"([0,null,"-1","01","+2","18446744073709551616","1.2",""])")) {
            doc["room_id"] = bad;
            check(!parse_request(doc.dump(), error), "bad ID");
        }
        doc = cases[0];
        doc["display_name"] = "";
        doc["avatar"] = 256;
        check(!parse_request(doc.dump(), error) && error == "invalid_display_name", "registration priority");
        doc["extra"] = true;
        check(!parse_request(doc.dump(), error) && error == "invalid_request", "allowlist priority");
    }
    void actions() {
        RequestContext context{123, RequestPermission::ADMIN, Clock::now(), false, true};
        Json receipt;
        const auto play = Json::parse(R"({"game_id":"1","window_id":"2","sequence":"3"})");
        Json cases = Json::parse(R"([
        {"action":"spectator_chat","text":"hi"},{"action":"game_chat","text":"hi"},
        {"action":"template_catalog"},{"action":"get_template"},{"action":"set_template"},
        {"action":"sit","seat":0},{"action":"start"},{"action":"spectate"},{"action":"ready"},{"action":"unready"},
        {"action":"use_skill","skill_instance_id":"1","targets":[0],"direction":"clockwise"},
        {"action":"vote","target":null},{"action":"end_speech"},{"action":"pass"},
        {"action":"sheriff_candidacy","standing":true},{"action":"decision","decision_id":"4","choice":"accept","targets":[]}
    ])");
        cases[4].update(preset_configurations().front());
        for (std::size_t i = 0; i < cases.size(); ++i) {
            auto& data = cases[i];
            if (i == 1 || i >= 10) data.update(play);
            auto parsed = decode_action(data, context, receipt);
            check(!std::holds_alternative<CommandError>(parsed), data["action"].get_ref<const std::string&>().c_str());
            if (i >= 10) {
                const auto& cmd = std::get<game_logic::PlayerCommand>(parsed);
                check(cmd.actor == context.actor && cmd.received_at == context.received_at && cmd.sequence == 3, "trusted fields");
            }
            data["actor"] = 4;
            const auto error = std::get<CommandError>(decode_action(data, context, receipt));
            check(error == (i == 4 ? CommandError::invalid_template : CommandError::invalid_command), "action extras");
            if (i == 4) check(receipt.at("field") == "actor", "template field path");
            data.erase("actor");
        }
        cases[15].erase("targets");
        check(std::get<CommandError>(decode_action(cases[15], context, receipt)) == CommandError::invalid_command, "missing decision targets");
        context.permission = RequestPermission::USER;
        context.running = true;
        check(std::get<CommandError>(decode_action({{"action", "set_template"}}, context, receipt)) == CommandError::game_running, "running precedes template permission");
        context.running = false;
        check(std::get<CommandError>(decode_action({{"action", "set_template"}}, context, receipt)) == CommandError::forbidden, "permission precedes template validation");
        cases[10]["direction"] = "reject";
        check(std::get<CommandError>(decode_action(cases[10], context, receipt)) == CommandError::invalid_command, "choice used as direction");
        context.has_game = false;
        check(std::get<CommandError>(decode_action(cases[10], context, receipt)) == CommandError::game_not_running, "match check before direction");
    }
    Json reassemble(const Message& message) {
        OutputCursor cursor{std::make_shared<FrameGroup>(1, message), {}};
        std::string wire;
        std::size_t index{};
        while (!cursor.index) {
            const auto piece = cursor.next();
            check(piece && piece->size() <= MAX_MESSAGE_BYTES, "invalid page");
            auto page = Json::parse(*piece);
            if (message->bytes <= MAX_MESSAGE_BYTES) return page;
            check(page.at("index") == index++ && page.at("last") == bool(cursor.index), "page order");
            wire += page.at("fragment").get<std::string>();
        }
        return Json::parse(wire);
    }
    void frames() {
        Json state{{"event", "private_snapshot"}, {"version", "4"}, {"game_id", "10"}, {"room_id", "9"}, {"current_game", {{"seat", 0}}}, {"data", ""}};
        const auto prefix = state.dump().size();
        for (auto n : {MAX_MESSAGE_BYTES - 1, MAX_MESSAGE_BYTES, MAX_MESSAGE_BYTES + 1}) {
            state["data"] = std::string(n - prefix, 'x');
            auto frozen = snapshot(state);
            check(frozen->bytes == n && reassemble(frozen) == state, "frame threshold");
        }
        KnowledgeCache cache;
        Json all = Json::array();
        for (int i = 0; i < 2100; ++i) {
            Json item{{"i", i}, {"value", "夜🐉\"\n"}};
            cache.append(item.dump());
            all.push_back(item);
        }
        auto frozen = snapshot(state, &cache);
        check(cache.blocks.size() > 1 && frozen->parts.at(1).text == cache.blocks.front(), "knowledge copied");
        cache.append("{}");
        state["current_game"]["knowledge"] = std::move(all);
        check(reassemble(frozen) == state, "mutable stream changed frozen history");
    }
    void shared_snapshots() {
        olroom::Lobby lobby;
        RoomFeed feed;
        std::vector<olroom::RoomAccess::Member> members;
        for (const auto id : {1u, 2u}) {
            lobby.add(id);
            auto user = std::make_shared<User>();
            user->user_id = id;
            user->permission = RequestPermission::USER;
            auto member = std::make_shared<Membership>();
            member->session = std::make_shared<SessionState>();
            member->session->user = user;
            member->state = MembershipState::joined;
            auto endpoint = std::make_shared<Endpoint>();
            member->session->connection_id = endpoint->connection_id = id;
            members.push_back({member, endpoint, std::make_shared<Calibration>()});
            feed.readers[id].stream_id = id;
        }
        const std::uint64_t room_id = 9, host_id = 1;
        std::atomic phase{olroom::RoomAccess::Phase::idle};
        boost::uuids::random_generator* seed = nullptr;
        olroom::RoomAccess room{room_id, host_id, members, seed, phase};
        publish(room, lobby, nullptr, feed, Clock::now());
        Delivery first, second;
        check(members[0].calibration->snapshot.read(first) && members[1].calibration->snapshot.read(second), "automatic snapshot missing");
        const auto& left = *first.frames;
        const auto& right = *second.frames;
        check(left.size() == 2 && right.size() == 2 && left[0] == right[0] && left[1] != right[1], "snapshot sharing or isolation");
        check(reassemble(left[1])["user_id"] == "1" && reassemble(right[1])["user_id"] == "2", "private snapshot crossed audience");
        first = {};
        second = {};
        for (auto& m : members) {
            m.calibration->close();
            check(!m.endpoint->pending_bytes(), "shared pair retained credit");
        }
    }
    void publication() {
        olroom::Lobby lobby;
        lobby.add(1);
        lobby.add(2);
        check(lobby.change(1, Sit{0}).state_changed && lobby.change(1, SetReady{true}).state_changed, "prepare");
        check(lobby.change(2, Sit{0}).error == CommandError::seat_occupied, "seat conflict");
        check(lobby.change(1, Sit{1}).state_changed && !lobby.member(1)->ready, "move retained ready");
        lobby.remove(2);
        auto user = std::make_shared<User>();
        user->user_id = 1;
        user->permission = RequestPermission::USER;
        auto member = std::make_shared<Membership>();
        member->session = std::make_shared<SessionState>();
        member->session->user = user;
        member->state = MembershipState::joined;
        auto endpoint = std::make_shared<Endpoint>();
        member->session->connection_id = endpoint->connection_id = 7;
        std::vector<olroom::RoomAccess::Member> members{{member, endpoint, std::make_shared<Calibration>()}};
        std::atomic phase{olroom::RoomAccess::Phase::idle};
        const std::uint64_t room_id = 9, host_id = 1;
        boost::uuids::random_generator* seed = nullptr;
        const olroom::RoomAccess room{room_id, host_id, members, seed, phase};
        RoomFeed feed;
        auto& reader = feed.readers[1];
        reader.bind_generation(7);
        reader.stream_id = 45;
        const auto now = Clock::now();
        feed.calibration = now + std::chrono::seconds{1};
        feed.log.append(encode({{"event", "test"}}), std::array{feed.shared, reader.stream});
        Delivery item;
        for (std::size_t i = 1; i < Endpoint::DELIVERY_CAPACITY; ++i)
            check(endpoint->try_push_delivery({.message = "x"}) == Endpoint::PushResult::queued, "prefill");
        publish(room, lobby, nullptr, feed, now);
        check(endpoint->outbox_closed() && reader.sent.public_seq == 1 && reader.sent.private_seq == 0 && reader.full, "partial admission skipped history");
        endpoint->close_outbox();
        check(endpoint->pending_bytes() == 0, "overflow budget retained");
        const auto offline_version = feed.version;
        publish(room, lobby, nullptr, feed, now);
        check(feed.version == offline_version && reader.full, "offline retry spun or lost refresh");
        endpoint = members.front().endpoint = std::make_shared<Endpoint>();
        member->session->connection_id = endpoint->connection_id = 8;
        reader.bind_generation(8);
        reader.sync.emplace_back();
        publish(room, lobby, nullptr, feed, now);
        check(endpoint->try_pop_delivery(item) && item.frames && item.frames->size() == 4 && reader.sync.empty() && !reader.active_sync.expired(), "sync group not admitted");
        const auto& group = *item.frames;
        check(reassemble(group[0])["stream"] == "public" && reassemble(group[1])["stream"] == "private", "sync stream order");
        auto pub = reassemble(group[2]), priv = reassemble(group[3]);
        check(pub["version"] == priv["version"] && priv["private_seq"] == "1" && !pub.contains("private_stream_id"), "snapshot pair");
        item = {};
        check(reader.active_sync.expired() && endpoint->pending_bytes() == 0, "sync not released");
        // Rejoining the same room must not revive a pending self-removal from the previous lease.
        feed.last_stream_id = 45;
        feed.stage_idle("member_left", 1, room_id);
        reader.stream_id = ++feed.last_stream_id;
        feed.stage_idle("member_joined", 1, room_id);
        feed.changed = true;
        publish(room, lobby, nullptr, feed, now);
        check(endpoint->try_pop_delivery(item) && item.frames && item.frames->size() == 1 && reassemble(item.frames->front())["event"] == "member_joined", "stale self-removal sent on reentry");
        item = {};
        members.front().calibration->close();
        feed.changed = true;
        publish(room, lobby, nullptr, feed, now);
        check(reader.full && endpoint->pending_bytes() == 0, "sealed snapshot committed");
    }
} // namespace
int main() {
    try {
        operations();
        actions();
        frames();
        publication();
        shared_snapshots();
    } catch (const std::exception& ex) {
        std::fprintf(stderr, "%s\n", ex.what());
        return 1;
    }
}
