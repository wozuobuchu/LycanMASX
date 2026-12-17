#pragma once

#include "../GAME_RT/olroom_class.hpp"
#include "game_protocol.hpp"
#include "session_policy.hpp"
#include <span>

namespace game_net {
    /** @brief Encode currently open rooms from an I/O loop's cached directory. @param rooms Last published sample. @param request_id Optional client correlation ID. @param display_name Authenticated player's registered nickname. @return Player nickname and aligned list_rooms response columns. */
    game_def::Json room_list_response(std::span<const olroom::RoomHandle> rooms, std::optional<std::uint64_t> request_id = {}, std::string_view display_name = {});
    inline constexpr std::string_view DEFAULT_LISTEN_ADDRESS = "0.0.0.0";
    inline constexpr std::uint16_t DEFAULT_LISTEN_PORT = 28471;
    inline constexpr std::size_t DEFAULT_IO_THREADS = 8;
    /** @brief Default worker cleanup budget before process-wide forced termination. */
    inline constexpr std::chrono::milliseconds DEFAULT_WORKER_SHUTDOWN_TIMEOUT{30000};

    /** @brief Startup-only listener and timing configuration. */
    struct ServerOptions {
        std::string address{DEFAULT_LISTEN_ADDRESS};
        std::uint16_t port = DEFAULT_LISTEN_PORT;
        std::size_t io_threads = DEFAULT_IO_THREADS;
        game_def::SessionPolicy policy;
        /** @brief Positive worker cleanup budget, copied at startup; nonpositive values reject startup. */
        std::chrono::milliseconds worker_shutdown_timeout = DEFAULT_WORKER_SHUTDOWN_TIMEOUT;
        /** @brief Enable Drogon/Trantor diagnostic output. Production defaults to silent operation. */
        bool enable_logging = false;
    };

    namespace detail {
        int run_server(const ServerOptions& options) noexcept;
        void stop_server(int exit_code) noexcept;
    } // namespace detail

    /** @brief Application lifecycle facade; no singleton instance or background output thread. */
    class GameServer {
    public:
        /** @brief Run once; shutdown joins workers before terminating, or forces failure exit after the configured cleanup deadline. @param options Startup configuration. @return Nonzero on startup failure; normal shutdown never returns. */
        inline static int run(const ServerOptions& options = {}) noexcept { return detail::run_server(options); }
        /** @brief Publish an asynchronous stop request without waiting or allocating. @param exit_code Zero for success; the first nonzero code takes precedence (POSIX retains its low eight bits). */
        inline static void request_stop(int exit_code = 0) noexcept { detail::stop_server(exit_code); }
    };
} // namespace game_net
