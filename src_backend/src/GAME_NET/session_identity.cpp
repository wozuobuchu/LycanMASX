#include "../GAME_RT/olroom_model_roomcontext.hpp"
#include "session_service.hpp"
#include <openssl/crypto.h>
#include <openssl/rand.h>
namespace game_net {
    using namespace game_def;
    Delivery SessionService::lobby_authentication_receipt_(const Record& record, const Request& request) {
        const std::string_view token = request.operation == Operation::register_user ? std::string_view{record.token.data(), record.token.size()} : std::string_view{};
        return {.message = response_bytes(request, {.user_id = record.session->user->user_id, .lobby_authentication = true, .token = token}), .session = record.session, .finishes_entry = is_room_entry(request.operation)};
    }
    void SessionService::register_user_(const ControlRequest& command) {
        const auto& request = *command.request;
        auto fail = [&](std::string_view reason) { fail_(command, reason); };
        if (command.registration_permission != RequestPermission::USER && command.registration_permission != RequestPermission::ADMIN) {
            fail("invalid_permission");
            return;
        }
        if (request.admin && command.registration_permission != RequestPermission::ADMIN) {
            fail("local_admin_required");
            return;
        }
        if (request.display_name.empty() || request.display_name.size() > User::MAX_ACCOUNT_BYTES) {
            fail("invalid_display_name");
            return;
        }
        if (next_user_id_ > User::ID_MASK) {
            fail("identity_exhausted");
            return;
        }
        if (!request.token.empty()) {
            fail("invalid_request");
            return;
        }
        std::array<unsigned char, MAX_TOKEN_BYTES / 2> random_bytes{};
        if (RAND_bytes(random_bytes.data(), static_cast<int>(random_bytes.size())) != 1) {
            fail("resource_error");
            return;
        }
        auto user = std::make_shared<User>();
        user->user_id = next_user_id_++;
        if (request.temporary) user->user_id |= User::TEMPORARY_FLAG;
        if (request.bot) user->user_id |= User::BOT_FLAG;
        if (command.registration_permission == RequestPermission::ADMIN) user->user_id |= User::ADMIN_FLAG;
        user->avatar = request.avatar;
        user->display_name = request.display_name;
        user->permission = command.registration_permission;
        auto session = std::make_shared<SessionState>();
        session->user = std::move(user);
        session->connection_id.store(command.endpoint->connection_id, std::memory_order_relaxed);
        Record record;
        constexpr std::string_view HEX_DIGITS = "0123456789abcdef";
        for (const auto byte : random_bytes) {
            record.token.push_back(HEX_DIGITS[byte >> 4]);
            record.token.push_back(HEX_DIGITS[byte & 0x0f]);
        }
        record.session = std::move(session);
        record.endpoint = command.endpoint;
        const auto user_id = record.session->user->user_id;
        auto receipt = lobby_authentication_receipt_(record, request);
        const auto found = sessions_.emplace(user_id, std::move(record)).first;
        // Finish allocations before competing with the I/O deadline. The directory is
        // consumer-owned, so a losing provisional entry is never published to another thread.
        if (!command.endpoint->try_authenticate()) {
            sessions_.erase(found);
            return;
        }
        command.endpoint->touch(request.received_at);
        command.endpoint->room_ready.store(true, std::memory_order_relaxed);
        // The bounded registration receipt fits one frame. A closed or full mailbox terminates the transport.
        if (send_required(command.endpoint, std::move(receipt)) != Endpoint::PushResult::queued) {
            found->second.session->connection_id.store(0, std::memory_order_relaxed);
            sessions_.erase(found);
        }
    }
    void SessionService::reconnect_(const ControlRequest& command, Clock::time_point now) {
        const auto& request = *command.request;
        const auto found = sessions_.find(request.reconnect_user_id);
        if (found == sessions_.end() || request.token.size() != MAX_TOKEN_BYTES || CRYPTO_memcmp(found->second.token.data(), request.token.data(), MAX_TOKEN_BYTES) != 0 || !refresh_(found, now)) {
            fail_(command, "invalid_credentials");
            return;
        }
        auto& record = found->second;
        // A worker can finish or remove a membership during authentication. Prepare both possible replies before takeover.
        auto lobby_receipt = lobby_authentication_receipt_(record, request);
        Delivery pending_receipt{.session = record.session};
        if (record.membership) {
            pending_receipt.message = R"({"event":"authenticated","room_pending":true,"user_id":")";
            pending_receipt.message += std::to_string(record.session->user->user_id);
            pending_receipt.message += R"("})";
        }
        Delivery replaced{.message = R"({"event":"replaced"})", .close = true, .terminal = true};
        std::optional<RoomEntry> recovery;
        if (record.membership) recovery.emplace(command.request, command.endpoint, record.membership);
        if (!command.endpoint->try_authenticate()) return;
        if (record.entry && record.entry->completed()) progress_(record);
        unlink_(record);
        record.entry.reset();
        auto old_endpoint = record.endpoint;
        record.session->connection_id.store(command.endpoint->connection_id, std::memory_order_relaxed);
        record.endpoint = command.endpoint;
        record.connected = true;
        record.recovery_deadline.reset();
        if (old_endpoint && old_endpoint != command.endpoint) {
            old_endpoint->connected.store(false, std::memory_order_relaxed);
            send_required(old_endpoint, std::move(replaced));
        }
        record.endpoint->touch(request.received_at);
        if (record.membership) {
            const auto lease = record.membership->state.load(std::memory_order_relaxed);
            const auto room = record.membership->room.lock();
            if (lease == MembershipState::removed || (lease == MembershipState::joined && (!room || !olroom::RoomContext::is_open_phase(room->get_state())))) {
                record.membership->state.store(MembershipState::removed, std::memory_order_relaxed);
                record.membership.reset();
            }
        }
        if (!record.membership) {
            record.endpoint->room_ready.store(true, std::memory_order_relaxed);
            send_required(record.endpoint, std::move(lobby_receipt));
            return;
        }
        // The authentication notice is queued before this generation is eligible for worker admission.
        record.entry = std::move(recovery);
        schedule_(record);
        send_required(record.endpoint, std::move(pending_receipt));
    }
} // namespace game_net
