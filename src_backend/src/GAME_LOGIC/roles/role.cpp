#include "role.hpp"
#include "../../GAME_DEF/enum_key_index.hpp"

namespace game_logic {
    std::optional<RoleId> role_by_key(std::string_view key) noexcept {
        static constexpr game_def::EnumKeyIndex ROLE_IDS{RoleId::villager, ROLE_CATALOG, &RoleDefinition::key};
        return ROLE_IDS.find(key);
    }
} // namespace game_logic
