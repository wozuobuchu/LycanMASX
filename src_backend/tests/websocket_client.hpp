#pragma once
#include "GAME_NET/game_server.hpp"
#include "GAME_NET/session_service.hpp"
#include "network_process.hpp"

#include <algorithm>
#include <atomic>
#include <boost/asio.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>
#include <cstdio>
#include <deque>
#include <functional>
#include <map>
#include <sstream>
#include <thread>

namespace network_test {
    namespace asio = boost::asio;
    namespace beast = boost::beast;
    namespace websocket = beast::websocket;
    using Json = game_def::Json;
    using Clock = game_def::Clock;
    using namespace std::chrono_literals;
    constexpr auto TEST_AUTHENTICATION_TIMEOUT = 1s;

    inline void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    class Client {
    public:
        std::size_t received_bytes = 0;
        explicit Client(std::uint16_t port, bool slow_reader = false, const std::map<std::string, std::string>& headers = {}) : socket_(io_) {
            if (slow_reader) {
                socket_.next_layer().open(asio::ip::tcp::v4());
                socket_.next_layer().set_option(asio::socket_base::receive_buffer_size(4096));
                socket_.set_option(websocket::stream_base::decorator([](websocket::request_type& request) { request.set("X-Watermark-Probe", "1"); }));
            }
            if (!headers.empty()) socket_.set_option(websocket::stream_base::decorator([headers](websocket::request_type& request) {
                for (const auto& [name, value] : headers) request.set(name, value);
            }));
            socket_.next_layer().connect({asio::ip::make_address("127.0.0.1"), port});
            socket_.handshake("127.0.0.1:" + std::to_string(port), "/ws/game");
            socket_.text(true);
            socket_.auto_fragment(false);
            const auto hello = until([](const Json& item) { return item.value("event", "") == "hello"; });
            connection_id = hello.at("connection_id").get<std::string>();
            require(hello == Json{{"event", "hello"}, {"connection_id", connection_id}, {"max_message_bytes", 8192}, {"max_chat_codepoints", 500}, {"max_chat_bytes", 2048}}, "unexpected hello payload");
        }

        void send(std::string_view text) { socket_.write(asio::buffer(text.data(), text.size())); }
        void fragment(std::string_view text, bool final) { socket_.write_some(final, asio::buffer(text.data(), text.size())); }
        void pong() { socket_.pong(websocket::ping_data(connection_id)); }
        void disconnect() {
            boost::system::error_code error;
            socket_.next_layer().close(error);
        }
        void close_frame() {
            boost::system::error_code error;
            socket_.close(websocket::close_code::normal, error);
        }

        Json receive(std::chrono::milliseconds timeout = 3s) {
            beast::flat_buffer buffer;
            boost::system::error_code error;
            bool complete = false;
            io_.restart();
            socket_.async_read(buffer, [&](boost::system::error_code result, std::size_t) {
                error = result;
                complete = true;
                io_.stop();
            });
            io_.run_for(timeout);
            if (!complete) {
                boost::system::error_code ignored;
                socket_.next_layer().cancel(ignored);
                io_.restart();
                io_.run();
                throw std::runtime_error("application response timeout");
            }
            if (error) throw boost::system::system_error(error);
            require(buffer.size() <= game_def::MAX_MESSAGE_BYTES && socket_.got_text(), "invalid outbound message size/type");
            received_bytes += buffer.size();
            auto message = Json::parse(beast::buffers_to_string(buffer.data()));
            if (observed) observed(message, buffer.size());
            require(!message.contains("seq"), "output contains a removed sequence field");
            if (message.value("event", "") == "page") {
                const auto id = message.at("version");
                const auto kind = message.at("kind");
                const bool personal = kind == "private_snapshot" || message.value("stream", "") == "private";
                const auto private_stream = personal ? message.at("private_stream_id") : Json(nullptr);
                if (page_started) page_started(message);
                std::string joined;
                for (std::size_t index = 0;; ++index) {
                    require(message.at("index") == index && message.at("version") == id && message.at("kind") == kind, "inconsistent page group");
                    if (personal) require(message.at("private_stream_id") == private_stream, "mixed private streams in one page group");
                    joined += message.at("fragment").get<std::string>();
                    if (message.at("last") == true) break;
                    beast::flat_buffer next;
                    socket_.read(next);
                    received_bytes += next.size();
                    require(next.size() <= game_def::MAX_MESSAGE_BYTES, "oversized continuation page");
                    message = Json::parse(beast::buffers_to_string(next.data()));
                }
                auto payload = Json::parse(joined);
                if (personal) require(payload.at("private_stream_id") == private_stream, "private page header disagrees with payload");
                return payload;
            }
            return message;
        }

        template <typename Predicate>
        Json until(Predicate predicate) {
            for (auto it = responses_.begin(); it != responses_.end(); ++it) {
                if (!predicate(*it)) continue;
                auto result = std::move(*it);
                responses_.erase(it);
                return result;
            }
            const auto deadline = Clock::now() + 5s;
            do {
                auto message = receive();
                if (predicate(message)) return message;
                // Preserve chat and receipts while awaiting a different worker response.
                if (message.contains("op") || message.value("event", "") == "chat" || keep_game_messages) responses_.push_back(std::move(message));
            } while (Clock::now() < deadline);
            throw std::runtime_error("expected message missing");
        }

        std::string submit(std::string op, Json fields = Json::object()) {
            fields["op"] = op;
            send(fields.dump());
            return op;
        }

        Json await_response(std::string_view op) {
            return until([&](const Json& item) { return item.value("op", "") == op; });
        }

        Json request(std::string op, Json fields = Json::object()) {
            return await_response(submit(std::move(op), std::move(fields)));
        }

        std::function<void(const Json&)> page_started;
        std::function<void(const Json&, std::size_t)> observed;
        bool keep_game_messages = false;

        std::string connection_id;

    private:
        asio::io_context io_;
        websocket::stream<asio::ip::tcp::socket> socket_;
        std::deque<Json> responses_;
    };

    inline void select_room(Client& client, const Json& room_id) {
        const auto deadline = Clock::now() + 4s;
        do {
            const auto list = client.request("list_rooms");
            const auto& ids = list.at("room_ids");
            if (std::find(ids.begin(), ids.end(), room_id) == ids.end()) {
                std::this_thread::sleep_for(20ms);
                continue;
            }
            const auto result = client.request("switch_room", {{"room_id", room_id}});
            if (result.value("ok", false)) return;
            require(result.value("error", "") == "room_unavailable", "room query failed unexpectedly");
            std::this_thread::sleep_for(20ms); // Discovery waits for the production timer, not a forced refresh.
        } while (Clock::now() < deadline);
        throw std::runtime_error("room cache did not discover the room");
    }
} // namespace network_test
