#include "GAME_NET/websocket_handshake.hpp"
#include "template_requests.hpp"
#include "websocket_client.hpp"

#include <array>

namespace {
    using namespace network_test;
    using network_test::Json;
    struct ExpectedResponse {
        Client& client;
        std::string operation;
        std::string_view error = {};
    };

    void expect_responses(const std::vector<ExpectedResponse>& pending) {
        for (const auto& item : pending) {
            const auto result = item.client.await_response(item.operation);
            require(result.value("ok", false) == item.error.empty() && result.value("error", "") == item.error, "unexpected batched network response");
        }
    }

    void handshake_admission(std::uint16_t port) {
        namespace http = beast::http;
        using Field = http::field;
        http::request<http::empty_body> valid{http::verb::get, "/ws/game", 11};
        valid.set(Field::host, "localhost");
        valid.set(Field::connection, "keep-alive, UpGrAdE");
        valid.set(Field::upgrade, "WebSocket");
        valid.set(Field::sec_websocket_version, "13");
        valid.set(Field::sec_websocket_key, "dGhlIHNhbXBsZSBub25jZQ==");

        auto check_wire = [&](auto write_header, http::status expected) {
            asio::io_context io;
            asio::ip::tcp::socket socket(io);
            socket.connect({asio::ip::address_v4::loopback(), port});
            write_header(socket);
            http::response_parser<http::empty_body> response;
            beast::flat_buffer buffer;
            boost::system::error_code ec;
            bool done = false;
            http::async_read_header(socket, buffer, response, [&](boost::system::error_code result, std::size_t) {
                ec = result;
                done = true;
            });
            io.run_for(2s);
            if (!done) {
                socket.close();
                io.run();
                throw std::runtime_error("listener waited for an HTTP body");
            }
            if (ec) throw std::runtime_error("handshake response: " + ec.message());
            if (response.get().result() != expected) throw std::runtime_error("unexpected handshake status " + std::to_string(response.get().result_int()) + ", expected " + std::to_string(static_cast<unsigned>(expected)));
            if (expected == http::status::switching_protocols)
                require(response.get()[Field::sec_websocket_accept] == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "incorrect WebSocket accept");
            else
                require(response.get()[Field::connection] == "close", "rejected HTTP connection remained reusable");
        };
        auto check = [&](const auto& request, http::status expected) {
            // A final response must arrive even when the client only sends headers declaring a body.
            check_wire([&](auto& socket) {
                http::request_serializer<http::empty_body> serializer(request);
                http::write_header(socket, serializer);
            },
                       expected);
        };
        check(valid, http::status::switching_protocols);
        auto zero = valid;
        zero.content_length(0);
        zero.set(Field::host, "[::1]:8080");
        zero.set(Field::origin, "https://example.org:8443");
        zero.set(Field::connection, "keep-alive, Upgrade");
        zero.set(Field::sec_websocket_extensions, "permessage-deflate; client_max_window_bits");
        zero.set(Field::sec_websocket_protocol, "game-v1, game-v2");
        check(zero, http::status::switching_protocols);

        auto rejected = [&](auto change) {
            auto request = valid;
            change(request);
            check(request, http::status::bad_request);
        };
        http::request<http::empty_body> ordinary{http::verb::get, "/CMakeCache.txt", 11};
        ordinary.set(Field::host, "localhost");
        check(ordinary, http::status::bad_request);
        ordinary.target("/ws/game");
        check(ordinary, http::status::bad_request);
        rejected([](auto& r) { r.target("/other"); });
        rejected([](auto& r) { r.target("/ws/game?room=1"); });
        rejected([](auto& r) { r.method(http::verb::post); });
        rejected([](auto& r) { r.version(10); });
        rejected([](auto& r) { r.erase(Field::upgrade); });
        rejected([](auto& r) { r.set(Field::connection, "keep-alive"); });
        rejected([](auto& r) { r.erase(Field::host); });
        rejected([](auto& r) { r.set(Field::host, "not a host"); });
        rejected([](auto& r) { r.set(Field::sec_websocket_version, "12"); });
        rejected([](auto& r) { r.set(Field::sec_websocket_key, "not-a-websocket-key"); });
        rejected([](auto& r) { r.set(Field::sec_websocket_key, "dGhlIHNhbXBsZSBub25jZR=="); });
        rejected([](auto& r) { r.set(Field::origin, "https://example.org/path"); });
        rejected([](auto& r) { r.set(Field::sec_websocket_protocol, "game-v1, game-v1"); });
        rejected([](auto& r) { r.set(Field::sec_websocket_extensions, "permessage-deflate; =oops"); });
        auto with_length = valid;
        with_length.content_length(1);
        check(with_length, http::status::payload_too_large);
        with_length.set(Field::expect, "100-continue");
        check(with_length, http::status::payload_too_large);
        rejected([](auto& r) { r.chunked(true); });

        std::ostringstream stream;
        stream << valid;
        const auto wire = stream.str();
        const auto with_body = wire.substr(0, wire.size() - 2) + "Content-Length: 1\r\n\r\nx";
        check_wire([&](auto& socket) { asio::write(socket, asio::buffer(with_body)); }, http::status::payload_too_large);
        check_wire([&](auto& socket) {
            asio::write(socket, asio::buffer(wire.data(), wire.size() - 1));
            std::this_thread::sleep_for(15ms);
            asio::write(socket, asio::buffer(wire.data() + wire.size() - 1, 1));
        },
                   http::status::switching_protocols);
        // Duplicate wire fields and aggregate header length belong to the framework parser.
        // A normalized Origin/Connection/key is still subject to our application checks.
        Client client(port);
        require(client.request("register", {{"display_name", "Player"}})["ok"] == true, "valid upgraded connection could not exchange game frames");
    }

    void fragment_control(std::uint16_t port) {
        auto check_registration = [port](std::string_view request, std::size_t split) {
            Client client(port);
            client.fragment(request.substr(0, split), false);
            client.pong();
            client.fragment(request.substr(split), true);

            const auto first = client.await_response("register");
            std::uint64_t user_id = 0;
            require(first.at("ok") == true && game_def::read_id(first, "user_id", user_id) && user_id != 0, "fragmented registration did not return a user ID");
            const auto second = client.request("register", {{"display_name", "Second"}});
            require(second.at("ok") == false && second.at("error") == "already_authenticated", "fragmented registration did not authenticate the connection");
        };
        auto request = Json{{"op", "register"}, {"display_name", "Player"}}.dump();
        check_registration(request, 12);
        // With a full data payload already buffered, the Pong must use its own byte budget.
        request.resize(game_def::MAX_MESSAGE_BYTES, ' ');
        check_registration(request, request.size());
    }

