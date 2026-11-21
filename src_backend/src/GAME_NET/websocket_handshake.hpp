#pragma once

#include <drogon/HttpRequest.h>

namespace game_net::detail {
    inline constexpr char GAME_WEBSOCKET_PATH[] = "/ws/game";

    /** @brief Validate the upgrade using the headers exposed by Drogon.
     * @param request Parsed request on the connection's I/O loop.
     * @return True for a supported bodyless game upgrade.
     */
    bool valid_websocket_handshake(const drogon::HttpRequest& request);
} // namespace game_net::detail
