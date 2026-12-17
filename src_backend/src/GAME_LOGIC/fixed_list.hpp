#pragma once

#include <array>
#include <initializer_list>
#include <stdexcept>

namespace game_logic {
    /** @brief Inline, ordered list for small immutable recipes. Excess entries fail constant evaluation. */
    template <class T, std::size_t Capacity>
    class FixedList {
        std::array<T, Capacity> items_{};
        std::size_t count_{};

    public:
        constexpr FixedList(std::initializer_list<T> items = {}) {
            for (auto item : items)
                push_back(item);
        }
        /** @brief Append one entry or throw if the recipe exceeds capacity. */
        constexpr void push_back(T item) {
            items_.at(count_) = item;
            ++count_;
        }
        constexpr auto begin() const noexcept { return items_.begin(); }
        constexpr auto end() const noexcept { return items_.begin() + count_; }
        constexpr auto size() const noexcept { return count_; }
        constexpr bool empty() const noexcept { return count_ == 0; }
        constexpr const T& front() const { return items_.front(); }
    };
} // namespace game_logic
