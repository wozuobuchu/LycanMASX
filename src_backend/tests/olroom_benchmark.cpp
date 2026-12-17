#include "GAME_RT/olroom.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <stop_token>
#include <string_view>
#include <thread>
#include <vector>

#if defined(_WIN32)
#include <Windows.h>
#else
#include <sys/resource.h>
#endif

namespace {

    using Machine = olroom::GameThreadMachine;
    using Clock = std::chrono::steady_clock;
    using namespace std::chrono_literals;
    constexpr std::size_t ATTEMPTS_PER_PRODUCER = 100'000;
    constexpr std::size_t SAMPLE_STRIDE = 256;
    constexpr std::size_t SAMPLE_COUNT = (ATTEMPTS_PER_PRODUCER + SAMPLE_STRIDE - 1) / SAMPLE_STRIDE;
    constexpr std::array<std::size_t, 3> PRODUCER_COUNTS{1, 4, 8};
    constexpr auto START_TIMEOUT = 5s;
    constexpr auto SCHEDULER_DURATION = 5s;
    constexpr auto OBSERVATION_INTERVAL = 1ms;
    // Record the scheduler configuration with each measurement, including historical baselines.
    constexpr std::size_t REQUEST_BUDGET = 256;
    constexpr const char* SCHEDULER_MODEL = "scan_tick";
    constexpr std::size_t ROOM_CAPACITY = Machine::CNT_THREADS * Machine::CNT_MAXROOM_PERWT;
    constexpr std::size_t QUEUE_CAPACITY = olroom::RoomContext::REQUEST_CAPACITY;

    struct RuntimeCleanup {
        ~RuntimeCleanup() { Machine::cleanup(); }
    };

    struct ProducerResult {
        std::size_t accepted = 0;
        std::size_t rejected = 0;
        double elapsed_ns = 0;
        std::vector<long long> samples;
    };

    void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    // Platform-specific process accounting stays in the benchmark, outside production code.
    double process_cpu_ms() {
#if defined(_WIN32)
        FILETIME created{}, exited{}, kernel{}, user{};
        require(GetProcessTimes(GetCurrentProcess(), &created, &exited, &kernel, &user) != 0, "GetProcessTimes failed");
        const auto ticks = [](const FILETIME& value) noexcept {
            return (static_cast<uint64_t>(value.dwHighDateTime) << 32) | value.dwLowDateTime;
        };
        constexpr double TICKS_PER_MS = 10'000.0;
        return (static_cast<double>(ticks(kernel)) + static_cast<double>(ticks(user))) / TICKS_PER_MS;
#else
        rusage usage{};
        require(getrusage(RUSAGE_SELF, &usage) == 0, "getrusage failed");
        constexpr double MS_PER_SECOND = 1'000.0;
        constexpr double US_PER_MS = 1'000.0;
        return (static_cast<double>(usage.ru_utime.tv_sec) + static_cast<double>(usage.ru_stime.tv_sec)) * MS_PER_SECOND +
               (static_cast<double>(usage.ru_utime.tv_usec) + static_cast<double>(usage.ru_stime.tv_usec)) / US_PER_MS;
#endif
    }

    struct SchedulerRoom {
        uint64_t id;
        std::weak_ptr<olroom::RoomContext> weak;
        std::shared_ptr<olroom::RoomContext> retained;
    };

    struct SubmissionCounts {
        std::size_t accepted = 0;
        std::size_t rejected = 0;
    };

    struct CapacityProbe {
        bool waiting = false;
        Clock::time_point wait_began{};
        std::vector<double> gaps_ms;
    };

    olroom::RoomHandle register_room(Clock::time_point deadline) {
        for (;;) {
            if (auto room = Machine::create_room()) return *room;
            require(Machine::is_available() && Clock::now() < deadline, "benchmark room registration timed out");
            std::this_thread::sleep_for(OBSERVATION_INTERVAL);
        }
    }

