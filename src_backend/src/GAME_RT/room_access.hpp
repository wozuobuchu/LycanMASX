#pragma once

#include <atomic>
#include <boost/uuid/random_generator.hpp>
#include <vector>

#include "../GAME_NET/room_request.hpp"
#include "olroom_class.hpp"

namespace olroom {
    // The room owns all referenced storage. Identity and generator are published after construction.
    struct RoomAccess {
        /** @brief Room lifecycle phase returned by get_state(). */
        enum class Phase : uint8_t {
            starting,
            idle,
            running,
            closing,
            closed,
            failed,

            SIZE
        };
        struct Member {
            std::shared_ptr<game_def::Membership> membership;
            std::shared_ptr<game_def::Endpoint> endpoint;
            std::shared_ptr<game_def::Calibration> calibration;
        };
        const std::uint64_t& room_id;
        const std::uint64_t& host_id;
        const std::vector<Member>& members;
        boost::uuids::random_generator* const& seed_generator;
        std::atomic<Phase>& phase;

        /** @brief Whether the observed phase admits room work. */
        static constexpr bool is_open_phase(Phase value) noexcept { return value == Phase::idle || value == Phase::running; }
    };
} // namespace olroom
