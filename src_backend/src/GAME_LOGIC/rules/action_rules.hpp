#pragma once

#include "../chat.hpp"
#include "../game_state.hpp"
#include "flow_step.hpp"

namespace game_logic {
    struct Game;

    enum class Candidacy {
        unavailable,
        signup,
        withdraw
    };
    struct VisibleSkill {
        SkillId skill_id;
        std::uint64_t wire_id;
        SkillOrigin origin;
        std::optional<SeatId> source;
        /** @brief Expose only the holder-visible identity. @param skill Owned instance. */
        explicit VisibleSkill(const SkillState& skill) : skill_id(skill.skill_id), wire_id(skill.wire_id), origin(skill.origin), source(skill.visible_source_seat()) {}
        VisibleSkill() = default;
    };
    struct SkillOffer {
        VisibleSkill instance{};
        std::uint8_t minimum{};
        std::uint8_t maximum{};
        std::vector<SeatId> candidates;
        std::uint8_t helper_count{};
        std::vector<SeatId> helpers;
        std::vector<SkillId> gifts;
    };

    struct DecisionOffer {
        DecisionId id{};
        std::vector<Choice> choices;
        std::optional<SkillOffer> skill;
        std::optional<std::vector<SeatId>> recipients; // A present list requires one recipient on acceptance.
        std::optional<SeatId> target;
        SeatTargets helpers;
        bool chat = false;
    };

    // No JSON or hidden effective targets. An invitation can allow chat after the reply.
    struct ActionMenu {
        std::vector<SkillOffer> skills;
        bool pass = false;
        bool faction_chat = false;
        bool game_chat = false;
        bool end_speech = false;
        Candidacy candidacy = Candidacy::unavailable;
        std::optional<SeatTargets> ballot;
        std::vector<DecisionOffer> decisions;
    };

    // Valid only until the next mutation on the owner worker. Decisions can resolve to a skill.
    struct ValidatedAction {
        PlayerAction action;
        std::shared_ptr<SkillState> instance;
        std::size_t index{}; // Ballot or collaboration index.
    };

    /** @brief Read-only rules shared by the owner worker and private projection. */
    class ActionRules {
    public:
        /** @brief Bind to a match for a synchronous query. @param game Owner-thread match. */
        explicit ActionRules(const Game& game) noexcept : g(game) {}
        /** @brief Describe visible options. @param actor Dealt seat. @return Its current offers. */
        ActionMenu menu(SeatId actor) const;
        /** @brief Describe one current decision. @param actor Dealt seat. @param id Decision in this window.
         * @return The seat's offer with empty choices if no response is available. */
        DecisionOffer describe_decision(SeatId actor, DecisionId id) const;
        /** @brief Default successor after a window closes. @param phase Input phase. @return Scheduled step. Throws on a non-input phase. */
        static FlowStep closing_step(Phase phase);
        /** @brief Identify a speech window including last words. @param phase Current phase. @return Whether it has a speaker. */
        static bool is_speech(Phase phase) noexcept;
        /** @brief Identify a voting window. @param phase Current phase. @return Whether ballots can be cast. */
        static bool is_ballot(Phase phase) noexcept;
        /** @brief Resolve a command without consuming it. @param actor Verified seat. @param input Untrusted action. @param out Resolved action on success. @return Exact rejection or none. */
        CommandError validate(SeatId actor, const PlayerAction& input, ValidatedAction& out) const;
        /** @brief Check an outstanding obligation independently of optional actions. @param actor Dealt seat. @return True if this seat still holds the window open. */
        bool needs_response(SeatId actor) const;
        /** @brief Determine whether the current window must remain open. @return True while a response is outstanding. */
        bool awaiting_input() const;
        /** @brief Check voter eligibility when opening and accepting a ballot. @param actor Dealt seat. @param voting Election and current round. @return True if the seat has voting rights. */
        bool eligible_voter(SeatId actor, const VoteState& voting) const;
        /** @brief Resolve a chat channel and recipients. @param actor Sender. @param invitation Optional collaboration. @param message Routing output. @return Rejection or none. */
        CommandError audience(SeatId actor, std::optional<DecisionId> invitation, ChatMessage& message) const;
        /** @brief Identify required night selections. @param id Scheduled skill. @return Whether to disallow pass and supply a timeout target. */
        static bool mandatory(SkillId id) { return skill_definition(id).timeout == SkillTimeout::random_target; }
        /** @brief Find timeout targets after a possible departure. @param actor Owner. @param skill Required instance. @return Legal seats with a living effective target. */
        std::vector<SeatId> default_targets(SeatId actor, const std::shared_ptr<SkillState>& skill) const;

    private:
        const Game& g;
        enum class WindowKind : std::uint8_t { ordinary,
                                               speech,
                                               ballot,
                                               skill,
                                               SIZE };
        struct WindowPolicy {
            bool (ActionRules::*needs)(SeatId) const;
            FlowStep next;
            WindowKind kind = WindowKind::ordinary;
        };
        static WindowPolicy policy(Phase phase) noexcept;
        bool needs_night(SeatId actor) const;
        bool needs_signup(SeatId actor) const;
        bool needs_collaboration(SeatId actor) const;
        bool needs_skill(SeatId actor) const;
        bool needs_badge(SeatId actor) const;
        bool needs_ballot(SeatId actor) const;
        bool needs_personal_choice(SeatId actor) const;
        bool separate_skill() const noexcept;
        bool speaking(SeatId actor) const;
        Candidacy candidacy(SeatId actor) const;
        CommandError ballot(SeatId actor, std::size_t& index) const;
        CommandError invitation(SeatId actor, DecisionId id, std::size_t& index) const;
        CommandError decision(SeatId actor, const DecisionResponse& answer, ValidatedAction& out) const;
        CommandError pass_error(SeatId actor, std::vector<SkillOffer>* offers = nullptr) const;
        std::optional<SkillOffer> skill_options(SeatId actor, const std::shared_ptr<SkillState>& instance) const;
        CommandError validate_skill(SeatId actor, const UseSkill& action, const std::shared_ptr<SkillState>& instance) const;
        CommandError skill_eligibility(SeatId actor, const std::shared_ptr<SkillState>& instance) const;
        CommandError validate_targets(SeatId actor, const UseSkill& action, const SkillState& instance, bool single_candidate) const;
        bool helper_available(SeatId seat, const SkillState& instance) const;
        std::shared_ptr<SkillState> select_skill(SeatId actor, const UseSkill& action, CommandError& error) const;
        bool has_concealed_night_targets() const noexcept;
        bool selection_allowed_by_history(SeatId actor, const SkillState& instance, SeatId selected) const;
        bool shares_merchant_targets(SeatId actor, const SkillState& instance) const;
        TargetPolicy target_policy(SeatId actor, const SkillState& instance) const;
    };
} // namespace game_logic
