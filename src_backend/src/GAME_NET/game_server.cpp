#include "game_server.hpp"
#include "../GAME_RT/olroom.hpp"
#include "../GAME_SYNC/projection.hpp"
#include "../SYS/process_exit.hpp"
#include "session_service.hpp"
#include "websocket_handshake.hpp"

#include <algorithm>
#include <boost/lockfree/spsc_value.hpp>
#include <deque>
#include <drogon/WebSocketController.h>
#include <drogon/drogon.h>
#include <limits>
#include <map>
#include <thread>
#include <trantor/net/EventLoop.h>

namespace game_net {
    using namespace game_def;
    namespace {
        // Scalar stop signal only; worker joins, not this flag, protect EventLoop lifetime.
        std::atomic<bool> stopping{false};
        std::atomic<std::uint64_t> next_connection_id{1};
        SessionPolicy active_policy;
        trantor::TimerId control_timer = trantor::InvalidTimerId;
        trantor::TimerId room_list_timer = trantor::InvalidTimerId;
        using RoomSnapshot = std::shared_ptr<const std::vector<olroom::RoomHandle>>;
        struct IoLoopState {
            // Main loop writes, owning I/O loop reads. Triple buffering retains only a bounded number of snapshots.
            boost::lockfree::spsc_value<RoomSnapshot> published;
            RoomSnapshot rooms;
            std::map<std::uint64_t, std::weak_ptr<drogon::WebSocketConnection>> connections;
            std::uint64_t last_inspected = 0;
        };
        // Sized before starting listeners; stable addresses through I/O loop shutdown.
        std::deque<IoLoopState> io_states;
        constexpr std::chrono::milliseconds DELIVERY_POLL_INTERVAL{5};
        constexpr std::size_t DELIVERIES_PER_CONNECTION = 16;
        constexpr std::size_t DELIVERIES_PER_POLL = 256;

        drogon::HttpResponsePtr reject_http() {
            auto response = drogon::HttpResponse::newHttpResponse();
            response->setStatusCode(drogon::k400BadRequest);
            response->setCloseConnection(true);
            return response;
        }

        void refresh_room_list() noexcept {
            try {
                if (auto rooms = olroom::GameThreadMachine::get_room_list()) {
                    const auto snapshot = std::make_shared<const std::vector<olroom::RoomHandle>>(std::move(*rooms));
                    for (auto& state : io_states)
                        state.published.write(snapshot);
                }
            } catch (...) {
                // Keep the previous snapshot; cache misses never trigger an immediate directory lookup.
            }
        }

        void clear_room_list() noexcept {
            if (room_list_timer != trantor::InvalidTimerId) drogon::app().getLoop()->invalidateTimer(room_list_timer);
            room_list_timer = trantor::InvalidTimerId;
            for (auto& state : io_states)
                state.published.write(RoomSnapshot{});
        }

        [[noreturn]] void force_shutdown_failure() noexcept {
            sys::request_process_stop(1);
            LYCANMASX_FORCE_EXIT(sys::process_exit_code());
        }

        Clock::time_point start_shutdown_watchdog(std::chrono::milliseconds timeout) noexcept {
            const auto now = Clock::now();
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::time_point::max() - now);
            // Saturate unrepresentable deadlines instead of overflowing clock arithmetic.
            const auto deadline = timeout >= remaining ? Clock::time_point::max() : now + timeout;
            std::thread watchdog;
            try {
                // Only the lifecycle thread starts this once. Capture the deadline by value;
                // no objects owned by workers or EventLoops are accessed after publication.
                watchdog = std::thread([deadline]() noexcept {
                    try {
                        std::this_thread::sleep_until(deadline);
                    } catch (...) {
                        // A timer failure must not leave a blocked join without a fallback.
                    }
                    // Never log or wait for I/O here: either could be the stalled resource.
                    force_shutdown_failure();
                });
                // Successful shutdown terminates the entire process before this timer fires.
                watchdog.detach();
                return deadline;
            } catch (...) {
                // Also bypass destructors if detach failed with a still-joinable thread.
                // Without a working watchdog, fail immediately rather than risk an endless join.
                force_shutdown_failure();
            }
        }

