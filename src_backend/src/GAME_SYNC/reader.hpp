#pragma once
#include "../GAME_NET/output.hpp"
#include "../GAME_NET/sync_request.hpp"
#include "event_log.hpp"
#include <deque>

namespace game_sync {
    using game_net::Cursor;
    using game_net::SyncRequest;
    // The worker owns the writable tail. A frozen view shares sealed blocks and copies at most one tail.
    struct KnowledgeCache {
        static constexpr std::size_t BLOCK_BYTES = 4096;
        std::vector<Payload> blocks;
        std::string tail;
        std::size_t count{};

        /** @brief Cache one newly observed entry in chronological order. @param item Encoded knowledge object. */
        void append(std::string item) {
            if (count) item.insert(0, 1, ',');
            if (!tail.empty() && tail.size() + item.size() > BLOCK_BYTES) {
                blocks.push_back(std::make_shared<const std::string>(tail));
                tail.clear();
            }
            tail += item;
            ++count;
        }
    };
    struct AppliedTemplateRequest {
        std::uint64_t connection_id;
        std::uint64_t request_id;
    };
    struct Reader {
        Audience stream = std::make_shared<Stream>();
        Cursor sent;
        std::uint64_t stream_id{};
        KnowledgeCache knowledge;
        std::weak_ptr<const game_def::FrameGroup> active_sync;
        bool full = true;
        bool requested = false;
        bool spectator_history_granted = false;
        std::optional<std::uint8_t> match_seat;
        static constexpr std::size_t SYNC_CAPACITY = 8;
        std::deque<SyncRequest> sync;
        std::uint64_t generation{};
        std::uint64_t sent_deck_reset{};
        // A reconnect retains the member's last successful correlated apply.
        std::optional<AppliedTemplateRequest> last_template_request;
        /** @brief Fence pending views to the current endpoint. @param current Unique connection generation. */
        void bind_generation(std::uint64_t current) {
            if (generation == current) return;
            generation = current;
            sent_deck_reset = 0;
            sync.clear();
            active_sync.reset();
            requested = false;
            full = true;
        }
    };

} // namespace game_sync
