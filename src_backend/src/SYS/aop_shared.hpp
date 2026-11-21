#pragma once

#ifndef AOP_SHARED_HPP_
#define AOP_SHARED_HPP_

#include <chrono>
#include <concepts>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <utility>

namespace aop {

    /**
     * @brief Protect one object with shared readers and an exclusive writer.
     * The box must outlive every guard. Acquire guards in independent scopes, never
     * under another AOP/lock, including through callbacks or object destruction.
     * References into the object must not escape a guard's lifetime. Shared access
     * is shallow const: pointees and mutable members require their own synchronization.
     * Reader/writer fairness and bounded acquisition latency are not guaranteed.
     */
    template <typename T>
    class LockBoxShared {
    public:
        /** @brief Own shared access; only const access to the protected object is exposed. */
        class ReadLockProxy {
        public:
            ReadLockProxy(const ReadLockProxy&) = delete;
            ReadLockProxy& operator=(const ReadLockProxy&) = delete;

            /**
             * @brief Transfer shared ownership within the current guard scope.
             * @param other Guard to leave empty; an empty guard must not be dereferenced.
             */
            ReadLockProxy(ReadLockProxy&& other) noexcept : lock_(std::move(other.lock_)), obj_(std::exchange(other.obj_, nullptr)) {}

            /**
             * @brief Release current ownership and transfer shared ownership within the current scope.
             * @param other Guard to leave empty, unless assigning to itself.
             * @return This guard.
             */
            ReadLockProxy& operator=(ReadLockProxy&& other) noexcept {
                if (this != &other) {
                    lock_ = std::move(other.lock_);
                    obj_ = std::exchange(other.obj_, nullptr);
                }
                return *this;
            }

            /**
             * @brief Access the protected object without modifying it.
             * @return A const pointer valid while this guard owns the lock, or nullptr if empty.
             */
            const T* operator->() const noexcept { return obj_; }

            /**
             * @brief Access the protected object through a nonempty guard.
             * @return A const reference valid while this guard owns the lock.
             */
            const T& operator*() const noexcept { return *obj_; }

        private:
            friend class LockBoxShared;

            ReadLockProxy(const LockBoxShared& box, std::shared_lock<std::shared_mutex>&& lock) noexcept : lock_(std::move(lock)), obj_(std::addressof(box.obj_)) {}

            std::shared_lock<std::shared_mutex> lock_;
            const T* obj_ = nullptr;
        };

        /**
         * @brief Own exclusive access and optionally wait using that same lock.
         * Wait predicates execute with the lock held and must not acquire other locks.
         */
        class WriteLockProxy {
        public:
            WriteLockProxy(const WriteLockProxy&) = delete;
            WriteLockProxy& operator=(const WriteLockProxy&) = delete;

            /**
             * @brief Transfer exclusive ownership within the current guard scope.
             * @param other Guard to leave empty; an empty guard must not be dereferenced.
             */
            WriteLockProxy(WriteLockProxy&& other) noexcept : lock_(std::move(other.lock_)), obj_(std::exchange(other.obj_, nullptr)) {}

            /**
             * @brief Release current ownership and transfer exclusive ownership within the current scope.
             * @param other Guard to leave empty, unless assigning to itself.
             * @return This guard.
             */
            WriteLockProxy& operator=(WriteLockProxy&& other) noexcept {
                if (this != &other) {
                    lock_ = std::move(other.lock_);
                    obj_ = std::exchange(other.obj_, nullptr);
                }
                return *this;
            }

            /**
             * @brief Access the protected object for modification.
             * @return A pointer valid while this guard owns the lock, or nullptr if empty.
             */
            T* operator->() noexcept { return obj_; }

            /**
             * @brief Access the protected object through a nonempty guard for modification.
             * @return A reference valid while this guard owns the lock.
             */
            T& operator*() noexcept { return *obj_; }

            /**
             * @brief Read the protected object through a const guard.
             * @return A const pointer valid while this guard owns the lock, or nullptr if empty.
             */
            const T* operator->() const noexcept { return obj_; }

            /**
             * @brief Read the protected object through a nonempty const guard.
             * @return A const reference valid while this guard owns the lock.
             */
            const T& operator*() const noexcept { return *obj_; }

            /**
             * @brief Wait until a predicate holds, releasing and reacquiring this exclusive lock.
             * Does nothing for an empty guard. Lock and predicate errors propagate to the caller.
             * @param cv Condition variable notified when the predicate may have changed.
             * @param predicate Condition checked under this guard; must not acquire another lock.
             */
            template <typename Predicate>
            void wait(std::condition_variable_any& cv, Predicate&& predicate) {
                if (!lock_.owns_lock()) return;
                cv.wait(lock_, std::forward<Predicate>(predicate));
            }

