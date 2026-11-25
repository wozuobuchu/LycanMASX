#include "GAME_NET/game_server.hpp"
#include "GAME_RT/olroom.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <limits>
#include <memory>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string_view>
#include <thread>
#include <vector>

namespace {

    using Machine = olroom::GameThreadMachine;
    using RoomPhase = olroom::RoomContext::Phase;
    using Clock = std::chrono::steady_clock;
    using namespace std::chrono_literals;
    constexpr std::size_t ROOM_CAPACITY = Machine::CNT_THREADS * Machine::CNT_MAXROOM_PERWT;
    constexpr std::size_t QUEUE_CAPACITY = olroom::RoomContext::REQUEST_CAPACITY;
    constexpr auto WAIT_LIMIT = 5s;

    void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    struct RuntimeCleanup {
        ~RuntimeCleanup() { Machine::cleanup(); }
    };

    template <typename Predicate>
    bool wait_until(Predicate&& predicate, Clock::duration timeout = WAIT_LIMIT) {
        const auto deadline = Clock::now() + timeout;
        do {
            if (predicate()) return true;
            std::this_thread::sleep_for(1ms);
        } while (Clock::now() < deadline);
        return false;
    }

    olroom::RoomHandle create_room() {
        std::optional<olroom::RoomHandle> room;
        const bool completed = wait_until([&] {
            bool busy = false;
            room = Machine::create_room(&busy);
            return !busy;
        });
        require(completed && room, "room registration failed");
        return *room;
    }

    std::vector<olroom::RoomHandle> room_list() {
        std::optional<std::vector<olroom::RoomHandle>> rooms;
        require(wait_until([&] { rooms = Machine::get_room_list(); return rooms.has_value(); }), "room snapshot failed");
        return std::move(*rooms);
    }

    // Directory observations are explicit test setup/verification, separate from operations.
    std::weak_ptr<olroom::RoomContext> lookup_room(uint64_t room_id) {
        for (const auto& room : room_list())
            if (room.room_id == room_id) return room.room;
        return {};
    }

    // Only test setup waits for readiness; the production creation API returns after registration.
    std::weak_ptr<olroom::RoomContext> wait_for_room(uint64_t room_id) {
        std::weak_ptr<olroom::RoomContext> weak_room;
        require(wait_until([&]() {
                    weak_room = lookup_room(room_id);
                    return static_cast<bool>(weak_room.lock());
                }),
                "registered room did not become available");
        return weak_room;
    }

    // This caller retains the lock() result across the independent check and enqueue.
    bool submit_request(const std::weak_ptr<olroom::RoomContext>& weak_room, const std::shared_ptr<const game_def::RoomRequest>& request) {
        if (auto room = weak_room.lock(); room && Machine::is_available() && room->get_state() == RoomPhase::idle) return room->request_push(request);
        return false;
    }

