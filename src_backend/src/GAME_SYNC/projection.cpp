#include "projection.hpp"
#include "encoding.hpp"

namespace game_sync {
    using namespace game_logic;
    using namespace wire;
    namespace {
        Json encode_outcome(const OutcomeView& end) {
            Json out{{"event", "game_ended"}, {"reason", REASONS[static_cast<unsigned>(end.reason)]}};
            if (end.cards) {
                out["winning_factions"] = std::vector<FactionId>(end.factions.begin(), end.factions.end());
                auto& winners = out["winning_players"] = Json::array();
                for (auto id : end.winners)
                    winners.push_back(std::to_string(id));
                auto& cards = out["cards"] = Json::array();
                for (const auto& card : *end.cards)
                    cards.push_back({{"seat", card.seat}, {"user_id", std::to_string(card.id)}, {"role", role_name(card.role)}});
            }
            return out;
        }
    } // namespace

    Json Projection::outcome(const Game& g) {
        return encode_outcome(g.outcome_view().value());
    }

    Json Projection::room(const Game& g) {
        const auto view = g.public_view();
        const auto& p = view.phase;
        Json result{{"game_id", std::to_string(view.id)}, {"window_id", std::to_string(p.window_id)}, {"phase", PHASES[static_cast<unsigned>(p.phase)]}, {"day", p.day}, {"night", p.night}, {"sheriff", view.sheriff.holder}, {"badge_discarded", view.sheriff.discarded}, {"candidates", seats(view.candidates)}, {"speaker", nullptr}, {"bear_roared", view.bear_roared}, {"speech", nullptr}, {"vote", nullptr}};
        if (view.night_step) result["night_step"] = STEPS[static_cast<unsigned>(*view.night_step)];
        if (view.speech) {
            const auto index = view.speech->next_index;
            const auto& order = view.speech->order;
            const auto current = order.seats[index];
            result["speaker"] = current;
            result["speech"] = {{"order", seats(order)}, {"index", index}, {"current", current}, {"next", index + 1 < order.count ? Json(order.seats[index + 1]) : Json(nullptr)}};
        }
        if (view.vote) {
            const auto& vote = *view.vote;
            result["vote"] = {{"kind", vote.kind == VoteKind::sheriff ? "sheriff" : "exile"}, {"round", vote.round}, {"candidates", seats(vote.candidates)}};
        }
        auto& participants = result["participants"] = Json::array();
        for (const auto& seat : view.participants) {
            Json visible{{"seat", seat.seat}, {"user_id", std::to_string(seat.id)}, {"alive", seat.alive}};
            if (seat.revealed) visible["role"] = role_name(*seat.revealed);
            participants.push_back(std::move(visible));
        }
        if (view.outcome) result["outcome"] = encode_outcome(*view.outcome);
        return result;
    }
} // namespace game_sync
