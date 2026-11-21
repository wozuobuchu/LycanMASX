#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd -- "$project_root"

for tool in cmake ninja; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Missing tool: %s. Install CMake 3.21+ and Ninja, and add them to PATH.\n' "$tool" >&2
        exit 1
    fi
done

cmake --preset release
cmake --build --preset release --parallel
