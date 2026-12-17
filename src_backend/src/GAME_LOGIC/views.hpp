#pragma once
#include "rules/action_rules.hpp"
#include <span>

namespace game_logic {
    struct PublicSeat {
        SeatId seat;
        PlayerId id;
        bool alive;
        std::optional<RoleId> revealed;
    };
    struct PublicVote {
        VoteKind kind;
        std::uint16_t round;
        SeatTargets candidates;
    };
    struct DealtCard {
        SeatId seat;
        PlayerId id;
        RoleId role;
    };
    struct OutcomeView {
        EndReason reason;
        std::span<const FactionId> factions;
        std::span<const PlayerId> winners;
        std::optional<std::vector<DealtCard>> cards;
    };
    struct PublicView {
        GameId id;
        PhaseState phase;
        SheriffState sheriff;
        std::optional<bool> bear_roared;
        std::optional<NightStep> night_step;
        SeatTargets candidates;
        std::optional<SpeechState> speech;
        std::optional<PublicVote> vote;
        std::vector<PublicSeat> participants;
        std::optional<OutcomeView> outcome;
    };

    struct OwnedSkill {
        VisibleSkill identity;
        std::optional<std::uint16_t> remaining;
        SeatTargets used, previous;
        std::optional<std::uint16_t> last_night;
        bool enhanced;
    };
    struct SubmittedSkill {
        SkillId skill;
        SeatTargets targets;
        std::optional<VisibleSkill> instance;
        std::optional<SkillId> gift;
        SeatTargets helpers;
    };
    struct PackVote {
        SeatId voter;
        std::optional<SeatId> target;
    };
    using Submission = std::variant<SubmittedSkill, PassAction, CastVote, DecisionResponse, SheriffCandidacy>;

    // Only immutable history is borrowed. This view never crosses the worker boundary.
    struct PlayerView {
        RoleId role, dealt_role;
        FactionId faction;
        std::optional<FactionId> winning_faction;
        std::optional<RoleId> observed;
        SeatTargets known_wolves, mutual_wolves;
        std::optional<SeatId> idol, copy_source;
        std::optional<std::uint64_t> last_sequence;
        std::span<const Knowledge> knowledge;
        std::vector<OwnedSkill> skills;
        // A disclosed empty knife and a hidden knife have different wire representations.
        bool sees_knife = false;
        std::optional<SeatId> knife;
        std::optional<SeatTargets> rescue_targets;
        std::optional<std::vector<PackVote>> pack_votes;
        std::optional<ActionMenu> menu;
        std::vector<Submission> submitted;
    };
} // namespace game_logic