    std::vector<SchedulerRoom> prepare_scheduler_rooms(std::size_t count) {
        std::vector<SchedulerRoom> rooms;
        rooms.reserve(count);
        const auto deadline = Clock::now() + START_TIMEOUT;
        for (std::size_t index = 0; index < count; ++index) {
            const auto handle = register_room(deadline);
            rooms.push_back({handle.room_id, handle.room, {}});
        }
        for (auto& room : rooms) {
            do {
                room.retained = room.weak.lock();
                if (room.retained && room.retained->get_state() == olroom::RoomContext::Phase::idle) break;
                require(Machine::is_available() && Clock::now() < deadline, "scheduler room startup timed out");
                std::this_thread::sleep_for(OBSERVATION_INTERVAL);
            } while (true);
        }
        return rooms;
    }

    bool scheduler_submit(const std::weak_ptr<olroom::RoomContext>& weak_room) noexcept {
        const auto room = weak_room.lock();
        return room && Machine::is_available() && room->get_state() == olroom::RoomContext::Phase::idle && room->request_push(nullptr);
    }

    void close_scheduler_rooms(const std::vector<SchedulerRoom>& rooms) {
        for (const auto& room : rooms)
            room.retained->request_close();
        const auto deadline = Clock::now() + START_TIMEOUT;
        for (;;) {
            bool closed = true;
            for (const auto& room : rooms) {
                const auto phase = room.retained->get_state();
                require(phase != olroom::RoomContext::Phase::failed, "scheduler room failed during measurement");
                closed = closed && phase == olroom::RoomContext::Phase::closed;
            }
            if (closed) return;
            require(Machine::is_available() && Clock::now() < deadline, "scheduler room retirement timed out");
            std::this_thread::sleep_for(OBSERVATION_INTERVAL);
        }
    }

