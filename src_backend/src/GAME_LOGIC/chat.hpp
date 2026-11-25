#pragma once

#include <array>
#include <optional>
#include <string>
#include <string_view>

#include "game_types.hpp"

namespace game_logic {
    inline constexpr std::size_t MAX_CHAT_CODEPOINTS = 500;
    inline constexpr std::size_t MAX_CHAT_TEXT_BYTES = 2048;

    /** @brief Server-selected chat audience; clients cannot select recipients or a faction. */
    enum class ChatChannel : std::uint8_t {
        spectator,     // Spectators during a match; all members while idle.
        game,          // Public speech by the current speaker, including last words.
        faction,       // Living wolves that mutually recognize the sender.
        collaboration, // Helpers invited to the same poison decision.
        SIZE           // Not a valid audience.
    };

    /** @brief One bounded text command; actor and received_at come from trusted room context. */
    struct GameChatCommand {
        GameId game_id{};
        WindowId window_id{};
        PlayerId actor{};
        std::uint64_t sequence = 0;
        TimePoint received_at{};
        std::string text;
        std::optional<DecisionId> decision_id{};
    };

    /** @brief Ephemeral owner-thread delivery value, never retained as chat history. */
    struct ChatMessage {
        ChatChannel channel = ChatChannel::spectator;
        PlayerId sender{};
        std::optional<SeatId> seat;
        std::optional<GameId> game_id;
        std::optional<WindowId> window_id;
        std::string text;
        std::optional<DecisionId> decision_id{};
        std::optional<std::uint8_t> avatar;
        // Routing metadata is internal; no recipient list or role information is sent on the wire.
        std::array<PlayerId, MAX_PLAYERS> recipients{};
        std::uint8_t recipient_count = 0;
    };

    /** @brief Accepted text and its authorized audience, or an error with no delivery. */
    struct ChatResult {
        CommandError error = CommandError::invalid_command;
        std::optional<ChatMessage> message;
    };

    /** @brief Validate bounded UTF-8 text with ASCII control filtering, allowing tabs and newlines. @param text Untrusted content. @return None on success, invalid_command for invalid/blank text, or message_too_large. */
    CommandError validate_chat_text(std::string_view text) noexcept;
    /** @brief Get a static wire channel key. @param channel Server-selected audience. @return spectator, game, faction or collaboration. */
    constexpr std::string_view chat_channel_name(ChatChannel channel) noexcept {
        switch (channel) {
            case ChatChannel::spectator:
                return "spectator";
            case ChatChannel::game:
                return "game";
            case ChatChannel::faction:
                return "faction";
            case ChatChannel::collaboration:
                return "collaboration";
            case ChatChannel::SIZE:
                break;
        }
        return {};
    }
} // namespace game_logic
