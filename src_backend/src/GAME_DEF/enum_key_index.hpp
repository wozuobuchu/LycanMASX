#pragma once

#include <algorithm>
#include <array>
#include <functional>
#include <optional>
#include <string_view>

namespace game_def {
    /** @brief Reverse lookup for a contiguous, ID-ordered wire catalog. The catalog itself never moves. */
    template <class Id, std::size_t N>
    class EnumKeyIndex {
        struct Entry {
            std::string_view key;
            Id id;
        };
        std::array<Entry, N> entries_{};

    public:
        /**
         * @brief Sort static keys once. Empty keys, duplicates and out-of-range IDs fail compilation.
         * @param first ID of row zero, excluding any leading sentinel.
         * @param rows Static strings or records ordered by ID.
         * @param key_of Projection yielding a string with static storage.
         */
        template <class Row, class Projection = std::identity>
        consteval EnumKeyIndex(Id first, const std::array<Row, N>& rows, Projection key_of = {}) {
            const auto base = static_cast<std::size_t>(first);
            if (base + N > static_cast<std::size_t>(Id::SIZE)) throw "Enum key outside ID range";
            for (std::size_t i = 0; i < N; ++i) {
                const std::string_view key = std::invoke(key_of, rows[i]);
                if (key.empty()) throw "Empty enum key";
                entries_[i] = {key, static_cast<Id>(base + i)};
            }
            std::ranges::sort(entries_, {}, &Entry::key);
            for (std::size_t i = 1; i < N; ++i)
                if (entries_[i - 1].key == entries_[i].key) throw "Duplicate enum key";
        }

        /** @brief Look up a case-sensitive wire key. Unknown keys return nullopt. */
        constexpr std::optional<Id> find(std::string_view key) const noexcept {
            const auto it = std::ranges::lower_bound(entries_, key, {}, &Entry::key);
            if (it == entries_.end() || it->key != key) return {};
            return it->id;
        }
    };
} // namespace game_def
