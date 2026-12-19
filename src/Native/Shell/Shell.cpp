#include "Shell.h"
#include "HookEngine.h"
#include "ProcessHook.h"
#include "ProxyBridge.h"
#include "WebContentsHook.h"
#include "../Common/ProxyConfig.h"

#include <objbase.h>
#include <filesystem>
#include <string>

namespace fs = std::filesystem;

namespace {
constexpr wchar_t SinkClass[] = L"SnowHalo.Shell.Events";
constexpr wchar_t SinkTitle[] = L"SnowHalo.Shell.Main";

HMODULE g_selfModule = nullptr;
HANDLE g_workerThread = nullptr;
HWND g_sink = nullptr;
HWND g_mainWindow = nullptr;
HWINEVENTHOOK g_objectHook = nullptr;
HANDLE g_configNotify = INVALID_HANDLE_VALUE;
HANDLE g_configWait = nullptr;
std::wstring g_configPath;
FILETIME g_configMtime{};
SnowHalo::ProxyConfig g_config;

void SignalShellChangedEvent() {
    if (HANDLE ev = OpenEventW(EVENT_MODIFY_STATE, FALSE, L"Local\\SnowHalo.ShellChanged")) {
        SetEvent(ev);
        CloseHandle(ev);
    }
}

void ReloadConfig(bool syncWebContents = true) {
    auto loaded = SnowHalo::LoadProxyConfig(g_configPath.empty() ? SnowHalo::GetDefaultProxyConfigPath() : g_configPath);
    g_config = loaded;
    if (syncWebContents && g_mainWindow) {
        SnowHalo::WebContentsHook::SyncConfig(
            loaded.markdownContextMenu,
            loaded.contextDisplay,
            loaded.hideVoiceButtons,
            loaded.chineseLocalization);
    }
}

VOID CALLBACK OnConfigDirChanged(PVOID, BOOLEAN) {
    if (g_configNotify != INVALID_HANDLE_VALUE) {
        FindNextChangeNotification(g_configNotify);
    }
    if (g_configPath.empty()) return;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(g_configPath.c_str(), GetFileExInfoStandard, &fad)) return;
    if (fad.ftLastWriteTime.dwLowDateTime == g_configMtime.dwLowDateTime &&
        fad.ftLastWriteTime.dwHighDateTime == g_configMtime.dwHighDateTime) {
        return;
    }
    g_configMtime = fad.ftLastWriteTime;
    ReloadConfig(g_mainWindow != nullptr);
}

void StartConfigWatch() {
    g_configPath = SnowHalo::GetDefaultProxyConfigPath();
    if (g_configPath.empty()) return;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (GetFileAttributesExW(g_configPath.c_str(), GetFileExInfoStandard, &fad)) {
        g_configMtime = fad.ftLastWriteTime;
    }
    auto dir = fs::path(g_configPath).parent_path();
    std::error_code ec;
    if (!fs::exists(dir, ec)) fs::create_directories(dir, ec);
    g_configNotify = FindFirstChangeNotificationW(dir.c_str(), FALSE, FILE_NOTIFY_CHANGE_LAST_WRITE);
    if (g_configNotify == INVALID_HANDLE_VALUE) return;
    if (!RegisterWaitForSingleObject(&g_configWait, g_configNotify, OnConfigDirChanged, nullptr, INFINITE, WT_EXECUTEDEFAULT)) {
        FindCloseChangeNotification(g_configNotify);
        g_configNotify = INVALID_HANDLE_VALUE;
    }
}

void StopConfigWatch() {
    if (g_configWait) {
        UnregisterWaitEx(g_configWait, INVALID_HANDLE_VALUE);
        g_configWait = nullptr;
    }
    if (g_configNotify != INVALID_HANDLE_VALUE) {
        FindCloseChangeNotification(g_configNotify);
        g_configNotify = INVALID_HANDLE_VALUE;
    }
}

bool OwnedBySelf(HWND hwnd) {
    DWORD owner{};
    return hwnd && GetWindowThreadProcessId(hwnd, &owner) && owner == GetCurrentProcessId();
}

struct Search { HWND main{}; };
BOOL CALLBACK FindWindows(HWND hwnd, LPARAM param) {
    if (!OwnedBySelf(hwnd)) return TRUE;
    auto& result = *reinterpret_cast<Search*>(param);
    wchar_t cls[100]{};
    GetClassNameW(hwnd, cls, ARRAYSIZE(cls));
    if (!wcscmp(cls, L"Chrome_WidgetWin_1") && !GetWindow(hwnd, GW_OWNER) && GetWindowTextLengthW(hwnd) &&
        (!result.main || (!IsWindowVisible(result.main) && IsWindowVisible(hwnd)))) {
        result.main = hwnd;
    }
    return TRUE;
}

void Discover() {
    Search found;
    EnumWindows(FindWindows, reinterpret_cast<LPARAM>(&found));
    bool changed = g_mainWindow != found.main;
    if (changed) {
        SnowHalo::WebContentsHook::Reset();
        g_mainWindow = found.main;
    }
    if (!g_mainWindow) return;
    if (changed) {
        SnowHalo::WebContentsHook::SyncConfig(
            g_config.markdownContextMenu,
            g_config.contextDisplay,
            g_config.hideVoiceButtons,
            g_config.chineseLocalization);
    }
    SnowHalo::WebContentsHook::Install(g_mainWindow, g_sink);
    if (changed) SignalShellChangedEvent();
}

