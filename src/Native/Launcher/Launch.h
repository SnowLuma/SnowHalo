#pragma once
#include <windows.h>
#include <string>

struct LaunchOptions {
    std::wstring executable;
    std::wstring workingDirectory;
    std::wstring dataDir;
    std::wstring configPath;
    bool unrestrictedSandbox = true;
};

DWORD LaunchClient(const LaunchOptions& options, DWORD& pid);
