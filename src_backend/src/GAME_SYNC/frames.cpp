#include "frames.hpp"
namespace game_sync {
    using game_def::FrozenMessage;
    Payload text(std::string bytes) { return std::make_shared<const std::string>(std::move(bytes)); }
    Payload encode(const Json& value) { return text(value.dump()); }

    void finish_message(FrozenMessage& message, const Json& value) {
        if (message.bytes <= game_def::MAX_MESSAGE_BYTES) {
            if (message.parts.size() > 1) {
                std::string payload;
                payload.reserve(message.bytes);
                for (const auto& part : message.parts)
                    payload.append(*part.text, 0, part.length);
                message.parts = {{text(std::move(payload)), message.bytes}};
            }
            return;
        }
        auto& prefix = message.page_prefix;
        prefix = R"({"event":"page","kind":)" + value.at("event").dump();
        for (const auto field : {"version", "room_id", "game_id", "stream", "water", "public_seq", "private_seq", "private_stream_id"}) {
            if (const auto it = value.find(field); it != value.end()) {
                prefix += ",\"";
                prefix += field;
                prefix += "\":";
                prefix += it->dump();
            }
        }
    }
    Message snapshot(Json value, const KnowledgeCache* knowledge) {
        auto message = std::make_shared<FrozenMessage>();
        if (knowledge) {
            const auto field = value.at("current_game").is_object() ? "current_game" : "last_result";
            auto personal = std::move(value.at(field));
            value.erase(field);
            auto prefix = value.dump();
            prefix.pop_back();
            prefix += ",\"" + std::string(field) + "\":" + personal.dump();
            prefix.pop_back();
            prefix += ",\"knowledge\":[";
            message->append(text(std::move(prefix)));
            for (const auto& block : knowledge->blocks)
                message->append(block);
            if (!knowledge->tail.empty()) message->append(text(knowledge->tail));
            message->append(text("]}}"));
        } else
            message->append(encode(value));
        finish_message(*message, value);
        return message;
    }
    bool send(const Message& message, const std::shared_ptr<game_def::Endpoint>& endpoint, const std::shared_ptr<game_def::Membership>& member) {
        if (message->bytes <= game_def::MAX_MESSAGE_BYTES)
            return endpoint->try_push_delivery({.session = member->session, .membership = member, .scoped = true, .shared_message = message->parts.front().text}) == game_def::Endpoint::PushResult::queued;
        else
            return endpoint->try_push_delivery({.session = member->session, .membership = member, .scoped = true, .frames = std::make_shared<const FrameGroup>(1, message)}) == game_def::Endpoint::PushResult::queued;
    }
    Message batch(const Json& stamp, std::string_view name, const History& history, std::uint64_t water, bool sync) {
        auto result = stamp;
        result["event"] = sync ? "sync_batch" : "event_batch";
        result["stream"] = name;
        result["water"] = std::to_string(water);
        result["truncated"] = history.truncated;
        auto message = std::make_shared<FrozenMessage>();
        auto prefix = result.dump();
        prefix.pop_back();
        prefix += ",\"events\":[";
        message->append(text(std::move(prefix)));
        for (const auto& entry : history.entries) {
            // The journal contains an encoded JSON object. Keep its original bytes
            // and replace only its closing brace with this audience's sequence.
            message->append(entry.data, entry.data->size() - 1);
            std::string suffix = entry.data->size() == 2 ? "" : ",";
            suffix += "\"seq\":\"" + std::to_string(entry.seq) + "\"}";
            if (&entry != &history.entries.back()) suffix.push_back(',');
            message->append(text(std::move(suffix)));
        }
        message->append(text("]}"));
        finish_message(*message, result);
        return message;
    }
} // namespace game_sync
