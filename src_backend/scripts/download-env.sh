#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

if (( $# > 1 )); then
    printf 'Usage: bash src_backend/scripts/download-env.sh [triplet]\n' >&2
    exit 1
fi

for tool in cmake ninja git; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Missing tool: %s. Install CMake 3.21+, Ninja and Git.\n' "$tool" >&2
        exit 1
    fi
done

# Minimal Perl installations can omit modules needed by OpenSSL's configure and build scripts.
# Check all of them before the shared installer downloads or changes the dependency environment.
perl_ready=1
if ! command -v perl >/dev/null 2>&1; then
    printf 'Missing tool: perl.\n' >&2
    perl_ready=0
else
    for module in IPC::Cmd FindBin Time::Piece; do
        if ! perl -M"$module" -e 1 >/dev/null 2>&1; then
            printf 'Perl module unavailable: %s (interpreter: %s).\n' "$module" "$(command -v perl)" >&2
            perl_ready=0
        fi
    done
fi

if (( ! perl_ready )); then
    printf '%s\n' \
        'OpenSSL requires Perl with IPC::Cmd, FindBin and Time::Piece.' \
        'On Fedora, install the missing prerequisites:' \
        '  sudo dnf install perl-IPC-Cmd perl-FindBin perl-Time-Piece' \
        'On other systems, install Perl and these modules using your system package manager.' \
        'For a custom Perl installation, ensure the modules are available to the interpreter on PATH.' \
        'Then rerun download-env.sh.' >&2
    exit 1
fi

# The shared installer refreshes upstream ports and installs only the manifest's selected dependencies.
cmake "-DTRIPLET=${1:-}" -P "$project_root/scripts/download-env.cmake"
