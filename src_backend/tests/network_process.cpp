#include "network_process.hpp"

#include <array>
#include <cerrno>
#include <cstdio>
#include <stdexcept>
#include <thread>

#ifdef _WIN32
#include <Windows.h>
#else
#include <csignal>
#include <fcntl.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace network_test {
    namespace {
        using namespace std::chrono_literals;
        constexpr auto POLL_INTERVAL = 1ms;
        constexpr std::size_t READ_SIZE = 4096;
        constexpr std::string_view EVENT_PREFIX = "LYCAN_TEST ";
    } // namespace

    struct Process::Native {
#ifdef _WIN32
        HANDLE process = nullptr;
        HANDLE input = nullptr;
        HANDLE output = nullptr;
        HANDLE child_input = nullptr;
        HANDLE child_output = nullptr;
        ~Native() {
            if (process) {
                if (WaitForSingleObject(process, 0) == WAIT_TIMEOUT) TerminateProcess(process, 1);
                WaitForSingleObject(process, INFINITE);
            }
            for (const auto handle : {input, output, child_input, child_output, process})
                if (handle) CloseHandle(handle);
        }
#else
        pid_t pid = -1;
        int input = -1;
        int output = -1;
        int child_input = -1;
        int child_output = -1;
        ~Native() {
            if (pid > 0) {
                int status{};
                pid_t result;
                do {
                    result = waitpid(pid, &status, WNOHANG);
                } while (result < 0 && errno == EINTR);
                if (result == 0) {
                    kill(pid, SIGKILL);
                    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
                    }
                }
            }
            for (const int fd : {input, output, child_input, child_output})
                if (fd >= 0) close(fd);
        }
#endif
    };

    Process::Process(const std::filesystem::path& executable, const std::string& scenario) : native_(std::make_unique<Native>()) {
#ifdef _WIN32
        SECURITY_ATTRIBUTES security{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        if (!CreatePipe(&native_->child_input, &native_->input, &security, 0) || !CreatePipe(&native_->output, &native_->child_output, &security, 0)) throw std::runtime_error("fixture pipe creation failed");
        if (!SetHandleInformation(native_->input, HANDLE_FLAG_INHERIT, 0) || !SetHandleInformation(native_->output, HANDLE_FLAG_INHERIT, 0)) throw std::runtime_error("fixture pipe inheritance failed");
        STARTUPINFOW startup{};
        startup.cb = sizeof(startup);
        startup.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        startup.wShowWindow = SW_HIDE;
        startup.hStdInput = native_->child_input;
        startup.hStdOutput = native_->child_output;
        startup.hStdError = native_->child_output;
        PROCESS_INFORMATION info{};
        // Scenario is selected by the test, never interpreted by a shell.
        const std::wstring mode(scenario.begin(), scenario.end());
        auto command = L"\"" + executable.wstring() + L"\" " + mode;
        if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NEW_CONSOLE, nullptr, nullptr, &startup, &info)) throw std::runtime_error("fixture process creation failed");
        native_->process = info.hProcess;
        CloseHandle(info.hThread);
        CloseHandle(native_->child_input);
        CloseHandle(native_->child_output);
        native_->child_input = native_->child_output = nullptr;
#else
        // Convert a closed control pipe to a write error in the test parent.
        std::signal(SIGPIPE, SIG_IGN);
        int input_pipe[2];
        int output_pipe[2];
        if (pipe(input_pipe) != 0) throw std::runtime_error("fixture input pipe creation failed");
        native_->child_input = input_pipe[0];
        native_->input = input_pipe[1];
        if (pipe(output_pipe) != 0) throw std::runtime_error("fixture output pipe creation failed");
        native_->output = output_pipe[0];
        native_->child_output = output_pipe[1];
        for (const auto fd : {native_->input, native_->output, native_->child_input, native_->child_output})
            if (fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) throw std::runtime_error("fixture close-on-exec failed");
        if (fcntl(native_->output, F_SETFL, O_NONBLOCK) < 0) throw std::runtime_error("fixture nonblocking output failed");
        posix_spawn_file_actions_t actions;
        if (posix_spawn_file_actions_init(&actions) != 0) throw std::runtime_error("fixture spawn setup failed");
        const auto filename = executable.string();
        char* arguments[] = {const_cast<char*>(filename.c_str()), const_cast<char*>(scenario.c_str()), nullptr};
        int result = posix_spawn_file_actions_adddup2(&actions, native_->child_input, STDIN_FILENO);
        if (result == 0) result = posix_spawn_file_actions_adddup2(&actions, native_->child_output, STDOUT_FILENO);
        if (result == 0) result = posix_spawn_file_actions_adddup2(&actions, native_->child_output, STDERR_FILENO);
        if (result == 0) result = posix_spawn(&native_->pid, filename.c_str(), &actions, nullptr, arguments, environ);
        posix_spawn_file_actions_destroy(&actions);
        if (result != 0) throw std::runtime_error("fixture spawn failed: " + std::to_string(result));
        close(native_->child_input);
        close(native_->child_output);
        native_->child_input = native_->child_output = -1;
