#include "../game.hpp"
#include "action_rules.hpp"

#include <algorithm>

namespace game_logic {
    ActionRules::WindowPolicy ActionRules::policy(Phase phase) noexcept {
        // Keep a phase's outstanding obligation next to its successor. Automatic phases never wait.
        using A = ActionRules;
        using F = FlowStep;
        struct Row {
            Phase phase;
            WindowPolicy policy;
        };
        static constexpr Row WINDOWS[]{
            {Phase::preparation, {}},
            {Phase::dealing, {}},
            {Phase::night_actions, {&A::needs_night, F::close_night_step}},
            {Phase::night_resolution, {}},
            {Phase::sheriff_signup, {&A::needs_signup, F::finish_election}},
            {Phase::sheriff_speech, {&A::speaking, F::next_speech, WindowKind::speech}},
            {Phase::sheriff_vote, {&A::needs_ballot, F::finish_vote, WindowKind::ballot}},
            {Phase::dawn, {}},
            {Phase::day_speech, {&A::speaking, F::next_speech, WindowKind::speech}},
            {Phase::exile_vote, {&A::needs_ballot, F::finish_vote, WindowKind::ballot}},
            {Phase::tie_speech, {&A::speaking, F::next_speech, WindowKind::speech}},
            {Phase::tie_vote, {&A::needs_ballot, F::finish_vote, WindowKind::ballot}},
            {Phase::death_skill, {&A::needs_skill, F::finish_choice, WindowKind::skill}},
            {Phase::last_words, {&A::speaking, F::finish_choice, WindowKind::speech}},
            {Phase::badge_transfer, {&A::needs_badge, F::finish_choice}},
            {Phase::finished, {}},
            {Phase::speech_order, {&A::needs_personal_choice, F::begin_day_speech}},
            {Phase::collaboration, {&A::needs_collaboration, F::finish_collaborations}},
            {Phase::before_exile, {&A::needs_skill, F::finish_choice, WindowKind::skill}},
            {Phase::after_vote, {&A::needs_skill, F::finish_choice, WindowKind::skill}},
            {Phase::alchemy, {&A::needs_skill, F::finish_choice, WindowKind::skill}},
            {Phase::duel_pursuit, {&A::needs_personal_choice, F::finish_choice}},
            {Phase::induced_explosion, {&A::needs_personal_choice, F::finish_choice}},
            {Phase::dream_execution, {&A::needs_personal_choice, F::finish_choice}},
        };
        static_assert(std::size(WINDOWS) == static_cast<std::size_t>(Phase::SIZE));
        static_assert([] {
            for (std::size_t i = 0; i < std::size(WINDOWS); ++i)
                if (static_cast<std::size_t>(WINDOWS[i].phase) != i) return false;
            return true;
        }());
        const auto i = static_cast<std::size_t>(phase);
        return i < std::size(WINDOWS) ? WINDOWS[i].policy : WindowPolicy{};
    }

    bool ActionRules::is_speech(Phase phase) noexcept { return policy(phase).kind == WindowKind::speech; }
    bool ActionRules::is_ballot(Phase phase) noexcept { return policy(phase).kind == WindowKind::ballot; }

    FlowStep ActionRules::closing_step(Phase phase) {
        const auto rule = policy(phase);
        if (!rule.needs) throw RuleFailure{FailureKind::progression};
        return rule.next;
    }

    bool ActionRules::needs_night(SeatId actor) const {
        if (!g.alive(actor)) return false;
        for (const auto& skill : g.player(actor).skills)
            if (g.night_skill(skill->skill_id) && skill_options(actor, skill)) return true;
        return false;
    }
    bool ActionRules::needs_signup(SeatId actor) const {
        return candidacy(actor) == Candidacy::signup && !g.election_.signup_answers.contains(actor);
    }
    bool ActionRules::needs_collaboration(SeatId actor) const {
        std::size_t index{};
        for (const auto& decision : g.window_.decisions)
            if (decision.actors.contains(actor) && invitation(actor, decision.id, index) == CommandError::none) return true;
        return false;
    }
    bool ActionRules::needs_skill(SeatId actor) const {
        return g.window_.choice_actor == actor && g.owns_skill(actor, g.window_.choice_skill) && skill_options(actor, g.window_.choice_skill).has_value();
    }
    bool ActionRules::needs_badge(SeatId actor) const { return g.window_.choice_actor == actor && !g.living(true).empty(); }
    bool ActionRules::needs_personal_choice(SeatId actor) const {
        // Only the server knows which sleeper an exchange selected. Keep the activity report even if the choice lapses.
        if (g.phase() == Phase::dream_execution && (g.night_.dreams.empty() || !g.alive(g.night_.dreams.front().target))) return false;
        // A departure can hand the pack vote to the chooser and revoke the pending power.
        return g.window_.choice_actor == actor && (!g.window_.choice_skill || g.owns_skill(actor, g.window_.choice_skill));
    }
    bool ActionRules::needs_ballot(SeatId actor) const {
        std::size_t index{};
        return g.day_.voting && g.day_.voting->candidates.count && ballot(actor, index) == CommandError::none;
    }

    bool ActionRules::needs_response(SeatId actor) const {
        if (g.status() != GameStatus::running) return false;
        const auto check = policy(g.phase()).needs;
        if (!check) throw RuleFailure{FailureKind::progression};
        return (this->*check)(actor);
    }

    bool ActionRules::awaiting_input() const {
        return std::ranges::any_of(g.seats_, [&](const auto& entry) { return needs_response(entry.first); });
    }
} // namespace game_logic
