#pragma once

#include <map>
#include <set>

#include "../game_state.hpp"
#include "../rule_events.hpp"
#include "death_batch.hpp"
#include "resolution_state.hpp"

namespace game_logic {
    // A new skill may share an existing defense or link without impersonating its source.
    enum class Defense { guard,
                         antidote,
                         shelter,
                         dream,
                         SIZE };
    enum class LinkKind { dream,
                          charm,
                          substitute,
                          fate,
                          SIZE };
    enum class ModifierKind { amplify,
                              weaken };

    struct Protection {
        SeatId actor{};
        SeatId target{};
        Defense kind;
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
        /** @brief Check this night's protection. @param cause Incoming cause. @param bypass Whether the effect pierces defenses. @return True if this hit is stopped. */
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
    };
    struct Link {
        SeatId actor{};
        SeatTargets targets;
        LinkKind kind;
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
    struct Modifier {
        SeatId caster, target;
        RoleId origin_role;
        SkillId skill;
        ModifierKind kind;
        bool cancelled = false;
    };

    // Night inputs span several windows. Keep dawn data through the last possible rescue.
    struct NightState {
        std::map<WindowId, NightStep> windows;
        std::size_t index = 0;
        std::multimap<SeatId, std::shared_ptr<const SkillInvocation>> intents;
        std::optional<SeatId> wolf_target;
        std::optional<SeatId> selected_wolf_target;
        bool raven_unlocked = false;
        bool team_knife_settled = false;
        bool dawn_committed = false;
        std::vector<DeathSource> attacks;
        std::vector<Protection> protections;
        std::vector<SecretBody> secret_bodies;
        std::array<NightProtection, MAX_PLAYERS> dawn_protections{};
        std::vector<DawnReplacement> dawn_replacements;
        std::vector<Collaboration> collaborations;
        std::set<SeatId> suppressed;
        std::set<SeatId> disrupted_wolves;
        std::set<SeatId> amplified;
        std::set<SeatId> knife_immune;
        std::vector<Modifier> modifiers;
        std::vector<std::pair<SeatId, SeatId>> devoured_targets;
        std::map<SeatId, std::weak_ptr<SkillState>> reflections;
        std::map<SeatId, SeatId> exchanges;
        std::map<SeatId, RoleId> pending_copies;
        SeatTargets mist_targets;
        bool wolf_pack_feared = false;
        bool team_attack_weakened = false;
        std::array<bool, MAX_PLAYERS> dawn_survivors{};
        bool deferred_dawn = false;
        bool resume_after_alchemy = false;
    };

    // Replaced on every open, including windows skipped before publication.
    struct WindowState {
        std::optional<TimePoint> deadline;
        std::vector<PendingDecision> decisions;
        TimePoint started{};
        std::map<SeatId, std::set<std::uint64_t>> passed;
        std::optional<SeatId> choice_actor;
        std::shared_ptr<SkillState> choice_skill;
        std::optional<WindowOpened> opening;
        std::size_t opening_event_index = 0;
    };

    // An interrupted election can span nights. Only a new signup clears the responses.
    struct ElectionState {
        std::set<SeatId> candidates;
        std::set<SeatId> registered;
        SeatTargets signup_answers;
        bool pending = false;
        std::uint8_t explosions = 0;
    };

    // Reset before the first night action: a crow can alter the upcoming ballot.
    struct DayState {
        std::optional<VoteState> voting;
        std::optional<SpeechState> speaking;
        std::array<unsigned, MAX_PLAYERS> crow_votes{};
        bool prince_offered = false;
        std::optional<VoteState> completed_vote;
        Choice direction = Choice::clockwise;
        Phase suspended_phase = Phase::day_speech;
        std::optional<SpeechState> suspended_speech;
        bool resolving_exile = false;
        VoteKind vote_kind = VoteKind::exile;
        std::set<std::uint64_t> offered_instances;
    };

    // Each effect expires by its own rule, independently of window and night resets.
    struct PersistentEffects {
        std::vector<Link> links;
        std::vector<Servant> servants;
        std::set<SeatId> exchanged_seats;
        std::uint16_t sealed_night = 0;
        std::optional<SeatId> previous_exile;
        std::optional<bool> bear_roared;
    };
} // namespace game_logic
