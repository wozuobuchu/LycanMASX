#pragma once

#ifndef OLROOM_CLASS_HPP_
#define OLROOM_CLASS_HPP_

#include <cstdint>
#include <memory>

namespace olroom {

    class GameThreadMachine;

    class RoomContext;

    /** @brief A coherent seating and preset sample from one completed room tick. */
    struct alignas(8) RoomSummary {
        std::uint8_t member_count{};
        std::uint8_t seated_count{};
        std::uint8_t player_count{};
        static constexpr std::uint8_t RUNNING_FLAG = 0x80;
        std::uint8_t preset_and_phase{};
        std::uint16_t free_seat_mask{};
        std::uint16_t reserved{}; // Explicit padding keeps the atomic sample a single eight-byte value.

        /** @brief Read the sampled preset index, including the custom sentinel. @return Preset index. */
        constexpr std::uint8_t preset_index() const noexcept { return preset_and_phase & (RUNNING_FLAG - 1); }
        /** @brief Read the match state in this directory sample. @return Whether a match is running. */
        constexpr bool running() const noexcept { return (preset_and_phase & RUNNING_FLAG) != 0; }
    };
    static_assert(sizeof(RoomSummary) == 8);

    /** @brief Room identity and non-owning handle; lock and check the phase before submitting work. */
    struct RoomHandle {
        std::uint64_t room_id = 0;
        std::weak_ptr<RoomContext> room;
        RoomSummary summary{}; // Sampled at directory creation or listing; binding-only handles omit it.
    };

} // namespace olroom

#endif
