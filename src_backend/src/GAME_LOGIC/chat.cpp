#include "chat.hpp"

#include <algorithm>

#include "game.hpp"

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

    ChatResult Game::process_chat(const GameChatCommand& command) noexcept {
        try {
            SeatId actor{};
            const PlayerCommand envelope{command.game_id, command.window_id, command.actor, command.sequence, command.received_at, {}};
            const auto error = validate_command(envelope, actor);
            if (error != CommandError::none) return {error, {}};
            const auto text_error = validate_chat_text(command.text);
            if (text_error != CommandError::none) return {text_error, {}};
            ChatMessage message;
            message.sender = command.actor;
            message.seat = actor;
            message.game_id = state_.game_id;
            message.window_id = state_.phase.window_id;
            const auto phase = state_.phase.phase;
            if (command.decision_id) {
                if (phase != Phase::collaboration || !alive(actor)) return {CommandError::forbidden, {}};
                const auto group = std::ranges::find(collaborations_, *command.decision_id, &Collaboration::decision_id);
                if (group == collaborations_.end() || !group->responses.contains(actor)) return {CommandError::forbidden, {}};
                message.channel = ChatChannel::collaboration;
                message.decision_id = command.decision_id;
                for (const auto& [helper, answer] : group->responses)
                    if (alive(helper)) message.recipients[message.recipient_count++] = seats_.at(helper);
                if (message.recipient_count < 2) return {CommandError::forbidden, {}};
            } else if (phase == Phase::night_actions || phase == Phase::collaboration) {
                if (!alive(actor) || player(actor).faction != WOLF_FACTION) return {CommandError::forbidden, {}};
                message.channel = ChatChannel::faction;
                message.recipients[message.recipient_count++] = command.actor;
                for (const auto& [seat, identity] : seats_)
                    if (living_packmates(actor, seat))
                        message.recipients[message.recipient_count++] = identity;
                // A solitary/one-way-informed wolf cannot announce itself to an unrecognizing team.
                if (message.recipient_count == 1) return {CommandError::forbidden, {}};
            } else {
                if ((phase != Phase::sheriff_speech && phase != Phase::day_speech && phase != Phase::tie_speech && phase != Phase::last_words) ||
                    current_actor() != actor) return {CommandError::wrong_phase, {}};
                message.channel = ChatChannel::game;
                for (const auto& [seat, identity] : seats_) {
                    (void)seat;
                    message.recipients[message.recipient_count++] = identity;
                }
            }
            message.text = command.text;
            // Chat shares the participant command sequence, but never changes a deadline or ends speech.
            now_ = std::max(now_, command.received_at);
            player(actor).last_command_sequence = command.sequence;
            return {CommandError::none, std::move(message)};
        } catch (...) {
            return {CommandError::resource_error, {}};
        }
    }
} // namespace game_logic
