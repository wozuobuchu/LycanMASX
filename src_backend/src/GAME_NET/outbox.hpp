#pragma once
#include "output.hpp"
#include <boost/lockfree/mpsc_weak_queue.hpp>
namespace game_def {
    enum class BindingUpdate : std::uint8_t { none,
                                              bind,
                                              clear };

    enum class DeliveryMode : std::uint8_t { ordinary,
                                             required,
                                             hint };
    struct Calibration;
    /** @brief Single output message and connection-local effects transferred to the endpoint consumer. */
    struct Delivery {
        // Serialized single-frame payload when shared_message and frames are absent.
        std::string message{};
        std::shared_ptr<SessionState> session{};
        std::shared_ptr<Membership> membership{};
        BindingUpdate binding_update = BindingUpdate::none;
        bool close = false;
        bool terminal = false;
        bool scoped = false;
        bool finishes_entry = false;
        std::shared_ptr<const std::string> shared_message{};
        std::shared_ptr<Calibration> calibration{};
        std::shared_ptr<const FrameGroup> frames{};
        ByteReservation credit{};
        // Loss of a binding transition would leave the I/O state permanently out of sync.
        DeliveryMode mode = DeliveryMode::ordinary;
        /** @brief Whether failure requires retiring the transport generation. */
        bool critical() const noexcept { return mode == DeliveryMode::required || close || terminal || finishes_entry || binding_update != BindingUpdate::none; }
        /** @brief Access the retained bytes of a single-frame delivery. @return Immutable wire payload. */
        const std::string& payload() const noexcept { return shared_message ? *shared_message : message; }
    };

    // Atomic exchange transfers exclusive ownership. Only the thread that detaches a
    // node may read/destroy it; no reader dereferences a pointer before removal.
    class LatestDelivery {
        std::atomic<Delivery*> current_{};
        std::atomic<bool> sealed_{};

    public:
        ~LatestDelivery() { delete current_.load(std::memory_order_relaxed); }
        /** @brief Replace the pending automatic update. @param update Sole ownership of the new delivery. @return False when the slot is sealed. */
        bool write(std::unique_ptr<Delivery> update) noexcept {
            delete current_.exchange(update.release());
            if (!sealed_.load()) return true;
            delete current_.exchange(nullptr);
            return false;
        }
        /** @brief Permanently discard updates for an obsolete connection or membership. */
        void close() noexcept {
            sealed_.store(true);
            delete current_.exchange(nullptr);
        }
        /** @brief Detach the latest update. @param result Destination. @return Whether an update was available. */
        bool read(Delivery& result) noexcept {
            std::unique_ptr<Delivery> item(current_.exchange(nullptr, std::memory_order_acquire));
            if (!item) return false;
            result = std::move(*item);
            return true;
        }
    };
    struct Calibration {
        LatestDelivery latest;
        LatestDelivery snapshot;
        /** @brief Cancel automatic deliveries for this binding, including racing publications. */
        void close() noexcept {
            latest.close();
            snapshot.close();
        }
    };

    /** @brief One bounded MPSC output queue with a single I/O consumer and shared byte accounting. */
    class Outbox {
    public:
        static constexpr std::size_t DELIVERY_CAPACITY = 64;
        static constexpr std::size_t PENDING_BYTE_LIMIT = 512 * 1024;
        /** @brief Observe the process high water mark. @return Largest byte reservation on any single endpoint. */
        static std::size_t peak_pending_bytes() noexcept { return peak_pending_.load(std::memory_order_relaxed); }
        /** @brief Inspect outstanding application reservations. @return Bytes retained or reserved for page progress. */
        std::size_t pending_bytes() const noexcept { return ByteBudget::payload_bytes(budget_->reserved.load(std::memory_order_relaxed)); }
        enum class PushResult { queued,
                                full,
                                closed,
                                too_large,
                                encoding_failed,
                                stale,
                                SIZE };

        /** @brief Publish one delivery without waiting for the consumer.
         * @param delivery Message and effects to transfer to the endpoint owner.
         * @return queued on admission, too_large above the wire limit, full on first overflow, or closed once sealed.
         */
        PushResult try_push_delivery(Delivery delivery) noexcept;
        /** @brief Replace an automatic update after byte admission. @param slot Generation-scoped mailbox. @param delivery New payload. @return Admission status, including encoding_failed when allocation fails. */
        PushResult publish_latest(LatestDelivery& slot, Delivery delivery) noexcept;
        /** @brief Pull one delivery on the sole consumer thread.
         * @param delivery Destination for the next published message.
         * @return True if a delivery was available and the outbox is still open.
         */
        bool try_pop_delivery(Delivery& delivery) noexcept;
        /** @brief Seal the outbox and discard pending deliveries on its sole consumer thread. */
        void close_outbox() noexcept;
        /** @brief Check whether the owner must stop sending. @return True once sealed. */
        bool outbox_closed() const noexcept { return outbox_closed_.load(std::memory_order_relaxed); }
        /** @brief Ask the I/O owner to terminate this generation without consuming its queue on the producer. */
        void request_close() noexcept { outbox_closed_.store(true, std::memory_order_relaxed); }

    protected:
        ~Outbox() = default;

    private:
        // Boost publishes MPSC payloads. The I/O thread owns reads until the final drain.
        boost::lockfree::mpsc_weak_queue<Delivery, boost::lockfree::capacity<DELIVERY_CAPACITY>> outbox_;
        std::atomic<bool> outbox_closed_{false};
        std::shared_ptr<ByteBudget> budget_ = std::make_shared<ByteBudget>();
        inline static std::atomic<std::size_t> peak_pending_{};
        PushResult admit(Delivery& delivery) noexcept;
        // Closure transfers final drain ownership to the last publishing thread, if any.
        static constexpr unsigned FINAL_DRAIN = 1u << 31;
        std::atomic<unsigned> publishers_{};
        void drain_outbox() noexcept;
    };

} // namespace game_def