    void lifecycle_scenario() {
        require(Machine::cleanup(), "cleanup before initialization failed");
        require(!Machine::create_room(), "created a room before initialization");
        const std::weak_ptr<olroom::RoomContext> empty_room;
        require(!empty_room.lock(), "empty weak reference could be locked");
        require(!lookup_room(0).lock(), "acquired a room before initialization");
        const auto initial_list = Machine::get_room_list();
        require(initial_list && initial_list->empty(), "listed a room before initialization");
        const auto directory = game_net::room_list_response(*initial_list);
        require(!directory.contains("preset_names") && directory.at("preset_keys") == game_def::Json::array(), "incorrect empty directory template columns");
        require(!submit_request(empty_room, nullptr), "empty reference caller submitted a request");
        require(Machine::initialize(), "initialization failed");
        require(Machine::initialize(), "repeated initialization failed");
        require(!lookup_room(std::numeric_limits<uint64_t>::max()).lock(), "acquired an unknown ID");

        std::array<uint64_t, ROOM_CAPACITY> rooms{};
        std::array<std::weak_ptr<olroom::RoomContext>, ROOM_CAPACITY> room_refs{};
        // Registration reserves capacity before readiness; submit the whole batch before waiting.
        for (std::size_t index = 0; index < rooms.size(); ++index) {
            rooms[index] = create_room().room_id;
            require(rooms[index] == index, "IDs must start at zero and increase before wraparound");
        }
        require(!Machine::create_room(), "registration exceeded the total room limit");
        for (std::size_t index = 0; index < rooms.size(); ++index)
            room_refs[index] = wait_for_room(rooms[index]);
        const auto listed = room_list();
        require(listed.size() == ROOM_CAPACITY, "room list omitted open rooms");
        for (const auto& entry : listed)
            require(entry.room_id < ROOM_CAPACITY && entry.room.lock() == room_refs[entry.room_id].lock(), "room list returned an incorrect handle");
        auto maximum_list = listed;
        const auto longest = std::max_element(game_logic::TEMPLATE_CATALOG.begin(), game_logic::TEMPLATE_CATALOG.end(), [](auto a, auto b) {
            return a.key.size() < b.key.size();
        });
        for (auto& entry : maximum_list) {
            require(entry.summary.member_count == 0 && entry.summary.player_count == 12, "incorrect empty room summary");
            entry.room_id = UINT64_MAX - entry.room_id;
            entry.summary = {15, 14, 16, static_cast<std::uint8_t>((longest - game_logic::TEMPLATE_CATALOG.begin()) | olroom::RoomSummary::RUNNING_FLAG), 49152};
        }
        const std::string escaped_name(game_def::User::MAX_ACCOUNT_BYTES, '\x01');
        const auto encoded = game_net::room_list_response(maximum_list, UINT64_MAX, escaped_name);
        require(encoded.at("display_name") == escaped_name, "full directory lost the player's name");
        require(encoded.at("request_id") == std::to_string(UINT64_MAX) && encoded.at("free_seat_masks").back() == 49152 && encoded.at("capacity") == 16, "full directory metadata missing");
        // Conservatively allow two digits in every count column at once.
        require(encoded.at("room_ids").size() == ROOM_CAPACITY && encoded.dump().size() + ROOM_CAPACITY <= game_def::MAX_MESSAGE_BYTES, "full directory exceeds a frame");
        // Simulate a producer paused after observing the room phase, before enqueueing.
        auto in_flight = room_refs[0].lock();
        require(static_cast<bool>(in_flight), "failed to retain a pending submission");
        const auto phase_before_close = in_flight->get_state();
        require(phase_before_close == RoomPhase::idle, "created room did not report idle");
        require(in_flight->request_push(nullptr), "live room rejected input");
        require(!Machine::create_room(), "exceeded the total room limit");

        constexpr std::array<std::size_t, 4> CLOSED_SLOTS{0, 3, 27, ROOM_CAPACITY - 1};
        for (const auto slot : CLOSED_SLOTS) {
            room_refs[slot].lock()->request_close();
            require(!lookup_room(rooms[slot]).lock(), "acquired a closing room");
            require(!submit_request(room_refs[slot], nullptr), "checked caller submitted to a closed room");
        }
        // A cached list may still contain a closing room between two dissimilar open rooms.
        const std::array<olroom::RoomHandle, 3> cached{{
            {rooms[1], room_refs[1], {13, 10, 12, 0}},
            {rooms[0], room_refs[0], {1, 1, 12, 0}},
            {rooms[2], room_refs[2], {5, 1, 7, static_cast<std::uint8_t>(game_logic::TEMPLATE_CATALOG.size())}},
        }};
        const auto filtered = game_net::room_list_response(cached);
        using game_def::Json;
        require(filtered.at("room_ids") == Json::array({"1", "2"}), "closing room retained in cached ids");
        require(filtered.at("member_counts") == Json::array({13, 5}), "cached member counts shifted");
        require(filtered.at("seated_counts") == Json::array({10, 1}), "cached seated counts shifted");
        require(filtered.at("spectator_counts") == Json::array({3, 4}), "cached spectator counts shifted");
        require(filtered.at("player_counts") == Json::array({12, 7}), "cached template sizes shifted");
        require(!filtered.contains("preset_names"), "directory exposed localized preset names");
        require(filtered.at("preset_keys") == Json::array({"standard", nullptr}) && filtered.at("running") == Json::array({false, false}) && filtered.at("join_states") == Json::array({"seatable", "seatable"}), "cached admission columns shifted");
        const auto after_close = room_list();
        require(after_close.size() == ROOM_CAPACITY - CLOSED_SLOTS.size(), "room list retained closing rooms");
        for (const auto& entry : after_close)
            require(std::find(CLOSED_SLOTS.begin(), CLOSED_SLOTS.end(), entry.room_id) == CLOSED_SLOTS.end(), "closing room appeared in list");
        require(static_cast<bool>(room_refs[0].lock()), "in-flight owner did not keep the closed object alive");
        const auto phase_after_close = in_flight->get_state();
        require(phase_after_close == RoomPhase::closing || phase_after_close == RoomPhase::closed, "close did not update the room phase");
        require(Machine::is_available(), "closing one room stopped the runtime");
        // The earlier positive check is stale; pure enqueue still succeeds on this live object.
        require(phase_before_close == RoomPhase::idle && in_flight->request_push(nullptr), "direct enqueue rejected a closed room with free capacity");
        for (std::size_t index = 1; index < CLOSED_SLOTS.size(); ++index) {
            require(wait_until([&]() { return room_refs[CLOSED_SLOTS[index]].expired(); }), "weak reference kept a retired room alive");
            require(!room_refs[CLOSED_SLOTS[index]].lock(), "retired room could still be locked");
        }

        uint64_t previous_id = rooms.back();
        std::array<uint64_t, CLOSED_SLOTS.size()> replacement_ids{};
        std::array<std::weak_ptr<olroom::RoomContext>, CLOSED_SLOTS.size()> replacement_refs{};
        for (std::size_t index = 0; index < CLOSED_SLOTS.size(); ++index) {
            std::optional<olroom::RoomHandle> replacement;
            require(wait_until([&]() { replacement = Machine::create_room(); return replacement.has_value(); }), "closed slots were not reclaimed");
            require(replacement->room_id == previous_id + 1, "capacity rejection consumed an ID or pre-wrap sequence changed");
            previous_id = replacement->room_id;
            replacement_ids[index] = replacement->room_id;
        }
        for (std::size_t index = 0; index < CLOSED_SLOTS.size(); ++index) {
            replacement_refs[index] = wait_for_room(replacement_ids[index]);
            require(!submit_request(room_refs[CLOSED_SLOTS[index]], nullptr), "old reference targeted a reused slot");
            require(submit_request(replacement_refs[index], nullptr), "replacement room rejected input");
        }
        require(!Machine::create_room(), "capacity changed after slot reuse");
        require(in_flight->get_state() == RoomPhase::closed, "retired room phase changed after slot reuse");
        require(in_flight->request_push(nullptr), "old object did not retain its own queue after slot reuse");
        in_flight.reset();
        require(wait_until([&]() { return room_refs[0].expired(); }), "last temporary owner did not release the retired room");
        require(!room_refs[0].lock(), "expired weak reference revived an old room");

        // Free exactly one slot, then close a new ID immediately without waiting for startup.
        replacement_refs.back().lock()->request_close();
        require(wait_until([&]() { return replacement_refs.back().expired(); }), "immediate-close slot was not released");
        const auto cancelled = create_room();
        const auto cancelled_id = cancelled.room_id;
        require(cancelled_id == previous_id + 1, "immediate-close registration changed the pre-wrap ID sequence");
        if (auto room = cancelled.room.lock()) {
            room->request_close();
            room->request_close();
            require(!olroom::RoomContext::is_open_phase(room->get_state()), "repeated close reopened room");
        } else
            require(false, "new room expired before closure");
        require(!lookup_room(cancelled_id).lock(), "immediately closed ID remained available");
        std::optional<olroom::RoomHandle> replacement;
        require(wait_until([&]() { replacement = Machine::create_room(); return replacement.has_value(); }), "immediately closed room was not retired");
        require(replacement->room_id == cancelled_id + 1, "retrying a full directory consumed an ID");
        previous_id = replacement->room_id;
        replacement_refs.back() = wait_for_room(previous_id);
        require(!lookup_room(cancelled_id).lock(), "cancelled room became available after slot reuse");
        require(!Machine::create_room(), "immediate close changed room capacity");

        // Keep just one temporary owner across cleanup; every other cached reference is weak.
        auto pending_submission = room_refs[1].lock();
        require(static_cast<bool>(pending_submission), "failed to retain a pre-cleanup submission");
        require(pending_submission->get_state() == RoomPhase::idle, "room was not idle before cleanup");
        require(Machine::cleanup(), "cleanup failed");
        require(Machine::cleanup(), "repeated cleanup failed");
        require(!Machine::initialize(), "runtime restarted after cleanup");
        require(!Machine::create_room(), "created a room after cleanup");
        require(!lookup_room(previous_id).lock(), "acquired a room after cleanup");
        const auto stopped_list = Machine::get_room_list();
        require(stopped_list && stopped_list->empty(), "listed rooms after cleanup");
        require(static_cast<bool>(room_refs[1].lock()), "cleanup invalidated a temporary shared owner");
        pending_submission->request_close();
        require(pending_submission->get_state() == RoomPhase::closed, "terminal close changed room state");
        require(!Machine::is_available(), "cleaned runtime reported available");
        require(!submit_request(room_refs[1], nullptr), "checked caller submitted after cleanup");
        require(pending_submission->request_push(nullptr), "direct enqueue rejected a retained queue after cleanup");
        for (std::size_t index = 0; index < room_refs.size(); ++index) {
            if (index != 1) require(!room_refs[index].lock(), "cleanup left a weak-only room alive");
        }
        for (const auto& weak_room : replacement_refs)
            require(!weak_room.lock(), "replacement survived without a strong owner");
        pending_submission.reset();
        require(room_refs[1].expired(), "temporary owner did not release the cleaned room");
        require(!submit_request(room_refs[1], nullptr), "expired reference caller submitted a request");
    }

