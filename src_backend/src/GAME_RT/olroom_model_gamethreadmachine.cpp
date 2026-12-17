#include "olroom_model_gamethreadmachine.hpp"
#include "../GAME_NET/session_policy.hpp"
#include "olroom_model_roomcontext.hpp"

#include <algorithm>
#include <array>
#include <boost/lockfree/spsc_queue.hpp>
#include <thread>

namespace olroom {
    namespace {
        using Machine = GameThreadMachine;
        using Clock = std::chrono::steady_clock;
        constexpr auto WORKERS = Machine::CNT_THREADS;
        constexpr auto SLOTS = Machine::CNT_MAXROOM_PERWT;
        constexpr std::size_t REQUESTS_PER_TICK = 256;

        struct Assignment {
            std::size_t slot;
            std::shared_ptr<RoomContext> room;
        };

        struct Worker {
            std::thread thread;
            std::optional<boost::uuids::random_generator> seed_generator;
            // Main loop -> worker publishes the initialized room. Worker -> main loop returns its slot.
            // Boost's release/acquire indices order both transfers and protect ring storage reuse.
            boost::lockfree::spsc_queue<Assignment, boost::lockfree::capacity<SLOTS>> incoming;
            boost::lockfree::spsc_queue<std::size_t, boost::lockfree::capacity<SLOTS>> retired;
        };
        std::array<Worker, WORKERS> workers;

        struct Entry {
            std::uint64_t id;
            std::weak_ptr<RoomContext> room;
        };

        struct Partition {
            std::array<std::optional<Entry>, SLOTS> slots;
            std::size_t count = 0;
        };

        struct Directory {
            std::array<Partition, WORKERS> partitions;
            std::uint64_t next_id = 0;
            std::size_t next_worker = 0;

            // A slot stays occupied through startup, the final tick and retirement notification.
            // No slot can be reassigned before its sole acknowledgment, even if its weak handle has expired.
            void collect_retired() noexcept {
                for (std::size_t index = 0; index < WORKERS; ++index) {
                    auto& part = partitions[index];
                    std::size_t slot;
                    while (workers[index].retired.pop(slot)) {
                        part.slots[slot].reset();
                        --part.count;
                    }
                }
            }

            std::size_t least_occupied() const noexcept {
                auto owner = next_worker;
                for (std::size_t offset = 1; offset < WORKERS; ++offset) {
                    const auto candidate = (next_worker + offset) % WORKERS;
                    if (partitions[candidate].count < partitions[owner].count) owner = candidate;
                }
                return owner;
            }

            bool contains(std::uint64_t id) const noexcept {
                for (const auto& part : partitions)
                    for (const auto& entry : part.slots)
                        if (entry && entry->id == id) return true;
                return false;
            }
        };
        // Only the thread which initializes and runs the main EventLoop has a directory.
        thread_local std::unique_ptr<Directory> directory;

        Clock::time_point deadline(Clock::time_point now, Clock::duration step) noexcept {
            return now > Clock::time_point::max() - step ? Clock::time_point::max() : now + step;
        }
    } // namespace

    bool GameThreadMachine::initialize() noexcept {
        static const bool initialized = []() noexcept {
            if (!phase_.is_lock_free() || !GameContext::initialize()) return false;
            try {
                for (auto& worker : workers) {
                    if (!worker.incoming.is_lock_free() || !worker.retired.is_lock_free()) return false;
                    worker.seed_generator.emplace();
                }
                directory = std::make_unique<Directory>();
                phase_.store(Phase::running, std::memory_order_release);
                for (std::size_t index = 0; index < WORKERS; ++index)
                    workers[index].thread = std::thread(run_worker_, index);
                return true;
            } catch (...) {
                phase_.store(Phase::failed, std::memory_order_release);
                join_workers_();
                return false;
            }
        }();
        return initialized && directory && is_available();
    }

    std::optional<RoomHandle> GameThreadMachine::create_room() noexcept {
        if (!directory || !is_available()) return std::nullopt;
        directory->collect_retired();
        const auto owner = directory->least_occupied();
        auto& part = directory->partitions[owner];
        const auto vacant = std::ranges::find_if(part.slots, [](const auto& entry) { return !entry; });
        if (vacant == part.slots.end()) return std::nullopt;
        const auto slot = static_cast<std::size_t>(vacant - part.slots.begin());

        try {
            // make_shared cannot access the private constructor through this friendship.
            auto room = std::shared_ptr<RoomContext>(new RoomContext());
            if (!room->phase_.is_lock_free() || !room->summary_.is_lock_free() || !room->commands_.is_lock_free()) return std::nullopt;
            const auto id = directory->next_id++;
            if (directory->contains(id)) return std::nullopt;
            auto& worker = workers[owner];
            room->room_id_ = id;
            room->seed_generator_ = &*worker.seed_generator;
            room->initial_empty_deadline_ = deadline(Clock::now(), game_def::INITIAL_EMPTY_ROOM_TIMEOUT);
            RoomHandle handle{id, room, room->summary_.load(std::memory_order_relaxed)};
            // The owner cannot consume a return until this call completes. No allocation follows publication.
            if (!worker.incoming.push(Assignment{slot, std::move(room)})) return std::nullopt;
            vacant->emplace(Entry{id, handle.room});
            ++part.count;
            directory->next_worker = (owner + 1) % WORKERS;
            return handle;
        } catch (...) {
            return std::nullopt;
        }
    }

