#pragma once
#include "../GAME_SYNC/room_feed.hpp"
#include "lobby.hpp"
namespace olroom {
    /** @brief Per-room gameplay adapter, called only by the room's owner worker. */
    class GameContext {
    public:
        /** @brief Bind lifecycle publication to the owning room. @param room Stable owner that outlives this adapter. */
        explicit GameContext(RoomAccess room);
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
         * @param permission Effective room authority after host resolution and permission checks.
         * @param request Shared immutable request whose session and membership authority were validated.
         * @param receipt Receives room query data or field-level validation details.
         * @return Actual business outcome; a receipt must not imply an unexecuted action succeeded.
         */
        game_logic::CommandResult process_request(game_def::RequestPermission permission, const game_def::RoomRequest& request, game_def::Json& receipt) noexcept;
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

        /** @brief Queue a committed membership notification. */
        void notify(std::string_view event, game_logic::PlayerId player) noexcept;
        /** @brief Force the next snapshot pair on reconnect. */
        void resume_reader(game_logic::PlayerId id) { feed_.readers.at(id).full = true; }
        /** @brief Queue an explicit recovery or snapshot. @return Empty on acceptance or a protocol error. */
        std::string_view request_view(game_logic::PlayerId id, std::uint64_t generation, const game_def::Request& request, game_def::Json& receipt);
        /** @brief Read a compact, coherent directory sample on the room worker. */
        RoomSummary summary() const noexcept { return lobby_.summary(running()); }

    private:
        struct Dispatch;
        game_logic::CommandResult start_match(game_logic::PlayerId actor, game_def::RequestPermission permission, const game_net::Start& start);
        game_logic::CommandResult process_command(const game_logic::PlayerCommand& command) noexcept;
        bool publish_game_phase() noexcept;
        void collect() noexcept;
        bool can_use_spectator_chat(const game_logic::RoomMemberSeat& member) const;
        /** @brief Accept spectator text, or room-wide idle text. @param actor Current room member identity. @param text Bounded UTF-8 content. @return Authorized delivery value or an error, without changing gameplay. */
        game_logic::ChatResult process_spectator_chat(game_logic::PlayerId actor, std::string_view text) noexcept;
        /** @brief Accept public turn speech or private night-team text. @param command Trusted identity/time and parsed chat fields. @return Authorized delivery value, or an error; shares the participant game sequence. */
        game_logic::ChatResult process_game_chat(const game_logic::GameChatCommand& command) noexcept;

        RoomAccess room_;
        Lobby lobby_;
        std::shared_ptr<game_logic::Game> game_;
        game_sync::RoomFeed feed_;
    };
} // namespace olroom