    void periodic_scenario() {
        require(Machine::initialize(), "initialization failed");
        const auto capacity_id = create_room().room_id;
        auto capacity_room = wait_for_room(capacity_id).lock();
        require(static_cast<bool>(capacity_room), "failed to retain the capacity room");
        capacity_room->request_close();
        require(wait_until([&]() { return capacity_room->get_state() == RoomPhase::closed; }), "capacity room did not retire");
        // No requests were submitted before retirement, so capacity is exact without a concurrent consumer.
        for (std::size_t index = 0; index < QUEUE_CAPACITY; ++index)
            require(capacity_room->request_push(nullptr), "queue filled prematurely");
        require(!capacity_room->request_push(nullptr), "bounded queue accepted too many requests");
        require(capacity_room->get_state() == RoomPhase::closed, "queue capacity affected room phase");
        capacity_room.reset();

        const auto room_id = create_room().room_id;
        const auto weak_room = wait_for_room(room_id);
        constexpr auto QUIET_WINDOW = 8ms;
        constexpr auto MAX_OBSERVATION_GAP = Machine::SCAN_INTERVAL / 2;
        constexpr std::size_t REQUEST_BUDGET = 256;
        constexpr std::size_t REQUIRED_BATCHES = 3;
        constexpr std::size_t MAX_REFILL = QUEUE_CAPACITY + REQUEST_BUDGET + 1;
        std::size_t submitted = 0;
        std::size_t refilled = 0;
        std::size_t complete_batches = 0;
        bool armed = false;
        auto last_poll = Clock::now();
        auto last_accept = last_poll;
        auto batch_started = last_poll;
        // Continuously restore a full queue. A quiet interval separates completed consumption batches.
        // Discard startup fragments and observations spanning scheduler stalls; require several complete
        // 256-request recoveries followed by backpressure, rather than an exact OS wakeup time.
        require(wait_until([&]() {
                    const auto before = Clock::now();
                    if (before - last_poll >= MAX_OBSERVATION_GAP) {
                        armed = false;
                        refilled = 0;
                        last_accept = before;
                    }
                    std::size_t accepted = 0;
                    while (accepted < MAX_REFILL && submit_request(weak_room, nullptr))
                        ++accepted;
                    submitted += accepted;
                    const auto now = Clock::now();
                    last_poll = now;
                    if (now - before >= MAX_OBSERVATION_GAP) {
                        armed = false;
                        refilled = 0;
                        last_accept = now;
                        return false;
                    }
                    if (accepted != 0) {
                        if (armed && refilled == 0) batch_started = before;
                        if (armed) refilled += accepted;
                        last_accept = now;
                    } else if (now - last_accept >= QUIET_WINDOW) {
                        if (armed && refilled != 0) {
                            // A preempted consumer can merge adjacent rounds into one observed batch.
                            // Such a window is retried, never treated as a single tick.
                            if (refilled == REQUEST_BUDGET && now - batch_started < MAX_OBSERVATION_GAP)
                                ++complete_batches;
                            refilled = 0;
                        }
                        armed = true;
                    }
                    return complete_batches >= REQUIRED_BATCHES;
                }),
                "did not observe repeated 256-request ticks separated by backpressure");
        require(submitted >= QUEUE_CAPACITY + REQUIRED_BATCHES * REQUEST_BUDGET, "room stopped making sustained progress");
        weak_room.lock()->request_close();
        require(Machine::cleanup(), "periodic runtime cleanup failed");
    }

