#pragma once

#include <deque>
#include <map>
#include <random>
#include <set>
#include <span>

#include "../GAME_SYNC/rule_events.hpp"
#include "chat.hpp"
#include "game_state.hpp"
#include "game_template.hpp"
#include "room_seats.hpp"
#include "rules/death_batch.hpp"
#include "skills/skill_schedule.hpp"
#include "templates/template_catalog.hpp"

namespace game_sync {
    struct Projection;
}

namespace game_logic {

    struct BuiltinSkillEffects;

    /** @brief Assign one copy of a role to a verified playing seat during the deal. */
    struct LockedCard {
        SeatId seat;
        RoleId role;
    };

    /** @brief One worker-confined match, owned by its room and temporarily retained by skill callbacks. */
    struct Game : std::enable_shared_from_this<Game> {
        /**
         * @brief Validate, deal and enter the first night.
         * @param definition Trusted versioned rules.
         * @param seats Frozen zero-based seat assignment, independent of player storage order.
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
        /** @brief Stop a running match idempotently. @param reason Non-victory termination reason. */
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

    private:
        friend struct BuiltinSkillEffects;
        friend struct game_sync::Projection;
        Game(GameDefinition definition, SeatMap seats, std::uint64_t random_seed);
        CommandError validate_command(const PlayerCommand& command, SeatId& seat) const;

        DeathBatch death_batch_;
        enum class Continuation { day,
                                  night,
                                  resume_speech,
                                  exile };

        const GameDefinition definition_;
        const SeatMap seats_;
        GameState state_;
        std::deque<game_sync::RuleEvent> events_;
        std::mt19937_64 random_;
        TimePoint now_{};
        TimePoint window_started_{};
        DecisionId next_decision_ = 0;
        std::uint64_t next_death_ = 0;
        std::vector<NightStep> night_steps_;
        std::map<WindowId, NightStep> night_windows_;
        std::size_t night_index_ = 0;
        std::multimap<SeatId, std::shared_ptr<const SkillInvocation>> intents_;
        // A pass declines the remaining instances; an already submitted instance may need a new target.
        std::map<SeatId, std::set<std::uint64_t>> passed_;
        std::optional<SeatId> wolf_target_;
        std::optional<SeatId> selected_wolf_target_;
        bool raven_unlocked_this_night_ = false;
        std::set<SeatId> candidates_;
        std::set<SeatId> registered_;
        SeatTargets signup_answers_;
        bool team_knife_settled_ = false;
        bool dawn_committed_ = false;
        bool election_pending_ = false;
        bool resolving_exile_ = false;
        std::uint8_t election_explosions_ = 0;
        VoteKind vote_kind_ = VoteKind::exile;
        std::optional<SeatId> choice_actor_;
        Continuation continuation_ = Continuation::day;

        struct Protection {
            SeatId actor{};
            SeatId target{};
            SkillId skill = SkillId::invalid;
            bool enhanced = false;
        };
        struct SecretBody {
            SeatId actor{};
            SeatId target{};
            std::shared_ptr<SkillState> body;
            std::shared_ptr<SkillState> immunity;
        };
        struct NightProtection {
            bool immune = false;
            bool dreaming = false;
            bool stops_knife = false;
            bool stops_poison = false;
            constexpr bool prevents(DeathCause cause, bool bypass) const noexcept {
                if (bypass || cause == DeathCause::servant || cause == DeathCause::delayed) return false;
                return immune || (dreaming && cause != DeathCause::dream) ||
                       (stops_knife && cause == DeathCause::wolf_attack) || (stops_poison && cause == DeathCause::poison);
            }
        };
        struct DawnReplacement {
            SeatId actor{};
            SeatId target{};
            std::shared_ptr<SkillState> skill;
            DeathSource reserved_death;
        };
        struct Link {
            SeatId actor{};
            SeatTargets targets;
            SkillId skill = SkillId::invalid;
            std::shared_ptr<SkillState> instance;
            std::uint16_t expires_night = 0;
        };
        struct Servant {
            SeatId actor{};
            SeatId target{};
            std::uint16_t due_night = 0;
        };
        struct Collaboration {
            struct Response {
                SeatId selected_seat;
                Choice choice = Choice::none;
            };
            std::shared_ptr<const SkillInvocation> invocation;
            std::map<SeatId, Response> responses; // Keyed by the player who actually receives the invitation.
            DecisionId decision_id{};
        };
        // Night inputs stay available across an independent departure batch until the night closes.
        std::vector<DeathSource> night_attacks_;
        std::vector<Protection> protections_;
        std::vector<SecretBody> secret_bodies_;
        std::array<NightProtection, MAX_PLAYERS> dawn_protections_{};
        std::vector<DawnReplacement> dawn_replacements_;
        std::vector<Link> links_;
        std::vector<Servant> servants_;
        std::vector<Collaboration> collaborations_;
        std::uint64_t next_skill_instance_ = 1;
        std::array<std::uint64_t, MAX_PLAYERS> issued_skills_{};
        std::set<SeatId> suppressed_;
        std::set<SeatId> disrupted_wolves_;
        std::set<SeatId> amplified_;
        std::set<SeatId> knife_immune_;
        struct Modifier {
            SeatId caster, target;
            RoleId origin_role;
            SkillId skill;
            bool cancelled = false;
        };
        std::vector<Modifier> modifiers_;
        std::vector<std::pair<SeatId, SeatId>> devoured_targets_;
        std::map<SeatId, std::weak_ptr<SkillState>> reflections_;
        std::map<SeatId, SeatId> exchanges_;
        std::set<SeatId> exchanged_seats_;
        SeatId exchanged_target(SeatId target) const;
        std::map<SeatId, RoleId> pending_copies_;
        SeatTargets mist_targets_;
        std::array<unsigned, MAX_PLAYERS> crow_votes_{};
        bool wolf_pack_feared_ = false;
        bool team_attack_weakened_ = false;
        std::uint16_t sealed_night_ = 0;
        std::optional<SeatId> previous_exile_;
        std::array<bool, MAX_PLAYERS> dawn_survivors_{};
        std::optional<bool> bear_roared_;
        bool deferred_dawn_ = false;
        bool resume_after_alchemy_ = false;
        bool prince_offered_ = false;
        std::optional<VoteState> completed_vote_;
        // The live VoteState retains the PK candidates and round throughout a duel.
        Phase suspended_phase_ = Phase::day_speech;
        std::optional<SpeechState> suspended_speech_;
        std::shared_ptr<SkillState> choice_skill_;
        std::array<int, static_cast<std::size_t>(VictoryGroup::SIZE)> initial_counts_{};

