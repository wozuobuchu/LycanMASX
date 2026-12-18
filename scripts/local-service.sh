#!/usr/bin/env bash
set -euo pipefail

action="$1"
project_root="$2"
case "$action" in run|stop) ;; *) echo 'Expected run or stop.' >&2; exit 2 ;; esac
cd -- "$project_root"
runtime="$project_root/build/run/unix"
record="$runtime/instance"
case "${project_root##*/}" in
    src_backend) port=28471; url="ws://127.0.0.1:$port/ws/game"; command=("$project_root/build/release/bin/LycanMASX") ;;
    src_frontend) port=5173; url="http://127.0.0.1:$port/"; command=(node "$project_root/scripts/dev-service.mjs") ;;
    *) exit 2 ;;
esac

umask 077
mkdir -p -- "$runtime"
exec 9>"$runtime/manager.lock"
# The shell holds the open file description. macOS supplies Perl's flock binding.
if command -v flock >/dev/null; then
    take_lock() { flock -n 9; }
else
    take_lock() { perl -MFcntl=:flock -e 'flock(STDIN, LOCK_EX | LOCK_NB) or exit 1' <&9; }
fi
if ! take_lock; then
    echo "Another run/stop operation holds $runtime/manager.lock" >&2
    exit 1
fi
trap 'exit 1' HUP INT TERM

# Both BSD and GNU ps expose start time and full command. Zombies have already exited.
identity() {
    local state
    state=$(LC_ALL=C ps -p "$1" -o stat=) || return 1
    [[ $state != *Z* ]] || return 1
    LC_ALL=C ps -ww -p "$1" -o lstart= -o command=
}
listening() { (: >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; }
responsive() { [[ ${project_root##*/} != src_frontend ]] || node "${command[1]}" --check; }

if [[ -f $record ]]; then
    { IFS= read -r service_pid; IFS= read -r saved_identity; } < "$record"
    if [[ $service_pid =~ ^[1-9][0-9]*$ && -n $saved_identity && $(identity "$service_pid") == "$saved_identity" ]]; then
        if [[ $action == run ]]; then
            if responsive; then
                echo "Already running: $url (PID $service_pid)"
                exit 0
            elif [[ $? != 20 ]]; then
                echo 'Frontend probe could not run. The existing service has been left running.' >&2
                exit 1
            fi
        fi
        if [[ $(identity "$service_pid") == "$saved_identity" ]]; then
            kill -TERM "$service_pid" || { [[ $(identity "$service_pid") != "$saved_identity" ]] || exit 1; }
        fi
        for ((attempt=0; attempt<350; attempt++)); do
            [[ $(identity "$service_pid") == "$saved_identity" ]] || break
            sleep 0.1
        done
        if [[ $(identity "$service_pid") == "$saved_identity" ]]; then
            echo "Service is still stopping. Check $runtime and retry." >&2
            exit 1
        fi
    fi
    rm -f -- "$record"
fi
if [[ $action == stop ]]; then echo "Stopped: $url"; exit 0; fi

if [[ ${project_root##*/} == src_backend ]]; then
    [[ -x ${command[0]} ]] || { echo 'Run scripts/build-release.sh first.' >&2; exit 1; }
else
    command -v node >/dev/null && [[ -f node_modules/vite/bin/vite.js ]] || { echo 'Install Node.js and run scripts/download-env.sh first.' >&2; exit 1; }
    for stream in stdout stderr; do
        if [[ -f $runtime/$stream.log ]]; then cp "$runtime/$stream.log" "$runtime/$stream.log.previous"; fi
    done
fi
if listening; then echo "Port $port is already in use by another instance." >&2; exit 1; fi
nohup "${command[@]}" 9>&- </dev/null >"$runtime/stdout.log" 2>"$runtime/stderr.log" &
service_pid=$!
# Until the PID and identity have been published, this shell owns startup cleanup.
trap 'kill -TERM %+ 2>/dev/null || true' EXIT
for ((attempt=0; attempt<150; attempt++)); do
    if ! kill -0 "$service_pid" 2>/dev/null; then break; fi
    if listening && saved_identity=$(identity "$service_pid"); then
        responsive || break
        printf '%s\n%s\n' "$service_pid" "$saved_identity" >"$record.tmp"
        mv -f -- "$record.tmp" "$record"
        trap - EXIT
        echo "Running: $url (PID $service_pid)"
        exit 0
    fi
    sleep 0.1
done
echo "Startup failed. See $runtime/stderr.log and $runtime/stdout.log." >&2
exit 1
