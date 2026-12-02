#pragma once
#include "SimpleJson.h"
#include <windows.h>
#include <shlobj.h>
#include <algorithm>
#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

namespace SnowHalo {

struct ProxyConfig {
    bool enabled = false;
    std::string type = "socks5";
    std::string host = "127.0.0.1";
    uint16_t port = 7890;

    int connectTimeoutMs = 5000;
    int sendTimeoutMs = 5000;
    int recvTimeoutMs = 5000;

    bool bypassPrivate = true;

    bool unrestrictedSandbox = true;
    bool markdownContextMenu = true;
    bool contextDisplay = true;
    bool hideVoiceButtons = true;
    bool chineseLocalization = false;
};

inline std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    int len = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (len <= 0) return {};
    std::wstring out(static_cast<size_t>(len), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), len);
    return out;
}

inline std::string WideToUtf8(const std::wstring& w) {
    if (w.empty()) return {};
    int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return {};
    std::string out(static_cast<size_t>(len), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), len, nullptr, nullptr);
    return out;
}

inline std::wstring GetDataDirectory() {
    wchar_t envBuf[32768]{};
    DWORD n = GetEnvironmentVariableW(L"SNOWHALO_DATA_DIR", envBuf, ARRAYSIZE(envBuf));
    if (n > 0 && n < ARRAYSIZE(envBuf)) return std::wstring(envBuf, n);
    PWSTR localAppData = nullptr;
    std::wstring dir;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &localAppData)) && localAppData) {
        dir = std::wstring(localAppData) + L"\\SnowHalo";
        CoTaskMemFree(localAppData);
    }
    return dir;
}

inline std::wstring GetDefaultProxyConfigPath() {
    wchar_t envBuf[32768]{};
    DWORD n = GetEnvironmentVariableW(L"SNOWHALO_CONFIG_PATH", envBuf, ARRAYSIZE(envBuf));
    if (n > 0 && n < ARRAYSIZE(envBuf)) return std::wstring(envBuf, n);
    auto dataDir = GetDataDirectory();
    return dataDir.empty() ? L"" : (dataDir + L"\\proxy-config.json");
}

inline std::string ToLowerAscii(std::string s) {
    for (char& c : s) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return s;
}

inline ProxyConfig LoadProxyConfig(const std::wstring& path = GetDefaultProxyConfigPath()) {
    ProxyConfig cfg;
    if (path.empty()) return cfg;
    std::ifstream stream(path, std::ios::binary);
    if (!stream) return cfg;
    std::string raw((std::istreambuf_iterator<char>(stream)), {});
    Json::Value root;
    if (!Json::Parse(raw, root) || root.kind != Json::Kind::Object) return cfg;

    if (auto p = root.Get("proxy"); p && p->kind == Json::Kind::Object) {
        cfg.enabled = p->Bool("enabled", cfg.enabled);
        cfg.type = ToLowerAscii(p->Str("type", cfg.type));
        if (cfg.type != "http" && cfg.type != "socks5") cfg.type = "socks5";
        cfg.host = p->Str("host", cfg.host);
        int port = p->Int("port", cfg.port);
        if (port > 0 && port <= 65535) cfg.port = static_cast<uint16_t>(port);
    }

    if (auto t = root.Get("timeout"); t && t->kind == Json::Kind::Object) {
        cfg.connectTimeoutMs = (std::max)(500, t->Int("connect", cfg.connectTimeoutMs));
        cfg.sendTimeoutMs = (std::max)(500, t->Int("send", cfg.sendTimeoutMs));
        cfg.recvTimeoutMs = (std::max)(500, t->Int("recv", cfg.recvTimeoutMs));
    }

    if (auto r = root.Get("proxy_rules"); r && r->kind == Json::Kind::Object) {
        if (auto rt = r->Get("routing"); rt && rt->kind == Json::Kind::Object) {
            cfg.bypassPrivate = rt->Bool("use_default_private", cfg.bypassPrivate);
        }
    }

    cfg.unrestrictedSandbox = root.Bool("unrestricted_sandbox", cfg.unrestrictedSandbox);
    if (auto ext = root.Get("extensions"); ext && ext->kind == Json::Kind::Object) {
        cfg.markdownContextMenu = ext->Bool("markdown_context_menu", cfg.markdownContextMenu);
        cfg.contextDisplay = ext->Bool("context_display", cfg.contextDisplay);
        cfg.hideVoiceButtons = ext->Bool("hide_voice_buttons", cfg.hideVoiceButtons);
        cfg.chineseLocalization = ext->Bool("chinese_localization", cfg.chineseLocalization);
    }
    return cfg;
}

} // namespace SnowHalo
