#include "game_server.hpp"
#include "../GAME_RT/olroom.hpp"
#include "../SYS/process_exit.hpp"
#include "io_loop.hpp"
#include "session_service.hpp"
#include "websocket_handshake.hpp"

#include <algorithm>
#include <drogon/drogon.h>
#include <thread>
#include <trantor/net/EventLoop.h>

namespace game_net {
    using namespace game_def;
    using namespace io;
    namespace {
        trantor::TimerId control_timer = trantor::InvalidTimerId;
        trantor::TimerId room_list_timer = trantor::InvalidTimerId;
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
            if (!olroom::GameThreadMachine::is_available()) sys::request_process_stop(1);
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

    } // namespace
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
            // Bound idle HTTP connections before upgrade, including rejected requests waiting for peer FIN.
            // Trantor's timing wheel requires more than one second. Upgraded sockets use our own timers.
            const auto http_idle = std::clamp(std::chrono::ceil<std::chrono::seconds>(active_policy.authentication_timeout), std::chrono::seconds{2}, std::chrono::seconds{30});
            app.setIdleConnectionTimeout(static_cast<std::size_t>(http_idle.count()));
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
            register_socket();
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
