#pragma once

#include "../GAME_DEF/def_user.hpp"
#include "../GAME_SYNC/game_clock.hpp"

#include <array>
#include <atomic>
#include <boost/lockfree/mpsc_weak_queue.hpp>
#include <chrono>
#include <nlohmann/json.hpp>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace game_def {

    using Json = nlohmann::json;
    using Clock = std::chrono::steady_clock;
    inline constexpr std::size_t MAX_MESSAGE_BYTES = 8192;
    inline constexpr std::size_t MAX_TOKEN_BYTES = 64;
    inline constexpr std::chrono::milliseconds HEARTBEAT_INTERVAL{10000};
    inline constexpr std::chrono::milliseconds RESPONSE_TIMEOUT{30000};
    inline constexpr std::chrono::milliseconds STATUS_SCAN_INTERVAL{256};
    inline constexpr std::chrono::milliseconds RECONNECT_GRACE_PERIOD{60000};
    inline constexpr std::chrono::milliseconds AUTHENTICATION_TIMEOUT{30000};
    inline constexpr std::chrono::milliseconds CONTROL_POLL_INTERVAL{10};
    inline constexpr std::chrono::milliseconds ROOM_LIST_REFRESH_INTERVAL{1000};
    inline constexpr std::chrono::milliseconds INITIAL_EMPTY_ROOM_TIMEOUT{120000};

    /** @brief Immutable timing policy chosen by the application before initialization. */
    struct SessionPolicy {
        std::chrono::milliseconds heartbeat_interval = HEARTBEAT_INTERVAL;
        std::chrono::milliseconds response_timeout = RESPONSE_TIMEOUT;
        std::chrono::milliseconds scan_interval = STATUS_SCAN_INTERVAL;
        // Starts when a status scan first observes disconnection or heartbeat timeout.
        std::chrono::milliseconds reconnect_grace_period = RECONNECT_GRACE_PERIOD;
        // Fixed handshake-to-authentication budget, independent of heartbeat and room recovery.
        std::chrono::milliseconds authentication_timeout = AUTHENTICATION_TIMEOUT;
    };

    enum class Operation : std::uint8_t { register_user,
                                          reconnect,
                                          logout,
                                          create_room,
                                          join_room,
                                          leave_room,
                                          game_request,
                                          close_room,
                                          kick_member,
                                          force_kick,
                                          force_abort,
                                          switch_room,
                                          room_snapshot,
                                          sync_events,
                                          list_rooms,
                                          invalid };
    /** @brief Check whether a request selects or restores a membership. @param op Wire operation. @return True for an entry transaction. */
    constexpr bool is_room_entry(Operation op) noexcept {
        return op == Operation::create_room || op == Operation::join_room || op == Operation::reconnect;
    }
    enum class MembershipState : std::uint8_t { pending,
                                                joined,
                                                removed };
    enum class BindingUpdate : std::uint8_t { none,
                                              bind,
                                              clear };

    /** @brief Validated, immutable request published through a bounded queue. */
    struct Request {
        // Arrival time is server-owned; delayed processing must not manufacture a newer response.
        Clock::time_point received_at = Clock::now();
        Clock::time_point game_received_at = game_sync::game_now();
        Operation operation = Operation::invalid;
        std::optional<std::uint64_t> request_id;
        // Used only by the network cache query, never for room command routing.
        std::uint64_t lookup_room_id = 0;
        // Untrusted identity selector for reconnect only; the session consumer verifies its token.
        std::uint64_t reconnect_user_id = 0;
        std::uint64_t target_id = 0;
        boost::static_string<MAX_TOKEN_BYTES> token;
        boost::static_string<User::MAX_ACCOUNT_BYTES> display_name;
        Json data;
        // Temporary is assigned internally. Admin is a request, never an authority grant.
        bool temporary = true;
        bool bot = false;
        bool admin = false;
        std::optional<std::uint8_t> avatar;
    };

    /** @brief Shared identity lease; a zero connection generation means unassigned or revoked. */
    struct SessionState {
        std::shared_ptr<const User> user;
        // Queues publish immutable identity data; this scalar only selects the current connection.
        std::atomic<std::uint64_t> connection_id{0};
    };

    /** @brief One room membership, retained across transport loss without retaining the room itself. */
    struct Membership {
        std::shared_ptr<SessionState> session;
        std::uint64_t room_id = 0;
        std::weak_ptr<olroom::RoomContext> room;
        // Queues publish immutable lease data; completion/closed publishes worker updates.
        std::atomic<MembershipState> state{MembershipState::pending};
    };

    // Producers freeze wire input before handing it to a generation's sole I/O consumer.
    using WireText = std::shared_ptr<const std::string>;
    struct FrozenMessage {
        struct Slice {
            WireText text;
            std::size_t length;
        };
        Json header;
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
    struct Calibration;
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
        /** @brief Replace the pending automatic update. @param update Sole ownership of the new delivery. */
        void write(std::unique_ptr<Delivery> update) noexcept {
            delete current_.exchange(update.release());
            if (sealed_.load()) delete current_.exchange(nullptr);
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

    /** @brief Queue-published transport adapter; shared ownership covers all cross-thread access. */
    struct Endpoint {
        /** @brief One-way authentication outcome; expired also covers transport loss before authentication. */
        enum class AuthenticationState : std::uint8_t { pending,
                                                        authenticated,
                                                        expired };

        std::uint64_t connection_id = 0;
        static constexpr std::size_t DELIVERY_CAPACITY = 64;
        static constexpr std::size_t PENDING_BYTE_LIMIT = 512 * 1024;
        /** @brief Observe the process high water mark. @return Largest byte reservation on any single endpoint. */
        static std::size_t peak_pending_bytes() noexcept { return peak_pending_.load(std::memory_order_relaxed); }
        /** @brief Inspect outstanding application reservations. @return Bytes retained or reserved for page progress. */
        std::size_t pending_bytes() const noexcept { return ByteBudget::payload_bytes(budget_->reserved.load(std::memory_order_relaxed)); }
        enum class PushResult { queued,
                                full,
                                closed,
                                too_large };

        /** @brief Publish one delivery without waiting for the consumer.
         * @param delivery Message and effects to transfer to the endpoint owner.
         * @return queued on admission, too_large above the wire limit, full on first overflow, or closed once sealed.
         */
        PushResult try_push_delivery(Delivery delivery) noexcept;
        /** @brief Replace an automatic update after byte admission. @param slot Generation-scoped mailbox. @param delivery New payload. */
        void publish_latest(LatestDelivery& slot, Delivery delivery);
        /** @brief Pull one delivery on the sole consumer thread.
         * @param delivery Destination for the next published message.
         * @return True if a delivery was available and the outbox is still open.
         */
        bool try_pop_delivery(Delivery& delivery) noexcept;
        /** @brief Seal the outbox and discard pending deliveries on its sole consumer thread. */
        void close_outbox() noexcept;
        /** @brief Check whether the owner must stop sending. @return True once sealed. */
        bool outbox_closed() const noexcept { return outbox_closed_.load(std::memory_order_relaxed); }
        // Set before queue/timer publication and never changed. Trusted adapters may omit a deadline.
        Clock::time_point authentication_deadline = Clock::time_point::max();
        // The control consumer and I/O expiry/close callbacks compete for one terminal outcome.
        // Relaxed CAS arbitrates only this scalar; queues publish identity and binding data.
        // Shared ownership covers calls, weak timer captures do not retain an endpoint or transport.
        std::atomic<AuthenticationState> authentication_state{AuthenticationState::pending};
        // Independent scalar observations; I/O bindings arrive through the output queue.
        std::atomic<bool> connected{true};
        // Written by the session consumer for this endpoint generation; read by its room worker.
        std::atomic<bool> heartbeat_expired{false};
        std::atomic<bool> room_ready{false};
        std::atomic<std::int64_t> last_response{0};

        /** @brief Observe committed authentication, independently of room readiness. @return True after authentication wins the terminal-state CAS. */
        bool is_authenticated() const noexcept { return authentication_state.load(std::memory_order_relaxed) == AuthenticationState::authenticated; }

        /**
         * @brief Commit authentication on the control consumer after preparing all identity resources.
         * @return True only when pending, connected and before the checked deadline; false otherwise.
         * Expiry and closure compete with this CAS; a failed commit must not publish identity changes.
         */
        bool try_authenticate() noexcept;

        /**
         * @brief Expire pending authentication when its immutable deadline is reached.
         * @param now Monotonic observation time; max() also cancels pending authentication on transport loss.
         * @return True if expired (including an earlier expiry), false if authenticated or still pending.
         * Does not perform I/O; the owning I/O thread closes the transport when this returns true.
         */
        bool expire_authentication(Clock::time_point now = Clock::now()) noexcept;

        /** @brief Record a validated peer response. @param now Monotonic observation time. */
        void touch(Clock::time_point now = Clock::now()) noexcept;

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

    /** @brief Room request ownership shared by producers and its single consumer. */
    struct RoomRequest {
        std::shared_ptr<const Request> request;
        std::shared_ptr<SessionState> session;
        std::shared_ptr<Endpoint> endpoint;
        std::shared_ptr<Membership> membership;
        // Optional control-operation completion, published only by the consuming worker.
        std::shared_ptr<std::atomic<bool>> completed;
    };

    /**
     * @brief Parse a bounded JSON request and validate its operation-specific fields.
     * @param message UTF-8 JSON payload, limited to MAX_MESSAGE_BYTES.
     * @param error Cleared on success; otherwise invalid_request, message_too_large,
     * invalid_token, invalid_display_name, or resource_error. Resource error reporting is best-effort.
     * @param rejected Optional receipt metadata. A valid request ID is retained even for an unknown operation.
     * A recognized operation is retained even if field validation fails.
     * @return Immutable request on success, or null on invalid input or resource failure.
     */
    std::shared_ptr<const Request> parse_request(std::string_view message, std::string& error, Request* rejected = nullptr) noexcept;

    /** @brief Parse a canonical unsigned decimal ID. @param object JSON object. @param field String field name. @param value Parsed ID. @return True for a complete uint64 string. */
    bool read_id(const Json& object, std::string_view field, std::uint64_t& value);

    /** @brief Get the wire spelling. @param operation Request kind. @return Static operation name. */
    std::string_view operation_name(Operation operation) noexcept;

    /** @brief Get minimum authority. @param operation Requested operation. @return Required level, or null for invalid operations. */
    constexpr std::optional<RequestPermission> required_permission(Operation operation) noexcept {
        switch (operation) {
            case Operation::register_user:
            case Operation::reconnect:
                return RequestPermission::NONE;
            case Operation::logout:
            case Operation::list_rooms:
            case Operation::room_snapshot:
            case Operation::sync_events:
            case Operation::switch_room:
            case Operation::create_room:
            case Operation::join_room:
            case Operation::leave_room:
            case Operation::game_request:
                return RequestPermission::USER;
            case Operation::close_room:
            case Operation::kick_member:
                return RequestPermission::HOST;
            case Operation::force_kick:
            case Operation::force_abort:
                return RequestPermission::ADMIN;
            default:
                return std::nullopt;
        }
    }

    /** @brief Compare ordered authority. @param permission Effective server-assigned level. @param operation Requested operation. @return False for insufficient or invalid levels/operations. */
    constexpr bool permits(RequestPermission permission, Operation operation) noexcept {
        const auto required = required_permission(operation);
        return permission <= RequestPermission::ADMIN && required && permission >= *required;
    }

    /** @brief Check the phase restriction after authority checks. @param permission Effective room authority. @param operation Requested operation. @return Whether it is allowed during a match. */
    constexpr bool permits_while_running(RequestPermission permission, Operation operation) noexcept {
        return operation != Operation::kick_member && (operation != Operation::close_room || permission == RequestPermission::ADMIN);
    }

    /** @brief Check a generation immediately before work or output. @param session Identity lease. @param endpoint Transport generation. @return Whether current and not revoked. */
    bool is_current(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept;
    /** @brief Check room presence. @param session Identity. @param endpoint Bound generation. @return True while current, connected and responsive. */
    bool is_online(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept;

    /** @brief Identify admin operations routed to the selected room. @param request Validated request. @return True for cross-room management. */
    bool manages_selected_room(const Request& request);

    /** @brief Build a response JSON value with the operation and result without sending it. @param request Original request. @param error Empty on success, otherwise error code. @return JSON response. */
    Json make_response_json(const Request& request, std::string_view error = {});

    /**
     * @brief Serialize and dispatch one bounded message without waiting for transport completion.
     * @param endpoint Destination outbox; a null or sealed endpoint discards the message.
     * @param message JSON payload; serialization failure or more than MAX_MESSAGE_BYTES discards the message.
     * @param delivery Optional generation fence, binding update and close flags; message is overwritten.
     * Stale generations are discarded. Terminal notifications target the old/revoked transport only.
     */
    void send_json(const std::shared_ptr<Endpoint>& endpoint, const Json& message, Delivery delivery = {}) noexcept;

    /** @brief Encode a monotonic time for atomic publication. @param now Monotonic time. @return Milliseconds in the clock epoch. */
    std::int64_t clock_ticks(Clock::time_point now) noexcept;
} // namespace game_def
