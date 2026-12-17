#include "GAME_NET/game_server.hpp"
#include "GAME_NET/session_service.hpp"
#include "GAME_RT/olroom.hpp"
#include "SYS/process_exit.hpp"
#include "template_requests.hpp"

#include <array>
#include <boost/asio.hpp>
#include <csignal>
#include <cstdio>
#include <drogon/HttpAppFramework.h>
#include <iostream>
#include <thread>

#ifdef _WIN32
#include <Windows.h>
#else
#include <unistd.h>
#endif

namespace game_sync {
    // Only the fixture executable supplies this clock. Transport/lease time stays real.
    std::atomic<std::int64_t> game_offset_ms{0};
    std::chrono::steady_clock::time_point game_now() noexcept {
        return std::chrono::steady_clock::now() + std::chrono::milliseconds(game_offset_ms.load(std::memory_order_relaxed));
    }
} // namespace game_sync
namespace {
    using Json = game_def::Json;
    using Machine = olroom::GameThreadMachine;
    using namespace std::chrono_literals;

    void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    void emit(Json event) {
        const auto line = "LYCAN_TEST " + event.dump() + '\n';
        // One stdio operation serializes each short pipe record across test threads.
        std::fwrite(line.data(), 1, line.size(), stdout);
        std::fflush(stdout);
    }

    struct WorkerExit {
        std::size_t index;
        ~WorkerExit() {
            // A process kill does not run this thread-local destructor; join must observe it.
            char line[128];
            const auto length = std::snprintf(line, sizeof(line), "LYCAN_TEST {\"event\":\"worker_exited\",\"index\":%zu}\n", index);
            if (length > 0) std::fwrite(line, 1, static_cast<std::size_t>(length), stdout);
            std::fflush(stdout);
        }
    };

    struct Gate {
        std::atomic<std::size_t> entered{0};
        std::atomic<bool> released{false};
    };

    template <typename Predicate>
    void await(Predicate ready, const char* message) {
        const auto deadline = game_def::Clock::now() + 5s;
        while (!ready()) {
            require(game_def::Clock::now() < deadline, message);
            std::this_thread::sleep_for(1ms);
        }
    }

    void arm_workers(const std::shared_ptr<Gate>& gate) {
        // Eight empty rooms are assigned one per worker by the public scheduler.
        struct Probes {
            std::array<std::shared_ptr<olroom::RoomContext>, Machine::CNT_THREADS> rooms;
            std::atomic<bool> ready{false};
        };
        const auto probes = std::make_shared<Probes>();
        drogon::app().getLoop()->queueInLoop([probes] {
            for (auto& room : probes->rooms) {
                if (auto handle = Machine::create_room()) room = handle->room.lock();
            }
            probes->ready.store(true, std::memory_order_release);
        });
        // Only the test driver waits. The main loop must keep polling until it starts shutdown.
        await([&] { return probes->ready.load(std::memory_order_acquire); }, "probe registration timeout");
        const auto& rooms = probes->rooms;
        std::vector<std::shared_ptr<game_def::RoomRequest>> commands;
        for (std::size_t index = 0; index < rooms.size(); ++index) {
            const auto& room = rooms[index];
            require(room != nullptr, "probe room creation failed");
            await([&] { return olroom::RoomContext::is_open_phase(room->get_state()); }, "probe room startup timeout");
            auto command = std::make_shared<game_def::RoomRequest>();
            auto user = std::make_shared<game_def::User>();
            user->user_id = index + 1;
            user->permission = game_def::RequestPermission::ADMIN;
            command->session = std::make_shared<game_def::SessionState>();
            command->session->user = user;
            command->endpoint = std::make_shared<game_def::Endpoint>();
            command->endpoint->connection_id = UINT64_MAX - 10 - index;
            command->session->connection_id.store(command->endpoint->connection_id);
            auto request = std::make_shared<game_def::Request>();
            request->operation = game_def::Operation::game_request;
            request->data = network_test::template_request();
            command->request = request;
            // The queue transfers sole ownership of this probe to the worker. Its deleter
            // gates the worker after the real request has completed.
            auto probe = std::shared_ptr<game_def::RoomRequest>(new game_def::RoomRequest{.request = command->request, .session = command->session, .endpoint = command->endpoint, .membership = {}}, [gate, index, sender = std::this_thread::get_id()](game_def::RoomRequest* finished) {
                delete finished;
                if (std::this_thread::get_id() == sender) return;
                thread_local WorkerExit exit_marker{index};
                (void)exit_marker;
                gate->entered.fetch_add(1);
                gate->released.wait(false);
                emit({{"event", "worker_finished"}, {"index", index}});
            });
            require(room->request_push(std::move(probe)), "probe enqueue failed");
            commands.push_back(command);
        }
        await([&] { return gate->entered.load() == Machine::CNT_THREADS; }, "worker gate entry timeout");
        // Keep real queued work behind the paused current operations. It need not run on stop.
        constexpr std::size_t BACKLOG = 64;
        for (std::size_t worker = 0; worker < rooms.size(); ++worker) {
            game_def::Delivery receipt;
            require(commands[worker]->endpoint->try_pop_delivery(receipt) && Json::parse(receipt.message).value("ok", false), "probe room request failed");
            auto pending = std::make_shared<game_def::RoomRequest>();
            pending->request = commands[worker]->request;
            pending->session = commands[worker]->session;
            pending->endpoint = std::make_shared<game_def::Endpoint>();
            pending->endpoint->connection_id = commands[worker]->endpoint->connection_id;
            for (std::size_t index = 0; index < BACKLOG; ++index)
                require(rooms[worker]->request_push(pending), "backlog enqueue failed");
        }
        emit({{"event", "workers_armed"}, {"count", Machine::CNT_THREADS}});
    }

