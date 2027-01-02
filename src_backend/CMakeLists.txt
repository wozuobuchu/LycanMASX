cmake_minimum_required(VERSION 3.21)

project(LycanMASX LANGUAGES CXX)

if(NOT DEFINED CMAKE_RUNTIME_OUTPUT_DIRECTORY)
    set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
endif()

include(cmake/msvc-dependencies.cmake)

if(WIN32 AND NOT MSVC)
    message(FATAL_ERROR "This project uses MSVC on Windows. Start with a fresh build/release directory and run src_backend/scripts/build-release.ps1.")
endif()

find_package(Boost CONFIG REQUIRED COMPONENTS beast intrusive lockfree static_string uuid)
find_package(CURL CONFIG REQUIRED)
find_package(Drogon CONFIG REQUIRED)
find_package(OpenSSL REQUIRED COMPONENTS Crypto)
find_package(nlohmann_json CONFIG REQUIRED)
find_package(Threads REQUIRED)

add_library(lycanmasx_dependencies INTERFACE)
target_link_libraries(lycanmasx_dependencies INTERFACE
    Boost::headers
    Boost::intrusive
    Boost::lockfree
    Boost::static_string
    Threads::Threads
    CURL::libcurl
    Drogon::Drogon
    nlohmann_json::nlohmann_json
)

