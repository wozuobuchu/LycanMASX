#pragma once
#include "../GAME_RT/olroom_class.hpp"
#include "room_request.hpp"
namespace game_net {
    /** @brief One lifecycle-loop transaction. Publication transfers sole reply ownership to the room worker. */
    class RoomEntry {
        enum class Phase : std::uint8_t { waiting_room,
                                          waiting_capacity,
                                          waiting_worker };
        Phase phase_ = Phase::waiting_room;
        std::shared_ptr<const game_def::RoomRequest> command_;

    public:
        /** @brief Prepare a command before exposing a new room or replacing an identity. Throws on allocation failure. */
        RoomEntry(std::shared_ptr<const game_def::Request> request, std::shared_ptr<game_def::Endpoint> endpoint, std::shared_ptr<game_def::Membership> member);
        RoomEntry(const RoomEntry&) = delete;
        RoomEntry& operator=(const RoomEntry&) = delete;
        RoomEntry(RoomEntry&&) noexcept = default;
        RoomEntry& operator=(RoomEntry&&) noexcept = default;

    private:
        friend class SessionService;
        /** @brief Progress one nonblocking attempt. @return True once a single party has completed or rejected the operation. */
        bool advance() noexcept;
        /** @brief Acquire the worker's final lease update before a new generation takes over. */
        bool completed() const noexcept { return command_->completed.load(std::memory_order_acquire); }
    };
} // namespace game_net
