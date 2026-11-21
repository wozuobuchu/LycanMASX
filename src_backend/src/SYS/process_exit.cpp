#include "process_exit.hpp"

#include <atomic>
#include <csignal>
#include <cstdint>

#ifdef _WIN32
#include <Windows.h>
#elif defined(__linux__) || defined(__APPLE__)
#include <unistd.h>
#else
#error Unsupported process termination platform
#endif

namespace sys {
    namespace {
        constexpr std::uint64_t STOP_REQUESTED = std::uint64_t{1} << 32;
        constexpr std::uint64_t EXIT_CODE_MASK = STOP_REQUESTED - 1;
        static_assert(sizeof(int) == sizeof(std::uint32_t));
        static_assert(std::atomic<std::uint64_t>::is_always_lock_free, "Signal handlers require lock-free stop request operations");
        // Many threads/signals publish one scalar; one lifecycle thread consumes it.
        // No external payload is published. Relaxed CAS preserves the first nonzero code;
        // worker joins, not this observation, establish the resource lifetime boundary.
        constinit std::atomic<std::uint64_t> stop_requests{0};

        void handle_stop_signal(int) noexcept { request_process_stop(); }

#ifdef _WIN32
        BOOL WINAPI handle_console_stop(DWORD event) noexcept {
            switch (event) {
                case CTRL_C_EVENT:
                case CTRL_BREAK_EVENT:
                    request_process_stop();
                    return TRUE;
                case CTRL_CLOSE_EVENT:
                case CTRL_LOGOFF_EVENT:
                case CTRL_SHUTDOWN_EVENT:
                    // Best effort only: Windows may terminate after this handler returns.
                    request_process_stop();
                    return TRUE;
                default:
                    return FALSE;
            }
        }
#endif
    } // namespace

    void request_process_stop(int exit_code) noexcept {
        auto observed = stop_requests.load(std::memory_order_relaxed);
        for (;;) {
            if ((observed & EXIT_CODE_MASK) != 0) return;
            const auto requested = STOP_REQUESTED | static_cast<std::uint32_t>(exit_code);
            if (observed == requested || stop_requests.compare_exchange_strong(observed, requested, std::memory_order_relaxed)) return;
            // State changes at most twice (requested, then failed), with no reset or ABA.
        }
    }

    bool process_stop_requested() noexcept { return (stop_requests.load(std::memory_order_relaxed) & STOP_REQUESTED) != 0; }
    int process_exit_code() noexcept { return static_cast<int>(static_cast<std::uint32_t>(stop_requests.load(std::memory_order_relaxed) & EXIT_CODE_MASK)); }

    bool install_process_stop_handlers() noexcept {
        static const bool initialized = []() noexcept {
#ifdef _WIN32
            if (!SetConsoleCtrlHandler(handle_console_stop, TRUE)) return false;
            if (std::signal(SIGINT, handle_stop_signal) == SIG_ERR || std::signal(SIGTERM, handle_stop_signal) == SIG_ERR) return false;
            // A launcher can pass down an ignored Ctrl+C disposition. Enable delivery once the handlers are ready.
            return SetConsoleCtrlHandler(nullptr, FALSE) != 0;
#else
            struct sigaction action{};
            action.sa_handler = handle_stop_signal;
            if (sigemptyset(&action.sa_mask) != 0) return false;
            return sigaction(SIGINT, &action, nullptr) == 0 && sigaction(SIGTERM, &action, nullptr) == 0;
#endif
        }();
        return initialized;
    }

    [[noreturn]] void force_exit_process(int exit_code) noexcept {
#ifdef _WIN32
        // Self-termination does not return on success. Never fall back to DLL teardown.
        for (;;) {
            TerminateProcess(GetCurrentProcess(), static_cast<UINT>(exit_code));
            RaiseFailFastException(nullptr, nullptr, 0);
        }
#else
        // Use the libc process-wide wrapper, not the Linux thread-only SYS_exit.
        ::_exit(exit_code);
#endif
    }
} // namespace sys
