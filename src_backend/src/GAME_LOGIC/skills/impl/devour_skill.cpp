#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::devour_skill>::apply(SkillContext& context) {
        auto& game = context.game;
        const auto& invocation = context.action;
        const auto actor = invocation.actor;
        auto& owner = game.player(invocation.actor);
        const auto id = invocation.skill_id;
        const auto target = invocation.targets.seats[0];
        if (game.player(target).faction != GOOD_FACTION) return SkillResult::ineffective;
        game.night_.devoured_targets.emplace_back(actor, target);
        const auto originals = game.player(target).skills;
        bool contested = false;
        bool borrowed_any = false;
        for (const auto& original : originals) {
            if (original->origin != SkillOrigin::role) continue;
            if (original->suppressed) {
                contested = true;
                continue;
            }
            auto borrowed = std::make_shared<SkillState>(*original);
            game.assign_skill_ids(actor, *borrowed);
            borrowed->origin = SkillOrigin::borrowed;
            borrowed->selections = owner.borrowed_selections[original->instance_id];
            borrowed->granted_by = invocation.selected_targets.seats[0];
            borrowed->borrowed_from = original;
            original->suppressed = true;
            owner.skills.push_back(std::move(borrowed));
            game.remember_acquisition(actor, *owner.skills.back());
            borrowed_any = true;
        }
        if (game.player(target).dealt_role == RoleId::light_count) game.add_damage(actor, actor, DeathCause::backlash, id);
        return borrowed_any || !contested ? SkillResult::applied : SkillResult::ineffective;
    }
} // namespace game_logic