    void run_scheduler_case(const char* workload, std::size_t room_count, std::size_t producer_count, bool fairness) {
        auto rooms = prepare_scheduler_rooms(room_count);
        std::vector<SubmissionCounts> producer_results(producer_count);
        constexpr std::size_t PROBE_COUNT = Machine::CNT_MAXROOM_PERWT - 1;
        constexpr std::size_t MAX_GAP_SAMPLES = SCHEDULER_DURATION / OBSERVATION_INTERVAL + 1;
        std::vector<CapacityProbe> probes(fairness ? PROBE_COUNT : 0);
        for (auto& probe : probes)
            probe.gaps_ms.reserve(MAX_GAP_SAMPLES);
        std::atomic<std::size_t> ready{0};
        std::atomic<bool> start{false};
        std::vector<std::jthread> producers;
        producers.reserve(producer_count);
        for (std::size_t index = 0; index < producer_count; ++index) {
            producers.emplace_back([&, index](std::stop_token token) {
                ready.fetch_add(1, std::memory_order_release);
                while (!start.load(std::memory_order_acquire)) {
                    if (token.stop_requested()) return;
                    std::this_thread::yield();
                }
                SubmissionCounts counts;
                auto room_index = fairness ? 0 : index % rooms.size();
                while (!token.stop_requested()) {
                    if (scheduler_submit(rooms[room_index].weak)) {
                        ++counts.accepted;
                    } else {
                        ++counts.rejected;
                        std::this_thread::sleep_for(OBSERVATION_INTERVAL);
                    }
                    if (!fairness) room_index = (room_index + producer_count) % rooms.size();
                }
                producer_results[index] = counts;
            });
        }
        const auto ready_deadline = Clock::now() + START_TIMEOUT;
        while (ready.load(std::memory_order_acquire) != producer_count) {
            require(Clock::now() < ready_deadline, "scheduler producers did not start");
            std::this_thread::sleep_for(OBSERVATION_INTERVAL);
        }

        // Every queue is empty here. Retained owners are used only for post-close accounting;
        // measured producers still lock their cached weak reference for each submission.
        SubmissionCounts probe_counts;
        const auto cpu_before = process_cpu_ms();
        const auto began = Clock::now();
        const auto load_deadline = began + SCHEDULER_DURATION;
        start.store(true, std::memory_order_release);
        if (fairness) {
            // Round-robin assignment puts every CNT_THREADS-th room on the first room's worker.
            // Initial queue filling is counted as input, but never reported as recovered capacity.
            while (Clock::now() < load_deadline) {
                for (std::size_t index = 0; index < probes.size(); ++index) {
                    auto& probe = probes[index];
                    const auto room_index = (index + 1) * Machine::CNT_THREADS;
                    for (std::size_t count = 0; count < QUEUE_CAPACITY; ++count) {
                        if (!scheduler_submit(rooms[room_index].weak)) {
                            ++probe_counts.rejected;
                            if (!probe.waiting) {
                                probe.waiting = true;
                                probe.wait_began = Clock::now();
                            }
                            break;
                        }
                        ++probe_counts.accepted;
                        if (probe.waiting) {
                            probe.gaps_ms.push_back(std::chrono::duration<double, std::milli>(Clock::now() - probe.wait_began).count());
                            probe.waiting = false;
                        }
                    }
                }
                std::this_thread::sleep_for(OBSERVATION_INTERVAL);
            }
        } else {
            std::this_thread::sleep_until(load_deadline);
        }
        const auto load_ended = Clock::now();
        for (auto& producer : producers)
            producer.request_stop();
        for (auto& producer : producers)
            producer.join();
        close_scheduler_rooms(rooms);
        const auto ended = Clock::now();
        const auto cpu_ms = process_cpu_ms() - cpu_before;
        require(cpu_ms >= 0, "process CPU clock moved backwards");
        require(Machine::is_available(), "runtime stopped during scheduler measurement");

        // No producer or consumer remains. Filling each queue reveals its exact remaining occupancy.
        // All fills, aggregation, percentile sorting, and output are outside the measurement window.
        std::size_t remaining = 0;
        for (const auto& room : rooms) {
            std::size_t filled = 0;
            while (filled < QUEUE_CAPACITY && room.retained->request_push(nullptr))
                ++filled;
            require(!room.retained->request_push(nullptr), "retired scheduler queue did not reach capacity");
            remaining += QUEUE_CAPACITY - filled;
        }
        // After measurement, verify that neither the worker nor its channel retains the room.
        for (auto& room : rooms)
            room.retained.reset();
        const auto removal_deadline = Clock::now() + START_TIMEOUT;
        for (const auto& room : rooms) {
            while (!room.weak.expired()) {
                require(Clock::now() < removal_deadline, "scheduler room release timed out");
                std::this_thread::sleep_for(OBSERVATION_INTERVAL);
            }
        }
        auto counts = probe_counts;
        for (const auto& result : producer_results) {
            counts.accepted += result.accepted;
            counts.rejected += result.rejected;
        }
        require(remaining <= counts.accepted, "scheduler queue accounting exceeded successful submissions");
        const auto consumed = counts.accepted - remaining;
        std::vector<double> gaps_ms;
        std::size_t no_progress_rooms = 0;
        double max_gap_ms = 0;
        for (const auto& probe : probes) {
            if (probe.gaps_ms.empty()) ++no_progress_rooms;
            gaps_ms.insert(gaps_ms.end(), probe.gaps_ms.begin(), probe.gaps_ms.end());
            // Include unfinished waits in the maximum as a lower bound, but not in completed-gap percentiles.
            if (probe.waiting) max_gap_ms = std::max(max_gap_ms, std::chrono::duration<double, std::milli>(load_ended - probe.wait_began).count());
        }
        std::sort(gaps_ms.begin(), gaps_ms.end());
        const auto p50_ms = gaps_ms.empty() ? 0.0 : gaps_ms[(gaps_ms.size() - 1) / 2];
        const auto p99_ms = gaps_ms.empty() ? 0.0 : gaps_ms[(gaps_ms.size() - 1) * 99 / 100];
        if (!gaps_ms.empty()) max_gap_ms = std::max(max_gap_ms, gaps_ms.back());
        const auto load_ms = std::chrono::duration<double, std::milli>(load_ended - began).count();
        const auto wall_ms = std::chrono::duration<double, std::milli>(ended - began).count();
        const auto consumed_per_second = static_cast<double>(consumed) * 1000.0 / wall_ms;
        const auto cpu_pct = cpu_ms * 100.0 / wall_ms;
        std::printf("%s,%lld,%lld,%zu,", SCHEDULER_MODEL, static_cast<long long>(Machine::SCAN_INTERVAL.count()), static_cast<long long>(Machine::MAX_MANAGEMENT_WAIT.count()), REQUEST_BUDGET);
        std::printf("%s,%zu,%zu,%zu,%zu,%zu,%zu,%.3f,%.3f,%.3f,%.3f,%.2f,%zu,%.3f,%.3f,%.3f,%zu\n", workload, room_count, producer_count, counts.accepted, counts.rejected, consumed, remaining, load_ms, wall_ms, cpu_ms, cpu_pct, consumed_per_second, gaps_ms.size(), p50_ms, p99_ms, max_gap_ms, no_progress_rooms);
        std::fflush(stdout);
    }

