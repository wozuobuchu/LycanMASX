#include "encoding.hpp"
#include "projection.hpp"
#include "reader.hpp"

namespace game_sync {
    using namespace game_logic;
    using namespace wire;
    namespace {
        Json skill_action(const SkillOffer& offer) {
            const auto& instance = offer.instance;
            Json result{{"action", "use_skill"}, {"skill_instance_id", std::to_string(instance.wire_id)}, {"skill", skill_definition(instance.skill_id).key}, {"source", source(instance)}, {"min_targets", offer.minimum}, {"max_targets", offer.maximum}, {"candidates", offer.candidates}};
            for (const auto id : offer.gifts)
                result["selected_skills"].push_back(skill_definition(id).key);
            if (offer.helper_count) {
                result["helper_count"] = offer.helper_count;
                result["helpers"] = offer.helpers;
            }
            return result;
        }

        void encode_decisions(const ActionMenu& menu, Json& out) {
            auto& actions = out["actions"];
            for (const auto& offer : menu.decisions) {
                if (offer.chat) {
                    actions.push_back({{"action", "game_chat"}, {"channel", "collaboration"}, {"decision_id", std::to_string(offer.id)}});
                    out["chat"]["collaboration"] = "write";
                }
                if (offer.choices.empty()) continue;
                Json action{{"action", "decision"}, {"decision_id", std::to_string(offer.id)}, {"min_targets", 0}, {"max_targets", 0}, {"candidates", Json::array()}};
                for (auto choice : offer.choices)
                    action["choices"].push_back(game_def::choice_name(choice));
                if (offer.target) {
                    action["target"] = *offer.target;
                    action["helpers"] = seats(offer.helpers);
                }
                if (offer.recipients && !offer.recipients->empty()) {
                    action["min_targets"] = action["max_targets"] = 1;
                    action["candidates"] = *offer.recipients;
                }
                if (offer.skill) {
                    action.update(skill_action(*offer.skill));
                    action["action"] = "decision";
                }
                actions.push_back(std::move(action));
            }
        }

        struct SubmissionEncoder {
            Json operator()(const SubmittedSkill& use) const {
                Json entry{{"action", "use_skill"}, {"skill", skill_definition(use.skill).key}, {"targets", seats(use.targets)}};
                if (use.instance) {
                    entry["source"] = source(*use.instance);
                    entry["skill_instance_id"] = std::to_string(use.instance->wire_id);
                }
                if (use.gift) entry["selected_skill"] = skill_definition(*use.gift).key;
                if (use.helpers.count) entry["helpers"] = seats(use.helpers);
                return entry;
            }
            Json operator()(const CastVote& vote) const { return {{"action", "vote"}, {"target", vote.target}}; }
            Json operator()(PassAction) const { return {{"action", "pass"}, {"scope", "remaining"}}; }
            Json operator()(const DecisionResponse& answer) const {
                return {{"action", "decision"}, {"decision_id", std::to_string(answer.decision_id)}, {"choice", game_def::choice_name(answer.choice)}};
            }
            Json operator()(SheriffCandidacy answer) const { return {{"action", "sheriff_candidacy"}, {"standing", answer.standing}}; }
        };
    } // namespace

    void Projection::player(const Game& g, SeatId actor, Json& out, KnowledgeCache* cache) {
        const auto owner = g.player_view(actor);
        out["role"] = role_name(owner.role);
        out["dealt_role"] = role_name(owner.dealt_role);
        if (owner.observed) out["observed_role"] = role_name(*owner.observed);
        out["faction"] = owner.faction;
        if (owner.winning_faction) out["winning_faction"] = *owner.winning_faction;
        out["known_wolves"] = seats(owner.known_wolves);
        out["mutual_wolves"] = seats(owner.mutual_wolves);
        out["idol"] = owner.idol;
        out["copy_source"] = owner.copy_source;
        if (owner.last_sequence) out["last_sequence"] = std::to_string(*owner.last_sequence);
        if (cache) {
            while (cache->count < owner.knowledge.size())
                cache->append(learned(owner.knowledge[cache->count]).dump());
        } else {
            auto& knowledge = out["knowledge"] = Json::array();
            for (const auto& item : owner.knowledge)
                knowledge.push_back(learned(item));
        }

        if (owner.sees_knife) out["team_attack_target"] = owner.knife;
        if (owner.rescue_targets) out["rescue_targets"] = seats(*owner.rescue_targets);
        auto& skills = out["skills"] = Json::array();
        for (const auto& skill : owner.skills) {
            const auto& identity = skill.identity;
            skills.push_back({{"skill_instance_id", std::to_string(identity.wire_id)}, {"skill", skill_definition(identity.skill_id).key}, {"source", source(identity)}, {"remaining", skill.remaining}, {"used_targets", seats(skill.used)}, {"previous_targets", seats(skill.previous)}, {"last_used_night", skill.last_night}, {"enhanced", skill.enhanced}});
        }
        if (!owner.menu) return;
        const auto& menu = *owner.menu;
        auto& actions = out["actions"];
        for (const auto& offer : menu.skills)
            actions.push_back(skill_action(offer));
        auto& submitted = out["submitted"] = Json::array();
        for (const auto& item : owner.submitted)
            submitted.push_back(std::visit(SubmissionEncoder{}, item));
        if (owner.pack_votes) {
            auto& votes = out["wolf_attack_votes"] = Json::array();
            for (const auto& vote : *owner.pack_votes)
                votes.push_back({{"seat", vote.voter}, {"target", vote.target}});
        }
        if (menu.pass)
            actions.push_back({{"action", "pass"}, {"scope", "remaining"}});
        if (menu.faction_chat) {
            out["chat"]["faction"] = "write";
            actions.push_back({{"action", "game_chat"}, {"channel", "faction"}});
        }
        if (menu.end_speech) actions.push_back({{"action", "end_speech"}});
        if (menu.game_chat) {
            actions.push_back({{"action", "game_chat"}, {"channel", "game"}});
            out["chat"]["game"] = "write";
        }
        if (menu.candidacy == Candidacy::signup) {
            actions.push_back({{"action", "sheriff_candidacy"}, {"standing", {true, false}}});
        } else if (menu.candidacy == Candidacy::withdraw)
            actions.push_back({{"action", "sheriff_candidacy"}, {"standing", {false}}});
        if (menu.ballot) {
            auto candidates = seats(*menu.ballot);
            candidates.push_back(nullptr);
            actions.push_back({{"action", "vote"}, {"candidates", std::move(candidates)}});
        }
        encode_decisions(menu, out);
    }

} // namespace game_sync
