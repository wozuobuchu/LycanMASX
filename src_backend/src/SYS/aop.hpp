#pragma once

#ifndef AOP_HPP_
#define AOP_HPP_

#include <chrono>
#include <concepts>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <utility>

namespace aop {

    template <typename T>
    class LockBox {
    public:
        class LockProxy {
        public:
            LockProxy(const LockProxy&) = delete;
            LockProxy& operator=(const LockProxy&) = delete;

            LockProxy(LockProxy&& other) noexcept : lock_(std::move(other.lock_)), obj_(std::exchange(other.obj_, nullptr)) {}

            LockProxy& operator=(LockProxy&& other) noexcept {
                if (this != &other) {
                    lock_ = std::move(other.lock_);
                    obj_ = std::exchange(other.obj_, nullptr);
                }
                return *this;
            }

            T* operator->() noexcept { return obj_; }

            T& operator*() noexcept { return *obj_; }

            const T* operator->() const noexcept { return obj_; }

            const T& operator*() const noexcept { return *obj_; }

            template <typename Predicate>
            void wait(std::condition_variable& cv, Predicate&& predicate) {
                if (!lock_.owns_lock()) return;
                cv.wait(lock_, std::forward<Predicate>(predicate));
            }

            template <typename Rep, typename Period, typename Predicate>
            bool wait_for(std::condition_variable& cv, const std::chrono::duration<Rep, Period>& timeout, Predicate&& predicate) {
                if (!lock_.owns_lock()) return false;
                return cv.wait_for(lock_, timeout, std::forward<Predicate>(predicate));
            }

            template <typename Clock, typename Duration, typename Predicate>
            bool wait_until(std::condition_variable& cv, const std::chrono::time_point<Clock, Duration>& timeout_time, Predicate&& predicate) {
                if (!lock_.owns_lock()) return false;
                return cv.wait_until(lock_, timeout_time, std::forward<Predicate>(predicate));
            }

        private:
            friend class LockBox;

            LockProxy(LockBox& box, std::unique_lock<std::mutex>&& lock) noexcept : lock_(std::move(lock)), obj_(std::addressof(box.obj_)) {}

            std::unique_lock<std::mutex> lock_;
            T* obj_ = nullptr;
        };

        LockBox() = default;

        template <typename... Args> requires (sizeof...(Args) > 0 && std::constructible_from<T, Args...>)
        explicit LockBox(Args&&... args) : obj_(std::forward<Args>(args)...) {}

        LockBox(const LockBox&) = delete;
        LockBox(LockBox&&) = delete;
        LockBox& operator=(const LockBox&) = delete;
        LockBox& operator=(LockBox&&) = delete;

        [[nodiscard]] LockProxy acquire_lock() {
            return LockProxy(*this, std::unique_lock{mtx_});
        }

        /**
         * @brief Attempt exclusive access once, outside other lock scopes.
         * @return An owning guard on success, or nullopt if the attempt did not acquire the lock.
         */
        [[nodiscard]] std::optional<LockProxy> try_lock() {
            std::unique_lock lock(mtx_, std::try_to_lock);
            if (!lock.owns_lock()) return std::nullopt;
            return LockProxy(*this, std::move(lock));
        }

    private:
        std::mutex mtx_;
        T obj_;
    };

    template <typename T>
    using LockGuard = typename LockBox<T>::LockProxy;

} // namespace aop

#endif // !_AOP_HPP
