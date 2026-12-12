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
    src/GAME_LOGIC/game.hpp
    src/GAME_LOGIC/game.cpp
    src/GAME_LOGIC/chat.hpp
    src/GAME_LOGIC/chat.cpp
    src/GAME_LOGIC/game_types.hpp
    src/GAME_LOGIC/game_state.hpp
    src/GAME_LOGIC/game_template.hpp
    src/GAME_LOGIC/room_seats.hpp
    src/GAME_LOGIC/role_ids.hpp
    src/GAME_LOGIC/skill_ids.hpp
    src/GAME_LOGIC/roles/role_definition.hpp
    src/GAME_LOGIC/skills/skill_schedule.hpp
    src/GAME_LOGIC/skills/skill_definition.hpp
    src/GAME_LOGIC/skills/skill_registry.hpp
    src/GAME_LOGIC/skills/builtin_skill_effects.hpp
    src/GAME_LOGIC/skills/builtin_skill_rules.hpp
    src/GAME_LOGIC/skills/effects_persistent.cpp
    src/GAME_LOGIC/skills/effects_attack.cpp
    src/GAME_LOGIC/skills/effects_day.cpp
    src/GAME_LOGIC/skills/effects_information.cpp
    src/GAME_LOGIC/skills/skill_registry.cpp
    src/GAME_LOGIC/roles/role_definition.cpp
    src/GAME_LOGIC/templates/template_catalog.cpp
    src/GAME_LOGIC/rules/action_rules.hpp
    src/GAME_LOGIC/rules/action_rules.cpp
    src/GAME_LOGIC/rules/skill_options.cpp
    src/GAME_LOGIC/rules/skill_effects.cpp
    src/GAME_LOGIC/rules/skill_queue.cpp
    src/GAME_LOGIC/rules/actions.cpp
    src/GAME_LOGIC/rules/flow_step.hpp
    src/GAME_LOGIC/rules/turn_state.hpp
    src/GAME_LOGIC/rules/flow.cpp
    src/GAME_LOGIC/rules/resolution.cpp
    src/GAME_LOGIC/rules/abilities.cpp
    src/GAME_LOGIC/rules/night.cpp
    src/GAME_LOGIC/rules/decisions.cpp
    src/GAME_LOGIC/rules/death_batch.hpp
    src/GAME_LOGIC/rules/death_effects.cpp
    src/GAME_LOGIC/rules/rule_definition.hpp
    src/GAME_LOGIC/rules/resolution_state.hpp
    src/GAME_LOGIC/templates/template_ids.hpp
    src/GAME_LOGIC/templates/template_catalog.hpp
)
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

