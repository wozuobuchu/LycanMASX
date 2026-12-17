#pragma once
#include "../GAME_DEF/wire.hpp"
namespace game_def {
    inline constexpr std::chrono::milliseconds HEARTBEAT_INTERVAL{10000};
    inline constexpr std::chrono::milliseconds RESPONSE_TIMEOUT{30000};
    inline constexpr std::chrono::milliseconds STATUS_SCAN_INTERVAL{256};
    inline constexpr std::chrono::milliseconds RECONNECT_GRACE_PERIOD{60000};
    inline constexpr std::chrono::milliseconds AUTHENTICATION_TIMEOUT{30000};
    inline constexpr std::chrono::milliseconds CONTROL_POLL_INTERVAL{10};
    inline constexpr std::chrono::milliseconds ROOM_LIST_REFRESH_INTERVAL{1000};
    inline constexpr std::chrono::milliseconds INITIAL_EMPTY_ROOM_TIMEOUT{120000};

    /** @brief Immutable timing policy chosen by the application before initialization. */
    struct SessionPolicy {
        std::chrono::milliseconds heartbeat_interval = HEARTBEAT_INTERVAL;
        std::chrono::milliseconds response_timeout = RESPONSE_TIMEOUT;
        std::chrono::milliseconds scan_interval = STATUS_SCAN_INTERVAL;
        // Starts when a status scan first observes disconnection or heartbeat timeout.
        std::chrono::milliseconds reconnect_grace_period = RECONNECT_GRACE_PERIOD;
        // Fixed handshake-to-authentication budget, independent of heartbeat and room recovery.
        std::chrono::milliseconds authentication_timeout = AUTHENTICATION_TIMEOUT;
    };

    /** @brief Encode a monotonic time for atomic publication. @param now Monotonic time. @return Milliseconds in the clock epoch. */
    std::int64_t clock_ticks(Clock::time_point now) noexcept;

} // namespace game_def
