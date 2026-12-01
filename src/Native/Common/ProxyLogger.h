#pragma once
#include "ProxyConfig.h"
#include <windows.h>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <string>

namespace SnowHalo {

class ProxyLogger {
    inline static CRITICAL_SECTION cs_{};
    inline static bool csReady_ = false;
    inline static std::atomic<int> minLevel_{1}; // 0=debug, 1=info, 2=warn, 3=error, 4=off
    inline static std::wstring logPath_;
    inline static std::string procTag_;
    inline static HANDLE logFile_ = INVALID_HANDLE_VALUE;
    inline static DWORD writesSinceCheck_ = 0;

    static HANDLE EnsureLogHandleLocked() {
        if (logFile_ != INVALID_HANDLE_VALUE) {
            if (++writesSinceCheck_ >= 128) {
                writesSinceCheck_ = 0;
                LARGE_INTEGER sz{};
                if (GetFileSizeEx(logFile_, &sz) && sz.QuadPart > 5LL * 1024 * 1024) {
                    CloseHandle(logFile_);
                    logFile_ = INVALID_HANDLE_VALUE;
                    std::wstring rotated = logPath_ + L".1";
                    MoveFileExW(logPath_.c_str(), rotated.c_str(), MOVEFILE_REPLACE_EXISTING);
                }
            }
        }
        if (logFile_ == INVALID_HANDLE_VALUE && !logPath_.empty()) {
            logFile_ = CreateFileW(logPath_.c_str(), FILE_APPEND_DATA,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
            writesSinceCheck_ = 0;
        }
        return logFile_;
    }

    static int ParseLevel(const std::string& level) {
        if (level == "debug" || level == "trace") return 0;
        if (level == "info") return 1;
        if (level == "warn" || level == "warning") return 2;
        if (level == "error") return 3;
        if (level == "off" || level == "none") return 4;
        return 1;
    }

    static std::string CurrentProcName() {
        wchar_t buf[MAX_PATH]{};
        DWORD len = GetModuleFileNameW(nullptr, buf, ARRAYSIZE(buf));
        std::wstring full(buf, len);
        auto slash = full.find_last_of(L"\\/");
        std::wstring base = slash == std::wstring::npos ? full : full.substr(slash + 1);
        return WideToUtf8(base);
    }

public:
    static void Init(const std::string& logLevel) {
        if (!csReady_) {
            InitializeCriticalSection(&cs_);
            csReady_ = true;
        }
        minLevel_.store(ParseLevel(logLevel), std::memory_order_relaxed);
        auto dir = GetDataDirectory();
        if (!dir.empty()) {
            auto logDir = dir + L"\\logs";
            CreateDirectoryW(dir.c_str(), nullptr);
            CreateDirectoryW(logDir.c_str(), nullptr);
            logPath_ = logDir + L"\\proxy.log";
        }
        procTag_ = CurrentProcName() + ":" + std::to_string(GetCurrentProcessId());
    }

    static void SetLevel(const std::string& logLevel) {
        minLevel_.store(ParseLevel(logLevel), std::memory_order_relaxed);
    }

    static void Shutdown() {
        if (!csReady_) return;
        EnterCriticalSection(&cs_);
        if (logFile_ != INVALID_HANDLE_VALUE) {
            CloseHandle(logFile_);
            logFile_ = INVALID_HANDLE_VALUE;
        }
        LeaveCriticalSection(&cs_);
    }

    static void Write(int level, const char* levelName, const std::string& message) {
        if (level < minLevel_.load(std::memory_order_relaxed) || logPath_.empty() || !csReady_) return;
        SYSTEMTIME st{};
        GetLocalTime(&st);
        char line[2048];
        int prefixLen = std::snprintf(
            line, sizeof(line),
            "%04d-%02d-%02d %02d:%02d:%02d.%03d [%s] [%s] ",
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds,
            levelName, procTag_.c_str());
        if (prefixLen <= 0) return;

        std::string payload(line, static_cast<size_t>(prefixLen));
        payload.append(message);
        payload.push_back('\n');

        EnterCriticalSection(&cs_);
        HANDLE file = EnsureLogHandleLocked();
        if (file != INVALID_HANDLE_VALUE) {
            DWORD written{};
            if (!WriteFile(file, payload.data(), static_cast<DWORD>(payload.size()), &written, nullptr)) {
                CloseHandle(logFile_);
                logFile_ = INVALID_HANDLE_VALUE;
            }
        }
        LeaveCriticalSection(&cs_);
    }

    static void Debug(const std::string& msg) { Write(0, "DEBUG", msg); }
    static void Info(const std::string& msg)  { Write(1, "INFO", msg); }
    static void Warn(const std::string& msg)  { Write(2, "WARN", msg); }
    static void Error(const std::string& msg) { Write(3, "ERROR", msg); }
};

} // namespace SnowHalo
