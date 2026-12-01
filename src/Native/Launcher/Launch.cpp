#include "Launch.h"
#include <map>
#include <vector>

namespace {
struct EnvironmentOrder {
    bool operator()(const std::wstring& a, const std::wstring& b) const {
        return CompareStringOrdinal(a.c_str(), -1, b.c_str(), -1, TRUE) == CSTR_LESS_THAN;
    }
};

std::wstring Quote(const std::wstring& value) {
    std::wstring result(1, L'"');
    size_t slashes = 0;
    for (wchar_t ch : value) {
        if (ch == L'\\') { ++slashes; continue; }
        result.append(ch == L'"' ? slashes * 2 + 1 : slashes, L'\\');
        result += ch;
        slashes = 0;
    }
    result.append(slashes * 2, L'\\');
    result += L'"';
    return result;
}

std::wstring ShellDllPath() {
    wchar_t path[MAX_PATH]{};
    DWORD length = GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
    std::wstring result(path, length);
    auto slash = result.find_last_of(L"\\/");
    return (slash == std::wstring::npos ? L"" : result.substr(0, slash + 1)) + L"SnowHaloShell.dll";
}

bool InjectDll(HANDLE process, HANDLE thread, const std::wstring& dllPath) {
    size_t bytes = (dllPath.size() + 1) * sizeof(wchar_t);
    void* remote = VirtualAllocEx(process, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!remote) return false;
    auto loadLibrary = reinterpret_cast<PAPCFUNC>(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW"));
    bool ok = loadLibrary &&
              WriteProcessMemory(process, remote, dllPath.c_str(), bytes, nullptr) &&
              QueueUserAPC(loadLibrary, thread, reinterpret_cast<ULONG_PTR>(remote));
    if (!ok) VirtualFreeEx(process, remote, 0, MEM_RELEASE);
    return ok;
}
} // namespace

DWORD LaunchClient(const LaunchOptions& options, DWORD& pid) {
    auto dllPath = ShellDllPath();
    if (GetFileAttributesW(dllPath.c_str()) == INVALID_FILE_ATTRIBUTES) return ERROR_FILE_NOT_FOUND;

    std::map<std::wstring, std::wstring, EnvironmentOrder> environment;
    auto inherited = GetEnvironmentStringsW();
    if (!inherited) return GetLastError();
    for (auto line = inherited; *line; line += wcslen(line) + 1) {
        if (auto sep = wcschr(line + 1, L'='))
            environment.emplace(std::wstring(line, static_cast<size_t>(sep - line)), sep + 1);
    }
    FreeEnvironmentStringsW(inherited);

    environment[L"SNOWHALO_DATA_DIR"] = options.dataDir;
    environment[L"SNOWHALO_CONFIG_PATH"] = options.configPath;
    environment[L"SNOWHALO_SANDBOX_UNRESTRICTED"] = options.unrestrictedSandbox ? L"1" : L"0";
    environment[L"SNOWHALO_OVERLAY_ENABLED"] = options.overlayEnabled ? L"1" : L"0";
    environment[L"SNOWHALO_OVERLAY_POSITION"] = options.overlayPosition;
    environment[L"SNOWHALO_ACCOUNT_EMAIL"] = options.accountEmail;

    std::vector<wchar_t> block;
    for (const auto& [name, value] : environment) {
        block.insert(block.end(), name.begin(), name.end());
        block.push_back(L'=');
        block.insert(block.end(), value.begin(), value.end());
        block.push_back(0);
    }
    block.push_back(0);

    std::wstring command = Quote(options.executable);
    if (options.unrestrictedSandbox) {
        command += L" --no-sandbox --disable-features=NetworkServiceSandbox";
    }
    if (!options.extraArgs.empty()) {
        command += L" " + options.extraArgs;
    }

    STARTUPINFOW si{sizeof(si)};
    PROCESS_INFORMATION process{};
    LPCWSTR cwd = options.workingDirectory.empty() ? nullptr : options.workingDirectory.c_str();
    BOOL ok = CreateProcessW(options.executable.c_str(), command.data(), nullptr, nullptr, FALSE,
                             CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, block.data(), cwd, &si, &process);
    if (!ok) return GetLastError();

    DWORD error = ERROR_SUCCESS;
    if (!InjectDll(process.hProcess, process.hThread, dllPath)) {
        error = GetLastError();
        if (!error) error = ERROR_DLL_INIT_FAILED;
        TerminateProcess(process.hProcess, 1);
    } else {
        pid = process.dwProcessId;
        if (ResumeThread(process.hThread) == static_cast<DWORD>(-1)) {
            error = GetLastError();
            TerminateProcess(process.hProcess, 1);
            pid = 0;
        }
    }
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return error;
}
