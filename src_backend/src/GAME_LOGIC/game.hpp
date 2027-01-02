#pragma once

#include <deque>
#include <map>
#include <random>
#include <set>
#include <span>

#include "chat.hpp"
#include "game_state.hpp"
#include "game_template.hpp"
#include "room_seats.hpp"
#include "rule_events.hpp"
#include "rules/flow_step.hpp"
#include "rules/turn_state.hpp"
#include "templates/template_catalog.hpp"

namespace game_logic {

    struct ValidatedAction;
    struct PublicView;
    struct PlayerView;
    struct OutcomeView;

    /** @brief Assign one copy of a role to a verified playing seat during the deal. */
    struct LockedCard {
        SeatId seat;
        RoleId role;
    };

    /** @brief One worker-confined match, owned by its room and borrowed synchronously by skill callbacks. */
    struct Game {
        /**
         * @brief Validate, deal and enter the first night.
         * @param definition Trusted versioned rules.
         * @param seats Dense zero-based seats, frozen as player indices for the match.
         * @param game_id Server-generated match identity.
         * @param random_seed Server-owned random input.
         * @param now Monotonic start time.
         * @param locked_card Optional guaranteed card for one seat.
         * @param error Receives the failure reason, or none.
         * @return Started match, or null without publishing a partially created match.
         */
        static std::shared_ptr<Game> create(GameDefinition definition, SeatMap seats, GameId game_id, std::uint64_t random_seed, TimePoint now, CommandError& error, std::optional<LockedCard> locked_card = {}) noexcept;
        /**
         * @brief Execute an authorized intent in its arrival window.
         * @param command Trusted actor and receipt time with untrusted action fields.
         * @param processed_at Worker time for opening subsequent windows. Omit for synchronous execution at receipt.
         * @return Exact outcome; failed validation consumes nothing.
         */
        CommandResult process_command(const PlayerCommand& command, std::optional<TimePoint> processed_at = {}) noexcept;
        /** @brief Route public speech, pack chat or invitation-scoped helper chat. @param command Trusted actor/time and untrusted text/envelope. @return Delivery audience on success; failures consume no sequence or skill resource. */
        ChatResult process_chat(const GameChatCommand& command) noexcept;
        /** @brief Apply due defaults without inventing player reasoning. @param now Monotonic observation time. */
        void advance_time(TimePoint now) noexcept;
        /** @brief Update retained transport availability. @param player_id Participant identity. @param availability Present or disconnected; removed uses remove_members(). */
        void set_availability(PlayerId player_id, Availability availability) noexcept;
        /** @brief Eliminate permanently removed members as one stable batch. @param players Removed identities. @param now Observation time. */
        void remove_members(std::span<const PlayerId> players, TimePoint now) noexcept;
        /** @brief Stop a running match idempotently. @param reason Abort reason. Normal endings and invalid values map to administrator_abort. */
        void abort(EndReason reason) noexcept;
        /** @brief Query the lifecycle on the owner thread. @return Current match status. */
        GameStatus status() const noexcept { return state_.status; }
        /** @brief Read the authoritative phase. @return Current phase including terminal phases. */
        Phase phase() const noexcept { return state_.phase.phase; }
        /** @brief Read the match identity on its owner thread. @return Server-generated match ID. */
        GameId identity() const noexcept { return state_.game_id; }
        /** @brief Read the current action window on its owner thread. @return Current window ID. */
        WindowId window() const noexcept { return state_.phase.window_id; }
        /** @brief Check whether two seats can share pack information. @param first First seat. @param second Other seat. @return True for distinct, living, mutually recognizing wolves. */
        bool living_packmates(SeatId first, SeatId second) const;
        /** @brief Check whether a dealt seat has finished all its elimination decisions.
         * @param seat Seat in the frozen match roster. @return True after an announced elimination and the seat's final choice or speech. */
        bool finished_elimination(SeatId seat) const;