    void protocol_limits(std::uint16_t port) {
        for (const auto size : {8191U, 8192U}) {
            Client peer(port);
            auto body = Json{{"op", "register"}, {"display_name", "Player"}}.dump();
            body.resize(size, ' ');
            peer.send(body);
            require(peer.until([](const Json& item) { return item.value("op", "") == "register"; })["ok"] == true, "valid message boundary rejected");
        }
        for (const bool fragmented : {false, true}) {
            // Only this client thread registers users here, so adjacent IDs detect hidden registration.
            Client before(port);
            const auto before_id = before.request("register", {{"display_name", "Player"}}).at("user_id").get<std::string>();
            Client peer(port);
            auto body = Json{{"op", "register"}, {"display_name", "Player"}}.dump();
            body.resize(8193, ' ');
            bool closed = false;
            try {
                if (fragmented) {
                    peer.fragment(std::string_view(body).substr(0, 256), false);
                    peer.fragment(std::string_view(body).substr(256), true);
                } else
                    peer.send(body);
                peer.receive();
            } catch (const boost::system::system_error&) {
                closed = true;
            }
            require(closed, "oversized input accepted");
            Client after(port);
            const auto after_id = after.request("register", {{"display_name", "Player"}}).at("user_id").get<std::string>();
            require(std::stoull(after_id) == std::stoull(before_id) + 1, "oversized registration allocated an identity");
        }
        for (const auto size : {8191U, 8192U}) {
            Client peer(port);
            auto body = Json{{"op", "register"}, {"display_name", "Player"}}.dump();
            body.resize(size, ' ');
            peer.fragment(std::string_view(body).substr(0, 256), false);
            peer.fragment(std::string_view(body).substr(256), true);
            require(peer.until([](const Json& item) { return item.value("op", "") == "register"; })["ok"] == true, "valid fragmented input rejected");
        }

        auto local_request = drogon::HttpRequest::newHttpRequest();
        local_request->addHeader("origin", "http://[::1]:5173");
        for (const auto ip : {"127.0.0.1", "127.18.7.32", "::1", "::ffff:127.0.0.2"})
            require(game_net::detail::permits_local_admin(*local_request, ip), "eligible loopback transport denied");
        for (const auto ip : {"192.168.1.4", "::ffff:10.1.0.2", "::", "128.0.0.1"})
            require(!game_net::detail::permits_local_admin(*local_request, ip), "non-loopback transport accepted");

        for (const auto& headers : std::vector<std::map<std::string, std::string>>{
                 {{"Origin", "https://example.org:8443"}}, {{"Origin", "null"}}, {{"Forwarded", "for=127.0.0.1"}}, {{"X-Forwarded-For", "127.0.0.1"}}, {{"Via", "1.1 proxy"}}, {{"X-Real-IP", "::1"}}
             }) {
            Client remote(port, false, headers);
            require(remote.request("register", {{"display_name", "Guest"}, {"admin", true}}).at("error") == "local_admin_required", "restricted administrator registration accepted");
            require(remote.request("register", {{"display_name", "Guest"}}).at("ok") == true, "rejection consumed ordinary registration");
        }
        for (const bool admin : {false, true}) {
            for (const bool bot : {false, true}) {
                Client peer(port, false, {{"Origin", "http://localhost:5173"}});
                const auto result = peer.request("register", {{"display_name", "Flags"}, {"admin", admin}, {"bot", bot}, {"avatar", 255}});
                const auto id = std::stoull(result.at("user_id").get<std::string>());
                require((id >> 56) == static_cast<unsigned>(1 + 2 * bot + 4 * admin), "incorrect identity flags");
                Client restored(port, false, {{"Origin", "https://remote.example"}});
                require(restored.request("reconnect", {{"user_id", result.at("user_id")}, {"token", result.at("token")}}).at("user_id") == result.at("user_id"), "credential recovery unexpectedly restricted");
            }
        }
        const Json valid_fields{{"display_name", "Player"}};
        Client invalid(port);
        invalid.send("{");
        require(invalid.receive()["error"] == "invalid_request", "malformed JSON accepted");
        {
            constexpr auto field = "display_name";
            auto fields = valid_fields;
            fields.erase(field);
            require(invalid.request("register", fields)["error"] == "invalid_request", "missing registration field accepted");
            for (const auto& value : {Json(nullptr), Json(1), Json(true), Json::array(), Json::object()}) {
                fields = valid_fields;
                fields[field] = value;
                require(invalid.request("register", fields)["error"] == "invalid_request", "non-string registration field accepted");
            }
            constexpr auto error = "invalid_display_name";
            for (const auto size : {0U, 1U, 15U, 16U, 17U}) {
                Client peer(port);
                fields = valid_fields;
                fields[field] = std::string(size, 'x');
                const auto result = peer.request("register", fields);
                const bool valid = size >= 1 && size <= 16;
                require(result.value("ok", false) == valid && result.value("error", "") == (valid ? "" : error), "registration byte boundary wrong");
            }
            fields = valid_fields;
            fields[field] = "界界界界界界";
            require(invalid.request("register", fields)["error"] == error, "UTF-8 byte limit bypassed");
            fields[field] = "界界界界界a";
            Client utf8(port);
            require(utf8.request("register", fields)["ok"] == true, "16-byte UTF-8 field rejected");
        }
        for (const auto* field : {"bot", "temporary", "user_id", "permission", "permissions", "registration_permission", "token"}) {
            auto fields = valid_fields;
            fields[field] = "ADMIN";
            require(invalid.request("register", fields)["error"] == "invalid_request", "identity or permission injection accepted");
        }
        for (const auto& value : {Json(-1), Json(256), Json(0.5), Json(nullptr), Json(true), Json("2")})
            require(invalid.request("register", {{"display_name", "Player"}, {"avatar", value}}).at("error") == "invalid_request", "invalid avatar accepted");
        require(invalid.request("register", {{"display_name", "Player"}, {"admin", 1}}).at("error") == "invalid_request", "invalid admin flag accepted");
        auto obsolete_fields = valid_fields;
        obsolete_fields["seq"] = "1";
        require(invalid.request("register", obsolete_fields)["error"] == "invalid_request", "removed sequence field accepted");
        require(invalid.request("create_room")["error"] == "unauthenticated", "guest created room");

        // Escapes count after decoding; the raw message still obeys the 8192-byte wire limit.
        Client escaped(port);
        std::string escaped_field;
        for (int index = 0; index < 16; ++index)
            escaped_field += "\\u0061";
        escaped.send("{\"op\":\"register\",\"display_name\":\"" + escaped_field + "\"}");
        const auto escaped_result = escaped.until([](const Json& item) { return item.value("op", "") == "register"; });
        require(escaped_result["ok"] == true, "decoded registration length incorrect");
        Client escaped_reconnect(port);
        require(escaped_reconnect.request("reconnect", {{"user_id", escaped_result.at("user_id")}, {"token", escaped_result.at("token")}})["ok"] == true, "issued token failed to reconnect");

        Client whitespace(port), whitespace_reconnect(port);
        const auto whitespace_registration = whitespace.request("register", {{"display_name", " "}});
        require(whitespace_reconnect.request("reconnect", {{"user_id", whitespace_registration.at("user_id")}, {"token", whitespace_registration.at("token")}})["ok"] == true, "whitespace display name prevented recovery");
    }

