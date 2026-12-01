#include "Environment.h"
#include <shellapi.h>
#include <winrt/base.h>

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    int count{};
    auto args = CommandLineToArgvW(GetCommandLineW(), &count);
    bool report = false;
    std::filesystem::path configPath;

    for (int i = 1; i < count; ++i) {
        if (!wcscmp(args[i], L"--report")) {
            report = true;
        } else if (!wcscmp(args[i], L"--config") && i + 1 < count) {
            configPath = std::filesystem::path(args[++i]).lexically_normal();
        }
    }

    DWORD result[2]{ERROR_INVALID_PARAMETER, 0};
    std::wstring message;
    try {
        result[0] = LaunchAntigravity(configPath, result[1]);
    } catch (const winrt::hresult_error& error) {
        result[0] = static_cast<DWORD>(error.code().value);
        message = error.message();
    } catch (const std::exception&) {
        result[0] = ERROR_INVALID_DATA;
        message = L"无法读取 SnowHalo 配置或启动 Antigravity，请检查路径与权限。";
    }
    LocalFree(args);

    if (report) {
        DWORD written{};
        WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), result, sizeof(result), &written, nullptr);
        auto text = winrt::to_string(message);
        WriteFile(GetStdHandle(STD_ERROR_HANDLE), text.data(), static_cast<DWORD>(text.size()), &written, nullptr);
    } else if (result[0]) {
        if (message.empty()) message = L"无法启动 Antigravity，Windows 错误码：" + std::to_wstring(result[0]);
        MessageBoxW(nullptr, message.c_str(), L"SnowHalo", MB_OK | MB_ICONERROR);
    }
    return static_cast<int>(result[0]);
}
