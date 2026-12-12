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

    CommandError ActionRules::audience(SeatId actor, std::optional<DecisionId> invitation, ChatMessage& message) const {
        // A reused delivery must never inherit recipients or an invitation from a previous query.
        message.channel = ChatChannel::spectator;
        message.decision_id.reset();
        message.recipients = {};
        message.recipient_count = 0;
        std::array<PlayerId, MAX_PLAYERS> recipients{};
        std::uint8_t count = 0;
        const auto phase = g.state_.phase.phase;
        if (invitation) {
            if (phase != Phase::collaboration || !g.alive(actor)) return CommandError::forbidden;
            const auto group = std::ranges::find(g.night_.collaborations, *invitation, &Collaboration::decision_id);
            if (group == g.night_.collaborations.end() || !group->responses.contains(actor)) return CommandError::forbidden;
            for (const auto& [helper, answer] : group->responses)
                if (g.alive(helper)) recipients[count++] = g.seats_.at(helper);
            if (count < 2) return CommandError::forbidden;
            message.channel = ChatChannel::collaboration;
        } else if (phase == Phase::night_actions || phase == Phase::collaboration) {
            if (!g.alive(actor) || g.player(actor).faction != WOLF_FACTION) return CommandError::forbidden;
            recipients[count++] = g.seats_.at(actor);
            for (const auto& [seat, identity] : g.seats_)
                if (g.living_packmates(actor, seat))
                    recipients[count++] = identity;
            // A solitary/one-way-informed wolf cannot announce itself to an unrecognizing team.
            if (count == 1) return CommandError::forbidden;
            message.channel = ChatChannel::faction;
        } else {
            if (!speaking(actor)) return CommandError::wrong_phase;
            for (const auto& [seat, identity] : g.seats_) {
                (void)seat;
                recipients[count++] = identity;
            }
            message.channel = ChatChannel::game;
        }
        message.decision_id = invitation;
        message.recipients = recipients;
        message.recipient_count = count;
        return CommandError::none;
    }

    ChatResult Game::process_chat(const GameChatCommand& command) noexcept {
        if (driving_) return {CommandError::wrong_phase, {}};
        SeatId actor{};
        try {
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
            const auto access = ActionRules(*this).audience(actor, command.decision_id, message);
            if (access != CommandError::none) return {access, {}};
            message.text = command.text;
            // Chat shares the participant command sequence, but never changes a deadline or ends speech.
            now_ = std::max(now_, command.received_at);
            player(actor).last_command_sequence = command.sequence;
            return {CommandError::none, std::move(message)};
        } catch (...) {
            // Chat can fail before publication without terminating the match.
            step_ = FlowStep::command;
            active_actor_ = actor;
            active_skill_ = SkillId::invalid;
            record_failure();
            return {CommandError::resource_error, {}};
        }
    }
} // namespace game_logic