    std::optional<std::vector<RoomHandle>> GameThreadMachine::get_room_list() noexcept {
        std::vector<RoomHandle> rooms;
        if (!is_available()) return rooms;
        if (!directory) return std::nullopt;
        directory->collect_retired();
        try {
            rooms.reserve(WORKERS * SLOTS);
            for (const auto& part : directory->partitions) {
                for (const auto& entry : part.slots) {
                    if (!entry) continue;
                    const auto room = entry->room.lock();
                    if (room && RoomContext::is_open_phase(room->get_state()))
                        rooms.emplace_back(entry->id, entry->room, room->summary_.load(std::memory_order_relaxed));
                }
            }
            return rooms;
        } catch (...) {
            return std::nullopt;
        }
    }

    bool GameThreadMachine::join_workers_() noexcept {
        bool joined = true;
        for (auto& worker : workers) {
            try {
                if (worker.thread.joinable()) worker.thread.join();
            } catch (...) {
                joined = false;
            }
        }
        return joined;
    }

    bool GameThreadMachine::cleanup() noexcept {
        const auto phase = phase_.load(std::memory_order_acquire);
        if (phase == Phase::idle || phase == Phase::stopped) return true;
        if (!directory) return false;
        for (const auto& part : directory->partitions) {
            for (const auto& entry : part.slots) {
                if (!entry) continue;
                if (auto room = entry->room.lock()) room->request_close();
            }
        }

        // Publish all preceding handoffs before workers perform their last drain. Preserve worker failures.
        auto expected = Phase::running;
        phase_.compare_exchange_strong(expected, Phase::stopping, std::memory_order_release);
        if (!join_workers_()) {
            phase_.store(Phase::failed, std::memory_order_release);
            return false;
        }
        directory->collect_retired();
        directory.reset();
        if (phase_.load(std::memory_order_acquire) == Phase::failed) {
            // A worker failure can race the owner's final registration. Nobody adopted these rooms.
            for (auto& worker : workers) {
                Assignment pending;
                while (worker.incoming.pop(pending))
                    pending.room->phase_.store(RoomContext::Phase::failed, std::memory_order_release);
            }
            return false;
        }
        phase_.store(Phase::stopped, std::memory_order_release);
        return true;
    }

    void GameThreadMachine::run_room_tick_(RoomContext& room) noexcept {
        room.process_tick_();
        for (std::size_t count = 0; count < REQUESTS_PER_TICK; ++count) {
            std::shared_ptr<const game_def::RoomRequest> request;
            // A weak pop failure ends this tick, not the lifetime of the room.
            if (!room.commands_.pop(request)) break;
            room.process_request_(request);
        }
        room.submit_settlement_events_();
    }

    void GameThreadMachine::finish_room_(RoomContext& room) noexcept {
        room.request_close();
        room.game_context_.abort(game_logic::EndReason::room_closed);
        while (!room.members_.empty())
            room.remove_member_(room.members_.size() - 1, "room_closed");
        // A bounded drain cannot wait for paused producers or chase submissions through retained handles.
        std::shared_ptr<const game_def::RoomRequest> request;
        for (std::size_t count = 0; count < RoomContext::REQUEST_CAPACITY && room.commands_.pop(request); ++count)
            room.process_request_(request);
        room.phase_.store(RoomContext::Phase::closed, std::memory_order_release);
    }

    void GameThreadMachine::run_worker_(std::size_t index) noexcept {
        auto& worker = workers[index];
        std::array<std::shared_ptr<RoomContext>, SLOTS> active;
        auto adopt = [&] {
            Assignment incoming;
            while (worker.incoming.pop(incoming))
                active[incoming.slot] = std::move(incoming.room);
        };
        auto retire = [&](std::size_t slot) {
            finish_room_(*active[slot]);
            // Each slot is either incoming, active or awaiting collection. At most SLOTS returns can coexist.
            if (!worker.retired.push(slot)) phase_.store(Phase::failed, std::memory_order_release);
            active[slot].reset();
        };

        std::size_t next_slot = 0;
        try {
            while (phase_.load(std::memory_order_acquire) == Phase::running) {
                const auto now = Clock::now();
                adopt();
                bool has_active_rooms = false;
                for (std::size_t offset = 0; offset < SLOTS; ++offset) {
                    const auto slot = (next_slot + offset) % SLOTS;
                    const auto& room = active[slot];
                    if (!room) continue;
                    auto phase = room->phase_.load(std::memory_order_relaxed);
                    // A concurrent close wins over startup. The first successful scan admits one whole tick.
                    if (phase == RoomContext::Phase::starting &&
                        room->phase_.compare_exchange_strong(phase, RoomContext::Phase::idle, std::memory_order_relaxed))
                        phase = RoomContext::Phase::idle;
                    if (!RoomContext::is_open_phase(phase)) {
                        retire(slot);
                        continue;
                    }
                    run_room_tick_(*room);
                    has_active_rooms = true;
                }
                next_slot = (next_slot + 1) % SLOTS;
                std::this_thread::sleep_until(deadline(now, has_active_rooms ? SCAN_INTERVAL : MAX_MANAGEMENT_WAIT));
            }
        } catch (...) {
            phase_.store(Phase::failed, std::memory_order_release);
        }
        // Stop can arrive while the worker sleeps, before its first observation of a pending assignment.
        adopt();
        for (std::size_t slot = 0; slot < SLOTS; ++slot)
            if (active[slot]) retire(slot);
    }
} // namespace olroom
