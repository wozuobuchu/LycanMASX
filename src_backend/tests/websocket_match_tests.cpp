#include "../src/GAME_LOGIC/templates/template_catalog.hpp"
#include "websocket_client.hpp"
#include <set>
#include <string_view>

namespace {
    using namespace network_test;
    void check_catalog(const Json& catalog) {
        auto keys = [](const auto& entries) {
            auto result = Json::array();
            for (const auto& entry : entries)
                result.push_back(entry.key);
            return result;
        };
        require(catalog.at("roles") == keys(game_logic::ROLE_CATALOG) && catalog.at("presets") == keys(game_logic::TEMPLATE_CATALOG), "incomplete or reordered catalogue");
    }
    // Keep expectations independent of the catalog so a wrong default fails on the wire.
    void check_preset_rules(std::string_view key, const Json& rules) {
        const bool open = key == "six_player_open";
        const bool sheriff = !open && key != "awakened_lonely_maiden" && key != "ten_knight_white_wolf_king";
        const bool single = open || key == "awakened_lonely_maiden" || key == "cursed_fox_crow" || key == "ten_knight_white_wolf_king";
        const bool first_night = key != "animal_dream";
        const Json expected{
            {"victory", open || key == "salon_night" ? "eliminate_faction" : "eliminate_group"},
            {"sheriff", sheriff},
            {"sheriff_badge_explosion", single ? "single" : "double"},
            {"reveal_eliminated_roles", open},
            {"public_ballots", true},
            {"first_night_attacks", first_night},
            {"first_night_charm", first_night},
            {"witch_self_save", key == "ten_miracle_merchant" ? "first_night_only" : "forbidden"},
            {"guard_and_save", "die"}
        };
        if (rules != expected) throw std::runtime_error(std::string(key) + " unexpected preset rules: " + rules.dump());
    }
    Json ok(Json reply) {
        if (!reply.value("ok", false)) throw std::runtime_error(reply.dump());
        return reply;
    }
    struct Player {
        std::unique_ptr<Client> link;
        std::string id, display_name, token;
        Json self, room;
        Json acknowledged_window;
        static Json room_operation(const Json& snapshot, std::string_view name) {
            for (const auto& item : snapshot.at("room_operations"))
                if (item.at("op").get_ref<const std::string&>() == name) return item;
            return nullptr;
        }
        void refresh() {
            const auto ack = ok(link->request("room_snapshot"));
            const auto after = std::stoull(ack.at("after_version").get<std::string>());
            read_snapshot([&](const Json& m) { return std::stoull(m.at("version").get<std::string>()) > after; });
        }
        template <class Predicate>
        void read_snapshot(Predicate matches) {
            room = link->until([&](const Json& m) { return m.value("event", "") == "room_snapshot" && matches(m); });
            self = link->until([&](const Json& m) {
                return m.value("event", "") == "private_snapshot" && m.at("room_id") == room.at("room_id") && m.at("version") == room.at("version");
            });
        }
        void enter_window(const Json& public_room) {
            const auto matches = [&](const Json& m) {
                return m.at("game_id") == public_room.at("game_id") && m.at("window_id") == public_room.at("window_id") && m.at("current_game").is_null() == public_room.at("current_game").is_null();
            };
            if (room.is_null() || !matches(room)) read_snapshot(matches);
        }
        void submit_command(Json data, bool game = false) {
            if (game) {
                data["game_id"] = room.at("game_id");
                data["window_id"] = room.at("window_id");
                const auto& match = self.at("current_game");
                const auto last = match.is_null() ? Json(nullptr) : match.at("last_sequence");
                data["sequence"] = std::to_string(last.is_null() ? 0 : std::stoull(last.get<std::string>()) + 1);
            }
            link->submit("game_request", {{"data", std::move(data)}});
        }
        Json command(Json data, bool game = false) {
            submit_command(std::move(data), game);
            auto reply = link->await_response("game_request");
            if (game && reply.value("ok", false)) acknowledged_window = reply.at("window_id");
            return reply;
        }
        Json action(std::string_view name) const {
            for (const auto& a : self.at("actions"))
                if (a.at("action").get_ref<const std::string&>() == name) return a;
            return nullptr;
        }
    };
    class Table {
    public:
        Process server;
        std::uint16_t port;
        Player host;
        std::vector<Player> players;
        std::string room_id;
        std::unique_ptr<Client> admin;
        bool spoke = false;
        std::set<std::string> recovered;
        explicit Table(const std::filesystem::path& fixture, const std::string& family) : server(fixture, "match") {
            const auto ready = server.await_event("ready");
            port = ready.at("ports").at(0).get<std::uint16_t>();
            admin = std::make_unique<Client>(port);
            ok(admin->request("reconnect", ready.at("admin")));

            host = connect("host");
            room_id = ok(host.link->request("create_room")).at("room_id");
            host.refresh();
            const auto catalog = ok(host.command({{"action", "template_catalog"}})).at("catalog");
            check_catalog(catalog);
            const auto applied = apply_preset(family);
            int count = 0;
            for (const auto& copies : applied.at("deck"))
                count += copies.get<int>();
            for (int seat = 0; seat < count; ++seat) {
                auto p = connect("p" + std::to_string(seat));
                select_room(*p.link, room_id);
                if (seat == 0) {
                    require(p.link->request("room_snapshot").at("error") == "not_member", "preview exposed membership data");
                }
                p.link->submit("join_room");
                players.push_back(std::move(p));
            }
            for (int seat = 0; seat < count; ++seat) {
                auto& p = players.at(seat);
                ok(p.link->await_response("join_room"));
                p.submit_command({{"action", "sit"}, {"seat", seat}});
            }
            for (auto& p : players)
                ok(p.link->await_response("game_request"));
        }
        Json apply_preset(const std::string& key) {
            auto selection = ok(host.command({{"action", "get_template"}, {"preset", key}})).at("configuration");
            selection["action"] = "set_template";
            const auto applied = ok(host.command(selection)).at("configuration");
            require(applied.at("deck") == selection.at("deck") && applied.at("rules") == selection.at("rules"), "preset round trip");
            return applied;
        }
        Player connect(const std::string& display_name) {
            Player p;
            p.display_name = display_name;
            p.link = std::make_unique<Client>(port);
            p.link->keep_game_messages = true;
            const auto receipt = ok(p.link->request("register", {{"display_name", display_name}}));
            p.id = receipt.at("user_id");
            p.token = receipt.at("token");
            return p;
        }
        void restore_connection(Player& p) {
            auto observed = std::move(p.link->observed);
            p.link = std::make_unique<Client>(port);
            p.link->keep_game_messages = true;
            p.link->observed = std::move(observed);
            const auto ack = ok(p.link->request("reconnect", {{"user_id", p.id}, {"token", p.token}}));
            p.read_snapshot([&](const Json& m) { return m.at("room_id") == ack.at("room_id"); });
        }
        void reconnect(Player& p) {
            const auto old = p.self;
            p.link->disconnect();
            restore_connection(p);
            for (const auto& key : {"current_game", "actions", "game_id", "window_id", "private_stream_id", "chat"})
                require(old.at(key) == p.self.at(key), "reconnect changed authorized state");

            require(p.self.at("remaining_ms") <= old.at("remaining_ms"), "reconnect extended window");
        }
        void read_player_windows() {
            for (auto& p : players)
                p.enter_window(host.room);
        }
        void start() {
            for (auto& p : players) {
                p.acknowledged_window = nullptr;
                p.submit_command({{"action", "ready"}});
            }
            for (auto& p : players)
                ok(p.link->await_response("game_request"));
            host.refresh();
            require(!Player::room_operation(host.self, "kick_member").is_null() && !Player::room_operation(host.self, "close_room").is_null() && Player::room_operation(host.self, "force_abort").is_null(), "incorrect idle host permissions");
            require(host.room.at("start_requirements").at("satisfied") && !host.action("start").is_null(), "ready table missing start action");

            const auto start = ok(host.command({{"action", "start"}}));
            host.read_snapshot([&](const Json& m) { return m.at("game_id") == start.at("game_id"); });
            require(host.room.at("room_state") == "running" && host.room.at("last_result").is_null() && !host.room.contains("start_requirements"), "deal retained previous result");
            read_player_windows();
            for (const auto& p : players)
                require(!p.self.at("current_game").contains("winning_faction"), "personal victory disclosed an idol's faction during play");
            require(!host.self.at("current_game").contains("role") && host.room.at("current_game").at("participants").size() == players.size(), "spectator visibility");
        }
        bool command_advanced_window() const {
            return std::ranges::any_of(players, [&](const Player& peer) {
                return peer.acknowledged_window.is_string() &&
                       std::stoull(peer.acknowledged_window.get<std::string>()) > std::stoull(host.room.at("window_id").get<std::string>());
            });
        }
        bool advance_clock(const Json& observed) {
            server.send({{"op", "advance"}, {"ms", observed.at("remaining_ms").get<std::int64_t>() + 2}, {"room_id", observed.at("room_id")}, {"game_id", observed.at("game_id")}, {"window_id", observed.at("window_id")}});
            return server.await_event("advanced").at("applied").get<bool>();
        }
        void tick() {
            if (!command_advanced_window()) advance_clock(host.room);
        }
        void guarded_clock() {
            start();
            const auto first = host.room;
            abort_match();
            require(!advance_clock(first), "advanced a settled game");
            start();
            require(host.room.at("game_id") != first.at("game_id") && host.room.at("window_id") == first.at("window_id"), "expected a reused opening window");
            require(!advance_clock(first), "advanced a new game with the same window ID");
            auto other = host.room;
            other["room_id"] = "999";
            require(!advance_clock(other), "advanced a different room");

            advance_until("phase", "day_speech");
            // End the turn without consuming the host's new snapshot, exactly like a delayed browser.
            auto& speaker = players.at(host.room.at("current_game").at("speaker").get<std::size_t>());
            const auto next = ok(speaker.command({{"action", "end_speech"}}, true)).at("window_id");
            require(next != host.room.at("window_id"), "speech did not hand off");
            require(!advance_clock(host.room), "stale clock step accepted after handoff");
            host.refresh();
            require(host.room.at("window_id") == next && host.room.at("remaining_ms") > 0, "stale clock step skipped the new speaker");
            require(advance_clock(host.room), "current clock step rejected");
            host.refresh();
            require(host.room.at("window_id") != next, "current clock step did not end the turn");
            abort_match();
        }
        void check_sync(Player& p) {
            const auto ack = ok(p.link->request("sync_events", {{"data", {{"private_stream_id", p.self.at("private_stream_id")}, {"game_id", p.room.at("game_id")}, {"public_seq", "1000000"}, {"private_seq", "1000000"}}}}));
            const auto v = std::stoull(ack.at("after_version").get<std::string>());
            for (auto name : {"public", "private"}) {
                auto batch = p.link->until([&](const auto& m) { return m.value("event", "") == "sync_batch" && m.value("stream", "") == name && std::stoull(m.value("version", "0")) > v; });
                require(batch.at("truncated") == true && batch.at("events").size() <= 64, "invalid replay window");
                for (const auto& event : batch.at("events"))
                    require(event.at("seq").is_string() && (event.value("channel", "") != "faction" || std::string_view(name) == "private"), "private event in public log");
            }
        }
        void full_room_permissions() {
            std::vector<Player> observers;
            for (int n = 0; n < 9; ++n) {
                auto p = connect("viewer" + std::to_string(n));
                select_room(*p.link, room_id);
                ok(p.link->request("join_room"));
                observers.push_back(std::move(p));
            }
            auto overflow = connect("overflow");
            select_room(*overflow.link, room_id);
            require(overflow.link->request("join_room").at("error") == "room_full", "seventeenth member admitted");
            auto& player = players.front();
            player.refresh();
            reconnect(player);
            require(host.command({{"action", "pass"}}, true).at("error") == "spectator_forbidden", "spectator acted");
            require(host.command({{"action", "set_template"}}).at("error") == "game_running", "active template changed");
            require(observers.front().command({{"action", "sit"}, {"seat", 0}}).at("error") == "game_running", "observer replaced participant");
            require(Player::room_operation(host.self, "kick_member").is_null() && Player::room_operation(host.self, "close_room").is_null() && player.self.at("room_operations") == Json::array({Json{{"op", "leave_room"}}}), "management permissions disagree with the match phase");
            require(host.link->request("kick_member", {{"target_id", player.id}}).at("error") == "room_running", "host kicked an active player");
            require(player.command({{"action", "spectator_chat"}, {"text", "invalid"}}).at("error") == "forbidden", "seated player entered observer chat");
            select_room(*admin, room_id);
            require(admin->request("game_request", {{"data", {{"action", "spectator_chat"}, {"text", "invalid"}}}}).at("error") == "not_member", "external admin entered chat");

            std::size_t wolves = 0;
            for (auto& p : players) {
                p.refresh();
                const bool permitted = p.self.at("chat").value("faction", "") == "write";
                const auto reply = p.command({{"action", "game_chat"}, {"text", "wolf private"}}, true);
                if (permitted) {
                    ok(reply);
                    ++wolves;
                } else
                    require(reply.at("error") == "forbidden", "invalid wolf chat result");
            }
            require(wolves == 2, "missing mutually recognized wolves");
            const auto count_private = [&](Player& p) {
                const auto ack = ok(p.link->request("sync_events", {{"data", {{"private_stream_id", p.self.at("private_stream_id")}, {"game_id", host.room.at("game_id")}, {"public_seq", "0"}, {"private_seq", "0"}}}}));
                const auto after = std::stoull(ack.at("after_version").get<std::string>());
                const auto batch = p.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.value("stream", "") == "private" && std::stoull(m.value("version", "0")) > after; });
                std::size_t count = 0;
                for (const auto& msg : batch.at("events"))
                    if (msg.value("text", "") == "wolf private") {
                        require(msg.at("channel") == "faction" && !msg.contains("recipients") && !msg.contains("role"), "chat disclosed audience");
                        ++count;
                    }
                return count;
            };
            observers.front().refresh();
            require(!count_private(host) && !count_private(observers.front()), "observer read wolf chat");
            for (auto& p : players)
                require(count_private(p) == (p.self.at("chat").value("faction", "") == "write" ? wolves : 0), "wrong wolf chat audience");
            for (std::size_t i = 1; i < observers.size(); ++i)
                ok(observers[i].link->request("leave_room"));
            ok(admin->request("join_room"));
            const auto mine = admin->until([](const Json& m) { return m.value("event", "") == "private_snapshot"; });
            const auto targets = Player::room_operation(mine, "kick_member").at("target_ids");
            require(std::find(targets.begin(), targets.end(), observers.front().id) != targets.end() && !Player::room_operation(mine, "force_abort").is_null(), "administrator permissions disagree with execution");
            ok(admin->request("kick_member", {{"target_id", observers.front().id}}));
            ok(admin->request("leave_room"));
        }
        Json replay(Player& reader, const std::string& after) {
            const auto ack = ok(reader.link->request("sync_events", {{"data", {{"private_stream_id", reader.self.at("private_stream_id")}, {"game_id", reader.room.at("game_id")}, {"public_seq", reader.room.at("public_seq")}, {"private_seq", after}}}}));
            const auto version = std::stoull(ack.at("after_version").get<std::string>());
            return reader.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.value("stream", "") == "private" && std::stoull(m.value("version", "0")) > version; });
        }
        void replay_boundaries() {
            auto observer = connect("observer");
            select_room(*observer.link, room_id);
            ok(observer.link->request("join_room"));
            observer.refresh();
            const auto game = observer.room.at("game_id");
            const auto initial = observer.self.at("private_seq").get<std::string>();
            const auto speak = [&](int start, int count) {
                while (count) {
                    const int n = std::min(count, 24);
                    for (int i = 0; i < n; ++i)
                        host.link->submit("game_request", {{"data", {{"action", "spectator_chat"}, {"text", std::to_string(start + i) + std::string(490, 'a')}}}});
                    for (int i = 0; i < n; ++i)
                        ok(host.link->await_response("game_request"));
                    start += n;
                    count -= n;
                }
            };
            speak(0, 64);
            const auto exact = replay(observer, initial);
            require(exact.at("events").size() == 64 && !exact.at("truncated").get<bool>(), "64-event replay failed");
            speak(64, 1);
            require(replay(observer, initial).at("truncated") == true, "65-event replay not truncated");
            observer.link->disconnect();
            speak(65, 1000);
            observer.link = std::make_unique<Client>(port);
            observer.link->keep_game_messages = true;
            ok(observer.link->request("reconnect", {{"user_id", observer.id}, {"token", observer.token}}));
            bool changed_window = false;
            host.refresh();
            const auto original_window = host.room.at("window_id");
            observer.link->page_started = [&](const Json& page) {
                if (changed_window || page.at("kind") != "sync_batch" || page.value("stream", "") != "private") return;
                require(page.at("private_stream_id") == observer.self.at("private_stream_id"), "private replay page lost stream identity");
                tick();
                host.refresh();
                require(host.room.at("window_id") != original_window, "clock did not switch windows during pagination");
                changed_window = true;
            };
            const auto lost = replay(observer, initial);
            observer.link->page_started = {};
            require(changed_window && lost.at("window_id") == original_window, "paged history mixed window versions");
            require(lost.at("truncated") && lost.at("events").size() == 64 && lost.at("events").back().at("text").get<std::string>().starts_with("1064"), "offline audience or log rollover failed");
            auto isolated = replay(players.front(), "0");
            for (const auto& e : isolated.at("events"))
                require(e.value("channel", "") != "spectator", "observer chat leaked to player");
            ok(observer.link->request("leave_room"));
            select_room(*observer.link, room_id);
            ok(observer.link->request("join_room"));
            speak(1065, 1);
            const auto old_stream = observer.self.at("private_stream_id");
            observer.refresh();
            const auto cursor = Json{{"game_id", game}, {"public_seq", observer.room.at("public_seq")}, {"private_seq", "1"}, {"private_stream_id", old_stream}};
            const auto ack = ok(observer.link->request("sync_events", {{"data", cursor}}));
            const auto after = std::stoull(ack.at("after_version").get<std::string>());
            const auto shared = observer.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.at("stream") == "public" && std::stoull(m.at("version").get<std::string>()) > after; });
            require(!shared.at("truncated").get<bool>() && shared.at("events").empty(), "private stream mismatch reset the public cursor");
            const auto rejoined = observer.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.at("stream") == "private" && m.at("version") == shared.at("version"); });
            require(rejoined.at("truncated") && rejoined.at("private_stream_id") != old_stream && rejoined.at("private_stream_id") == observer.self.at("private_stream_id") && rejoined.at("events").size() == 1 && rejoined.at("events").front().at("seq") == exact.at("events").front().at("seq") && rejoined.at("events").front().at("text").get<std::string>().starts_with("1065"), "new private stream did not isolate overlapping cursors");
        }
        void awakening_privacy() {
            start();
            advance_until("phase", "day_speech");
            const auto find = [&](std::string_view role) -> Player& {
                for (auto& p : players)
                    if (p.self.at("current_game").at("role").get_ref<const std::string&>() == role) return p;
                throw std::runtime_error("missing awakened preset role");
            };
            auto& guard = find("awakened_guard");
            auto& source = find("awakened_white_wolf_king");
            auto& guest = find("villager");
            const auto original = host.room.at("window_id");
            const auto speaker = host.room.at("current_game").at("speaker");
            const auto victim = find("seer").self.at("seat");
            const auto use = [&](Player& owner, const char* skill) {
                const auto offer = owner.action("use_skill");
                require(offer.at("skill") == skill, "unexpected speech action");
                ok(owner.command({{"action", "use_skill"}, {"skill_instance_id", offer.at("skill_instance_id")}, {"targets", {guest.self.at("seat")}}}, true));
            };
            use(guard, "awakened_protect");
            guard.refresh();
            require(guard.room.at("window_id") == original && guard.action("use_skill").is_null(), "guard did not privately consume the action");
            use(source, "induce_explosion");
            host.refresh();
            read_player_windows();
            require(host.room.at("current_game").at("phase") == "induced_explosion" && host.action("decision").is_null(), "invitation not isolated");
            reconnect(guest);
            const auto choice = guest.action("decision");
            require(!choice.contains("skill") && !choice.contains("source") && !choice.contains("actor"), "anonymous invitation exposed its owner");
            for (auto* reader : {&host, &guest, &guard, &source}) {
                const auto history = replay(*reader, "0").at("events");
                for (const auto& event : history) {
                    if (event.value("skill", "") == "awakened_protect") require(reader == &guard, "leaked guard in private replay");
                    if (event.value("skill", "") == "induce_explosion") require(reader == &source, "leaked induction in private replay");
                }
            }
            const auto answer = Json{{"action", "decision"}, {"decision_id", choice.at("decision_id")}, {"choice", "accept"}, {"targets", {victim}}};
            const Json expected{{"kind", "decision_choice"}, {"phase", "induced_explosion"}, {"window_id", guest.self.at("window_id")}, {"decision_id", choice.at("decision_id")}, {"day", 1}, {"night", 1}, {"choice", "accept"}, {"targets", {victim}}};
            require(!source.command(answer, true).at("ok").get<bool>(), "source answered for guest");
            const auto fake_timeout = Json{{"action", "decision"}, {"decision_id", choice.at("decision_id")}, {"choice", "timeout"}, {"targets", Json::array()}};
            require(!guest.command(fake_timeout, true).at("ok").get<bool>(), "guest submitted a server-only timeout");
            ok(guest.command(answer, true));
            host.refresh();
            advance_until("phase", "day_speech");
            guest.refresh();
            reconnect(guest);
            require(guest.self.at("current_game").at("knowledge").back() == expected, "reconnect changed the private answer or exposed the issuer");
            for (auto* reader : {&host, &guest, &guard, &source}) {
                const auto history = replay(*reader, "0").at("events");
                int answers = 0;
                for (const auto& event : history) {
                    if (event.value("kind", "") != "decision_choice") continue;
                    ++answers;
                    require(event.at("event") == "knowledge" && event.at("window_id") == expected.at("window_id") && event.at("decision_id") == expected.at("decision_id"), "private answer replay used the wrong window");
                    require(event.at("targets") == expected.at("targets") && event.at("choice") == "accept", "private answer replay lost its contents");
                    require(!event.contains("actor") && !event.contains("source") && !event.contains("skill"), "private answer replay revealed the issuer");
                }
                require(answers == (reader == &guest ? 1 : 0), "missing, duplicated or misdirected private decision");
            }
            const auto& resumed = host.room.at("current_game");
            if (victim != speaker) require(resumed.at("speaker") == speaker, "guarded explosion skipped a living speaker");
            const auto& seats = resumed.at("participants");
            require(seats.at(guest.self.at("seat").get<std::size_t>()).at("alive") == true && seats.at(victim.get<std::size_t>()).at("alive") == false, "independent wounds diverged in public snapshots");
            const auto ack = ok(host.link->request("sync_events", {{"data", {{"private_stream_id", host.self.at("private_stream_id")}, {"game_id", host.room.at("game_id")}, {"public_seq", "0"}, {"private_seq", "0"}}}}));
            const auto after = std::stoull(ack.at("after_version").get<std::string>());
            const auto shared = host.link->until([&](const Json& e) {
                return e.value("event", "") == "sync_batch" && e.at("stream") == "public" && std::stoull(e.at("version").get<std::string>()) > after;
            });
            bool invited = false, exploded = false;
            for (const auto& e : shared.at("events")) {
                require(e.value("event", "") != "knowledge" && e.value("event", "") != "card_revealed" && e.value("event", "") != "public_skill_used", "public replay disclosed hidden skill");
                if (e.at("event") == "explosion_invitation") {
                    require(!e.contains("actor") && !e.contains("source") && e.at("target") == guest.self.at("seat"), "invitation disclosed the issuer");
                    invited = true;
                }
                if (e.at("event") == "induced_explosion") exploded = e.at("actor") == guest.self.at("seat") && e.at("target") == victim;
            }
            require(invited && exploded, "missing public invitation or explosion");
            abort_match();
        }
        void collaboration_windows() {
            auto config = ok(host.command({{"action", "get_template"}})).at("configuration");
            config["action"] = "set_template";
            config["deck"] = {{"awakened_witch", 2}, {"werewolf", 3}, {"villager", 6}, {"seer", 1}};
            ok(host.command(config));
            start();
            std::map<std::string, std::vector<Player*>> seats;
            for (auto& peer : players)
                seats[peer.self.at("current_game").at("role").get<std::string>()].push_back(&peer);
            const auto witches = seats.at("awakened_witch"), villagers = seats.at("villager");
            auto& wolf = *seats.at("werewolf")[0];
            auto& seer = *seats.at("seer")[0];
            const auto propose = [&](Player& witch, Player& target, std::initializer_list<Player*> helpers) {
                Json selected = Json::array();
                for (auto* helper : helpers)
                    selected.push_back(helper->self.at("seat"));
                const auto actions = witch.self.at("actions");
                const auto skill = std::ranges::find_if(actions, [](const auto& a) { return a.value("skill", "") == "cooperative_poison"; });
                require(skill != actions.end(), "missing cooperative poison");
                ok(witch.command({{"action", "use_skill"}, {"skill_instance_id", skill->at("skill_instance_id")}, {"targets", {target.self.at("seat")}}, {"helpers", selected}}, true));
            };
            const auto answer = [&](Player& helper, const Json& id, bool accept) {
                ok(helper.command({{"action", "decision"}, {"decision_id", id}, {"choice", accept ? "accept" : "reject"}, {"targets", Json::array()}}, true));
            };
            advance_until("night_step", "witch");
            propose(*witches[0], *villagers[5], {villagers[0]});
            propose(*witches[1], *villagers[5], {villagers[1]});
            advance_until("phase", "collaboration");
            answer(*villagers[0], villagers[0]->action("decision").at("decision_id"), true);
            answer(*villagers[1], villagers[1]->action("decision").at("decision_id"), true);
            advance_until("phase", "sheriff_signup");
            const auto signup = host.room.at("window_id");
            ok(seer.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
            seer.refresh();
            reconnect(seer);
            require(seer.self.at("current_game").at("submitted").front().at("standing") == true, "signup lost on reconnect");
            for (auto& peer : players) {
                if (&peer == &wolf) continue;
                ok(peer.command({{"action", "sheriff_candidacy"}, {"standing", false}}, true));
                require(peer.acknowledged_window == signup, "signup ended before the last participant answered");
            }
            ok(wolf.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
            require(wolf.acknowledged_window != signup, "unanimous signup completion did not close the window");
            advance_until("night_step", "witch");
            propose(*witches[0], *villagers[3], {&wolf, &seer});
            propose(*witches[1], *villagers[4], {&wolf, villagers[2]});
            advance_until("phase", "collaboration");
            const auto window = host.room.at("window_id");
            const auto first = seer.action("decision").at("decision_id");
            const auto second = villagers[2]->action("decision").at("decision_id");
            require(first != second && wolf.self.at("chat").at("faction") == "write" && wolf.self.at("chat").at("collaboration") == "write", "overlapping wolf and helper channels were lost");
            const Json chat{{"action", "game_chat"}, {"decision_id", first}, {"text", "First proposal only"}};
            require(villagers[2]->command(chat, true).at("error") == "forbidden" && witches[0]->command(chat, true).at("error") == "forbidden", "foreign invitation admitted a sender");
            ok(wolf.command(chat, true));
            wolf.refresh();
            answer(wolf, first, false);
            wolf.refresh();
            villagers[2]->link->disconnect();
            answer(wolf, second, true);
            answer(seer, first, true);
            require(seer.acknowledged_window == window, "offline helper was skipped before the deadline");
            restore_connection(*villagers[2]);
            for (auto& peer : players) {
                const auto history = replay(peer, "0").at("events");
                const auto count = std::ranges::count_if(history, [&](const auto& event) {
                    return event.value("text", "") == "First proposal only" && event.at("decision_id") == first && event.at("channel") == "collaboration";
                });
                require(count == ((&peer == &wolf || &peer == &seer) ? 1 : 0), "invitation chat routed outside its group");
            }
            answer(*villagers[2], second, true);
            require(villagers[2]->acknowledged_window != window, "last answer waited for the deadline");
            advance_until("phase", "exile_vote");
            const auto& roster = host.room.at("current_game").at("participants");
            require(roster.at(villagers[3]->self.at("seat").get<unsigned>()).at("alive") && !roster.at(villagers[4]->self.at("seat").get<unsigned>()).at("alive"), "overlapping proposals resolved incorrectly");
        }
        void eliminated_observer() {
            auto config = ok(host.command({{"action", "get_template"}})).at("configuration");
            config["action"] = "set_template";
            config["rules"]["sheriff"] = true;
            ok(host.command(config));
            start();
            const auto by_role = [&](std::string_view role) -> Player& {
                const auto it = std::find_if(players.begin(), players.end(), [&](const Player& p) { return p.self.at("current_game").at("role").get_ref<const std::string&>() == role; });
                require(it != players.end(), "missing dealt role");
                return *it;
            };
            auto& hunter = by_role("hunter");
            auto& villager = by_role("villager");
            const auto hunter_seat = hunter.self.at("seat");
            const auto villager_seat = villager.self.at("seat");
            auto hunter_cursor = hunter.self.at("private_seq").get<std::string>();
            const auto villager_cursor = villager.self.at("private_seq").get<std::string>();
            const auto say = [&](std::string text) { ok(host.command({{"action", "spectator_chat"}, {"text", text}})); };
            const auto blocked = [&](Player& p, const std::string& cursor) {
                require(!p.self.at("chat").contains("spectator") && p.action("spectator_chat").is_null(), "observer access granted before final choice");
                require(p.command({{"action", "spectator_chat"}, {"text", "too early"}}).at("error") == "forbidden", "observer message accepted before final choice");
                require(replay(p, cursor).at("events").empty(), "private replay leaked observer chat before final choice");
            };
            say("before dawn");
            for (auto& p : players)
                if (p.self.at("current_game").at("role") == "werewolf")
                    ok(p.command({{"action", "use_skill"}, {"skill_instance_id", p.action("use_skill").at("skill_instance_id")}, {"targets", {hunter_seat}}}, true));
            advance_until("phase", "sheriff_signup");
            require(host.room.at("current_game").at("participants").at(hunter_seat.get<unsigned>()).at("alive"), "night victim announced before dawn");
            blocked(hunter, hunter_cursor);
            ok(hunter.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
            advance_until("phase", "death_skill");
            say("during death skill");
            blocked(hunter, hunter_cursor);
            villager.link->disconnect();
            ok(hunter.command({{"action", "decision"}, {"decision_id", hunter.action("decision").at("decision_id")}, {"choice", "accept"}, {"targets", {villager_seat}}}, true));
            hunter.refresh();
            require(hunter.room.at("current_game").at("phase") == "badge_transfer", "dead sheriff not prompted to transfer");
            const auto shot = replay(hunter, hunter_cursor);
            const auto& reports = shot.at("events");
            require(reports.size() == 1 && reports.front().at("event") == "knowledge" && reports.front().at("kind") == "skill_choice" &&
                        reports.front().at("skill") == "shoot" && reports.front().at("targets") == Json::array({villager_seat}),
                    "hunter should see only their own shot before spectator admission");
            hunter_cursor = shot.at("water").get<std::string>();
            blocked(hunter, hunter_cursor);
            ok(hunter.command({{"action", "decision"}, {"decision_id", hunter.action("decision").at("decision_id")}, {"choice", "reject"}, {"targets", Json::array()}}, true));
            hunter.refresh();
            require(hunter.room.at("current_game").at("speaker") == hunter_seat, "hunter last words not pending");
            say("during last words");
            blocked(hunter, hunter_cursor);
            restore_connection(villager);
            blocked(villager, villager_cursor);
            villager.link->disconnect();
            ok(hunter.command({{"action", "end_speech"}}, true));
            hunter.refresh();
            require(hunter.room.at("current_game").at("speaker") == villager_seat && hunter.self.at("chat").at("spectator") == "write", "finished hunter waited for the other player's last words");
            require(!hunter.action("spectator_chat").is_null(), "finished hunter missing observer chat action");
            const auto initial = replay(hunter, hunter_cursor);
            const auto& events = initial.at("events");
            require(!initial.at("truncated").get<bool>() && events.size() == 3 && events[0].at("text") == "before dawn" && events[1].at("text") == "during death skill" && events[2].at("text") == "during last words", "initial observer grant missing or out of order");
            const auto pushed = hunter.link->until([&](const Json& m) {
                return m.value("event", "") == "event_batch" && m.value("stream", "") == "private" && m.at("water") == initial.at("water");
            });
            require(pushed.at("events") == events, "live grant and reconnect replay differ");
            ok(hunter.command({{"action", "spectator_chat"}, {"text", "after my last words"}}));
            const auto heard = host.link->until([](const Json& m) {
                return m.value("event", "") == "event_batch" && m.value("stream", "") == "private" && !m.at("events").empty() &&
                       m.at("events").back().value("text", "") == "after my last words";
            });
            const auto& message = heard.at("events").back();
            require(message.at("sender") == hunter.id && message.at("channel") == "spectator", "observer received incorrect sender or channel");
            host.refresh();
            advance_public_window(); // The disconnected villager's last words expire.
            say("after both finished");
            restore_connection(villager);
            require(villager.self.at("chat").at("spectator") == "write", "offline player missed observer admission");
            const auto villager_replay = replay(villager, villager_cursor);
            require(!villager_replay.at("truncated").get<bool>() && villager_replay.at("events").size() == 5 && villager_replay.at("events")[3].at("text") == "after my last words" && villager_replay.at("events").back().at("text") == "after both finished", "offline observer history missing");
            ok(villager.command({{"action", "spectator_chat"}, {"text", "back online"}}));
            const auto tail = replay(hunter, initial.at("water").get<std::string>()).at("events");
            require(tail.size() == 3 && tail[0].at("text") == "after my last words" && tail[1].at("text") == "after both finished" &&
                        tail[2].at("sender") == villager.id && tail[2].at("text") == "back online",
                    "eliminated players did not share the observer conversation");
            auto& living = by_role("seer");
            living.refresh();
            require(!living.self.at("chat").contains("spectator"), "living player gained observer permissions");
            const auto living_history = replay(living, "0");
            for (const auto& event : living_history.at("events"))
                require(event.value("channel", "") != "spectator", "living player received observer messages");
            ok(villager.link->request("leave_room"));
            select_room(*villager.link, room_id);
            ok(villager.link->request("join_room"));
            villager.refresh();
            require(villager.self.at("chat").at("spectator") == "write" && replay(villager, "0").at("events").empty(), "new membership inherited archived chat");
            abort_match();
            ok(villager.command({{"action", "sit"}, {"seat", villager_seat}}));
            start();
            require(!hunter.self.at("chat").contains("spectator"), "new match retained observer permission");
            const auto fresh = replay(hunter, "0");
            require(!fresh.at("truncated").get<bool>() && fresh.at("events").size() == 1 && fresh.at("events").front().at("event") == "card_dealt", "new match retained observer history");
        }
        void check_rematch_lobby() {
            const auto result = host.room.at("last_result");
            const auto configuration = result.at("configuration");
            auto& left = players.front();
            auto& moved = players.at(1);
            require(result.at("participants").at(0).at("user_id") == left.id && result.at("participants").at(0).at("display_name") == left.display_name, "result lost the dealt roster");
            ok(left.link->request("leave_room"));
            ok(moved.command({{"action", "sit"}, {"seat", 0}}));
            apply_preset("standard");
            require(host.command({{"action", "start"}}).at("error") == "not_ready", "incomplete rematch started");
            moved.link->disconnect();
            restore_connection(moved);
            require(moved.room.at("last_result") == result && moved.room.at("configuration") != configuration && moved.room.at("current_game").is_null(), "preparation changed the frozen result");
            require(moved.self.at("seat") == 0 && moved.self.at("last_result").at("seat") == 1 && moved.self.at("current_game").is_null(), "current seat replaced the archived seat");
            require(!moved.room.at("start_requirements").at("empty_seats").empty() && !moved.room.at("start_requirements").at("unready_seats").empty(), "start blockers missing");
            apply_preset("six_player_open");
            ok(moved.command({{"action", "sit"}, {"seat", 1}}));
            select_room(*left.link, room_id);
            ok(left.link->request("join_room"));
            left.refresh();
            require(left.self.at("last_result").is_null(), "new membership inherited an old private result");
            ok(left.command({{"action", "sit"}, {"seat", 0}}));
        }
        void advance_public_window() {
            const auto previous = std::stoull(host.room.at("window_id").get<std::string>());
            tick();
            host.read_snapshot([&](const Json& view) {
                return view.at("game_id") == host.room.at("game_id") && std::stoull(view.at("window_id").get<std::string>()) > previous;
            });
        }
        void advance_until(const std::string& field, const std::string& value) {
            for (int n = 0; n < 64; ++n) {
                if (host.room.at("current_game").value(field, "") == value) return;
                advance_public_window();
                read_player_windows();
            }
            throw std::runtime_error("missing match window: " + value);
        }
        void expect_listing(int members, int seated, int players_needed, const Json& preset_key) {
            const auto deadline = Clock::now() + 4s;
            do {
                const auto list = ok(admin->request("list_rooms"));
                require(!list.contains("preset_names"), "unexpected directory localization");
                const auto& ids = list.at("room_ids");
                for (const auto key : {"member_counts", "seated_counts", "spectator_counts", "player_counts", "preset_keys", "join_states", "running", "free_seat_masks"})
                    require(list.at(key).size() == ids.size(), "directory columns lost alignment");
                const auto found = std::find(ids.begin(), ids.end(), room_id);
                if (found == ids.end()) {
                    if (!members) return;
                } else {
                    const auto i = found - ids.begin();
                    if (list.at("member_counts").at(i) == members && list.at("seated_counts").at(i) == seated &&
                        list.at("spectator_counts").at(i) == members - seated && list.at("player_counts").at(i) == players_needed &&
                        list.at("preset_keys").at(i) == preset_key) {
                        const bool running = !host.room.at("current_game").is_null();
                        const auto state = members == 16 ? "full" : !running && seated < players_needed ? "seatable"
                                                                                                        : "spectate_only";
                        if (list.at("running").at(i) == running && list.at("join_states").at(i) == state) {
                            host.refresh();
                            unsigned mask = 0;
                            for (const auto& seat : host.room.at("free_seats"))
                                mask |= 1u << seat.get<unsigned>();
                            require(list.at("capacity") == 16 && list.at("free_seat_masks").at(i) == mask && host.room.at("preset_key") == list.at("preset_keys").at(i) && host.room.at("join_state") == state, "directory disagrees with room snapshot");
                            return;
                        }
                    }
                }
                std::this_thread::sleep_for(20ms);
            } while (Clock::now() < deadline);
            throw std::runtime_error("directory did not converge to expected counts and preset");
        }
        void locked_deals() {
            Player manager;
            manager.link = std::move(admin);
            manager.link->keep_game_messages = true;
            select_room(*manager.link, room_id);
            Json request{{"action", "start"}, {"locked_role", "seer"}};
            require(host.command(request).at("error") == "forbidden", "host could force a card");
            require(players.front().command(request).at("error") == "forbidden", "player could force a card");
            require(manager.command(request).at("error") == "spectator_forbidden", "external admin could force a card");
            ok(manager.link->request("join_room"));
            require(manager.command(request).at("error") == "spectator_forbidden", "spectator could force a card");
            const auto seat = players.size() - 1;
            ok(players.back().command({{"action", "spectate"}}));
            ok(manager.command({{"action", "sit"}, {"seat", seat}}));
            for (const auto* role : {"seer", "villager"}) {
                for (std::size_t i = 0; i < seat; ++i) ok(players[i].command({{"action", "ready"}}));
                ok(manager.command({{"action", "ready"}}));
                manager.refresh();
                request["observed_version"] = manager.room.at("version");
                apply_preset("standard");
                require(manager.command(request).at("error") == "stale_configuration", "reapplying a template preserved an old lock");
                manager.refresh();
                require(manager.room.at("start_requirements").at("satisfied"), "equal configuration reset readiness");
                request["observed_version"] = manager.room.at("version");
                request["locked_role"] = "gargoyle";
                require(manager.command(request).at("error") == "role_not_in_deck", "absent card was dealt");
                request["locked_role"] = role;
                // API clients may request just a role; the UI additionally fences stale selections.
                if (std::string_view(role) == "villager") request.erase("observed_version");
                const auto receipt = ok(manager.command(request));
                manager.read_snapshot([&](const Json& m) { return m.at("game_id") == receipt.at("game_id"); });
                require(manager.self.at("current_game").at("role") == role && !Player::room_operation(manager.self, "close_room").is_null(), "wrong admin hand or permissions");
                Json counts = Json::object();
                counts[role] = 1;
                for (std::size_t i = 0; i < seat; ++i) {
                    players[i].enter_window(manager.room);
                    const auto card = players[i].self.at("current_game").at("role").get<std::string>();
                    counts[card] = counts.value(card, 0) + 1;
                }
                require(counts == manager.room.at("configuration").at("deck"), "locking changed the deck composition");
                ok(manager.link->request("force_abort"));
            }
            ok(manager.link->request("leave_room"));
            admin = std::move(manager.link);
            ok(players.back().command({{"action", "sit"}, {"seat", seat}}));
        }
        void custom_room() {
            const auto catalog = ok(host.command({{"action", "template_catalog"}})).at("catalog");
            require(catalog.size() == 2 && catalog.at("roles").front() == "villager" && catalog.at("presets").front() == "standard", "unexpected catalog shape or order");
            for (const auto& entries : catalog) {
                require(entries.is_array(), "catalog must contain arrays of keys");
                std::set<std::string> seen;
                for (const auto& entry : entries) {
                    const auto& key = entry.get_ref<const std::string&>();
                    require(!key.empty() && seen.insert(key).second, "expected unique, nonempty catalog keys");
                }
            }
            for (const auto& key : catalog.at("presets")) {
                const auto config = ok(host.command({{"action", "get_template"}, {"preset", key}})).at("configuration");
                check_preset_rules(key.get_ref<const std::string&>(), config.at("rules"));
            }
            expect_listing(13, 12, 12, "standard");
            auto observer = connect("directoryViewer");
            select_room(*observer.link, room_id);
            ok(observer.link->request("join_room"));
            observer.link->disconnect();
            ok(players.back().command({{"action", "spectate"}}));
            expect_listing(14, 11, 12, "standard");
            ok(players.at(3).command({{"action", "spectate"}}));
            expect_listing(14, 10, 12, "standard");
            ok(players.at(3).command({{"action", "sit"}, {"seat", 3}}));
            restore_connection(observer);
            require(observer.self.at("seat").is_null(), "reconnect unexpectedly occupied a seat");
            ok(observer.link->request("leave_room"));
            ok(players.back().command({{"action", "sit"}, {"seat", 11}}));
            const auto full = ok(host.command({{"action", "get_template"}})).at("configuration");
            auto set = full;
            set["action"] = "set_template";
            ok(players.back().command({{"action", "ready"}}));
            require(players.front().command(set).at("error") == "forbidden", "member changed deck");
            ok(host.command(set));
            auto invalid = set;
            invalid["deck"]["villager"] = 0;
            auto rejection = host.command(invalid);
            require(rejection.at("field") == "deck.villager" && rejection.contains("reason"), "missing validation detail");
            invalid["deck"] = {{"werewolf", 1}, {"villager", 2}};
            rejection = host.command(invalid);
            require(rejection.at("error") == "invalid_template" && rejection.at("field") == "deck" &&
                        rejection.at("reason") == "expected_4_to_16_players", "three-player deck accepted or wrong reason");
            invalid = set;
            invalid["rules"].erase("victory");
            require(host.command(invalid).at("field") == "rules.victory", "incomplete rules accepted");
            for (const auto reason : {"missing_field", "wrong_type", "unknown_value"}) {
                invalid = set;
                auto& rules = invalid.at("rules");
                if (std::string_view(reason) == "missing_field") rules.erase("sheriff_badge_explosion");
                else if (std::string_view(reason) == "wrong_type") rules["sheriff_badge_explosion"] = true;
                else rules["sheriff_badge_explosion"] = "by_player_count";
                rejection = host.command(invalid);
                require(rejection.at("error") == "invalid_template" && rejection.at("field") == "rules.sheriff_badge_explosion" &&
                            rejection.at("reason") == reason, "incorrect sheriff badge rule validation");
            }
            const auto max_id = std::to_string(UINT64_MAX);
            const Json error{{"request_id", max_id}, {"op", "game_request"}, {"ok", false}, {"error", "invalid_template"}, {"reason", "unknown_field"}, {"field", ""}};
            const Json envelope{{"request_id", max_id}, {"op", "game_request"}, {"data", {{"action", "set_template"}, {"", 0}}}};
            // Include an escaped character so the boundary is measured in serialized bytes.
            for (auto overhead : {error.dump().size(), envelope.dump().size()}) {
                std::string key = "\"";
                key.append(game_def::MAX_MESSAGE_BYTES - overhead - 2, 'k');
                const auto reply = host.link->request("game_request", {{"request_id", max_id}, {"data", {{"action", "set_template"}, {key, 0}}}});
                auto expected = error;
                expected["field"] = overhead == error.dump().size() ? key : "$";
                require(reply == expected, "incorrect validation receipt at wire limit");
            }
            players.back().refresh();
            require(!players.back().action("unready").is_null() && players.back().self.at("seat") == 11 && players.back().room.at("configuration") == full, "invalid or equal edit lost readiness or seat");
            apply_preset("six_player_open");
            expect_listing(13, 6, 6, "six_player_open");
            players.back().refresh();
            require(players.back().self.at("seat").is_null() && players.back().room.at("player_count") == 6, "shrink did not release high seat");
            set["deck"] = {{"magician", 2}, {"awakened_hidden_wolf", 2}, {"villager", 6}, {"werewolf", 3}, {"fool", 1}, {"seer", 1}, {"witch", 1}};
            set["rules"]["first_night_attacks"] = false;
            set["rules"]["first_night_charm"] = true;
            set["rules"]["sheriff_badge_explosion"] = "single";
            const auto configured = ok(host.command(set)).at("configuration");
            require(configured.at("rules") == set.at("rules"), "independent night rules did not round-trip");
            for (unsigned s = 6; s < players.size(); ++s)
                ok(players[s].command({{"action", "sit"}, {"seat", s}}));
            for (unsigned s = 12; s < 15; ++s) {
                auto peer = connect("extra" + std::to_string(s));
                select_room(*peer.link, room_id);
                ok(peer.link->request("join_room"));
                ok(peer.command({{"action", "sit"}, {"seat", s}}));
                players.push_back(std::move(peer));
            }
            ok(host.command({{"action", "sit"}, {"seat", 15}}));
            for (auto& peer : players)
                ok(peer.command({{"action", "ready"}}));
            ok(host.command({{"action", "ready"}}));
            const auto start = ok(host.command({{"action", "start"}}));
            host.read_snapshot([&](const Json& frame) { return frame.at("game_id") == start.at("game_id"); });
            require(host.room.at("current_game").at("participants").size() == 16 && host.room.at("current_game").at("night_step") == "exchange", "custom first window");
            read_player_windows();
            require(ok(host.command({{"action", "get_template"}})).at("configuration") == configured, "template queries during play");
            check_catalog(ok(host.command({{"action", "template_catalog"}})).at("catalog"));
            require(host.room.at("current_game").at("configuration") == configured, "dealt game lost its custom rules");
            reconnect(players.front());
            require(players.front().room.at("configuration").at("deck") == set.at("deck") && players.front().self.at("current_game").contains("role"), "custom reconnect lost configuration or card");
            expect_listing(16, 16, 16, nullptr);
            ok(players.back().link->request("leave_room"));
            expect_listing(15, 15, 16, nullptr);
            require(host.link->request("close_room").at("error") == "room_running", "host closed a running room");
            select_room(*admin, room_id);
            ok(admin->request("close_room"));
            expect_listing(0, 0, 0, nullptr);
        }
        void sheriff_and_private_history() {
            auto by_role = [&](std::string_view role) -> Player& {
                const auto found = std::find_if(players.begin(), players.end(), [&](const Player& p) { return p.self.at("current_game").at("role").get_ref<const std::string&>() == role; });
                require(found != players.end(), "missing test role");
                return *found;
            };
            auto& magician = by_role("magician");
            auto& seer = by_role("seer");
            auto& villager = by_role("villager");
            const auto selected = villager.self.at("seat"), wolf = by_role("werewolf").self.at("seat");
            ok(magician.command({{"action", "use_skill"}, {"skill_instance_id", magician.action("use_skill").at("skill_instance_id")}, {"targets", {selected, wolf}}}, true));
            advance_until("night_step", "seer");
            ok(seer.command({{"action", "use_skill"}, {"skill_instance_id", seer.action("use_skill").at("skill_instance_id")}, {"targets", {selected}}}, true));
            advance_public_window();
            seer.enter_window(host.room);
            const auto live = seer.self.at("current_game");
            const auto& history = live.at("knowledge").back();
            require(history.at("target") == selected && history.at("faction") == 2 && live.at("skills").front().at("previous_targets") == Json::array({selected}), "swapped inspection disclosed effective seat");
            seer.refresh();
            require(seer.self.at("current_game") == live, "explicit snapshot changed inspection history");
            reconnect(seer);
            advance_until("phase", "sheriff_signup");
            auto& second = by_role("werewolf");
            ok(villager.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
            ok(second.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
            advance_until("phase", "sheriff_vote");
            second.link->disconnect();
            host.refresh();
            require(host.room.at("current_game").at("candidates").size() == 2 && host.room.at("current_game").at("phase") == "sheriff_vote", "temporary disconnect ended election");
            restore_connection(second);
            const auto window = host.room.at("window_id").get<std::string>();
            ok(second.link->request("leave_room"));
            host.read_snapshot([&](const Json& frame) { return !frame.at("current_game").is_null() && frame.at("current_game").at("sheriff") == selected; });
            require(host.room.at("window_id") != window, "departure did not close the vote");
            const auto receipt = ok(host.link->request("sync_events", {{"data", {{"game_id", host.room.at("game_id")}, {"private_stream_id", host.self.at("private_stream_id")}, {"public_seq", "0"}, {"private_seq", "0"}}}}));
            const auto after = std::stoull(receipt.at("after_version").get<std::string>());
            const auto batch = host.link->until([&](const Json& f) { return f.value("event", "") == "sync_batch" && f.at("stream") == "public" && std::stoull(f.at("version").get<std::string>()) > after; });
            int results = 0, badges = 0;
            for (const auto& event : batch.at("events")) {
                if (event.value("window_id", "") != window) continue;
                if (event.at("event") == "vote_result") {
                    require(event.at("result") == "elected" && event.at("seats") == Json::array({selected}), "incorrect sheriff verdict");
                    ++results;
                } else if (event.at("event") == "badge_changed") {
                    require(event.at("holder") == selected, "badge assigned to wrong candidate");
                    ++badges;
                }
            }
            require(results == 1 && badges == 1, "missing or duplicate election events");

            select_room(*second.link, room_id);
            Client recovery(port);
            server.send({{"op", "arm_workers"}});
            server.await_event("workers_armed");
            second.link->submit("join_room", {{"request_id", "10"}});
            recovery.submit("reconnect", {{"user_id", seer.id}, {"token", seer.token}, {"request_id", "11"}});
            const auto pending = recovery.until([](const Json& frame) { return frame.value("event", "") == "authenticated"; });
            require(pending.at("room_pending") == true && !pending.contains("request_id"), "premature reconnect result");
            seer.link->until([](const Json& frame) { return frame.value("event", "") == "replaced"; });
            for (auto* link : {second.link.get(), &recovery}) {
                require(link->request("room_snapshot", {{"request_id", "12"}}) == Json{{"op", "room_snapshot"}, {"request_id", "12"}, {"ok", false}, {"error", "busy"}}, "pending membership exposed a snapshot");
                require(link->request("switch_room", {{"room_id", room_id}}).at("error") == "busy", "pending entry allowed a switch");
            }
            server.send({{"op", "release_workers"}});
            require(ok(second.link->await_response("join_room")).at("request_id") == "10", "join correlation lost");
            const auto restored = ok(recovery.await_response("reconnect"));
            require(restored.at("request_id") == "11" && restored.at("room_id") == room_id, "restore correlation lost");
            recovery.disconnect();
            require(host.link->request("close_room").at("error") == "room_running", "host closed a running room");
            select_room(*admin, room_id);
            ok(admin->request("close_room"));
            second.link->until([](const Json& frame) { return frame.value("event", "") == "room_closed"; });
            Client lobby(port);
            const auto unbound = ok(lobby.request("reconnect", {{"user_id", seer.id}, {"token", seer.token}, {"request_id", "13"}}));
            require(unbound.at("room_pending") == false && !unbound.contains("room_id") && unbound.at("request_id") == "13", "closed room restored a membership");
            ok(lobby.request("list_rooms"));
        }
        void large_replay() {
            advance_until("night_step", "seer");
            auto found = std::find_if(players.begin(), players.end(), [](const auto& peer) { return peer.self.at("current_game").at("role") == "seer"; });
            require(found != players.end(), "fixture seer missing");
            auto& seer = *found;
            const auto skill = seer.action("use_skill");
            const auto target = skill.at("candidates").front();
            ok(seer.command({{"action", "use_skill"}, {"skill_instance_id", skill.at("skill_instance_id")}, {"targets", {target}}}, true));
            advance_public_window();
            seer.enter_window(host.room);
            const auto frozen = seer.self.at("current_game").at("knowledge");
            require(frozen.size() == 16001 && frozen.front().at("kind") == "skill_choice" && frozen.dump().size() > game_def::Endpoint::PENDING_BYTE_LIMIT, "fixture did not produce a large history");
            const auto request_sync = [&] {
                auto receipt = ok(seer.link->request("sync_events", {{"data", {{"private_stream_id", seer.self.at("private_stream_id")}, {"game_id", seer.room.at("game_id")}, {"public_seq", "0"}, {"private_seq", "0"}}}}));
                auto first = seer.link->until([](const auto& m) { return m.value("event", "") == "sync_batch" && m.at("stream") == "public"; });
                const Json& version = first.at("version");
                require(std::stoull(version.get<std::string>()) > std::stoull(receipt.at("after_version").get<std::string>()), "stale large replay");
                auto second = seer.link->until([&](const auto& m) { return m.value("event", "") == "sync_batch" && m.at("stream") == "private" && m.at("version") == version; });
                require(second.at("events").size() == 64 && second.at("truncated") == true, "private replay suffix lost");
                return version;
            };
            const auto window = host.room.at("window_id");
            const auto version = request_sync();
            bool switched = false;
            seer.link->page_started = [&](const Json& header) {
                if (header.at("version") != version || header.at("kind") != "private_snapshot") return;
                require(header.at("private_stream_id") == seer.self.at("private_stream_id"), "private snapshot page lost stream identity");
                advance_public_window();
                switched = true;
            };
            seer.read_snapshot([&](const Json& view) { return view.at("version") == version; });
            seer.link->page_started = {};
            require(switched && seer.self.at("window_id") == window && seer.self.at("current_game").at("knowledge") == frozen, "large group mixed versions or dropped knowledge");
            // Reconnect while an old explicit group is still being read.
            const auto replacing = request_sync();
            auto replacement = std::make_unique<Client>(port);
            replacement->keep_game_messages = true;
            bool rebound = false;
            seer.link->page_started = [&](const Json& header) {
                if (header.at("version") != replacing || header.at("kind") != "private_snapshot") return;
                ok(replacement->request("reconnect", {{"user_id", seer.id}, {"token", seer.token}}));
                rebound = true;
            };
            try {
                seer.read_snapshot([&](const Json& view) { return view.at("version") == replacing; });
            } catch (const std::exception&) {
                if (!rebound) throw;
            }
            require(rebound, "connection was not replaced during pagination");
            seer.link = std::move(replacement);
            seer.read_snapshot([&](const Json& view) { return std::stoull(view.at("version").get<std::string>()) > std::stoull(replacing.get<std::string>()); });
            require(seer.self.at("current_game").at("knowledge") == frozen && seer.self.at("window_id") == host.room.at("window_id"), "replacement lost current private history");
            server.send({{"op", "metrics"}});
            const auto peak = server.await_event("metrics").at("peak_pending_bytes").get<std::size_t>();
            std::printf("knowledge_bytes=%zu peak_pending_bytes=%zu\n", frozen.dump().size(), peak);
            require(peak <= game_def::Endpoint::PENDING_BYTE_LIMIT, "large replay exceeded connection budget");
        }
        void publication_scope() {
            std::vector<Player*> peers{&host};
            for (auto& player : players)
                peers.push_back(&player);
            std::map<std::string, std::set<std::string>> delivered;
            for (auto* peer : peers)
                peer->link->observed = [&, peer](const Json& frame, std::size_t) {
                    if (frame.value("event", "") == "private_snapshot") delivered[frame.at("version")].insert(peer->id);
                    if (frame.value("event", "") == "room_snapshot") require(!frame.contains("wolf_attack_votes"), "pack votes in public view");
                };
            const auto measure = [&](Player& actor, const Json& action, bool team, bool closes = false) {
                actor.refresh();
                const auto before = actor.room;
                const auto known = actor.self.at("current_game").at("mutual_wolves");
                ok(actor.command(action, true));
                actor.read_snapshot([&](const Json& view) {
                    return view.at("game_id") == before.at("game_id") && (view.at("window_id") != before.at("window_id")) == closes &&
                           std::stoull(view.at("version").get<std::string>()) > std::stoull(before.at("version").get<std::string>());
                });
                const auto version = actor.self.at("version").get<std::string>();
                std::set<std::string> expected{actor.id};
                for (auto* peer : peers) {
                    if (peer == &actor) continue;
                    if (closes || (team && std::find(known.begin(), known.end(), peer->self.at("seat")) != known.end())) {
                        expected.insert(peer->id);
                        peer->read_snapshot([&](const Json& view) { return view.at("version") == version; });
                    } else {
                        // An explicit worker snapshot drains earlier output on this socket.
                        peer->refresh();
                    }
                }
                require(delivered.at(version) == expected, "incorrect private snapshot recipients");
            };
            advance_until("night_step", "wolves");
            std::vector<Player*> wolves;
            for (auto& peer : players)
                if (peer.self.at("current_game").at("role") == "werewolf") wolves.push_back(&peer);
            require(wolves.size() == 3, "expected three packmates and a hidden wolf");
            const auto victim = std::find_if(players.begin(), players.end(), [](const Player& p) { return p.self.at("current_game").at("role") == "villager"; });
            require(victim != players.end(), "missing wolf attack target");
            const auto seat = wolves[0]->self.at("seat");
            const Json cast{{"seat", seat}, {"target", victim->self.at("seat")}};
            measure(*wolves[0], {{"action", "use_skill"}, {"skill_instance_id", wolves[0]->action("use_skill").at("skill_instance_id")}, {"targets", {cast.at("target")}}}, true);
            require(wolves[0]->self.at("current_game").at("wolf_attack_votes").empty() && wolves[1]->self.at("current_game").at("wolf_attack_votes") == Json::array({cast}), "wrong cast vote");
            reconnect(*wolves[1]);
            measure(*wolves[1], {{"action", "pass"}}, true);
            const Json pass{{"seat", wolves[1]->self.at("seat")}, {"target", nullptr}};
            require(wolves[0]->self.at("current_game").at("wolf_attack_votes") == Json::array({pass}), "explicit abstention lost");
            const auto& both = wolves[2]->self.at("current_game").at("wolf_attack_votes");
            require(both.size() == 2 && std::find(both.begin(), both.end(), cast) != both.end() && std::find(both.begin(), both.end(), pass) != both.end(), "teammate votes lost");
            for (auto* peer : peers)
                if (peer->self.at("current_game").is_null() || peer->self.at("current_game").at("role") != "werewolf") require(!peer->self.at("current_game").contains("wolf_attack_votes"), "private votes leaked");
            advance_until("phase", "exile_vote");
            std::vector<Player*> voters;
            for (auto& peer : players) {
                require(!peer.self.at("current_game").contains("wolf_attack_votes"), "previous window's votes retained");
                if (!peer.action("vote").is_null()) voters.push_back(&peer);
            }
            require(voters.size() > 2, "missing voters");
            const auto public_seq = host.room.at("public_seq");
            const auto ballot_window = host.room.at("window_id");
            const Json abstain{{"action", "vote"}, {"target", nullptr}};
            measure(*voters.front(), {{"action", "vote"}, {"target", voters[1]->self.at("seat")}}, false);
            ok(voters[1]->command({{"action", "vote"}, {"target", voters.front()->self.at("seat")}}, true));
            for (std::size_t i = 2; i + 1 < voters.size(); ++i)
                ok(voters[i]->command(abstain, true));
            measure(*voters.back(), abstain, false, true);
            require(host.room.at("current_game").at("phase") == "tie_speech", "last ballot did not open PK");
            reconnect(*voters.front());
            const auto& pk = voters.front()->room.at("current_game");
            require(pk.at("vote").at("kind") == "exile" && pk.at("vote").at("round") == 1 && pk.at("speech").at("order").size() == 2, "PK reconnect lost the voting context");
            require(voters.front()->self.at("current_game").at("submitted").empty(), "PK carried over a prior ballot");
            const auto expected_next = pk.at("speech").at("next");
            advance_public_window();
            require(host.room.at("current_game").at("speech").at("current") == expected_next, "announced next speaker was skipped");
            advance_public_window();
            restore_connection(*voters.back());
            const auto& vote = voters.back()->room.at("current_game").at("vote");
            require(vote.at("kind") == "exile" && vote.at("round") == 1 && vote.at("candidates").size() == 2, "PK ballot reconnect lost context");
            const auto ack = ok(host.link->request("sync_events", {{"data", {{"game_id", host.room.at("game_id")}, {"public_seq", public_seq}, {"private_stream_id", host.self.at("private_stream_id")}, {"private_seq", host.self.at("private_seq")}}}}));
            const auto after = std::stoull(ack.at("after_version").get<std::string>());
            const auto batch = host.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.at("stream") == "public" && std::stoull(m.at("version").get<std::string>()) > after; });
            int verdicts = 0;
            for (auto event : batch.at("events")) {
                require(event.at("event") != "ballots", "private ballots appeared in public replay");
                if (event.at("event") != "vote_result") continue;
                event.erase("seq");
                require(event == Json{{"event", "vote_result"}, {"window_id", ballot_window}, {"kind", "exile"}, {"round", 0}, {"result", "pk"}, {"seats", vote.at("candidates")}}, "incorrect dark-ballot PK verdict");
                ++verdicts;
            }
            require(verdicts == 1, "missing or duplicate PK verdict in public replay");
            for (auto* peer : peers)
                peer->link->observed = {};
        }
        void abort_match() {
            select_room(*admin, room_id);
            ok(admin->request("force_abort"));
            host.refresh();
            require(host.room.at("current_game").is_null() && host.room.at("room_state") == "idle", "abort did not reopen preparation");
            const auto& out = host.room.at("last_result").at("outcome");
            require(out.at("reason") == "administrator_abort" && !out.contains("cards") && !out.contains("winning_players"), "abort revealed hands");
        }

        bool exercise_skill(Player& p, const Json& action) {
            const auto skill = action.at("skill");
            Json candidates = action.at("candidates");
            const int count = action.at("min_targets");
            if (count && candidates.empty()) return false;
            Json use{{"action", "use_skill"}, {"skill_instance_id", action.at("skill_instance_id")}, {"targets", Json::array()}};
            if (action.contains("selected_skills")) use["selected_skill"] = action.at("selected_skills").front();
            if (action.contains("helper_count")) {
                const auto& helpers = action.at("helpers");
                use["helpers"] = Json(helpers.begin(), helpers.begin() + action.at("helper_count").get<int>());
            }
            for (std::size_t i = 0; i < std::max<std::size_t>(1, candidates.size()); ++i) {
                use["targets"] = Json::array();
                for (int n = 0; n < count; ++n)
                    use["targets"].push_back(candidates.at((i + n) % candidates.size()));
                const auto reply = p.command(use, true);
                if (reply.value("ok", false)) {
                    if (p.room.at("current_game").at("phase") == "night_actions") {
                        const bool advanced = reply.at("window_id") != p.room.at("window_id");
                        const auto repeated = p.command(use, true);
                        if (repeated.at("error") == "game_not_running") {
                            // The final night action can settle victory without advancing the window ID.
                            p.refresh();
                            require(p.room.at("game_id") == reply.at("game_id") && p.room.at("current_game").is_null() &&
                                        p.room.at("last_result").at("outcome").at("reason") == "victory",
                                    "repeat rejected as game_not_running before victory");
                            return true;
                        }
                        require(repeated.at("error") == (advanced ? "stale_window" : "duplicate_action"), "unexpected rejection for a repeated night action");
                        if (advanced) return true;
                        p.refresh();
                        const auto& submitted = p.self.at("current_game").at("submitted");
                        auto expected = use;
                        expected["skill"] = skill;
                        expected["source"] = action.at("source");
                        require(std::find(submitted.begin(), submitted.end(), expected) != submitted.end(), "private snapshot lost submitted skill or source");
                    }
                    return true;
                }
                require(reply.value("error", "") == "invalid_target", "advertised skill rejected outside hidden target rules");
            }
            return false;
        }
        void play(int winner) {
            const bool exercise = winner == 0;
            std::set<std::string> used;
            std::optional<std::size_t> dream_target;
            host.refresh();
            for (int step = 0; step < 1100; ++step) {
                admin->pong();
                if (step) {
                    // A timeout or accepted turn-ending command publishes the next window.
                    // Victory may keep the same window ID and change only the phase.
                    const auto previous = std::stoull(host.room.at("version").get<std::string>());
                    host.read_snapshot([&](const Json& m) {
                        return m.at("game_id") == host.room.at("game_id") && std::stoull(m.at("version").get<std::string>()) > previous &&
                               (m.at("window_id") != host.room.at("window_id") || m.at("current_game").is_null() != host.room.at("current_game").is_null());
                    });
                }
                const auto phase = host.room.at("current_game").is_null() ? "finished" : host.room.at("current_game").at("phase").get<std::string>();

                if (phase == "finished") {
                    const auto& end = host.room.at("last_result").at("outcome");
                    const auto ack = ok(host.link->request("sync_events", {{"data", {{"private_stream_id", host.self.at("private_stream_id")}, {"game_id", host.room.at("game_id")}, {"public_seq", "1000000"}, {"private_seq", "0"}}}}));
                    const auto after = std::stoull(ack.at("after_version").get<std::string>());
                    const auto log = host.link->until([&](const Json& m) { return m.value("event", "") == "sync_batch" && m.value("stream", "") == "public" && std::stoull(m.value("version", "0")) > after; });
                    bool death = false, ended = false, ballot = false;
                    for (const auto& event : log.at("events")) {
                        const auto kind = event.at("event");
                        require(kind != "knowledge" && kind != "card_dealt" && !event.contains("death_cause"), "personal information in public history");
                        if (kind == "ballots") {
                            ballot = true;
                            for (const auto& vote : event.at("votes")) {
                                require(vote.at("seat").is_number_unsigned() && vote.at("weight").get<int>() > 0, "invalid public ballot");
                                require((vote.at("submission") == "cast") == !vote.at("target").is_null(), "wrong public ballot submission");
                            }
                        }
                        death |= kind == "death";
                        ended |= kind == "game_ended" && event.at("cards") == end.at("cards");
                    }
                    require(death && ended && (exercise || ballot), "terminal history missing death, effective ballot or result");
                    require(end.at("reason") == "victory" && (exercise || end.at("winning_factions") == Json::array({winner})) && end.at("cards").size() == players.size(), "wrong victory or missing reveals");
                    read_player_windows();
                    for (auto& p : players) {
                        const auto& winners = end.at("winning_players");
                        const bool included = std::find(winners.begin(), winners.end(), p.id) != winners.end();
                        const auto& result = p.self.at("last_result");
                        const auto& target = result.at("idol");
                        const auto expected = result.at("dealt_role") == "lonely_maiden" && !target.is_null()
                                                  ? players.at(target.get<std::size_t>()).self.at("last_result").at("faction")
                                                  : result.at("faction");
                        require(p.self.at("last_result").at("winning_faction") == expected && included == (expected == end.at("winning_factions").front()), "individual victory disagrees with the chosen idol or faction");
                    }
                    return;
                }
                if (exercise && host.room.at("current_game").at("night").get<int>() >= 3) {
                    abort_match();
                    return;
                }
                if (!host.room.at("current_game").at("speaker").is_null()) {
                    auto& p = players.at(host.room.at("current_game").at("speaker").get<std::size_t>());
                    p.enter_window(host.room);
                    require(!p.action("end_speech").is_null(), "speaker cannot end speech");
                    if (recovered.insert(phase).second) reconnect(p);
                    if (!spoke) {
                        const std::string wolf = "\xf0\x9f\x90\xba";
                        std::string text;
                        for (int i = 0; i < 500; ++i)
                            text += wolf;
                        const auto original = p.room;
                        require(p.command({{"action", "game_chat"}, {"text", text + "a"}}, true).at("error") == "message_too_large", "501 scalars accepted");
                        ok(p.command({{"action", "game_chat"}, {"text", text}}, true));
                        p.refresh();
                        const std::string chinese = "中文";
                        std::string line;
                        for (int i = 0; i < 250; ++i)
                            line += chinese;
                        Json escaped{{"op", "game_request"}, {"data", {{"action", "game_chat"}, {"text", line}, {"game_id", p.room.at("game_id")}, {"window_id", p.room.at("window_id")}, {"sequence", std::to_string(std::stoull(p.self.at("current_game").at("last_sequence").get<std::string>()) + 1)}}}};
                        p.link->send(escaped.dump(-1, ' ', true));
                        ok(p.link->await_response("game_request"));
                        p.refresh();
                        require(original.at("window_id") == p.room.at("window_id") && p.room.at("remaining_ms") <= original.at("remaining_ms"), "speech reset its window");
                        check_sync(p);
                        spoke = true;
                    }
                    if (exercise && used.insert("speech_timeout").second) {
                        tick();
                        continue;
                    }
                    if (exercise) {
                        const auto ability = p.action("use_skill");
                        if (!ability.is_null() && used.insert(ability.at("skill").get<std::string>()).second && exercise_skill(p, ability)) continue;
                    }
                    ok(p.command({{"action", "end_speech"}}, true));
                    continue;
                }
                if (phase == "exile_vote" || phase == "sheriff_vote" || phase == "tie_vote") {
                    const auto candidates = host.room.at("current_game").at("vote").at("candidates");
                    int best = 20;
                    Json target;
                    for (const auto& seat : candidates) {
                        const auto& self = players.at(seat.get<std::size_t>()).self;
                        const auto faction = self.at("current_game").at("faction").get<int>();
                        const int rank = faction == 3 && winner != 3 ? 0 : faction == (winner == 2 ? 1 : 2) ? (self.at("current_game").at("role") == "villager" ? 1 : 2)
                                                                                                            : 9;
                        if (rank < best) {
                            target = seat;
                            best = rank;
                        }
                    }
                    // Exile the puffer once while its first daytime response is still available.
                    if (winner == 1 && phase == "exile_vote" && used.insert("puffer_ballot").second) {
                        for (const auto& seat : candidates)
                            if (players.at(seat.get<std::size_t>()).self.at("current_game").at("role") == "pufferfish") {
                                target = seat;
                                break;
                            }
                    }
                    read_player_windows();
                    std::vector<Player*> voters;
                    const bool tie = exercise && phase == "sheriff_vote" && candidates.size() >= 2;
                    int voter = 0;
                    for (auto& p : players)
                        if (!p.action("vote").is_null()) {
                            if (recovered.insert(phase).second) reconnect(p);
                            Json ballot = target;
                            if (tie) {
                                ballot = voter < 2 ? candidates.at(voter) : Json(nullptr);
                                ++voter;
                            }
                            p.submit_command({{"action", "vote"}, {"target", ballot}}, true);
                            voters.push_back(&p);
                        }
                    require(!voters.empty(), "vote window has no eligible voters");
                    for (auto* p : voters)
                        ok(p->link->await_response("game_request"));
                    continue;
                }
                bool changed = false;
                read_player_windows();
                for (auto& p : players) {
                    const auto actions = p.self.at("actions");
                    for (const auto& a : actions) {
                        const auto name = a.at("action");
                        if (name == "decision") {
                            if (recovered.insert(phase).second) reconnect(p);
                            const auto choices = a.at("choices");
                            const bool reject = std::find(choices.begin(), choices.end(), "reject") != choices.end();
                            Json choice = reject ? Json("reject") : choices.front();
                            Json targets = Json::array();
                            if (exercise && choices.size() > 1) {
                                choice = choices.front() == "reject" ? choices.at(1) : choices.front();
                                if (choice != "reject")
                                    for (int n = 0; n < a.at("min_targets").get<int>(); ++n)
                                        targets.push_back(a.at("candidates").at(n));
                            }
                            auto answer = Json{{"action", "decision"}, {"decision_id", a.at("decision_id")}, {"choice", choice}, {"targets", targets}};
                            auto wrong = answer;
                            wrong["decision_id"] = "18446744073709551615";
                            require(!p.command(wrong, true).at("ok").get<bool>(), "stale decision accepted");
                            ok(p.command(answer, true));
                            changed = phase != "collaboration" || command_advanced_window();
                            break;
                        }
                        if (name == "sheriff_candidacy" && phase == "sheriff_signup" && (&p == &players.front() || (exercise && &p == &players.at(1)))) {
                            if (recovered.insert(phase).second) reconnect(p);
                            ok(p.command({{"action", "sheriff_candidacy"}, {"standing", true}}, true));
                            break;
                        }
                        if (exercise && name == "game_chat" && a.value("channel", "") == "faction" && used.insert("faction_chat").second) {
                            ok(p.command({{"action", "game_chat"}, {"text", "team"}}, true));
                            p.refresh();
                        }
                        if (name == "pass" && !exercise && used.insert("night_pass").second) {
                            ok(p.command({{"action", "pass"}}, true));
                            if (command_advanced_window()) break;
                            p.refresh();
                            require(p.action("pass").is_null() && p.self.at("current_game").at("submitted").back().at("scope") == "remaining" && p.self.at("current_game").at("submitted").back().at("action") == "pass", "accepted night pass was not restored");
                            break;
                        }
                        if (name != "use_skill") continue;
                        const auto skill = a.at("skill");
                        if (exercise) {
                            if (recovered.insert("skill:" + skill.get<std::string>()).second) reconnect(p);
                            if (exercise_skill(p, a)) {
                                changed = p.room.at("current_game").is_null();
                                break;
                            }
                            continue;
                        }
                        if (skill != "dream" && skill != "choose_idol" && skill != "inspect_alignment") continue;
                        const auto available = a.at("candidates");
                        if (available.empty()) continue;
                        auto target = available.front();
                        if (skill == "inspect_alignment") {
                            const auto safe = std::find_if(available.begin(), available.end(), [&](const auto& seat) {
                                const auto& self = players.at(seat.template get<std::size_t>()).self;
                                return self.at("current_game").at("role") == "villager";
                            });
                            if (safe == available.end()) continue;
                            target = *safe;
                        }
                        if (skill == "dream") {
                            for (const auto& seat : available)
                                if (seat.get<std::size_t>() != dream_target) {
                                    target = seat;
                                    break;
                                }
                            dream_target = target.get<std::size_t>();
                        }
                        if (skill == "choose_idol")
                            for (const auto& seat : available)
                                if (players.at(seat.get<std::size_t>()).self.at("current_game").at("faction") == winner) {
                                    target = seat;
                                    break;
                                }
                        if (recovered.insert(phase).second) reconnect(p);
                        ok(p.command({{"action", "use_skill"}, {"skill_instance_id", a.at("skill_instance_id")}, {"targets", {target}}}, true));
                        break;
                    }
                    if (changed || command_advanced_window()) break;
                }
                if (!changed) tick();
            }
            throw std::runtime_error("match did not finish");
        }
    };
} // namespace
int main(int argc, char** argv) {
    try {
        require(argc == 3 || argc == 4, "expected fixture, preset and optional scenario");
        const std::string family(argv[2]);
        const std::string_view scenario = argc == 4 ? argv[3] : "";
        Table table(argv[1], family);
        if (scenario == "guarded_clock")
            table.guarded_clock();
        else if (scenario == "awakening_privacy")
            table.awakening_privacy();
        else if (scenario == "collaboration_windows")
            table.collaboration_windows();
        else if (scenario == "eliminated_observer")
            table.eliminated_observer();
        else if (scenario == "custom") {
            table.locked_deals();
            table.custom_room();
        } else if (scenario == "sheriff_departure") {
            auto config = ok(table.host.command({{"action", "get_template"}})).at("configuration");
            config["action"] = "set_template";
            config["deck"].erase("fool");
            config["deck"]["magician"] = 1;
            config["rules"]["sheriff"] = true;
            ok(table.host.command(config));
            table.start();
            table.sheriff_and_private_history();
        } else if (scenario == "publication_scope") {
            auto config = ok(table.host.command({{"action", "get_template"}})).at("configuration");
            config["action"] = "set_template";
            config["deck"]["werewolf"] = 3;
            config["deck"]["hidden_wolf"] = 1;
            config["rules"]["public_ballots"] = false;
            ok(table.host.command(config));
            table.start();
            table.publication_scope();
            table.abort_match();
        } else if (scenario == "large_replay") {
            table.start();
            table.large_replay();
        } else {
            require(scenario.empty(), "unknown match scenario");
            table.start();
            const auto first = table.host.room.at("game_id");
            if (family == "six_player_open") {
                table.full_room_permissions();
                table.replay_boundaries();
            }
            table.play(1);
            if (family == "six_player_open") table.check_rematch_lobby();
            table.start();
            require(table.host.room.at("game_id") != first, "rematch reused ID");
            table.play(2);
            if (family == "cloud_investigation" || family == "salon_night" || family == "cursed_fox_crow") {
                table.start();
                table.play(3);
            }
            table.start();
            table.play(0);
            if (family == "animal_dream") require(table.recovered.contains("after_vote"), "puffer reaction window never recovered");
        }
        table.server.send({{"op", "stop"}});
        require(table.server.await_exit() == 0, "fixture shutdown failed");
        return 0;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "match: %s\n", e.what());
        return 1;
    }
}
