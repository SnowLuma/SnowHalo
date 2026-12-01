#include "ProcessHook.h"
#include "HookEngine.h"
#include "ProxyBridge.h"
#include <algorithm>
#include <cstring>
#include <string>
#include <vector>

namespace SnowHalo::ProcessHook {
namespace {
ProxyConfig g_config;
std::wstring g_selfDllPath;
bool g_isLanguageServer = false;

BOOL(WINAPI* g_origCreateProcessW)(LPCWSTR, LPWSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCWSTR, LPSTARTUPINFOW, LPPROCESS_INFORMATION) = nullptr;

std::string ExtractExeNameLower(const std::wstring& app, const std::wstring& cmd) {
    std::wstring target = app;
    if (target.empty() && !cmd.empty()) {
        size_t i = 0;
        while (i < cmd.size() && (cmd[i] == L' ' || cmd[i] == L'\t')) ++i;
        if (i < cmd.size() && cmd[i] == L'"') {
            size_t end = cmd.find(L'"', i + 1);
            target = end == std::wstring::npos ? cmd.substr(i + 1) : cmd.substr(i + 1, end - i - 1);
        } else {
            size_t end = cmd.find_first_of(L" \t", i);
            target = end == std::wstring::npos ? cmd.substr(i) : cmd.substr(i, end - i);
        }
    }
    auto slash = target.find_last_of(L"\\/");
    if (slash != std::wstring::npos) target = target.substr(slash + 1);
    return ToLowerAscii(WideToUtf8(target));
}

bool IsLanguageServerExe(const std::string& exeLower) {
    return exeLower.rfind("language_server", 0) == 0;
}

bool ShouldInjectChild(const std::string& exeLower) {
    return !g_isLanguageServer && IsLanguageServerExe(exeLower);
}

constexpr wchar_t kIsolatedMarkerKey[] = L"SNOWHALO_LS_ISOLATED_PROXY";

bool IsIsolatedProxyVarName(const std::wstring& entry) {
    auto eq = entry.find(L'=');
    if (eq == std::wstring::npos || eq == 0) return false;
    std::wstring key = entry.substr(0, eq);
    return _wcsicmp(key.c_str(), L"HTTP_PROXY") == 0 ||
           _wcsicmp(key.c_str(), L"HTTPS_PROXY") == 0 ||
           _wcsicmp(key.c_str(), L"ALL_PROXY") == 0 ||
           _wcsicmp(key.c_str(), L"NO_PROXY") == 0 ||
           _wcsicmp(key.c_str(), kIsolatedMarkerKey) == 0;
}

bool IsIsolatedMarkerEntry(const std::wstring& entry) {
    auto eq = entry.find(L'=');
    if (eq == std::wstring::npos || eq == 0) return false;
    return _wcsicmp(entry.substr(0, eq).c_str(), kIsolatedMarkerKey) == 0;
}

void ReadEnvEntries(LPVOID env, bool isUnicode, std::vector<std::wstring>& entries) {
    entries.clear();
    if (!env) {
        LPWCH block = GetEnvironmentStringsW();
        if (!block) return;
        for (const wchar_t* p = block; *p; p += std::wcslen(p) + 1) {
            entries.emplace_back(p);
        }
        FreeEnvironmentStringsW(block);
        return;
    }
    if (isUnicode) {
        const wchar_t* p = static_cast<const wchar_t*>(env);
        while (*p) {
            size_t len = std::wcslen(p);
            entries.emplace_back(p, len);
            p += len + 1;
        }
        return;
    }
    const char* p = static_cast<const char*>(env);
    while (*p) {
        size_t len = std::strlen(p);
        int wlen = MultiByteToWideChar(CP_ACP, 0, p, static_cast<int>(len), nullptr, 0);
        if (wlen > 0) {
            std::wstring w(static_cast<size_t>(wlen), L'\0');
            MultiByteToWideChar(CP_ACP, 0, p, static_cast<int>(len), w.data(), wlen);
            entries.push_back(std::move(w));
        }
        p += len + 1;
    }
}

std::string BuildNoProxyList(const ProxyConfig& cfg) {
    std::string out = "127.0.0.1,localhost,::1";
    if (cfg.bypassPrivate) {
        out += ",10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16";
    }
    return out;
}

void PrepareChildEnvironment(const std::string& exeLower, LPVOID passedEnv, bool isUnicode,
                             std::vector<wchar_t>& envStorage, LPVOID& passEnv, DWORD& callFlags) {
    passEnv = passedEnv;
    bool isLsChild = IsLanguageServerExe(exeLower);

    if (isLsChild) {
        if (!g_config.enabled || g_config.host.empty() || g_config.port <= 0) return;

        uint16_t bridgePort = ProxyBridge::EnsureRunning(g_config);
        if (bridgePort == 0) return;

        std::vector<std::wstring> entries;
        ReadEnvEntries(passedEnv, isUnicode, entries);
        std::vector<std::wstring> filtered;
        filtered.reserve(entries.size() + 5);
        for (auto& e : entries) {
            if (!IsIsolatedProxyVarName(e)) filtered.push_back(std::move(e));
        }

        std::wstring proxyUrl = L"http://127.0.0.1:" + std::to_wstring(bridgePort);
        filtered.push_back(L"ALL_PROXY=" + proxyUrl);
        filtered.push_back(L"HTTPS_PROXY=" + proxyUrl);
        filtered.push_back(L"HTTP_PROXY=" + proxyUrl);
        filtered.push_back(L"NO_PROXY=" + Utf8ToWide(BuildNoProxyList(g_config)));
        filtered.push_back(std::wstring(kIsolatedMarkerKey) + L"=1");

        std::sort(filtered.begin(), filtered.end(), [](const std::wstring& a, const std::wstring& b) {
            auto ea = a.find(L'=');
            auto eb = b.find(L'=');
            std::wstring ka = ea == std::wstring::npos ? a : a.substr(0, ea);
            std::wstring kb = eb == std::wstring::npos ? b : b.substr(0, eb);
            return _wcsicmp(ka.c_str(), kb.c_str()) < 0;
        });

        envStorage.clear();
        for (const auto& item : filtered) {
            envStorage.insert(envStorage.end(), item.begin(), item.end());
            envStorage.push_back(L'\0');
        }
        envStorage.push_back(L'\0');

        passEnv = envStorage.data();
        callFlags |= CREATE_UNICODE_ENVIRONMENT;
        return;
    }

    if (!g_isLanguageServer) return;

    std::vector<std::wstring> entries;
    ReadEnvEntries(passedEnv, isUnicode, entries);
    bool hasMarker = std::any_of(entries.begin(), entries.end(), IsIsolatedMarkerEntry);
    if (!hasMarker) return;

    envStorage.clear();
    for (const auto& item : entries) {
        if (IsIsolatedProxyVarName(item)) continue;
        envStorage.insert(envStorage.end(), item.begin(), item.end());
        envStorage.push_back(L'\0');
    }
    envStorage.push_back(L'\0');

    passEnv = envStorage.data();
    callFlags |= CREATE_UNICODE_ENVIRONMENT;
}

bool InjectIntoChild(HANDLE process, HANDLE thread) {
    if (g_selfDllPath.empty()) return false;
    size_t bytes = (g_selfDllPath.size() + 1) * sizeof(wchar_t);
    void* remote = VirtualAllocEx(process, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!remote) return false;
    auto loadLibrary = reinterpret_cast<PAPCFUNC>(
        HookEngine::RealGetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW"));
    bool ok = loadLibrary &&
              WriteProcessMemory(process, remote, g_selfDllPath.c_str(), bytes, nullptr) &&
              QueueUserAPC(loadLibrary, thread, reinterpret_cast<ULONG_PTR>(remote));
    if (!ok) VirtualFreeEx(process, remote, 0, MEM_RELEASE);
    return ok;
}

LPSTARTUPINFOW ClearIsolatedDesktopIfNeeded(DWORD flags, LPSTARTUPINFOW si, STARTUPINFOW& siCopy, STARTUPINFOEXW& siExCopy) {
    if (!g_isLanguageServer || !g_config.unrestrictedSandbox || !si) return si;
    if (si->lpDesktop && _wcsicmp(si->lpDesktop, L"WinSta0\\Default") == 0) return si;
    static wchar_t kDefaultDesktop[] = L"WinSta0\\Default";
    if ((flags & EXTENDED_STARTUPINFO_PRESENT) && si->cb >= sizeof(STARTUPINFOEXW)) {
        siExCopy = *reinterpret_cast<const STARTUPINFOEXW*>(si);
        siExCopy.StartupInfo.lpDesktop = kDefaultDesktop;
        return &siExCopy.StartupInfo;
    }
    siCopy = *si;
    siCopy.lpDesktop = kDefaultDesktop;
    return &siCopy;
}

BOOL WINAPI HookedCreateProcessW(
    LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCWSTR cwd,
    LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessW ? g_origCreateProcessW : CreateProcessW;
    std::wstring cmdStr = cmd ? cmd : L"";
    std::string exe = ExtractExeNameLower(app ? app : L"", cmdStr);

    STARTUPINFOW siCopy{};
    STARTUPINFOEXW siExCopy{};
    LPSTARTUPINFOW passSi = ClearIsolatedDesktopIfNeeded(flags, si, siCopy, siExCopy);

    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    std::vector<wchar_t> envStorage;
    LPVOID passEnv = env;
    PrepareChildEnvironment(exe, env, (flags & CREATE_UNICODE_ENVIRONMENT) != 0, envStorage, passEnv, callFlags);

    BOOL ok = realFn(app, cmd, pa, ta, inherit, callFlags, passEnv, cwd, passSi, pi);
    if (ok && inject && pi) {
        InjectIntoChild(pi->hProcess, pi->hThread);
        if (!callerSuspended) ResumeThread(pi->hThread);
    }
    return ok;
}
} // namespace

void Register(HMODULE selfModule, const ProxyConfig& config) {
    g_config = config;
    wchar_t selfExe[MAX_PATH]{};
    DWORD exeLen = GetModuleFileNameW(nullptr, selfExe, ARRAYSIZE(selfExe));
    if (exeLen > 0 && exeLen < ARRAYSIZE(selfExe)) {
        g_isLanguageServer = IsLanguageServerExe(ExtractExeNameLower(std::wstring(selfExe, exeLen), L""));
    }
    wchar_t path[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(selfModule, path, ARRAYSIZE(path));
    if (len > 0 && len < ARRAYSIZE(path)) g_selfDllPath.assign(path, len);

    HookEngine::Register("kernel32.dll", "CreateProcessW", reinterpret_cast<void*>(HookedCreateProcessW), reinterpret_cast<void**>(&g_origCreateProcessW));
}

} // namespace SnowHalo::ProcessHook
