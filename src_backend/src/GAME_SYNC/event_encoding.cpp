#include "encoding.hpp"
#include "projection.hpp"

namespace game_sync {
    using namespace game_logic;
    using namespace wire;
    namespace {
        struct ReportEncoder {
            Json& k;

            void operator()(const InspectionReport& inspection) const {
                k["target"] = inspection.target;
                if (inspection.observed_role) k["role"] = role_name(*inspection.observed_role);
                if (inspection.observed_faction) k["faction"] = *inspection.observed_faction;
                if (inspection.paired_target) k["paired_target"] = *inspection.paired_target;
                if (inspection.contains_wolf) k["contains_wolf"] = *inspection.contains_wolf;
            }
            void operator()(const WitchWounds& wounds) const {
                k["kind"] = "witch_wounds";
                k["targets"] = seats(wounds.targets);
            }
            void operator()(const PrivateSkillUse& use) const {
                k["kind"] = "skill_choice";
                k["skill"] = use.skill;
                k["skill_instance_id"] = std::to_string(use.wire_id);
                k["source"] = source(use.origin, use.granted_by);
                k["targets"] = seats(use.selected_targets);
                if (use.helpers.count) k["helpers"] = seats(use.helpers);
                if (!use.selected_skill.empty()) k["selected_skill"] = use.selected_skill;
                if (use.direction != Choice::none) k["direction"] = game_def::choice_name(use.direction);
            }
            void operator()(const SkillReceived& receipt) const {
                k["kind"] = "skill_received";
                k["skill"] = receipt.skill;
                k["skill_instance_id"] = std::to_string(receipt.wire_id);
            }
            void operator()(const CooperativePoisonResult& result) const {
                k["kind"] = "cooperative_poison_result";
                k["target"] = result.selected_target;
                k["approved"] = result.approved;
            }
        };
        struct EventEncoder {

            Json operator()(const WindowOpened& w) const {
                return {{"event", "window_opened"}, {"window_id", std::to_string(w.window)}, {"phase", PHASES[static_cast<unsigned>(w.phase)]}, {"day", w.day}, {"night", w.night}, {"speaker", w.speaker}};
            }
            Json operator()(const DeathAnnounced& death) const {
                return {{"event", "death"}, {"seat", death.seat}};
            }
            Json operator()(const Learned& result) const {
                auto body = learned(result.value);
                body["event"] = "knowledge";
                return body;
            }

            Json operator()(const CardRevealed& card) const {
                return {{"event", "card_revealed"}, {"seat", card.seat}, {"role", role_name(card.role)}};
            }
            Json operator()(const CardDealt& card) const {
                return {{"event", "card_dealt"}, {"role", role_name(card.role)}};
            }
            Json operator()(const PublicSkillUsed& ability) const {
                return {{"event", "public_skill_used"}, {"window_id", std::to_string(ability.window)}, {"skill", ability.skill}, {"actor", ability.actor}, {"targets", seats(ability.targets)}};
            }
            Json operator()(const VoteResult& verdict) const {
                return {{"event", "vote_result"}, {"window_id", std::to_string(verdict.window)}, {"kind", verdict.kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", verdict.round}, {"result", verdict.result}, {"seats", seats(verdict.seats)}};
            }
            Json operator()(const BadgeChanged& badge) const {
                return {{"event", "badge_changed"}, {"window_id", std::to_string(badge.window)}, {"previous", badge.previous}, {"holder", badge.holder}, {"reason", badge.reason}};
            }
            Json operator()(const CrowVotesAdded& bonus) const {
                return {{"event", "crow_votes_added"}, {"window_id", std::to_string(bonus.window)}, {"round", bonus.round}, {"target", bonus.target}, {"extra_votes", bonus.extra_votes}};
            }
            Json operator()(const BallotsPublished& event) const {
                const auto& vote = event.vote;
                Json ballots = Json::array();
                for (const auto& rec : vote.votes)
                    ballots.push_back({{"seat", rec.voter}, {"target", rec.target}, {"weight", rec.weight_units}, {"submission", rec.submission == VoteSubmission::cast ? "cast" : rec.submission == VoteSubmission::pending ? "pending"
                                                                                                                                                                                                                             : "abstained"}});
                return {{"event", "ballots"}, {"window_id", std::to_string(vote.window_id)}, {"kind", vote.kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", vote.round}, {"votes", std::move(ballots)}};
            }
        };
    } // namespace
    Json wire::learned(const Knowledge& item) {
        Json k{{"window_id", std::to_string(item.learned_in)}, {"day", item.day}, {"night", item.night}};
        std::visit(ReportEncoder{k}, item.report);
        return k;
    }
    Json Projection::encode(const RuleEvent& event) {
        return std::visit(EventEncoder{}, event);
    }
} // namespace game_sync