        void poll_control(std::chrono::milliseconds worker_shutdown_timeout) noexcept {
            if (stopping.load(std::memory_order_relaxed)) return;
            if (!sys::process_stop_requested()) {
                SessionService::poll();
                return;
            }
            // Only the lifecycle thread enters cleanup. Publishing a request must
            // not set this flag early and accidentally skip the first cleanup.
            stopping.store(true, std::memory_order_relaxed);
            if (control_timer != trantor::InvalidTimerId) drogon::app().getLoop()->invalidateTimer(control_timer);
            control_timer = trantor::InvalidTimerId;
            clear_room_list();
            SessionService::cleanup();
            // Arm outside all locks before cleanup can block in a worker join.
            const auto shutdown_deadline = start_shutdown_watchdog(worker_shutdown_timeout);
            // Keep network loops alive while workers finish asynchronous delivery.
            // No AOP/lock is held across worker joins; no network drain is needed.
            if (!olroom::GameThreadMachine::cleanup()) {
                sys::request_process_stop(1);
                LOG_ERROR << "Worker cleanup failed; process will force exit at the shutdown deadline.";
                return;
            }
            // Preserve timeout status even if scheduler delay postponed the watchdog.
            if (Clock::now() >= shutdown_deadline) force_shutdown_failure();
            LYCANMASX_FORCE_EXIT(sys::process_exit_code());
        }