    void concurrent_scenario() {
        require(Machine::initialize(), "initialization failed");
        constexpr std::size_t PRODUCERS = 4;
        constexpr std::size_t PER_PRODUCER = QUEUE_CAPACITY * 2;
        // Filling all owner slots ensures fairness is exercised within each OS thread.
        std::array<uint64_t, ROOM_CAPACITY> rooms{};
        std::array<std::weak_ptr<olroom::RoomContext>, ROOM_CAPACITY> room_refs{};
        for (auto& room : rooms)
            room = create_room().room_id;
        for (std::size_t index = 0; index < rooms.size(); ++index)
            room_refs[index] = wait_for_room(rooms[index]);
        std::array<std::atomic<std::size_t>, PRODUCERS> progress{};
        std::vector<std::jthread> producers;
        for (std::size_t index = 0; index < PRODUCERS; ++index) {
            producers.emplace_back([&, index, weak_room = room_refs[0]](std::stop_token token) {
                while (!token.stop_requested() && progress[index].load() < PER_PRODUCER) {
                    if (submit_request(weak_room, nullptr)) {
                        progress[index].fetch_add(1);
                    } else {
                        std::this_thread::sleep_for(1ms);
                    }
                }
            });
        }
        // These rooms share the busy owner's thread once the directory is evenly filled.
        constexpr std::size_t QUIET_REQUESTS = QUEUE_CAPACITY + 128;
        std::array<std::size_t, Machine::CNT_THREADS> quiet_progress{};
        require(wait_until([&]() {
                    bool complete = true;
                    for (std::size_t index = 0; index < quiet_progress.size(); ++index) {
                        while (quiet_progress[index] < QUIET_REQUESTS && submit_request(room_refs[Machine::CNT_THREADS + index], nullptr))
                            ++quiet_progress[index];
                        complete = complete && quiet_progress[index] == QUIET_REQUESTS;
                    }
                    for (const auto& count : progress)
                        complete = complete && count.load() == PER_PRODUCER;
                    return complete;
                },
                           10s),
                "busy room starved another room or lost periodic progress");
        for (auto& producer : producers)
            producer.join();

        // Keep a producer active across close; an admitted tick may finish before closed is published.
        auto retired_room = room_refs[0].lock();
        require(static_cast<bool>(retired_room), "failed to retain the closing room");
        std::atomic<std::size_t> closing_submissions{0};
        std::jthread closing_producer([&closing_submissions, weak_room = room_refs[0]](std::stop_token token) {
            while (!token.stop_requested()) {
                if (submit_request(weak_room, nullptr)) {
                    closing_submissions.fetch_add(1);
                } else {
                    std::this_thread::yield();
                }
            }
        });
        require(wait_until([&]() { return closing_submissions.load() > QUEUE_CAPACITY; }), "closing room made no periodic progress");
        retired_room->request_close();
        require(!lookup_room(rooms[0]).lock(), "acquired the closing room");
        require(wait_until([&]() { return retired_room->get_state() == RoomPhase::closed; }), "room did not retire");
        closing_producer.request_stop();
        closing_producer.join();

        // Fill space left by the final tick and rejection drain after consumption has stopped.
        for (std::size_t count = 0; count < QUEUE_CAPACITY && retired_room->request_push(nullptr); ++count) {
        }
        require(!retired_room->request_push(nullptr), "retired queue did not reach capacity");

        // Every other slot is occupied, so successful creation must reuse the retired slot.
        std::optional<olroom::RoomHandle> replacement;
        require(wait_until([&]() { replacement = Machine::create_room(); return replacement.has_value(); }), "room slot was not reclaimed");
        require(replacement->room_id > rooms.back(), "replacement reused an ID before wraparound");
        const auto replacement_ref = wait_for_room(replacement->room_id);
        require(room_refs[0].lock() == retired_room, "old weak reference changed after slot reuse");
        const std::array<std::weak_ptr<olroom::RoomContext>, 2> surviving_rooms{room_refs[Machine::CNT_THREADS], replacement_ref};
        std::array<std::size_t, surviving_rooms.size()> surviving_progress{};
        constexpr auto RETIRED_OBSERVATION_WINDOW = 512ms;
        const auto observe_until = Clock::now() + RETIRED_OBSERVATION_WINDOW;
        require(wait_until([&]() {
                    require(retired_room->get_state() == RoomPhase::closed, "retired room phase changed");
                    require(!retired_room->request_push(nullptr), "retired room consumed requests after publishing closed");
                    bool complete = true;
                    for (std::size_t index = 0; index < surviving_rooms.size(); ++index) {
                        while (surviving_progress[index] < QUIET_REQUESTS && submit_request(surviving_rooms[index], nullptr))
                            ++surviving_progress[index];
                        complete = complete && surviving_progress[index] == QUIET_REQUESTS;
                    }
                    return complete && Clock::now() >= observe_until;
                }),
                "close or slot reuse stopped other rooms on the same worker");
        retired_room.reset();
        require(room_refs[0].expired(), "retired room survived its last strong owner");
        require(Machine::cleanup(), "concurrent runtime cleanup failed");
    }

