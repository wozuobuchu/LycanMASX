#include "game_clock.hpp"

namespace game_sync {
    std::chrono::steady_clock::time_point game_now() noexcept { return std::chrono::steady_clock::now(); }
} // namespace game_sync