        std::shared_ptr<SkillState> select_skill(SeatId actor, const UseSkill& action, CommandError& error) const;
        bool action_at_night(SeatId actor) const;
        bool instance_ready(SeatId actor, const std::shared_ptr<SkillState>& skill, bool at_night, std::optional<WindowId> use_window = {}) const;
        bool owns_skill(SeatId actor, const std::shared_ptr<SkillState>& skill) const;
        std::shared_ptr<SkillState> grant_skill(SeatId actor, SkillId id, SkillOrigin origin, std::optional<SeatId> source);
        bool has_ability(SeatId actor, SkillId id) const;
        void prepare_night();
        void queue_exile_inspections();
        void finish_night_abilities();
        void settle_modifiers();
        void finalize_damage();
        struct DawnProtectionPlan {
            std::vector<DeathSource> hits;
            std::vector<std::shared_ptr<SkillState>> spent_shields;
            std::vector<std::shared_ptr<SkillState>> spent_substitutes;
        };
        DawnProtectionPlan plan_night_protections() const;
        void resolve_night_protections();
        void update_pending_night_deaths();
        NightProtection night_protection(SeatId seat) const;
        // A preview tracks earlier direct hits without running callbacks or mutating players.
        struct DeathPreview {
            SeatTargets eliminated;
            SeatTargets delayed;
            std::array<bool, MAX_PLAYERS> pending_night{};
            std::vector<std::shared_ptr<SkillState>> spent;
        };
        std::shared_ptr<SkillState> replacement_skill(const Link& link, const DeathPreview* preview = nullptr) const;
        struct Prevention {
            bool delayed = false;
            std::shared_ptr<SkillState> passive;
            const Link* substitute = nullptr;
        };
        Prevention prevention_for(const DeathSource& death, const DeathPreview* preview = nullptr) const;
        const DawnReplacement* night_replacement(SeatId seat, std::span<const std::shared_ptr<SkillState>> spent) const;
        bool can_replace_at_dawn(const DawnReplacement& link) const;
        std::optional<DeathSource> replacement_hit(const DeathSource& hit, const DawnReplacement& link) const noexcept;
        SeatId effect_target(SeatId actor, SeatId target, SkillId id);
        void add_damage(SeatId actor, SeatId target, DeathCause cause, SkillId skill, bool bypass = false);
        void establish_link(const SkillInvocation& invocation);
        void apply_poison(SeatId actor, SeatId target, SkillId skill);
        void invoke_passive(SeatId actor, SkillId id, SkillTrigger trigger, bool at_night, SeatTargets targets = {});
        void queue_passive(SeatId actor, const std::shared_ptr<SkillState>& instance, SkillTrigger trigger, bool at_night, SeatTargets targets = {}, DeathCause cause = DeathCause::none);
        void inherit_idol(SeatId actor, const DeathSource& death);
        void acquire_copy(SeatId actor, RoleId role);
        void return_borrowed();
        void update_wolf_knowledge();
        bool wolf_attack_enabled(const PlayerState& actor) const noexcept;
        SeatTargets antidote_targets() const noexcept;
        bool can_self_attack(SeatId actor) const;
        bool offer_alchemy();
        void finish_alchemy();
        bool offer_vote_skills(Phase phase);
        std::set<std::uint64_t> offered_instances_;
        void open_collaboration();
        void finish_collaborations();
        CommandResult answer_collaboration(SeatId actor, const DecisionResponse& answer);
        void expire_day_delays();
        void death_links(const DeathSource& death);
        void enqueue_death_choices(const DeathSource& death);
        std::shared_ptr<SkillState> elimination_delay(const DeathSource& death, const DeathPreview* preview) const;
        bool prevent_elimination(const DeathSource& death);
        bool delayed_speaker(SeatId seat) const;

