#include "SYS/aop.hpp"
#include "SYS/aop_shared.hpp"

#include <atomic>
#include <cstdio>
#include <stdexcept>
#include <thread>
#include <type_traits>
#include <vector>

namespace {
    using Clock = std::chrono::steady_clock;
    using namespace std::chrono_literals;
    constexpr auto WAIT_LIMIT = 5s;

    struct State {
        int value = 0;
        bool ready = false;
    };
    using Box = aop::LockBoxShared<State>;
    using ReadGuard = aop::ReadLockGuard<State>;
    using WriteGuard = aop::WriteLockGuard<State>;
    static_assert(std::is_same_v<decltype(*std::declval<ReadGuard&>()), const State&>);
    static_assert(std::is_same_v<decltype(*std::declval<WriteGuard&>()), State&>);
    static_assert(!std::is_copy_constructible_v<Box> && !std::is_move_constructible_v<Box>);
    static_assert(!std::is_copy_constructible_v<ReadGuard> && std::is_nothrow_move_constructible_v<ReadGuard>);
    static_assert(!std::is_copy_constructible_v<WriteGuard> && std::is_nothrow_move_constructible_v<WriteGuard>);

    void require(bool condition, const char* message) {
        if (!condition) throw std::runtime_error(message);
    }

    template <typename Predicate>
    bool wait_until(Predicate&& predicate) {
        const auto deadline = Clock::now() + WAIT_LIMIT;
        while (!predicate()) {
            if (Clock::now() >= deadline) return false;
            std::this_thread::yield();
        }
        return true;
    }

    template <typename Guard, typename Acquire, typename Probe>
    void probe_while_held(Acquire acquire, Probe probe) {
        std::atomic<bool> held{false};
        std::jthread owner([&](std::stop_token token) {
            // AOP: hold the test state while the other thread probes; no nested AOP/locks in this scope or its call chain.
            {
                Guard guard = acquire();
                held.store(true);
                while (!token.stop_requested())
                    std::this_thread::yield();
            }
        });
        require(wait_until([&] { return held.load(); }), "owner did not acquire the box");
        probe();
    }

    void verify_try_locks() {
        aop::LockBox<State> exclusive;
        auto try_exclusive = [&](bool expected) {
            // AOP: probe exclusive ownership; no nested AOP/locks in this scope or its call chain.
            {
                std::optional<aop::LockGuard<State>> guard = exclusive.try_lock();
                require(guard.has_value() == expected, "incorrect exclusive try_lock result");
                if (guard) (*guard)->ready = true;
            }
        };
        probe_while_held<aop::LockGuard<State>>([&] { return exclusive.acquire_lock(); }, [&] { try_exclusive(false); });
        try_exclusive(true);

        Box shared;
        auto try_read = [&](bool expected) {
            // AOP read: probe shared ownership; no nested AOP/locks in this scope or its call chain.
            {
                std::optional<ReadGuard> guard = std::as_const(shared).try_read_lock();
                require(guard.has_value() == expected, "incorrect shared try_read_lock result");
                if (guard) require((*guard)->ready, "read guard missed published value");
            }
        };
        auto try_write = [&](bool expected) {
            // AOP write: probe exclusive ownership and publish a value; no nested AOP/locks in this scope or its call chain.
            {
                std::optional<WriteGuard> guard = shared.try_write_lock();
                require(guard.has_value() == expected, "incorrect shared try_write_lock result");
                if (guard) (*guard)->ready = true;
            }
        };
        try_write(true);
        probe_while_held<ReadGuard>([&] { return shared.acquire_read_lock(); }, [&] {
            try_read(true);
            try_write(false); });
        probe_while_held<WriteGuard>([&] { return shared.acquire_write_lock(); }, [&] {
            try_read(false);
            try_write(false); });
        try_read(true);
        try_write(true);
    }

