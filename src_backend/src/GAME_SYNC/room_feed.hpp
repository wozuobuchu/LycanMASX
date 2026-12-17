#pragma once

#include "../GAME_DEF/wire.hpp"
#include "../GAME_LOGIC/chat.hpp"
#include "../GAME_LOGIC/rule_events.hpp"
#include "reader.hpp"
#include <deque>
#include <list>
#include <map>
#include <variant>

namespace game_logic {
    struct Game;
}
namespace olroom {
    class Lobby;
    struct RoomAccess;
} // namespace olroom
namespace game_sync {
    struct MemberNotice {
        std::string_view name; // Static event names supplied by RoomContext.
        game_logic::PlayerId player{};
    };
    struct PendingNotice {
        std::uint64_t preceding_rules{};
        std::variant<MemberNotice, game_logic::ChatMessage> body;
        std::vector<Audience> audience;
    };
    struct RoomFeed {
        game_def::Json dealt_configuration, dealt_roster;
        /** @brief Freeze the new deal and reset all streams together. Throws before replacing the previous result on failure. */
        void begin(const olroom::RoomAccess& room, const olroom::Lobby& lobby, game_logic::Game* previous);
        /** @brief Append pending events in causal order. An exception leaves the remaining suffix retryable. */
        void collect(game_logic::Game* game, std::uint64_t room_id);
        /** @brief Allocate the slot before the rules commit a chat sequence. */
        PendingNotice& prepare_notice(const game_logic::Game& game);
        /** @brief Record an authorized chat message using its reserved audience storage. */
        void stage_chat(PendingNotice& notice, game_logic::ChatMessage message);
        /** @brief Share unlogged idle chat with online recipients. */
        static void deliver_idle_chat(const olroom::RoomAccess& room, const game_logic::ChatMessage& message);
        // Worker-local. A retained private stream belongs to its original membership.
        std::map<game_logic::PlayerId, Audience> match_streams;
        std::list<PendingNotice> notices;
        std::list<PendingNotice> member_slots;
        // A full room can lose each member and change hosts after each removal. Admission
        // also reserves its own join and host change before committing the new membership.
        static constexpr std::size_t MEMBER_SLOTS = 2 * game_logic::MAX_PLAYERS + 2;
        std::uint64_t committed_rules{};
        EventLog log;
        struct IdleNotice {
            std::uint64_t last_stream;
            Payload body;
        };
        std::vector<IdleNotice> lobby_notifications;
        /** @brief Stage an unlogged idle notice for memberships already present. Best effort on allocation failure. */
        void stage_idle(std::string_view event, game_logic::PlayerId player, std::uint64_t room_id) noexcept;
        Audience shared = std::make_shared<Stream>();
        std::map<std::uint64_t, Reader> readers;
        std::uint64_t version{};
        bool changed = true;
        bool logged = false;
        std::uint64_t last_stream_id{};
        bool terminal = false;
        game_def::Clock::time_point calibration{};

        /** @brief Reserve irreversible membership notifications before a deal or mid-game join. */
        void reserve_member_slots() {
            while (member_slots.size() < MEMBER_SLOTS) {
                PendingNotice slot;
                slot.audience.reserve(1);
                member_slots.push_back(std::move(slot));
            }
        }

        /** @brief Stage an already committed membership change without allocating.
         * @param name Static room event name. @param player Affected identity. @param preceding Number of preceding rule events.
         */
        void stage_member(std::string_view name, game_logic::PlayerId player, std::uint64_t preceding) noexcept {
            auto& slot = member_slots.front();
            slot.body = MemberNotice{name, player};
            slot.preceding_rules = preceding;
            slot.audience.push_back(shared);
            notices.splice(notices.end(), member_slots, member_slots.begin());
        }

        /** @brief Commit ready events on the owner worker in emission order.
         * @param rules Pending match events. @param acknowledge Remove one committed event. @param encode_rule Rule encoder. @param encode_notice Room/communication encoder.
         * Encoding or allocation failure leaves the uncommitted suffix ready for a retry.
         */
        void flush_events(const std::deque<game_logic::RuleEvent>& rules, auto acknowledge, auto encode_rule, auto encode_notice) {
            while (!rules.empty() || !notices.empty()) {
                // A notice records its position among rule events before any serialization.
                if (!notices.empty() && notices.front().preceding_rules == committed_rules) {
                    auto& notice = notices.front();
                    const auto* chat = std::get_if<game_logic::ChatMessage>(&notice.body);
                    log.append(encode_notice(notice), notice.audience, chat && chat->channel == game_logic::ChatChannel::spectator);
                    if (std::holds_alternative<MemberNotice>(notice.body) && member_slots.size() < MEMBER_SLOTS) {
                        notice.audience.clear();
                        member_slots.splice(member_slots.end(), notices, notices.begin());
                    } else
                        notices.pop_front();
                    logged = true;
                } else {
                    const auto& event = rules.front();
                    const auto owner = game_logic::event_owner(event);
                    const auto stream = owner ? match_streams.at(*owner) : shared;
                    log.append(encode_rule(event), std::array{stream});
                    logged = true;
                    if (!owner)
                        changed = true;
                    else {
                        const auto reader = readers.find(*owner);
                        if (reader != readers.end() && reader->second.stream == stream) reader->second.full = true;
                    }
                    acknowledge();
                    ++committed_rules;
                }
            }
        }

        /** @brief Publish the terminal record once, after flushing its preceding events. @param encode_outcome Settled outcome encoder. */
        void finish(auto encode_outcome) {
            if (terminal) return;
            log.append(encode_outcome(), std::array{shared});
            terminal = true;
            changed = true;
        }
    };
} // namespace game_sync
