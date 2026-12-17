#pragma once

#include <array>
#include <initializer_list>
#include <span>
#include <stdexcept>

namespace game_logic {
    /** @brief Membership for a bounded enum. SIZE and unknown values never belong to the set. */
    template <class Id>
    class EnumSet {
        std::array<bool, static_cast<std::size_t>(Id::SIZE)> present_{};

    public:
        constexpr EnumSet() = default;

        /** @brief Define a fixed set. Duplicate or invalid entries fail compilation. */
        consteval EnumSet(std::initializer_list<Id> ids) {
            for (auto id : ids)
                if (!insert(id)) throw "Invalid or duplicate enum value";
        }

        /** @brief Add a value. Return false for an invalid value or a duplicate. */
        constexpr bool insert(Id id) noexcept {
            const auto i = static_cast<std::size_t>(id);
            if (i >= present_.size() || present_[i]) return false;
            present_[i] = true;
            return true;
        }

        /** @brief Test membership without scanning the source list. */
        constexpr bool contains(Id id) const noexcept {
            const auto i = static_cast<std::size_t>(id);
            return i < present_.size() && present_[i];
        }

        /** @brief Check that the set contains every value requested by the rules. */
        constexpr bool covers(const EnumSet& required) const noexcept {
            for (std::size_t i = 0; i < present_.size(); ++i)
                if (required.present_[i] && !present_[i]) return false;
            return true;
        }

        /** @brief Return true if no values are present. */
        constexpr bool empty() const noexcept {
            for (bool present : present_)
                if (present) return false;
            return true;
        }
    };

    /** @brief Inverse of an ordered rule list. Omitted entries tie after all listed entries. */
    template <class Id>
    class EnumOrder {
        static constexpr auto MISSING = static_cast<std::size_t>(Id::SIZE);
        std::array<std::size_t, MISSING> rank_{};

    public:
        /** @brief Index a distinct list. Duplicate and invalid values are configuration errors. */
        constexpr explicit EnumOrder(std::span<const Id> order) {
            rank_.fill(MISSING);
            for (std::size_t i = 0; i < order.size(); ++i) {
                auto& position = rank_.at(static_cast<std::size_t>(order[i]));
                if (position != MISSING) throw std::invalid_argument("Duplicate enum rank");
                position = i;
            }
        }

        /** @brief Return the position in rule order, with missing values ranked last. */
        constexpr std::size_t operator[](Id id) const noexcept {
            const auto i = static_cast<std::size_t>(id);
            return i < MISSING ? rank_[i] : MISSING;
        }

        /** @brief Whether this rule list includes the given value. */
        constexpr bool contains(Id id) const noexcept { return (*this)[id] != MISSING; }
    };
} // namespace game_logic
