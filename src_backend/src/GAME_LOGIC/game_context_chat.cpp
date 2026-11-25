#include "game_context.hpp"

#include <algorithm>

#include "../GAME_NET/game_protocol.hpp"
#include "../GAME_RT/olroom_model_roomcontext.hpp"

namespace olroom {
    using namespace game_logic;

    bool GameContext::can_use_spectator_chat(const RoomMemberSeat& member) const {
        return !running() || !member.seat_id || feed_.readers.at(member.player_id).spectator_history_granted;
    }

    ChatResult GameContext::process_spectator_chat(PlayerId actor, std::string_view text) noexcept {
        if (!publish_game_phase()) return {CommandError::room_closed, {}};
        try {
            const auto* sender = member(actor);
            if (!sender || sender->availability != Availability::present) return {CommandError::not_member, {}};
            const bool active = running();
            if (!can_use_spectator_chat(*sender)) return {CommandError::forbidden, {}};
            const auto error = validate_chat_text(text);
            if (error != CommandError::none) return {error, {}};
            ChatMessage message;
            message.sender = actor;
            message.text = text;
            if (active) message.game_id = game_->identity();
            for (const auto& recipient : seats_.members)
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
        const auto* sender = member(command.actor);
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
                const auto* recipient = member(message.recipients[index]);
                if (recipient && recipient->seat_id)
                    message.recipients[retained++] = recipient->player_id;
            }
            message.recipient_count = retained;
        }
        return result;
    }

    game_def::Json GameContext::chat_payload(const ChatMessage& message) const {
        game_def::Json output{{"event", "chat"}, {"channel", chat_channel_name(message.channel)}, {"room_id", std::to_string(room_.room_id_)}, {"sender", std::to_string(message.sender)}, {"text", message.text}};
        if (message.avatar) output["avatar"] = *message.avatar;
        if (message.decision_id) output["decision_id"] = std::to_string(*message.decision_id);
        if (message.seat) output["seat"] = *message.seat;
        if (message.game_id) output["game_id"] = std::to_string(*message.game_id);
        if (message.window_id) output["window_id"] = std::to_string(*message.window_id);
        return output;
    }

    void GameContext::stage_chat(game_sync::PendingNotice& notice, ChatMessage message) {
        if (message.channel == ChatChannel::game)
            notice.audience.push_back(feed_.shared);
        else
            for (std::size_t i = 0; i < message.recipient_count; ++i)
                notice.audience.push_back(feed_.readers.at(message.recipients[i]).stream);
        if (message.seat) feed_.readers.at(message.sender).full = true;
        notice.body = std::move(message);
    }

    void GameContext::deliver_idle_chat(const ChatMessage& message) {
        const auto encoded = std::make_shared<const std::string>(chat_payload(message).dump());
        for (const auto& recipient : room_.members_) {
            if (!RoomContext::is_open_phase(room_.get_state())) return;
            const auto& membership = recipient.membership;
            if (!membership || !membership->session || !membership->session->user ||
                membership->state.load(std::memory_order_relaxed) != game_def::MembershipState::joined ||
                !recipient.endpoint || !recipient.endpoint->connected.load(std::memory_order_relaxed) ||
                !game_def::is_current(membership->session, recipient.endpoint)) continue;
            const auto identity = membership->session->user->user_id;
            if (std::find(message.recipients.begin(), message.recipients.begin() + message.recipient_count, identity) == message.recipients.begin() + message.recipient_count) continue;
            recipient.endpoint->try_push_delivery({.session = membership->session, .membership = membership, .scoped = true, .shared_message = encoded});
        }
    }
} // namespace olroom