        /** @brief Read public facts on the owner worker. @return Only announced or explicitly disclosed values. */
        PublicView public_view() const;
        /** @brief Read one participant's authorized information. @param seat Dealt seat. @return View valid until the next game mutation. */
        PlayerView player_view(SeatId seat) const;
        /** @brief Inspect the terminal disclosure. @return Empty before settlement. */
        std::optional<OutcomeView> outcome_view() const;
        /** @brief Read the active deadline. @return Empty when no timed window is active. */
        auto deadline() const noexcept { return window_.deadline; }
        /** @brief Read emitted events in order. @return Borrowed queue for the owning worker. */
        const auto& pending_events() const noexcept { return events_; }
        /** @brief Acknowledge the front event only after its journal record has been committed. */
        void acknowledge_event() noexcept { events_.pop_front(); }

        /** @brief Inspect a local engine failure on the owner worker. @return A copy, or empty for normal play and rejected commands. */
        std::optional<GameFailure> last_failure() const noexcept { return failure_; }

    private:
        friend class ActionRules;
        friend class DeathRules;
        friend class DeathResolver;
        friend struct SkillContext;
        template <SkillId>
        friend struct Skill;

        bool mutual_wolves(SeatId first, SeatId second) const;
        bool driving_ = false;
        FlowStep step_ = FlowStep::initialize;
        std::optional<GameFailure> failure_;
        std::optional<SeatId> active_actor_;
        SkillId active_skill_ = SkillId::invalid;
        void record_failure(std::source_location site = std::source_location::current()) noexcept;
        void abort_failure(std::source_location site = std::source_location::current()) noexcept;
        Game(GameDefinition definition, SeatMap seats, std::uint64_t random_seed);
        CommandError validate_command(const PlayerCommand& command, SeatId& seat) const;

        const GameDefinition definition_;
        const RuleIndex rule_index_;
        const SeatMap seats_;
        const auto& night_steps() const noexcept { return definition_.game_template.rules.night_windows; }
        GameState state_;
        std::deque<RuleEvent> events_;
        std::mt19937_64 random_;
        TimePoint now_{};
        WindowState window_;
        NightState night_;
        DayState day_;
        ElectionState election_;
        PersistentEffects persistent_;
        ResolutionState resolution_;
        DeathBatch death_batch_;

        DecisionId next_decision_ = 0;
        std::uint64_t next_death_ = 0;
        std::uint64_t next_skill_instance_ = 1;
        std::array<std::uint64_t, MAX_PLAYERS> issued_skills_{};
        VictoryRules victory_rules_;

        // Each entry in the dispatch table returns its successor to the owner loop.
        static consteval auto make_step_handlers();
        void run_until_waiting(FlowStep first);
        FlowStep normalize_departures();
        FlowStep close_window();
        FlowStep begin_night();
        FlowStep close_night_step();
        FlowStep finish_collaborations();
        FlowStep finish_dream_execution(bool accept);
        FlowStep resolve_night();
        FlowStep begin_election();
        FlowStep finish_election();
        FlowStep begin_day();
        FlowStep begin_day_speech();
        FlowStep next_speech();
        FlowStep resume_speech();
        FlowStep finish_vote();
        FlowStep end_day();
        FlowStep finish_alchemy();
        FlowStep finish_choice();
        FlowStep resolve_skill();
        FlowStep apply_follow_up_effect();
        FlowStep finish_skill();
        FlowStep resolve_deaths();

        SeatId exchanged_target(SeatId target) const;
        bool action_at_night(SeatId actor) const;
        bool instance_ready(SeatId actor, const std::shared_ptr<SkillState>& skill, bool at_night, std::optional<WindowId> use_window = {}) const;
        bool owns_skill(SeatId actor, const std::shared_ptr<SkillState>& skill) const;
        std::shared_ptr<SkillState> grant_skill(SeatId actor, SkillId id, SkillOrigin origin, std::optional<SeatId> source);
        bool has_ability(SeatId actor, SkillId id) const;
        void prepare_night();
        void queue_exile_inspections();
        void finish_night_abilities();
        void resolve_conversions();
        void settle_modifiers();
        void collect_night_damage();
        bool day_protected(SeatId seat) const;
        SeatId effect_target(SeatId actor, SeatId target, SkillId id);
        void add_damage(SeatId actor, SeatId target, DeathCause cause, SkillId skill, bool bypass = false, std::uint64_t source_instance = 0);
        void apply_poison(SeatId actor, SeatId target, SkillId skill);
        void invoke_passive(SeatId actor, SkillTrigger trigger, bool at_night, SeatTargets targets = {});
        void queue_passive(SeatId actor, const std::shared_ptr<SkillState>& instance, SkillTrigger trigger, bool at_night, SeatTargets targets = {}, DeathCause cause = DeathCause::none);
        void inherit_idol(SeatId actor, const DeathSource& death);
        void acquire_copy(SeatId actor, RoleId role);
        void return_borrowed();
        static void return_loans(PlayerState& borrower);
        void update_wolf_knowledge();
        void transfer_team_vote();
        bool has_team_vote(const PlayerState& actor) const;
        bool team_vote_open() const;
        bool team_attack_allowed() const;
        SeatTargets antidote_targets() const noexcept;
        bool can_self_attack(SeatId actor) const;
        bool offer_alchemy();
        bool offer_vote_skills(Phase phase);
        void open_collaboration();
        bool delayed_speaker(SeatId seat) const;

