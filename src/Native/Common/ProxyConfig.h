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
    std::string type = "socks5"; // "socks5" or "http"
    std::string host = "127.0.0.1";
    uint16_t port = 7890;
    std::string username;
    std::string password;

    bool fakeIpEnabled = true;
    std::string fakeIpCidr = "198.18.0.0/15";

    int connectTimeoutMs = 5000;
    int sendTimeoutMs = 5000;
    int recvTimeoutMs = 5000;

    bool childInjectionEnabled = true;
    std::string childInjectionMode = "filtered"; // "filtered" or "all"
    std::vector<std::string> targetProcesses{
        "Antigravity.exe", "language_server.exe", "language_server_windows", "node.exe", "agy.exe"
    };
    std::vector<std::string> excludeProcesses{
        "crashpad_handler.exe", "conhost.exe", "WerFault.exe"
    };

    std::vector<uint16_t> allowedPorts{80, 443};
    bool bypassPrivate = true;
    std::string ipv6Mode = "proxy";   // "proxy", "direct", "block"
    std::string dnsMode = "fake_ip";  // "fake_ip", "direct"
    std::string udpMode = "auto";     // "auto", "block"

    std::string logLevel = "info";
    bool trafficLogging = false;

    bool unrestrictedSandbox = true;
    bool overlayEnabled = true;
    std::string overlayPosition = "top-right"; // "top-right", "top-left", "bottom-right"
    std::string accountEmail;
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
        cfg.username = p->Str("username", "");
        cfg.password = p->Str("password", "");
    } else {
        cfg.enabled = root.Bool("enabled", cfg.enabled);
    }

    if (auto f = root.Get("fake_ip"); f && f->kind == Json::Kind::Object) {
        cfg.fakeIpEnabled = f->Bool("enabled", cfg.fakeIpEnabled);
        cfg.fakeIpCidr = f->Str("cidr", cfg.fakeIpCidr);
    }

    if (auto t = root.Get("timeout"); t && t->kind == Json::Kind::Object) {
        cfg.connectTimeoutMs = (std::max)(500, t->Int("connect", cfg.connectTimeoutMs));
        cfg.sendTimeoutMs = (std::max)(500, t->Int("send", cfg.sendTimeoutMs));
        cfg.recvTimeoutMs = (std::max)(500, t->Int("recv", cfg.recvTimeoutMs));
    }

    cfg.childInjectionEnabled = root.Bool("child_injection", cfg.childInjectionEnabled);
    cfg.childInjectionMode = ToLowerAscii(root.Str("child_injection_mode", cfg.childInjectionMode));
    if (auto tp = root.Get("target_processes"); tp && tp->kind == Json::Kind::Array) {
        cfg.targetProcesses.clear();
        for (const auto& item : tp->arrVal) {
            if (item.kind == Json::Kind::String && !item.strVal.empty())
                cfg.targetProcesses.push_back(item.strVal);
        }
    }
    if (auto ep = root.Get("child_injection_exclude"); ep && ep->kind == Json::Kind::Array) {
        cfg.excludeProcesses.clear();
        for (const auto& item : ep->arrVal) {
            if (item.kind == Json::Kind::String && !item.strVal.empty())
                cfg.excludeProcesses.push_back(item.strVal);
        }
    }

    if (auto r = root.Get("proxy_rules"); r && r->kind == Json::Kind::Object) {
        if (auto ap = r->Get("allowed_ports"); ap && ap->kind == Json::Kind::Array) {
            cfg.allowedPorts.clear();
            for (const auto& item : ap->arrVal) {
                if (item.kind == Json::Kind::Number && item.numVal > 0 && item.numVal <= 65535)
                    cfg.allowedPorts.push_back(static_cast<uint16_t>(item.numVal));
            }
        }
        if (auto rt = r->Get("routing"); rt && rt->kind == Json::Kind::Object) {
            cfg.bypassPrivate = rt->Bool("use_default_private", cfg.bypassPrivate);
        } else {
            cfg.bypassPrivate = r->Bool("bypass_private", cfg.bypassPrivate);
        }
        cfg.ipv6Mode = ToLowerAscii(r->Str("ipv6_mode", cfg.ipv6Mode));
        cfg.dnsMode = ToLowerAscii(r->Str("dns_mode", cfg.dnsMode));
        cfg.udpMode = ToLowerAscii(r->Str("udp_mode", cfg.udpMode));
    }

    cfg.logLevel = ToLowerAscii(root.Str("log_level", cfg.logLevel));
    cfg.trafficLogging = root.Bool("traffic_logging", cfg.trafficLogging);
    cfg.unrestrictedSandbox = root.Bool("unrestricted_sandbox", cfg.unrestrictedSandbox);

    if (auto ov = root.Get("overlay"); ov && ov->kind == Json::Kind::Object) {
        cfg.overlayEnabled = ov->Bool("enabled", cfg.overlayEnabled);
        cfg.overlayPosition = ToLowerAscii(ov->Str("position", cfg.overlayPosition));
        cfg.accountEmail = ov->Str("account_email", "");
    }
    return cfg;
}

} // namespace SnowHalo
