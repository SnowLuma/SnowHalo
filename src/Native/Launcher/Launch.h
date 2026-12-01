#pragma once
#include <windows.h>
#include <string>

struct LaunchOptions {
    std::wstring executable;
    std::wstring workingDirectory;
    std::wstring dataDir;
    std::wstring configPath;
    bool unrestrictedSandbox = true;
    bool overlayEnabled = true;
    std::wstring overlayPosition = L"top-right";
    std::wstring accountEmail;
    std::wstring extraArgs;
};

DWORD LaunchClient(const LaunchOptions& options, DWORD& pid);
