#pragma once
#include "../GAME_DEF/choice_key.hpp"
#include "../GAME_LOGIC/views.hpp"
#include "../GAME_NET/game_protocol.hpp"

namespace game_sync::wire {
    using game_def::Json;
    using game_logic::EndReason;
    using game_logic::Knowledge;
    using game_logic::NightStep;
    using game_logic::Phase;
    using game_logic::RoleId;
    using game_logic::SeatId;
    using game_logic::SeatTargets;
    using game_logic::SkillOrigin;
    inline constexpr std::string_view PHASES[]{"preparation", "dealing", "night_actions", "night_resolution", "sheriff_signup", "sheriff_speech", "sheriff_vote", "dawn", "day_speech", "exile_vote", "tie_speech", "tie_vote", "death_skill", "last_words", "badge_transfer", "finished", "speech_order", "collaboration", "before_exile", "after_vote", "alchemy", "duel_pursuit", "induced_explosion", "dream_execution"};
    inline constexpr std::string_view STEPS[]{"guard", "wolves", "seer", "witch", "fear", "devour", "exchange", "redirect", "modifiers", "idol", "copy", "grant", "transfer", "dream", "bindings", "extra_attack", "hunt", "mist", "conversion"};
    inline constexpr std::string_view ORIGINS[]{"role", "granted", "copied", "template_specific", "borrowed"};
    inline constexpr std::string_view REASONS[]{"victory", "administrator_abort", "room_closed", "no_participants", "resource_failure", "round_limit_draw"};
    static_assert(std::size(PHASES) == static_cast<std::size_t>(Phase::SIZE));
    static_assert(std::size(STEPS) == static_cast<std::size_t>(NightStep::SIZE));
    static_assert(std::size(ORIGINS) == static_cast<std::size_t>(SkillOrigin::SIZE));
    static_assert(std::size(REASONS) == static_cast<std::size_t>(EndReason::SIZE));

    inline std::string_view role_name(RoleId role) {
        if (role <= RoleId::invalid || role >= RoleId::SIZE) return {};
        return role_definition(role).key;
    }
    inline Json seats(const SeatTargets& targets) {
        return std::vector<SeatId>(targets.seats.begin(), targets.seats.begin() + targets.count);
    }

    inline Json source(SkillOrigin origin, std::optional<SeatId> granted_by) {
        Json result{{"origin", ORIGINS[static_cast<unsigned>(origin)]}};
        if (granted_by) result["seat"] = *granted_by;
        return result;
    }

    inline Json source(const game_logic::VisibleSkill& skill) { return source(skill.origin, skill.source); }
    /** @brief Encode the same private report in its event and in the knowledge history. */
    Json learned(const Knowledge& item);
} // namespace game_sync::wire