    Json seed_admin() {
        auto seed = std::make_shared<game_net::ControlRequest>();
        auto registration = std::make_shared<game_def::Request>();
        registration->operation = game_def::Operation::register_user;
        registration->display_name = "Admin";
        seed->request = registration;
        seed->endpoint = std::make_shared<game_def::Endpoint>();
        seed->endpoint->connection_id = UINT64_MAX - 1;
        seed->registration_permission = game_def::RequestPermission::ADMIN;
        Json credentials;
        require(game_net::SessionService::request_push(seed), "trusted admin seed enqueue failed");
        game_net::SessionService::poll();
        game_def::Delivery delivery;
        while (seed->endpoint->try_pop_delivery(delivery)) {
            const auto result = Json::parse(delivery.message);
            if (result.value("op", "") == "register" && result.value("ok", false)) credentials = {{"user_id", result.at("user_id")}, {"token", result.at("token")}};
        }
        require(seed->endpoint->is_authenticated() && !credentials.empty(), "trusted admin seed failed");
        return credentials;
    }

    void control(std::vector<std::uint16_t> ports, Json admin_credentials, std::size_t io_threads) {
        auto workers = std::make_shared<Gate>();
        std::shared_ptr<Gate> paused_loop;
        try {
            // Beginning advice precedes listen(); only announce ready after actual accepts work.
            boost::asio::io_context io;
            for (const auto port : ports) {
                await([&] {
                    boost::asio::ip::tcp::socket socket(io);
                    boost::system::error_code error;
                    socket.connect({boost::asio::ip::address_v4::loopback(), port}, error);
                    return !error;
                },
                      "fixture listener startup timeout");
            }
            emit({{"event", "ready"}, {"ports", ports}, {"admin", admin_credentials}});
            std::string line;
            while (std::getline(std::cin, line)) {
                const auto command = Json::parse(line);
                const auto op = command.at("op").get<std::string>();
                if (op == "advance") {
                    const auto ms = command.at("ms").get<std::int64_t>();
                    require(ms >= 0 && ms <= 3600000, "invalid game clock step");
                    game_sync::game_offset_ms.fetch_add(ms, std::memory_order_relaxed);
                    emit({{"event", "advanced"}});
                } else if (op == "metrics") {
                    emit({{"event", "metrics"}, {"peak_pending_bytes", game_def::Endpoint::peak_pending_bytes()}});
                } else if (op == "await_no_connections") {
                    await([] { return drogon::app().getConnectionCount() == 0; }, "half-closed transports still registered");
                    emit({{"event", "no_connections"}});
                } else if (op == "stop") {
                    const auto count = command.value("count", 1);
                    for (int index = 0; index < count; ++index)
                        game_net::GameServer::request_stop(command.value("exit_code", 0));
                } else if (op == "signal") {
                    const auto signal = command.at("signal").get<std::string>();
#ifdef _WIN32
                    if (signal == "break" || signal == "ctrl_c")
                        require(GenerateConsoleCtrlEvent(signal == "break" ? CTRL_BREAK_EVENT : CTRL_C_EVENT, 0) != 0, "console event failed");
                    else
                        require(std::raise(signal == "int" ? SIGINT : SIGTERM) == 0, "raise failed");
#else
                    require(kill(getpid(), signal == "int" ? SIGINT : SIGTERM) == 0, "signal delivery failed");
#endif
                } else if (op == "arm_workers") {
                    arm_workers(workers);
                } else if (op == "release_workers") {
                    workers->released.store(true);
                    workers->released.notify_all();
                } else if (op == "pause_loop") {
                    const auto index = command.at("index").get<std::size_t>();
                    require(index < io_threads && !paused_loop, "invalid loop pause");
                    paused_loop = std::make_shared<Gate>();
                    drogon::app().getIOLoop(index)->queueInLoop([gate = paused_loop] {
                        gate->entered.store(1);
                        gate->released.wait(false);
                    });
                    await([&] { return paused_loop->entered.load() == 1; }, "loop did not pause");
                    emit({{"event", "paused"}});
                } else if (op == "resume_loop") {
                    require(static_cast<bool>(paused_loop), "no paused loop");
                    paused_loop->released.store(true);
                    paused_loop->released.notify_all();
                    paused_loop.reset();
                } else if (op == "pause_io") {
                    auto gate = std::make_shared<Gate>();
                    for (std::size_t index = 0; index < io_threads; ++index)
                        drogon::app().getIOLoop(index)->queueInLoop([gate] {
                            gate->entered.fetch_add(1);
                            gate->released.wait(false); // Intentionally never released, even on stop.
                        });
                    await([&] { return gate->entered.load() == io_threads; }, "I/O gate entry timeout");
                    emit({{"event", "io_paused"}});
                } else if (op == "await_stopping") {
                    await([] { return !Machine::is_available(); }, "worker cleanup did not start");
                    emit({{"event", "stopping"}});
                } else
                    throw std::runtime_error("unknown fixture command");
            }
        } catch (const std::exception& error) {
            emit({{"event", "error"}, {"message", error.what()}});
        }
        // A failed/disconnected parent must not leave deliberately gated workers behind.
        if (paused_loop) {
            paused_loop->released.store(true);
            paused_loop->released.notify_all();
        }
        workers->released.store(true);
        workers->released.notify_all();
        game_net::GameServer::request_stop(1);
    }
} // namespace

