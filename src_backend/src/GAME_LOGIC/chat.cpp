#include "chat.hpp"

#include <algorithm>

namespace game_logic {
    CommandError validate_chat_text(std::string_view text) noexcept {
        if (text.empty()) return CommandError::invalid_command;
        if (text.size() > MAX_CHAT_TEXT_BYTES) return CommandError::message_too_large;
        std::size_t points = 0;
        bool visible = false;
        for (std::size_t index = 0; index < text.size();) {
            if (++points > MAX_CHAT_CODEPOINTS) return CommandError::message_too_large;
            const auto first = static_cast<unsigned char>(text[index]);
            if (first < 0x80) {
                if ((first < 0x20 && first != '\n' && first != '\t' && first != '\r') || first == 0x7f) return CommandError::invalid_command;
                visible = visible || first > 0x20;
                ++index;
                continue;
            }
            std::size_t length = 0;
            if (first >= 0xc2 && first <= 0xdf)
                length = 2;
            else if (first >= 0xe0 && first <= 0xef)
                length = 3;
            else if (first >= 0xf0 && first <= 0xf4)
                length = 4;
            if (!length || index + length > text.size()) return CommandError::invalid_command;
            std::uint32_t point = first & (0x7f >> length);
            for (std::size_t offset = 1; offset < length; ++offset) {
                const auto next = static_cast<unsigned char>(text[index + offset]);
                if ((next & 0xc0) != 0x80) return CommandError::invalid_command;
                point = (point << 6) | (next & 0x3f);
            }
            if ((length == 3 && point < 0x800) || (length == 4 && point < 0x10000) ||
                (point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff) return CommandError::invalid_command;
            visible = true;
            index += length;
        }
        if (!visible) return CommandError::invalid_command;
        return CommandError::none;
    }
} // namespace game_logic
