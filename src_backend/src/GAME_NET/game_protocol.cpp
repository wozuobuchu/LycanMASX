#include "game_protocol.hpp"
#include "../GAME_DEF/enum_key_index.hpp"

#include <array>
#include <charconv>

namespace game_def {
    namespace {
        constexpr std::string_view INVALID = "invalid_request";
        std::string_view empty(const Json&, Request&) { return {}; }
        std::string_view registration(const Json& object, Request& request) {
            const auto name = object.find("display_name");
            if (name == object.end() || !name->is_string()) return INVALID;
            const auto& text = name->get_ref<const std::string&>();
            if (text.empty() || text.size() > User::MAX_ACCOUNT_BYTES) return "invalid_display_name";
            if ((object.contains("admin") && !object["admin"].is_boolean()) || (object.contains("bot") && !object["bot"].is_boolean())) return INVALID;
            request.admin = object.value("admin", false);
            request.bot = object.value("bot", false);
            if (const auto avatar = object.find("avatar"); avatar != object.end()) {
                if (!avatar->is_number_integer() || *avatar < 0 || *avatar > 255) return INVALID;
                request.avatar = avatar->get<std::uint8_t>();
            }
            request.display_name.assign(text.data(), text.size());
            return {};
        }
        std::string_view reconnect(const Json& object, Request& request) {
            const auto value = object.find("token");
            if (value == object.end() || !value->is_string()) return INVALID;
            const auto& token = value->get_ref<const std::string&>();
            if (token.size() != MAX_TOKEN_BYTES || token.find_first_not_of("0123456789abcdef") != std::string::npos) return "invalid_token";
            request.token.assign(token.data(), token.size());
            if (!read_id(object, "user_id", request.reconnect_user_id)) return INVALID;
            return {};
        }
        std::string_view select_room(const Json& object, Request& request) {
            return read_id(object, "room_id", request.lookup_room_id) ? std::string_view{} : INVALID;
        }
        std::string_view kick(const Json& object, Request& request) {
            return read_id(object, "target_id", request.target_id) ? std::string_view{} : INVALID;
        }
        std::string_view payload(const Json& object, Request& request) {
            if (!object.contains("data")) return INVALID;
            request.data = object["data"];
            return {};
        }

        constexpr auto OPERATIONS = std::to_array<OperationSpec>({
            {Operation::register_user, "register", RequestPermission::NONE, Route::control, {"display_name", "bot", "admin", "avatar"}, registration},
            {Operation::reconnect, "reconnect", RequestPermission::NONE, Route::control, {"token", "user_id"}, reconnect},
            {Operation::logout, "logout", RequestPermission::USER, Route::control, {}, empty},
            {Operation::create_room, "create_room", RequestPermission::USER, Route::control, {}, empty},
            {Operation::join_room, "join_room", RequestPermission::USER, Route::control, {}, empty},
            {Operation::leave_room, "leave_room", RequestPermission::USER, Route::member, {}, empty},
            {Operation::game_request, "game_request", RequestPermission::USER, Route::member, {"data"}, payload},
            {Operation::close_room, "close_room", RequestPermission::HOST, Route::management, {}, empty},
            {Operation::kick_member, "kick_member", RequestPermission::HOST, Route::management, {"target_id"}, kick},
            {Operation::force_abort, "force_abort", RequestPermission::ADMIN, Route::management, {}, empty},
            {Operation::switch_room, "switch_room", RequestPermission::USER, Route::directory, {"room_id"}, select_room},
            {Operation::room_snapshot, "room_snapshot", RequestPermission::USER, Route::member, {}, empty},
            {Operation::sync_events, "sync_events", RequestPermission::USER, Route::member, {"data"}, payload},
            {Operation::list_rooms, "list_rooms", RequestPermission::USER, Route::directory, {}, empty},
        });
        static_assert(OPERATIONS.size() + 1 == static_cast<std::size_t>(Operation::SIZE));
        static_assert(OPERATIONS.size() == static_cast<std::size_t>(Operation::invalid));
        static_assert([] {
            for (std::size_t i = 0; i < OPERATIONS.size(); ++i)
                if (static_cast<std::size_t>(OPERATIONS[i].operation) != i || !OPERATIONS[i].parse) return false;
            return true;
        }());
        constexpr EnumKeyIndex OPERATION_IDS{Operation::register_user, OPERATIONS, &OperationSpec::key};
    } // namespace

    const OperationSpec* operation_spec(Operation op) noexcept {
        const auto i = static_cast<std::size_t>(op);
        return i < OPERATIONS.size() ? &OPERATIONS[i] : nullptr;
    }

    bool read_id(const Json& object, std::string_view field, std::uint64_t& value) {
        if (!object.contains(field) || !object[field].is_string()) return false;
        const auto& text = object[field].get_ref<const std::string&>();
        if (text.empty() || text.size() > 20 || (text.size() > 1 && text.front() == '0')) return false;
        const auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
        return parsed.ec == std::errc{} && parsed.ptr == text.data() + text.size();
    }

    std::string_view operation_name(Operation operation) noexcept {
        const auto* spec = operation_spec(operation);
        return spec ? spec->key : "invalid";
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
            request->operation = OPERATION_IDS.find(object["op"].get_ref<const std::string&>()).value_or(Operation::invalid);
            if (request->operation == Operation::invalid) return {};
            // Preserve the operation so later validation errors identify the rejected command.
            if (rejected) rejected->operation = request->operation;
            if (has_id && !valid_id) return {};
            const auto& spec = *operation_spec(request->operation);
            for (const auto& [key, value] : object.items()) {
                if (key == "op" || key == "request_id") continue;
                if (key.empty() || std::ranges::find(spec.fields, key) == spec.fields.end()) return {};
            }
            if (const auto problem = spec.parse(object, *request); !problem.empty()) {
                error = problem;
                return {};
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

    std::string response_bytes(const Request& request, ControlFields fields) {
        // Destroying a structured JSON value can allocate. Keep critical control replies flat, even on a failed transport.
        std::string wire;
        wire.reserve(192);
        wire += fields.error.empty() ? R"({"ok":true)" : R"({"ok":false)";
        if (request.operation < Operation::invalid) {
            wire += R"(,"op":")";
            wire += operation_name(request.operation);
            wire += '"';
        }
        const auto id = [&](std::string_view name, std::uint64_t number) {
            wire += ",\"";
            wire += name;
            wire += "\":\"";
            wire += std::to_string(number);
            wire += '"';
        };
        if (request.request_id) id("request_id", *request.request_id);
        if (fields.room_id) id("room_id", *fields.room_id);
        if (fields.user_id) id("user_id", *fields.user_id);
        if (fields.lobby_authentication) wire += R"(,"room_pending":false)";
        if (!fields.token.empty()) {
            wire += R"(,"token":)";
            wire += Json(fields.token).dump();
        }
        if (!fields.error.empty()) {
            wire += R"(,"error":)";
            wire += Json(fields.error).dump();
        }
        wire += '}';
        return wire;
    }

    Json make_response_json(const Request& request, std::string_view error) {
        Json result{{"ok", error.empty()}};
        if (request.operation < Operation::invalid) result["op"] = operation_name(request.operation);
        if (request.request_id) result["request_id"] = std::to_string(*request.request_id);
        if (!error.empty()) result["error"] = error;
        return result;
    }

} // namespace game_def
