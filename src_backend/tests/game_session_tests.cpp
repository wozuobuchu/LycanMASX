#include "GAME_NET/connection.hpp"
#include "GAME_NET/session_service.hpp"
#include "GAME_RT/olroom.hpp"
#include "GAME_SYNC/frames.hpp"
#include "template_requests.hpp"

#include <algorithm>
#include <cstdio>
#include <stdexcept>
#include <thread>

namespace allocation_test {
    void fail_after(std::size_t successful_allocations) noexcept;
    void disarm() noexcept;
} // namespace allocation_test

namespace game_sync {
    // The room worker and request parser share game time. Session leases keep their real clock.
    std::atomic<std::int64_t> session_game_offset_ms{0};
    std::chrono::steady_clock::time_point game_now() noexcept {
        return std::chrono::steady_clock::now() + std::chrono::milliseconds{session_game_offset_ms.load(std::memory_order_relaxed)};
    }
} // namespace game_sync

namespace {
    using namespace game_def;
    using game_net::SessionService;
    using namespace std::chrono_literals;
    constexpr std::size_t REQUESTS_PER_TICK = 256;
    // Expiry scenarios freeze only the public session clock; worker scheduling remains real.
    std::optional<Clock::time_point> scan_time;
    Clock::time_point test_now() { return scan_time.value_or(Clock::now()); }

    void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    struct DeliveryGate {
        std::atomic<bool> armed{false};
        std::atomic<bool> blocked{false};
        std::atomic<bool> released{false};
        ~DeliveryGate() { released.store(true); }
    };
    struct Client {
        std::shared_ptr<Endpoint> endpoint = std::make_shared<Endpoint>();
        std::shared_ptr<SessionState> session;
        std::shared_ptr<Membership> membership;
        std::optional<olroom::RoomHandle> selected_room;
        std::shared_ptr<DeliveryGate> gate = std::make_shared<DeliveryGate>();
        std::vector<Json> messages;
        std::string token;

        explicit Client(std::uint64_t id) {
            endpoint->connection_id = id;
            endpoint->touch(test_now());
        }
        ~Client() { gate->released.store(true); }

        void drain() {
            Delivery delivery;
            while (endpoint->try_pop_delivery(delivery)) {
                if (!delivery.terminal && delivery.session && !is_current(delivery.session, endpoint)) continue;
                if (delivery.session && !delivery.terminal) session = delivery.session;
                if (delivery.binding_update == BindingUpdate::bind && delivery.membership && delivery.membership->state.load() == MembershipState::joined) {
                    membership = delivery.membership;
                    selected_room = olroom::RoomHandle{membership->room_id, membership->room};
                }
                if (delivery.binding_update == BindingUpdate::clear && (!delivery.membership || membership == delivery.membership)) membership.reset();
                const auto accept = [&](const std::string& wire) {
                    require(wire.size() <= MAX_MESSAGE_BYTES, "oversized output");
                    auto parsed_message = Json::parse(wire);
                    require(!parsed_message.contains("seq"), "output contains a removed sequence field");
                    if (parsed_message.value("event", "") == "session_expired")
                        require(delivery.terminal && delivery.close && delivery.binding_update == BindingUpdate::clear, "expiry notification did not terminate and clear the binding");
                    if (parsed_message.value("event", "") == "event_batch")
                        for (const auto& item : parsed_message.at("events"))
                            messages.push_back(item);
                    messages.push_back(std::move(parsed_message));
                };
                if (delivery.frames) {
                    OutputCursor cursor{delivery.frames, {}};
                    while (cursor.index < cursor.frames->size())
                        accept(*cursor.next());
                } else
                    accept(delivery.payload());
            }
        }

        bool timed_out() {
            drain();
            for (auto it = messages.rbegin(); it != messages.rend(); ++it)
                if (it->value("event", "") == "connection_status") return it->at("timed_out").get<bool>();
            throw std::runtime_error("missing connection status event");
        }
    };

    template <typename Predicate>
    void wait_for(Predicate predicate) {
        const auto deadline = Clock::now() + 4s;
        do {
            SessionService::poll(test_now());
            if (predicate()) return;
            std::this_thread::sleep_for(1ms);
        } while (Clock::now() < deadline);
        throw std::runtime_error("session operation timed out");
    }

    Json await_response(Client& client, Operation operation) {
        Json result;
        wait_for([&] {
            client.drain();
            for (auto it = client.messages.begin(); it != client.messages.end(); ++it) {
                if (it->value("op", "") == operation_name(operation)) {
                    result = std::move(*it);
                    if (operation == Operation::register_user && result.value("ok", false)) client.token = result.at("token").get<std::string>();
                    client.messages.erase(it);
                    return true;
                }
            }
            return false;
        });
        return result;
    }

    struct ExpectedResponse {
        Client& client;
        Operation operation;
        std::string_view error = {};
    };

    // Submit the entire batch before collecting each client's replies by operation.
    void expect_responses(const std::vector<ExpectedResponse>& pending) {
        for (const auto& item : pending) {
            const auto result = await_response(item.client, item.operation);
            require(result.value("ok", false) == item.error.empty() && result.value("error", "") == item.error, "unexpected batched response");
        }
    }

    void require_no_response(Client& client, Operation operation) {
        client.drain();
        for (const auto& message : client.messages)
            require(message.value("op", "") != operation_name(operation), "premature or duplicate operation result");
    }

    std::shared_ptr<const Request> parsed(Json object) {
        std::string error;
        auto request = parse_request(object.dump(), error);
        require(static_cast<bool>(request), error.c_str());
        auto timed_request = std::make_shared<Request>(*request);
        timed_request->received_at = test_now();
        return timed_request;
    }

    Operation enqueue_control(Client& client, Json object, bool bot = false, RequestPermission permission = RequestPermission::USER) {
        auto request = std::make_shared<Request>(*parsed(std::move(object)));
        request->bot = bot;
        auto command = std::make_shared<game_net::ControlRequest>();
        command->request = request;
        command->endpoint = client.endpoint;
        command->session = client.session;
        command->registration_permission = permission;
        command->selected_room = client.selected_room;
        require(SessionService::request_push(command), "control enqueue failed");
        return command->request->operation;
    }

    Json control(Client& client, Json object, bool bot = false, RequestPermission permission = RequestPermission::USER) {
        return await_response(client, enqueue_control(client, std::move(object), bot, permission));
    }

    Operation enqueue_room(Client& client, Json object, std::optional<olroom::RoomHandle> selection = {}) {
        auto command = std::make_shared<RoomRequest>();
        if (client.gate->armed.exchange(false)) {
            command = std::shared_ptr<RoomRequest>(new RoomRequest, [gate = client.gate, sender = std::this_thread::get_id()](RoomRequest* finished) {
                delete finished;
                if (std::this_thread::get_id() == sender) return;
                gate->blocked.store(true);
                while (!gate->released.load())
                    std::this_thread::sleep_for(1ms);
            });
        }
        command->request = parsed(std::move(object));
        command->endpoint = client.endpoint;
        command->session = client.session;
        const auto target = selection ? selection : client.selected_room;
        const auto room = target ? target->room.lock() : nullptr;
        if (client.membership && client.membership->room.lock() == room) command->membership = client.membership;
        const auto op = command->request->operation;
        require(room && room->request_push(std::move(command)), "room enqueue failed");
        return op;
    }

    Json room_request(Client& client, Json object, std::optional<olroom::RoomHandle> selection = {}) {
        return await_response(client, enqueue_room(client, std::move(object), selection));
    }

    Operation enqueue_join(Client& client, const olroom::RoomHandle& room) {
        client.selected_room = room;
        return enqueue_control(client, {{"op", "join_room"}});
    }

    Json join_room(Client& client, const olroom::RoomHandle& room) {
        return await_response(client, enqueue_join(client, room));
    }

    void await_host(Client&, Client& host) {
        wait_for([&] { return room_request(host, {{"op", "kick_member"}, {"target_id", "0"}}).value("error", "") == "not_member"; });
    }

