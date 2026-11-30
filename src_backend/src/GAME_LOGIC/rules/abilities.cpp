#include "../game.hpp"

#include <algorithm>
#include <stdexcept>

namespace game_logic {
    namespace {
        constexpr int MAX_WOLVES_FOR_RAVEN_CLAW = 2;
        constexpr bool solitary_wolf(RoleId role) noexcept {
            return role == RoleId::hidden_wolf || role == RoleId::awakened_hidden_wolf || role == RoleId::gargoyle ||
                   role == RoleId::sun_devouring_maid || role == RoleId::night_mentor || role == RoleId::scent_phantom;
        }
        constexpr bool living_wolf(const PlayerState& player) noexcept {
            return player.faction == WOLF_FACTION && player.life != LifeState::eliminated && player.availability != Availability::removed;
        }
    } // namespace
    bool Game::wolf_attack_enabled(const PlayerState& actor) const noexcept {
        if (!living_wolf(actor)) return false;
        if (actor.current_role == RoleId::raven_claw_wolf) return raven_unlocked_this_night_;
        return !solitary_wolf(actor.current_role) || std::ranges::none_of(state_.players, [&](const auto& other) {
            return other.player_id != actor.player_id && living_wolf(other);
        });
    }
    bool Game::owns_skill(SeatId actor, const std::shared_ptr<SkillState>& skill) const {
        const auto& skills = player(actor).skills;
        return skill && std::find(skills.begin(), skills.end(), skill) != skills.end();
    }
    bool Game::action_at_night(SeatId actor) const {
        return phase() == Phase::night_actions || phase() == Phase::alchemy ||
               (phase() == Phase::death_skill && player(actor).death_at_night);
    }
    bool Game::instance_ready(SeatId actor, const std::shared_ptr<SkillState>& skill, bool at_night, std::optional<WindowId> use_window) const {
        if (!skill || skill->suppressed || skill->effect_spent || (skill->remaining_uses && !*skill->remaining_uses)) return false;
        if (!skill->parameters || state_.phase.night < skill->parameters->first_night) return false;
        const auto window_id = use_window.value_or(window());
        if (!skill->available_in_window(window_id)) return false;
        const auto used = skill->last_used_window == window_id ? skill->uses_in_window : 0;
        if (skill->parameters->max_uses_per_window && used >= *skill->parameters->max_uses_per_window) return false;
        if (skill->disabled_from_night && state_.phase.night >= *skill->disabled_from_night) return false;
        if (skill->enabled_from_night && state_.phase.night < *skill->enabled_from_night) return false;
        if (at_night && suppressed_.contains(actor)) return false;
        const bool needs_team_knife = skill->skill_id == SkillId::wolf_attack ||
                                      (skill->skill_id == SkillId::awakened_attack && (skill->enhanced || (skill->origin == SkillOrigin::copied && skill->origin_role == RoleId::werewolf)));
        if (needs_team_knife && !wolf_attack_enabled(player(actor))) return false;
        if (skill->skill_id == SkillId::charm && player(actor).current_role == RoleId::wolf_beauty && disrupted_wolves_.contains(actor)) return false;
        return true;
    }
    bool Game::has_ability(SeatId actor, SkillId id) const {
        for (const auto& skill : player(actor).skills)
            if (skill && skill->skill_id == id && !skill->suppressed && skill->available_in_window(window())) return true;
        return false;
    }
    std::shared_ptr<SkillState> Game::select_skill(SeatId actor, const UseSkill& action, CommandError& error) const {
        std::shared_ptr<SkillState> selected;
        const std::weak_ptr<SkillState> empty;
        const bool supplied = action.skill.owner_before(empty) || empty.owner_before(action.skill);
        for (const auto& skill : player(actor).skills) {
            if (!skill || skill->skill_id != action.skill_id) continue;
            if (supplied && action.skill.lock() != skill) continue;
            if (selected) {
                error = CommandError::ambiguous_skill;
                return {};
            }
            selected = skill;
        }
        error = selected ? CommandError::none : CommandError::skill_unavailable;
        return selected;
    }
    std::shared_ptr<SkillState> Game::grant_skill(SeatId actor, SkillId id, SkillOrigin origin, std::optional<SeatId> source) {
        auto instance = std::make_shared<SkillState>();
        assign_skill_ids(actor, *instance);
        instance->origin_role = player(actor).dealt_role;
        instance->skill_id = id;
        instance->origin = origin;
        instance->granted_by = source;
        instance->parameters = definition_.skills->at(id).parameters;
        instance->remaining_uses = instance->parameters->max_uses_per_game;
        player(actor).skills.push_back(instance);
        return instance;
    }
    bool Game::can_self_attack(SeatId actor) const {
        const auto role = player(actor).current_role;
        return role != RoleId::wolf_beauty && role != RoleId::awakened_wolf_beauty && role != RoleId::dark_knight;
    }
    void Game::update_wolf_knowledge() {
        std::vector<SeatId> wolves;
        for (auto seat : living())
            if (player(seat).faction == WOLF_FACTION) wolves.push_back(seat);
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& actor = player(seat);
            if (actor.faction != WOLF_FACTION) continue;
            const auto role = actor.current_role;
            const auto remember = [&](SeatId target) {
                auto& known = actor.known_wolves;
                if (std::find(known.seats.begin(), known.seats.begin() + known.count, target) == known.seats.begin() + known.count)
                    known.seats[known.count++] = target;
            };
            if (role == RoleId::hidden_wolf || role == RoleId::sun_devouring_maid)
                for (auto other : wolves)
                    if (other != seat) remember(other);
            if (role == RoleId::scent_phantom && state_.phase.night == 1 && actor.known_wolves.count == 0) {
                auto others = wolves;
                std::erase(others, seat);
                if (!others.empty()) remember(others[std::uniform_int_distribution<std::size_t>{0, others.size() - 1}(random_)]);
            }
            const bool before_first_fear = state_.phase.night == 1 && std::find(night_steps_.begin() + static_cast<std::ptrdiff_t>(night_index_), night_steps_.end(), NightStep::fear) != night_steps_.end();
            // Recognition uses the wolves present at the meeting; raven attacks use the night-opening count.
            if (!solitary_wolf(role) && (role != RoleId::raven_claw_wolf || wolves.size() <= MAX_WOLVES_FOR_RAVEN_CLAW) && !before_first_fear)
                for (auto other : wolves) {
                    const auto target = player(other).current_role;
                    if (other != seat && target != RoleId::hidden_wolf && target != RoleId::awakened_hidden_wolf && target != RoleId::gargoyle &&
                        target != RoleId::sun_devouring_maid && target != RoleId::scent_phantom) remember(other);
                }
        }
    }
    void Game::prepare_night() {
        // Raven claws use the opening count even if a wolf leaves before the attack windows.
        raven_unlocked_this_night_ = std::ranges::count_if(state_.players, living_wolf) <= MAX_WOLVES_FOR_RAVEN_CLAW;
        crow_votes_.fill(0);
        protections_.clear();
        secret_bodies_.clear();
        dawn_replacements_.clear();
        collaborations_.clear();
        suppressed_.clear();
        disrupted_wolves_.clear();
        amplified_.clear();
        modifiers_.clear();
        devoured_targets_.clear();
        reflections_.clear();
        exchanges_.clear();
        mist_targets_ = {};
        knife_immune_.clear();
        wolf_pack_feared_ = false;
        team_attack_weakened_ = false;
        deferred_dawn_ = false;
        prince_offered_ = false;
        offered_instances_.clear();
        completed_vote_.reset();
        std::erase_if(links_, [&](const auto& link) { return link.expires_night < state_.phase.night; });
        for (const auto& [seat, identity] : seats_) {
            (void)identity;
            auto& actor = player(seat);
            if (actor.life != LifeState::eliminated) actor.death_skills_disabled = false;
            std::erase_if(actor.skills, [&](const auto& skill) { return skill->expires_after_night && *skill->expires_after_night < state_.phase.night; });
            if (sealed_night_ == state_.phase.night && actor.faction == GOOD_FACTION) suppressed_.insert(seat);
        }
        update_wolf_knowledge();
        for (auto seat : living())
            if (has_ability(seat, SkillId::cursed_fox_survival)) invoke_passive(seat, SkillId::cursed_fox_survival, SkillTrigger::night_start, true);
        // A report becomes private knowledge as soon as it resolves. Wait for fear in decks that have it.
        if (std::ranges::find(night_steps_, NightStep::fear) == night_steps_.end()) queue_exile_inspections();
        drain_skills();
    }
    void Game::queue_exile_inspections() {
        if (!previous_exile_) return;
        for (auto seat : living())
            invoke_passive(seat, SkillId::inspect_exiled_player, SkillTrigger::exile_report, true);
    }
    void Game::invoke_passive(SeatId actor, SkillId id, SkillTrigger trigger, bool at_night, SeatTargets targets) {
        for (const auto& instance : player(actor).skills)
            if (instance->skill_id == id && instance_ready(actor, instance, at_night)) queue_passive(actor, instance, trigger, at_night, targets);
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