    void run_scheduler_benchmark() {
        std::puts("scheduler,scan_ms,idle_ms,requests_per_tick,workload,rooms,producers,accepted,rejected,consumed,remaining,load_ms,wall_ms,process_cpu_ms,process_cpu_pct,consumed_per_second,gap_samples,gap_p50_ms,gap_p99_ms,gap_max_ms,no_progress_rooms");
        constexpr std::array<std::size_t, 5> IDLE_ROOM_COUNTS{0, 1, 8, 32, ROOM_CAPACITY};
        for (const auto room_count : IDLE_ROOM_COUNTS)
            run_scheduler_case("no_requests", room_count, 0, false);
        for (const auto room_count : {std::size_t{1}, ROOM_CAPACITY}) {
            for (const auto producer_count : PRODUCER_COUNTS)
                run_scheduler_case("sustained", room_count, producer_count, false);
        }
        constexpr std::size_t HOT_ROOM_PRODUCERS = 4;
        run_scheduler_case("same_worker_fairness", ROOM_CAPACITY, HOT_ROOM_PRODUCERS, true);
    }

    // Model an I/O loop searching an immutable snapshot, never the main loop's directory.
    std::weak_ptr<olroom::RoomContext> lookup_room(const std::vector<olroom::RoomHandle>& snapshot, std::uint64_t room_id) noexcept {
        for (const auto& room : snapshot)
            if (room.room_id == room_id) return room.room;
        return {};
    }

    void run_case(std::size_t producer_count, bool cached, bool prefilled) {
        // Startup polling belongs to setup and is excluded from all measured submission intervals.
        const auto room_deadline = Clock::now() + START_TIMEOUT;
        const auto handle = register_room(room_deadline);
        const auto weak_room = handle.room;
        for (;;) {
            const auto room = weak_room.lock();
            if (room && room->get_state() == olroom::RoomContext::Phase::idle) break;
            require(Machine::is_available() && Clock::now() < room_deadline, "benchmark room did not become available");
            std::this_thread::sleep_for(1ms);
        }
        // The consumer remains active; prefilled describes setup, not permanent saturation.
        if (prefilled) {
            for (std::size_t index = 0; index < olroom::RoomContext::REQUEST_CAPACITY; ++index) {
                const auto room = weak_room.lock();
                require(room && Machine::is_available() && room->get_state() == olroom::RoomContext::Phase::idle && room->request_push(nullptr), "benchmark prefill failed");
            }
        }

        // Only the owner samples the directory. Producers outlive neither this sample nor its handles.
        const auto snapshot = Machine::get_room_list();
        require(snapshot && !lookup_room(*snapshot, handle.room_id).expired(), "benchmark room missing from directory");
        std::vector<ProducerResult> results(producer_count);
        for (auto& result : results)
            result.samples.resize(SAMPLE_COUNT);
        std::atomic<std::size_t> ready{0};
        std::atomic<bool> start{false};
        std::vector<std::jthread> producers;
        producers.reserve(producer_count);
        for (std::size_t index = 0; index < producer_count; ++index) {
            producers.emplace_back([&, index, weak_room](std::stop_token token) {
                ready.fetch_add(1, std::memory_order_release);
                // Stop-aware startup keeps thread-creation failures safe during unwinding.
                while (!start.load(std::memory_order_acquire)) {
                    if (token.stop_requested()) return;
                    std::this_thread::yield();
                }
                auto submit = [&]() noexcept {
                    // Both modes include lock(), runtime/room checks, and strong-reference release.
                    // Its destructor runs before submit returns, within the sampled interval.
                    const auto room = cached ? weak_room.lock() : lookup_room(*snapshot, handle.room_id).lock();
                    return room && Machine::is_available() && room->get_state() == olroom::RoomContext::Phase::idle && room->request_push(nullptr);
                };
                std::size_t accepted = 0;
                std::size_t rejected = 0;
                std::size_t sample_index = 0;
                const auto began = Clock::now();
                for (std::size_t attempt = 0; attempt < ATTEMPTS_PER_PRODUCER; ++attempt) {
                    bool success;
                    if (attempt % SAMPLE_STRIDE == 0) {
                        const auto before = Clock::now();
                        success = submit();
                        results[index].samples[sample_index++] = std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now() - before).count();
                    } else {
                        success = submit();
                    }
                    if (success)
                        ++accepted;
                    else
                        ++rejected;
                }
                results[index].elapsed_ns = std::chrono::duration<double, std::nano>(Clock::now() - began).count();
                results[index].accepted = accepted;
                results[index].rejected = rejected;
            });
        }
        const auto ready_deadline = Clock::now() + START_TIMEOUT;
        while (ready.load(std::memory_order_acquire) != producer_count) {
            require(Clock::now() < ready_deadline, "benchmark producers did not start");
            std::this_thread::sleep_for(1ms);
        }
        const auto began = Clock::now();
        start.store(true, std::memory_order_release);
        for (auto& producer : producers)
            producer.join();
        const auto wall_ms = std::chrono::duration<double, std::milli>(Clock::now() - began).count();

