#include "ProcessHook.h"
#include "HookEngine.h"
#include "../Common/ProxyLogger.h"
#include <algorithm>
#include <mutex>
#include <string>
#include <vector>

namespace SnowHalo::ProcessHook {
namespace {
std::mutex g_cfgMutex;
ProxyConfig g_cfg;
std::wstring g_selfDllPath;

BOOL(WINAPI* g_origCreateProcessW)(LPCWSTR, LPWSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCWSTR, LPSTARTUPINFOW, LPPROCESS_INFORMATION) = nullptr;
BOOL(WINAPI* g_origCreateProcessA)(LPCSTR, LPSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCSTR, LPSTARTUPINFOA, LPPROCESS_INFORMATION) = nullptr;
BOOL(WINAPI* g_origCreateProcessAsUserW)(HANDLE, LPCWSTR, LPWSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCWSTR, LPSTARTUPINFOW, LPPROCESS_INFORMATION) = nullptr;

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

bool ShouldInjectChild(const std::string& exeLower) {
    if (exeLower.empty()) return false;
    std::lock_guard lock(g_cfgMutex);
    if (!g_cfg.childInjectionEnabled) return false;
    for (const auto& ex : g_cfg.excludeProcesses) {
        if (ToLowerAscii(ex) == exeLower) return false;
    }
    if (g_cfg.childInjectionMode == "all") return true;
    for (const auto& tgt : g_cfg.targetProcesses) {
        std::string t = ToLowerAscii(tgt);
        if (exeLower == t || exeLower.rfind(t, 0) == 0) return true;
    }
    return false;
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

BOOL WINAPI HookedCreateProcessW(
    LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCWSTR cwd,
    LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessW ? g_origCreateProcessW : CreateProcessW;
    std::string exe = ExtractExeNameLower(app ? app : L"", cmd ? cmd : L"");
    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    BOOL ok = realFn(app, cmd, pa, ta, inherit, callFlags, env, cwd, si, pi);
    if (ok && inject && pi) {
        if (InjectIntoChild(pi->hProcess, pi->hThread)) {
            ProxyLogger::Info("Injected child process " + exe + " (pid=" + std::to_string(pi->dwProcessId) + ")");
        } else {
            ProxyLogger::Warn("Failed to inject child process " + exe + " (err=" + std::to_string(GetLastError()) + ")");
        }
        if (!callerSuspended) ResumeThread(pi->hThread);
    }
    return ok;
}

BOOL WINAPI HookedCreateProcessA(
    LPCSTR app, LPSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCSTR cwd,
    LPSTARTUPINFOA si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessA ? g_origCreateProcessA : CreateProcessA;
    std::string exe = ExtractExeNameLower(app ? Utf8ToWide(app) : L"", cmd ? Utf8ToWide(cmd) : L"");
    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    BOOL ok = realFn(app, cmd, pa, ta, inherit, callFlags, env, cwd, si, pi);
    if (ok && inject && pi) {
        if (InjectIntoChild(pi->hProcess, pi->hThread)) {
            ProxyLogger::Info("Injected child process " + exe + " (pid=" + std::to_string(pi->dwProcessId) + ")");
        } else {
            ProxyLogger::Warn("Failed to inject child process " + exe + " (err=" + std::to_string(GetLastError()) + ")");
        }
        if (!callerSuspended) ResumeThread(pi->hThread);
    }
    return ok;
}

BOOL WINAPI HookedCreateProcessAsUserW(
    HANDLE token, LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta,
    BOOL inherit, DWORD flags, LPVOID env, LPCWSTR cwd,
    LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi)
{
    auto realFn = g_origCreateProcessAsUserW ? g_origCreateProcessAsUserW : CreateProcessAsUserW;
    std::string exe = ExtractExeNameLower(app ? app : L"", cmd ? cmd : L"");
    bool inject = ShouldInjectChild(exe);
    bool callerSuspended = (flags & CREATE_SUSPENDED) != 0;
    DWORD callFlags = inject ? (flags | CREATE_SUSPENDED) : flags;

    BOOL ok = realFn(token, app, cmd, pa, ta, inherit, callFlags, env, cwd, si, pi);
    if (ok && inject && pi) {
        if (InjectIntoChild(pi->hProcess, pi->hThread)) {
            ProxyLogger::Info("Injected child process (AsUser) " + exe + " (pid=" + std::to_string(pi->dwProcessId) + ")");
        }
        if (!callerSuspended) ResumeThread(pi->hThread);
    }
    return ok;
}
} // namespace

void Register(HMODULE selfModule, const ProxyConfig& config) {
    {
        std::lock_guard lock(g_cfgMutex);
        g_cfg = config;
    }
    wchar_t path[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(selfModule, path, ARRAYSIZE(path));
    if (len > 0 && len < ARRAYSIZE(path)) g_selfDllPath.assign(path, len);

    HookEngine::Register("kernel32.dll", "CreateProcessW", reinterpret_cast<void*>(HookedCreateProcessW), reinterpret_cast<void**>(&g_origCreateProcessW));
    HookEngine::Register("kernel32.dll", "CreateProcessA", reinterpret_cast<void*>(HookedCreateProcessA), reinterpret_cast<void**>(&g_origCreateProcessA));
    HookEngine::Register("advapi32.dll", "CreateProcessAsUserW", reinterpret_cast<void*>(HookedCreateProcessAsUserW), reinterpret_cast<void**>(&g_origCreateProcessAsUserW));
}

void UpdateConfig(const ProxyConfig& config) {
    std::lock_guard lock(g_cfgMutex);
    g_cfg = config;
}

} // namespace SnowHalo::ProcessHook