void CALLBACK OnWindow(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG object, LONG child, DWORD, DWORD) {
    if (!hwnd || object != OBJID_WINDOW || child != CHILDID_SELF) return;
    if (hwnd != g_mainWindow) {
        if ((event == EVENT_OBJECT_CREATE || event == EVENT_OBJECT_SHOW) &&
            GetAncestor(hwnd, GA_ROOT) == hwnd &&
            !GetWindow(hwnd, GW_OWNER) &&
            (!g_mainWindow || !IsWindowVisible(g_mainWindow))) {
            wchar_t cls[64]{};
            if (GetClassNameW(hwnd, cls, ARRAYSIZE(cls)) && !wcscmp(cls, L"Chrome_WidgetWin_1") &&
                GetWindowTextLengthW(hwnd) > 0) {
                Discover();
            }
        }
        return;
    }
    if (event == EVENT_OBJECT_DESTROY) {
        g_mainWindow = nullptr;
        SnowHalo::WebContentsHook::Reset();
    } else if (event == EVENT_OBJECT_SHOW) {
        Discover();
    }
}

LRESULT CALLBACK SinkProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_COPYDATA) {
        auto copy = reinterpret_cast<const COPYDATASTRUCT*>(lp);
        if (copy && copy->dwData == SnowHaloUpdateTag) {
            ReloadConfig(true);
            return TRUE;
        }
    } else if (msg == MsgWebContentsWired) {
        if (g_objectHook) {
            UnhookWinEvent(g_objectHook);
            g_objectHook = nullptr;
        }
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

void Cleanup() {
    if (g_objectHook) {
        UnhookWinEvent(g_objectHook);
        g_objectHook = nullptr;
    }
    StopConfigWatch();
    SnowHalo::WebContentsHook::Reset();
    SnowHalo::ProxyBridge::Shutdown();
    if (g_sink) {
        DestroyWindow(g_sink);
        g_sink = nullptr;
    }
    UnregisterClassW(SinkClass, g_selfModule);
    SignalShellChangedEvent();
}

DWORD WINAPI ShellThread(LPVOID) {
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return 0;
    WNDCLASSW cls{};
    cls.lpfnWndProc = SinkProc;
    cls.hInstance = g_selfModule;
    cls.lpszClassName = SinkClass;
    if (RegisterClassW(&cls)) {
        g_sink = CreateWindowExW(WS_EX_TOOLWINDOW, SinkClass, SinkTitle, WS_POPUP,
                                 0, 0, 0, 0, nullptr, nullptr, g_selfModule, nullptr);
        if (g_sink) {
            DWORD pid = GetCurrentProcessId();
            g_objectHook = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW,
                                           nullptr, OnWindow, pid, 0, WINEVENT_OUTOFCONTEXT);
            Discover();
            if (HANDLE ready = OpenEventW(EVENT_MODIFY_STATE, FALSE, L"Local\\SnowHalo.Ready")) {
                SetEvent(ready);
                CloseHandle(ready);
            }
            MSG msg;
            while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
    Cleanup();
    CoUninitialize();
    return 0;
}

std::wstring GetCurrentExeBaseName() {
    wchar_t path[MAX_PATH]{};
    DWORD len = GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
    std::wstring exe(path, len);
    auto slash = exe.find_last_of(L"\\/");
    return slash == std::wstring::npos ? exe : exe.substr(slash + 1);
}

bool IsMainAntigravityBrowserProcess() {
    if (_wcsicmp(GetCurrentExeBaseName().c_str(), L"Antigravity.exe") != 0) return false;
    const wchar_t* cmd = GetCommandLineW();
    return !cmd || (!wcsstr(cmd, L"--type=") && !wcsstr(cmd, L"--import="));
}

bool IsLanguageServerProcess() {
    return _wcsnicmp(GetCurrentExeBaseName().c_str(), L"language_server", 15) == 0;
}
} // namespace

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID reserved) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(module);
        bool isMain = IsMainAntigravityBrowserProcess();
        bool isLs = !isMain && IsLanguageServerProcess();
        if (!isMain && !isLs) return TRUE;

        g_selfModule = module;
        g_config = SnowHalo::LoadProxyConfig();
        SnowHalo::HookEngine::Init();
        SnowHalo::ProcessHook::Register(module, g_config);
        SnowHalo::HookEngine::Install(isLs);

        if (isMain) {
            StartConfigWatch();
            g_workerThread = CreateThread(nullptr, 0, ShellThread, nullptr, 0, nullptr);
        }
    } else if (reason == DLL_PROCESS_DETACH) {
        SnowHalo::HookEngine::Uninstall();
        if (!reserved && g_sink) PostMessageW(g_sink, WM_QUIT, 0, 0);
        if (g_workerThread) {
            CloseHandle(g_workerThread);
            g_workerThread = nullptr;
        }
    }
    return TRUE;
}