    void outbox_and_snapshots(const std::vector<std::uint16_t>& ports, network_test::Process& process) {
        Client slow(ports.at(0));
        const auto paused = process.await_event("handshake_loop").at("index").get<std::size_t>();
        // Linux can assign each I/O loop its own ephemeral port. Try all listeners and check the actual owner.
        auto on_loop = [&](std::size_t index) {
            for (std::size_t attempt = 0; attempt < 32; ++attempt) {
                auto client = std::make_unique<Client>(ports[attempt % ports.size()]);
                if (process.await_event("handshake_loop").at("index") == index) return client;
            }
            throw std::runtime_error("could not connect to both I/O loops");
        };
        auto peer = on_loop(paused);
        auto host = on_loop(1 - paused);
        auto creator = on_loop(1 - paused);
        auto lobby = on_loop(1 - paused);
        for (auto* client : {&slow, peer.get(), host.get(), creator.get(), lobby.get()})
            require(client->request("register", {{"display_name", "Player"}}).at("ok") == true, "registration failed");

        const auto old_room = host->request("create_room").at("room_id");
        select_room(slow, old_room);
        require(slow.request("join_room").at("ok") == true, "slow consumer could not join");
        select_room(*peer, old_room);
        // Consume the initial room state before pausing. Bytes sent before the pause
        // can legitimately still be waiting in the TCP receive buffer after overflow.
        require(slow.request("room_snapshot").at("ok") == true, "snapshot request failed");
        slow.until([](const Json& m) { return m.value("event", "") == "private_snapshot"; });
        process.send({{"op", "pause_loop"}, {"index", paused}});
        process.await_event("paused");

        // Build a finite FIFO backlog while both replaceable channels become readable.
        constexpr int FAIRNESS_MESSAGES = 40;
        for (int i = 0; i < FAIRNESS_MESSAGES; ++i) {
            const auto text = "fair-" + std::to_string(i);
            require(host->request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", text}}}}).at("ok") == true, "fairness producer stalled");
            host->until([&](const Json& m) { return m.value("event", "") == "chat" && m.at("text") == text; });
        }
        require(host->request("game_request", {{"data", {{"action", "sit"}, {"seat", 0}}}}).at("ok") == true, "snapshot setup failed");
        require(host->request("game_request", {{"data", {{"action", "ready"}}}}).at("ok") == true, "snapshot update failed");
        std::this_thread::sleep_for(1200ms);
        process.send({{"op", "resume_loop"}});
        int ordinary = 0;
        bool snapshot = false, calibration = false;
        while (ordinary < FAIRNESS_MESSAGES) {
            const auto m = slow.receive();
            const auto event = m.value("event", "");
            if (event == "chat") {
                require(m.at("text") == "fair-" + std::to_string(ordinary), "ordinary FIFO reordered");
                ++ordinary;
                if (ordinary > 16) require(snapshot && calibration, "automatic output starved behind ordinary groups");
            } else if (event == "room_snapshot") {
                for (const auto& member : m.at("members"))
                    snapshot |= member.at("ready") == true && member.at("seat") == 0;
            } else if (event == "calibration") {
                calibration = true;
            }
        }
        process.send({{"op", "pause_loop"}, {"index", paused}});
        process.await_event("paused");

        const auto new_room = creator->request("create_room").at("room_id");
        // Each successful chat produces a receipt and a broadcast. The other loop
        // keeps draining, while the paused peer's mailbox reaches capacity.
        for (std::size_t i = 0; i <= game_def::Endpoint::DELIVERY_CAPACITY; ++i) {
            const auto text = std::to_string(i);
            if (i % 8 == 0) {
                require(creator->request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", text}}}}).at("ok") == true, "unrelated room stalled");
                require(creator->until([](const Json& m) { return m.value("event", "") == "chat"; }).at("text") == text, "unrelated room lost chat");
            }
            require(host->request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", text}}}}).at("ok") == true, "paused consumer stalled the worker");
            require(host->until([](const Json& item) { return item.value("event", "") == "chat"; }).at("text") == text, "healthy consumer lost a delivery");
        }
        require(host->request("close_room").at("ok") == true, "old room failed to close");
        select_room(*lobby, new_room); // Confirm publication on the healthy loop.
        process.send({{"op", "resume_loop"}});
        require(peer->request("switch_room", {{"room_id", new_room}}).at("ok") == true, "resumed loop missed the newest snapshot");
        require(peer->request("switch_room", {{"room_id", old_room}}).at("error") == "room_unavailable", "retired room remained selectable");
        bool closed = false;
        try {
            for (;;) {
                const auto delivered = slow.receive();
                require(delivered.value("event", "") != "chat", "overflowed connection delivered a queued chat");
            }
        } catch (const boost::system::system_error& ex) {
            closed = ex.code() == asio::error::eof || ex.code() == asio::error::connection_reset || ex.code() == asio::error::connection_aborted || ex.code() == websocket::error::closed;
        }
        require(closed, "overflowed connection delivered queued output or stayed open");
        require(creator->request("switch_room", {{"room_id", new_room}}).at("error") == "already_in_room", "overflow closed a healthy endpoint");
        auto previous = on_loop(paused);
        const auto registration = previous->request("register", {{"display_name", "Recover"}});
        select_room(*previous, new_room);
        require(previous->request("join_room").at("ok") == true, "old generation failed to bind");
        auto replacement = on_loop(1 - paused);
        process.send({{"op", "pause_loop"}, {"index", paused}});
        process.await_event("paused");
        require(creator->request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", "queued before takeover"}}}}).at("ok") == true, "queued chat failed");
        require(replacement->request("reconnect", {{"user_id", registration.at("user_id")}, {"token", registration.at("token")}}).at("room_id") == new_room, "replacement failed to bind");
        process.send({{"op", "resume_loop"}});
        previous->until([](const Json& m) {
            require(m.value("text", "") != "queued before takeover", "old connection delivered queued member output");
            return m.value("event", "") == "replaced";
        });
    }

    void chat_benchmark(std::uint16_t port, Process& process) {
        constexpr int CLIENTS = 16, BURST = 16, ROUNDS = 80;
        std::vector<std::unique_ptr<Client>> clients;
        std::vector<std::string> ids, tokens;
        Json room;
        for (int i = 0; i < CLIENTS; ++i) {
            auto peer = std::make_unique<Client>(port);
            const auto receipt = peer->request("register", {{"display_name", "bench"}});
            ids.push_back(receipt.at("user_id"));
            tokens.push_back(receipt.at("token"));
            if (!i)
                room = peer->request("create_room").at("room_id");
            else {
                select_room(*peer, room);
                require(peer->request("join_room").at("ok") == true, "benchmark join");
            }
            clients.push_back(std::move(peer));
        }
        for (auto& peer : clients)
            peer->received_bytes = 0;
        std::vector<double> samples;
        const auto begin = Clock::now();
        for (int round = 0; round < ROUNDS; ++round) {
            auto& sender = *clients.at(round % CLIENTS);
            std::array<Clock::time_point, BURST> starts;
            for (int i = 0; i < BURST; ++i) {
                starts[i] = Clock::now();
                sender.submit("game_request", {{"data", {{"action", "spectator_chat"}, {"text", std::to_string(i) + std::string(128, 'x')}}}});
            }
            for (int i = 0; i < BURST; ++i) {
                require(sender.await_response("game_request").at("ok") == true, "benchmark receipt");
                samples.push_back(std::chrono::duration<double, std::milli>(Clock::now() - starts[i]).count());
            }
            for (auto& peer : clients)
                for (int i = 0; i < BURST; ++i) {
                    const auto chat = peer->until([](const Json& item) { return item.value("event", "") == "chat"; });
                    require(chat.at("sender") == ids.at(round % CLIENTS) && chat.at("text") == std::to_string(i) + std::string(128, 'x'), "broadcast missing or reordered");
                }
        }
        const auto elapsed = std::chrono::duration<double>(Clock::now() - begin).count();
        std::sort(samples.begin(), samples.end());
        std::printf("requests=%zu broadcasts=%zu requests/s=%.2f p95_ms=%.3f p99_ms=%.3f\n", samples.size(), samples.size() * CLIENTS, samples.size() / elapsed, samples[(samples.size() * 95 - 1) / 100], samples[(samples.size() * 99 - 1) / 100]);
        std::size_t wire_bytes = 0;
        for (const auto& peer : clients)
            wire_bytes += peer->received_bytes;
        std::printf("received_payload_bytes=%zu\n", wire_bytes);
        process.send({{"op", "metrics"}});
        std::printf("peak_pending_bytes=%zu\n", process.await_event("metrics").at("peak_pending_bytes").get<std::size_t>());
        // Concurrent reconnects use independent transports and must retain all sixteen leases.
        std::vector<std::unique_ptr<Client>> resumed;
        for (int i = 0; i < CLIENTS; ++i) {
            auto peer = std::make_unique<Client>(port);
            peer->submit("reconnect", {{"user_id", ids[i]}, {"token", tokens[i]}});
            resumed.push_back(std::move(peer));
        }
        for (auto& peer : resumed) {
            const auto reply = peer->await_response("reconnect");
            require(reply.at("ok") == true && reply.at("room_id") == room, "batch recovery failed");
        }
    }
    void lifecycle(std::uint16_t port, const Json& admin_credentials) {
        Client owner(port), other(port);
        owner.keep_game_messages = other.keep_game_messages = true;
        const auto owner_registration = owner.request("register", {{"display_name", "房主"}, {"avatar", 255}});
        const auto owner_id = owner_registration.at("user_id");
        const auto created = owner.request("create_room");
        require(created["ok"] == true && created["room_id"] == "0", "room zero creation failed");
        const auto room_id = created["room_id"];
        {
            Client admin(port);
            require(admin.request("reconnect", admin_credentials)["ok"] == true, "admin room zero authentication failed");
            select_room(admin, "0");
            require(admin.request("leave_room")["error"] == "not_member", "external admin acquired a personal binding");
        }
        const auto other_id = other.request("register", {{"display_name", "Player"}})["user_id"];
        select_room(other, room_id);
        require(other.request("join_room")["ok"] == true, "join failed");
        owner.until([&](const Json& m) { return m.value("event", "") == "member_joined" && m.at("user_id") == other_id; });
        owner.until([&](const Json& m) { return m.value("event", "") == "host_changed" && m.at("user_id") == owner_id; });
        expect_responses({
            {other, other.submit("close_room"), "forbidden"},
            {other, other.submit("kick_member", {{"target_id", owner_id}}), "forbidden"},
            {owner, owner.submit("game_request", {{"data", std::string(420, 'x')}}), "invalid_command"},
            {owner, owner.submit("game_request", {{"data", Json{{"action", "spectate"}}}})},
        });

        const std::string chat_text = "旁观发言\n" + std::string(120, '"');
        require(owner.request("game_request", {{"data", Json{{"action", "spectator_chat"}, {"text", chat_text}}}})["ok"] == true, "WebSocket chat rejected");
        for (auto* client : {&owner, &other}) {
            const auto message = client->until([](const Json& item) { return item.value("event", "") == "chat"; });
            require(message.at("channel") == "spectator" && message.at("text") == chat_text && message.at("sender") == owner_id && message.at("room_id") == room_id, "WebSocket chat changed payload or audience");
            require(message.at("avatar") == 255, "reserved avatar lost in chat");
            require(!message.contains("recipients") && !message.contains("role") && !message.contains("game_id"), "idle chat leaked routing information");
        }
        require(owner.request("game_request", {{"data", Json{{"action", "spectator_chat"}, {"text", std::string(501, 'a')}}}})["error"] == "message_too_large", "WebSocket chat text budget bypassed");

        // No reads means no automatic Pong; a quiet connection must stay open and keep its seat.
        owner.pong();
        std::this_thread::sleep_for(350ms);
        owner.until([](const Json& item) { return item.value("event", "") == "connection_status" && item.value("timed_out", false); });
        owner.pong();
        owner.until([](const Json& item) { return item.value("event", "") == "connection_status" && !item.value("timed_out", true); });
        require(owner.request("kick_member", {{"target_id", "0"}})["error"] == "not_member", "timeout changed host");
        owner.close_frame();
        owner.disconnect();
        std::this_thread::sleep_for(350ms);
        require(other.request("close_room")["error"] == "forbidden", "offline host transferred inside grace");

        Client resumed(port);
        require(resumed.request("reconnect", {{"user_id", owner_id}, {"token", owner_registration.at("token")}})["user_id"] == owner_id, "reconnect changed identity");
        require(resumed.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "game request after reconnect failed");
        Client replacement(port);
        require(replacement.request("reconnect", {{"user_id", owner_id}, {"token", owner_registration.at("token")}})["ok"] == true, "live takeover failed");
        resumed.until([](const Json& item) { return item.value("event", "") == "replaced"; });
        resumed.disconnect();
        require(replacement.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "old close revoked replacement");
        replacement.keep_game_messages = true;
        require(replacement.request("kick_member", {{"target_id", other_id}})["ok"] == true, "kick failed");
        other.until([](const Json& item) { return item.value("event", "") == "member_kicked"; });
        replacement.until([&](const Json& m) { return m.value("event", "") == "member_kicked" && m.at("user_id") == other_id; });
        require(other.request("game_request", {{"data", Json{{"action", "spectate"}}}})["error"] == "room_required", "kicked member retained binding");
        require(other.request("join_room").at("error") == "room_required", "stale selection was reused after removal");
        select_room(other, room_id);
        require(other.request("join_room")["ok"] == true, "kick blocked rejoin");
        require(replacement.request("leave_room")["ok"] == true, "leave failed");
        other.until([&](const Json& m) { return m.value("event", "") == "member_left" && m.at("user_id") == owner_id; });
        other.until([&](const Json& m) { return m.value("event", "") == "host_changed" && m.at("user_id") == other_id; });
        require(other.request("close_room")["ok"] == true, "host closure failed");
        other.until([](const Json& item) { return item.value("event", "") == "room_closed"; });
        require(replacement.request("logout")["ok"] == true, "logout failed");
        Client fresh(port);
        require(fresh.request("reconnect", {{"user_id", owner_id}, {"token", owner_registration.at("token")}})["error"] == "invalid_credentials", "logout retained identity");
        require(fresh.request("register", {{"display_name", "Player"}})["user_id"] != owner_id, "identity ID reused");
    }

    void identity_scenario(std::uint16_t port) {
        Client first(port), second(port), outsider(port);
        const Json fields{{"display_name", "Same name"}};
        const auto first_request = first.submit("register", fields);
        const auto second_request = second.submit("register", fields);
        const auto first_result = first.await_response(first_request);
        const auto second_result = second.await_response(second_request);
        const auto first_id = first_result.at("user_id");
        const auto second_id = second_result.at("user_id");
        require(first_result["ok"] == true && second_result["ok"] == true && first_id != second_id, "same-name registration did not create separate identities");
        require(first_result.at("token") != second_result.at("token"), "duplicate registration token");
        const auto first_creation = first.submit("create_room");
        const auto second_creation = second.submit("create_room");
        const auto first_room = first.await_response(first_creation).at("room_id");
        const auto second_room = second.await_response(second_creation).at("room_id");
        require(first_room != second_room, "same-name coupled membership");

        const Json credentials{{"user_id", first_id}, {"token", first_result.at("token")}};
        for (const auto* field : {"user_id", "token"}) {
            auto incomplete = credentials;
            incomplete.erase(field);
            require(outsider.request("reconnect", incomplete)["error"] == "invalid_request", "missing reconnect credential accepted");
        }
        for (const auto& id : {Json(nullptr), Json(1), Json(true), Json::array(), Json::object(), Json(""), Json("01"), Json("-1"), Json("+1"), Json("1 "), Json("18446744073709551616")})
            require(outsider.request("reconnect", {{"user_id", id}, {"token", first_result.at("token")}})["error"] == "invalid_request", "malformed reconnect ID accepted");
        for (const auto& token : {Json(nullptr), Json(1), Json(true), Json::array(), Json::object()})
            require(outsider.request("reconnect", {{"user_id", first_id}, {"token", token}})["error"] == "invalid_request", "non-string reconnect token accepted");
        for (const auto& token : {std::string{}, std::string(63, 'f'), std::string(65, '0'), std::string(64, 'A'), std::string(64, 'g')})
            require(outsider.request("reconnect", {{"user_id", first_id}, {"token", token}})["error"] == "invalid_token", "malformed reconnect token accepted");
        const auto masked_id = std::to_string(std::stoull(first_id.get<std::string>()) & game_def::User::ID_MASK);
        for (const auto& id : {Json("0"), Json("18446744073709551615"), Json(masked_id)})
            require(outsider.request("reconnect", {{"user_id", id}, {"token", first_result.at("token")}})["error"] == "invalid_credentials", "unknown or incomplete identity authenticated");
        require(outsider.request("reconnect", {{"user_id", first_id}, {"token", second_result.at("token")}})["error"] == "invalid_credentials", "wrong token authenticated");
        require(outsider.request("reconnect", {{"user_id", first_id}, {"token", first_result.at("token")}, {"display_name", "Same name"}})["error"] == "invalid_request", "reconnect accepted unrelated fields");
        require(outsider.request("create_room")["error"] == "unauthenticated", "rejected reconnect bound identity");
        require(first.request("game_request", {{"data", Json{{"action", "spectate"}}}})["room_id"] == first_room, "failed reconnect affected original connection");
        require(second.request("game_request", {{"data", Json{{"action", "spectate"}}}})["room_id"] == second_room, "same-name coupled game state");
        require(first.request("register", fields)["error"] == "already_authenticated", "authenticated connection registered again");
        require(first.request("reconnect", credentials)["error"] == "already_authenticated", "authenticated connection reconnected again");
        require(first.request("game_request", {{"data", Json{{"action", "spectate"}}}, {"user_id", second_id}})["error"] == "invalid_request", "business request accepted wire identity");

        Client resumed(port);
        const auto restored = resumed.request("reconnect", credentials);
        require(restored["ok"] == true && restored["user_id"] == first_id && restored["room_id"] == first_room, "reconnect selected the wrong same-name identity");
        first.until([](const Json& item) { return item.value("event", "") == "replaced"; });
        require(second.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "reconnect replaced same-name peer");
        require(resumed.request("logout")["ok"] == true, "identity logout failed");
        require(outsider.request("reconnect", credentials)["error"] == "invalid_credentials", "revoked identity authenticated");
        Client second_resumed(port);
        const auto second_restored = second_resumed.request("reconnect", {{"user_id", second_id}, {"token", second_result.at("token")}});
        require(second_restored["user_id"] == second_id && second_restored["room_id"] == second_room, "logout revoked same-name peer");
        const auto fresh = outsider.request("register", fields);
        require(fresh["ok"] == true && fresh["user_id"] != first_id && fresh["user_id"] != second_id, "registration reused an identity");
        expect_responses({{second_resumed, second_resumed.submit("logout")}, {outsider, outsider.submit("logout")}});
    }

    void admin_routing(std::uint16_t port, const Json& admin_credentials) {
        Client admin(port), host(port), member(port), outsider(port);
        const auto admin_registration = admin.submit("reconnect", admin_credentials);
        const auto host_registration = host.submit("register", {{"display_name", "Player"}});
        const auto member_registration = member.submit("register", {{"display_name", "Player"}});
        const auto outsider_registration = outsider.submit("register", {{"display_name", "Player"}});
        const auto admin_id = admin.await_response(admin_registration)["user_id"];
        const auto host_id = host.await_response(host_registration)["user_id"];
        require(!admin_id.is_null() && !host_id.is_null(), "routing registration failed");
        const auto creation = host.submit("create_room");
        expect_responses({{member, member_registration}, {outsider, outsider_registration}});
        require(admin.request("switch_room", {{"room_id", "18446744073709551615"}})["error"] == "room_unavailable", "unknown room accepted");
        for (const auto& id : {Json(nullptr), Json(0), Json("01"), Json("-1"), Json("18446744073709551616")})
            require(admin.request("switch_room", {{"room_id", id}})["error"] == "invalid_request", "invalid room ID accepted");
        const auto room_b = host.await_response(creation)["room_id"];
        for (const auto* op : {"join_room", "leave_room", "game_request", "close_room", "kick_member", "force_abort"}) {
            Json fields = Json::object();
            if (std::string_view(op) == "game_request") fields["data"] = "missing target";
            if (std::string_view(op) == "kick_member") fields["target_id"] = host_id;
            // Wait before reusing an operation: I/O validation can overtake control replies.
            require(admin.request(op, fields)["error"] == "room_required", "missing room selection accepted");
            fields["room_id"] = room_b;
            require(admin.request(op, fields)["error"] == "invalid_request", "room routing field accepted");
        }
        require(admin.request("kick_member")["error"] == "invalid_request", "missing kick target accepted");
        require(admin.request("force_abort", {{"target_id", host_id}})["error"] == "invalid_request", "abort target field accepted");
        select_room(member, room_b);
        expect_responses({
            {member, member.submit("join_room")},
            {outsider, outsider.submit("switch_room", {{"room_id", room_b}})},
            {admin, admin.submit("switch_room", {{"room_id", room_b}})},
            {host, host.submit("force_abort"), "forbidden"},
        });
        expect_responses({
            {outsider, outsider.submit("game_request", {{"data", Json{{"action", "spectate"}}}}), "not_member"},
            {admin, admin.submit("force_abort")},
            {admin, admin.submit("game_request", {{"data", network_test::template_request()}})},
            {admin, admin.submit("game_request", {{"data", network_test::template_request()}})},
        });
        const auto max_id = std::to_string(UINT64_MAX);
        for (const auto& invalid : {Json(nullptr), Json(1), Json("01"), Json("+1"), Json("18446744073709551616")}) {
            const auto reply = member.request("game_request", {{"request_id", invalid}, {"data", Json::object()}});
            require(reply.at("error") == "invalid_request" && !reply.contains("request_id"), "invalid correlation id accepted");
        }
        for (auto obsolete : {Json{{"op", "query_room"}}, Json{{"op", "room_preview"}}, Json{{"op", "force_kick"}, {"target_id", host_id}}}) {
            obsolete["request_id"] = "0";
            member.send(obsolete.dump());
            const auto reply = member.until([](const auto& frame) { return frame.value("request_id", "") == "0"; });
            require(reply.at("error") == "invalid_request" && !reply.contains("op"), "obsolete operation accepted");
        }
        require(!member.request("list_rooms").contains("request_id"), "unsolicited correlation id");
        member.submit("game_request", {{"request_id", "0"}, {"data", {{"action", "get_template"}}}});
        member.submit("game_request", {{"request_id", max_id}, {"data", {{"action", "sit"}, {"seat", 90}}}});
        member.submit("game_request", {{"request_id", "2"}});
        for (const auto& id : {std::string("2"), max_id, std::string("0")}) {
            const auto ack = member.until([&](const auto& frame) { return frame.value("request_id", "") == id; });
            require(ack.at("op") == "game_request" && ack.at("ok") == (id == "0"), "pipelined replies lost request association");
        }
        const auto room_a = admin.request("create_room")["room_id"];
        require(admin.request("game_request", {{"data", network_test::template_request()}})["room_id"] == room_a, "admin request targeted the wrong room");
        select_room(admin, room_a); // The independent cache must discover A before the pipelined switch.
        select_room(admin, room_b);
        require(admin.request("join_room").at("error") == "already_in_room", "admin acquired a second membership");
        require(admin.request("room_snapshot").at("ok") == true, "admin lost personal snapshot");
        require(admin.request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", "in A"}}}}).at("room_id") == room_a, "admin chat followed selected B");
        require(admin.until([](const auto& item) { return item.value("event", "") == "chat"; }).at("room_id") == room_a, "chat delivered in the wrong room");
        // Capture B before switching to A; neither the queued command nor membership may be retargeted.
        admin.send(Json{{"op", "game_request"}, {"data", network_test::template_request()}}.dump());
        admin.send(Json{{"op", "switch_room"}, {"room_id", room_a}}.dump());
        bool game_seen = false, query_seen = false;
        while (!game_seen || !query_seen) {
            const auto message = admin.receive();
            if (message.value("op", "") == "game_request") {
                require(message.value("ok", false) && message["room_id"] == room_b, "queued request changed target");
                game_seen = true;
            }
            if (message.value("op", "") == "switch_room") {
                require(message.value("ok", false), "selection switch failed");
                query_seen = true;
            }
        }
        require(admin.request("game_request", {{"data", network_test::template_request()}})["room_id"] == room_a, "selection changed the request target");
        require(member.request("list_rooms").at("error") == "already_in_room", "room member browsed the lobby");
        require(member.request("switch_room", {{"room_id", room_a}}).at("error") == "already_in_room", "member switched rooms");
        require(member.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "selection lost original binding");
        select_room(admin, room_b);
        expect_responses({{admin, admin.submit("kick_member", {{"target_id", host_id}})}, {admin, admin.submit("close_room")}});
        member.until([](const Json& item) { return item.value("event", "") == "room_closed"; });
        require(outsider.request("join_room").at("error") == "room_closed", "stale selected handle admitted after closure");
        expect_responses({
            {admin, admin.submit("force_abort"), "room_closed"},
            {admin, admin.submit("switch_room", {{"room_id", room_b}}), "room_unavailable"},
            {admin, admin.submit("force_abort"), "room_required"},
        });
        require(admin.request("game_request", {{"data", {{"action", "spectate"}}}}).at("room_id") == room_a, "failed switch cleared personal binding");
        const auto peer_room = member.request("create_room").at("room_id");
        select_room(admin, peer_room);
        require(admin.request("leave_room").at("ok") == true, "admin could not leave personal room A");
        require(admin.request("room_snapshot").at("error") == "not_member", "admin leave retained membership in A");
        require(admin.request("game_request", {{"data", network_test::template_request()}}).at("room_id") == peer_room, "admin leave changed management target");
        require(admin.request("logout")["ok"] == true, "admin logout failed");
        Client fresh(port);
        require(fresh.request("reconnect", admin_credentials)["error"] == "invalid_credentials", "admin logout retained identity");
        require(fresh.request("register", {{"display_name", "Player"}})["user_id"] != admin_id, "wire re-registration reused admin identity");
        const auto room_d = peer_room;
        select_room(fresh, room_d);
        require(fresh.request("force_abort")["error"] == "forbidden", "wire re-registration retained ADMIN grant");
    }

    void await_shutdown(Client& client, std::chrono::milliseconds timeout = 5s) {
        const auto deadline = Clock::now() + timeout;
        try {
            // Already-started responses may arrive before the transport closes.
            while (Clock::now() < deadline)
                client.receive(std::chrono::ceil<std::chrono::milliseconds>(deadline - Clock::now()));
        } catch (const boost::system::system_error& error) {
            const auto code = error.code();
            if (code == websocket::error::closed || code == asio::error::eof || code == asio::error::connection_reset || code == asio::error::connection_aborted || code == asio::error::broken_pipe) return;
            throw;
        }
        throw std::runtime_error("shutdown did not close the connection");
    }

    void shutdown_scenario(std::uint16_t port, network_test::Process& process) {
        Client sender(port), observer(port), control(port);
        expect_responses({
            {sender, sender.submit("register", {{"display_name", "Player"}})},
            {observer, observer.submit("register", {{"display_name", "Player"}})},
            {control, control.submit("register", {{"display_name", "Player"}})},
        });
        const auto room = sender.request("create_room");
        require(room["ok"] == true, "shutdown room creation failed");
        select_room(observer, room["room_id"]);
        require(observer.request("join_room")["ok"] == true, "shutdown observer entry failed");
        require(sender.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "shutdown room request failed");

        // Leave receipts unread while submitting room and control work.
        constexpr std::uint64_t REQUEST_COUNT = 64;
        for (std::uint64_t index = 0; index < REQUEST_COUNT; ++index)
            sender.send(Json{{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}}.dump());
        control.send("{\"op\":\"create_room\"}");
        process.send({{"op", "stop"}, {"count", 4}});
        await_shutdown(sender);
        await_shutdown(observer);
        await_shutdown(control);
    }

    void expiry_scenario(std::uint16_t port, Process& process) {
        Client silent(port), survivor(port), offline(port);
        const auto silent_registration = silent.request("register", {{"display_name", "Silent"}});
        const auto silent_id = silent_registration.at("user_id");
        require(survivor.request("register", {{"display_name", "Survivor"}})["ok"] == true, "expiry survivor registration failed");
        const auto offline_registration = offline.request("register", {{"display_name", "Offline"}});
        const auto offline_id = offline_registration.at("user_id");
        const auto created = silent.request("create_room");
        require(created["ok"] == true, "expiry network room creation failed");
        select_room(survivor, created["room_id"]);
        require(survivor.request("join_room")["ok"] == true, "expiry survivor entry failed");
        // Both real disconnect and a transport that never answers Ping must expire.
        offline.disconnect();
        silent.pong();
        const auto activity_until = Clock::now() + 1100ms;
        const auto expiry_deadline = Clock::now() + 2300ms;
        do {
            // Keep sending invalid game input without reading automatic Ping/Pong.
            // Such input must never renew the silent member's response deadline.
            if (Clock::now() < activity_until) silent.submit("game_request", {{"data", {{"action", "invalid"}}}});
            // Only the healthy connection consumes its replies during this interval.
            require(survivor.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "healthy session lost during peer expiry");
            std::this_thread::sleep_for(25ms);
        } while (Clock::now() < expiry_deadline);
        silent.until([](const Json& item) { return item.value("event", "") == "session_expired"; });
        await_shutdown(silent);
        // Host authority transfers only after the worker observes revocation.
        require(survivor.request("kick_member", {{"target_id", "0"}})["error"] == "not_member", "expired host retained authority");
        Client fresh(port);
        require(fresh.request("reconnect", {{"user_id", silent_id}, {"token", silent_registration.at("token")}})["error"] == "invalid_credentials", "silent credentials survived expiry");
        require(fresh.request("reconnect", {{"user_id", offline_id}, {"token", offline_registration.at("token")}})["error"] == "invalid_credentials", "disconnected credentials survived expiry");
        const auto registration = fresh.request("register", {{"display_name", "Fresh"}});
        require(registration["ok"] == true && registration["user_id"] != silent_id, "expired network identity was reused");
        select_room(fresh, created["room_id"]);
        require(fresh.request("join_room")["ok"] == true, "expired network member prevented entry");
        require(survivor.request("logout")["ok"] == true, "healthy control session did not survive expiry scenario");
        require(fresh.request("logout")["ok"] == true, "fresh session cleanup failed");
        // Leave both logout transports open without consuming the server's Close frame.
        // A third peer initiates the WebSocket close itself but also withholds the TCP FIN.
        asio::io_context io;
        websocket::stream<asio::ip::tcp::socket> peer(io);
        peer.next_layer().connect({asio::ip::address_v4::loopback(), port});
        peer.handshake("127.0.0.1:" + std::to_string(port), "/ws/game");
        constexpr std::array<unsigned char, 6> MASKED_EMPTY_CLOSE{0x88, 0x80, 0x12, 0x34, 0x56, 0x78};
        asio::write(peer.next_layer(), asio::buffer(MASKED_EMPTY_CLOSE));
        process.send({{"op", "await_no_connections"}});
        process.await_event("no_connections");
    }

    void restart_credentials(const std::filesystem::path& executable) {
        Json previous;
        for (int boot = 0; boot < 2; ++boot) {
            Process process(executable, "match");
            const auto port = process.await_event("ready").at("ports").at(0).get<std::uint16_t>();
            Client player(port), reconnect(port);
            const auto receipt = player.request("register", {{"display_name", "Restart"}, {"request_id", "1"}});
            const auto token = receipt.at("token").get<std::string>();
            require(token.size() == 64 && token.find_first_not_of("0123456789abcdef") == std::string::npos, "invalid issued credential format");
            Json credentials{{"user_id", receipt.at("user_id")}, {"token", token}};
            require(receipt == Json{{"op", "register"}, {"request_id", "1"}, {"ok", true}, {"room_pending", false}, {"user_id", credentials.at("user_id")}, {"token", token}}, "registration receipt differs from protocol");
            if (boot) {
                require(previous.at("user_id") == credentials.at("user_id") && previous.at("token") != token, "restart failed to exercise reused identity number");
                require(reconnect.request("reconnect", previous).at("error") == "invalid_credentials", "obsolete credential restored a new identity");
            }
            const auto restored = reconnect.request("reconnect", credentials);
            require(restored.at("ok") && !restored.contains("token"), "new credential failed or leaked into reconnect receipt");
            previous = std::move(credentials);
            process.send({{"op", "stop"}});
            require(process.await_exit() == 0, "restart fixture did not exit cleanly");
        }
    }

    void authentication_scenario(std::uint16_t port, Process& process) {
        // Neither socket reaches the WebSocket controller. The peer never finishes the first
        // header or acknowledges TCP shutdown after the second request is rejected.
        asio::io_context io;
        asio::ip::tcp::socket pending(io), rejected(io);
        for (auto* socket : {&pending, &rejected})
            socket->connect({asio::ip::address_v4::loopback(), port});
        constexpr std::string_view HEADER = "GET /ws/game HTTP/1.1\r\nHost: localhost\r\n";
        asio::write(pending, asio::buffer(HEADER));
        asio::write(rejected, asio::buffer(std::string(HEADER) + "\r\n"));
        Client owner(port);
        const auto registration = owner.request("register", {{"display_name", "Owner"}});
        require(registration["ok"] == true, "authentication owner registration failed");
        require(owner.request("create_room")["ok"] == true, "authentication owner room failed");
        const auto owner_id = registration.at("user_id");

        Client silent(port), ponger(port), invalid(port), malformed(port);
        // Closing before the deadline must leave only harmless weak timer captures.
        for (std::size_t index = 0; index < 4; ++index) {
            Client abandoned(port);
            abandoned.disconnect();
        }
        const auto activity_end = Clock::now() + 750ms;
        const auto expiry_wait = Clock::now() + TEST_AUTHENTICATION_TIMEOUT + 250ms;
        do {
            ponger.pong();
            require(invalid.request("reconnect", {{"user_id", owner_id}, {"token", std::string(64, '0')}})["error"] == "invalid_credentials", "failed authentication changed owner");
            malformed.send("{");
            require(malformed.receive()["error"] == "invalid_request", "malformed authentication input accepted");
            std::this_thread::sleep_for(20ms);
        } while (Clock::now() < activity_end);
        std::this_thread::sleep_until(expiry_wait);
        await_shutdown(silent, 250ms);
        await_shutdown(ponger, 250ms);
        await_shutdown(invalid, 250ms);
        await_shutdown(malformed, 250ms);
        require(owner.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "authenticated owner expired with guests");

        Client recovered(port);
        const auto recovery = recovered.request("reconnect", {{"user_id", owner_id}, {"token", registration.at("token")}});
        require(recovery["ok"] == true && recovery["user_id"] == owner_id, "reconnect before authentication deadline failed");
        owner.until([](const Json& item) { return item.value("event", "") == "replaced"; });
        owner.disconnect();
        std::this_thread::sleep_for(TEST_AUTHENTICATION_TIMEOUT + 250ms);
        require(recovered.request("game_request", {{"data", Json{{"action", "spectate"}}}})["ok"] == true, "late authentication timer closed recovered connection");
        require(recovered.request("logout")["ok"] == true, "authentication scenario cleanup failed");
        process.send({{"op", "await_no_connections"}});
        process.await_event("no_connections");
    }

    void startup_failure_scenario(std::string_view scenario) {
        // A separate process keeps this failure independent of run-once initialization.
        auto command = std::make_shared<game_net::ControlRequest>();
        auto request = std::make_shared<game_def::Request>();
        request->operation = game_def::Operation::register_user;
        request->display_name = "Player";
        command->request = request;
        command->endpoint = std::make_shared<game_def::Endpoint>();
        command->endpoint->connection_id = 1;
        // Establish admission first so startup failure must actually revoke it and discard pending work.
        require(game_net::SessionService::initialize(), "startup failure fixture initialization failed");
        require(game_net::SessionService::request_push(command), "startup failure fixture admission failed");
        game_net::ServerOptions options;
        if (scenario == "startup_failure")
            options.io_threads = 0;
        else
            options.worker_shutdown_timeout = scenario == "zero_shutdown_timeout" ? 0ms : -1ms;
        require(game_net::GameServer::run(options) != 0, "invalid startup configuration succeeded");
        require(!game_net::SessionService::request_push(command), "failed startup admitted control work");
        game_net::SessionService::poll();
        require(!command->endpoint->is_authenticated(), "failed startup authenticated a connection");
    }
} // namespace

namespace {
    void worker_shutdown_scenario(const std::filesystem::path& executable, const std::string& scenario) {
        const bool timeout = scenario != "shutdown";
        const std::chrono::milliseconds expected_timeout = scenario == "shutdown_timeout" ? 2s : 30s;
        std::vector<std::string> modes{"request", "failure"};
        if (!timeout) {
            modes.push_back("int");
            modes.push_back("term");
#ifdef _WIN32
            modes.push_back("ctrl_c");
            modes.push_back("break");
#endif
        }
        for (const auto& mode : modes) {
            std::fprintf(stderr, "%s via %s\n", scenario.c_str(), mode.c_str());
            network_test::Process process(executable, scenario);
            const auto ready = process.await_event("ready");
            const auto ports = ready.at("ports").get<std::vector<std::uint16_t>>();
            std::vector<std::unique_ptr<Client>> authenticated;
            std::vector<std::unique_ptr<Client>> guests;
            asio::io_context io;
            std::vector<asio::ip::tcp::socket> pending_http;
            for (const auto port : ports) {
                auto peer = std::make_unique<Client>(port);
                require(peer->request("register", {{"display_name", "Shutdown"}})["ok"] == true, "shutdown authentication failed");
                authenticated.push_back(std::move(peer));
                guests.push_back(std::make_unique<Client>(port));
                auto& socket = pending_http.emplace_back(io);
                socket.connect({asio::ip::address_v4::loopback(), port});
                // Leave the HTTP upgrade header unfinished in Drogon's parser.
                const std::string header = "GET /ws/game HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n";
                asio::write(socket, asio::buffer(header));
            }
            process.send({{"op", "arm_workers"}});
            const auto worker_count = process.await_event("workers_armed").at("count").get<std::size_t>();
            process.send({{"op", "pause_io"}});
            process.await_event("io_paused");
            const auto requested_at = Clock::now();
            if (mode == "request" || mode == "failure")
                process.send({{"op", "stop"}, {"count", 4}});
            else
                process.send({{"op", "signal"}, {"signal", mode}});
            process.send({{"op", "await_stopping"}});
            process.await_event("stopping");
            // A short pause must still permit normal worker cleanup before the deadline.
            const auto hold_until = Clock::now() + 100ms;
            do {
                require(process.running(), "process killed a paused worker");
                std::this_thread::sleep_for(1ms);
            } while (Clock::now() < hold_until);
            // Publish failure during the join, then prove a later success cannot overwrite it.
            if (mode == "failure") {
                process.send({{"op", "stop"}, {"exit_code", 42}});
                process.send({{"op", "stop"}, {"exit_code", 7}});
            }
            process.send({{"op", "stop"}, {"count", 4}});
            if (timeout) {
                // The fixture selects the timeout through the public startup configuration.
                while (Clock::now() < requested_at + expected_timeout * 3 / 4) {
                    require(process.running(), "watchdog exited before the worker grace period");
                    std::this_thread::sleep_for(10ms);
                }
                // Keep tolerance below the late request's offset, so resetting the budget fails.
                process.send({{"op", "stop"}, {"count", 4}});
                const auto exit_tolerance = std::min(expected_timeout / 2, std::chrono::milliseconds(5s));
                const auto remaining = std::chrono::ceil<std::chrono::milliseconds>(requested_at + expected_timeout + exit_tolerance - Clock::now());
                require(remaining > 0ms, "test driver missed the shutdown deadline");
                require(process.await_exit(remaining) == (mode == "failure" ? 42 : 1), "timeout did not preserve failure exit status");
                require(Clock::now() - requested_at >= expected_timeout, "watchdog shortened the worker grace period");
                require(!process.has_event("error"), "fixture failed during timeout scenario");
                require(!process.has_event("worker_finished") && !process.has_event("worker_exited"), "paused workers unexpectedly completed before timeout");
            } else {
                process.send({{"op", "release_workers"}});
                require(process.await_exit(5s) == (mode == "failure" ? 42 : 0), "unexpected shutdown exit code");
                for (const auto* event : {"worker_finished", "worker_exited"}) {
                    std::vector<bool> seen(worker_count, false);
                    for (std::size_t count = 0; count < worker_count; ++count) {
                        const auto index = process.await_event(event, 250ms).at("index").get<std::size_t>();
                        require(index < seen.size() && !seen[index], "duplicate or invalid worker completion");
                        seen[index] = true;
                    }
                }
            }
            for (const auto& peer : authenticated)
                await_shutdown(*peer);
            for (const auto& peer : guests)
                await_shutdown(*peer);
            for (auto& socket : pending_http) {
                socket.non_blocking(true);
                const auto deadline = Clock::now() + 5s;
                for (;;) {
                    char byte;
                    boost::system::error_code error;
                    socket.read_some(asio::buffer(&byte, 1), error);
                    if (error == asio::error::eof || error == asio::error::connection_reset || error == asio::error::connection_aborted) break;
                    require(!error || error == asio::error::would_block || error == asio::error::try_again, "unexpected HTTP transport failure");
                    require(Clock::now() < deadline, "unfinished HTTP connection survived process exit");
                    std::this_thread::sleep_for(1ms);
                }
            }
        }
    }
} // namespace

int main(int argc, char* argv[]) {
    try {
        require(argc == 2 || argc == 3, "missing fixture executable or invalid arguments");
        require(game_net::ServerOptions{}.worker_shutdown_timeout == 30s, "default worker shutdown budget changed");
        const std::filesystem::path executable(argv[1]);
        const std::string scenario = argc == 3 ? argv[2] : "normal";
        if (scenario == "startup_failure" || scenario == "zero_shutdown_timeout" || scenario == "negative_shutdown_timeout") {
            startup_failure_scenario(scenario);
            return 0;
        }
        if (scenario == "shutdown" || scenario == "shutdown_timeout" || scenario == "shutdown_timeout_slow") {
            worker_shutdown_scenario(executable, scenario);
            return 0;
        }
        network_test::Process process(executable, scenario);
        const auto ready = process.await_event("ready");
        const auto ports = ready.at("ports").get<std::vector<std::uint16_t>>();
        const auto port = ports.at(0);
        if (scenario == "watermark") {
            Client slow(port, true), healthy(port);
            require(healthy.request("register", {{"display_name", "Reader"}}).at("ok") == true, "healthy reader could not register");
            require(process.await_event("watermark_result").at("closed") == true, "TCP backlog exceeded watermark without closing");
            require(healthy.request("list_rooms").at("ok") == true, "slow reader took down another connection");
        } else if (scenario == "fragment_control")
            fragment_control(port);
        else if (scenario == "benchmark")
            chat_benchmark(port, process);
        else if (scenario == "handshake")
            handshake_admission(port);
        else if (scenario == "outbox")
            outbox_and_snapshots(ports, process);
        else if (scenario == "authentication")
            authentication_scenario(port, process);
        else if (scenario == "expiry")
            expiry_scenario(port, process);
        else {
            require(scenario == "normal", "unknown network test scenario");
            const auto& admin_credentials = ready.at("admin");
            protocol_limits(port);
            lifecycle(port, admin_credentials);
            identity_scenario(port);
            admin_routing(port, admin_credentials);
            shutdown_scenario(port, process);
        }
        if (scenario != "normal") process.send({{"op", "stop"}});
        require(process.await_exit() == 0, "server exited with failure");
        if (scenario == "normal") restart_credentials(executable);
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "network scenario: %s\n", error.what());
        return 1;
    }
}
