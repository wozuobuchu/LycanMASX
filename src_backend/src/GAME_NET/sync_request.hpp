#pragma once
#include "game_protocol.hpp"
namespace game_net {
    struct Cursor {
        std::uint64_t public_seq{};
        std::uint64_t private_seq{};
    };
    struct SyncRequest {
        std::uint64_t game_id{};
        Cursor after;
        std::uint64_t stream_id{};
    };
    /** @brief Decode the four required decimal IDs. @return Empty on invalid structure or overflow. */
    inline std::optional<SyncRequest> decode_sync(const game_def::Json& data) {
        SyncRequest sync;
        if (!data.is_object() || data.size() != 4 || !game_def::read_id(data, "private_stream_id", sync.stream_id) || !game_def::read_id(data, "game_id", sync.game_id) ||
            !game_def::read_id(data, "public_seq", sync.after.public_seq) || !game_def::read_id(data, "private_seq", sync.after.private_seq))
            return {};
        return sync;
    }
} // namespace game_net