int main(int argc, char* argv[]) {
    try {
        require(argc == 2, "missing fixture scenario");
        const std::string_view scenario(argv[1]);
#ifdef _WIN32
        if (scenario == "shutdown") {
            // Reproduce the initial Ctrl+C disposition a server can inherit from its launcher.
            require(SetConsoleCtrlHandler(nullptr, TRUE) != 0, "could not set the initial Ctrl+C disposition");
        }
#endif
        game_net::ServerOptions options;
        options.address = "127.0.0.1";
        options.port = 0;
        if (scenario == "logging_off" || scenario == "logging_on") {
            // Install a diagnostic sink before startup and exercise it from the real event loop.
            static thread_local bool wrote = false, flushed = false;
            auto observe_output = [](const char* data, std::uint64_t size) {
                if (std::string_view(data, static_cast<std::size_t>(size)).find("logging probe") != std::string_view::npos) wrote = true;
            };
            trantor::Logger::setOutputFunction(observe_output, [] { flushed = true; });
            const bool expected = scenario == "logging_on";
            if (expected) options.enable_logging = true;
            drogon::app().registerBeginningAdvice([expected] {
                wrote = flushed = false;
                LOG_ERROR << "logging probe";
                game_net::GameServer::request_stop(wrote == expected && flushed == expected ? 0 : 1);
            });
            return game_net::GameServer::run(options);
        }
        options.policy = {50ms, 250ms, 16ms};
        if (scenario == "match" || scenario == "benchmark") options.policy = {};
        if (scenario == "watermark") {
            options.policy = {};
            drogon::app().registerSyncAdvice([](const drogon::HttpRequestPtr& request) -> drogon::HttpResponsePtr {
                if (request->getHeader("x-watermark-probe") != "1") return {};
                const auto weak = request->getConnectionPtr();
                if (auto tcp = weak.lock()) tcp->getLoop()->runAfter(500ms, [weak] {
                    auto slow = weak.lock();
                    require(slow && slow->connected(), "slow reader disappeared before pressure");
                    // Use valid server text frames directly on the upgraded TCP connection to
                    // exercise the transport watermark independently of the 64-delivery mailbox.
                    std::string frame{"\x81\x7e\x20\x00", 4};
                    frame += '"' + std::string(8190, 'x') + '"';
                    for (int i = 0; i < 2048 && slow->connected(); ++i)
                        slow->send(frame);
                    slow->getLoop()->runAfter(200ms, [weak] {
                        auto transport = weak.lock();
                        emit({{"event", "watermark_result"}, {"closed", !transport || !transport->connected()}});
                    });
                });
                return {};
            });
        }
        if (scenario == "outbox") {
            options.io_threads = 2;
            options.policy = {};
            drogon::app().registerSyncAdvice([](const drogon::HttpRequestPtr&) -> drogon::HttpResponsePtr {
                emit({{"event", "handshake_loop"}, {"index", drogon::app().getCurrentThreadIndex()}});
                return {};
            });
        }
        if (scenario == "expiry") options.policy.reconnect_grace_period = 1500ms;
        if (scenario == "authentication") options.policy.authentication_timeout = 1s;
        if (scenario == "shutdown_timeout") options.worker_shutdown_timeout = 2s;
        drogon::app().registerBeginningAdvice([&] {
            const auto admin_credentials = seed_admin();
            std::vector<std::uint16_t> ports;
            for (const auto& address : drogon::app().getListeners())
                ports.push_back(address.toPort());
            require(!ports.empty(), "fixture has no listener");
            // The fixture coordinator must remain live while the main EventLoop joins workers.
            std::thread(control, std::move(ports), admin_credentials, options.io_threads).detach();
        });
        const auto code = game_net::GameServer::run(options);
        emit({{"event", "error"}, {"message", "server run unexpectedly returned"}});
        LYCANMASX_FORCE_EXIT(code == 0 ? 1 : code);
    } catch (const std::exception& error) {
        emit({{"event", "error"}, {"message", error.what()}});
        return 1;
    }
}
