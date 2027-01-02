#pragma once
#include "../src/GAME_LOGIC/templates/template_catalog.hpp"
#include "../src/GAME_SYNC/projection.hpp"
#include <cstdio>
#include <stdexcept>
namespace rule_test {
    using namespace game_logic;
    using game_sync::Projection;
    using Json = game_def::Json;
    struct Match {
        std::shared_ptr<Game> game;
        TimePoint now{};
        uint64_t seq = 0;
        WindowId last_action_window{};
        std::string replay;
        SeatMap seats;
        explicit Match(TemplateId id, std::uint16_t count = 12) : Match(*make_definition({id, count})) {}
        explicit Match(GameDefinition definition, std::uint64_t seed = 7890) {
            for (SeatId s = 0; s < definition.game_template.player_count; ++s)
                seats.emplace(s, 100 + s);
            replay = "seed=" + std::to_string(seed) + " deck=";
            for (const auto& card : definition.game_template.deck)
                replay += std::to_string(static_cast<int>(card.role_id)) + "x" + std::to_string(card.count) + ",";
            CommandError error;
            game = Game::create(std::move(definition), seats, 1, seed, now, error);
            if (!game) throw std::runtime_error("create failed: " + replay);
        }
        ~Match() {
            if (std::uncaught_exceptions()) std::fprintf(stderr, "%s\n", replay.c_str());
        }
        Json room() { return Projection::room(*game); }
        Json events(std::string_view name) {
            Json result = Json::array();
            for (const auto& event : game->pending_events()) {
                auto body = Projection::encode(event);
                if (body.at("event").get_ref<const std::string&>() == name) result.push_back(std::move(body));
            }
            return result;
        }
        Json self(SeatId s) {
            Json j{{"actions", Json::array()}};
            Projection::player(*game, s, j);
            return j;
        }
        Json inspections(SeatId seat) {
            auto reports = self(seat).at("knowledge");
            auto& entries = reports.get_ref<Json::array_t&>();
            std::erase_if(entries, [](const auto& entry) { return entry.contains("kind"); });
            return reports;
        }
        // Verify both the live private stream and the owner's reconnect snapshot.
        Json reports(SeatId seat, std::string_view kind) {
            auto reports = self(seat).at("knowledge");
            std::erase_if(reports.get_ref<Json::array_t&>(), [&](const auto& entry) { return entry.value("kind", "") != kind; });
            auto live = Json::array();
            for (const auto& event : game->pending_events()) {
                if (!std::holds_alternative<Learned>(event) || event_owner(event) != seats.at(seat)) continue;
                auto entry = Projection::encode(event);
                if (entry.value("kind", "") != kind) continue;
                entry.erase("event");
                live.push_back(std::move(entry));
            }
            if (live != reports) throw std::runtime_error("private report stream differs from owner history");
            return reports;
        }
        SeatId who(std::string name, unsigned index = 0) {
            for (auto [s, id] : seats)
                if (self(s).at("role") == name && index-- == 0) return s;
            throw std::runtime_error("role " + name);
        }
        bool alive(SeatId s) { return room()["participants"].at(s).at("alive").get<bool>(); }
        void tick() {
            auto deadline = game->deadline();
            if (!deadline) throw std::runtime_error("finished early");
            replay += " tick:" + std::to_string(game->window());
            now = *deadline;
            game->advance_time(now);
        }
        void close_action_window() {
            if (game->status() == GameStatus::running && game->window() == last_action_window) tick();
        }
        void until(std::string phase, std::string step = "", int night = 0) {
            for (int i = 0; i < 180; ++i) {
                auto r = room();
                if (r["phase"] == phase && (step.empty() || r.value("night_step", "") == step) && (!night || r["night"] == night)) return;
                tick();
            }
            throw std::runtime_error("phase never observed: " + phase + step);
        }
        void record_action(SeatId s, const PlayerAction& a) {
            last_action_window = game->window();
            replay += " w" + std::to_string(game->window()) + "/s" + std::to_string(s) + "/action" + std::to_string(a.index());
            if (auto* u = std::get_if<UseSkill>(&a)) {
                replay += "/skill" + std::to_string(static_cast<int>(u->skill_id));
                if (u->instance_id) replay += "/instance" + std::to_string(*u->instance_id);
                for (unsigned i = 0; i < u->targets.count; ++i)
                    replay += "/" + std::to_string(u->targets.seats[i]);
                for (unsigned i = 0; i < u->helpers.count; ++i)
                    replay += "/h" + std::to_string(u->helpers.seats[i]);
                if (u->selected_skill) replay += "/grant" + std::to_string(static_cast<int>(*u->selected_skill));
            }
            if (auto* d = std::get_if<DecisionResponse>(&a)) {
                replay += "/decision" + std::to_string(d->decision_id) + "/" + std::to_string(static_cast<int>(d->choice));
                for (unsigned i = 0; i < d->targets.count; ++i)
                    replay += "/" + std::to_string(d->targets.seats[i]);
            }
            if (auto* v = std::get_if<CastVote>(&a); v && v->target) replay += "/vote" + std::to_string(*v->target);
            if (auto* c = std::get_if<SheriffCandidacy>(&a)) replay += c->standing ? "/stand" : "/withdraw";
        }
        void act(SeatId s, PlayerAction a) {
            record_action(s, a);
            auto r = game->process_command({1, game->window(), seats.at(s), ++seq, now, std::move(a)});
            if (r.error != CommandError::none) throw std::runtime_error("action failed: " + std::string(command_error_name(r.error)));
        }
        void use(SeatId s, SkillId id, SeatId target) { act(s, UseSkill{{}, id, SeatTargets{{target}, 1}}); }
        void remove(SeatId s) {
            replay += " remove:" + std::to_string(s);
            game->remove_members(std::array{seats.at(s)}, now);
        }
        void accept(SeatId s, SeatTargets targets = {}) {
            auto j = self(s);
            for (const auto& a : j.at("actions"))
                if (a.at("action") == "decision") {
                    act(s, DecisionResponse{std::stoull(a.at("decision_id").get<std::string>()), Choice::accept, targets});
                    return;
                }
            throw std::runtime_error("missing decision");
        }
    };
    inline void check(bool ok, const char* reason) {
        if (!ok) throw std::runtime_error(reason);
    }

} // namespace rule_test
