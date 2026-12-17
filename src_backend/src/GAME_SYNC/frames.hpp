#pragma once
#include "../GAME_NET/endpoint.hpp"
#include "reader.hpp"
namespace game_sync {
    using game_def::FrameGroup;
    using Message = FrameGroup::value_type;
    using game_def::Json;
    /** @brief Freeze a serialized value for sharing across recipients. */
    Payload encode(const Json& value);
    /** @brief Assemble a snapshot, sharing immutable knowledge blocks if present. */
    Message snapshot(Json value, const KnowledgeCache* knowledge = nullptr);
    /** @brief Freeze a bounded journal slice with audience-local sequence numbers. */
    Message batch(const Json& stamp, std::string_view name, const History& history, std::uint64_t water, bool sync);
    /** @brief Enqueue one frozen message. @return True only when the endpoint accepts it. */
    bool send(const Message& message, const std::shared_ptr<game_def::Endpoint>& endpoint, const std::shared_ptr<game_def::Membership>& member);
} // namespace game_sync
