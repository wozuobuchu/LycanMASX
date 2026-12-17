#pragma once
#include "../GAME_RT/olroom_class.hpp"
#include "endpoint.hpp"
namespace game_def {
    /**
     * @brief Connection-local user and room binding metadata, suitable for a Drogon connection context.
     * Mutable state belongs exclusively to the owning Drogon I/O thread; room workers use independent snapshots.
     * The selected room is non-owning; retain a temporary strong reference throughout each room operation.
     */
    struct UserConnection {
        /** @brief Server-issued connection ID; zero means unassigned. Reconnects receive a new ID. */
        std::uint64_t connection_id = 0;

        std::shared_ptr<Endpoint> endpoint;
        std::shared_ptr<SessionState> session;
        std::shared_ptr<Membership> membership;
        std::shared_ptr<Calibration> calibration;
        OutputCursor output;
        // Owned by this transport's I/O loop. Scheduling decisions occur between frame groups.
        std::size_t ordinary_groups{};
        bool prefer_timing{};
        bool local_admin_registration{};
        bool entry_pending{}; // Set on admission and cleared when this loop applies the final receipt.
        // A WebSocket shutdown may leave TCP half-closed. Keep the first observation on this I/O loop.
        std::optional<Clock::time_point> shutdown_started;
        // Selection is independent of membership and never falls back to another room.
        std::optional<olroom::RoomHandle> selected_room;
        /** @brief Apply an admitted receipt on the transport loop. @return False for a stale or obsolete scope. */
        bool apply(const Delivery& delivery) noexcept;
        /** @brief Release the current binding, pending frames and byte reservations, and expire a pending handshake. Idempotent on this loop. */
        void disconnect() noexcept;
        /** @brief Alternate automatic snapshots and timing updates between ordinary frame groups. */
        bool take_automatic(Delivery& delivery) noexcept;
    };

} // namespace game_def
