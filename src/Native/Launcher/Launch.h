#pragma once
#include <windows.h>
#include <string>

struct LaunchOptions {
    std::wstring executable;
    std::wstring workingDirectory;
    std::wstring dataDir;
    std::wstring configPath;
    bool unrestrictedSandbox = true;
    bool chineseLocalization = false;
    std::wstring proxyServer;
    std::wstring proxyBypassList;
};

DWORD LaunchClient(const LaunchOptions& options, DWORD& pid);