        PlayerState& player(SeatId seat);
        const PlayerState& player(SeatId seat) const;
        std::optional<SeatId> seat_of(PlayerId id) const noexcept;
        std::shared_ptr<SkillState> ready_skill(SeatId seat, SkillId skill_id, bool at_night, std::optional<WindowId> use_window = {}) const;
        std::shared_ptr<SkillState> companion_skill(SeatId seat, const SkillState& source, SkillId id) const;
        std::shared_ptr<const SkillParameters> parameter_handle(SeatId seat, SkillId skill_id) const;
        bool alive(SeatId seat) const;
        void assign_skill_ids(SeatId owner, SkillState& skill);
        TargetPolicy target_policy(SeatId actor, const SkillState& instance) const;
        bool valid_skill_target(SkillId skill, SeatId seat) const;
        bool election_eligible(SeatId seat) const;
        bool sheriff_election_window() const noexcept;
        bool exile_eligible(SeatId seat) const;
        bool skill_ready(SeatId seat, SkillId skill_id, bool at_night) const;
        bool night_skill(SkillId skill_id) const noexcept;
        static bool matches_step(SkillId id, NightStep step) noexcept { return night_step_for(id) == step; }
        std::vector<SeatId> living(bool voting = false) const;
        Duration duration(Phase phase) const;
        void reveal(SeatId seat);
        void announce_skill(const SkillInvocation& invocation, SeatTargets public_targets = {});
        void open_window(Phase phase, Duration timeout, std::optional<SeatId> speaker = {});
        void learn(SeatId owner, WindowId window_id, PrivateReport report);
        void begin_night();
        void close_night_step();
        void resolve_night();
        void begin_election();
        void finish_election();
        void change_badge(std::optional<SeatId> holder, std::string_view reason);
        void begin_day();
        void begin_day_speech(Choice direction);
        void begin_speeches(std::vector<SeatId> order, Phase phase);
        bool eligible_speaker(SeatId seat, Phase phase) const;
        void next_speech();
        std::vector<SeatId> pk_candidates() const;
        void begin_vote(VoteKind kind, std::vector<SeatId> candidates, std::uint16_t round);
        void finish_vote();
        void begin_batch();
        std::optional<DeathSource> pending_lethal_source(SeatId seat) const;
        bool awaits_earlier_death(SeatId seat, std::uint64_t order, bool include_idols = true) const noexcept;
        void commit_dawn();
        DeathSource reserve_death(DeathSource death);
        void announce_elimination(SeatId seat);
        void eliminate(DeathSource death, bool links_settled = false);
        void drain_linked_deaths();
        void continue_resolution();
        void resume_speech();
        void judge_batch();
        void finish(GameOutcome outcome) noexcept;
        void open_choice(Phase phase, SeatId actor);
        void finish_choice();
        void end_day();
        void queue_skill(std::shared_ptr<const SkillInvocation> invocation);
        void drain_skills();
        struct SkillOptions {
            std::uint8_t minimum{};
            std::uint8_t maximum{};
            std::vector<SeatId> candidates;
            std::uint8_t helper_count{};
            std::vector<SeatId> helpers;
        };
        std::optional<SkillOptions> skill_options(SeatId actor, const std::shared_ptr<SkillState>& instance) const;
        CommandError pass_error(SeatId actor) const;
        bool has_concealed_night_targets() const noexcept;
        bool selection_allowed_by_history(SeatId actor, const SkillState& instance, SeatId selected) const;
        bool shares_merchant_targets(SeatId actor, const SkillState& instance) const;
        bool team_target_allowed(SeatId effective) const;
        bool team_attack_allowed() const;
        CommandError validate_skill(SeatId actor, const UseSkill& action, bool preview = false) const;
        CommandResult use_skill(SeatId actor, const UseSkill& action);
        CommandResult apply_action(SeatId actor, const PlayerAction& action);
        void timeout_window();
        bool awaiting_input() const;
        void settle_completed_windows();
        // Delay the announcement until initialization and passive effects establish an actionable window.
        std::optional<game_sync::WindowOpened> opening_;
        std::size_t opening_event_index_ = 0;
        void normalize_departures();
        std::optional<SeatId> current_actor() const noexcept;
    };
} // namespace game_logic