function(configure_project_target target)
    set_target_properties(${target} PROPERTIES
        CXX_STANDARD 20
        CXX_STANDARD_REQUIRED ON
        CXX_EXTENSIONS OFF
    )
    target_link_libraries(${target} PRIVATE lycanmasx_dependencies)
    if(WIN32)
        # Keep Windows macros from interfering with std::min/std::max in Boost headers.
        target_compile_definitions(${target} PRIVATE NOMINMAX)
    endif()
    if(MSVC)
        target_compile_options(${target} PRIVATE /W4 /permissive- /utf-8 /Zc:__cplusplus)
    elseif(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
        target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
    endif()
endfunction()

# The executable rule core compiles without room, network or third-party dependencies.
add_library(lycanmasx_game_logic STATIC
    src/GAME_LOGIC/rule_events.hpp
    src/GAME_LOGIC/views.hpp
    src/GAME_LOGIC/views.cpp
    src/GAME_LOGIC/game.hpp
    src/GAME_LOGIC/game.cpp
    src/GAME_LOGIC/chat.hpp
    src/GAME_LOGIC/chat.cpp
    src/GAME_LOGIC/rules/chat_rules.cpp
    src/GAME_LOGIC/game_types.hpp
    src/GAME_LOGIC/game_state.hpp
    src/GAME_LOGIC/game_template.hpp
    src/GAME_LOGIC/room_seats.hpp
    src/GAME_LOGIC/game_basics.hpp
    src/GAME_LOGIC/fixed_list.hpp
    src/GAME_LOGIC/enum_tables.hpp
    src/GAME_DEF/enum_key_index.hpp
    src/GAME_LOGIC/roles/role.hpp
    src/GAME_LOGIC/roles/role.cpp
    src/GAME_LOGIC/skills/skill.hpp
    src/GAME_LOGIC/skills/skill_types.hpp
    src/GAME_LOGIC/skills/skill_context.hpp
    src/GAME_LOGIC/skills/skill_context.cpp
    src/GAME_LOGIC/skills/skill_catalog.cpp
    src/GAME_LOGIC/rules/ownership.cpp
    src/GAME_LOGIC/templates/template_catalog.cpp
    src/GAME_LOGIC/rules/action_rules.hpp
    src/GAME_LOGIC/rules/action_rules.cpp
    src/GAME_LOGIC/rules/skill_options.cpp
    src/GAME_LOGIC/rules/skill_effects.cpp
    src/GAME_LOGIC/rules/day_decisions.cpp
    src/GAME_LOGIC/rules/skill_queue.cpp
    src/GAME_LOGIC/rules/actions.cpp
    src/GAME_LOGIC/rules/flow_step.hpp
    src/GAME_LOGIC/rules/turn_state.hpp
    src/GAME_LOGIC/rules/window_policy.cpp
    src/GAME_LOGIC/rules/flow.cpp
    src/GAME_LOGIC/rules/resolution.cpp
    src/GAME_LOGIC/rules/abilities.cpp
    src/GAME_LOGIC/rules/night.cpp
    src/GAME_LOGIC/rules/decisions.cpp
    src/GAME_LOGIC/rules/death_types.hpp
    src/GAME_LOGIC/rules/death_rules.hpp
    src/GAME_LOGIC/rules/death_rules.cpp
    src/GAME_LOGIC/rules/victory.hpp
    src/GAME_LOGIC/rules/victory.cpp
    src/GAME_LOGIC/rules/death_batch.hpp
    src/GAME_LOGIC/rules/death_effects.cpp
    src/GAME_LOGIC/rules/death_resolver.hpp
    src/GAME_LOGIC/rules/death_resolver.cpp
    src/GAME_LOGIC/rules/dawn.cpp
    src/GAME_LOGIC/rules/death_responses.cpp
    src/GAME_LOGIC/rules/departures.cpp
    src/GAME_LOGIC/rules/rule_definition.hpp
    src/GAME_LOGIC/rules/resolution_state.hpp
    src/GAME_LOGIC/templates/template_ids.hpp
    src/GAME_LOGIC/templates/template_catalog.hpp
)
include(cmake/skills.cmake)
set_target_properties(lycanmasx_game_logic PROPERTIES
    CXX_STANDARD 20
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
)
target_include_directories(lycanmasx_game_logic PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src")
target_compile_features(lycanmasx_game_logic PUBLIC cxx_std_20)
if(MSVC)
    target_compile_options(lycanmasx_game_logic PRIVATE /W4 /permissive- /utf-8 /Zc:__cplusplus)
elseif(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(lycanmasx_game_logic PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_library(lycanmasx_catalog OBJECT src/GAME_LOGIC/catalog.cpp)
target_link_libraries(lycanmasx_catalog PRIVATE lycanmasx_game_logic)
if(MSVC)
    target_compile_options(lycanmasx_catalog PRIVATE /utf-8 /permissive-)
endif()

add_library(lycanmasx_runtime STATIC
    src/SYS/process_exit.hpp
    src/SYS/process_exit.cpp
    src/GAME_NET/game_protocol.hpp
    src/GAME_NET/game_protocol.cpp
    src/GAME_NET/session_service.hpp
    src/GAME_DEF/wire.hpp
    src/GAME_NET/connection.cpp
    src/GAME_NET/connection.hpp
    src/GAME_NET/delivery_pump.cpp
    src/GAME_NET/endpoint.cpp
    src/GAME_NET/endpoint.hpp
    src/GAME_NET/game_socket.cpp
    src/GAME_NET/io_loop.hpp
    src/GAME_NET/lease.hpp
    src/GAME_NET/outbox.cpp
    src/GAME_NET/outbox.hpp
    src/GAME_NET/output.cpp
    src/GAME_NET/output.hpp
    src/GAME_NET/request_router.cpp
    src/GAME_NET/room_entry.cpp
    src/GAME_NET/room_entry.hpp
    src/GAME_NET/room_list.cpp
    src/GAME_NET/room_request.hpp
    src/GAME_NET/session_identity.cpp
    src/GAME_NET/session_policy.hpp
    src/GAME_NET/session_service.cpp
    src/GAME_NET/game_server.hpp
    src/GAME_NET/game_server.cpp
    src/GAME_NET/websocket_handshake.hpp
    src/GAME_NET/websocket_handshake.cpp
    src/GAME_RT/game_context.hpp
    src/GAME_SYNC/game_clock.cpp
    src/GAME_SYNC/game_clock.hpp
    src/GAME_SYNC/event_log.hpp
    src/GAME_SYNC/projection.cpp
    src/GAME_SYNC/projection.hpp
    src/GAME_SYNC/room_feed.hpp
    src/GAME_SYNC/publication.cpp
    src/GAME_DEF/choice_key.hpp
    src/GAME_SYNC/encoding.hpp
    src/GAME_SYNC/event_encoding.cpp
    src/GAME_SYNC/player_encoding.cpp
    src/GAME_SYNC/reader.hpp
    src/GAME_SYNC/frames.cpp
    src/GAME_SYNC/frames.hpp
    src/GAME_SYNC/room_feed.cpp
    src/GAME_SYNC/publication.hpp
    src/GAME_SYNC/room_snapshot.hpp
    src/GAME_SYNC/room_snapshot.cpp
    src/GAME_NET/sync_request.hpp
    src/GAME_NET/game_request.hpp
    src/GAME_NET/game_request.cpp
    src/GAME_NET/template_config.cpp
    src/GAME_NET/template_config.hpp
    src/GAME_RT/lobby.hpp
    src/GAME_RT/lobby.cpp
    src/GAME_RT/room_access.hpp
    src/GAME_RT/game_context.cpp
    src/GAME_RT/game_context_chat.cpp
    src/GAME_RT/olroom_model_roomcontext.cpp
    src/GAME_RT/olroom_model_roomcontext.hpp
    src/GAME_RT/olroom_model_gamethreadmachine.cpp
    src/GAME_RT/olroom_model_gamethreadmachine.hpp
    src/GAME_DEF/def_user.hpp
)
configure_project_target(lycanmasx_runtime)
target_link_libraries(lycanmasx_runtime PUBLIC lycanmasx_game_logic Boost::uuid OpenSSL::Crypto PRIVATE Boost::beast)
if(WIN32)
    target_compile_definitions(lycanmasx_runtime PRIVATE _WIN32_WINNT=0x0A00)
endif()

add_executable(LycanMASX
    src/main.cpp
    src/GAME_DEF/def_user.hpp
    src/GAME_RT/olroom.hpp
)
configure_project_target(LycanMASX)
target_link_libraries(LycanMASX PRIVATE lycanmasx_catalog lycanmasx_runtime)

# Export the actual compiled rules. A standalone frontend build uses the published protocol copy.
add_executable(export_catalog tools/export_catalog.cpp)
configure_project_target(export_catalog)
target_link_libraries(export_catalog PRIVATE lycanmasx_catalog lycanmasx_game_logic)
set(catalog_file "${CMAKE_CURRENT_BINARY_DIR}/game-catalog.json")
add_custom_command(OUTPUT "${catalog_file}"
    COMMAND export_catalog game-catalog.tmp
    COMMAND "${CMAKE_COMMAND}" -E rename game-catalog.tmp game-catalog.json
    DEPENDS export_catalog VERBATIM)
add_custom_target(game_catalog ALL DEPENDS "${catalog_file}")

include(CTest)
if(BUILD_TESTING)
    set(published_catalog "${CMAKE_CURRENT_SOURCE_DIR}/../docs/game-catalog.json")
    add_test(NAME game_published_catalog COMMAND "${CMAKE_COMMAND}" -E compare_files --ignore-eol
        "${catalog_file}" "${published_catalog}")
    add_test(NAME backend_include_graph COMMAND "${CMAKE_COMMAND}" -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/check_includes.cmake")
    add_executable(static_catalog_tests tests/static_catalog_tests.cpp)
    target_link_libraries(static_catalog_tests PRIVATE lycanmasx_catalog lycanmasx_game_logic)
    if(MSVC)
        target_compile_options(static_catalog_tests PRIVATE /utf-8 /permissive-)
    endif()
    add_test(NAME game_static_catalog COMMAND static_catalog_tests)

    add_library(test_catalog OBJECT tests/test_catalog.cpp tests/test_catalog.hpp)
    configure_project_target(test_catalog)
    add_executable(custom_template_tests tests/custom_template_tests.cpp)
    configure_project_target(custom_template_tests)
    target_link_libraries(custom_template_tests PRIVATE lycanmasx_runtime)
    add_test(NAME custom_role_matrix COMMAND custom_template_tests matrix)
    add_test(NAME custom_skill_interactions COMMAND custom_template_tests interactions)
    foreach(scenario IN ITEMS idol_substitute idol_duel idol_skill_window idol_departure)
        add_test(NAME game_settlement_${scenario} COMMAND custom_template_tests ${scenario})
    endforeach()
    add_test(NAME game_review_borrowed_selection_history COMMAND custom_template_tests borrowed_selection_history)
    set_tests_properties(game_review_borrowed_selection_history PROPERTIES LABELS pending_rule)
    add_executable(death_rule_tests tests/death_rule_tests.cpp)
    configure_project_target(death_rule_tests)
    target_link_libraries(death_rule_tests PRIVATE lycanmasx_runtime)
    add_test(NAME game_death_rules COMMAND death_rule_tests)

    add_executable(victory_tests tests/victory_tests.cpp)
    configure_project_target(victory_tests)
    target_link_libraries(victory_tests PRIVATE lycanmasx_game_logic)
    add_test(NAME game_victory_rules COMMAND victory_tests)

    add_executable(settlement_tests tests/settlement_tests.cpp)
    configure_project_target(settlement_tests)
    target_link_libraries(settlement_tests PRIVATE lycanmasx_runtime)
    add_test(NAME game_settlement_regressions COMMAND settlement_tests)
    add_executable(adversarial_settlement_tests tests/adversarial_settlement_tests.cpp)
    configure_project_target(adversarial_settlement_tests)
    target_link_libraries(adversarial_settlement_tests PRIVATE lycanmasx_runtime)
    foreach(scenario IN ITEMS last_words_departure collaboration_departure passive_first_night night_charm_immunity disabled_exile_immunity pufferfish_wolf_attack)
        add_test(NAME game_settlement_${scenario} COMMAND adversarial_settlement_tests ${scenario})
    endforeach()
    foreach(scenario IN ITEMS secret_body_departure personal_knife_after_weaken ineffective_duel abort_in_collaboration election_callback_order)
        add_test(NAME game_review_${scenario} COMMAND adversarial_settlement_tests ${scenario})
    endforeach()
    foreach(scenario IN ITEMS white_cat_exile_chain interrupted_speech_time patrol_without_wolves
            night_follow_before_departure secret_body_on_night_follow exiled_beauty_charmed_puffer)
        add_test(NAME game_review_${scenario} COMMAND adversarial_settlement_tests ${scenario})
        set_tests_properties(game_review_${scenario} PROPERTIES LABELS pending_rule)
    endforeach()
    add_test(NAME game_review_amplified_reflected_inspection COMMAND adversarial_settlement_tests amplified_reflected_inspection)
    add_executable(rule_audit_tests tests/rule_audit_tests.cpp)
    configure_project_target(rule_audit_tests)
    target_link_libraries(rule_audit_tests PRIVATE lycanmasx_runtime)
    foreach(scenario IN ITEMS merchant_inspection merchant_poison merchant_guard helper_reuse helper_chat alchemist_information witch_self_save standard_seer ineffective_explosion ineffective_prince_vote custom_collaboration consort_cooldown poison_refund apostle_reveal)
        add_test(NAME game_audit_${scenario} COMMAND rule_audit_tests ${scenario})
    endforeach()
    set_tests_properties(game_audit_consort_cooldown game_audit_poison_refund game_audit_apostle_reveal PROPERTIES LABELS pending_rule)
    add_executable(random_match_tests tests/random_match_tests.cpp)
    configure_project_target(random_match_tests)
    target_link_libraries(random_match_tests PRIVATE lycanmasx_runtime)
    foreach(group IN ITEMS templates actions disruptions)
        add_test(NAME random_match_${group} COMMAND random_match_tests ${group})
        set_tests_properties(random_match_${group} PROPERTIES TIMEOUT 60)
    endforeach()

    add_executable(game_logic_tests tests/game_logic_tests.cpp tests/allocation_failure.cpp)
    configure_project_target(game_logic_tests)
    target_link_libraries(game_logic_tests PRIVATE lycanmasx_runtime)
    add_test(NAME game_internal_validation COMMAND game_logic_tests)

    add_executable(sync_contract_tests tests/sync_contract_tests.cpp)
    configure_project_target(sync_contract_tests)
    target_link_libraries(sync_contract_tests PRIVATE lycanmasx_catalog lycanmasx_runtime)
    target_include_directories(sync_contract_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    add_test(NAME game_sync_contracts COMMAND sync_contract_tests)

    add_executable(game_session_tests tests/game_session_tests.cpp tests/allocation_failure.cpp)
    configure_project_target(game_session_tests)
    target_link_libraries(game_session_tests PRIVATE lycanmasx_runtime)
    target_include_directories(game_session_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    add_test(NAME game_session COMMAND game_session_tests)
    set_tests_properties(game_session PROPERTIES TIMEOUT 30)
    foreach(scenario IN ITEMS closing_restore repeat_takeover control_cleanup closed_takeover recovery_receipt receipt_failures settlement_close_race queued_window_time expiry zero_grace negative_grace authentication zero_authentication_timeout negative_authentication_timeout)
        add_test(NAME game_session_${scenario} COMMAND game_session_tests ${scenario})
        set_tests_properties(game_session_${scenario} PROPERTIES TIMEOUT 30)
    endforeach()

    add_executable(game_network_fixture tests/game_network_fixture.cpp)
    configure_project_target(game_network_fixture)
    target_link_libraries(game_network_fixture PRIVATE lycanmasx_runtime)
    target_include_directories(game_network_fixture PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    add_executable(game_network_tests tests/game_network_tests.cpp tests/network_process.cpp tests/network_process.hpp)
    configure_project_target(game_network_tests)
    target_link_libraries(game_network_tests PRIVATE lycanmasx_runtime)
    target_include_directories(game_network_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    if(WIN32)
        target_compile_definitions(game_network_tests PRIVATE _WIN32_WINNT=0x0A00)
        target_compile_definitions(game_network_fixture PRIVATE _WIN32_WINNT=0x0A00)
    endif()
    add_executable(websocket_match_tests tests/websocket_match_tests.cpp tests/websocket_client.hpp tests/network_process.cpp)
    configure_project_target(websocket_match_tests)
    target_link_libraries(websocket_match_tests PRIVATE lycanmasx_runtime)
    target_include_directories(websocket_match_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    if(WIN32)
        target_compile_definitions(websocket_match_tests PRIVATE _WIN32_WINNT=0x0A00)
    endif()
    # Discover presets from this build, even before publishing the new catalog.
    file(GENERATE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/websocket-targets-$<LOWER_CASE:$<CONFIG>>.cmake"
        CONTENT [=[
set(match_tests [==[$<TARGET_FILE:websocket_match_tests>]==])
set(network_fixture [==[$<TARGET_FILE:game_network_fixture>]==])
]=])
    configure_file(cmake/websocket-presets.cmake.in websocket-presets.cmake @ONLY)
    set_property(DIRECTORY APPEND PROPERTY TEST_INCLUDE_FILES "${CMAKE_CURRENT_BINARY_DIR}/websocket-presets.cmake")
    add_executable(long_history_fixture tests/game_network_fixture.cpp tests/long_history_template.cpp)
    configure_project_target(long_history_fixture)
    target_link_libraries(long_history_fixture PRIVATE lycanmasx_runtime)
    if(WIN32)
        target_compile_definitions(long_history_fixture PRIVATE _WIN32_WINNT=0x0A00)
    endif()
    add_test(NAME websocket_large_replay COMMAND websocket_match_tests $<TARGET_FILE:long_history_fixture> standard large_replay)
    set_tests_properties(websocket_large_replay PROPERTIES TIMEOUT 45)
    add_test(NAME websocket_sheriff_departure COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> standard sheriff_departure)
    add_test(NAME websocket_custom_template COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> standard custom)
    add_test(NAME websocket_awakening_privacy COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> moonlit_abyss awakening_privacy)
    set_tests_properties(websocket_awakening_privacy PROPERTIES TIMEOUT 60)
    add_test(NAME websocket_collaboration_windows COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> standard collaboration_windows)
    set_tests_properties(websocket_collaboration_windows PROPERTIES TIMEOUT 60)
    add_test(NAME websocket_eliminated_observer COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> six_player_open eliminated_observer)
    add_test(NAME websocket_guarded_clock COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> six_player_open guarded_clock)
    set_tests_properties(websocket_guarded_clock PROPERTIES TIMEOUT 30)
    add_test(NAME websocket_publication_scope COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> standard publication_scope)
    add_test(NAME game_network COMMAND game_network_tests $<TARGET_FILE:game_network_fixture>)
    set_tests_properties(game_network PROPERTIES TIMEOUT 45 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME game_network_handshake COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> handshake)
    set_tests_properties(game_network_handshake PROPERTIES TIMEOUT 20 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME game_network_watermark COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> watermark)
    set_tests_properties(game_network_watermark PROPERTIES TIMEOUT 20)
    add_test(NAME game_network_fragment_control COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> fragment_control)
    set_tests_properties(game_network_fragment_control PROPERTIES TIMEOUT 20)
    add_test(NAME game_network_outbox COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> outbox)
    set_tests_properties(game_network_outbox PROPERTIES TIMEOUT 30 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    foreach(scenario IN ITEMS logging_off logging_on)
        add_test(NAME game_network_${scenario} COMMAND game_network_fixture ${scenario})
        set_tests_properties(game_network_${scenario} PROPERTIES TIMEOUT 10 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    endforeach()
    add_test(NAME game_network_expiry COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> expiry)
    set_tests_properties(game_network_expiry PROPERTIES TIMEOUT 20 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME game_network_authentication COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> authentication)
    set_tests_properties(game_network_authentication PROPERTIES TIMEOUT 20 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME game_network_shutdown COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> shutdown)
    set_tests_properties(game_network_shutdown PROPERTIES TIMEOUT 45 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME game_network_shutdown_timeout COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> shutdown_timeout)
    set_tests_properties(game_network_shutdown_timeout PROPERTIES TIMEOUT 25 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    # The real 30-second shutdown_timeout_slow scenario is manual-only, not part of CTest.
    foreach(scenario IN ITEMS startup_failure zero_shutdown_timeout negative_shutdown_timeout)
        add_test(NAME game_network_${scenario} COMMAND game_network_tests $<TARGET_FILE:game_network_fixture> ${scenario})
        set_tests_properties(game_network_${scenario} PROPERTIES TIMEOUT 10 WORKING_DIRECTORY "${CMAKE_BINARY_DIR}")
    endforeach()

    add_executable(aop_shared_tests tests/aop_shared_tests.cpp src/SYS/aop_shared.hpp src/SYS/aop.hpp)
    configure_project_target(aop_shared_tests)
    target_include_directories(aop_shared_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    add_test(NAME aop_shared COMMAND aop_shared_tests)
    set_tests_properties(aop_shared PROPERTIES TIMEOUT 30)

    add_executable(olroom_tests tests/olroom_tests.cpp src/GAME_RT/olroom.hpp)
    configure_project_target(olroom_tests)
    target_link_libraries(olroom_tests PRIVATE lycanmasx_runtime)
    target_include_directories(olroom_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    foreach(scenario IN ITEMS lifecycle periodic concurrent handoff shutdown)
        add_test(NAME olroom_${scenario} COMMAND olroom_tests ${scenario})
        set_tests_properties(olroom_${scenario} PROPERTIES TIMEOUT 30)
    endforeach()

    foreach(part IN ITEMS day night wolf)
        add_executable(awakening_${part}_tests tests/awakening_${part}_tests.cpp)
        configure_project_target(awakening_${part}_tests)
        target_link_libraries(awakening_${part}_tests PRIVATE lycanmasx_runtime test_catalog)
        add_test(NAME game_awakening_${part} COMMAND awakening_${part}_tests)
    endforeach()

    foreach(target IN ITEMS game_logic_tests rule_audit_tests adversarial_settlement_tests death_rule_tests settlement_tests custom_template_tests)
        target_link_libraries(${target} PRIVATE test_catalog)
    endforeach()
    foreach(target IN ITEMS game_session_tests game_network_fixture game_network_tests websocket_match_tests olroom_tests random_match_tests victory_tests)
        target_link_libraries(${target} PRIVATE lycanmasx_catalog)
    endforeach()

    # Opt-in measurement only: never run benchmarks as part of the build or CTest.
    add_executable(olroom_benchmark tests/olroom_benchmark.cpp src/GAME_RT/olroom.hpp)
    configure_project_target(olroom_benchmark)
    target_link_libraries(olroom_benchmark PRIVATE lycanmasx_catalog lycanmasx_runtime)
    target_include_directories(olroom_benchmark PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
endif()