        void reject(const std::shared_ptr<UserConnection>& context, const Request& request, std::string_view error) noexcept {
            try {
                send_json(context->endpoint, make_response_json(request, error), {.session = context->session});
            } catch (...) {
            }
        }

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
                        transport->forceClose();
                    } else if (!target->is_authenticated()) {
                        // A framework clock conversion may fire early; keep the original steady deadline.
                        arm_authentication_timeout(loop, weak_connection, target);
                    }
                } catch (...) {
                    // Failure to rearm must not leave an unauthenticated connection without a deadline.
                    if (target->expire_authentication(Clock::time_point::max())) {
                        target->connected.store(false, std::memory_order_relaxed);
                        transport->forceClose();
                    }
                }
            });
        }

        bool take_automatic(UserConnection& state, Delivery& delivery) {
            state.ordinary_groups = 0;
            if (!state.calibration || !state.membership || !is_current(state.session, state.endpoint) ||
                state.membership->state.load(std::memory_order_relaxed) != MembershipState::joined) return false;
            if (state.prefer_timing && state.calibration->latest.read(delivery)) {
                state.prefer_timing = false;
                return true;
            }
            if (state.calibration->snapshot.read(delivery)) {
                state.prefer_timing = true;
                return true;
            }
            return state.calibration->latest.read(delivery);
        }

        // Sole consumer for this endpoint. Terminal messages may target an already replaced generation.
        bool send_batch(const drogon::WebSocketConnectionPtr& transport, const std::shared_ptr<UserConnection>& state, std::size_t& budget) {
            auto& cursor = *state->output;
            std::size_t bytes = 0;
            constexpr auto BYTE_BUDGET = 4 * MAX_MESSAGE_BYTES;
            for (std::size_t i = 0; i < DELIVERIES_PER_CONNECTION && budget && bytes <= BYTE_BUDGET - MAX_MESSAGE_BYTES && !state->endpoint->outbox_closed(); ++i) {
                if (!cursor.frames) {
                    Delivery delivery;
                    constexpr std::size_t GROUPS_BEFORE_AUTOMATIC = 8;
                    const bool automatic = state->ordinary_groups >= GROUPS_BEFORE_AUTOMATIC && take_automatic(*state, delivery);
                    if (!automatic && state->endpoint->try_pop_delivery(delivery))
                        ++state->ordinary_groups;
                    else if (!automatic && !take_automatic(*state, delivery))
                        break;
                    if (!delivery.terminal && delivery.session && !is_current(delivery.session, state->endpoint)) continue;
                    if (delivery.scoped && (!delivery.membership || state->membership != delivery.membership ||
                                            delivery.membership->state.load(std::memory_order_relaxed) != MembershipState::joined)) continue;
                    if (delivery.finishes_entry) state->entry_pending = false;
                    if (delivery.session && !delivery.terminal) state->session = delivery.session;
                    if (delivery.binding_update == BindingUpdate::bind && delivery.membership && delivery.membership->state.load(std::memory_order_relaxed) == MembershipState::joined) {
                        if (state->calibration && state->calibration != delivery.calibration) state->calibration->close();
                        state->membership = delivery.membership;
                        state->calibration = delivery.calibration;
                        if (state->session->user->permission == RequestPermission::ADMIN)
                            state->selected_room = olroom::RoomHandle{delivery.membership->room_id, delivery.membership->room};
                        else
                            state->selected_room.reset(); // A later lobby entry needs a fresh selection.
                    } else if (delivery.binding_update == BindingUpdate::clear && (!delivery.membership || state->membership == delivery.membership)) {
                        if (state->calibration) state->calibration->close();
                        state->membership.reset();
                        state->calibration.reset();
                    }
                    if (!delivery.frames) {
                        bytes += delivery.payload().size();
                        --budget;
                        transport->send(delivery.payload());
                        if (delivery.close) {
                            state->endpoint->close_outbox();
                            transport->shutdown(drogon::CloseCode::kNormalClosure);
                            return false;
                        }
                        continue;
                    }
                    cursor.frames = std::move(delivery.frames);
                    cursor.member = delivery.membership;
                    cursor.credit = std::move(delivery.credit);
                }
                if (cursor.member != state->membership || !cursor.member || !is_current(cursor.member->session, state->endpoint) ||
                    cursor.member->state.load(std::memory_order_relaxed) != MembershipState::joined) {
                    cursor = {};
                    continue;
                }
                const auto single_bytes = cursor.frames->at(cursor.index)->bytes;
                const auto page = cursor.next();
                bytes += page->size();
                --budget;
                transport->send(*page);
                if (single_bytes <= MAX_MESSAGE_BYTES) cursor.credit.release(single_bytes);
                if (cursor.frames && cursor.index == cursor.frames->size()) cursor = {};
            }
            if (!state->endpoint->outbox_closed()) return true;
            // Overflow is sticky, including when the global send budget has been exhausted.
            transport->forceClose();
            return false;
        }

        void poll_deliveries(IoLoopState& io) {
            if (stopping.load(std::memory_order_relaxed)) return;
            std::size_t budget = DELIVERIES_PER_POLL;
            auto next = io.connections.upper_bound(io.last_inspected);
            constexpr std::size_t CONNECTIONS_PER_POLL = 256;
            for (auto remaining = std::min(io.connections.size(), CONNECTIONS_PER_POLL); remaining > 0 && budget; --remaining) {
                if (next == io.connections.end()) next = io.connections.begin();
                auto current = next++;
                io.last_inspected = current->first;
                const auto transport = current->second.lock();
                if (transport && transport->connected()) {
                    const auto state = transport->getContext<UserConnection>();
                    if (state && state->connection_id == current->first) {
                        try {
                            const bool keep = send_batch(transport, state, budget);
                            if (keep) continue;
                        } catch (...) {
                            state->endpoint->close_outbox();
                            transport->forceClose();
                        }
                    }
                }
                io.connections.erase(current);
            }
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
                        connection->forceClose();
                        return;
                    }
                    const auto tcp = request->getConnectionPtr().lock();
                    if (!tcp) {
                        connection->forceClose();
                        return;
                    }
                    constexpr auto MAX_BUFFERED_BYTES = MAX_MESSAGE_BYTES * Endpoint::DELIVERY_CAPACITY;
                    tcp->setHighWaterMarkCallback([](const trantor::TcpConnectionPtr& slow, std::size_t) { slow->forceClose(); }, MAX_BUFFERED_BYTES);
                    const auto accepted_at = Clock::now();
                    auto context = std::make_shared<UserConnection>();
                    context->output = std::make_shared<OutputCursor>();
                    auto endpoint = std::make_shared<Endpoint>();
                    const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::time_point::max() - accepted_at);
                    endpoint->authentication_deadline = active_policy.authentication_timeout >= remaining ? Clock::time_point::max() : accepted_at + active_policy.authentication_timeout;
                    auto connection_id = next_connection_id.load(std::memory_order_relaxed);
                    do {
                        if (connection_id == std::numeric_limits<std::uint64_t>::max()) {
                            connection->forceClose();
                            return;
                        }
                    } while (!next_connection_id.compare_exchange_weak(connection_id, connection_id + 1, std::memory_order_relaxed));
                    endpoint->connection_id = connection_id;
                    context->local_admin_registration = detail::permits_local_admin(*request, tcp->peerAddr().toIp());
                    context->connection_id = connection_id;
                    context->endpoint = endpoint;
                    auto* loop = trantor::EventLoop::getEventLoopOfCurrentThread();
                    const std::weak_ptr<drogon::WebSocketConnection> weak_connection = connection;
                    io_states[drogon::app().getCurrentThreadIndex()].connections.emplace(connection_id, weak_connection);
                    endpoint->touch();
                    connection->setContext(context);
                    arm_authentication_timeout(loop, weak_connection, endpoint);
                    connection->setPingMessage(std::to_string(connection_id), active_policy.heartbeat_interval);
                    send_json(endpoint, game_def::Json{{"event", "hello"}, {"connection_id", std::to_string(connection_id)}, {"max_message_bytes", MAX_MESSAGE_BYTES}, {"max_chat_codepoints", game_logic::MAX_CHAT_CODEPOINTS}, {"max_chat_bytes", game_logic::MAX_CHAT_TEXT_BYTES}});
                } catch (...) {
                    connection->forceClose();
                }
            }

            /** @brief Validate and route one complete message. @param connection Owning transport. @param message Reassembled payload. @param type WebSocket frame type. */
            void handleNewMessage(const drogon::WebSocketConnectionPtr& connection, std::string&& message, const drogon::WebSocketMessageType& type) override {
                const auto context = connection->getContext<UserConnection>();
                Request rejected;
                try {
                    if (!context || stopping.load(std::memory_order_relaxed) || context->endpoint->outbox_closed()) return;
                    if (context->session && !is_current(context->session, context->endpoint)) return;
                    if (type == drogon::WebSocketMessageType::Pong) {
                        if (message == std::to_string(context->connection_id)) context->endpoint->touch();
                        return;
                    }
                    if (type == drogon::WebSocketMessageType::Ping || type == drogon::WebSocketMessageType::Close) return;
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
                    const auto op = request->operation;
                    if (context->entry_pending && op != Operation::logout) {
                        reject(context, *request, "busy");
                        return;
                    }
                    if (!context->session && !permits(RequestPermission::NONE, op)) {
                        reject(context, *request, "unauthenticated");
                        return;
                    }
                    if (op == Operation::register_user || op == Operation::reconnect || op == Operation::logout || op == Operation::create_room || op == Operation::join_room) {
                        auto command = std::make_shared<ControlRequest>();
                        command->request = request;
                        command->endpoint = context->endpoint;
                        command->session = context->session;
                        if (op == Operation::register_user && request->admin && context->local_admin_registration)
                            command->registration_permission = RequestPermission::ADMIN;
                        command->selected_room = context->selected_room;
                        if (op == Operation::join_room && context->session->user->permission != RequestPermission::ADMIN &&
                            context->membership && context->membership->state.load(std::memory_order_relaxed) == MembershipState::joined)
                            command->selected_room = olroom::RoomHandle{context->membership->room_id, context->membership->room};
                        // On success only the consumer may report the operation's result.
                        if (!SessionService::request_push(std::move(command)))
                            reject(context, *request, "busy");
                        else if (is_room_entry(op))
                            context->entry_pending = true;
                        return;
                    }
                    if (!context->endpoint->room_ready.load(std::memory_order_relaxed)) {
                        reject(context, *request, "busy");
                        return;
                    }
                    const bool bound = context->membership && context->membership->state.load(std::memory_order_relaxed) == MembershipState::joined;
                    const bool admin = context->session->user->permission == RequestPermission::ADMIN;
                    if (bound && !admin && (op == Operation::list_rooms || op == Operation::switch_room)) {
                        reject(context, *request, "already_in_room");
                        return;
                    }
                    if (op == Operation::list_rooms) {
                        auto& io = io_states[drogon::app().getCurrentThreadIndex()];
                        io.published.read(io.rooms);
                        const auto& name = context->session->user->display_name;
                        const auto result = room_list_response(io.rooms ? std::span{*io.rooms} : std::span<const olroom::RoomHandle>{}, request->request_id, {name.data(), name.size()});
                        context->endpoint->touch(request->received_at);
                        send_json(context->endpoint, result, {.session = context->session});
                        return;
                    }
                    if (op == Operation::switch_room) {
                        // Query only the periodic snapshot; selection neither joins nor changes membership.
                        context->selected_room.reset();
                        auto& io = io_states[drogon::app().getCurrentThreadIndex()];
                        io.published.read(io.rooms);
                        const auto& snapshot = io.rooms;
                        if (snapshot) {
                            const auto found = std::find_if(snapshot->begin(), snapshot->end(), [&](const auto& entry) { return entry.room_id == request->lookup_room_id; });
                            if (found != snapshot->end()) {
                                const auto room = found->room.lock();
                                if (room && olroom::RoomContext::is_open_phase(room->get_state())) context->selected_room = *found;
                            }
                        }
                        if (!context->selected_room) {
                            reject(context, *request, "room_unavailable");
                            return;
                        }
                        auto result = make_response_json(*request);
                        result["room_id"] = std::to_string(context->selected_room->room_id);
                        context->endpoint->touch(request->received_at);
                        send_json(context->endpoint, result, {.session = context->session});
                        return;
                    }
                    // Only explicit admin operations use the selected management target.
                    if (!admin && required_permission(op) == RequestPermission::ADMIN) {
                        reject(context, *request, "forbidden");
                        return;
                    }
                    const bool manage = admin && manages_selected_room(*request);
                    if (!manage && !bound) {
                        reject(context, *request, context->selected_room ? "not_member" : "room_required");
                        return;
                    }
                    if (manage && !context->selected_room) {
                        reject(context, *request, "room_required");
                        return;
                    }
                    const auto room = manage ? context->selected_room->room.lock() : context->membership->room.lock();
                    if (!room || !olroom::GameThreadMachine::is_available() || !olroom::RoomContext::is_open_phase(room->get_state())) {
                        reject(context, *request, "room_closed");
                        return;
                    }
                    auto command = std::make_shared<RoomRequest>();
                    command->request = request;
                    command->endpoint = context->endpoint;
                    command->session = context->session;
                    if (bound && context->membership->room.lock() == room) command->membership = context->membership;
                    if (!room->request_push(std::move(command))) reject(context, *request, "busy");
                } catch (...) {
                    try {
                        if (!context) return;
                        reject(context, rejected, "resource_error");
                    } catch (...) {
                        connection->forceClose();
                    }
                }
            }

            /** @brief Mark transport loss without revoking identity or membership. @param connection Closed transport. */
            void handleConnectionClosed(const drogon::WebSocketConnectionPtr& connection) override {
                const auto context = connection->getContext<UserConnection>();
                if (context && context->endpoint) {
                    context->endpoint->close_outbox();
                    *context->output = {};
                    if (context->calibration) context->calibration->close();
                    context->calibration.reset();
                    context->endpoint->expire_authentication(Clock::time_point::max());
                    context->endpoint->connected.store(false, std::memory_order_relaxed);
                }
            }
        };
    } // namespace

    game_def::Json room_list_response(std::span<const olroom::RoomHandle> rooms, std::optional<std::uint64_t> request_id, std::string_view display_name) {
        using game_def::Json;
        // Include the trailing comma for each value and quotes for built-in keys.
        constexpr auto max_key_bytes = [] {
            std::size_t length = 5; // null,
            for (const auto& preset : game_logic::TEMPLATE_CATALOG)
                length = std::max(length, preset.key.size() + 3);
            return length;
        }();
        // A control byte in the display name can expand to a six-byte JSON escape.
        constexpr auto MAX_NAME_FIELD_BYTES = sizeof(R"(,"display_name":"")") + 6 * User::MAX_ACCOUNT_BYTES;
        static_assert(320 + MAX_NAME_FIELD_BYTES + (23 + 4 * 3 + max_key_bytes + 6 + 16 + 6) * olroom::GameThreadMachine::CNT_THREADS * olroom::GameThreadMachine::CNT_MAXROOM_PERWT <= MAX_MESSAGE_BYTES);
        Request request;
        request.operation = Operation::list_rooms;
        request.request_id = request_id;
        auto result = make_response_json(request);
        result["display_name"] = display_name;
        result["capacity"] = olroom::RoomContext::MAX_PLAYERS;
        auto& masks = result["free_seat_masks"] = Json::array();
        auto& ids = result["room_ids"] = Json::array();
        auto& members = result["member_counts"] = Json::array();
        auto& seated = result["seated_counts"] = Json::array();
        auto& spectators = result["spectator_counts"] = Json::array();
        auto& players = result["player_counts"] = Json::array();
        auto& running = result["running"] = Json::array();
        auto& keys = result["preset_keys"] = Json::array();
        auto& states = result["join_states"] = Json::array();
        for (const auto& entry : rooms) {
            const auto room = entry.room.lock();
            if (!room || !olroom::RoomContext::is_open_phase(room->get_state())) continue;
            const auto& summary = entry.summary;
            masks.push_back(summary.free_seat_mask);
            ids.push_back(std::to_string(entry.room_id));
            members.push_back(summary.member_count);
            seated.push_back(summary.seated_count);
            spectators.push_back(summary.member_count - summary.seated_count);
            players.push_back(summary.player_count);
            const auto index = summary.preset_index();
            const bool builtin = index < game_logic::TEMPLATE_CATALOG.size();
            keys.push_back(builtin ? Json(game_logic::TEMPLATE_CATALOG[index].key) : Json(nullptr));
            running.push_back(summary.running());
            states.push_back(game_sync::Projection::join_state(summary, olroom::RoomContext::MAX_PLAYERS));
        }
        return result;
    }

    int detail::run_server(const ServerOptions& options) noexcept {
        try {
            // Warn/error macros bypass the level filter. An empty sink skips both stdout and its synchronous flush.
            if (!options.enable_logging) trantor::Logger::setOutputFunction({}, {});
            if (options.io_threads == 0 || options.worker_shutdown_timeout <= std::chrono::milliseconds::zero() || !sys::install_process_stop_handlers() || !SessionService::initialize(options.policy) || !olroom::GameThreadMachine::initialize()) {
                stopping.store(true, std::memory_order_relaxed);
                SessionService::cleanup();
                olroom::GameThreadMachine::cleanup();
                return 1;
            }
            active_policy = options.policy;
            io_states.resize(options.io_threads);
            auto& app = drogon::app();
            app.setLogLevel(trantor::Logger::kWarn);
            app.setIdleConnectionTimeout(0);
            app.enableRequestStream();
            app.setClientMaxBodySize(0);
            app.setClientMaxWebSocketMessageSize(MAX_MESSAGE_BYTES);
            app.registerSyncAdvice([](const drogon::HttpRequestPtr& request) -> drogon::HttpResponsePtr {
                try {
                    if (valid_websocket_handshake(*request)) return {};
                } catch (...) {
                    // A validation failure must not admit the request to the game.
                }
                return reject_http();
            });
            // Drogon routes pipelined requests as ordinary HTTP even when their fields
            // resemble an upgrade. End that path without consulting the static file router.
            app.registerHandler(GAME_WEBSOCKET_PATH, [](const drogon::HttpRequestPtr&, std::function<void(const drogon::HttpResponsePtr&)>&& reply) {
                reply(reject_http());
            },
                                {drogon::Get});
            app.setThreadNum(options.io_threads);
            app.addListener(options.address, options.port);
            app.registerController(std::make_shared<GameSocket>());
            app.disableSigtermHandling();
            app.registerBeginningAdvice([worker_shutdown_timeout = options.worker_shutdown_timeout] {
                for (std::size_t i = 0; i < io_states.size(); ++i) {
                    drogon::app().getIOLoop(i)->runEvery(DELIVERY_POLL_INTERVAL, [i] { poll_deliveries(io_states[i]); });
                }
                control_timer = drogon::app().getLoop()->runEvery(CONTROL_POLL_INTERVAL, [worker_shutdown_timeout] { poll_control(worker_shutdown_timeout); });
                refresh_room_list();
                room_list_timer = drogon::app().getLoop()->runEvery(ROOM_LIST_REFRESH_INTERVAL, refresh_room_list);
            });
            app.run();
            stopping.store(true, std::memory_order_relaxed);
            clear_room_list();
            SessionService::cleanup();
            olroom::GameThreadMachine::cleanup();
            // The supported shutdown path terminates in poll_control, never here.
            return 1;
        } catch (...) {
            stopping.store(true, std::memory_order_relaxed);
            clear_room_list();
            SessionService::cleanup();
            olroom::GameThreadMachine::cleanup();
            return 1;
        }
    }

    void detail::stop_server(int exit_code) noexcept { sys::request_process_stop(exit_code); }
} // namespace game_net