    void shutdown_scenario() {
        require(Machine::initialize(), "initialization failed");
        constexpr std::size_t CREATORS = 4;
        constexpr std::size_t MIN_CREATION_ATTEMPTS = 2;
        constexpr std::size_t READERS = 4;
        constexpr std::size_t MIN_QUERY_ATTEMPTS = 100;
        const auto shared_room = create_room().room_id;
        const auto shared_weak_room = wait_for_room(shared_room);
        std::atomic<bool> closing{false};
        std::atomic<bool> finished{false};
        std::atomic<bool> violation{false};
        std::atomic<std::size_t> push_attempts{0};
        std::array<std::atomic<std::size_t>, CREATORS> creation_attempts{};
        std::array<std::atomic<std::size_t>, READERS> query_attempts{};
        std::array<std::vector<uint64_t>, CREATORS> issued_ids;
        std::vector<std::jthread> threads;
        for (std::size_t index = 0; index < CREATORS; ++index) {
            threads.emplace_back([&, index](std::stop_token token) {
                while (!token.stop_requested() && !finished.load()) {
                    const auto room = Machine::create_room();
                    creation_attempts[index].fetch_add(1);
                    if (room) {
                        issued_ids[index].push_back(room->room_id);
                        const auto weak_room = room->room;
                        if (auto context = weak_room.lock(); context && Machine::is_available() && context->get_state() == RoomPhase::idle) context->request_push(nullptr);
                        if (auto context = weak_room.lock()) context->request_close();
                    }
                    std::this_thread::yield();
                }
            });
        }
        for (std::size_t index = 0; index < READERS; ++index) {
            threads.emplace_back([&, index](std::stop_token token) {
                // This independent owner must survive close, directory retirement and cleanup.
                auto retained_room = shared_weak_room.lock();
                if (!retained_room) violation.store(true);
                while (!token.stop_requested() && !finished.load()) {
                    const bool already_closed = closing.load();
                    if (already_closed) retained_room->request_close();
                    const auto queried_room = lookup_room(shared_room).lock();
                    if (already_closed && queried_room) violation.store(true);
                    if (queried_room && queried_room != retained_room) violation.store(true);
                    query_attempts[index].fetch_add(1);
                    std::this_thread::yield();
                }
                if (finished.load()) {
                    if (retained_room && retained_room->get_state() != RoomPhase::closed) violation.store(true);
                    if (lookup_room(shared_room).lock()) violation.store(true);
                }
            });
        }
        threads.emplace_back([&, weak_room = shared_weak_room](std::stop_token token) {
            while (!token.stop_requested() && !finished.load()) {
                const bool already_closed = closing.load();
                const bool accepted = submit_request(weak_room, nullptr);
                if (already_closed && accepted) violation.store(true);
                push_attempts.fetch_add(1);
                std::this_thread::yield();
            }
        });
        require(wait_until([&]() {
                    return push_attempts.load() >= 100 && std::all_of(creation_attempts.begin(), creation_attempts.end(), [](const auto& attempts) { return attempts.load() >= MIN_CREATION_ATTEMPTS; }) && std::all_of(query_attempts.begin(), query_attempts.end(), [](const auto& count) { return count.load() >= MIN_QUERY_ATTEMPTS; });
                }),
                "race participants did not make progress");
        shared_weak_room.lock()->request_close();
        require(!lookup_room(shared_room).lock(), "acquired the room after concurrent close");
        closing.store(true);
        const auto attempts_at_close = push_attempts.load();
        require(wait_until([&]() { return push_attempts.load() >= attempts_at_close + 1000; }), "post-close producer did not run");
        require(Machine::cleanup(), "cleanup racing with room creation failed");
        finished.store(true);
        for (auto& thread : threads)
            thread.join();
        require(!violation.load(), "post-close access or concurrent directory ownership violated the lifecycle contract");
        std::vector<uint64_t> all_ids{shared_room};
        for (const auto& ids : issued_ids)
            all_ids.insert(all_ids.end(), ids.begin(), ids.end());
        std::sort(all_ids.begin(), all_ids.end());
        require(std::adjacent_find(all_ids.begin(), all_ids.end()) == all_ids.end(), "concurrent creation reused an ID before wraparound");
        require(!Machine::create_room(), "created a room after shutdown");
        require(!lookup_room(shared_room).lock(), "acquired a room after shutdown");
        require(!submit_request(shared_weak_room, nullptr), "accepted expired input after shutdown");
        require(shared_weak_room.expired(), "weak reference kept the shutdown room alive");
        require(Machine::cleanup(), "repeated shutdown failed");
    }
} // namespace

int main(int argc, char** argv) {
    RuntimeCleanup cleanup;
    try {
        require(argc == 2, "expected one scenario argument");
        const std::string_view scenario{argv[1]};
        if (scenario == "lifecycle")
            lifecycle_scenario();
        else if (scenario == "periodic")
            periodic_scenario();
        else if (scenario == "concurrent")
            concurrent_scenario();
        else if (scenario == "shutdown")
            shutdown_scenario();
        else
            throw std::runtime_error("unknown scenario");
        std::printf("PASS: %s\n", argv[1]);
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "FAIL: %s\n", error.what());
        return 1;
    }
}
