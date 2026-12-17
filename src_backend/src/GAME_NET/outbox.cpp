#include "outbox.hpp"
namespace game_def {
    Outbox::PushResult Outbox::admit(Delivery& delivery) noexcept {
        if (outbox_closed()) return PushResult::closed;
        auto bytes = delivery.payload().size();
        if (bytes > MAX_MESSAGE_BYTES) return PushResult::too_large;
        bool paged = false;
        if (delivery.frames) {
            for (const auto& message : *delivery.frames) {
                if (message->bytes > MAX_MESSAGE_BYTES)
                    paged = true;
                else
                    bytes += message->bytes;
            }
        }
        // Relaxed CAS arbitrates only capacity. The mailbox publishes the payload.
        const auto reservation = static_cast<std::uint64_t>(bytes) + (paged ? ByteBudget::PAGED_GROUP : 0);
        auto used = budget_->reserved.load(std::memory_order_relaxed);
        std::size_t total{};
        do {
            total = ByteBudget::payload_bytes(used + reservation);
            if (bytes > PENDING_BYTE_LIMIT || total > PENDING_BYTE_LIMIT)
                return delivery.mode != DeliveryMode::hint && outbox_closed_.exchange(true, std::memory_order_relaxed) ? PushResult::closed : PushResult::full;
        } while (!budget_->reserved.compare_exchange_weak(used, used + reservation, std::memory_order_relaxed));
        delivery.credit = ByteReservation(budget_, reservation);
        auto peak = peak_pending_.load(std::memory_order_relaxed);
        while (peak < total && !peak_pending_.compare_exchange_weak(peak, total, std::memory_order_relaxed)) {
        }
        return PushResult::queued;
    }
    Outbox::PushResult Outbox::publish_latest(LatestDelivery& slot, Delivery delivery) noexcept {
        std::unique_ptr<Delivery> next;
        try {
            next = std::make_unique<Delivery>(std::move(delivery));
        } catch (...) {
            return PushResult::encoding_failed;
        }
        if (!slot.write({})) return PushResult::closed;
        const auto result = admit(*next);
        if (result != PushResult::queued) return result;
        return slot.write(std::move(next)) ? PushResult::queued : PushResult::closed;
    }
    Outbox::PushResult Outbox::try_push_delivery(Delivery delivery) noexcept {
        auto writers = publishers_.load(std::memory_order_relaxed);
        do {
            if ((writers & FINAL_DRAIN) || outbox_closed()) return PushResult::closed;
        } while (!publishers_.compare_exchange_weak(writers, writers + 1, std::memory_order_relaxed));
        const bool discardable = delivery.mode == DeliveryMode::hint;
        auto result = admit(delivery);
        if (result == PushResult::queued && !outbox_.bounded_push(std::move(delivery)))
            result = !discardable && outbox_closed_.exchange(true, std::memory_order_relaxed) ? PushResult::closed : PushResult::full;
        if (publishers_.fetch_sub(1, std::memory_order_acq_rel) == FINAL_DRAIN + 1) drain_outbox();
        return result;
    }

    bool Outbox::try_pop_delivery(Delivery& delivery) noexcept {
        if (outbox_closed() || !outbox_.pop(delivery)) return false;
        if (!outbox_closed()) return true;
        if (delivery.calibration) delivery.calibration->close();
        delivery = {};
        return false;
    }

    void Outbox::close_outbox() noexcept {
        request_close();
        // No more consumer reads follow sealing. Acquire/release orders the final
        // drain after every admitted publisher has linked its node, without waiting.
        if (publishers_.fetch_or(FINAL_DRAIN, std::memory_order_acq_rel) == 0) drain_outbox();
    }
    void Outbox::drain_outbox() noexcept {
        Delivery discard;
        for (std::size_t count = 0; count < DELIVERY_CAPACITY && outbox_.pop(discard); ++count) {
            // A binding may not yet have reached the transport. The worker still owns these slots.
            if (discard.calibration) discard.calibration->close();
        }
    }

} // namespace game_def