            /**
             * @brief Wait for a predicate with a relative timeout using this exclusive lock.
             * Lock and predicate errors propagate to the caller.
             * @param cv Condition variable notified when the predicate may have changed.
             * @param timeout Maximum waiting duration before reacquiring the lock and checking again.
             * @param predicate Condition checked under this guard; must not acquire another lock.
             * @return The final predicate result, or false for an empty guard.
             */
            template <typename Rep, typename Period, typename Predicate>
            bool wait_for(std::condition_variable_any& cv, const std::chrono::duration<Rep, Period>& timeout, Predicate&& predicate) {
                if (!lock_.owns_lock()) return false;
                return cv.wait_for(lock_, timeout, std::forward<Predicate>(predicate));
            }

            /**
             * @brief Wait for a predicate until a deadline using this exclusive lock.
             * Lock and predicate errors propagate to the caller.
             * @param cv Condition variable notified when the predicate may have changed.
             * @param timeout_time Deadline for waiting before reacquiring the lock and checking again.
             * @param predicate Condition checked under this guard; must not acquire another lock.
             * @return The final predicate result, or false for an empty guard.
             */
            template <typename Clock, typename Duration, typename Predicate>
            bool wait_until(std::condition_variable_any& cv, const std::chrono::time_point<Clock, Duration>& timeout_time, Predicate&& predicate) {
                if (!lock_.owns_lock()) return false;
                return cv.wait_until(lock_, timeout_time, std::forward<Predicate>(predicate));
            }

        private:
            friend class LockBoxShared;

            WriteLockProxy(LockBoxShared& box, std::unique_lock<std::shared_mutex>&& lock) noexcept : lock_(std::move(lock)), obj_(std::addressof(box.obj_)) {}

            std::unique_lock<std::shared_mutex> lock_;
            T* obj_ = nullptr;
        };

        /** @brief Default-construct the protected object. */
        LockBoxShared() = default;

        /**
         * @brief Construct the protected object in place; construction errors propagate to the caller.
         * @param args Arguments forwarded to the protected object's constructor.
         */
        template <typename... Args>
            requires(sizeof...(Args) > 0 && std::constructible_from<T, Args...>)
        explicit LockBoxShared(Args&&... args) : obj_(std::forward<Args>(args)...) {}

        LockBoxShared(const LockBoxShared&) = delete;
        LockBoxShared(LockBoxShared&&) = delete;
        LockBoxShared& operator=(const LockBoxShared&) = delete;
        LockBoxShared& operator=(LockBoxShared&&) = delete;

        /**
         * @brief Acquire shared access outside any other AOP/lock scope; locking errors propagate.
         * @return A guard exposing only const access, to be destroyed in the caller's guard scope.
         */
        [[nodiscard]] ReadLockProxy acquire_read_lock() const { return ReadLockProxy(*this, std::shared_lock{mtx_}); }

        /**
         * @brief Acquire exclusive access outside any other AOP/lock scope; locking errors propagate.
         * @return A guard permitting modification, to be destroyed in the caller's guard scope.
         */
        [[nodiscard]] WriteLockProxy acquire_write_lock() { return WriteLockProxy(*this, std::unique_lock{mtx_}); }

        /**
         * @brief Attempt shared access once, outside other lock scopes. Locking errors propagate.
         * @return An owning read guard on success, or nullopt if the attempt did not acquire the lock.
         */
        [[nodiscard]] std::optional<ReadLockProxy> try_read_lock() const {
            std::shared_lock lock(mtx_, std::try_to_lock);
            if (!lock.owns_lock()) return std::nullopt;
            return ReadLockProxy(*this, std::move(lock));
        }

        /**
         * @brief Attempt exclusive access once, outside other lock scopes. Locking errors propagate.
         * @return An owning write guard on success, or nullopt if the attempt did not acquire the lock.
         */
        [[nodiscard]] std::optional<WriteLockProxy> try_write_lock() {
            std::unique_lock lock(mtx_, std::try_to_lock);
            if (!lock.owns_lock()) return std::nullopt;
            return WriteLockProxy(*this, std::move(lock));
        }

    private:
        mutable std::shared_mutex mtx_;
        T obj_;
    };

    /** @brief Explicit guard type for shared, const access to a LockBoxShared object. */
    template <typename T>
    using ReadLockGuard = typename LockBoxShared<T>::ReadLockProxy;

    /** @brief Explicit guard type for exclusive, mutable access to a LockBoxShared object. */
    template <typename T>
    using WriteLockGuard = typename LockBoxShared<T>::WriteLockProxy;

} // namespace aop

#endif // AOP_SHARED_HPP_
