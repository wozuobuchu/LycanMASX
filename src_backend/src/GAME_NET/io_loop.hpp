#pragma once
#include "connection.hpp"
#include "game_protocol.hpp"
#include <boost/lockfree/spsc_value.hpp>
#include <deque>
#include <drogon/WebSocketConnection.h>
#include <map>

namespace game_net::io {
    using game_def::SessionPolicy;
    // Scalar stop signal only; worker joins, not this flag, protect EventLoop lifetime.
    inline std::atomic<bool> stopping{false};
    inline SessionPolicy active_policy;
    using RoomSnapshot = std::shared_ptr<const std::vector<olroom::RoomHandle>>;
    struct IoLoopState {
        // Main loop writes, owning I/O loop reads. Triple buffering retains only a bounded number of snapshots.
        boost::lockfree::spsc_value<RoomSnapshot> published;
        RoomSnapshot rooms;
        std::map<std::uint64_t, std::weak_ptr<drogon::WebSocketConnection>> connections;
        std::uint64_t last_inspected = 0;
    };
    // Sized before starting listeners; stable addresses through I/O loop shutdown.
    inline std::deque<IoLoopState> io_states;
    constexpr std::chrono::milliseconds DELIVERY_POLL_INTERVAL{5};
    /** @brief Terminate on the transport loop. Tracked connections remain eligible for retries until fully closed. */
    template <class Transport>
    void close_transport(const Transport& transport) noexcept {
        try {
            transport->forceClose();
        } catch (...) {
            // Even an asynchronous close may need to allocate. Never unwind a transport callback.
            try {
                transport->shutdown();
            } catch (...) {
            }
        }
    }
    /** @brief Register the controller before Drogon begins accepting upgrades. */
    void register_socket();
    /** @brief Visit a bounded round of connections on their owning loop. */
    void poll_deliveries(IoLoopState& io);
    /** @brief Dispatch a verified envelope using only connection-local state and the loop's published directory. */
    void route_request(const std::shared_ptr<game_def::UserConnection>& context, const std::shared_ptr<const game_def::Request>& request, IoLoopState& io);
    /** @brief Reject a request on the connection's I/O owner or retire that generation on failure. */
    void reject(const std::shared_ptr<game_def::UserConnection>& context, const game_def::Request& request, std::string_view error) noexcept;
} // namespace game_net::io
