#pragma once

#include "olroom_class.hpp"

#include <atomic>
#include <chrono>
#include <cstddef>
#include <optional>
#include <vector>

namespace olroom {
    /** @brief Main-loop room registry and fixed worker pool. Only is_available() is a cross-thread query. */
    class GameThreadMachine {
    public:
        inline static constexpr std::size_t CNT_THREADS = 8;
        inline static constexpr std::size_t CNT_MAXROOM_PERWT = 8;
        inline static constexpr std::chrono::milliseconds SCAN_INTERVAL{64};
        inline static constexpr std::chrono::milliseconds MAX_MANAGEMENT_WAIT{128};

        /** @brief Start on the thread that will run the main EventLoop. Startup failure is cached.
         * @return True only on the owner while running. Restart after cleanup is unsupported.
         */
        static bool initialize() noexcept;

        /** @brief Check runtime availability on any thread. @return True while accepting room work. */
        static bool is_available() noexcept { return phase_.load(std::memory_order_relaxed) == Phase::running; }

        /** @brief Register a room on the main EventLoop and hand it to a least-occupied worker without waiting.
         * @return Its ID and weak handle, or nullopt off-loop, when stopped, full, on ID collision or resource failure.
         * IDs start at zero and wrap. A collision consumes the candidate ID. Closing can preempt startup.
         */
        static std::optional<RoomHandle> create_room() noexcept;

        /** @brief Sample open rooms on the main EventLoop. Handles neither reserve admission nor keep rooms alive.
         * @return An empty list outside the running lifetime, or nullopt on wrong-thread access or allocation failure.
         */
        static std::optional<std::vector<RoomHandle>> get_room_list() noexcept;

        /** @brief On the owner, close admission, finish outstanding handoffs and join all workers. Idempotent.
         * @return False on wrong-thread shutdown or runtime failure. Temporary room owners need not release before return.
         */
        static bool cleanup() noexcept;

    private:
        enum class Phase : std::uint8_t { idle,
                                          running,
                                          stopping,
                                          stopped,
                                          failed,
                                          SIZE };
        inline static std::atomic<Phase> phase_{Phase::idle};
        static bool join_workers_() noexcept;
        static void run_worker_(std::size_t index) noexcept;
        static void run_room_tick_(RoomContext& room) noexcept;
        static void finish_room_(RoomContext& room) noexcept;
    };
} // namespace olroom
