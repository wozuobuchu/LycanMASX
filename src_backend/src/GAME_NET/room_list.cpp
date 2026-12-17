#include "../GAME_RT/olroom.hpp"
#include "../GAME_SYNC/projection.hpp"
#include "game_server.hpp"
namespace game_net {
    using namespace game_def;
    game_def::Json room_list_response(std::span<const olroom::RoomHandle> rooms, std::optional<std::uint64_t> request_id, std::string_view display_name) {
        using game_def::Json;
        // Include the trailing comma for each value and quotes for built-in keys.
        constexpr auto max_key_bytes = [] {
            std::size_t length = 5; // null,
            for (const auto& preset : game_logic::TEMPLATE_CATALOG)
                length = std::max(length, preset.key.size() + 3);
            return length;
        }();
        // A control byte in the display name can expand to a six-byte JSON escape.
        constexpr auto MAX_NAME_FIELD_BYTES = sizeof(R"(,"display_name":"")") + 6 * User::MAX_ACCOUNT_BYTES;
        static_assert(320 + MAX_NAME_FIELD_BYTES + (23 + 4 * 3 + max_key_bytes + 6 + 16 + 6) * olroom::GameThreadMachine::CNT_THREADS * olroom::GameThreadMachine::CNT_MAXROOM_PERWT <= MAX_MESSAGE_BYTES);
        Request request;
        request.operation = Operation::list_rooms;
        request.request_id = request_id;
        auto result = make_response_json(request);
        result["display_name"] = display_name;
        result["capacity"] = olroom::RoomContext::MAX_PLAYERS;
        auto& masks = result["free_seat_masks"] = Json::array();
        auto& ids = result["room_ids"] = Json::array();
        auto& members = result["member_counts"] = Json::array();
        auto& seated = result["seated_counts"] = Json::array();
        auto& spectators = result["spectator_counts"] = Json::array();
        auto& players = result["player_counts"] = Json::array();
        auto& running = result["running"] = Json::array();
        auto& keys = result["preset_keys"] = Json::array();
        auto& states = result["join_states"] = Json::array();
        for (const auto& entry : rooms) {
            const auto room = entry.room.lock();
            if (!room || !olroom::RoomContext::is_open_phase(room->get_state())) continue;
            const auto& summary = entry.summary;
            masks.push_back(summary.free_seat_mask);
            ids.push_back(std::to_string(entry.room_id));
            members.push_back(summary.member_count);
            seated.push_back(summary.seated_count);
            spectators.push_back(summary.member_count - summary.seated_count);
            players.push_back(summary.player_count);
            const auto index = summary.preset_index();
            const bool builtin = index < game_logic::TEMPLATE_CATALOG.size();
            keys.push_back(builtin ? Json(game_logic::TEMPLATE_CATALOG[index].key) : Json(nullptr));
            running.push_back(summary.running());
            states.push_back(game_sync::Projection::join_state(summary, olroom::RoomContext::MAX_PLAYERS));
        }
        return result;
    }

} // namespace game_net
