#!/usr/bin/env bash
set -euo pipefail

# Pass a CTest preset as the first argument, for example release-full to run the full suite.
preset="${1-release}"
if (( $# > 1 )) || [[ -z "$preset" ]]; then
    printf 'Usage: %s [test-preset]\n' "$0" >&2
    exit 2
fi

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd -- "$project_root"

if [[ ! -f build/release/cmake/CMakeCache.txt ]]; then
    printf 'Release build not found. Run src_backend/scripts/build-release.sh first.\n' >&2
    exit 1
fi

if ! command -v ctest >/dev/null 2>&1; then
    printf 'CTest 3.21+ is required. Install CMake and add it to PATH.\n' >&2
    exit 1
fi

ctest --preset "$preset"
