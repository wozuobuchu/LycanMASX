#pragma once

#include <drogon/HttpRequest.h>
#include <string_view>

namespace game_net::detail {
    inline constexpr char GAME_WEBSOCKET_PATH[] = "/ws/game";

    /** @brief Check the TCP peer and upgrade metadata for local administrator registration.
     * @param request Validated upgrade request.
     * @param peer_ip Numeric address from the accepted TCP transport.
     * @return True for an eligible loopback connection.
     */
    bool permits_local_admin(const drogon::HttpRequest& request, std::string_view peer_ip);

    /** @brief Validate the upgrade using the headers exposed by Drogon.
     * @param request Parsed request on the connection's I/O loop.
     * @return True for a supported bodyless game upgrade.
     */
    bool valid_websocket_handshake(const drogon::HttpRequest& request);
} // namespace game_net::detail
