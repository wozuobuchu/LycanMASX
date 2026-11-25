#include "game_protocol.hpp"

#include <array>
#include <charconv>

namespace game_def {
    namespace {
        constexpr std::array<std::string_view, 15> OPERATION_NAMES{"register", "reconnect", "logout", "create_room", "join_room", "leave_room", "game_request", "close_room", "kick_member", "force_kick", "force_abort", "switch_room", "room_snapshot", "sync_events", "list_rooms"};

    } // namespace

    bool read_id(const Json& object, std::string_view field, std::uint64_t& value) {
        if (!object.contains(field) || !object[field].is_string()) return false;
        const auto& text = object[field].get_ref<const std::string&>();
        if (text.empty() || text.size() > 20 || (text.size() > 1 && text.front() == '0')) return false;
        const auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
        return parsed.ec == std::errc{} && parsed.ptr == text.data() + text.size();
    }

    std::int64_t clock_ticks(Clock::time_point now) noexcept { return std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count(); }

    bool Endpoint::try_authenticate() noexcept {
        if (!connected.load(std::memory_order_relaxed) || expire_authentication()) return false;
        auto expected = AuthenticationState::pending;
        return authentication_state.compare_exchange_strong(expected, AuthenticationState::authenticated, std::memory_order_relaxed);
    }

    bool Endpoint::expire_authentication(Clock::time_point now) noexcept {
        if (now >= authentication_deadline) {
            auto expected = AuthenticationState::pending;
            if (authentication_state.compare_exchange_strong(expected, AuthenticationState::expired, std::memory_order_relaxed)) return true;
            return expected == AuthenticationState::expired;
        }
        return authentication_state.load(std::memory_order_relaxed) == AuthenticationState::expired;
    }

    void Endpoint::touch(Clock::time_point now) noexcept {
        const auto ticks = clock_ticks(now);
        auto observed = last_response.load(std::memory_order_relaxed);
        // I/O and worker validation can finish in either order. Publish a monotonic maximum;
        // no other data is synchronized through this scalar, and no node reclamation is involved.
        while (observed < ticks && !last_response.compare_exchange_weak(observed, ticks, std::memory_order_relaxed)) {
        }
    }

    std::string_view operation_name(Operation operation) noexcept {
        const auto index = static_cast<std::size_t>(operation);
        return index < OPERATION_NAMES.size() ? OPERATION_NAMES[index] : "invalid";
    }

