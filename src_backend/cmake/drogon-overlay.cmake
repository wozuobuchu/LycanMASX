# Generate a port from this refresh's official recipe so its features and packaging stay in sync.
function(prepare_drogon_overlay official_port overlay_port repository commit)
    file(COPY "${official_port}/" DESTINATION "${overlay_port}")
    file(READ "${official_port}/portfile.cmake" portfile)
    set(release_source [=[vcpkg_from_github\(
    OUT_SOURCE_PATH SOURCE_PATH
    REPO drogonframework/drogon
    REF "v\$\{VERSION\}"
    SHA512 [0-9a-fA-F]+
    HEAD_REF [a-zA-Z0-9_./-]+]=])
    set(git_source "vcpkg_from_git(\n    OUT_SOURCE_PATH SOURCE_PATH\n    URL \"${repository}\"\n    REF ${commit}")
    string(REGEX REPLACE "${release_source}" "${git_source}" overlay_recipe "${portfile}")
    if(overlay_recipe STREQUAL portfile)
        message(FATAL_ERROR "Cannot select Drogon commit ${commit}: the official port's source recipe changed.")
    endif()
    file(WRITE "${overlay_port}/portfile.cmake" "${overlay_recipe}")

    # Upstream changed the UUID conditional immediately before the port's PostgreSQL hunk.
    # Drop that unrelated context line while retaining the port's dependency lookup change.
    set(config_patch "0002-drogon-config.patch")
    if(EXISTS "${official_port}/${config_patch}")
        file(READ "${official_port}/${config_patch}" patch)
        set(old_context [=[@@ -19,7 +19,7 @@ find_dependency(UUID REQUIRED)
 endif(NOT ${CMAKE_SYSTEM_NAME} STREQUAL "FreeBSD" AND NOT ${CMAKE_SYSTEM_NAME} STREQUAL "OpenBSD" AND NOT WIN32)
]=])
        string(REPLACE "${old_context}" "@@ -20,6 +20,6 @@\n" patch "${patch}")
        file(WRITE "${overlay_port}/${config_patch}" "${patch}")
    endif()
endfunction()
