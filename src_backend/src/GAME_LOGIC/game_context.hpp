#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <span>

#include "../GAME_SYNC/room_feed.hpp"
#include "game.hpp"

namespace game_def {
    enum class RequestPermission : std::uint8_t;
    struct RoomRequest;
} // namespace game_def

namespace olroom {
    class RoomContext;
    struct RoomSummary;

    /** @brief Request a zero-based playing position. */
    struct Sit {
        game_logic::SeatId seat{};
    };
    /** @brief Leave the playing seats while retaining room membership. */
    struct Spectate {};
    /** @brief Set or cancel preparation for the next match. */
    struct SetReady {
        bool ready = false;
    };
    /** @brief Start after all seats satisfy the selected template's conditions. */
    struct Start {
        std::optional<game_logic::RoleId> locked_role;
    };
    using LobbyAction = std::variant<Sit, Spectate, SetReady, Start>;

    /** @brief Per-room gameplay adapter, called only by the room's owner worker. */
    class GameContext {
    public:
        /** @brief Bind lifecycle publication to the owning room. @param room Stable owner that outlives this adapter. */
        explicit GameContext(RoomContext& room);
        // A bound adapter and its match must never migrate to a different room or worker.
        GameContext(const GameContext&) = delete;
        GameContext& operator=(const GameContext&) = delete;
        GameContext(GameContext&&) = delete;
        GameContext& operator=(GameContext&&) = delete;
        /** @brief Initialize shared gameplay definitions before worker startup. @return True on success; initialization failure is cached. */
        static bool initialize() noexcept;
        /** @brief Admit a spectator after room authentication. @param player_id Trusted identity. @return None on success, room_full or resource_error on failure. */
        game_logic::CommandResult add_member(game_logic::PlayerId player_id) noexcept;
        /** @brief Remove memberships and notify the match in one batch. @param players Removed identities. @param now Observation time. */
        void remove_members(std::span<const game_logic::PlayerId> players, game_logic::TimePoint now) noexcept;
        /** @brief Report transport availability without revoking membership. @param player_id Identity. @param present Whether its current endpoint is connected. */
        void set_presence(game_logic::PlayerId player_id, bool present) noexcept;
        /**
         * @brief Parse an authorized room request and forward accepted chat; the room sends command receipts.
         * @param room_id Authoritative destination room, including cross-room administrator requests.
         * @param permission Effective room authority after host resolution and permission checks.
         * @param request Shared immutable request whose session and membership authority were validated.
         * @param receipt Receives room query data or field-level validation details.
         * @return Actual business outcome; a receipt must not imply an unexecuted action succeeded.
         */
        game_logic::CommandResult process_request(std::uint64_t room_id, game_def::RequestPermission permission, std::shared_ptr<const game_def::RoomRequest> request, game_def::Json& receipt) noexcept;
        /** @brief Advance due phases and reset preparation after completion. @param now Server time. */
        void advance_time(game_logic::TimePoint now) noexcept;
        /** @brief Abort and publish the room phase idempotently. @param reason Administrator, room closure or resource failure. @return False if room closure has won. */
        bool abort(game_logic::EndReason reason) noexcept;
        /** @brief Query whether the room has an active match. @return True only while running. */
        bool running() const noexcept { return game_ && game_->status() == game_logic::GameStatus::running; }
        /** @brief Read receipt identifiers on the owner thread. @return Match/window pair, or null before the first match. */
        std::optional<std::pair<game_logic::GameId, game_logic::WindowId>> identifiers() const noexcept {
            if (!game_) return {};
            return std::pair{game_->identity(), game_->window()};
        }

    private:
        friend class RoomContext;
        /** @brief Apply a lobby action. @param actor Trusted identity. @param permission Effective room authority. @param action Requested change. @param now Server time. @return Business outcome. */
        game_logic::CommandResult process_lobby(game_logic::PlayerId actor, game_def::RequestPermission permission, const LobbyAction& action, game_logic::TimePoint now) noexcept;
        /** @brief Apply a game action after current membership checks. @param command Trusted actor/time and parsed intent. @return Business outcome. */
        game_logic::CommandResult process_command(const game_logic::PlayerCommand& command) noexcept;
        bool can_use_spectator_chat(const game_logic::RoomMemberSeat& member) const;
        /** @brief Accept spectator text, or room-wide idle text. @param actor Current room member identity. @param text Bounded UTF-8 content. @return Authorized delivery value or an error, without changing gameplay. */
        game_logic::ChatResult process_spectator_chat(game_logic::PlayerId actor, std::string_view text) noexcept;
        /** @brief Accept public turn speech or private night-team text. @param command Trusted identity/time and parsed chat fields. @return Authorized delivery value, or an error; shares the participant game sequence. */
        game_logic::ChatResult process_game_chat(const game_logic::GameChatCommand& command) noexcept;

        game_sync::RoomFeed feed_;
        void notify(std::string_view event, game_logic::PlayerId player) noexcept;
        void publish(game_logic::TimePoint now) noexcept;
        void collect_events();
        void begin_log();
        void resume_reader(game_logic::PlayerId id);
        std::string_view request_view(game_logic::PlayerId id, std::uint64_t generation, const game_def::Request& request, game_def::Json& receipt);
        game_def::Json preview() const;
        struct StartRequirements {
            game_logic::SeatTargets empty, offline, unready;
            constexpr bool satisfied() const noexcept { return !empty.count && !offline.count && !unready.count; }
        };
        static bool manages(game_def::RequestPermission permission) noexcept;
        RoomSummary summary() const noexcept;
        StartRequirements start_requirements() const noexcept;
        game_def::Json public_snapshot(const StartRequirements& start) const;
        game_def::Json private_snapshot(game_logic::PlayerId id, const StartRequirements& start);
        // Non-owning back-reference: RoomContext embeds this nonmovable adapter and owns the
        // atomic phase before constructing it. Only the owning worker follows this pointer.
        RoomContext& room_;
        std::shared_ptr<const game_logic::GameDefinition> selected_;
        std::uint8_t preset_index_ = 0;
        game_def::Json configuration_;
        // First ordinary snapshot after the last apply or settlement, including identical reapplications.
        std::uint64_t deck_reset_at_ = 0;
        game_logic::CommandResult configure(const game_def::Json& data, game_def::Json& receipt);
        game_logic::RoomSeatState seats_;
        std::shared_ptr<game_logic::Game> game_;
        bool preparation_reset_ = true;
        game_def::Json dealt_configuration_;
        game_def::Json dealt_roster_;
        void reset_preparation() noexcept;
        bool publish_game_phase() noexcept;
        game_logic::CommandResult execute_request(std::uint64_t room_id, game_def::RequestPermission permission, std::shared_ptr<const game_def::RoomRequest> request, game_def::Json& receipt) noexcept;
        game_logic::RoomMemberSeat* member(game_logic::PlayerId player_id) noexcept;
        void deliver_idle_chat(const game_logic::ChatMessage& message);
        game_sync::PendingNotice& prepare_notice();
        void stage_chat(game_sync::PendingNotice& notice, game_logic::ChatMessage message);
        game_def::Json chat_payload(const game_logic::ChatMessage& message) const;
    };
} // namespace olroom
