#pragma once
#include "../GAME_DEF/wire.hpp"
#include "lease.hpp"
#include <algorithm>
#include <string>
#include <vector>
namespace game_def {
    // Producers freeze wire input before handing it to a generation's sole I/O consumer.
    using WireText = std::shared_ptr<const std::string>;
    struct FrozenMessage {
        struct Slice {
            WireText text;
            std::size_t length;
        };
        // Already escaped on the worker. Releasing a pending page never destroys a JSON tree on the transport loop.
        std::string page_prefix;
        std::vector<Slice> parts;
        std::size_t bytes{};
        /** @brief Retain an immutable prefix. @param text Encoded JSON bytes. @param limit Maximum retained length. */
        void append(WireText text, std::size_t limit = std::string::npos) {
            const auto length = std::min(text->size(), limit);
            if (!length) return;
            parts.push_back({std::move(text), length});
            bytes += length;
        }
    };
    using FrameGroup = std::vector<std::shared_ptr<const FrozenMessage>>;
    struct ByteBudget {
        // Low bits count ready payload bytes. High bits count groups sharing the sole
        // I/O cursor's frame allowance. A single CAS admits both without double reservation.
        static constexpr std::uint64_t PAGED_GROUP = std::uint64_t{1} << 32;
        std::atomic<std::uint64_t> reserved{};
        static constexpr std::size_t payload_bytes(std::uint64_t value) noexcept {
            return static_cast<std::uint32_t>(value) + (value >= PAGED_GROUP ? MAX_MESSAGE_BYTES : 0);
        }
    };
    // One reservation travels with its delivery from producer to queue to I/O owner.
    // The account can outlive its endpoint and never owns a delivery.
    class ByteReservation {
        std::shared_ptr<ByteBudget> budget_;
        std::uint64_t reservation_{};

    public:
        ByteReservation() = default;
        /** @brief Adopt reserved capacity. @param budget Account shared with the endpoint. @param reservation Packed charge already admitted. */
        ByteReservation(std::shared_ptr<ByteBudget> budget, std::uint64_t reservation) noexcept : budget_(std::move(budget)), reservation_(reservation) {}
        ByteReservation(ByteReservation&&) noexcept = default;
        ByteReservation& operator=(ByteReservation&& other) noexcept {
            if (budget_) budget_->reserved.fetch_sub(reservation_, std::memory_order_relaxed);
            budget_ = std::move(other.budget_);
            reservation_ = other.reservation_;
            return *this;
        }
        /** @brief Release a sent single-frame payload. @param count Bytes retired from this group. */
        void release(std::size_t count) noexcept {
            if (budget_ && count <= static_cast<std::uint32_t>(reservation_)) {
                reservation_ -= count;
                budget_->reserved.fetch_sub(count, std::memory_order_relaxed);
            }
        }
        ~ByteReservation() {
            if (budget_) budget_->reserved.fetch_sub(reservation_, std::memory_order_relaxed);
        }
    };
    struct OutputCursor {
        std::shared_ptr<const FrameGroup> frames;
        std::shared_ptr<Membership> member;
        std::size_t index{}, part{}, offset{}, page{};
        ByteReservation credit{};
        /** @brief Materialize the next bounded frame and advance the sole consumer position. @return UTF-8 wire payload. */
        WireText next();
    };

} // namespace game_def
