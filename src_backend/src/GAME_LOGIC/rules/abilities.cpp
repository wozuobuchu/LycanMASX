#include "../game.hpp"

#include <algorithm>

namespace game_logic {
    namespace {
        constexpr int MAX_WOLVES_FOR_RAVEN_CLAW = 2;
        constexpr bool living_wolf(const PlayerState& player) noexcept {
            return player.faction == WOLF_FACTION && player.life != LifeState::eliminated && player.availability != Availability::removed;
        }
    } // namespace
    bool Game::wolf_attack_enabled(const PlayerState& actor) const {
        if (!living_wolf(actor)) return false;
        const auto attack = role_definition(actor.current_role).attack;
        if (attack == PackAttack::raven) return night_.raven_unlocked;
        return attack != PackAttack::last_wolf || std::ranges::none_of(state_.players, [&](const auto& other) {
                   return other.player_id != actor.player_id && living_wolf(other);
               });
    }
    bool Game::owns_skill(SeatId actor, const std::shared_ptr<SkillState>& skill) const {
        const auto& skills = player(actor).skills;
        return skill && std::find(skills.begin(), skills.end(), skill) != skills.end();
    }
    bool Game::action_at_night(SeatId actor) const {
        return phase() == Phase::night_actions || phase() == Phase::alchemy ||
               (phase() == Phase::death_skill && death_batch_.death_of(actor).at_night);
    }
    bool Game::instance_ready(SeatId actor, const std::shared_ptr<SkillState>& skill, bool at_night, std::optional<WindowId> use_window) const {
        if (!skill || skill->suppressed || skill->effect_spent || (skill->remaining_uses && !*skill->remaining_uses)) return false;
        const auto& definition = skill_definition(skill->skill_id);
        if (state_.phase.night < definition.first_night) return false;
        const auto window_id = use_window.value_or(window());
        if (!skill->available_in_window(window_id)) return false;
        const auto used = skill->last_used_window == window_id ? skill->uses_in_window : 0;
        if (used >= definition.max_uses_per_window) return false;
        if (skill->disabled_from_night && state_.phase.night >= *skill->disabled_from_night) return false;
        if (skill->enabled_from_night && state_.phase.night < *skill->enabled_from_night) return false;
        if (at_night && night_.suppressed.contains(actor)) return false;
        return !definition.ready || definition.ready(*this, actor, *skill);
    }
    bool Game::has_ability(SeatId actor, SkillId id) const {
        for (const auto& skill : player(actor).skills)
            if (skill && skill->skill_id == id && !skill->suppressed && skill->available_in_window(window())) return true;
        return false;
    }
    std::shared_ptr<SkillState> Game::grant_skill(SeatId actor, SkillId id, SkillOrigin origin, std::optional<SeatId> source) {
        auto instance = std::make_shared<SkillState>();
        assign_skill_ids(actor, *instance);
        instance->origin_role = player(actor).dealt_role;
        instance->skill_id = id;
        instance->origin = origin;
        instance->granted_by = source;
        instance->remaining_uses = skill_definition(id).max_uses_per_game;
        player(actor).skills.push_back(instance);
        return instance;
    }
    bool Game::can_self_attack(SeatId actor) const {
        const auto role = player(actor).current_role;
        return !role_definition(role).forbid_self_attack;
    }
    void Game::update_wolf_knowledge() {
        std::vector<SeatId> wolves;
        for (auto seat : living())
            if (player(seat).faction == WOLF_FACTION) wolves.push_back(seat);
        const auto& schedule = rule_index_.night;
        const bool before_first_fear = state_.phase.night == 1 && schedule.contains(NightStep::fear) && night_.index <= schedule[NightStep::fear];
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& actor = player(seat);
            if (actor.faction != WOLF_FACTION) continue;
            const auto& role = role_definition(actor.current_role);
            if (role.recognition == Recognition::all)
                for (auto other : wolves)
                    if (other != seat) actor.known_wolves.remember(other);
            if (role.recognition == Recognition::random_one && state_.phase.night == 1 && actor.known_wolves.count == 0) {
                auto others = wolves;
                std::erase(others, seat);
                if (!others.empty()) actor.known_wolves.remember(others[std::uniform_int_distribution<std::size_t>{0, others.size() - 1}(random_)]);
            }
            // Recognition uses the wolves present at the meeting; raven attacks use the night-opening count.
            if (role.recognition == Recognition::meeting && (role.attack != PackAttack::raven || wolves.size() <= MAX_WOLVES_FOR_RAVEN_CLAW) && !before_first_fear)
                for (auto other : wolves) {
                    const auto target = player(other).current_role;
                    if (other != seat && !role_definition(target).hidden_from_pack) actor.known_wolves.remember(other);
                }
        }
    }
    void Game::prepare_night() {
        // Raven claws use the opening count even if a wolf leaves before the attack windows.
        night_.raven_unlocked = std::ranges::count_if(state_.players, living_wolf) <= MAX_WOLVES_FOR_RAVEN_CLAW;
        std::erase_if(persistent_.links, [&](const auto& link) { return link.expires_night < state_.phase.night; });
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& actor = player(seat);
            if (actor.life != LifeState::eliminated) actor.death_skills_disabled = false;
            std::erase_if(actor.skills, [&](const auto& skill) { return skill->expires_after_night && *skill->expires_after_night < state_.phase.night; });
            if (persistent_.sealed_night == state_.phase.night && actor.faction == GOOD_FACTION) night_.suppressed.insert(seat);
        }
        update_wolf_knowledge();
        for (auto seat : living())
            invoke_passive(seat, SkillTrigger::night_start, true);
        // A report becomes private knowledge as soon as it resolves. Wait for fear in decks that have it.
        if (!rule_index_.night.contains(NightStep::fear)) queue_exile_inspections();
        drain_skills();
    }
    void Game::queue_exile_inspections() {
        if (!persistent_.previous_exile) return;
        for (auto seat : living())
            invoke_passive(seat, SkillTrigger::exile_report, true);
    }
    void Game::invoke_passive(SeatId actor, SkillTrigger trigger, bool at_night, SeatTargets targets) {
        for (const auto& instance : player(actor).skills)
            if (skill_definition(instance->skill_id).trigger == trigger && instance_ready(actor, instance, at_night)) queue_passive(actor, instance, trigger, at_night, targets);
    }
    void Game::queue_passive(SeatId actor, const std::shared_ptr<SkillState>& instance, SkillTrigger trigger, bool at_night, SeatTargets targets, DeathCause cause) {
        auto invocation = std::make_shared<SkillInvocation>();
        invocation->actor = actor;
        invocation->skill_id = instance->skill_id;
        invocation->skill = instance;
        invocation->phase = state_.phase.phase;
        invocation->window_id = state_.phase.window_id;
        invocation->night = state_.phase.night;
        invocation->targets = targets;
        invocation->death_cause = cause;
        invocation->at_night = at_night;
        invocation->trigger = trigger;
        queue_skill(std::move(invocation));
    }
} // namespace game_logic
