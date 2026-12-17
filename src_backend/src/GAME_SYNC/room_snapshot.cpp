#include "room_snapshot.hpp"
#include "projection.hpp"
namespace game_sync {
    using namespace game_logic;
    using game_def::Json;
    namespace {
        auto positions(const SeatTargets& list) { return std::vector<SeatId>(list.seats.begin(), list.seats.begin() + list.count); }
    } // namespace
    Json RoomSnapshot::shared() const {
        const bool running = game && game->status() == GameStatus::running;

        const auto& definition = lobby.definition();
        std::vector<SeatId> free;
        for (SeatId seat = 0; seat < definition.game_template.player_count; ++seat)
            if (!lobby.seats().playing_seats.contains(seat)) free.push_back(seat);
        const auto sample = lobby.summary(running);
        const auto preset = sample.preset_index();
        const Json key = preset < TEMPLATE_CATALOG.size() ? Json(TEMPLATE_CATALOG[preset].key) : Json(nullptr);
        Json out{{"room_id", std::to_string(room.room_id)}, {"preset_key", key}, {"join_state", Projection::join_state(sample, MAX_PLAYERS)}, {"player_count", definition.game_template.player_count}, {"running", running}, {"capacity", MAX_PLAYERS}, {"member_count", lobby.seats().members.size()}, {"free_seats", std::move(free)}};
        out["configuration"] = lobby.configuration();
        out["host_id"] = std::to_string(room.host_id);
        out["room_state"] = running ? "running" : "idle";
        out["current_game"] = nullptr;
        out["last_result"] = nullptr;
        if (!running) {
            out["start_requirements"] = {{"satisfied", start.satisfied()}, {"empty_seats", positions(start.empty)}, {"offline_seats", positions(start.offline)}, {"unready_seats", positions(start.unready)}};
        }
        auto& members = out["members"] = Json::array();
        for (const auto& m : room.members) {
            const auto& user = *m.membership->session->user;
            const auto* it = lobby.member(user.user_id);
            if (!it) continue;
            const bool online = !running && it->seat_id ? !start.offline.contains(*it->seat_id) : it->availability == Availability::present;
            members.push_back({{"user_id", std::to_string(it->player_id)}, {"name", std::string(user.display_name.data(), user.display_name.size())}, {"seat", it->seat_id}, {"ready", it->ready}, {"online", online}});
            if (user.avatar) members.back()["avatar"] = *user.avatar;
        }
        if (game) {
            auto match = Projection::room(*game);
            match["configuration"] = feed.dealt_configuration;
            for (auto& participant : match.at("participants"))
                participant.update(feed.dealt_roster.at(participant.at("seat").get<SeatId>()));
            out[running ? "current_game" : "last_result"] = std::move(match);
        }
        return out;
    }
    Json RoomSnapshot::personal(const game_def::User& user, Reader& reader) const {
        const auto id = user.user_id;
        const auto* it = lobby.member(id);
        const bool running = game && game->status() == GameStatus::running;
        const auto permission = game_def::effective_permission(user, room.host_id);
        const auto options = olroom::Lobby::options(*it, permission, running, reader.spectator_history_granted, start);
        Json out{{"user_id", std::to_string(id)}, {"seat", it->seat_id}, {"private_stream_id", std::to_string(reader.stream_id)}, {"current_game", nullptr}, {"last_result", nullptr}, {"actions", Json::array()}, {"chat", Json::object()}};
        if (const auto& apply = reader.last_template_request)
            out["last_template_request"] = {{"connection_id", std::to_string(apply->connection_id)}, {"request_id", std::to_string(apply->request_id)}};
        auto& actions = out["actions"];
        if (options.spectator_chat) {
            actions.push_back({{"action", "spectator_chat"}});
            out["chat"]["spectator"] = "write";
        }
        if (running) out["chat"]["game"] = "read";
        auto& operations = out["room_operations"] = Json::array();
        for (const auto op : {game_def::Operation::leave_room, game_def::Operation::close_room, game_def::Operation::kick_member, game_def::Operation::force_abort}) {
            if (!game_def::permits(permission, op) || (running && !game_def::permits_while_running(permission, op))) continue;
            Json item{{"op", game_def::operation_name(op)}};
            if (op == game_def::Operation::kick_member) {
                auto& targets = item["target_ids"] = Json::array();
                for (const auto& member : lobby.seats().members)
                    targets.push_back(std::to_string(member.player_id));
            }
            operations.push_back(std::move(item));
        }
        if (options.may_sit) actions.push_back({{"action", "sit"}, {"seats", positions(start.empty)}});
        if (options.may_spectate) actions.push_back({{"action", "spectate"}});
        if (options.may_prepare) actions.push_back({{"action", it->ready ? "unready" : "ready"}});
        if (options.may_configure) actions.push_back({{"action", "set_template"}});
        if (options.may_start) actions.push_back({{"action", "start"}});
        if (game && reader.match_seat) {
            auto& match = out[running ? "current_game" : "last_result"];
            match = {{"seat", *reader.match_seat}, {"game_id", std::to_string(game->identity())}, {"last_sequence", nullptr}, {"actions", Json::array()}, {"chat", Json::object()}};
            Projection::player(*game, *reader.match_seat, match, &reader.knowledge);
            for (auto& action : match.at("actions"))
                actions.push_back(std::move(action));
            out["chat"].update(match.at("chat"));
            match.erase("actions");
            match.erase("chat");
        }
        return out;
    }
} // namespace game_sync