    bool is_current(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept {
        return session && session->user && endpoint && endpoint->connection_id != 0 && session->connection_id.load(std::memory_order_relaxed) == endpoint->connection_id;
    }

    bool is_online(const std::shared_ptr<SessionState>& session, const std::shared_ptr<Endpoint>& endpoint) noexcept {
        return is_current(session, endpoint) && endpoint->connected.load(std::memory_order_relaxed) &&
               !endpoint->heartbeat_expired.load(std::memory_order_relaxed);
    }

    std::shared_ptr<const Request> parse_request(std::string_view message, std::string& error, Request* rejected) noexcept {
        try {
            if (rejected) rejected->request_id.reset();
            // Keep a default failure code for malformed fields and reject oversized input before parsing.
            error = "invalid_request";
            if (message.size() > MAX_MESSAGE_BYTES) {
                error = "message_too_large";
                return {};
            }
            // Malformed JSON yields a discarded value; allocation failures reach the outer catch.
            const auto object = Json::parse(message, nullptr, false);
            if (!object.is_object()) return {};
            // Resolve the wire operation before validating its fields.
            auto request = std::make_shared<Request>();
            std::uint64_t id{};
            const bool has_id = object.contains("request_id");
            const bool valid_id = has_id && read_id(object, "request_id", id);
            if (valid_id) request->request_id = id;
            if (rejected) rejected->request_id = request->request_id;
            if (!object.contains("op") || !object["op"].is_string()) return {};
            for (std::size_t index = 0; index < OPERATION_NAMES.size(); ++index)
                if (object["op"].get_ref<const std::string&>() == OPERATION_NAMES[index]) request->operation = static_cast<Operation>(index);
            if (request->operation == Operation::invalid) return {};
            // Preserve the operation so later validation errors identify the rejected command.
            if (rejected) rejected->operation = request->operation;
            if (has_id && !valid_id) return {};
            // Allow only common fields and fields defined for this operation.
            // Required fields and their values are checked after this top-level allowlist.
            for (const auto& [key, value] : object.items()) {
                (void)value; // Only field names matter in this pass.
                if (key == "op" || key == "request_id") continue;
                const auto op = request->operation;
                if (key == "token" && op == Operation::reconnect) continue;
                if (key == "user_id" && op == Operation::reconnect) continue;
                if (op == Operation::register_user && (key == "display_name" || key == "bot" || key == "admin" || key == "avatar")) continue;
                if (key == "room_id" && op == Operation::switch_room) continue;
                if (key == "target_id" && (op == Operation::kick_member || op == Operation::force_kick)) continue;
                if (key == "data" && (op == Operation::game_request || op == Operation::sync_events)) continue;
                // An unknown or misplaced field invalidates the entire request.
                return {};
            }
            // Validate token shape here; identity and permission checks belong to the session service.
            if (request->operation == Operation::reconnect) {
                if (!object.contains("token") || !object["token"].is_string()) return {};
                const auto& token = object["token"].get_ref<const std::string&>();
                if (token.size() != MAX_TOKEN_BYTES || token.find_first_not_of("0123456789abcdef") != std::string::npos) {
                    error = "invalid_token";
                    return {};
                }
                request->token.assign(token.data(), token.size());
            }
            if (request->operation == Operation::register_user) {
                // Keep only validated fields and enforce the display-name byte limit.
                if (!object.contains("display_name") || !object["display_name"].is_string()) return {};
                const auto& name = object["display_name"].get_ref<const std::string&>();
                if (name.empty() || name.size() > User::MAX_ACCOUNT_BYTES) {
                    error = "invalid_display_name";
                    return {};
                }
                if ((object.contains("admin") && !object["admin"].is_boolean()) || (object.contains("bot") && !object["bot"].is_boolean())) return {};
                request->admin = object.value("admin", false);
                request->bot = object.value("bot", false);
                if (object.contains("avatar")) {
                    const auto& avatar = object["avatar"];
                    if (!avatar.is_number_integer() || avatar < 0 || avatar > 255) return {};
                    request->avatar = avatar.get<std::uint8_t>();
                }
                request->display_name.assign(name.data(), name.size());
            }
            // IDs must be decimal strings without leading zeros and fit in uint64.
            if (request->operation == Operation::reconnect && !read_id(object, "user_id", request->reconnect_user_id)) return {};
            if (request->operation == Operation::switch_room && !read_id(object, "room_id", request->lookup_room_id)) return {};
            if ((request->operation == Operation::kick_member || request->operation == Operation::force_kick) && !read_id(object, "target_id", request->target_id)) return {};
            // Require a payload but leave its JSON structure to the game-specific handler.
            if (request->operation == Operation::game_request || request->operation == Operation::sync_events) {
                if (!object.contains("data")) return {};
                request->data = object["data"];
            }
            error.clear();
            return request;
        } catch (...) {
            // Preserve noexcept even if assigning the resource failure code also throws.
            try {
                error = "resource_error";
            } catch (...) {
            }
            return {};
        }
    }

    bool manages_selected_room(const Request& request) {
        if (request.operation == Operation::game_request) {
            const auto action = request.data.find("action");
            return action != request.data.end() && (*action == "start" || *action == "set_template" || *action == "get_template" || *action == "template_catalog");
        }
        return request.operation == Operation::close_room || request.operation == Operation::kick_member ||
               request.operation == Operation::force_kick || request.operation == Operation::force_abort;
    }

    Json make_response_json(const Request& request, std::string_view error) {
        Json result{{"ok", error.empty()}};
        if (request.operation != Operation::invalid) result["op"] = operation_name(request.operation);
        if (request.request_id) result["request_id"] = std::to_string(*request.request_id);
        if (!error.empty()) result["error"] = error;
        return result;
    }

    WireText OutputCursor::next() {
        const auto& message = *frames->at(index);
        const bool paged = message.bytes > MAX_MESSAGE_BYTES;
        if (!paged && message.parts.size() == 1 && message.parts.front().text->size() == message.bytes) {
            ++index;
            return message.parts.front().text;
        }
        // JSON source has already escaped control bytes. Re-escaping doubles size at most.
        constexpr std::size_t FRAGMENT_BYTES = 3800;
        const auto limit = paged ? FRAGMENT_BYTES : message.bytes;
        std::string fragment;
        fragment.reserve(limit);
        while (part < message.parts.size() && fragment.size() < limit) {
            const auto& slice = message.parts[part];
            auto end = std::min(slice.length, offset + limit - fragment.size());
            const bool partial = end != slice.length;
            while (end < slice.length && (static_cast<unsigned char>((*slice.text)[end]) & 0xc0) == 0x80)
                --end;
            fragment.append(*slice.text, offset, end - offset);
            offset = end;
            if (partial) break;
            ++part;
            offset = 0;
        }
        const bool last = part == message.parts.size();
        if (paged) {
            auto header = message.header;
            header["index"] = page++;
            header["last"] = last;
            header["fragment"] = std::move(fragment);
            fragment = header.dump();
        }
        if (last) {
            ++index;
            part = offset = page = 0;
        }
        if (fragment.size() > MAX_MESSAGE_BYTES) throw std::length_error("page exceeds wire limit");
        return std::make_shared<const std::string>(std::move(fragment));
    }

    Endpoint::PushResult Endpoint::admit(Delivery& delivery) noexcept {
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
                return outbox_closed_.exchange(true, std::memory_order_relaxed) ? PushResult::closed : PushResult::full;
        } while (!budget_->reserved.compare_exchange_weak(used, used + reservation, std::memory_order_relaxed));
        delivery.credit = ByteReservation(budget_, reservation);
        auto peak = peak_pending_.load(std::memory_order_relaxed);
        while (peak < total && !peak_pending_.compare_exchange_weak(peak, total, std::memory_order_relaxed)) {
        }
        return PushResult::queued;
    }
    void Endpoint::publish_latest(LatestDelivery& slot, Delivery delivery) {
        auto next = std::make_unique<Delivery>(std::move(delivery));
        slot.write({});
        if (admit(*next) == PushResult::queued) slot.write(std::move(next));
    }
    Endpoint::PushResult Endpoint::try_push_delivery(Delivery delivery) noexcept {
        auto writers = publishers_.load(std::memory_order_relaxed);
        do {
            if ((writers & FINAL_DRAIN) || outbox_closed()) return PushResult::closed;
        } while (!publishers_.compare_exchange_weak(writers, writers + 1, std::memory_order_relaxed));
        auto result = admit(delivery);
        if (result == PushResult::queued && !outbox_.bounded_push(std::move(delivery)))
            result = outbox_closed_.exchange(true, std::memory_order_relaxed) ? PushResult::closed : PushResult::full;
        if (publishers_.fetch_sub(1, std::memory_order_acq_rel) == FINAL_DRAIN + 1) drain_outbox();
        return result;
    }

    bool Endpoint::try_pop_delivery(Delivery& delivery) noexcept {
        return !outbox_closed() && outbox_.pop(delivery) && !outbox_closed();
    }

    void Endpoint::close_outbox() noexcept {
        outbox_closed_.store(true, std::memory_order_relaxed);
        // No more consumer reads follow sealing. Acquire/release orders the final
        // drain after every admitted publisher has linked its node, without waiting.
        if (publishers_.fetch_or(FINAL_DRAIN, std::memory_order_acq_rel) == 0) drain_outbox();
    }
    void Endpoint::drain_outbox() noexcept {
        Delivery discard;
        for (std::size_t count = 0; count < DELIVERY_CAPACITY && outbox_.pop(discard); ++count) {
        }
    }

    void send_json(const std::shared_ptr<Endpoint>& endpoint, const Json& message, Delivery delivery) noexcept {
        if (!endpoint || endpoint->outbox_closed()) return;
        try {
            if (!delivery.terminal && delivery.session && !is_current(delivery.session, endpoint)) return;
            delivery.message = message.dump();
            endpoint->try_push_delivery(std::move(delivery));
        } catch (...) {
            // Committed operations are not rolled back when output allocation or transport fails.
        }
    }
} // namespace game_def
