#pragma once

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <deque>
#include <memory>
#include <span>
#include <string>
#include <vector>

namespace game_sync {
    inline constexpr std::size_t LOG_CAPACITY = 1024;
    inline constexpr std::size_t SYNC_WINDOW = 64;

    static_assert(std::has_single_bit(SYNC_WINDOW)); // Sequence wrap preserves ring positions.
    using Payload = std::shared_ptr<const std::string>;

    // Only the journal owns this record. Outgoing frames may retain the bytes after eviction.
    struct JournalRecord {
        Payload data;
    };
    using RecordRef = std::weak_ptr<const JournalRecord>;

    // A worker-local membership indexes its last SYNC_WINDOW sequence positions.
    struct Stream {
        std::uint64_t water = 0;
        std::size_t count = 0;
        std::array<RecordRef, SYNC_WINDOW> records{};

        /** @brief Number a raw journal record in this stream. @param record Reference to the retained journal record. */
        void remember(const RecordRef& record) noexcept {
            records[++water % SYNC_WINDOW] = record;
            count = std::min(count + 1, SYNC_WINDOW);
        }
    };
    using Audience = std::shared_ptr<Stream>;
    struct Entry {
        Payload data;
        std::uint64_t seq;
    };
    struct History {
        std::vector<Entry> entries;
        bool truncated = false;
    };
    class EventLog {
        std::deque<std::shared_ptr<const JournalRecord>> records_;
        Stream spectator_;

    public:
        /** @brief Append one raw event and number it once per authorized stream.
         * @param data Serialized body. @param audience Distinct recipients. @param spectator True for in-match observer chat. */
        void append(Payload data, std::span<const Audience> audience, bool spectator = false) {
            // Commit ownership before publishing any stream position, so allocation failure is retryable.
            records_.push_back(std::make_shared<const JournalRecord>(std::move(data)));
            const RecordRef record = records_.back();
            for (const auto& stream : audience)
                stream->remember(record);
            if (spectator) spectator_.remember(record);
            if (records_.size() > LOG_CAPACITY) records_.pop_front();
        }

        /** @brief Assign existing observer messages fresh private sequence numbers once at admission.
         * @param stream The newly authorized participant's original membership stream. */
        void grant_spectator_history(Stream& stream) const noexcept {
            // Omitted older messages still advance the watermark so a client can detect truncation.
            stream.water += spectator_.water - spectator_.count;
            for (auto remaining = spectator_.count; remaining > 0; --remaining) {
                const auto seq = spectator_.water - remaining + 1;
                stream.remember(spectator_.records[seq % SYNC_WINDOW]);
            }
        }

        /** @brief Read the newest visible suffix in stream order using modular distance.
         * @param stream Current membership or public stream. @param after Last applied sequence.
         * @param reset Force the newest window for a different match or invalid cursor.
         * @return Bounded history and whether earlier entries are missing. */
        History read(const Audience& stream, std::uint64_t after, bool reset = false) const {
            History result;
            const auto distance = stream->water - after;
            const auto count = reset ? stream->count : std::min<std::uint64_t>(stream->count, distance);
            for (auto remaining = count; remaining > 0; --remaining) {
                const auto seq = stream->water - remaining + 1;
                if (const auto record = stream->records[seq % SYNC_WINDOW].lock())
                    result.entries.push_back({record->data, seq});
            }
            result.truncated = reset || result.entries.size() != distance;
            return result;
        }
        /** @brief Release the preceding match after a successful new deal. */
        void clear() noexcept {
            records_.clear();
            spectator_ = {};
        }
    };
} // namespace game_sync
