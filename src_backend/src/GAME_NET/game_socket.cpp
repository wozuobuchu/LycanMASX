#include "../GAME_LOGIC/chat.hpp"
#include "io_loop.hpp"
#include "websocket_handshake.hpp"
#include <drogon/WebSocketController.h>
#include <drogon/drogon.h>
#include <trantor/net/EventLoop.h>
namespace game_net::io {
    using namespace game_def;
    namespace {
        std::atomic<std::uint64_t> next_connection_id{1};
        // Called only on the transport's I/O loop. Each timer retains weak handles only;
        // closed or authenticated connections need no action when the one-shot callback runs.
        void arm_authentication_timeout(trantor::EventLoop* loop, const std::weak_ptr<drogon::WebSocketConnection>& weak_connection, const std::shared_ptr<Endpoint>& endpoint) {
            const auto remaining = std::max(Clock::duration::zero(), endpoint->authentication_deadline - Clock::now());
            const auto delay = std::chrono::ceil<std::chrono::milliseconds>(remaining);
            loop->runAfter(delay, [loop, weak_connection, weak_endpoint = std::weak_ptr<Endpoint>(endpoint)] {
                const auto transport = weak_connection.lock();
                const auto target = weak_endpoint.lock();
                if (!transport || !target || !transport->connected() || stopping.load(std::memory_order_relaxed)) return;
                try {
                    if (target->expire_authentication()) {
                        target->connected.store(false, std::memory_order_relaxed);
                        target->request_close();
                        close_transport(transport);
                    } else if (!target->is_authenticated()) {
                        // A framework clock conversion may fire early; keep the original steady deadline.
                        arm_authentication_timeout(loop, weak_connection, target);
                    }
                } catch (...) {
                    // Failure to rearm must not leave an unauthenticated connection without a deadline.
                    if (target->expire_authentication(Clock::time_point::max())) {
                        target->connected.store(false, std::memory_order_relaxed);
                        target->request_close();
                        close_transport(transport);
                    }
                }
            });
        }

        // Drogon requires these virtual method spellings; all application helpers use snake_case.
        class GameSocket final : public drogon::WebSocketController<GameSocket, false> {
        public:
            /** @brief Register the application WebSocket endpoint. */
            static void initPathRouting() { registerSelf__(detail::GAME_WEBSOCKET_PATH, {}); }

            /** @brief Initialize context on the owning I/O thread. @param request Upgrade request. @param connection Accepted transport. */
            void handleNewConnection(const drogon::HttpRequestPtr& request, const drogon::WebSocketConnectionPtr& connection) override {
                try {
                    if (stopping.load(std::memory_order_relaxed)) {
                        close_transport(connection);
                        return;
                    }
                    const auto tcp = request->getConnectionPtr().lock();
                    if (!tcp) {
                        close_transport(connection);
                        return;
                    }
                    constexpr auto MAX_BUFFERED_BYTES = MAX_MESSAGE_BYTES * Endpoint::DELIVERY_CAPACITY;

                    const auto accepted_at = Clock::now();
                    auto context = std::make_shared<UserConnection>();
                    auto endpoint = std::make_shared<Endpoint>();
                    tcp->setHighWaterMarkCallback([weak = std::weak_ptr<Endpoint>{endpoint}](const trantor::TcpConnectionPtr& slow, std::size_t) {
                        if (auto target = weak.lock()) target->request_close();
                        close_transport(slow);
                    },
                                                  MAX_BUFFERED_BYTES);
                    const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::time_point::max() - accepted_at);
                    endpoint->authentication_deadline = active_policy.authentication_timeout >= remaining ? Clock::time_point::max() : accepted_at + active_policy.authentication_timeout;
                    auto connection_id = next_connection_id.load(std::memory_order_relaxed);
                    do {
                        if (connection_id == std::numeric_limits<std::uint64_t>::max()) {
                            close_transport(connection);
                            return;
                        }
                    } while (!next_connection_id.compare_exchange_weak(connection_id, connection_id + 1, std::memory_order_relaxed));
                    endpoint->connection_id = connection_id;
                    context->local_admin_registration = detail::permits_local_admin(*request, tcp->peerAddr().toIp());
                    context->connection_id = connection_id;
                    context->endpoint = endpoint;
                    auto* loop = trantor::EventLoop::getEventLoopOfCurrentThread();
                    const std::weak_ptr<drogon::WebSocketConnection> weak_connection = connection;
                    endpoint->touch();
                    connection->setContext(context);
                    io_states[drogon::app().getCurrentThreadIndex()].connections.emplace(connection_id, weak_connection);
                    arm_authentication_timeout(loop, weak_connection, endpoint);
                    // Release the HTTP idle deadline only after the I/O loop tracks this transport.
                    tcp->keepAlive();
                    connection->setPingMessage(std::to_string(connection_id), active_policy.heartbeat_interval);
                    send_control(endpoint, {}, [&] {
                        return R"({"event":"hello","connection_id":")" + std::to_string(connection_id) + R"(","max_message_bytes":)" + std::to_string(MAX_MESSAGE_BYTES) +
                               R"(,"max_chat_codepoints":)" + std::to_string(game_logic::MAX_CHAT_CODEPOINTS) + R"(,"max_chat_bytes":)" + std::to_string(game_logic::MAX_CHAT_TEXT_BYTES) + "}";
                    });
                } catch (...) {
                    if (auto partial = connection->getContext<UserConnection>()) partial->disconnect();
                    close_transport(connection);
                }
            }

            /** @brief Validate and route one complete message. @param connection Owning transport. @param message Reassembled payload. @param type WebSocket frame type. */
            void handleNewMessage(const drogon::WebSocketConnectionPtr& connection, std::string&& message, const drogon::WebSocketMessageType& type) override {
                const auto context = connection->getContext<UserConnection>();
                Request rejected;
                try {
                    if (!context || stopping.load(std::memory_order_relaxed)) return;
                    if (type == drogon::WebSocketMessageType::Close) {
                        // Drogon has already initiated shutdown, possibly waiting for buffered writes.
                        context->disconnect();
                        return;
                    }
                    if (context->endpoint->outbox_closed()) return;
                    if (context->session && !is_current(context->session, context->endpoint)) return;
                    if (type == drogon::WebSocketMessageType::Pong) {
                        if (message == std::to_string(context->connection_id)) context->endpoint->touch();
                        return;
                    }
                    if (type == drogon::WebSocketMessageType::Ping) return;
                    if (type != drogon::WebSocketMessageType::Text) {
                        send_json(context->endpoint, game_def::Json{{"ok", false}, {"error", "text_required"}}, {.session = context->session});
                        return;
                    }
                    std::string error;
                    const auto request = parse_request(message, error, &rejected);
                    if (!request) {
                        reject(context, rejected, error);
                        return;
                    }
                    route_request(context, request, io_states[drogon::app().getCurrentThreadIndex()]);
                } catch (...) {
                    if (context) reject(context, rejected, "resource_error");
                }
            }
            /** @brief Release transport-owned state on its I/O loop without revoking the recoverable identity. */
            void handleConnectionClosed(const drogon::WebSocketConnectionPtr& connection) override {
                if (auto state = connection->getContext<UserConnection>()) state->disconnect();
            }
        };
    } // namespace
    void register_socket() { drogon::app().registerController(std::make_shared<GameSocket>()); }
} // namespace game_net::io