        std::size_t accepted = 0;
        std::size_t rejected = 0;
        double thread_ns = 0;
        std::vector<long long> samples;
        samples.reserve(producer_count * SAMPLE_COUNT);
        for (const auto& result : results) {
            accepted += result.accepted;
            rejected += result.rejected;
            thread_ns += result.elapsed_ns;
            samples.insert(samples.end(), result.samples.begin(), result.samples.end());
        }
        require(accepted + rejected == producer_count * ATTEMPTS_PER_PRODUCER, "benchmark attempt count mismatch");
        std::sort(samples.begin(), samples.end());
        const auto mean_ns = thread_ns / static_cast<double>(accepted + rejected);
        const auto p50_ns = samples[samples.size() / 2];
        const auto p99_ns = samples[(samples.size() - 1) * 99 / 100];
        std::printf("%s,%lld,%lld,%zu,", SCHEDULER_MODEL, static_cast<long long>(Machine::SCAN_INTERVAL.count()), static_cast<long long>(Machine::MAX_MANAGEMENT_WAIT.count()), REQUEST_BUDGET);
        std::printf("%s,%s,%zu,%zu,%zu,%zu,%.3f,%.2f,%lld,%lld\n", prefilled ? "prefilled" : "initially_empty", cached ? "cached_weak_ptr" : "snapshot_lookup", producer_count, accepted + rejected, accepted, rejected, wall_ms, mean_ns, p50_ns, p99_ns);
        weak_room.lock()->request_close();
    }

} // namespace

int main(int argc, char** argv) {
    RuntimeCleanup cleanup;
    try {
        require(argc == 1 || (argc == 2 && std::string_view{argv[1]} == "--scheduler"), "usage: olroom_benchmark [--scheduler]");
        require(Machine::initialize(), "benchmark initialization failed");
        if (argc == 2) {
            run_scheduler_benchmark();
        } else {
            std::puts("scheduler,scan_ms,idle_ms,requests_per_tick,workload,mode,producers,attempts,accepted,rejected,wall_ms,mean_thread_ns_per_attempt,sampled_p50_ns,sampled_p99_ns");
            for (const bool prefilled : {true, false}) {
                for (const auto producer_count : PRODUCER_COUNTS) {
                    run_case(producer_count, false, prefilled);
                    run_case(producer_count, true, prefilled);
                }
            }
        }
        require(Machine::cleanup(), "benchmark cleanup failed");
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "FAIL: %s\n", error.what());
        return 1;
    }
}