add_library(lycanmasx_runtime STATIC
    src/SYS/process_exit.hpp
    src/SYS/process_exit.cpp
    src/GAME_NET/game_protocol.hpp
    src/GAME_NET/game_protocol.cpp
    src/GAME_NET/session_service.hpp
    src/GAME_NET/session_service_impl.hpp
    src/GAME_NET/game_server.hpp
    src/GAME_NET/game_server.cpp
    src/GAME_NET/websocket_handshake.hpp
    src/GAME_NET/websocket_handshake.cpp
    src/GAME_LOGIC/game_context.hpp
    src/GAME_SYNC/game_clock.cpp
    src/GAME_SYNC/game_clock.hpp
    src/GAME_SYNC/event_log.hpp
    src/GAME_SYNC/rule_events.hpp
    src/GAME_SYNC/projection.cpp
    src/GAME_SYNC/projection.hpp
    src/GAME_SYNC/room_feed.hpp
    src/GAME_SYNC/publication.cpp
    src/GAME_LOGIC/templates/template_config.cpp
    src/GAME_LOGIC/game_context.cpp
    src/GAME_LOGIC/game_context_chat.cpp
    src/GAME_RT/olroom_model_roomcontext.cpp
    src/GAME_RT/olroom_model_roomcontext.hpp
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
target_link_libraries(LycanMASX PRIVATE lycanmasx_runtime)

include(CTest)
if(BUILD_TESTING)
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
            night_follow_before_departure secret_body_on_night_follow)
        add_test(NAME game_review_${scenario} COMMAND adversarial_settlement_tests ${scenario})
        set_tests_properties(game_review_${scenario} PROPERTIES LABELS pending_rule)
    endforeach()
    add_test(NAME game_review_amplified_reflected_inspection COMMAND adversarial_settlement_tests amplified_reflected_inspection)
    add_executable(rule_audit_tests tests/rule_audit_tests.cpp)
    configure_project_target(rule_audit_tests)
    target_link_libraries(rule_audit_tests PRIVATE lycanmasx_runtime)
    foreach(scenario IN ITEMS merchant_inspection merchant_poison merchant_guard helper_reuse helper_chat alchemist_information standard_seer ineffective_explosion ineffective_prince_vote custom_collaboration consort_cooldown poison_refund apostle_reveal)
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

    add_executable(game_session_tests tests/game_session_tests.cpp tests/allocation_failure.cpp)
    configure_project_target(game_session_tests)
    target_link_libraries(game_session_tests PRIVATE lycanmasx_runtime)
    target_include_directories(game_session_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    add_test(NAME game_session COMMAND game_session_tests)
    set_tests_properties(game_session PROPERTIES TIMEOUT 30)
    foreach(scenario IN ITEMS settlement_close_race queued_window_time expiry zero_grace negative_grace authentication zero_authentication_timeout negative_authentication_timeout)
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
    foreach(family IN ITEMS standard wolf_king_guard white_wolf_king_guard wolf_king_dream_weaver wolf_beauty_knight gargoyle_gravekeeper dark_knight red_moon_demon_hunter nightmare pure_white_night eternal_order mist_raven time_wave chasing_sunlight magician miracle_merchant lonely_maiden mirror_mystery awakening_night scent_fate awakened_wolf_king awakened_witch night_stars animal_dream cloud_investigation salon_night six_player_open awakened_lonely_maiden cursed_fox_crow ten_knight_white_wolf_king ten_miracle_merchant twelve_awakened_lonely_maiden)
        add_test(NAME websocket_match_${family} COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> ${family})
        set_tests_properties(websocket_match_${family} PROPERTIES TIMEOUT 240)
        if(NOT family MATCHES "^(standard|six_player_open|animal_dream|cloud_investigation)$")
            set_tests_properties(websocket_match_${family} PROPERTIES LABELS extended_websocket)
        endif()
    endforeach()
    add_library(long_history_catalog OBJECT src/GAME_LOGIC/templates/template_catalog.cpp)
    configure_project_target(long_history_catalog)
    target_compile_definitions(long_history_catalog PRIVATE make_definition=make_builtin_definition)
    add_executable(long_history_fixture tests/game_network_fixture.cpp tests/long_history_template.cpp)
    configure_project_target(long_history_fixture)
    target_link_libraries(long_history_fixture PRIVATE long_history_catalog lycanmasx_runtime)
    if(WIN32)
        target_compile_definitions(long_history_fixture PRIVATE _WIN32_WINNT=0x0A00)
    endif()
    add_test(NAME websocket_large_replay COMMAND websocket_match_tests $<TARGET_FILE:long_history_fixture> large_replay)
    set_tests_properties(websocket_large_replay PROPERTIES TIMEOUT 45)
    add_test(NAME websocket_sheriff_departure COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> sheriff_departure)
    add_test(NAME websocket_custom_template COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> custom)
    add_test(NAME websocket_collaboration_windows COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> collaboration_windows)
    set_tests_properties(websocket_collaboration_windows PROPERTIES TIMEOUT 60)
    add_test(NAME websocket_eliminated_observer COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> eliminated_observer)
    add_test(NAME websocket_publication_scope COMMAND websocket_match_tests $<TARGET_FILE:game_network_fixture> publication_scope)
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
    foreach(scenario IN ITEMS lifecycle periodic concurrent shutdown)
        add_test(NAME olroom_${scenario} COMMAND olroom_tests ${scenario})
        set_tests_properties(olroom_${scenario} PROPERTIES TIMEOUT 30)
    endforeach()

    # Opt-in measurement only: never run benchmarks as part of the build or CTest.
    add_executable(olroom_benchmark tests/olroom_benchmark.cpp src/GAME_RT/olroom.hpp)
    configure_project_target(olroom_benchmark)
    target_link_libraries(olroom_benchmark PRIVATE lycanmasx_runtime)
    target_include_directories(olroom_benchmark PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
endif()
