#pragma once

#include "../GAME_LOGIC/chat.hpp"
#include "../GAME_NET/game_protocol.hpp"
#include "event_log.hpp"
#include "rule_events.hpp"
#include <deque>
#include <list>
#include <map>
#include <variant>

namespace game_sync {
    struct Cursor {
        std::uint64_t public_seq{};
        std::uint64_t private_seq{};
    };
    struct SyncRequest {
        std::uint64_t game_id{};
        Cursor after;
        std::uint64_t stream_id{};
    };
    // The worker owns the writable tail. A frozen view shares sealed blocks and copies at most one tail.
    struct KnowledgeCache {
        static constexpr std::size_t BLOCK_BYTES = 4096;
        std::vector<Payload> blocks;
        std::string tail;
        std::size_t count{};

        /** @brief Cache one newly observed entry in chronological order. @param item Encoded knowledge object. */
        void append(std::string item) {
            if (count) item.insert(0, 1, ',');
            if (!tail.empty() && tail.size() + item.size() > BLOCK_BYTES) {
                blocks.push_back(std::make_shared<const std::string>(tail));
                tail.clear();
            }
            tail += item;
            ++count;
        }
    };
    struct AppliedTemplateRequest {
        std::uint64_t connection_id;
        std::uint64_t request_id;
    };
    struct Reader {
        Audience stream = std::make_shared<Stream>();
        Cursor sent;
        std::uint64_t stream_id{};
        KnowledgeCache knowledge;
        std::weak_ptr<const game_def::FrameGroup> active_sync;
        bool full = true;
        bool requested = false;
        bool spectator_history_granted = false;
        std::optional<std::uint8_t> match_seat;
        static constexpr std::size_t SYNC_CAPACITY = 8;
        std::deque<SyncRequest> sync;
        std::uint64_t generation{};
        std::uint64_t sent_deck_reset{};
        // A reconnect retains the member's last successful correlated apply.
        std::optional<AppliedTemplateRequest> last_template_request;
        /** @brief Fence pending views to the current endpoint. @param current Unique connection generation. */
        void bind_generation(std::uint64_t current) {
            if (generation == current) return;
            generation = current;
            sent_deck_reset = 0;
            sync.clear();
            active_sync.reset();
            requested = false;
            full = true;
        }
    };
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
        // Worker-local. A retained private stream belongs to its original membership.
        std::map<game_logic::PlayerId, Audience> match_streams;
        std::list<PendingNotice> notices;
        std::list<PendingNotice> member_slots;
        // A full room can lose each member and change hosts after each removal. Admission
        // also reserves its own join and host change before committing the new membership.
        static constexpr std::size_t MEMBER_SLOTS = 2 * game_logic::MAX_PLAYERS + 2;
        std::uint64_t committed_rules{};
        EventLog log;
        std::vector<Payload> lobby_notifications;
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
         * @param rules Pending match events. @param encode_rule Rule encoder. @param encode_notice Room/communication encoder.
         * Encoding or allocation failure leaves the uncommitted suffix ready for a retry.
         */
        void flush_events(std::deque<RuleEvent>& rules, auto encode_rule, auto encode_notice) {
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
                    std::optional<game_logic::PlayerId> owner;
                    if (const auto* knowledge = std::get_if<Learned>(&event)) owner = knowledge->owner;
                    if (const auto* card = std::get_if<CardDealt>(&event)) owner = card->owner;
                    const auto stream = owner ? match_streams.at(*owner) : shared;
                    log.append(encode_rule(event), std::array{stream});
                    logged = true;
                    if (!owner)
                        changed = true;
                    else {
                        const auto reader = readers.find(*owner);
                        if (reader != readers.end() && reader->second.stream == stream) reader->second.full = true;
                    }
                    rules.pop_front();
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