    void verify_concurrency() {
        Box box;
        constexpr int READERS = 2;
        constexpr int WRITERS = 2;
        constexpr int UPDATES = 256;
        std::atomic<int> readers_inside{0}, writers_inside{0}, writers_attempting{0}, updates_done{0};
        std::atomic<bool> release_readers{false}, violation{false};
        std::vector<std::jthread> readers, writers;
        for (int index = 0; index < READERS; ++index) {
            readers.emplace_back([&](std::stop_token token) {
                // AOP read: overlap readers behind a test gate; no nested AOP/locks in this scope or its call chain.
                {
                    ReadGuard guard = std::as_const(box).acquire_read_lock();
                    readers_inside.fetch_add(1);
                    while (!release_readers.load() && !token.stop_requested())
                        std::this_thread::yield();
                    if (guard->value != 0) violation.store(true);
                    readers_inside.fetch_sub(1);
                }
            });
        }
        require(wait_until([&]() { return readers_inside.load() == READERS; }), "shared readers could not overlap");
        for (int index = 0; index < WRITERS; ++index) {
            writers.emplace_back([&]() {
                writers_attempting.fetch_add(1);
                for (int update = 0; update < UPDATES; ++update) {
                    // AOP write: serialize updates and detect overlapping owners; no nested AOP/locks in this scope or its call chain.
                    {
                        WriteGuard guard = box.acquire_write_lock();
                        if (writers_inside.fetch_add(1) != 0 || readers_inside.load() != 0) violation.store(true);
                        ++guard->value;
                        std::this_thread::yield();
                        updates_done.fetch_add(1);
                        writers_inside.fetch_sub(1);
                    }
                }
            });
        }
        const bool attempted = wait_until([&]() { return writers_attempting.load() == WRITERS; });
        constexpr auto EXCLUSION_WINDOW = 20ms;
        std::this_thread::sleep_for(EXCLUSION_WINDOW);
        const bool excluded = updates_done.load() == 0;
        release_readers.store(true);
        for (auto& reader : readers)
            reader.join();
        for (auto& writer : writers)
            writer.join();
        require(attempted && excluded && !violation.load(), "read/write or write/write exclusion failed");
        // AOP read: verify all serialized updates are visible; no nested AOP/locks in this scope or its call chain.
        {
            ReadGuard guard = box.acquire_read_lock();
            require(guard->value == WRITERS * UPDATES, "serialized updates were lost");
        }
    }

    void verify_waiting() {
        Box box;
        std::condition_variable_any cv;
        std::atomic<bool> waiting{false}, observed{false};
        std::jthread waiter([&]() {
            // AOP write: wait using the current guard and observe publication; no nested AOP/locks in this scope or its call chain.
            {
                WriteGuard guard = box.acquire_write_lock();
                guard.wait(cv, [&]() { waiting.store(true); return guard->ready; });
                observed.store(guard->value == 42);
            }
        });
        const bool started = wait_until([&]() { return waiting.load(); });
        // AOP write: publish while the waiting guard has released its lock; no nested AOP/locks in this scope or its call chain.
        {
            WriteGuard guard = box.acquire_write_lock();
            guard->value = 42;
            guard->ready = true;
        }
        cv.notify_all();
        waiter.join();
        require(started && observed.load(), "wait failed to release, reacquire or observe publication");

        struct PredicateFailure {};
        bool threw = false;
        try {
            // AOP write: check timeout results and exceptional scope exit; no nested AOP/locks in this scope or its call chain.
            {
                WriteGuard guard = box.acquire_write_lock();
                require(guard.wait_for(cv, 0ms, [&]() { return guard->ready; }), "true predicate did not complete immediately");
                guard->ready = false;
                require(!guard.wait_for(cv, 0ms, [&]() { return guard->ready; }), "false predicate did not time out");
                require(!guard.wait_until(cv, Clock::now() + 1ms, [&]() { return guard->ready; }), "false predicate ignored its deadline");
                guard.wait(cv, []() -> bool { throw PredicateFailure{}; });
            }
        } catch (const PredicateFailure&) {
            threw = true;
        }
        require(threw, "predicate exception was swallowed");
        // AOP read: verify exceptional release and preserved state; no nested AOP/locks in this scope or its call chain.
        {
            ReadGuard guard = box.acquire_read_lock();
            require(guard->value == 42 && !guard->ready, "exception corrupted protected state");
        }
    }
} // namespace

int main() {
    try {
        verify_try_locks();
        verify_concurrency();
        verify_waiting();
        std::puts("PASS: shared lock box");
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "FAIL: %s\n", error.what());
        return 1;
    }
}