#endif
    }

    Process::~Process() = default;

    void Process::send(const nlohmann::json& command) {
        const auto data = command.dump() + '\n';
        std::size_t offset = 0;
        while (offset < data.size()) {
#ifdef _WIN32
            DWORD written{};
            if (!WriteFile(native_->input, data.data() + offset, static_cast<DWORD>(data.size() - offset), &written, nullptr) || written == 0) throw std::runtime_error("fixture command pipe closed");
#else
            const auto written = write(native_->input, data.data() + offset, data.size() - offset);
            if (written < 0 && errno == EINTR) continue;
            if (written <= 0) throw std::runtime_error("fixture command pipe closed");
#endif
            offset += static_cast<std::size_t>(written);
        }
    }

    bool Process::running() {
        if (exit_code_) return false;
#ifdef _WIN32
        const auto result = WaitForSingleObject(native_->process, 0);
        if (result == WAIT_TIMEOUT) return true;
        DWORD code{};
        if (result != WAIT_OBJECT_0 || !GetExitCodeProcess(native_->process, &code)) throw std::runtime_error("fixture process wait failed");
        exit_code_ = static_cast<int>(code);
#else
        int status{};
        const auto result = waitpid(native_->pid, &status, WNOHANG);
        if (result == 0 || (result < 0 && errno == EINTR)) return true;
        if (result < 0) throw std::runtime_error("fixture process wait failed");
        native_->pid = -1;
        exit_code_ = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
#endif
        return false;
    }

    bool Process::read_available() {
        std::array<char, READ_SIZE> bytes{};
#ifdef _WIN32
        DWORD available{};
        if (!PeekNamedPipe(native_->output, nullptr, 0, nullptr, &available, nullptr)) {
            if (GetLastError() == ERROR_BROKEN_PIPE) return false;
            throw std::runtime_error("fixture output query failed");
        }
        if (available == 0) return false;
        DWORD count{};
        if (!ReadFile(native_->output, bytes.data(), static_cast<DWORD>(bytes.size()), &count, nullptr)) throw std::runtime_error("fixture output read failed");
#else
        const auto count = read(native_->output, bytes.data(), bytes.size());
        if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) return false;
        if (count < 0) throw std::runtime_error("fixture output read failed");
#endif
        input_.append(bytes.data(), static_cast<std::size_t>(count));
        for (;;) {
            const auto newline = input_.find('\n');
            if (newline == std::string::npos) break;
            auto line = input_.substr(0, newline);
            input_.erase(0, newline + 1);
            if (line.starts_with(EVENT_PREFIX))
                events_.push_back(nlohmann::json::parse(line.substr(EVENT_PREFIX.size())));
            else if (!line.empty())
                std::fprintf(stderr, "fixture: %s\n", line.c_str());
        }
        return count > 0;
    }

    nlohmann::json Process::await_event(const std::string& name, std::chrono::milliseconds timeout) {
        const auto deadline = std::chrono::steady_clock::now() + timeout;
        do {
            read_available();
            for (auto it = events_.begin(); it != events_.end(); ++it) {
                if (it->value("event", "") == "error") throw std::runtime_error("fixture: " + it->value("message", "unknown error"));
                if (it->value("event", "") != name) continue;
                auto result = std::move(*it);
                events_.erase(it);
                return result;
            }
            std::this_thread::sleep_for(POLL_INTERVAL);
        } while (std::chrono::steady_clock::now() < deadline);
        throw std::runtime_error("fixture event timeout: " + name);
    }

    int Process::await_exit(std::chrono::milliseconds timeout) {
        const auto deadline = std::chrono::steady_clock::now() + timeout;
        do {
            read_available();
            if (!running()) {
                while (read_available()) {
                }
                return *exit_code_;
            }
            std::this_thread::sleep_for(POLL_INTERVAL);
        } while (std::chrono::steady_clock::now() < deadline);
        throw std::runtime_error("fixture process exit timeout");
    }

    bool Process::has_event(const std::string& name) const {
        for (const auto& event : events_)
            if (event.value("event", "") == name) return true;
        return false;
    }
} // namespace network_test