        PlayerState& player(SeatId seat);
        const PlayerState& player(SeatId seat) const;
        std::optional<SeatId> seat_of(PlayerId id) const noexcept;
        std::shared_ptr<SkillState> ready_skill(SeatId seat, SkillId skill_id, bool at_night, std::optional<WindowId> use_window = {}) const;
        std::shared_ptr<SkillState> companion_skill(SeatId seat, const SkillState& source, SkillId id) const;
        bool alive(SeatId seat) const;
        void assign_skill_ids(SeatId owner, SkillState& skill);
        bool valid_skill_target(SkillId skill, SeatId seat) const;
        bool election_eligible(SeatId seat) const;
        bool sheriff_election_window() const noexcept;
        bool exile_eligible(SeatId seat) const;
        bool skill_ready(SeatId seat, SkillId skill_id, bool at_night) const;
        bool sees_team_knife(SeatId seat) const;
        void disclose_team_knife();
        bool in_night_step(NightStep step) const;
        bool night_skill(SkillId id) const { return in_night_step(skill_definition(id).night_step); }
        static bool matches_step(SkillId id, NightStep step) { return skill_definition(id).night_step == step; }
        std::vector<SeatId> living(bool voting = false) const;
        Duration duration(Phase phase) const;
        void reveal(SeatId seat);
        void announce_skill(const SkillInvocation& invocation, SeatTargets public_targets = {});
        void open_window(Phase phase, Duration timeout, std::optional<SeatId> speaker = {});
        void learn(SeatId owner, WindowId window_id, PrivateReport report);
        void remember_acquisition(SeatId owner, const SkillState& skill);
        void remember_decision(SeatId actor, const DecisionResponse& response);
        void change_badge(std::optional<SeatId> holder, std::string_view reason);
        FlowStep open_speeches(std::vector<SeatId> order, Phase phase);
        bool eligible_speaker(SeatId seat, Phase phase) const;
        std::vector<SeatId> pk_candidates() const;
        FlowStep open_vote(VoteKind kind, std::vector<SeatId> candidates, std::uint16_t round);
        void publish_effect(const SkillInvocation& action, const FollowUp& effect);
        void apply_day_damage(const SkillInvocation& action, const FollowUp& effect);
        void suspend_speech(Continuation next);
        FlowStep answer_induction(SeatId actor, SeatId target);
        FlowStep pursue_duel(SeatId target);
        FlowStep finish_pursuit();
        FlowStep settle_interrupt();
        void record_explosion(Explosion explosion);
        FlowStep continue_interrupt(const FollowUp& effect);
        FlowStep finish_death_batch();
        void finish(GameOutcome outcome) noexcept;
        DecisionId add_decision(SeatTargets actors);
        void open_choice(Phase phase, SeatId actor, std::shared_ptr<SkillState> skill = {});
        void queue_skill(std::shared_ptr<const SkillInvocation> invocation);
        void drain_skills();
        bool team_target_allowed(SeatId effective) const;
        struct ActionProgress {
            FlowStep next = FlowStep::wait_for_input;
            enum class Audience { room,
                                  actor,
                                  pack };
            Audience audience = Audience::room;
        };
        ActionProgress use_skill(SeatId actor, const UseSkill& action, const std::shared_ptr<SkillState>& instance);
        ActionProgress apply_action(SeatId actor, const ValidatedAction& validated);
        void dispatch_skill(SkillExecution& execution);
        void charge_skill(const SkillExecution& execution);
        std::optional<SeatId> current_actor() const noexcept;
    };
} // namespace game_logic
