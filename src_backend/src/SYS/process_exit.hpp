#pragma once

namespace sys {
    /** @brief Publish a lock-free stop request, including from a signal handler. @param exit_code Zero requests success; the first nonzero code takes precedence permanently. */
    void request_process_stop(int exit_code = 0) noexcept;
    /** @brief Observe the process stop request. @return True once any producer requests shutdown. */
    bool process_stop_requested() noexcept;
    /** @brief Read the requested exit status. @return First nonzero code if failure was requested, otherwise zero. */
    int process_exit_code() noexcept;
    /** @brief Install native termination handlers once, before starting workers and outside locks. @return False on registration failure, cached without retry. */
    bool install_process_stop_handlers() noexcept;
    /** @brief End the entire process without user-space cleanup after worker joins or an explicit shutdown failure/timeout. @param exit_code Native process exit status; POSIX preserves its low eight bits. */
    [[noreturn]] void force_exit_process(int exit_code) noexcept;
} // namespace sys

/** @brief Terminate the process without destructors or framework teardown; evaluates exit_code once. */
#define LYCANMASX_FORCE_EXIT(exit_code) ::sys::force_exit_process((exit_code))
