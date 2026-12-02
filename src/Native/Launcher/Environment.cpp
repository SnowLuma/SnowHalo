#include "Environment.h"
#include "../Common/ProxyConfig.h"
#include <fstream>
#include <shlobj.h>
#include <winrt/base.h>

namespace fs = std::filesystem;
using namespace winrt;

namespace {
std::wstring FindAntigravityExecutable() {
    PWSTR localAppData = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) && localAppData) {
        fs::path candidate = fs::path(localAppData) / L"Programs" / L"Antigravity" / L"Antigravity.exe";
        CoTaskMemFree(localAppData);
        if (fs::is_regular_file(candidate)) return candidate.wstring();
    }
    wchar_t programFiles[MAX_PATH]{};
    if (GetEnvironmentVariableW(L"ProgramFiles", programFiles, ARRAYSIZE(programFiles))) {
        fs::path candidate = fs::path(programFiles) / L"Antigravity" / L"Antigravity.exe";
        if (fs::is_regular_file(candidate)) return candidate.wstring();
    }
    throw hresult_error(HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND), L"未找到 Antigravity.exe，请在设置中手动指定客户端路径。");
}

BOOL CALLBACK FocusWindow(HWND window, LPARAM value) {
    DWORD pid{};
    GetWindowThreadProcessId(window, &pid);
    if (pid != static_cast<DWORD>(value)) return TRUE;
    wchar_t name[64]{};
    GetClassNameW(window, name, ARRAYSIZE(name));
    if (wcscmp(name, L"Chrome_WidgetWin_1") || GetWindow(window, GW_OWNER) || !GetWindowTextLengthW(window)) return TRUE;
    if (IsIconic(window) || !IsWindowVisible(window)) ShowWindowAsync(window, SW_RESTORE);
    SetForegroundWindow(window);
    return FALSE;
}

LaunchOptions BuildOptions(const fs::path& configOverride) {
    std::wstring dataDir = SnowHalo::GetDataDirectory();
    if (dataDir.empty()) throw hresult_error(E_FAIL, L"无法定位 LocalAppData 目录。");

    fs::path proxyConfigPath = configOverride.empty()
        ? (fs::path(dataDir) / L"proxy-config.json")
        : configOverride;

    auto cfg = SnowHalo::LoadProxyConfig(proxyConfigPath.wstring());

    std::wstring exePath;
    fs::path launchJsonPath = fs::path(dataDir) / L"launch.json";
    if (fs::is_regular_file(launchJsonPath)) {
        std::ifstream stream(launchJsonPath, std::ios::binary);
        std::string raw((std::istreambuf_iterator<char>(stream)), {});
        SnowHalo::Json::Value root;
        if (SnowHalo::Json::Parse(raw, root) && root.kind == SnowHalo::Json::Kind::Object) {
            exePath = SnowHalo::Utf8ToWide(root.Str("antigravityExecutable"));
        }
    }
    if (exePath.empty()) exePath = FindAntigravityExecutable();

    fs::path exe(exePath);
    if (!exe.is_absolute() || _wcsicmp(exe.filename().c_str(), L"Antigravity.exe") != 0 || !fs::is_regular_file(exe))
        throw hresult_error(HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND), L"找不到指定的 Antigravity.exe，请检查设置中的客户端路径。");

    LaunchOptions options;
    options.executable = exe.wstring();
    options.workingDirectory = exe.parent_path().wstring();
    options.dataDir = dataDir;
    options.configPath = proxyConfigPath.wstring();
    options.unrestrictedSandbox = cfg.unrestrictedSandbox;
    options.chineseLocalization = cfg.chineseLocalization;
    if (cfg.enabled && !cfg.host.empty() && cfg.port > 0) {
        std::wstring hostW = SnowHalo::Utf8ToWide(cfg.host);
        if (hostW.find(L':') != std::wstring::npos && hostW.front() != L'[') {
            hostW = L"[" + hostW + L"]";
        }
        std::wstring scheme = (cfg.type == "socks5") ? L"socks5://" : L"http://";
        options.proxyServer = scheme + hostW + L":" + std::to_wstring(cfg.port);
        std::wstring bypass = L"<local>;localhost;127.0.0.1;[::1]";
        if (cfg.bypassPrivate) {
            bypass += L";10.0.0.0/8;172.16.0.0/12;192.168.0.0/16;169.254.0.0/16";
        }
        options.proxyBypassList = std::move(bypass);
    }
    return options;
}
} // namespace

DWORD LaunchAntigravity(const fs::path& configPathOverride, DWORD& pid) {
    auto options = BuildOptions(configPathOverride);
    HANDLE mutex = CreateMutexW(nullptr, FALSE, L"Local\\SnowHalo.Launch");
    if (!mutex) return GetLastError();
    DWORD wait = WaitForSingleObject(mutex, 15000);
    if (wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED) { CloseHandle(mutex); return ERROR_BUSY; }

    DWORD error{};
    try {
        if (auto sink = FindWindowW(L"SnowHalo.Shell.Events", L"SnowHalo.Shell.Main")) {
            GetWindowThreadProcessId(sink, &pid);
            AllowSetForegroundWindow(pid);
            EnumWindows(FocusWindow, pid);
        } else {
            fs::create_directories(options.dataDir);
            HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, L"Local\\SnowHalo.Ready");
            if (!ready) throw hresult_error(HRESULT_FROM_WIN32(GetLastError()));
            error = LaunchClient(options, pid);
            if (!error) {
                HANDLE child = OpenProcess(SYNCHRONIZE, FALSE, pid);
                if (child) {
                    HANDLE handles[]{ready, child};
                    DWORD completed = WaitForMultipleObjects(2, handles, FALSE, 15000);
                    error = completed == WAIT_OBJECT_0 ? ERROR_SUCCESS
                        : completed == WAIT_OBJECT_0 + 1 ? ERROR_PROCESS_ABORTED
                        : completed == WAIT_TIMEOUT ? ERROR_TIMEOUT : GetLastError();
                    CloseHandle(child);
                } else {
                    error = GetLastError();
                }
            }
            CloseHandle(ready);
        }
    } catch (...) {
        ReleaseMutex(mutex);
        CloseHandle(mutex);
        throw;
    }

    ReleaseMutex(mutex);
    CloseHandle(mutex);
    return error;
}
