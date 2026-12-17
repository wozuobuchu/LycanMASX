#include "game_context.hpp"

#include <algorithm>

#include "../GAME_NET/game_protocol.hpp"

namespace olroom {
    using namespace game_logic;

    bool GameContext::can_use_spectator_chat(const RoomMemberSeat& member) const {
        return Lobby::spectator_access(member, running(), feed_.readers.at(member.player_id).spectator_history_granted);
    }

    ChatResult GameContext::process_spectator_chat(PlayerId actor, std::string_view text) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, {}};
        try {
            const auto* sender = lobby_.member(actor);
            if (!sender || sender->availability != Availability::present) return {CommandError::not_member, {}};
            const bool active = running();
            if (!can_use_spectator_chat(*sender)) return {CommandError::forbidden, {}};
            const auto error = validate_chat_text(text);
            if (error != CommandError::none) return {error, {}};
            ChatMessage message;
            message.sender = actor;
            message.text = text;
            if (active) message.game_id = game_->identity();
            for (const auto& recipient : lobby_.seats().members)
                if ((active || recipient.availability == Availability::present) && can_use_spectator_chat(recipient))
                    message.recipients[message.recipient_count++] = recipient.player_id;
            if (!publish_game_phase()) return {CommandError::room_closed, {}};
            return {CommandError::none, std::move(message)};
        } catch (...) {
            return {CommandError::resource_error, {}};
        }
    }

    ChatResult GameContext::process_game_chat(const GameChatCommand& command) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, {}};
        const auto* sender = lobby_.member(command.actor);
        if (!sender) return {CommandError::not_member, {}};
        if (!sender->seat_id) return {CommandError::spectator_forbidden, {}};
        if (!game_) return {CommandError::game_not_running, {}};
        auto result = game_->process_chat(command);
        if (!publish_game_phase()) return {CommandError::room_closed, {}};
        if (!result.message) return result;
        auto& message = *result.message;
        if (message.channel != ChatChannel::game) {
            std::uint8_t retained = 0;
            for (std::uint8_t index = 0; index < message.recipient_count; ++index) {
                const auto* recipient = lobby_.member(message.recipients[index]);
                if (recipient && recipient->seat_id)
                    message.recipients[retained++] = recipient->player_id;
            }
            message.recipient_count = retained;
        }
        return result;
    }

} // namespace olroom