    void lifecycle_scenario() {
        require(SessionService::initialize({10ms, 40ms, 8ms}), "service initialization failed");
        require(olroom::GameThreadMachine::initialize(), "runtime initialization failed");
        Client owner(1), bot(2), human(3), duplicate(4);
        // Exercise the presence adapter with overlapping, out-of-order observations from producers.
        Endpoint presence;
        constexpr std::size_t PRODUCERS = 4;
        constexpr std::size_t TOUCH_COUNT = 1024;
        constexpr std::size_t TOUCH_STRIDE = 17;
        const auto newest = Clock::now();
        std::atomic<bool> start{false};
        std::vector<std::jthread> producers;
        for (std::size_t producer = 0; producer < PRODUCERS; ++producer) {
            producers.emplace_back([&, producer](std::stop_token token) {
                while (!start.load()) {
                    if (token.stop_requested()) return;
                    std::this_thread::yield();
                }
                for (std::size_t sample = TOUCH_COUNT; sample > 0; --sample)
                    presence.touch(newest - std::chrono::milliseconds{(sample * TOUCH_STRIDE + producer) % TOUCH_COUNT});
            });
        }
        start.store(true);
        for (auto& producer : producers)
            producer.join();
        require(presence.last_response.load(std::memory_order_relaxed) == clock_ticks(newest), "concurrent responses moved activity backwards");

        const auto registration = enqueue_control(owner, {{"op", "register"}, {"display_name", "Player"}});
        const auto repeated_registration = enqueue_control(owner, {{"op", "register"}, {"display_name", "Player"}});
        require_no_response(owner, registration);
        require(!owner.endpoint->is_authenticated(), "submission executed registration before polling");
        require(await_response(owner, registration)["ok"] == true, "owner registration");
        require(await_response(owner, repeated_registration)["error"] == "already_authenticated", "queued registration bypassed authentication before its receipt");
        expect_responses({
            {bot, enqueue_control(bot, {{"op", "register"}, {"display_name", "Player"}}, true)},
            {human, enqueue_control(human, {{"op", "register"}, {"display_name", "Player"}})},
            {duplicate, enqueue_control(duplicate, {{"op", "register"}, {"display_name", "Player"}})},
        });
        const auto created = control(owner, {{"op", "create_room"}});
        require(created["ok"] == true && created["room_id"] == "0", "automatic creation/entry");
        const auto target_room = *owner.selected_room;
        expect_responses({{bot, enqueue_join(bot, target_room)}, {human, enqueue_join(human, target_room)}});
        const auto last_response = bot.endpoint->last_response.load();
        require(room_request(bot, {{"op", "close_room"}})["error"] == "forbidden", "non-host closure");
        require(bot.endpoint->last_response.load() == last_response, "rejected request refreshed activity");
        // Multiple game requests are processed independently.
        expect_responses({
            {owner, enqueue_room(owner, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})},
            {owner, enqueue_room(owner, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})},
            {owner, enqueue_room(owner, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})},
        });

        // Invalid packets never call touch; timeout changes presence without changing membership.
        std::this_thread::sleep_for(55ms);
        SessionService::poll(test_now());
        require(owner.timed_out(), "timeout notification missing");
        require(owner.membership->state.load() == MembershipState::joined, "timeout removed membership");
        owner.endpoint->touch(test_now());
        std::this_thread::sleep_for(10ms);
        SessionService::poll(test_now());
        require(!owner.timed_out(), "response did not clear timeout");

        Client replacement(5);
        const auto original_session = owner.session;
        const auto original_binding = owner.membership;
        require(control(replacement, {{"op", "reconnect"}, {"user_id", std::to_string(original_session->user->user_id)}, {"token", owner.token}})["ok"] == true, "reconnect failed");
        require(replacement.session == original_session && replacement.membership == original_binding, "identity or membership replaced");
        const auto resumed_request = enqueue_room(replacement, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}});
        owner.endpoint->connected.store(false); // A late close only updates the old transport.
        require(replacement.endpoint->connected.load(), "old close affected new transport");
        expect_responses({{replacement, resumed_request}, {replacement, enqueue_room(replacement, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})}});

        require(room_request(replacement, {{"op", "leave_room"}})["ok"] == true, "owner leave");
        await_host(human, human);
        require(control(human, {{"op", "logout"}})["ok"] == true, "logout failed");
        require(human.session->connection_id.load() == 0 && !is_current(human.session, human.endpoint), "logout did not revoke the connection");
        await_host(bot, bot);
        require(join_room(replacement, target_room)["ok"] == true, "human reentry");
        require(room_request(replacement, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "game request after reentry failed");
        await_host(bot, replacement);
        require(room_request(replacement, {{"op", "kick_member"}, {"target_id", std::to_string(bot.session->user->user_id)}})["ok"] == true, "kick failed");
        bot.drain();
        require(join_room(bot, target_room)["ok"] == true, "kicked member could not rejoin");

        // Disconnect within the default grace period; identity, seat and host remain recoverable.
        replacement.endpoint->connected.store(false);
        SessionService::poll(test_now());
        std::this_thread::sleep_for(80ms);
        require(original_session->connection_id.load() != 0 && replacement.membership->state.load() == MembershipState::joined, "offline identity expired inside the grace period");
        require(room_request(bot, {{"op", "close_room"}})["error"] == "forbidden", "offline host transferred");
        Client resumed(6);
        require(control(resumed, {{"op", "reconnect"}, {"user_id", std::to_string(original_session->user->user_id)}, {"token", owner.token}})["ok"] == true, "late reconnect failed");
        require(room_request(resumed, {{"op", "close_room"}})["ok"] == true, "host closure failed");
        wait_for([&] { return resumed.membership->state.load() == MembershipState::removed; });
        require(control(resumed, {{"op", "logout"}})["ok"] == true, "final logout");
        Client fresh(7);
        require(control(fresh, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "new registration failed");
        require(fresh.session->user->user_id != original_session->user->user_id, "reused identity ID");

        // Cancel entry before pending joins are submitted. The unclaimed room remains available;
        // reuse the existing clients to cover first entry and last-member closure without a timeout wait.
        enqueue_control(fresh, {{"op", "create_room"}});
        const auto logout = enqueue_control(fresh, {{"op", "logout"}});
        require(await_response(fresh, logout)["ok"] == true, "pending creator logout failed");
        std::optional<olroom::RoomHandle> unclaimed;
        wait_for([&] {
            const auto listed = olroom::GameThreadMachine::get_room_list();
            if (!listed) return false;
            require(listed->size() <= 1, "unexpected rooms after creator logout");
            if (!listed->empty()) unclaimed = listed->front();
            return unclaimed.has_value();
        });
        bot.drain();
        require(join_room(bot, *unclaimed)["ok"] == true, "cancelled creator prevented first entry");
        await_host(bot, bot);
        bot.endpoint->connected.store(false);
        require(room_request(bot, {{"op", "kick_member"}, {"target_id", "0"}})["error"] == "not_member", "offline bot lost host authority");
        require(room_request(bot, {{"op", "leave_room"}})["ok"] == true, "last bot leave failed");
        wait_for([&] { return unclaimed->room.expired(); });
    }

    void identity_scenario() {
        Client first(600), second(601), outsider(602), resumed(603), second_resumed(604);
        const auto first_registration = enqueue_control(first, {{"op", "register"}, {"display_name", "Same name"}});
        const auto second_registration = enqueue_control(second, {{"op", "register"}, {"display_name", "Same name"}});
        const auto first_result = await_response(first, first_registration);
        const auto second_result = await_response(second, second_registration);
        const auto first_id = first_result.at("user_id");
        const auto second_id = second_result.at("user_id");
        require(first_result["ok"] == true && second_result["ok"] == true && first_id != second_id, "duplicate credentials did not create independent identities");
        require(first.token.size() == MAX_TOKEN_BYTES && second.token.size() == MAX_TOKEN_BYTES && first.token != second.token, "registration did not issue independent tokens");
        require(first.session != second.session && first.session->user->display_name == second.session->user->display_name, "duplicate name linked identities");

        // Trusted callers bypass wire parsing, but must use the same registration contract.
        for (const bool missing_name : {true, false}) {
            auto request = std::make_shared<Request>();
            request->operation = Operation::register_user;
            request->display_name = missing_name ? "" : "Player";
            request->token = missing_name ? "" : "legacy";
            auto command = std::make_shared<game_net::ControlRequest>();
            command->request = request;
            command->endpoint = outsider.endpoint;
            require(SessionService::request_push(command), "trusted invalid registration admission failed");
            require(await_response(outsider, request->operation)["error"] == (missing_name ? "invalid_display_name" : "invalid_request"), "trusted registration bypassed required fields");
            require(!outsider.session && !outsider.endpoint->is_authenticated(), "invalid trusted registration authenticated");
        }

        expect_responses({{first, enqueue_control(first, {{"op", "create_room"}})}, {second, enqueue_control(second, {{"op", "create_room"}})}});
        const auto first_binding = first.membership;
        const auto second_binding = second.membership;
        require(first_binding != second_binding && first_binding->room_id != second_binding->room_id, "same-name registration shared room membership");
        const auto first_activity = first.endpoint->last_response.load();
        const auto outsider_activity = outsider.endpoint->last_response.load();
        const auto identity_number = first.session->user->user_id;
        for (const auto& credentials : {
                 Json{{"user_id", first_id}, {"token", std::string(MAX_TOKEN_BYTES, '0')}},
                 Json{{"user_id", "0"}, {"token", first.token}},
                 Json{{"user_id", "18446744073709551615"}, {"token", first.token}},
                 Json{{"user_id", std::to_string(identity_number & User::ID_MASK)}, {"token", first.token}},
                 Json{{"user_id", std::to_string(identity_number ^ (std::uint64_t{1} << (User::ATTRIBUTE_SHIFT + 1)))}, {"token", first.token}}
             }) {
            auto request = credentials;
            request["op"] = "reconnect";
            require(control(outsider, request)["error"] == "invalid_credentials", "invalid credentials authenticated");
            require(!outsider.session && !outsider.endpoint->is_authenticated() && !outsider.endpoint->room_ready.load(), "failed reconnect changed authentication");
            require(is_current(first.session, first.endpoint) && first.endpoint->connected.load() && first.membership == first_binding, "failed reconnect replaced the original connection");
            require(first.endpoint->last_response.load() == first_activity && outsider.endpoint->last_response.load() == outsider_activity, "failed reconnect refreshed activity");
        }
        require(room_request(first, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "failed authentication interrupted original work");
        require(control(first, {{"op", "reconnect"}, {"user_id", first_id}, {"token", first.token}})["error"] == "already_authenticated", "authenticated connection reauthenticated");
        require(control(resumed, {{"op", "reconnect"}, {"user_id", first_id}, {"token", first.token}})["user_id"] == first_id, "first identity recovery failed");
        require(resumed.membership == first_binding && !is_current(first.session, first.endpoint), "first identity did not restore its own membership");
        require(is_current(second.session, second.endpoint) && second.endpoint->connected.load() && second.membership == second_binding, "recovery affected the other identity");
        require(control(resumed, {{"op", "logout"}})["ok"] == true, "first identity logout failed");
        require(control(outsider, {{"op", "reconnect"}, {"user_id", first_id}, {"token", first.token}})["error"] == "invalid_credentials", "revoked identity authenticated");
        require(control(second_resumed, {{"op", "reconnect"}, {"user_id", second_id}, {"token", second.token}})["user_id"] == second_id, "logout revoked a same-name registration identity");
        require(second_resumed.membership == second_binding, "second recovery changed membership");
        require(room_request(second_resumed, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "same-name registration coupled game state");
        const auto fresh = control(outsider, {{"op", "register"}, {"display_name", "Same name"}});
        require(fresh["ok"] == true && fresh["user_id"] != first_id && fresh["user_id"] != second_id, "re-registration reused identity");
        expect_responses({{second_resumed, enqueue_control(second_resumed, {{"op", "logout"}})}, {outsider, enqueue_control(outsider, {{"op", "logout"}})}});
        wait_for([&] { return first_binding->room.expired() && second_binding->room.expired(); });
    }

    void stall_room(Client& client) {
        client.gate->armed.store(true);
        require(room_request(client, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "stall request failed");
        wait_for([&] { return client.gate->blocked.load(); });
    }

    void fill_stalled_room(Client& client) {
        stall_room(client);
        auto room = client.membership->room.lock();
        require(static_cast<bool>(room), "stalled room disappeared");
        auto stale = std::make_shared<RoomRequest>();
        stale->request = parsed({{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}});
        stale->session = client.session;
        stale->endpoint = client.endpoint;
        stale->membership = client.membership;
        require(room->request_push(stale), "could not queue delayed old operation");
        std::size_t accepted = 0;
        while (accepted <= olroom::RoomContext::REQUEST_CAPACITY && room->request_push(nullptr))
            ++accepted;
        require(accepted <= olroom::RoomContext::REQUEST_CAPACITY && !room->request_push(nullptr), "queue did not apply backpressure");
    }

    void start_reconnect(Client& client, const Client& original) {
        auto command = std::make_shared<game_net::ControlRequest>();
        command->request = parsed({{"op", "reconnect"}, {"user_id", std::to_string(original.session->user->user_id)}, {"token", original.token}, {"request_id", "18446744073709551615"}});
        command->endpoint = client.endpoint;
        require(SessionService::request_push(command), "reconnect enqueue failed");
        SessionService::poll(test_now());
        client.drain();
        require(client.session && !client.membership, "pending recovery lost authentication or bound prematurely");
        bool authenticated = false;
        for (const auto& message : client.messages) {
            require(!message.contains("op"), "unconfirmed join reported success");
            if (message.value("event", "") == "authenticated")
                authenticated = message.at("room_pending") == true && !message.contains("request_id");
        }
        require(authenticated, "missing pending authentication event");
    }

    void permission_scenario() {
        // Invalid request IDs stop parsing after the operation has been decoded for the error response.
        for (unsigned i = 0; i < static_cast<unsigned>(Operation::invalid); ++i) {
            const auto op = static_cast<Operation>(i);
            Request parsed_op;
            std::string error;
            const Json message{{"op", operation_name(op)}, {"request_id", "bad"}};
            require(!parse_request(message.dump(), error, &parsed_op) && parsed_op.operation == op, "operation key round trip failed");
        }
        for (const auto name : {"", "invalid", "SIZE", "register_", "Register", "switch_roo"}) {
            Request parsed_op;
            std::string error;
            require(!parse_request(Json{{"op", name}}.dump(), error, &parsed_op) && parsed_op.operation == Operation::invalid, "unknown operation resolved");
        }
        Request rejected;
        rejected.operation = Operation::SIZE;
        require(!permits(RequestPermission::ADMIN, rejected.operation), "operation sentinel granted");
        require(!make_response_json(rejected, "invalid_request").contains("op"), "operation sentinel serialized");
        require(User{}.permission == RequestPermission::NONE, "default identity has authority");
        require(!permits(static_cast<RequestPermission>(4), Operation::register_user) && !permits(static_cast<RequestPermission>(255), Operation::close_room), "invalid level granted");
        Client invalid(200);
        for (const auto level : {RequestPermission::NONE, RequestPermission::HOST, static_cast<RequestPermission>(4), static_cast<RequestPermission>(255)}) {
            require(control(invalid, {{"op", "register"}, {"display_name", "Player"}}, false, level)["error"] == "invalid_permission", "invalid registration grant accepted");
            require(!invalid.session && !invalid.endpoint->is_authenticated(), "invalid grant registered identity");
        }
        require(control(invalid, {{"op", "reconnect"}, {"user_id", "0"}, {"token", std::string(MAX_TOKEN_BYTES, '0')}})["error"] == "invalid_credentials", "unknown identity authenticated");
        require(control(invalid, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "valid registration after invalid grant failed");
        require(invalid.session->user->permission == RequestPermission::USER, "default registration grant incorrect");

        Client admin(201), owner(202), successor(203);
        expect_responses({
            {admin, enqueue_control(admin, {{"op", "register"}, {"display_name", "Player"}}, false, RequestPermission::ADMIN)},
            {owner, enqueue_control(owner, {{"op", "register"}, {"display_name", "Player"}})},
            {successor, enqueue_control(successor, {{"op", "register"}, {"display_name", "Player"}})},
        });
        require(control(owner, {{"op", "create_room"}})["ok"] == true, "owner creation failed");
        const auto target_room = *owner.selected_room;
        const auto weak_room = owner.membership->room;
        admin.selected_room = target_room;
        // The exact same handle admits both requests; execution alone decides membership authority.
        expect_responses({
            {invalid, enqueue_room(invalid, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}}, target_room), "not_member"},
            {admin, enqueue_room(admin, {{"op", "game_request"}, {"data", network_test::template_request()}}, target_room)},
            {successor, enqueue_join(successor, target_room)},
            {admin, enqueue_room(admin, {{"op", "leave_room"}}, target_room), "not_member"},
            {admin, enqueue_room(admin, {{"op", "kick_member"}, {"target_id", "0"}}, target_room), "not_member"},
        });
        require(!admin.membership, "cross-room request bound admin");

        require(control(admin, {{"op", "create_room"}})["ok"] == true, "admin A creation failed");
        const auto binding_a = admin.membership;
        expect_responses({
            {admin, enqueue_room(admin, {{"op", "game_request"}, {"data", network_test::template_request()}})},
            {admin, enqueue_room(admin, {{"op", "game_request"}, {"data", network_test::template_request()}}, target_room)},
            {admin, enqueue_room(admin, {{"op", "leave_room"}}, target_room), "not_member"},
            {admin, enqueue_join(admin, target_room), "already_in_room"},
        });
        require(admin.membership == binding_a, "cross-room operations cleared A");
        require(room_request(admin, {{"op", "kick_member"}, {"target_id", std::to_string(owner.session->user->user_id)}}, target_room)["ok"] == true, "admin could not kick host");
        await_host(successor, successor);
        owner.drain();
        require(join_room(owner, target_room)["ok"] == true, "kicked host reentry failed");
        require(room_request(admin, {{"op", "leave_room"}}, olroom::RoomHandle{binding_a->room_id, binding_a->room})["ok"] == true, "admin leave A failed");
        require(join_room(admin, target_room)["ok"] == true, "admin join B failed");
        require(room_request(admin, {{"op", "game_request"}, {"data", network_test::template_request()}})["ok"] == true, "joined admin request failed");
        require(room_request(successor, {{"op", "kick_member"}, {"target_id", std::to_string(admin.session->user->user_id)}})["ok"] == true, "host could not kick admin");
        admin.drain();
        require(join_room(admin, target_room)["ok"] == true, "admin reentry failed");
        require(room_request(admin, {{"op", "kick_member"}, {"target_id", std::to_string(admin.session->user->user_id)}})["ok"] == true && !admin.membership, "admin self-kick failed");
        require(admin.session->connection_id.load() != 0 && room_request(admin, {{"op", "game_request"}, {"data", network_test::template_request()}}, target_room)["ok"] == true, "self-kick revoked admin identity or cross-room access");

        Client resumed(204);
        require(control(resumed, {{"op", "reconnect"}, {"user_id", std::to_string(admin.session->user->user_id)}, {"token", admin.token}})["ok"] == true, "unbound admin reconnect failed");
        require(room_request(resumed, {{"op", "game_request"}, {"data", network_test::template_request()}}, target_room)["ok"] == true, "reconnected admin request failed");

        // Retire the fixture without imposing same-tick host promotion or demotion.
        if (const auto room = weak_room.lock()) room->request_close();
        wait_for([&] { return weak_room.expired(); });
        require(control(resumed, {{"op", "logout"}})["ok"] == true, "admin logout failed");
        Client fresh(205);
        require(control(fresh, {{"op", "register"}, {"display_name", "Player"}}, false, RequestPermission::ADMIN)["user_id"] != std::to_string(resumed.session->user->user_id), "admin logout retained identity");
    }

    void capacity_scenario() {
        std::vector<std::unique_ptr<Client>> players;
        std::vector<ExpectedResponse> pending;
        for (std::size_t index = 0; index <= olroom::RoomContext::MAX_PLAYERS; ++index) {
            auto client = std::make_unique<Client>(300 + index);
            pending.push_back({*client, enqueue_control(*client, {{"op", "register"}, {"display_name", "Player"}}, index < 2)});
            players.push_back(std::move(client));
        }
        expect_responses(pending);
        require(control(*players[0], {{"op", "create_room"}})["ok"] == true, "capacity room failed");
        const auto target = *players[0]->selected_room;
        const auto room = target.room.lock();
        require(room && room->get_state() == olroom::RoomContext::Phase::idle, "new room is not idle");
        require(join_room(*players[1], target)["ok"] == true, "second bot entry failed");
        await_host(*players[0], *players[0]);
        // Keep the first and last human ordered for host election; middle seats are independent.
        require(join_room(*players[2], target)["ok"] == true, "first human entry failed");
        pending.clear();
        for (std::size_t index = 3; index + 1 < olroom::RoomContext::MAX_PLAYERS; ++index)
            pending.push_back({*players[index], enqueue_join(*players[index], target)});
        expect_responses(pending);
        auto& last_human = *players[olroom::RoomContext::MAX_PLAYERS - 1];
        require(join_room(last_human, target)["ok"] == true, "last human entry failed");
        await_host(*players[2], *players[2]);
        players[3]->endpoint->connected.store(false); // Offline members still occupy a seat.
        Client resumed(400), admin(401);
        expect_responses({
            {*players.back(), enqueue_join(*players.back(), target), "room_full"},
            {*players[2], enqueue_join(*players[2], target)},
            {admin, enqueue_control(admin, {{"op", "register"}, {"display_name", "Player"}}, false, RequestPermission::ADMIN)},
        });
        require(!players.back()->membership, "failed entry retained a binding");
        const auto lease = players[2]->membership;
        require(control(resumed, {{"op", "reconnect"}, {"user_id", std::to_string(lease->session->user->user_id)}, {"token", players[2]->token}})["ok"] == true && resumed.membership == lease, "full room blocked recovery");
        admin.selected_room = target;
        expect_responses({
            {resumed, enqueue_room(resumed, {{"op", "force_abort"}}), "forbidden"},
            {resumed, enqueue_room(resumed, {{"op", "kick_member"}, {"target_id", "0"}}), "not_member"},
            {admin, enqueue_room(admin, {{"op", "game_request"}, {"data", network_test::template_request()}})},
            {admin, enqueue_room(admin, {{"op", "force_abort"}})},
            {admin, enqueue_room(admin, {{"op", "force_abort"}})},
            {admin, enqueue_room(admin, {{"op", "game_request"}, {"data", network_test::template_request()}})},
            {admin, enqueue_room(admin, {{"op", "kick_member"}, {"target_id", "0"}}), "not_member"},
        });
        require(room->get_state() == olroom::RoomContext::Phase::idle, "idle abort changed the phase");
        // Removing the first bot swaps the last human ahead of the previous human host.
        require(room_request(admin, {{"op", "kick_member"}, {"target_id", std::to_string(players[0]->session->user->user_id)}})["ok"] == true, "admin removal failed");
        await_host(last_human, last_human);
        require(room_request(resumed, {{"op", "kick_member"}, {"target_id", "0"}})["error"] == "forbidden", "host was chosen by join order");
        require(join_room(*players.back(), target)["ok"] == true, "released seat could not be reused");
        require(room_request(admin, {{"op", "close_room"}})["ok"] == true, "capacity room close failed");
        wait_for([&] { return room->get_state() == olroom::RoomContext::Phase::closed; });
        room->request_close();
        require(room->get_state() == olroom::RoomContext::Phase::closed, "terminal close reopened room");
    }

    void backpressure_scenario() {
        // Delay old receipts across two replacements; only the final connection may bind or send.
        Client delayed(500), intermediate(501), latest(502);
        require(control(delayed, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "handoff registration");
        require(control(delayed, {{"op", "create_room"}})["ok"] == true, "handoff room creation");
        const auto handoff_membership = delayed.membership;
        delayed.gate->armed.store(true);
        const auto delayed_request = enqueue_room(delayed, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}});
        wait_for([&] { return delayed.gate->blocked.load(); });
        start_reconnect(intermediate, delayed);
        delayed.gate->released.store(true);
        // The worker may have queued the intermediate receipt, but its I/O client has not consumed it.
        wait_for([&] { return intermediate.endpoint->room_ready.load(std::memory_order_relaxed); });
        start_reconnect(latest, delayed);
        require(await_response(latest, Operation::reconnect)["ok"] == true && latest.membership == handoff_membership, "consecutive reconnect lost membership");
        require(!is_current(delayed.session, delayed.endpoint) && !is_current(intermediate.session, intermediate.endpoint), "reconnect retained an old generation");
        require_no_response(delayed, delayed_request);
        require_no_response(intermediate, Operation::reconnect);
        require(!intermediate.membership, "late receipt bound a replaced connection");
        require(room_request(latest, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "game request after handoff failed");
        require(control(latest, {{"op", "logout"}})["ok"] == true, "handoff logout failed");

        Client holder(100), replacement(101);
        require(control(holder, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "pressure registration");
        require(control(holder, {{"op", "create_room"}})["ok"] == true, "pressure room creation");
        fill_stalled_room(holder);
        start_reconnect(replacement, holder);
        holder.gate->released.store(true);
        require(await_response(replacement, Operation::reconnect)["ok"] == true, "pending reconnect did not retry");
        require(replacement.membership == holder.membership, "pending reconnect changed membership");
        require(room_request(replacement, {{"op", "game_request"}, {"data", Json{{"action", "spectate"}}}})["ok"] == true, "game request after backpressure recovery failed");

        // Stall the recovered connection again to exercise logout against a full queue.
        fill_stalled_room(replacement);
        const auto old_membership = replacement.membership;
        require(control(replacement, {{"op", "logout"}})["ok"] == true, "full room blocked logout");
        require(replacement.session->connection_id.load() == 0 && !is_current(replacement.session, replacement.endpoint), "logout lost revocation while queue full");
        replacement.gate->released.store(true);
        wait_for([&] { return old_membership->state.load() == MembershipState::removed; });
        require_no_response(replacement, Operation::game_request);

        Client closing(102), pending(103);
        require(control(closing, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "closing registration");
        require(control(closing, {{"op", "create_room"}})["ok"] == true, "closing room creation");
        fill_stalled_room(closing);
        start_reconnect(pending, closing);
        closing.membership->room.lock()->request_close();
        const auto closed = await_response(pending, Operation::reconnect);
        require(closed.at("request_id") == "18446744073709551615" && closed.at("error") == "room_closed", "pending restore ignored closure");
        closing.gate->released.store(true);
        require(pending.session->connection_id.load() != 0, "room closure revoked user identity");
        require(control(pending, {{"op", "create_room"}})["ok"] == true, "closed restore left a phantom binding");

        // Unlike the full-queue case above, this restore has already reached the room queue.
        // Put it beyond the current tick so retirement, not the coordinator, must reject it.
        Client retiring(104), queued(105);
        require(control(retiring, {{"op", "register"}, {"display_name", "Player"}})["ok"] == true, "retiring registration");
        require(control(retiring, {{"op", "create_room"}})["ok"] == true, "retiring creation");
        stall_room(retiring);
        auto room = retiring.membership->room.lock();
        for (std::size_t count = 0; count < REQUESTS_PER_TICK; ++count)
            require(room->request_push(nullptr), "could not defer restore past current tick");
        start_reconnect(queued, retiring);
        room->request_close();
        SessionService::poll(test_now());
        require_no_response(queued, Operation::reconnect);
        retiring.gate->released.store(true);
        wait_for([&] { return room->get_state() == olroom::RoomContext::Phase::closed; });
        const auto retired = await_response(queued, Operation::reconnect);
        require(retired.at("error") == "room_closed" && retired.at("request_id") == "18446744073709551615", "queued restore lost its correlated closure receipt");
        require_no_response(queued, Operation::reconnect);
        require(control(queued, {{"op", "create_room"}})["ok"] == true, "worker rejection left pending restore");
        require_no_response(queued, Operation::reconnect);

        // Fill the control queue without polling; rejected registration must not create an identity.
        auto invalid = std::make_shared<game_net::ControlRequest>();
        invalid->request = parsed({{"op", "register"}, {"display_name", "Player"}});
        invalid->endpoint = holder.endpoint;
        std::size_t accepted = 0;
        while (SessionService::request_push(invalid))
            ++accepted;
        require(accepted == SessionService::CONTROL_CAPACITY, "control queue is not bounded");
        require_no_response(holder, Operation::register_user);
        for (int round = 0; round < 5; ++round)
            SessionService::poll(test_now());
    }
    void registration_delivery_failures() {
        const Json registration{{"op", "register"}, {"display_name", "Retry"}, {"request_id", "41"}};
        // Exercise each allocation on the control thread up to and including publication of the receipt.
        for (std::size_t offset = 0;; ++offset) {
            Client candidate(6000 + offset);
            const auto operation = enqueue_control(candidate, registration);
            allocation_test::fail_after(offset);
            SessionService::poll();
            allocation_test::disarm();
            const auto receipt = await_response(candidate, operation);
            require(receipt.at("request_id") == "41", "registration lost request ID");
            const bool success = receipt.at("ok").get<bool>();
            if (!success) {
                require(receipt.at("error") == "resource_error" && !receipt.contains("token") && !candidate.endpoint->is_authenticated() && !candidate.session, "failed registration committed the identity");
                require(control(candidate, registration).at("ok") == true, "registration could not retry");
            }
            require(is_current(candidate.session, candidate.endpoint) && candidate.token.size() == MAX_TOKEN_BYTES, "missing registered session or token");
            require(control(candidate, {{"op", "logout"}}).at("ok") == true, "registration cleanup failed");
            if (success) break;
        }
        std::weak_ptr<Endpoint> unpublished;
        {
            Client full(7000);
            unpublished = full.endpoint;
            for (std::size_t i = 0; i < Endpoint::DELIVERY_CAPACITY; ++i)
                require(full.endpoint->try_push_delivery({}) == Endpoint::PushResult::queued, "could not fill registration mailbox");
            enqueue_control(full, registration);
            SessionService::poll();
            require(full.endpoint->outbox_closed(), "failed credential delivery left transport open");
        }
        require(unpublished.expired(), "failed credential delivery retained a session record");
    }

    void lobby_reconnect_delivery_failures() {
        for (std::size_t offset = 0;; ++offset) {
            Client owner(8000 + 2 * offset), candidate(8001 + 2 * offset);
            require(control(owner, {{"op", "register"}, {"display_name", "Owner"}}).at("ok") == true, "reconnect setup failed");
            const Json reconnect{{"op", "reconnect"}, {"user_id", std::to_string(owner.session->user->user_id)}, {"token", owner.token}, {"request_id", "42"}};
            const auto operation = enqueue_control(candidate, reconnect);
            allocation_test::fail_after(offset);
            SessionService::poll();
            allocation_test::disarm();
            const auto receipt = await_response(candidate, operation);
            require(receipt.at("request_id") == "42", "reconnect lost request ID");
            const bool success = receipt.at("ok").get<bool>();
            if (!success) {
                require(receipt.at("error") == "resource_error" && !candidate.endpoint->is_authenticated() && !candidate.session && owner.endpoint->connected.load() && is_current(owner.session, owner.endpoint), "failed reconnect partially replaced the original session");
                require(control(candidate, reconnect).at("ok") == true, "failed reconnect could not retry on the same endpoint");
            }
            require(candidate.session == owner.session && is_current(candidate.session, candidate.endpoint) && candidate.endpoint->room_ready.load() && !owner.endpoint->connected.load(), "lobby reconnect did not finish");
            require(control(candidate, {{"op", "logout"}}).at("ok") == true, "reconnect cleanup failed");
            if (success) break;
        }
        Client owner(9000), full(9001), retry(9002);
        require(control(owner, {{"op", "register"}, {"display_name", "Owner"}}).at("ok") == true, "mailbox setup failed");
        const Json reconnect{{"op", "reconnect"}, {"user_id", std::to_string(owner.session->user->user_id)}, {"token", owner.token}};
        for (std::size_t i = 0; i < Endpoint::DELIVERY_CAPACITY; ++i)
            require(full.endpoint->try_push_delivery({}) == Endpoint::PushResult::queued, "could not fill reconnect mailbox");
        enqueue_control(full, reconnect);
        SessionService::poll();
        require(full.endpoint->outbox_closed() && control(retry, reconnect).at("ok") == true && retry.session == owner.session, "undeliverable reconnect prevented fresh recovery");
        require(control(retry, {{"op", "logout"}}).at("ok") == true, "mailbox recovery cleanup failed");
    }
    void authentication_scenario() {
        require(SessionPolicy{10ms, 100ms, 1ms}.authentication_timeout == 30s && SessionPolicy{10ms, 100ms, 1ms, 200ms}.authentication_timeout == 30s, "existing policy initializers lost the default authentication timeout");
        require(SessionService::initialize(), "authentication service initialization failed");
        require(olroom::GameThreadMachine::initialize(), "authentication runtime initialization failed");
        registration_delivery_failures();
        lobby_reconnect_delivery_failures();
        Client original(3000), invalid(3001), expired_reconnect(3002), recovered(3003);
        original.endpoint->authentication_deadline = Clock::now() + 5s;
        require(control(original, {{"op", "register"}, {"display_name", "Original"}})["ok"] == true, "registration before deadline failed");
        require(!original.endpoint->expire_authentication(original.endpoint->authentication_deadline), "authentication winner expired");
        const auto original_id = std::to_string(original.session->user->user_id);

        invalid.endpoint->authentication_deadline = Clock::now() + 5s;
        const auto invalid_deadline = invalid.endpoint->authentication_deadline;
        require(control(invalid, {{"op", "reconnect"}, {"user_id", original_id}, {"token", std::string(MAX_TOKEN_BYTES, '0')}})["error"] == "invalid_credentials", "invalid credentials accepted");
        invalid.endpoint->touch(invalid_deadline); // Valid activity cannot extend authentication.
        require(invalid.endpoint->authentication_deadline == invalid_deadline && !invalid.endpoint->expire_authentication(invalid_deadline - 1ms), "activity changed the authentication deadline");
        require(invalid.endpoint->expire_authentication(invalid_deadline), "exact authentication deadline did not expire");
        const auto rejected_registration = enqueue_control(invalid, {{"op", "register"}, {"display_name", "Expired"}});
        SessionService::poll();
        require_no_response(invalid, rejected_registration);
        require(!invalid.session && !invalid.endpoint->is_authenticated(), "expired endpoint registered");

        // The coordinator enforces the actual deadline even if an I/O timer has not run.
        expired_reconnect.endpoint->authentication_deadline = Clock::now();
        const auto rejected_reconnect = enqueue_control(expired_reconnect, {{"op", "reconnect"}, {"user_id", original_id}, {"token", original.token}});
        SessionService::poll();
        require_no_response(expired_reconnect, rejected_reconnect);
        require(is_current(original.session, original.endpoint) && original.endpoint->connected.load(), "expired reconnect replaced the original connection");

        std::weak_ptr<Endpoint> abandoned;
        {
            Client queued(3004);
            queued.endpoint->authentication_deadline = Clock::now() + 20ms;
            const auto registration = enqueue_control(queued, {{"op", "register"}, {"display_name", "Queued"}});
            std::this_thread::sleep_until(queued.endpoint->authentication_deadline + 1ms);
            SessionService::poll();
            require_no_response(queued, registration);
            require(queued.endpoint->expire_authentication(), "queued registration bypassed deadline");
            abandoned = queued.endpoint;
        }
        require(abandoned.expired(), "expired registration retained a directory entry");

        require(control(original, {{"op", "create_room"}})["ok"] == true, "authentication recovery room creation failed");
        stall_room(original);
        recovered.endpoint->authentication_deadline = Clock::now() + 5s;
        start_reconnect(recovered, original);
        require(recovered.endpoint->is_authenticated() && !recovered.endpoint->expire_authentication(recovered.endpoint->authentication_deadline), "pending room recovery was mistaken for pending authentication");
        original.gate->released.store(true);
        require(await_response(recovered, Operation::reconnect)["ok"] == true && recovered.membership == original.membership, "authenticated room recovery failed");
        require(control(recovered, {{"op", "logout"}})["ok"] == true, "recovered identity cleanup failed");

        // Race the public control path against a simulated I/O deadline callback. Only the
        // terminal winner may create an identity or take over an existing connection.
        constexpr std::size_t AUTHENTICATION_RACE_ROUNDS = 32;
        for (const bool reconnect : {false, true}) {
            for (std::size_t round = 0; round < AUTHENTICATION_RACE_ROUNDS; ++round) {
                std::weak_ptr<Endpoint> candidate_lifetime;
                {
                    const auto base_id = 3100 + round * 2 + (reconnect ? AUTHENTICATION_RACE_ROUNDS * 2 : 0);
                    Client owner(base_id), candidate(base_id + 1);
                    if (reconnect) require(control(owner, {{"op", "register"}, {"display_name", "Owner"}})["ok"] == true, "race owner registration failed");
                    candidate.endpoint->authentication_deadline = Clock::now() + 5s;
                    const auto request = reconnect ? Json{{"op", "reconnect"}, {"user_id", std::to_string(owner.session->user->user_id)}, {"token", owner.token}} : Json{{"op", "register"}, {"display_name", "Candidate"}};
                    const auto operation = enqueue_control(candidate, request);
                    std::atomic<bool> start{false};
                    std::jthread timer([endpoint = candidate.endpoint, &start] {
                        while (!start.load())
                            std::this_thread::yield();
                        endpoint->expire_authentication(endpoint->authentication_deadline);
                    });
                    start.store(true);
                    SessionService::poll();
                    timer.join();
                    if (candidate.endpoint->is_authenticated()) {
                        require(await_response(candidate, operation)["ok"] == true && is_current(candidate.session, candidate.endpoint), "authentication winner did not commit");
                        require(!candidate.endpoint->expire_authentication(Clock::time_point::max()), "late timer revoked authentication winner");
                        if (reconnect) require(!is_current(owner.session, owner.endpoint), "successful takeover retained old generation");
                        require(control(candidate, {{"op", "logout"}})["ok"] == true, "race winner cleanup failed");
                    } else {
                        require_no_response(candidate, operation);
                        require(!candidate.session && candidate.endpoint->expire_authentication(), "expiry winner published authentication");
                        if (reconnect) {
                            require(is_current(owner.session, owner.endpoint) && owner.endpoint->connected.load(), "losing takeover modified old connection");
                            require(control(owner, {{"op", "logout"}})["ok"] == true, "race owner cleanup failed");
                        }
                    }
                    candidate_lifetime = candidate.endpoint;
                }
                require(candidate_lifetime.expired(), "authentication race leaked a provisional identity");
            }
        }
    }

    void expiry_scenario() {
        require(SessionPolicy{10ms, 100ms, 1ms}.reconnect_grace_period == 60s, "three-field policy lost its default grace period");
        require(SessionService::initialize({10ms, 100ms, 1ms, 200ms}), "expiry service initialization failed");
        require(olroom::GameThreadMachine::initialize(), "expiry runtime initialization failed");
        scan_time = Clock::now();
        Client survivor(2000), silent(2001), offline(2002), recovering(2003), original(2004), replacement(2005), outsider(2006);
        expect_responses({
            {survivor, enqueue_control(survivor, {{"op", "register"}, {"display_name", "Survivor"}})},
            {silent, enqueue_control(silent, {{"op", "register"}, {"display_name", "Silent"}})},
            {offline, enqueue_control(offline, {{"op", "register"}, {"display_name", "Admin"}}, false, RequestPermission::ADMIN)},
            {recovering, enqueue_control(recovering, {{"op", "register"}, {"display_name", "Bot"}}, true)},
            {original, enqueue_control(original, {{"op", "register"}, {"display_name", "Original"}})},
        });
        require(control(silent, {{"op", "create_room"}})["ok"] == true, "expiry room creation failed");
        const auto room_handle = *silent.selected_room;
        expect_responses({{survivor, enqueue_join(survivor, room_handle)}, {offline, enqueue_join(offline, room_handle)}});
        const auto silent_binding = silent.membership;
        const auto offline_binding = offline.membership;
        const auto silent_id = std::to_string(silent.session->user->user_id);
        const auto offline_id = std::to_string(offline.session->user->user_id);
        const auto original_id = std::to_string(original.session->user->user_id);

        std::weak_ptr<SessionState> abandoned_session;
        std::weak_ptr<Endpoint> abandoned_endpoint;
        {
            Client abandoned(2010);
            require(control(abandoned, {{"op", "register"}, {"display_name", "Abandoned"}})["ok"] == true, "abandoned registration failed");
            abandoned_session = abandoned.session;
            abandoned_endpoint = abandoned.endpoint;
            abandoned.endpoint->connected.store(false);
        }
        auto advance = [&](std::chrono::milliseconds elapsed) {
            *scan_time += elapsed;
            survivor.endpoint->touch(test_now());
            if (recovering.endpoint->connected.load()) recovering.endpoint->touch(test_now());
            // Keep the successfully recovered connection alive without refreshing its old endpoint.
            replacement.endpoint->touch(test_now());
            SessionService::poll(test_now());
        };
        offline.endpoint->connected.store(false);
        recovering.endpoint->connected.store(false);
        original.endpoint->connected.store(false);
        advance(1ms);  // Disconnections expire at t=201ms.
        advance(99ms); // Silent transport reaches heartbeat timeout; expires at t=300ms.
        require(silent.timed_out(), "heartbeat timeout did not start recovery");
        require(!is_online(silent.session, silent.endpoint) && silent.membership == silent_binding, "timeout lost the seat or counted it online");
        advance(50ms);
        recovering.endpoint->connected.store(true);
        recovering.endpoint->touch(test_now());
        advance(1ms); // A healthy response cancels the first deadline.
        require(control(replacement, {{"op", "reconnect"}, {"user_id", original_id}, {"token", original.token}})["ok"] == true, "grace-period reconnect failed");
        require(replacement.session == original.session, "reconnect replaced the identity");
        original.endpoint->connected.store(false); // Late old-transport close cannot affect recovery.
        advance(49ms);
        require(offline.session->connection_id.load() != 0 && !abandoned_session.expired(), "expiry happened before its deadline");
        require(control(outsider, {{"op", "reconnect"}, {"user_id", offline_id}, {"token", std::string(MAX_TOKEN_BYTES, '0')}})["error"] == "invalid_credentials", "invalid credentials accepted");
        const auto queued_reconnect = enqueue_control(outsider, {{"op", "reconnect"}, {"user_id", offline_id}, {"token", offline.token}});
        advance(1ms); // Expiry precedes this already-queued reconnect at the exact deadline.
        require(await_response(outsider, queued_reconnect)["error"] == "invalid_credentials", "queued reconnect resurrected expired identity");
        require(offline.session->connection_id.load() == 0, "offline admin was not revoked");
        require(abandoned_session.expired() && abandoned_endpoint.expired(), "directory retained expired identity or endpoint");
        require(recovering.session->connection_id.load() != 0 && is_current(replacement.session, replacement.endpoint), "recovery did not cancel the old deadline");
        silent.endpoint->connected.store(false); // Timeout followed by disconnect must not extend grace.
        advance(98ms);
        require(silent.session->connection_id.load() != 0, "heartbeat grace ended early");
        advance(1ms);
        require(silent.session->connection_id.load() == 0, "disconnect extended heartbeat grace");
        wait_for([&] { return silent_binding->state.load() == MembershipState::removed && offline_binding->state.load() == MembershipState::removed; });
        silent.drain();
        require(!silent.membership, "expiry receipt retained connection-local membership");
        require(std::any_of(silent.messages.begin(), silent.messages.end(), [](const auto& message) { return message.value("event", "") == "session_expired"; }), "expiry terminal event missing");
        await_host(survivor, survivor);
        require(control(outsider, {{"op", "reconnect"}, {"user_id", silent_id}, {"token", silent.token}})["error"] == "invalid_credentials", "expired credentials survived erasure");
        const auto fresh = control(outsider, {{"op", "register"}, {"display_name", "Fresh"}});
        require(fresh["ok"] == true && fresh["user_id"] != silent_id, "registration reused expired identity");
        require(join_room(outsider, room_handle)["ok"] == true, "expired membership prevented new entry");

        // A later disconnection gets a fresh deadline; output exceptions cannot prevent erasure.
        Client failed_output(2011);
        require(control(failed_output, {{"op", "register"}, {"display_name", "No output"}})["ok"] == true, "output-failure registration failed");
        const auto failed_id = std::to_string(failed_output.session->user->user_id);
        failed_output.endpoint->close_outbox();
        failed_output.endpoint->connected.store(false);
        recovering.endpoint->connected.store(false);
        advance(1ms); // New disconnection expires at t=501ms.
        advance(199ms);
        require(recovering.session->connection_id.load() != 0, "second grace period ended early");
        advance(1ms);
        require(recovering.session->connection_id.load() == 0 && failed_output.session->connection_id.load() == 0, "second loss or failed output prevented expiry");
        Client probe(2012);
        require(control(probe, {{"op", "reconnect"}, {"user_id", failed_id}, {"token", failed_output.token}})["error"] == "invalid_credentials", "output failure retained credentials");
        require(is_current(survivor.session, survivor.endpoint) && is_current(replacement.session, replacement.endpoint), "healthy control session expired");
        require(control(survivor, {{"op", "logout"}})["ok"] == true, "survivor cleanup failed");
        require(control(outsider, {{"op", "logout"}})["ok"] == true, "fresh identity cleanup failed");
        require(control(replacement, {{"op", "logout"}})["ok"] == true, "replacement cleanup failed");
    }

    void expiry_backpressure_scenario() {
        // Run both coordinator-held and worker-queued recovery/entry with the same public fixture.
        for (const bool full_queue : {true, false}) {
            Client holder(full_queue ? 2100 : 2200), survivor(full_queue ? 2101 : 2201), recovering(full_queue ? 2102 : 2202), joining(full_queue ? 2103 : 2203);
            expect_responses({
                {holder, enqueue_control(holder, {{"op", "register"}, {"display_name", "Holder"}})},
                {survivor, enqueue_control(survivor, {{"op", "register"}, {"display_name", "Survivor"}})},
                {joining, enqueue_control(joining, {{"op", "register"}, {"display_name", "Joining"}})},
            });
            require(control(holder, {{"op", "create_room"}})["ok"] == true, "pressure expiry room failed");
            const auto room_handle = *holder.selected_room;
            require(join_room(survivor, room_handle)["ok"] == true, "pressure survivor join failed");
            const auto binding = holder.membership;
            if (full_queue)
                fill_stalled_room(holder);
            else
                stall_room(holder);
            start_reconnect(recovering, holder);
            const auto join_operation = enqueue_join(joining, room_handle);
            SessionService::poll(test_now());
            recovering.endpoint->connected.store(false);
            joining.endpoint->connected.store(false);
            *scan_time += 1ms;
            survivor.endpoint->touch(test_now());
            SessionService::poll(test_now());
            *scan_time += 200ms;
            survivor.endpoint->touch(test_now());
            SessionService::poll(test_now());
            require(recovering.session->connection_id.load() == 0 && joining.session->connection_id.load() == 0, "pending room work blocked expiry");
            holder.gate->released.store(true);
            wait_for([&] { return binding->state.load() == MembershipState::removed; });
            await_host(survivor, survivor);
            require_no_response(recovering, Operation::reconnect);
            require_no_response(joining, join_operation);
            require(!recovering.membership && !joining.membership, "late room receipt rebound an expired session");
            Client newcomer(full_queue ? 2104 : 2204);
            require(control(newcomer, {{"op", "register"}, {"display_name", "Newcomer"}})["ok"] == true, "pressure newcomer registration failed");
            require(join_room(newcomer, room_handle)["ok"] == true, "expired pending entry retained a seat");
            require(control(newcomer, {{"op", "logout"}})["ok"] == true, "pressure newcomer cleanup failed");
            require(control(survivor, {{"op", "logout"}})["ok"] == true, "pressure survivor cleanup failed");
            wait_for([&] { return room_handle.room.expired(); });
        }
    }
    void control_cleanup() {
        SessionService::cleanup();
        SessionService::cleanup();
        require(SessionService::initialize(), "cleanup before startup broke initialization");
        Client client(12345);
        require(control(client, {{"op", "register"}, {"display_name", "active"}}).at("ok") == true, "cannot admit after pre-start cleanup");
        auto command = std::make_shared<game_net::ControlRequest>();
        command->request = parsed({{"op", "register"}, {"display_name", "pending"}});
        command->endpoint = std::make_shared<Endpoint>();
        command->endpoint->connection_id = 12346;
        std::weak_ptr<game_net::ControlRequest> retained = command;
        std::atomic<int> ready{};
        std::atomic<bool> go{};
        std::vector<std::jthread> producers;
        for (int i = 0; i < 8; ++i)
            producers.emplace_back([&, command] {
                ++ready;
                go.wait(false);
                for (int n = 0; n < 512 && SessionService::request_push(command); ++n) {
                }
            });
        while (ready != 8)
            std::this_thread::yield();
        require(SessionService::request_push(command), "initial control enqueue failed");
        go = true;
        go.notify_all();
        SessionService::cleanup();
        producers.clear();
        require(!SessionService::request_push(command), "post-stop admission");
        command.reset();
        SessionService::cleanup();
        require(retained.expired() && client.session->connection_id.load() == 0, "shutdown retained queued command or lease");
    }
    void closed_takeover() {
        require(SessionService::initialize(), "session initialization");
        Client original(11200), dead(11201);
        require(control(original, {{"op", "register"}, {"display_name", "owner"}}).at("ok") == true, "registration");
        enqueue_control(dead, {{"op", "reconnect"}, {"user_id", std::to_string(original.session->user->user_id)}, {"token", original.token}});
        dead.endpoint->request_close();
        SessionService::poll();
        require(!dead.endpoint->is_authenticated() && is_current(original.session, original.endpoint) && original.endpoint->connected.load(), "closed candidate displaced live owner");
        require(control(original, {{"op", "logout"}}).at("ok") == true, "owner no longer usable");
    }
    void recovery_receipt() {
        UserConnection transport;
        transport.endpoint = std::make_shared<Endpoint>();
        auto session = std::make_shared<SessionState>();
        session->user = std::make_shared<User>();
        session->connection_id = transport.endpoint->connection_id = 1;
        transport.entry_pending = true;
        require(transport.apply({.message = "room_closed", .session = session, .finishes_entry = true}), "final failure ignored");
        require(!transport.entry_pending && transport.endpoint->room_ready.load(), "final failure required another control poll");
        transport.membership = std::make_shared<Membership>();
        transport.membership->state = MembershipState::joined;
        require(!transport.apply({.session = session, .membership = std::make_shared<Membership>(), .binding_update = BindingUpdate::clear}) && transport.membership, "obsolete clear changed new lease");
        auto previous = transport.membership;
        previous->state = MembershipState::removed;
        auto next = std::make_shared<Membership>();
        next->session = session;
        next->state = MembershipState::removed;
        require(transport.apply({.session = session, .membership = next, .binding_update = BindingUpdate::bind, .finishes_entry = true}), "committed bind missing");
        require(!transport.apply({.session = session, .membership = previous, .binding_update = BindingUpdate::clear}), "late old room removal forwarded");
        require(transport.apply({.session = session, .membership = next, .binding_update = BindingUpdate::clear}) && !transport.membership, "new removal masked by old room");
        require(!transport.apply({.session = session, .membership = previous, .binding_update = BindingUpdate::clear}), "old clearance forwarded after releasing current binding");
        session->connection_id = 2;
        transport.entry_pending = true;
        require(!transport.apply({.session = session, .finishes_entry = true}) && transport.entry_pending, "late completion changed new transaction");
    }
    void receipt_failures() {
        const Json body{{"ok", true}, {"user_id", "12345"}, {"room_id", "1234567890123456789"}};
        auto endpoint = std::make_shared<Endpoint>();
        allocation_test::fail_after(0);
        auto result = send_json(endpoint, body, {.finishes_entry = true});
        allocation_test::disarm();
        require(result == Endpoint::PushResult::encoding_failed && endpoint->outbox_closed(), "lost final entry receipt left transport busy");
        Request request;
        request.operation = Operation::join_room;
        request.request_id = UINT64_MAX;
        for (std::size_t i = 0; i < 64; ++i) {
            auto target = std::make_shared<Endpoint>();
            allocation_test::fail_after(i);
            result = send_control(target, {.finishes_entry = true}, [&] { return response_bytes(request, {.room_id = UINT64_MAX, .user_id = UINT64_MAX}); });
            allocation_test::disarm();
            if (result == Endpoint::PushResult::queued) {
                Delivery success;
                require(target->try_pop_delivery(success) && success.finishes_entry && Json::parse(success.message)["request_id"] == std::to_string(UINT64_MAX), "final response correlation");
                break;
            }
            require(i != 63 && target->outbox_closed() && result == Endpoint::PushResult::encoding_failed, "critical builder did not retire transport");
        }
        for (auto change : {BindingUpdate::clear, BindingUpdate::bind}) {
            auto target = std::make_shared<Endpoint>();
            send_json(target, Json(std::string(MAX_MESSAGE_BYTES, 'x')), {.binding_update = change});
            require(target->outbox_closed() && target->pending_bytes() == 0, "oversized binding change ignored");
        }
        auto optional = std::make_shared<Endpoint>();
        allocation_test::fail_after(0);
        result = send_json(optional, body);
        allocation_test::disarm();
        require(result == Endpoint::PushResult::encoding_failed && !optional->outbox_closed() && optional->pending_bytes() == 0, "best-effort notification terminated connection");
        for (std::size_t i = 0; i < Endpoint::DELIVERY_CAPACITY; ++i)
            require(optional->try_push_delivery({.message = "busy"}) == Endpoint::PushResult::queued, "hint setup");
        require(optional->try_push_delivery({.message = "hint", .mode = DeliveryMode::hint}) == Endpoint::PushResult::full && !optional->outbox_closed(), "ordinary hint closed a saturated connection");
        require(send_control(optional, {.finishes_entry = true}, [] { return "control"; }) == Endpoint::PushResult::full && optional->outbox_closed(), "full critical receipt did not retire the endpoint");
        optional->close_outbox();
        require(!optional->pending_bytes(), "dropped receipts retained budget");
    }
    void release_active_page() {
        UserConnection state;
        state.endpoint = std::make_shared<Endpoint>();
        auto msg = game_sync::snapshot({{"event", "private_snapshot"}, {"game_id", "3"}, {"room_id", "9"}, {"version", "7"}, {"text", std::string(4 * MAX_MESSAGE_BYTES, 'a')}});
        std::weak_ptr<const FrozenMessage> retained = msg;
        require(state.endpoint->try_push_delivery({.frames = std::make_shared<const FrameGroup>(1, msg)}) == Endpoint::PushResult::queued, "page admission");
        msg.reset();
        Delivery delivery;
        require(state.endpoint->try_pop_delivery(delivery), "missing page group");
        state.output.frames = std::move(delivery.frames);
        state.output.credit = std::move(delivery.credit);
        require(state.output.next()->size() <= MAX_MESSAGE_BYTES && state.endpoint->pending_bytes() == MAX_MESSAGE_BYTES, "page progress");
        allocation_test::fail_after(0);
        state.disconnect();
        allocation_test::disarm();
        require(retained.expired() && !state.endpoint->pending_bytes(), "active page survived disconnect");
    }
    void closing_restore() {
        require(SessionService::initialize() && olroom::GameThreadMachine::initialize(), "closing restore startup");
        Client owner(16000), replacement(16001);
        require(control(owner, {{"op", "register"}, {"display_name", "old"}}).at("ok") == true, "register");
        require(control(owner, {{"op", "create_room"}}).at("ok") == true, "create");
        stall_room(owner);
        const auto first = owner.gate;
        start_reconnect(replacement, owner);
        // Park the worker again just after the recovery receipt, before the next scan can retire the room.
        owner.gate = std::make_shared<DeliveryGate>();
        owner.gate->armed.store(true);
        enqueue_room(owner, {{"op", "room_snapshot"}});
        owner.membership->room.lock()->request_close();
        first->released.store(true);
        wait_for([&] { return owner.gate->blocked.load(); });
        const auto reply = await_response(replacement, Operation::reconnect);
        require(reply.at("error") == "room_closed", "missing recovery rejection");
        require(control(replacement, {{"op", "create_room"}}).at("ok") == true, "closed recovery left an active membership until retirement");
        owner.gate->released.store(true);
        require(control(replacement, {{"op", "logout"}}).at("ok") == true, "closing recovery logout");
    }
    void repeat_takeover() {
        require(SessionService::initialize() && olroom::GameThreadMachine::initialize(), "takeover startup");
        Client owner(14000);
        require(control(owner, {{"op", "register"}, {"display_name", "original"}}).at("ok") == true, "takeover register");
        require(control(owner, {{"op", "create_room"}}).at("ok") == true, "takeover create");
        fill_stalled_room(owner);
        std::unique_ptr<Client> pending;
        for (std::uint64_t i = 1; i <= 64; ++i) {
            auto candidate = std::make_unique<Client>(14000 + i);
            start_reconnect(*candidate, owner);
            if (pending) {
                std::weak_ptr<Endpoint> old = pending->endpoint;
                pending.reset();
                require(old.expired(), "superseded unqueued recovery retained endpoint");
            }
            pending = std::move(candidate);
        }
        for (std::size_t i = 0; i < Endpoint::DELIVERY_CAPACITY; ++i)
            require(pending->endpoint->try_push_delivery({.message = "occupied"}) == Endpoint::PushResult::queued, "fill before committed bind");
        owner.gate->released.store(true);
        wait_for([&] { return pending->endpoint->outbox_closed(); });
        require(owner.membership->state.load() == MembershipState::joined, "failed delivery rolled back committed membership");
        std::weak_ptr<Endpoint> old = pending->endpoint;
        pending->endpoint->close_outbox();
        require(pending->endpoint->pending_bytes() == 0, "failed recovery retained budget");
        pending.reset();
        Client retry(15000);
        require(control(retry, {{"op", "reconnect"}, {"user_id", std::to_string(owner.session->user->user_id)}, {"token", owner.token}}).at("ok") == true && retry.membership == owner.membership, "recovery after lost final bind");
        wait_for([&] { return old.expired(); });
        std::weak_ptr<Membership> member = retry.membership;
        require(control(retry, {{"op", "logout"}}).at("ok") == true, "final logout");
        owner.membership.reset();
        retry.membership.reset();
        owner.endpoint->close_outbox();
        wait_for([&] { return member.expired(); });
    }
    void discarded_binding() {
        using Result = Endpoint::PushResult;
        UserConnection transport;
        transport.endpoint = std::make_shared<Endpoint>();
        auto slots = std::make_shared<Calibration>();
        auto payload = std::make_shared<const std::string>("queued snapshot");
        std::weak_ptr<const std::string> retained = payload;
        require(transport.endpoint->try_push_delivery({.message = "binding", .binding_update = BindingUpdate::bind, .calibration = slots}) == Result::queued, "bind enqueue failed");
        require(transport.endpoint->publish_latest(slots->snapshot, {.shared_message = std::move(payload)}) == Result::queued, "snapshot enqueue failed");
        transport.disconnect();
        transport.disconnect();
        require(transport.endpoint->pending_bytes() == 0 && retained.expired(), "disconnect before bind retained worker snapshot");
    }
    void outbox_scenario() {
        Endpoint endpoint;
        using Result = Endpoint::PushResult;
        {
            Endpoint slow, healthy;
            auto source = std::make_shared<FrozenMessage>();
            source->append(std::make_shared<const std::string>(3 * MAX_MESSAGE_BYTES, 'x'));
            auto group = std::make_shared<FrameGroup>(1, source);
            require(slow.try_push_delivery({.frames = group}) == Result::queued, "paged group admission");
            Delivery active;
            require(slow.try_pop_delivery(active) && slow.pending_bytes() == MAX_MESSAGE_BYTES, "page progress reservation missing");
            {
                Calibration waiting;
                slow.publish_latest(waiting.latest, {.frames = group});
                require(slow.pending_bytes() == MAX_MESSAGE_BYTES, "queued groups duplicated the active page allowance");
                waiting.close();
            }
            const auto frame = std::make_shared<const std::string>(MAX_MESSAGE_BYTES, 'x');
            for (std::size_t i = 1; i < Endpoint::PENDING_BYTE_LIMIT / MAX_MESSAGE_BYTES; ++i)
                require(slow.try_push_delivery({.shared_message = frame}) == Result::queued, "budget reached early");
            require(slow.pending_bytes() == Endpoint::PENDING_BYTE_LIMIT && slow.try_push_delivery({.message = "x"}) == Result::full, "byte limit ignored with a free mailbox slot");
            require(healthy.try_push_delivery({.message = "ok"}) == Result::queued, "slow peer sealed a healthy endpoint");
            slow.close_outbox();
            active = {};
            require(slow.pending_bytes() == 0, "cancelled group or discarded frame retained credit");
            Calibration automatic;
            healthy.publish_latest(automatic.latest, {.shared_message = frame});
            healthy.publish_latest(automatic.latest, {.message = "new"});
            require(healthy.pending_bytes() == 5, "replaced calibration retained bytes");
            automatic.close();
            healthy.close_outbox();
            require(healthy.pending_bytes() == 0, "automatic or ordinary reservation leaked");
        }
        require(endpoint.try_push_delivery({.message = std::string(MAX_MESSAGE_BYTES + 1, 'x')}) == Result::too_large && !endpoint.outbox_closed(), "oversized payload entered outbox");
        constexpr std::size_t PRODUCERS = 4;
        constexpr auto PER_PRODUCER = Endpoint::DELIVERY_CAPACITY / PRODUCERS;
        std::array<std::jthread, PRODUCERS> producers;
        std::atomic<bool> admitted{true};
        for (std::size_t id = 0; id < PRODUCERS; ++id) {
            producers[id] = std::jthread([&, id] {
                for (std::size_t seq = 0; seq < PER_PRODUCER; ++seq)
                    if (endpoint.try_push_delivery({.message = std::to_string(id * PER_PRODUCER + seq)}) != Result::queued) admitted.store(false);
            });
        }
        for (auto& producer : producers)
            producer.join();
        require(admitted.load(), "paused consumer reduced usable capacity");
        std::array<std::size_t, PRODUCERS> received{};
        Delivery delivery;
        while (endpoint.try_pop_delivery(delivery)) {
            const auto value = std::stoul(delivery.message);
            const auto id = value / PER_PRODUCER;
            require(id < PRODUCERS && value % PER_PRODUCER == received[id]++, "producer FIFO violated");
        }
        for (const auto count : received)
            require(count == PER_PRODUCER, "delivery missing");
        for (std::size_t count = 0; count < Endpoint::DELIVERY_CAPACITY; ++count)
            require(endpoint.try_push_delivery({}) == Result::queued, "outbox slots were not reclaimed");
        require(endpoint.try_push_delivery({}) == Result::full && endpoint.outbox_closed(), "overflow failed to seal the endpoint");
        require(!endpoint.try_pop_delivery(delivery) && endpoint.try_push_delivery({.terminal = true}) == Result::closed, "sealed endpoint still delivered");
        endpoint.close_outbox();
    }

    std::vector<std::unique_ptr<Client>> prepare_six_seats(Client& host) {
        const auto handle = *host.selected_room;
        await_host(host, host);
        const auto game = [&](Client& client, Json data) {
            return room_request(client, {{"op", "game_request"}, {"data", std::move(data)}}, handle).at("ok") == true;
        };
        require(game(host, network_test::template_request(true)), "select template");
        std::vector<std::unique_ptr<Client>> members;
        for (std::size_t seat = 0; seat < 6; ++seat) {
            auto client = std::make_unique<Client>(4100 + seat);
            require(control(*client, {{"op", "register"}, {"display_name", "Player"}}).at("ok") == true, "register participant");
            require(join_room(*client, handle).at("ok") == true && game(*client, {{"action", "sit"}, {"seat", seat}}) && game(*client, {{"action", "ready"}}), "seat participant");
            members.push_back(std::move(client));
        }
        return members;
    }

    Json match_snapshot(Client& client, const Json& game_id) {
        client.messages.clear();
        require(room_request(client, {{"op", "room_snapshot"}}).at("ok") == true, "snapshot request failed");
        Json snapshot;
        wait_for([&] {
            client.drain();
            for (const auto& frame : client.messages)
                if (frame.value("event", "") == "private_snapshot" && frame.at("game_id") == game_id) snapshot = frame;
            return !snapshot.is_null();
        });
        return snapshot;
    }

    void queued_window_time() {
        require(SessionService::initialize() && olroom::GameThreadMachine::initialize(), "room runtime startup");
        Client host(4000);
        require(control(host, {{"op", "register"}, {"display_name", "Host"}}).at("ok") == true, "host registration");
        require(control(host, {{"op", "create_room"}}).at("ok") == true, "room creation");
        auto members = prepare_six_seats(host);
        // Hold the room between requests while only the game clock advances.
        const auto delayed_request = [&](Client& client, const Json& request) {
            host.gate = std::make_shared<DeliveryGate>();
            host.gate->armed.store(true);
            enqueue_room(host, {{"op", "room_snapshot"}});
            wait_for([&] { return host.gate->blocked.load(); });
            enqueue_room(client, request);
            game_sync::session_game_offset_ms.fetch_add(std::chrono::milliseconds{76s}.count(), std::memory_order_relaxed);
            host.gate->released.store(true);
            return await_response(client, Operation::game_request);
        };
        const auto start = delayed_request(host, {{"op", "game_request"}, {"data", {{"action", "start"}}}});
        require(start.at("ok") == true, "match start");
        const auto game_id = start.at("game_id"), wolves_window = start.at("window_id");
        std::vector<Client*> wolves;
        Client* seer = nullptr;
        for (const auto& member : members) {
            const auto view = match_snapshot(*member, game_id);
            require(view.at("window_id") == wolves_window, "a queued start skipped the first night window");
            const auto& role = view.at("current_game").at("role");
            if (role == "werewolf") wolves.push_back(member.get());
            if (role == "seer") seer = member.get();
        }
        require(wolves.size() == 2 && seer, "expected two wolves and a seer");
        const Json pass{{"op", "game_request"}, {"data", {{"action", "pass"}, {"game_id", game_id}, {"window_id", wolves_window}, {"sequence", "1"}}}};
        const auto first = room_request(*wolves.front(), pass);
        require(first.at("ok") == true && first.at("window_id") == wolves_window, "first wolf should leave the window open");

        const auto last = delayed_request(*wolves.back(), pass);
        require(last.at("ok") == true && last.at("window_id") != wolves_window, "on-time final pass was not accepted");
        const auto view = match_snapshot(*seer, game_id);
        if (view.at("window_id") != last.at("window_id"))
            throw std::runtime_error("the final wolf pass opened window " + last.at("window_id").dump() + " but the seer's first subsequent snapshot was already in window " + view.at("window_id").dump());
        const auto& actions = view.at("actions");
        const auto inspect = std::ranges::find_if(actions, [](const auto& action) { return action.value("skill", "") == "inspect_alignment"; });
        require(inspect != actions.end(), "seer must receive a live inspection action");
        require(view.at("remaining_ms").get<std::int64_t>() > 70000, "queue delay shortened the new 75-second inspection window");
        const Json use{{"action", "use_skill"}, {"game_id", game_id}, {"window_id", view.at("window_id")}, {"sequence", "1"}, {"skill_instance_id", inspect->at("skill_instance_id")}, {"targets", {inspect->at("candidates").at(0)}}};
        require(room_request(*seer, {{"op", "game_request"}, {"data", use}}).at("ok") == true, "seer could not use the inspection window");
    }

    void settlement_close_race() {
        require(SessionService::initialize(), "session startup");
        require(olroom::GameThreadMachine::initialize(), "runtime startup");
        Client host(4000), admin(4001);
        require(control(host, {{"op", "register"}, {"display_name", "Host"}}).at("ok") == true, "host registration");
        require(control(admin, {{"op", "register"}, {"display_name", "Admin"}}, false, RequestPermission::ADMIN).at("ok") == true, "admin registration");
        require(control(host, {{"op", "create_room"}}).at("ok") == true, "room creation");
        const auto handle = *host.selected_room;
        auto room = handle.room.lock();
        auto members = prepare_six_seats(host);
        const auto game = [&](Client& client, Json data) {
            return room_request(client, {{"op", "game_request"}, {"data", std::move(data)}}, handle).at("ok") == true;
        };
        // Observe the timeout via the public session clock before the next room tick.
        scan_time = Clock::now() + SessionPolicy{}.response_timeout + 1s;
        host.endpoint->touch(*scan_time);
        for (std::size_t i = 1; i < members.size(); ++i)
            members[i]->endpoint->touch(*scan_time);
        SessionService::poll(*scan_time);
        require(!is_online(members.front()->session, members.front()->endpoint), "silent player stayed online");
        const auto silent_seat = members.front()->membership;
        wait_for([&] {
            host.messages.clear();
            room_request(host, {{"op", "room_snapshot"}});
            host.drain();
            for (const auto& item : host.messages)
                if (item.value("event", "") == "room_snapshot")
                    for (const auto& member : item.at("members"))
                        if (member.at("user_id") == std::to_string(members.front()->session->user->user_id))
                            return member.at("ready") == true && member.at("online") == false && !item.at("start_requirements").at("satisfied").get<bool>() && item.at("start_requirements").at("offline_seats") == Json::array({0});
            return false;
        });
        require(!game(host, {{"action", "start"}}), "timed-out ready player started a match");
        *scan_time += 1s;
        members.front()->endpoint->touch(*scan_time);
        SessionService::poll(*scan_time);
        require(members.front()->membership == silent_seat, "recovery lost the seat");
        Json started;
        wait_for([&] {
            started = room_request(host, {{"op", "game_request"}, {"data", {{"action", "start"}}}}, handle);
            return started.at("ok") == true;
        });
        room_request(host, {{"op", "room_snapshot"}});
        Json stream_id;
        wait_for([&] {
            host.drain();
            for (const auto& frame : host.messages)
                if (frame.value("event", "") == "private_snapshot") stream_id = frame.at("private_stream_id");
            return stream_id.is_string();
        });
        // Hold this worker at a request boundary, then admit nine cursors in the same tick.
        host.gate->armed.store(true);
        enqueue_room(host, {{"op", "game_request"}, {"data", {{"action", "get_template"}}}});
        wait_for([&] { return host.gate->blocked.load(); });
        require(room->get_state() == olroom::RoomContext::Phase::running, "sync fixture not in match");
        for (int i = 0; i < 9; ++i)
            enqueue_room(host, {{"op", "sync_events"}, {"data", {{"game_id", started.at("game_id")}, {"private_stream_id", stream_id}, {"public_seq", i % 2 ? "0" : "1000000"}, {"private_seq", "0"}}}});
        enqueue_room(host, {{"op", "sync_events"}, {"data", {{"game_id", started.at("game_id")}, {"private_stream_id", stream_id}, {"public_seq", "invalid"}, {"private_seq", "0"}}}});
        host.gate->released.store(true);
        for (int i = 0; i < 9; ++i) {
            const auto response = await_response(host, Operation::sync_events);
            require(i < 8 ? response.at("ok") == true : response.value("error", "") == "busy", "sync queue capacity or receipt order");
        }
        wait_for([&] {
            host.drain();
            return std::count_if(host.messages.begin(), host.messages.end(), [](const auto& m) { return m.value("event", "") == "sync_batch"; }) == 16;
        });
        require(await_response(host, Operation::sync_events).value("error", "") == "invalid_request", "malformed cursor reported as queue saturation");
        int groups = 0;
        for (std::size_t i = 0; i + 3 < host.messages.size(); ++i) {
            const auto& first = host.messages[i];
            if (first.value("event", "") != "sync_batch" || first.at("stream") != "public") continue;
            require(first.at("truncated") == (groups % 2 == 0) && host.messages[i + 1].at("stream") == "private" && host.messages[i + 2].at("event") == "room_snapshot" && host.messages[i + 3].at("event") == "private_snapshot", "cursor result order or FIFO grouping");
            for (std::size_t n = 1; n < 4; ++n)
                require(host.messages[i + n].at("version") == first.at("version"), "mixed sync publication");
            ++groups;
        }
        require(groups == 8, "accepted sync cursor lost");
        // Replace the endpoint after admission but before its next publication.
        host.gate = std::make_shared<DeliveryGate>();
        host.gate->armed.store(true);
        enqueue_room(host, {{"op", "sync_events"}, {"data", {{"game_id", started.at("game_id")}, {"private_stream_id", stream_id}, {"public_seq", "0"}, {"private_seq", "0"}}}});
        wait_for([&] { return host.gate->blocked.load(); });
        Client replacement(4200);
        start_reconnect(replacement, host);
        host.gate->released.store(true);
        require(await_response(replacement, Operation::reconnect).at("ok") == true, "sync owner reconnect failed");
        require(room_request(replacement, {{"op", "room_snapshot"}}).at("ok") == true, "replacement could not request its view");
        replacement.drain();
        for (const auto& message : replacement.messages)
            require(message.value("event", "") != "sync_batch", "old cursor delivered to a new generation");
        // Retain the room while directory closure races a queued worker settlement.
        enqueue_room(admin, {{"op", "force_abort"}}, handle);
        std::jthread closer([room] { room->request_close(); });
        closer.join();
        const auto aborted = await_response(admin, Operation::force_abort);
        require(aborted.value("ok", false) || aborted.value("error", "") == "room_closed", "unexpected race result");
        wait_for([&] { return room->get_state() == olroom::RoomContext::Phase::closed; });
        for (const auto& client : members)
            require(client->membership->state.load() == MembershipState::removed, "closure retained a playing lease");
    }
} // namespace

int main(int argc, char* argv[]) {
    int result = 0;
    try {
        if (argc == 2 && std::string_view(argv[1]) == "closing_restore")
            closing_restore();
        else if (argc == 2 && std::string_view(argv[1]) == "repeat_takeover")
            repeat_takeover();
        else if (argc == 2 && std::string_view(argv[1]) == "control_cleanup")
            control_cleanup();
        else if (argc == 2 && std::string_view(argv[1]) == "closed_takeover")
            closed_takeover();
        else if (argc == 2 && std::string_view(argv[1]) == "recovery_receipt")
            recovery_receipt();
        else if (argc == 2 && std::string_view(argv[1]) == "receipt_failures") {
            receipt_failures();
            discarded_binding();
            release_active_page();
        } else if (argc == 2 && std::string_view(argv[1]) == "queued_window_time") {
            queued_window_time();
        } else if (argc == 2 && std::string_view(argv[1]) == "settlement_close_race") {
            settlement_close_race();
        } else if (argc == 2 && std::string_view(argv[1]) == "authentication") {
            authentication_scenario();
        } else if (argc == 2 && std::string_view(argv[1]) == "expiry") {
            expiry_scenario();
            expiry_backpressure_scenario();
        } else if (argc == 2 && (std::string_view(argv[1]) == "zero_grace" || std::string_view(argv[1]) == "negative_grace")) {
            SessionPolicy policy;
            policy.reconnect_grace_period = std::string_view(argv[1]) == "zero_grace" ? 0ms : -1ms;
            require(!SessionService::initialize(policy), "invalid grace accepted");
            require(!SessionService::initialize(), "failed initialization was not cached");
        } else if (argc == 2 && (std::string_view(argv[1]) == "zero_authentication_timeout" || std::string_view(argv[1]) == "negative_authentication_timeout")) {
            SessionPolicy policy;
            policy.authentication_timeout = std::string_view(argv[1]) == "zero_authentication_timeout" ? 0ms : -1ms;
            require(!SessionService::initialize(policy), "invalid authentication timeout accepted");
            require(!SessionService::initialize(), "failed authentication policy initialization was not cached");
        } else {
            require(argc == 1, "unknown session test scenario");
            outbox_scenario();
            lifecycle_scenario();
            identity_scenario();
            permission_scenario();
            capacity_scenario();
            backpressure_scenario();
        }
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        result = 1;
    }
    SessionService::cleanup();
    if (!olroom::GameThreadMachine::cleanup()) result = 1;
    return result;
}
