#pragma once

#include <chrono>
#include <deque>
#include <filesystem>
#include <memory>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>

namespace network_test {
    /** @brief Own one isolated server fixture and its private control pipes. */
    class Process {
    public:
        /** @brief Launch a fixture without a shell. @param executable Fixture executable. @param scenario Test policy name. */
        Process(const std::filesystem::path& executable, const std::string& scenario);
        /** @brief Reap the child, forcibly terminating only this child if a test failed. */
        ~Process();
        Process(const Process&) = delete;
        Process& operator=(const Process&) = delete;
        /** @brief Send a test-only control command. @param command JSON command. Throws on pipe failure. */
        void send(const nlohmann::json& command);
        /** @brief Wait for an event, retaining unrelated events. @param name Event name. @param timeout Maximum wait. @return Matching event; throws on failure or timeout. */
        nlohmann::json await_event(const std::string& name, std::chrono::milliseconds timeout = std::chrono::seconds(10));
        /** @brief Observe child lifetime without blocking. @return True while running; throws on OS errors. */
        bool running();
        /** @brief Wait for process termination. @param timeout Maximum wait. @return Native exit code, or 128 plus the terminating POSIX signal. */
        int await_exit(std::chrono::milliseconds timeout = std::chrono::seconds(5));
        /** @brief Inspect buffered events after await_exit has drained the child pipe. @param name Event name. @return True if an unconsumed event has this name. */
        bool has_event(const std::string& name) const;

    private:
        struct Native;
        std::unique_ptr<Native> native_;
        std::optional<int> exit_code_;
        std::string input_;
        std::deque<nlohmann::json> events_;
        bool read_available();
    };
} // namespace network_test
