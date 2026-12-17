#pragma once
#include <chrono>
#include <nlohmann/json.hpp>
namespace game_def {
    using Json = nlohmann::json;
    using Clock = std::chrono::steady_clock;
    inline constexpr std::size_t MAX_MESSAGE_BYTES = 8192;
    inline constexpr std::size_t MAX_TOKEN_BYTES = 64;

} // namespace game_def
