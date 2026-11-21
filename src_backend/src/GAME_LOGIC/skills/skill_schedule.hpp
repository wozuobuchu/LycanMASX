#pragma once

#include "../game_types.hpp"

namespace game_logic {
    /** @brief Map a capability to its collection slot. @param id Capability. @return SIZE for daytime/passive abilities. */
    NightStep night_step_for(SkillId id) noexcept;
} // namespace game_logic
