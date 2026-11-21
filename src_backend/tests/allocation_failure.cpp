#include <cstdlib>
#include <new>
#include <optional>

namespace {
    thread_local std::optional<std::size_t> allocations_before_failure;
}

namespace allocation_test {
    void fail_after(std::size_t successful_allocations) noexcept { allocations_before_failure = successful_allocations; }
    void fail_next_allocation() noexcept { fail_after(0); }
    void disarm() noexcept { allocations_before_failure.reset(); }
}

// Keep the replacement pair in its own translation unit so GCC sees matching new/delete at test call sites.
void* operator new(std::size_t size) {
    if (allocations_before_failure) {
        if (*allocations_before_failure == 0) {
            allocation_test::disarm();
            throw std::bad_alloc();
        }
        --*allocations_before_failure;
    }
    if (auto* data = std::malloc(size ? size : 1)) return data;
    throw std::bad_alloc();
}
void operator delete(void* data) noexcept { std::free(data); }
void operator delete(void* data, std::size_t) noexcept { ::operator delete(data); }
