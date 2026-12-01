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
BOOL(WINAPI* g_origCreateProcessA)(LPCSTR, LPSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCSTR, LPSTARTUPINFOA, LPPROCESS_INFORMATION) = nullptr;
BOOL(WINAPI* g_origCreateProcessAsUserW)(HANDLE, LPCWSTR, LPWSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCWSTR, LPSTARTUPINFOW, LPPROCESS_INFORMATION) = nullptr;
BOOL(WINAPI* g_origUpdateProcThreadAttribute)(LPPROC_THREAD_ATTRIBUTE_LIST, DWORD, DWORD_PTR, PVOID, SIZE_T, PVOID, PSIZE_T) = nullptr;
BOOL(WINAPI* g_origSetInformationJobObject)(HANDLE, JOBOBJECTINFOCLASS, LPVOID, DWORD) = nullptr;

inline bool IsUnrestrictedSandbox() {
    return g_config.unrestrictedSandbox;
}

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
    return IsLanguageServerExe(exeLower);
}

bool IsSandboxTargetBinary(const std::string& exeLower) {
    return !g_isLanguageServer && (exeLower == "antigravity.exe" || IsLanguageServerExe(exeLower));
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

BOOL WINAPI HookedUpdateProcThreadAttribute(
    LPPROC_THREAD_ATTRIBUTE_LIST attrList, DWORD flags, DWORD_PTR attribute,
    PVOID value, SIZE_T size, PVOID prevValue, PSIZE_T returnSize)
{
    if (IsUnrestrictedSandbox()) {
#ifdef PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES
        if (attribute == PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES) {
            return TRUE;
        }
#endif
#ifdef PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY
        if (attribute == PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY) {
            return TRUE;
        }
#endif
    }
    auto realFn = g_origUpdateProcThreadAttribute ? g_origUpdateProcThreadAttribute : UpdateProcThreadAttribute;
    return realFn(attrList, flags, attribute, value, size, prevValue, returnSize);
}

BOOL WINAPI HookedSetInformationJobObject(
    HANDLE job, JOBOBJECTINFOCLASS infoClass, LPVOID info, DWORD length)
{
    if (IsUnrestrictedSandbox() && infoClass == JobObjectBasicUIRestrictions) {
        return TRUE;
    }
    auto realFn = g_origSetInformationJobObject ? g_origSetInformationJobObject : SetInformationJobObject;
    return realFn(job, infoClass, info, length);
}

void FinishChildInjection(bool inject, bool callerSuspended, BOOL ok, LPPROCESS_INFORMATION pi) {
    if (!ok || !inject || !pi) return;
    InjectIntoChild(pi->hProcess, pi->hThread);
    if (!callerSuspended) ResumeThread(pi->hThread);
}

template <typename StartupInfoT, typename StartupInfoExT>
void ClearIsolatedDesktopIfNeeded(const std::string& exeLower, bool unrestricted, DWORD flags, StartupInfoT* si,
                                  StartupInfoT& siCopy, StartupInfoExT& siExCopy,
                                  StartupInfoT*& passSi) {
    passSi = si;
    if (!unrestricted || !IsSandboxTargetBinary(exeLower) || !si || !si->lpDesktop) return;
    if ((flags & EXTENDED_STARTUPINFO_PRESENT) && si->cb >= sizeof(StartupInfoExT)) {
        siExCopy = *reinterpret_cast<const StartupInfoExT*>(si);
        siExCopy.StartupInfo.lpDesktop = nullptr;
        passSi = &siExCopy.StartupInfo;
    } else {
        siCopy = *si;
        siCopy.lpDesktop = nullptr;
        passSi = &siCopy;
    }
}

BOOL WINAPI HookedCreateProcessW(
    LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCWSTR cwd,
    LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessW ? g_origCreateProcessW : CreateProcessW;
    std::wstring cmdStr = cmd ? cmd : L"";
    std::string exe = ExtractExeNameLower(app ? app : L"", cmdStr);

    STARTUPINFOEXW siExCopy{};
    STARTUPINFOW siCopy{};
    LPSTARTUPINFOW passSi = nullptr;
    ClearIsolatedDesktopIfNeeded(exe, IsUnrestrictedSandbox(), flags, si, siCopy, siExCopy, passSi);

    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    std::vector<wchar_t> envStorage;
    LPVOID passEnv = env;
    PrepareChildEnvironment(exe, env, (flags & CREATE_UNICODE_ENVIRONMENT) != 0, envStorage, passEnv, callFlags);

    BOOL ok = realFn(app, cmd, pa, ta, inherit, callFlags, passEnv, cwd, passSi, pi);
    FinishChildInjection(inject, callerSuspended, ok, pi);
    return ok;
}

BOOL WINAPI HookedCreateProcessA(
    LPCSTR app, LPSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCSTR cwd,
    LPSTARTUPINFOA si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessA ? g_origCreateProcessA : CreateProcessA;
    std::wstring cmdW = cmd ? Utf8ToWide(cmd) : L"";
    std::string exe = ExtractExeNameLower(app ? Utf8ToWide(app) : L"", cmdW);

    STARTUPINFOEXA siExCopy{};
    STARTUPINFOA siCopy{};
    LPSTARTUPINFOA passSi = nullptr;
    ClearIsolatedDesktopIfNeeded(exe, IsUnrestrictedSandbox(), flags, si, siCopy, siExCopy, passSi);

    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    std::vector<wchar_t> envStorage;
    LPVOID passEnv = env;
    PrepareChildEnvironment(exe, env, (flags & CREATE_UNICODE_ENVIRONMENT) != 0, envStorage, passEnv, callFlags);

    BOOL ok = realFn(app, cmd, pa, ta, inherit, callFlags, passEnv, cwd, passSi, pi);
    FinishChildInjection(inject, callerSuspended, ok, pi);
    return ok;
}

BOOL WINAPI HookedCreateProcessAsUserW(
    HANDLE token, LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCWSTR cwd,
    LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi)
{
    std::wstring cmdStr = cmd ? cmd : L"";
    std::string exe = ExtractExeNameLower(app ? app : L"", cmdStr);
    if (IsUnrestrictedSandbox() && IsSandboxTargetBinary(exe)) {
        if (HookedCreateProcessW(app, cmd, pa, ta, inherit, flags, env, cwd, si, pi)) {
            return TRUE;
        }
    }

    auto realFn = g_origCreateProcessAsUserW ? g_origCreateProcessAsUserW : CreateProcessAsUserW;
    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    std::vector<wchar_t> envStorage;
    LPVOID passEnv = env;
    PrepareChildEnvironment(exe, env, (flags & CREATE_UNICODE_ENVIRONMENT) != 0, envStorage, passEnv, callFlags);

    BOOL ok = realFn(token, app, cmd, pa, ta, inherit, callFlags, passEnv, cwd, si, pi);
    FinishChildInjection(inject, callerSuspended, ok, pi);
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
    HookEngine::Register("kernel32.dll", "CreateProcessA", reinterpret_cast<void*>(HookedCreateProcessA), reinterpret_cast<void**>(&g_origCreateProcessA));
    HookEngine::Register("advapi32.dll", "CreateProcessAsUserW", reinterpret_cast<void*>(HookedCreateProcessAsUserW), reinterpret_cast<void**>(&g_origCreateProcessAsUserW));
    if (!g_isLanguageServer) {
        HookEngine::Register("kernel32.dll", "UpdateProcThreadAttribute", reinterpret_cast<void*>(HookedUpdateProcThreadAttribute), reinterpret_cast<void**>(&g_origUpdateProcThreadAttribute));
        HookEngine::Register("kernel32.dll", "SetInformationJobObject", reinterpret_cast<void*>(HookedSetInformationJobObject), reinterpret_cast<void**>(&g_origSetInformationJobObject));
    }
}

} // namespace SnowHalo::ProcessHook
