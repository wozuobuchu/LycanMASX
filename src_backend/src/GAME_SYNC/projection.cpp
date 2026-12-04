#include "projection.hpp"
#include "room_feed.hpp"

#include <algorithm>

namespace game_sync {
    using namespace game_logic;
    using game_def::Json;
    namespace {
        constexpr std::string_view PHASES[]{"preparation", "dealing", "night_actions", "night_resolution", "sheriff_signup", "sheriff_speech", "sheriff_vote", "dawn", "day_speech", "exile_vote", "tie_speech", "tie_vote", "death_skill", "last_words", "badge_transfer", "finished", "speech_order", "collaboration", "before_exile", "after_vote", "alchemy"};
        constexpr std::string_view STEPS[]{"guard", "wolves", "seer", "witch", "fear", "devour", "exchange", "redirect", "modifiers", "idol", "copy", "grant", "transfer", "dream", "bindings", "extra_attack", "hunt", "mist"};
        constexpr std::string_view ORIGINS[]{"role", "granted", "copied", "template_specific", "borrowed"};
        constexpr std::string_view REASONS[]{"victory", "administrator_abort", "room_closed", "no_participants", "resource_failure", "round_limit_draw"};
        std::string_view role_name(RoleId role) {
            for (const auto& entry : ROLE_CATALOG)
                if (entry.id == role) return entry.key;
            return {};
        }
        Json seats(const SeatTargets& targets) {
            return std::vector<SeatId>(targets.seats.begin(), targets.seats.begin() + targets.count);
        }
        bool speech(Phase p) {
            return p == Phase::day_speech || p == Phase::sheriff_speech || p == Phase::tie_speech || p == Phase::last_words;
        }
        Json source(SkillOrigin origin, std::optional<SeatId> granted_by) {
            Json result{{"origin", ORIGINS[static_cast<unsigned>(origin)]}};
            if (granted_by) result["seat"] = *granted_by;
            return result;
        }
        Json learned(const Knowledge& item) {
            Json k{{"window_id", std::to_string(item.learned_in)}, {"day", item.day}, {"night", item.night}};
            if (const auto* inspection = std::get_if<InspectionReport>(&item.report)) {
                k["target"] = inspection->target;
                if (inspection->observed_role) k["role"] = role_name(*inspection->observed_role);
                if (inspection->observed_faction) k["faction"] = *inspection->observed_faction;
                if (inspection->paired_target) k["paired_target"] = *inspection->paired_target;
                if (inspection->contains_wolf) k["contains_wolf"] = *inspection->contains_wolf;
            } else if (const auto* wounds = std::get_if<WitchWounds>(&item.report)) {
                k["kind"] = "witch_wounds";
                k["targets"] = seats(wounds->targets);
            } else if (const auto* use = std::get_if<PrivateSkillUse>(&item.report)) {
                k["kind"] = "skill_choice";
                k["skill"] = use->skill;
                k["skill_instance_id"] = std::to_string(use->wire_id);
                k["source"] = source(use->origin, use->granted_by);
                k["targets"] = seats(use->selected_targets);
                if (use->helpers.count) k["helpers"] = seats(use->helpers);
                if (!use->selected_skill.empty()) k["selected_skill"] = use->selected_skill;
                if (use->direction != Choice::none) k["direction"] = use->direction == Choice::clockwise ? "clockwise" : "counterclockwise";
            } else if (const auto* receipt = std::get_if<SkillReceived>(&item.report)) {
                k["kind"] = "skill_received";
                k["skill"] = receipt->skill;
                k["skill_instance_id"] = std::to_string(receipt->wire_id);
            } else {
                const auto& result = std::get<CooperativePoisonResult>(item.report);
                k["kind"] = "cooperative_poison_result";
                k["target"] = result.selected_target;
                k["approved"] = result.approved;
            }
            return k;
        }
        Json source(const SkillState& instance) {
            return source(instance.origin, instance.visible_source_seat());
        }
    } // namespace
    Json Projection::encode(const RuleEvent& event) {
        if (const auto* w = std::get_if<WindowOpened>(&event))
            return {{"event", "window_opened"}, {"window_id", std::to_string(w->window)}, {"phase", PHASES[static_cast<unsigned>(w->phase)]}, {"day", w->day}, {"night", w->night}, {"speaker", w->speaker}};
        if (const auto* death = std::get_if<DeathAnnounced>(&event))
            return {{"event", "death"}, {"seat", death->seat}};
        if (const auto* result = std::get_if<Learned>(&event)) {
            auto body = learned(result->value);
            body["event"] = "knowledge";
            return body;
        }
        if (const auto* card = std::get_if<CardRevealed>(&event)) return {{"event", "card_revealed"}, {"seat", card->seat}, {"role", role_name(card->role)}};
        if (const auto* card = std::get_if<CardDealt>(&event)) return {{"event", "card_dealt"}, {"role", role_name(card->role)}};
        if (const auto* ability = std::get_if<PublicSkillUsed>(&event))
            return {{"event", "public_skill_used"}, {"window_id", std::to_string(ability->window)}, {"skill", ability->skill}, {"actor", ability->actor}, {"targets", seats(ability->targets)}};
        if (const auto* verdict = std::get_if<VoteResult>(&event))
            return {{"event", "vote_result"}, {"window_id", std::to_string(verdict->window)}, {"kind", verdict->kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", verdict->round}, {"result", verdict->result}, {"seats", seats(verdict->seats)}};
        if (const auto* badge = std::get_if<BadgeChanged>(&event))
            return {{"event", "badge_changed"}, {"window_id", std::to_string(badge->window)}, {"previous", badge->previous}, {"holder", badge->holder}, {"reason", badge->reason}};
        if (const auto* bonus = std::get_if<CrowVotesAdded>(&event))
            return {{"event", "crow_votes_added"}, {"window_id", std::to_string(bonus->window)}, {"round", bonus->round},
                    {"target", bonus->target}, {"extra_votes", bonus->extra_votes}};
        const auto& vote = std::get<BallotsPublished>(event).vote;
        Json ballots = Json::array();
        for (const auto& rec : vote.votes)
            ballots.push_back({{"seat", rec.voter}, {"target", rec.target}, {"weight", rec.weight_units}, {"submission", rec.submission == VoteSubmission::cast ? "cast" : rec.submission == VoteSubmission::pending ? "pending"
                                                                                                                                                                                                                     : "abstained"}});
        return {{"event", "ballots"}, {"window_id", std::to_string(vote.window_id)}, {"kind", vote.kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", vote.round}, {"votes", std::move(ballots)}};
    }
    Json Projection::outcome(const Game& g) {
        const auto& end = *g.state_.outcome;
        Json out{{"event", "game_ended"}, {"reason", REASONS[static_cast<unsigned>(end.reason)]}};
        if (g.status() == GameStatus::finished) {
            out["winning_factions"] = end.winning_factions;
            auto& winners = out["winning_players"] = Json::array();
            for (auto id : end.winning_players)
                winners.push_back(std::to_string(id));
            auto& cards = out["cards"] = Json::array();
            for (const auto& [seat, id] : g.seats_)
                cards.push_back({{"seat", seat}, {"user_id", std::to_string(id)}, {"role", role_name(g.player(seat).dealt_role)}});
        }
        return out;
    }
    Json Projection::room(const Game& g) {
        const auto& p = g.state_.phase;
        Json result{{"game_id", std::to_string(g.identity())}, {"window_id", std::to_string(g.window())}, {"phase", PHASES[static_cast<unsigned>(p.phase)]}, {"day", p.day}, {"night", p.night}, {"sheriff", g.state_.sheriff.holder}, {"badge_discarded", g.state_.sheriff.discarded}, {"candidates", g.sheriff_election_window() ? Json(g.candidates_) : Json::array()}, {"speaker", speech(p.phase) ? g.current_actor() : std::nullopt}, {"bear_roared", g.bear_roared_}};
        if (p.phase == Phase::night_actions) result["night_step"] = STEPS[static_cast<unsigned>(g.night_steps_[g.night_index_])];
        result["speech"] = nullptr;
        result["vote"] = nullptr;
        if (speech(p.phase) && g.current_actor()) {
            const auto current = *g.current_actor();
            std::vector<SeatId> order{current};
            std::size_t index = 0;
            if (g.state_.speaking) {
                const auto& turn = *g.state_.speaking;
                index = turn.next_index;
                order.assign(turn.order.seats.begin(), turn.order.seats.begin() + index + 1);
                for (std::size_t i = index + 1; i < turn.order.count; ++i)
                    if (g.eligible_speaker(turn.order.seats[i], p.phase)) order.push_back(turn.order.seats[i]);
            }
            result["speech"] = {{"order", order}, {"index", index}, {"current", current}, {"next", index + 1 < order.size() ? Json(order[index + 1]) : Json(nullptr)}};
        }
        if (g.state_.voting && (p.phase == Phase::sheriff_vote || p.phase == Phase::exile_vote || p.phase == Phase::tie_vote || p.phase == Phase::tie_speech)) {
            const auto& voting = *g.state_.voting;
            auto candidates = p.phase == Phase::tie_speech ? Json(g.pk_candidates()) : seats(voting.candidates);
            result["vote"] = {{"kind", voting.kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", p.phase == Phase::tie_speech ? 1 : voting.round}, {"candidates", std::move(candidates)}};
        }
        auto& participants = result["participants"] = Json::array();
        for (const auto& [seat, id] : g.seats_) {
            const auto& player = g.player(seat);
            Json visible{{"seat", seat}, {"user_id", std::to_string(id)}, {"alive", !player.death_announced}};
            if (player.role_revealed) visible["role"] = role_name(player.current_role);
            participants.push_back(std::move(visible));
        }
        if (g.state_.outcome) result["outcome"] = outcome(g);
        return result;
    }
    Json Projection::skill_action(const Game& g, SeatId actor, const std::shared_ptr<SkillState>& instance) {
        auto options = g.skill_options(actor, instance);
        if (!options) return {};
        Json result{{"action", "use_skill"}, {"skill_instance_id", std::to_string(instance->wire_id)}, {"skill", g.definition_.skills->at(instance->skill_id).key}, {"source", source(*instance)}, {"min_targets", options->minimum}, {"max_targets", options->maximum}, {"candidates", std::move(options->candidates)}};
        if (instance->skill_id == SkillId::grant_skill)
            for (auto id : MERCHANT_GIFTS)
                result["selected_skills"].push_back(g.definition_.skills->at(id).key);
        if (options->helper_count) {
            result["helper_count"] = options->helper_count;
            result["helpers"] = std::move(options->helpers);
        }
        return result;
    }
    void Projection::player(const Game& g, SeatId actor, Json& out, KnowledgeCache* cache) {
        const auto& owner = g.player(actor);
        const auto phase = g.phase();
        out["role"] = role_name(owner.current_role);
        out["dealt_role"] = role_name(owner.dealt_role);
        if (owner.copy_source) out["observed_role"] = role_name(owner.observed_role);
        out["faction"] = owner.faction;
        // An idol changes personal victory without revealing the idol's faction during play.
        if (g.state_.outcome && g.state_.outcome->reason == EndReason::victory) out["winning_faction"] = owner.winning_faction;
        out["known_wolves"] = seats(owner.known_wolves);
        auto& team = out["mutual_wolves"] = Json::array();
        for (const auto& [other, id] : g.seats_) {
            (void)id;
            if (owner.known_wolves.contains(other) && g.player(other).known_wolves.contains(actor)) team.push_back(other);
        }
        out["idol"] = owner.selected_idol;
        out["copy_source"] = owner.copy_source;
        if (owner.last_command_sequence) out["last_sequence"] = std::to_string(*owner.last_command_sequence);
        if (cache) {
            while (cache->count < owner.knowledge.size())
                cache->append(learned(owner.knowledge[cache->count]).dump());
        } else {
            auto& knowledge = out["knowledge"] = Json::array();
            for (const auto& item : owner.knowledge)
                knowledge.push_back(learned(item));
        }
        if (g.status() == GameStatus::running && g.team_knife_settled_ && g.election_eligible(actor) &&
            g.skill_ready(actor, SkillId::alchemical_antidote, true))
            out["team_attack_target"] = g.wolf_target_;
        if (phase == Phase::night_actions && g.night_steps_[g.night_index_] == NightStep::witch) {
            for (auto it = owner.knowledge.rbegin(); it != owner.knowledge.rend() && it->learned_in == g.window(); ++it)
                if (const auto* wounds = std::get_if<WitchWounds>(&it->report)) {
                    out["rescue_targets"] = seats(wounds->targets);
                    break;
                }
        }
        auto& skills = out["skills"] = Json::array();
        auto& actions = out["actions"];
        const bool active = g.status() == GameStatus::running;
        const bool separate = phase == Phase::death_skill || phase == Phase::before_exile || phase == Phase::after_vote || phase == Phase::alchemy;
        bool optional_action = false;
        bool mandatory_action = false;
        Json offered;
        for (const auto& skill : owner.skills) {
            const auto& selections = skill->selections;
            skills.push_back({{"skill_instance_id", std::to_string(skill->wire_id)}, {"skill", g.definition_.skills->at(skill->skill_id).key}, {"source", source(*skill)}, {"remaining", skill->remaining_uses}, {"used_targets", seats(selections.used_targets)}, {"previous_targets", seats(selections.previous_targets)}, {"last_used_night", selections.last_selected_night}, {"enhanced", skill->enhanced}});
            if (!active) continue;
            auto action = skill_action(g, actor, skill);
            if (action.is_null()) continue;
            if (phase == Phase::night_actions) {
                if (skill->skill_id == SkillId::dream || skill->skill_id == SkillId::choose_idol)
                    mandatory_action = true;
                else
                    optional_action = true;
            }
            if (separate)
                offered = std::move(action);
            else
                actions.push_back(std::move(action));
        }
        // Alchemy offers live rescue choices; a prior rescue or departure can remove the knife.
        if (phase == Phase::alchemy && g.choice_actor_ == actor)
            out["rescue_targets"] = offered.is_null() ? Json::array() : offered.at("candidates");
        if (!active) return;
        auto& submitted = out["submitted"] = Json::array();
        if (phase == Phase::night_actions) {
            for (const auto& [seat, intent] : g.intents_) {
                if (seat != actor || intent->window_id != g.window()) continue;
                Json entry{{"action", "use_skill"}, {"skill", g.definition_.skills->at(intent->skill_id).key}, {"targets", seats(intent->selected_targets)}};
                if (const auto instance = intent->skill.lock()) {
                    entry["source"] = source(*instance);
                    entry["skill_instance_id"] = std::to_string(instance->wire_id);
                }
                if (intent->selected_skill) entry["selected_skill"] = g.definition_.skills->at(*intent->selected_skill).key;
                if (intent->helpers.count) entry["helpers"] = seats(intent->helpers);
                submitted.push_back(std::move(entry));
            }
            if (g.passed_.contains(actor)) submitted.push_back({{"action", "pass"}, {"scope", "remaining"}});
        }
        if (g.state_.voting && g.state_.voting->window_id == g.window() &&
            (phase == Phase::sheriff_vote || phase == Phase::exile_vote || phase == Phase::tie_vote))
            for (const auto& vote : g.state_.voting->votes)
                if (vote.voter == actor && vote.submission != VoteSubmission::pending)
                    submitted.push_back({{"action", "vote"}, {"target", vote.target}});
        if (phase == Phase::collaboration)
            for (const auto& group : g.collaborations_) {
                const auto answer = group.responses.find(actor);
                if (answer != group.responses.end() && answer->second.choice != Choice::none)
                    submitted.push_back({{"action", "decision"}, {"decision_id", std::to_string(group.decision_id)}, {"choice", answer->second.choice == Choice::accept ? "accept" : "reject"}});
            }
        if (optional_action && !mandatory_action)
            actions.push_back({{"action", "pass"}, {"scope", "remaining"}});
        if ((phase == Phase::night_actions || phase == Phase::collaboration) && owner.faction == WOLF_FACTION && g.alive(actor)) {
            const bool voting = g.night_skill(SkillId::wolf_attack);
            bool has_packmate = false;
            for (const auto& [seat, id] : g.seats_) {
                (void)id;
                if (!g.living_packmates(actor, seat)) continue;
                has_packmate = true;
                if (!voting) break;
                auto& votes = out["wolf_attack_votes"];
                if (votes.is_null()) votes = Json::array();
                const auto [first, last] = g.intents_.equal_range(seat);
                bool voted = false;
                for (auto it = first; it != last; ++it) {
                    const auto& intent = *it->second;
                    if (intent.window_id != g.window() || intent.skill_id != SkillId::wolf_attack) continue;
                    votes.push_back({{"seat", seat}, {"target", intent.targets.seats[0]}});
                    voted = true;
                }
                if (!voted && g.passed_.contains(seat)) votes.push_back({{"seat", seat}, {"target", nullptr}});
            }
            if (has_packmate) {
                out["chat"]["faction"] = "write";
                actions.push_back({{"action", "game_chat"}, {"channel", "faction"}});
            }
        }
        if (speech(phase) && g.current_actor() == actor) {
            actions.push_back({{"action", "end_speech"}});
            actions.push_back({{"action", "game_chat"}, {"channel", "game"}});
            out["chat"]["game"] = "write";
        }
        if (phase == Phase::sheriff_signup && g.election_eligible(actor)) {
            actions.push_back({{"action", "sheriff_candidacy"}, {"standing", {true, false}}});
            if (g.signup_answers_.contains(actor))
                submitted.push_back({{"action", "sheriff_candidacy"}, {"standing", g.candidates_.contains(actor)}});
        } else if ((phase == Phase::sheriff_speech || (phase == Phase::tie_speech && g.vote_kind_ == VoteKind::sheriff)) && g.candidates_.contains(actor))
            actions.push_back({{"action", "sheriff_candidacy"}, {"standing", {false}}});
        if (g.state_.voting && (phase == Phase::sheriff_vote || phase == Phase::exile_vote || phase == Phase::tie_vote))
            for (const auto& vote : g.state_.voting->votes)
                if (vote.voter == actor && vote.submission == VoteSubmission::pending && owner.can_vote && g.election_eligible(actor)) {
                    auto candidates = seats(g.state_.voting->candidates);
                    candidates.push_back(nullptr);
                    actions.push_back({{"action", "vote"}, {"candidates", std::move(candidates)}});
                }
        for (const auto& d : g.state_.resolution.decisions) {
            if (!d.actors.contains(actor)) continue;
            Json action{{"action", "decision"}, {"decision_id", std::to_string(d.id)}, {"choices", {"reject"}}, {"min_targets", 0}, {"max_targets", 0}, {"candidates", Json::array()}};
            if (phase == Phase::speech_order) action["choices"] = {"clockwise", "counterclockwise"};
            if (phase == Phase::collaboration) {
                const auto c = std::find_if(g.collaborations_.begin(), g.collaborations_.end(), [&](const auto& value) { return value.decision_id == d.id; });
                if (c == g.collaborations_.end() || !g.alive(actor)) continue;
                if (std::ranges::count_if(c->responses, [&](const auto& entry) { return g.alive(entry.first); }) > 1) {
                    actions.push_back({{"action", "game_chat"}, {"channel", "collaboration"}, {"decision_id", std::to_string(d.id)}});
                    out["chat"]["collaboration"] = "write";
                }
                if (c->responses.at(actor).choice != Choice::none) continue;
                action["choices"].push_back("accept");
                action["target"] = c->invocation->targets.seats[0];
                action["helpers"] = seats(c->invocation->helpers);
            }
            if (phase == Phase::badge_transfer) {
                auto candidates = g.living(true);
                if (!candidates.empty()) {
                    action["choices"].push_back("accept");
                    action["min_targets"] = action["max_targets"] = 1;
                    action["candidates"] = candidates;
                }
            }
            if (separate && !offered.is_null()) {
                action.update(offered);
                action["action"] = "decision";
                if (offered["skill"] == "patrol")
                    action["choices"] = {"clockwise", "counterclockwise", "reject"};
                else
                    action["choices"].push_back("accept");
            }
            actions.push_back(std::move(action));
        }
    }
} // namespace game_sync
