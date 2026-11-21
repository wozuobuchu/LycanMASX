if(MSVC AND CMAKE_GENERATOR MATCHES "Ninja")
    set(probe_directory "${CMAKE_BINARY_DIR}/CMakeFiles/msvc-dependencies")
    file(MAKE_DIRECTORY "${probe_directory}")
    file(WRITE "${probe_directory}/probe.hpp" "\n")
    file(WRITE "${probe_directory}/probe.cpp" "#include \"probe.hpp\"\n")
    execute_process(
        COMMAND "${CMAKE_CXX_COMPILER}" /nologo /showIncludes /Zs probe.cpp
        WORKING_DIRECTORY "${probe_directory}"
        RESULT_VARIABLE probe_result
        OUTPUT_FILE "${probe_directory}/includes.txt"
        ERROR_VARIABLE probe_error
    )
    if(NOT probe_result EQUAL 0)
        message(FATAL_ERROR "MSVC include-dependency probe failed: ${probe_error}")
    endif()

    # Before CMake 3.25, the generator copied the raw prefix into UTF-8 Ninja manifests.
    if(CMAKE_HOST_WIN32 AND CMAKE_VERSION VERSION_LESS 3.25)
        execute_process(COMMAND "${CMAKE_MAKE_PROGRAM}" -t wincodepage
            OUTPUT_VARIABLE probe_ninja_codepage ERROR_QUIET)
    endif()
    if(CMAKE_HOST_WIN32 AND NOT probe_ninja_codepage MATCHES "Build file encoding: UTF-8")
        # cl uses the console output code page, which may differ from the input code
        # page used by ENCODING AUTO. Give the generator a decoded CMake string.
        execute_process(
            COMMAND powershell.exe -NoProfile -NonInteractive -Command
                "[IO.File]::WriteAllText('includes.txt', [IO.File]::ReadAllText('includes.txt', [Console]::OutputEncoding))"
            WORKING_DIRECTORY "${probe_directory}"
            COMMAND_ERROR_IS_FATAL ANY
        )
    endif()
    file(READ "${probe_directory}/includes.txt" probe_output)
    string(REPLACE "\\" "/" probe_output "${probe_output}")
    if(probe_output MATCHES "(^|\n)([^\r\n]*: +)([A-Za-z]:/|//)")
        set(CMAKE_CXX_CL_SHOWINCLUDES_PREFIX "${CMAKE_MATCH_2}")
        set(CMAKE_CL_SHOWINCLUDES_PREFIX "${CMAKE_CXX_CL_SHOWINCLUDES_PREFIX}")
    else()
        message(FATAL_ERROR "Could not detect MSVC's include-dependency prefix.")
    endif()
endif()
