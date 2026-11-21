#pragma once
#include <chrono>

namespace game_sync {
    /** @brief Sample the application monotonic clock for gameplay windows. @return Current game time. */
    std::chrono::steady_clock::time_point game_now() noexcept;
} // namespace game_sync
