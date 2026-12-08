cmake_minimum_required(VERSION 3.21)
project(SnowHaloNative LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_compile_definitions(UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX _WIN32_WINNT=0x0A00)
add_compile_options(/utf-8 /W4 /permissive-)

add_library(SnowHaloShell SHARED
    Shell/Shell.cpp
    Shell/ProcessHook.cpp
    Shell/ProxyBridge.cpp
    Shell/WebContentsHook.cpp
)
target_include_directories(SnowHaloShell PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(SnowHaloShell PRIVATE ws2_32 iphlpapi shell32 user32 ole32 advapi32 shlwapi)
add_custom_command(TARGET SnowHaloShell POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:SnowHaloShell>/resources/shell"
    COMMAND ${CMAKE_COMMAND} -E copy_directory "${CMAKE_CURRENT_SOURCE_DIR}/Shell/resources" "$<TARGET_FILE_DIR:SnowHaloShell>/resources/shell"
)

add_executable(SnowHaloLauncher WIN32
    Launcher/Main.cpp
    Launcher/Launch.cpp
    Launcher/Environment.cpp
)
target_include_directories(SnowHaloLauncher PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(SnowHaloLauncher PRIVATE user32 shell32 ole32 windowsapp shlwapi advapi32)

add_executable(update WIN32
    Updater/Main.cpp
)
target_link_libraries(update PRIVATE user32 shell32)
