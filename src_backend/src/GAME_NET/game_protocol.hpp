#pragma once
#include "../GAME_DEF/def_user.hpp"
#include "../GAME_DEF/wire.hpp"
#include "../GAME_SYNC/game_clock.hpp"
#include <array>
#include <memory>
#include <string_view>
namespace game_def {
    enum class Operation : std::uint8_t { register_user,
                                          reconnect,
                                          logout,
                                          create_room,
                                          join_room,
                                          leave_room,
                                          game_request,
                                          close_room,
                                          kick_member,
                                          force_abort,
                                          switch_room,
                                          room_snapshot,
                                          sync_events,
                                          list_rooms,
                                          invalid, // New wire operations go before this marker.
                                          SIZE };
    /** @brief Check whether a request selects or restores a membership. @param op Wire operation. @return True for an entry transaction. */
    constexpr bool is_room_entry(Operation op) noexcept {
        return op == Operation::create_room || op == Operation::join_room || op == Operation::reconnect;
    }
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

    enum class Route : std::uint8_t { control,
                                      directory,
                                      member,
                                      management,
                                      SIZE };
    struct OperationSpec {
        Operation operation;
        std::string_view key;
        RequestPermission minimum;
        Route route;
        std::array<std::string_view, 4> fields;
        std::string_view (*parse)(const Json&, Request&);
    };
    /** @brief Look up the static protocol descriptor. @param op Wire operation. @return Null for invalid values. */
    const OperationSpec* operation_spec(Operation op) noexcept;
    /** @brief Check template and start authority. @return True for a host or administrator. */
    constexpr bool manages_lobby(RequestPermission permission) noexcept {
        return permission == RequestPermission::HOST || permission == RequestPermission::ADMIN;
    }
    /** @brief Resolve temporary host authority using the worker's current host. */
    constexpr RequestPermission effective_permission(const User& user, std::uint64_t host) noexcept {
        return user.permission == RequestPermission::USER && user.user_id == host ? RequestPermission::HOST : user.permission;
    }
    /** @brief Get minimum authority. @param operation Requested operation. @return Required level, or null for invalid operations. */
    inline std::optional<RequestPermission> required_permission(Operation operation) noexcept {
        const auto* spec = operation_spec(operation);
        return spec ? std::optional{spec->minimum} : std::nullopt;
    }

    /** @brief Compare ordered authority. @param permission Effective server-assigned level. @param operation Requested operation. @return False for insufficient or invalid levels/operations. */
    inline bool permits(RequestPermission permission, Operation operation) noexcept {
        const auto required = required_permission(operation);
        return permission <= RequestPermission::ADMIN && required && permission >= *required;
    }

    /** @brief Check the phase restriction after authority checks. @param permission Effective room authority. @param operation Requested operation. @return Whether it is allowed during a match. */
    constexpr bool permits_while_running(RequestPermission permission, Operation operation) noexcept {
        return (operation != Operation::kick_member && operation != Operation::close_room) || permission == RequestPermission::ADMIN;
    }

    /** @brief Identify admin operations routed to the selected room. @param request Validated request. @return True for cross-room management. */
    bool manages_selected_room(const Request& request);

    struct ControlFields {
        std::string_view error{};
        std::optional<std::uint64_t> room_id{};
        std::optional<std::uint64_t> user_id{};
        bool lobby_authentication{};
        std::string_view token{};
    };
    /** @brief Encode a flat control receipt without allocating JSON containers. Throws before publication on failure. */
    std::string response_bytes(const Request& request, ControlFields fields = {});
    /** @brief Build a response JSON value with the operation and result without sending it. @param request Original request. @param error Empty on success, otherwise error code. @return JSON response. */
    Json make_response_json(const Request& request, std::string_view error = {});

} // namespace game_def
