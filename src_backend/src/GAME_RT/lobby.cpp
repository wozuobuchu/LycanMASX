#include "lobby.hpp"
#include "../GAME_NET/template_config.hpp"

#include <algorithm>
#include <utility>

namespace olroom {
    using namespace game_logic;
    static_assert(TEMPLATE_CATALOG.front().id == TemplateId::standard && TEMPLATE_CATALOG.size() <= UINT8_MAX);
    Lobby::Lobby() : selected_(game_net::default_definition()), configuration_(game_net::encode_config(*selected_)) {}
    void Lobby::add(PlayerId id) {
        seats_.members.push_back({id, {}, false, Availability::present});
    }
    const RoomMemberSeat* Lobby::member(PlayerId id) const noexcept {
        const auto it = std::ranges::find(seats_.members, id, &RoomMemberSeat::player_id);
        return it == seats_.members.end() ? nullptr : &*it;
    }
    RoomMemberSeat* Lobby::find(PlayerId id) noexcept {
        const auto it = std::ranges::find(seats_.members, id, &RoomMemberSeat::player_id);
        return it == seats_.members.end() ? nullptr : &*it;
    }
    void Lobby::remove(PlayerId id) noexcept {
        if (const auto* entry = member(id); entry && entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
        std::erase_if(seats_.members, [id](const auto& entry) { return entry.player_id == id; });
    }
    bool Lobby::set_presence(PlayerId id, bool present) noexcept {
        auto* entry = find(id);
        const auto availability = present ? Availability::present : Availability::disconnected;
        if (!entry || entry->availability == availability) return false;
        entry->availability = availability;
        return true;
    }
    RoomSummary Lobby::summary(bool running) const noexcept {
        static_assert(TEMPLATE_CATALOG.size() < RoomSummary::RUNNING_FLAG);
        const auto tag = static_cast<std::uint8_t>(preset_index_ | (running ? RoomSummary::RUNNING_FLAG : 0));
        auto free = static_cast<std::uint16_t>((1u << selected_->game_template.player_count) - 1u);
        for (const auto& [seat, id] : seats_.playing_seats)
            free &= static_cast<std::uint16_t>(~(1u << seat));
        return {static_cast<std::uint8_t>(seats_.members.size()), static_cast<std::uint8_t>(seats_.playing_seats.size()), selected_->game_template.player_count, tag, free};
    }
    StartRequirements Lobby::start_requirements(const RoomAccess& room) const noexcept {
        StartRequirements result;
        for (SeatId seat = 0; seat < selected_->game_template.player_count; ++seat)
            if (!seats_.playing_seats.contains(seat)) result.empty.seats[result.empty.count++] = seat;
        for (const auto& entry : seats_.members) {
            if (!entry.seat_id) continue;
            const auto bound = std::find_if(room.members.begin(), room.members.end(), [&](const auto& m) {
                return m.membership->session->user->user_id == entry.player_id;
            });
            if (entry.availability != Availability::present || bound == room.members.end() || !game_def::is_online(bound->membership->session, bound->endpoint))
                result.offline.seats[result.offline.count++] = *entry.seat_id;
            if (!entry.ready) result.unready.seats[result.unready.count++] = *entry.seat_id;
        }
        return result;
    }
    void Lobby::settled(std::uint64_t next_version) noexcept {
        if (!preparation_reset_) {
            for (auto& entry : seats_.members)
                entry.ready = false;
            preparation_reset_ = true;
            deck_reset_at_ = next_version;
        }
    }

    bool Lobby::spectator_access(const RoomMemberSeat& seat, bool running, bool granted) noexcept {
        return !running || !seat.seat_id || granted;
    }
    LobbyOptions Lobby::options(const RoomMemberSeat& seat, game_def::RequestPermission permission, bool running, bool granted, const StartRequirements& requirements) noexcept {
        const bool seated = !running && seat.seat_id.has_value();
        const bool host = !running && game_def::manages_lobby(permission);
        return {!running && requirements.empty.count != 0, seated, seated && seat.availability == Availability::present, host, host && requirements.satisfied(), spectator_access(seat, running, granted)};
    }
    CommandResult Lobby::change(PlayerId actor, game_net::Sit sit) {
        auto* entry = find(actor);
        if (!entry) return {CommandError::not_member, false};
        if (sit.seat >= selected_->game_template.player_count) return {CommandError::invalid_target, false};
        if (entry->seat_id == sit.seat) return {CommandError::none, false};
        if (seats_.playing_seats.contains(sit.seat)) return {CommandError::seat_occupied, false};
        // Allocate the destination before releasing the old seat, preserving state on failure.
        seats_.playing_seats.emplace(sit.seat, actor);
        if (entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
        entry->seat_id = sit.seat;
        entry->ready = false;
        return {CommandError::none, true};
    }
    CommandResult Lobby::change(PlayerId actor, game_net::Spectate) {
        auto* entry = find(actor);
        if (!entry) return {CommandError::not_member, false};
        const bool changed = entry->seat_id.has_value();
        if (entry->seat_id) seats_.playing_seats.erase(*entry->seat_id);
        entry->seat_id.reset();
        entry->ready = false;
        return {CommandError::none, changed};
    }
    CommandResult Lobby::change(PlayerId actor, game_net::SetReady preparation) {
        auto* entry = find(actor);
        if (!entry) return {CommandError::not_member, false};
        if (!entry->seat_id) return {CommandError::spectator_forbidden, false};
        if (entry->availability != Availability::present) return {CommandError::not_ready, false};
        const bool changed = entry->ready != preparation.ready;
        entry->ready = preparation.ready;
        return {CommandError::none, changed};
    }
    CommandResult Lobby::configure(const game_net::ApplyTemplate& apply, game_def::Json& receipt, std::uint64_t next_version) {
        const auto& t = apply.definition->game_template;
        auto config = game_net::encode_config(*apply.definition);
        receipt["configuration"] = config;
        if (configuration_ == config) {
            // Reapplying expires private card selections, while preserving seats and readiness.
            deck_reset_at_ = next_version;
            return {CommandError::none, true};
        }
        preset_index_ = static_cast<std::uint8_t>(game_net::preset_index(t, config));
        selected_ = apply.definition;
        configuration_.swap(config);
        deck_reset_at_ = next_version;
        for (auto& participant : seats_.members) {
            participant.ready = false;
            if (participant.seat_id && *participant.seat_id >= t.player_count) {
                seats_.playing_seats.erase(*participant.seat_id);
                participant.seat_id.reset();
            }
        }
        return {CommandError::none, true};
    }

} // namespace olroom
