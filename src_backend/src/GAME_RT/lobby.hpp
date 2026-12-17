#pragma once

#include "../GAME_NET/game_request.hpp"
#include "room_access.hpp"

namespace olroom {
    struct StartRequirements {
        game_logic::SeatTargets empty, offline, unready;
        /** @brief Whether all playing positions are occupied, connected and ready. */
        constexpr bool satisfied() const noexcept { return !empty.count && !offline.count && !unready.count; }
    };
    struct LobbyOptions {
        bool may_sit{}, may_spectate{}, may_prepare{}, may_configure{}, may_start{}, spectator_chat{};
    };
    /** @brief Worker-owned seating, preparation and configuration. */
    class Lobby {
    public:
        /** @brief Select the canonical standard deck. */
        Lobby();
        /** @brief Admit a spectator. Throws on allocation failure before any visible change. */
        void add(game_logic::PlayerId id);
        /** @brief Remove any occupied seat and membership. */
        void remove(game_logic::PlayerId id) noexcept;
        /** @brief Update presence. @return True on change. */
        bool set_presence(game_logic::PlayerId id, bool present) noexcept;
        /** @brief Find a member in this lobby. @return Null for a non-member. */
        const game_logic::RoomMemberSeat* member(game_logic::PlayerId id) const noexcept;
        /** @brief Read the worker-owned seating until the next mutation. */
        const auto& seats() const noexcept { return seats_; }
        /** @brief Read the current normalized configuration. */
        const auto& configuration() const noexcept { return configuration_; }
        /** @brief Read the selected immutable rules. */
        const auto& definition() const noexcept { return *selected_; }
        /** @brief First version that invalidates prior locked-card choices. */
        auto reset_version() const noexcept { return deck_reset_at_; }
        /** @brief Describe seating for the directory. */
        RoomSummary summary(bool running) const noexcept;
        /** @brief Recheck the actual endpoints before starting or advertising a start. */
        StartRequirements start_requirements(const RoomAccess& room) const noexcept;
        /** @brief Determine the operations available to a room member. */
        static LobbyOptions options(const game_logic::RoomMemberSeat& seat, game_def::RequestPermission permission, bool running, bool spectator_access, const StartRequirements& requirements) noexcept;
        /** @brief Check spectator-chat admission, including offline recipients of retained history. */
        static bool spectator_access(const game_logic::RoomMemberSeat& seat, bool running, bool granted) noexcept;
        /** @brief Apply an idle lobby change. @return Rejection or whether the room changed. */
        game_logic::CommandResult change(game_logic::PlayerId actor, game_net::Sit sit);
        game_logic::CommandResult change(game_logic::PlayerId actor, game_net::Spectate);
        game_logic::CommandResult change(game_logic::PlayerId actor, game_net::SetReady ready);
        /** @brief Apply a decoded template atomically. @param next_version Snapshot invalidating previous card choices. */
        game_logic::CommandResult configure(const game_net::ApplyTemplate& apply, game_def::Json& receipt, std::uint64_t next_version);
        /** @brief Record the successful transition into a game. */
        void started() noexcept { preparation_reset_ = false; }
        /** @brief Clear readiness once on settlement. */
        void settled(std::uint64_t next_version) noexcept;

    private:
        game_logic::RoomMemberSeat* find(game_logic::PlayerId id) noexcept;
        game_logic::RoomSeatState seats_;
        std::shared_ptr<const game_logic::GameDefinition> selected_;
        std::uint8_t preset_index_ = 0;
        game_def::Json configuration_;
        std::uint64_t deck_reset_at_ = 0;
        bool preparation_reset_ = true;
    };
} // namespace olroom
