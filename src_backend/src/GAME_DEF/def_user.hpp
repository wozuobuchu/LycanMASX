#pragma once

#ifndef DEF_USER_HPP_
#define DEF_USER_HPP_

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>

#include <boost/static_string.hpp>

#include "../GAME_RT/olroom_class.hpp"

namespace game_def {

    struct SessionState;
    struct Membership;
    struct Endpoint;
    struct Calibration;
    struct OutputCursor;

    /** @brief Ordered authority; HOST is derived from current room ownership by its worker. */
    enum class RequestPermission : std::uint8_t {
        NONE,
        USER,
        HOST,
        ADMIN,

        SIZE
    };

    /**
     * @brief Connection-local user and room binding metadata, suitable for a Drogon connection context.
     * Mutable state belongs exclusively to the owning Drogon I/O thread; room workers use independent snapshots.
     * The selected room is non-owning; retain a temporary strong reference throughout each room operation.
     */
    struct UserConnection {
        /** @brief Server-issued connection ID; zero means unassigned. Reconnects receive a new ID. */
        std::uint64_t connection_id = 0;

        std::shared_ptr<Endpoint> endpoint;
        std::shared_ptr<SessionState> session;
        std::shared_ptr<Membership> membership;
        std::shared_ptr<Calibration> calibration;
        std::shared_ptr<OutputCursor> output;
        // Owned by this transport's I/O loop. Scheduling decisions occur between frame groups.
        std::size_t ordinary_groups{};
        bool prefer_timing{};
        bool local_admin_registration{};
        bool entry_pending{}; // Set on admission and cleared when this loop applies the final receipt.
        // Selection is independent of membership and never falls back to another room.
        std::optional<olroom::RoomHandle> selected_room;
    };

    /**
     * @brief Stable user identity shared by sessions and room memberships.
     * Shared instances must be published as const; mutable copies remain thread-confined.
     * Credentials, connections, room references and room permissions belong to separate objects.
     */
    struct User {
        /** @brief Bit offset of the reserved high eight attribute bits, independent of byte order. */
        inline static constexpr std::uint32_t ATTRIBUTE_SHIFT = 56;

        /** @brief Mask for attribute bits [63:56], including temporary, bot and administrator flags. */
        inline static constexpr std::uint64_t ATTRIBUTE_MASK = std::uint64_t{0xFF} << ATTRIBUTE_SHIFT;

        /** @brief Mask for the stable identity in bits [55:0], excluding attributes. */
        inline static constexpr std::uint64_t ID_MASK = ~ATTRIBUTE_MASK;

        /** @brief Max length of display_name. */
        inline static constexpr std::size_t MAX_ACCOUNT_BYTES = 16;

        enum class UserAttributeBitMask : int8_t {
            /** @brief Temporary or not. */
            TYPE_TEMPORARY,

            /** @brief Bot or not. */
            TYPE_BOT,

            /** @brief Administrator registration granted by the server. */
            TYPE_ADMIN,
            RESERVED_04,
            RESERVED_05,
            RESERVED_06,
            RESERVED_07,

            SIZE
        };

        inline static constexpr std::uint64_t TEMPORARY_FLAG = std::uint64_t{1} << ATTRIBUTE_SHIFT;
        inline static constexpr std::uint64_t BOT_FLAG = std::uint64_t{1} << (ATTRIBUTE_SHIFT + 1);
        inline static constexpr std::uint64_t ADMIN_FLAG = std::uint64_t{1} << (ATTRIBUTE_SHIFT + 2);

        /** @brief Server-issued identity and attributes. */
        std::uint64_t user_id = 0;

        /** @brief Registered display-only name of 1-16 UTF-8 bytes; duplicates are allowed, never used for authentication. */
        boost::static_string<MAX_ACCOUNT_BYTES> display_name;

        /** @brief Registered public avatar number; absent selects the UID-derived avatar. */
        std::optional<std::uint8_t> avatar;

        /** @brief Permissions assigned by the trusted registration path, never by wire fields. */
        RequestPermission permission = RequestPermission::NONE;

        /** @brief Return whether the server marked this identity as a bot. @return True for bots. */
        constexpr bool is_bot() const noexcept { return (user_id & BOT_FLAG) != 0; }
    };

} // namespace game_def

#endif // DEF_USER_HPP_
