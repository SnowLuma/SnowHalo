#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <system_error>
#include <windows.h>
#include <shellapi.h>

namespace fs = std::filesystem;

namespace {
void WaitForParentExit(DWORD parentPid) {
    if (!parentPid) return;
    HANDLE process = OpenProcess(SYNCHRONIZE, FALSE, parentPid);
    if (!process) return;
    WaitForSingleObject(process, 30000);
    CloseHandle(process);
}

void WaitForExecutableUnlock(const fs::path& exePath) {
    for (int i = 0; i < 40; ++i) {
        if (!fs::exists(exePath)) return;
        HANDLE file = CreateFileW(exePath.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file != INVALID_HANDLE_VALUE) {
            CloseHandle(file);
            return;
        }
        Sleep(250);
    }
}

DWORD ReplaceFile(const fs::path& src, const fs::path& dst) {
    for (int attempt = 0; attempt < 8; ++attempt) {
        if (CopyFileW(src.c_str(), dst.c_str(), FALSE)) return ERROR_SUCCESS;
        DWORD err = GetLastError();
        if (attempt < 7 && (err == ERROR_SHARING_VIOLATION || err == ERROR_ACCESS_DENIED)) {
            Sleep(250);
            continue;
        }
        if ((err == ERROR_SHARING_VIOLATION || err == ERROR_ACCESS_DENIED) && fs::exists(dst)) {
            auto stamp = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::system_clock::now().time_since_epoch()).count();
            fs::path backup = dst;
            backup += L".old." + std::to_wstring(stamp);
            if (MoveFileExW(dst.c_str(), backup.c_str(), MOVEFILE_REPLACE_EXISTING) &&
                CopyFileW(src.c_str(), dst.c_str(), FALSE)) {
                return ERROR_SUCCESS;
            }
            return GetLastError();
        }
        return err;
    }
    return ERROR_GEN_FAILURE;
}
} // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    int count{};
    auto args = CommandLineToArgvW(GetCommandLineW(), &count);
    DWORD parentPid = 0;
    fs::path stageDir;
    fs::path targetDir;
    fs::path zipPath;

    for (int i = 1; i < count; ++i) {
        if (!wcscmp(args[i], L"--pid") && i + 1 < count) {
            parentPid = std::wcstoul(args[++i], nullptr, 10);
        } else if (!wcscmp(args[i], L"--stage") && i + 1 < count) {
            stageDir = fs::path(args[++i]).lexically_normal();
        } else if (!wcscmp(args[i], L"--target") && i + 1 < count) {
            targetDir = fs::path(args[++i]).lexically_normal();
        } else if (!wcscmp(args[i], L"--zip") && i + 1 < count) {
            zipPath = fs::path(args[++i]).lexically_normal();
        }
    }
    LocalFree(args);

    if (stageDir.empty() || targetDir.empty() || !fs::is_directory(stageDir)) {
        MessageBoxW(nullptr, L"更新参数无效，无法完成更新。", L"SnowHalo", MB_OK | MB_ICONERROR);
        return ERROR_INVALID_PARAMETER;
    }

    WaitForParentExit(parentPid);
    fs::path exePath = targetDir / L"SnowHalo.exe";
    WaitForExecutableUnlock(exePath);

    std::error_code ec;
    fs::create_directories(targetDir, ec);
    if (ec) return static_cast<int>(ec.value());

    for (const auto& entry : fs::recursive_directory_iterator(stageDir, ec)) {
        if (ec) return static_cast<int>(ec.value());
        if (!entry.is_regular_file(ec)) continue;
        fs::path rel = fs::relative(entry.path(), stageDir, ec);
        if (ec) return static_cast<int>(ec.value());
        fs::path dst = targetDir / rel;
        fs::create_directories(dst.parent_path(), ec);
        if (ec) return static_cast<int>(ec.value());
        DWORD err = ReplaceFile(entry.path(), dst);
        if (err != ERROR_SUCCESS) {
            auto msg = L"无法覆盖更新文件，Windows 错误码：" + std::to_wstring(err);
            MessageBoxW(nullptr, msg.c_str(), L"SnowHalo", MB_OK | MB_ICONERROR);
            return static_cast<int>(err);
        }
    }

    fs::remove_all(stageDir, ec);
    if (!zipPath.empty()) fs::remove(zipPath, ec);

    STARTUPINFOW si{sizeof(si)};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exePath.wstring() + L"\"";
    if (!CreateProcessW(exePath.c_str(), cmd.data(), nullptr, nullptr, FALSE, 0,
                        nullptr, targetDir.c_str(), &si, &pi)) {
        DWORD err = GetLastError();
        auto msg = L"更新完成，但无法重启 SnowHalo，Windows 错误码：" + std::to_wstring(err);
        MessageBoxW(nullptr, msg.c_str(), L"SnowHalo", MB_OK | MB_ICONERROR);
        return static_cast<int>(err);
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
}
