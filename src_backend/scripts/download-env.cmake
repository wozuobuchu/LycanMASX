cmake_minimum_required(VERSION 3.21)

get_filename_component(project_root "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
get_filename_component(dependencies_root "${project_root}/build/dependencies" ABSOLUTE)
set(vcpkg_root "${dependencies_root}/vcpkg")
if(NOT DEFINED BUILDTREES_ROOT)
    set(BUILDTREES_ROOT "${dependencies_root}/buildtrees")
endif()
file(MAKE_DIRECTORY "${dependencies_root}")
file(LOCK "${dependencies_root}/download.lock" GUARD PROCESS TIMEOUT 0)
find_package(Git REQUIRED)

function(run_checked)
    execute_process(COMMAND ${ARGV} RESULT_VARIABLE result)
    if(NOT result STREQUAL "0")
        message(FATAL_ERROR "Dependency setup failed (${result}): ${ARGV}")
    endif()
endfunction()

file(SHA256 "${project_root}/vcpkg.json" manifest_hash)

if(NOT TRIPLET)
    cmake_host_system_information(RESULT host_architecture QUERY OS_PLATFORM)
    if(host_architecture MATCHES "^(arm64|aarch64|ARM64)$")
        set(architecture arm64)
    elseif(host_architecture MATCHES "^(x86_64|AMD64|amd64)$")
        set(architecture x64)
    else()
        message(FATAL_ERROR "Unsupported architecture: ${host_architecture}. Pass a supported triplet explicitly.")
    endif()
    if(CMAKE_HOST_WIN32)
        set(TRIPLET "${architecture}-windows")
    elseif(CMAKE_HOST_APPLE)
        set(TRIPLET "${architecture}-osx")
    elseif(CMAKE_HOST_SYSTEM_NAME STREQUAL "Linux")
        set(TRIPLET "${architecture}-linux")
    else()
        message(FATAL_ERROR "Unsupported host: ${CMAKE_HOST_SYSTEM_NAME}")
    endif()
endif()
if(NOT TRIPLET MATCHES "^(x64|arm64)-(windows(-static)?|linux|osx)$")
    message(FATAL_ERROR "Unsupported triplet: ${TRIPLET}. Use x64/arm64 with windows, windows-static, linux or osx; Windows builds use MSVC.")
endif()

set(vcpkg_repository "https://github.com/microsoft/vcpkg.git")
if(NOT EXISTS "${vcpkg_root}/.git")
    run_checked("${GIT_EXECUTABLE}" init "${vcpkg_root}")
    run_checked("${GIT_EXECUTABLE}" -C "${vcpkg_root}" remote add origin "${vcpkg_repository}")
endif()

# Always contact the official registry when explicitly refreshing dependencies.
# FETCH_HEAD selects one consistent ports tree for this installation, not a persistent version pin.
message(STATUS "Refreshing vcpkg ports from the latest upstream HEAD")
run_checked("${GIT_EXECUTABLE}" -C "${vcpkg_root}" fetch --depth 1 --no-tags "${vcpkg_repository}" HEAD)
execute_process(COMMAND "${GIT_EXECUTABLE}" -C "${vcpkg_root}" rev-parse --verify "FETCH_HEAD^{commit}"
    RESULT_VARIABLE revision_result OUTPUT_VARIABLE latest_revision OUTPUT_STRIP_TRAILING_WHITESPACE)
if(NOT revision_result STREQUAL "0" OR NOT latest_revision MATCHES "^[0-9a-f]+$")
    message(FATAL_ERROR "Could not resolve the latest vcpkg revision.")
endif()

# Resolve HEAD once. The generated port and its binary cache key use this exact commit.
set(drogon_repository "https://github.com/drogonframework/drogon.git")
execute_process(COMMAND "${GIT_EXECUTABLE}" ls-remote --exit-code "${drogon_repository}" HEAD
    RESULT_VARIABLE drogon_result OUTPUT_VARIABLE drogon_head OUTPUT_STRIP_TRAILING_WHITESPACE)
if(NOT drogon_result STREQUAL "0" OR NOT drogon_head MATCHES "^([0-9a-f]+)[ \t]+HEAD$")
    message(FATAL_ERROR "Could not resolve HEAD of ${drogon_repository}.")
endif()
set(drogon_commit "${CMAKE_MATCH_1}")
string(LENGTH "${drogon_commit}" commit_length)
if(NOT commit_length EQUAL 40)
    message(FATAL_ERROR "Expected a full Drogon Git commit, got '${drogon_commit}'.")
endif()

# Invalidate the ready marker before changing the toolchain or installed packages.
# A failed refresh must never advertise a partially updated environment as ready.
file(REMOVE "${dependencies_root}/environment.json")
execute_process(COMMAND "${GIT_EXECUTABLE}" -C "${vcpkg_root}" rev-parse --verify HEAD
    OUTPUT_VARIABLE current_revision OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
if(NOT current_revision STREQUAL latest_revision)
    # A depth-one fetch disconnects the previous checkout. Retain one recovery point.
    if(current_revision)
        run_checked("${GIT_EXECUTABLE}" -C "${vcpkg_root}" update-ref refs/lycanmasx/previous "${current_revision}")
    endif()
    run_checked("${GIT_EXECUTABLE}" -C "${vcpkg_root}" checkout --detach "${latest_revision}")
endif()
message(STATUS "Using current vcpkg ports at ${latest_revision}")

set(ENV{VCPKG_ROOT} "${vcpkg_root}")
set(ENV{VCPKG_DOWNLOADS} "${dependencies_root}/downloads")
set(ENV{VCPKG_REGISTRIES_CACHE} "${dependencies_root}/registries")
set(ENV{VCPKG_DISABLE_METRICS} "1")
file(MAKE_DIRECTORY "${dependencies_root}/downloads" "${dependencies_root}/binary-cache" "${dependencies_root}/registries")
if(NOT DEFINED ENV{VCPKG_BINARY_SOURCES})
    # Read existing user caches, but write new archives only beneath build/.
    if(CMAKE_HOST_WIN32)
        set(user_cache "$ENV{LOCALAPPDATA}/vcpkg/archives")
    elseif(DEFINED ENV{XDG_CACHE_HOME})
        set(user_cache "$ENV{XDG_CACHE_HOME}/vcpkg/archives")
    else()
        set(user_cache "$ENV{HOME}/.cache/vcpkg/archives")
    endif()
    set(ENV{VCPKG_BINARY_SOURCES} "clear")
    if(IS_DIRECTORY "${user_cache}")
        set(ENV{VCPKG_BINARY_SOURCES} "$ENV{VCPKG_BINARY_SOURCES};files,${user_cache},read")
    endif()
    set(ENV{VCPKG_BINARY_SOURCES} "$ENV{VCPKG_BINARY_SOURCES};files,${dependencies_root}/binary-cache,readwrite")
endif()

if(CMAKE_HOST_WIN32)
    # MSVC can fail with D8050 when vcpkg builds use the inherited Windows temp directory.
    set(install_temp "${dependencies_root}/tmp")
    file(MAKE_DIRECTORY "${install_temp}")
    cmake_path(NATIVE_PATH install_temp native_temp)
    set(ENV{TEMP} "${native_temp}")
    set(ENV{TMP} "${native_temp}")

    set(vcpkg_executable "${vcpkg_root}/vcpkg.exe")
    run_checked(cmd /d /c call "${vcpkg_root}/bootstrap-vcpkg.bat" -disableMetrics)
else()
    set(vcpkg_executable "${vcpkg_root}/vcpkg")
    run_checked(sh "${vcpkg_root}/bootstrap-vcpkg.sh" -disableMetrics)
endif()

include("${project_root}/cmake/drogon-overlay.cmake")
set(drogon_port "${dependencies_root}/drogon-ports/${latest_revision}/drogon")
prepare_drogon_overlay("${vcpkg_root}/ports/drogon" "${drogon_port}" "${drogon_repository}" "${drogon_commit}")

# Only report a package if vcpkg generated a failure report during this install.
set(install_report "${dependencies_root}/installed/vcpkg/issue_body.md")
file(REMOVE "${install_report}")
message(STATUS "Installing manifest dependencies for ${TRIPLET} with Drogon at ${drogon_commit}")
execute_process(COMMAND "${vcpkg_executable}" install "--triplet=${TRIPLET}"
    "--overlay-ports=${drogon_port}"
    "--x-manifest-root=${project_root}"
    "--x-install-root=${dependencies_root}/installed"
    "--x-buildtrees-root=${BUILDTREES_ROOT}"
    "--x-packages-root=${dependencies_root}/packages"
    RESULT_VARIABLE install_result)
if(NOT install_result STREQUAL "0")
    set(details "See the vcpkg output above and logs under\n  ${dependencies_root}/buildtrees/")
    if(EXISTS "${install_report}")
        file(STRINGS "${install_report}" failed_package REGEX "^Package: " LIMIT_COUNT 1 LIMIT_INPUT 1024)
        set(details "${failed_package}\nFailure report\n  ${install_report}")
    endif()
    message(FATAL_ERROR "vcpkg install failed (${install_result}) for ${TRIPLET}.\n${details}")
endif()

file(SHA256 "${project_root}/vcpkg.json" current_manifest_hash)
if(NOT manifest_hash STREQUAL current_manifest_hash)
    message(FATAL_ERROR "The manifest changed during installation. Run download-env again.")
endif()
file(WRITE "${dependencies_root}/environment.json.tmp"
    "{\n    \"triplet\": \"${TRIPLET}\",\n    \"manifestHash\": \"${manifest_hash}\",\n    \"formatVersion\": 3,\n    \"vcpkgCommit\": \"${latest_revision}\",\n    \"drogonCommit\": \"${drogon_commit}\"\n}\n")
file(RENAME "${dependencies_root}/environment.json.tmp" "${dependencies_root}/environment.json")
message(STATUS "Dependency environment is ready. Run build-release, then test-release separately.")
