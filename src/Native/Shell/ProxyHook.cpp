#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <mswsock.h>
#include "ProxyHook.h"
#include "HookEngine.h"
#include "../Common/ProxyLogger.h"

#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace SnowHalo::ProxyHook {
namespace {

struct TargetEndpoint {
    bool isDomain = false;
    std::string domain;
    sockaddr_storage addr{};
    int addrLen = 0;
    uint16_t port = 0;
};

struct IocpBinding {
    HANDLE iocp = nullptr;
    ULONG_PTR key = 0;
};

struct ConnectExTask {
    SOCKET socket;
    TargetEndpoint target;
    ProxyConfig cfg;
    PVOID sendBuffer;
    DWORD sendDataLength;
    LPOVERLAPPED callerOverlapped;
};

std::shared_mutex g_cfgLock;
ProxyConfig g_cfg;
ULONGLONG g_lastConfigCheckTick = 0;
FILETIME g_lastConfigMtime{};

std::shared_mutex g_fakeIpLock;
uint32_t g_fakeBaseNet = 0;
uint32_t g_fakeMask = 0;
uint32_t g_fakeNextHost = 10;
std::unordered_map<std::string, uint32_t> g_domainToFakeIp;
std::unordered_map<uint32_t, std::string> g_fakeIpToDomain;
std::mutex g_allocLock;
std::unordered_set<void*> g_fakeAllocs;

std::shared_mutex g_socketStateLock;
std::unordered_map<SOCKET, IocpBinding> g_iocpMap;
std::unordered_map<SOCKET, bool> g_nonBlockingMap;
std::unordered_map<SOCKET, TargetEndpoint> g_peerMap;

// Original function pointers
int (WSAAPI* g_origConnect)(SOCKET, const sockaddr*, int) = nullptr;
int (WSAAPI* g_origWSAConnect)(SOCKET, const sockaddr*, int, LPWSABUF, LPWSABUF, LPQOS, LPQOS) = nullptr;
int (WSAAPI* g_origWSAIoctl)(SOCKET, DWORD, LPVOID, DWORD, LPVOID, DWORD, LPDWORD, LPWSAOVERLAPPED, LPWSAOVERLAPPED_COMPLETION_ROUTINE) = nullptr;
int (WSAAPI* g_origGetAddrInfo)(PCSTR, PCSTR, const ADDRINFOA*, PADDRINFOA*) = nullptr;
int (WSAAPI* g_origGetAddrInfoW)(PCWSTR, PCWSTR, const ADDRINFOW*, PADDRINFOW*) = nullptr;
int (WSAAPI* g_origGetAddrInfoExW)(PCWSTR, PCWSTR, DWORD, LPGUID, const ADDRINFOEXW*, PADDRINFOEXW*, timeval*, LPOVERLAPPED, LPLOOKUPSERVICE_COMPLETION_ROUTINE, LPHANDLE) = nullptr;
void (WSAAPI* g_origFreeAddrInfo)(PADDRINFOA) = nullptr;
void (WSAAPI* g_origFreeAddrInfoW)(PADDRINFOW) = nullptr;
void (WSAAPI* g_origFreeAddrInfoExW)(PADDRINFOEXW) = nullptr;
int (WSAAPI* g_origIoctlSocket)(SOCKET, long, u_long*) = nullptr;
int (WSAAPI* g_origWSAEventSelect)(SOCKET, WSAEVENT, long) = nullptr;
int (WSAAPI* g_origCloseSocket)(SOCKET) = nullptr;
int (WSAAPI* g_origGetPeerName)(SOCKET, sockaddr*, int*) = nullptr;
HANDLE (WINAPI* g_origCreateIoCompletionPort)(HANDLE, HANDLE, ULONG_PTR, DWORD) = nullptr;
LPFN_CONNECTEX g_origConnectEx = nullptr;

void ParseFakeIpCidr(const std::string& cidr) {
    std::string ipPart = cidr;
    int prefix = 15;
    auto slash = cidr.find('/');
    if (slash != std::string::npos) {
        ipPart = cidr.substr(0, slash);
        prefix = std::atoi(cidr.substr(slash + 1).c_str());
    }
    if (prefix < 8 || prefix > 24) prefix = 15;
    in_addr addr{};
    if (inet_pton(AF_INET, ipPart.c_str(), &addr) != 1) {
        inet_pton(AF_INET, "198.18.0.0", &addr);
        prefix = 15;
    }
    uint32_t hostOrder = ntohl(addr.s_addr);
    uint32_t mask = prefix == 0 ? 0 : (~0u << (32 - prefix));
    std::unique_lock lock(g_fakeIpLock);
    uint32_t nextBase = hostOrder & mask;
    if (g_fakeBaseNet != nextBase || g_fakeMask != mask) {
        g_fakeBaseNet = nextBase;
        g_fakeMask = mask;
        g_fakeNextHost = 10;
        g_domainToFakeIp.clear();
        g_fakeIpToDomain.clear();
    }
}

void MaybeReloadConfig() {
    ULONGLONG now = GetTickCount64();
    if (now - g_lastConfigCheckTick < 1500) return;
    g_lastConfigCheckTick = now;
    auto path = GetDefaultProxyConfigPath();
    if (path.empty()) return;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) return;
    if (fad.ftLastWriteTime.dwLowDateTime == g_lastConfigMtime.dwLowDateTime &&
        fad.ftLastWriteTime.dwHighDateTime == g_lastConfigMtime.dwHighDateTime) {
        return;
    }
    g_lastConfigMtime = fad.ftLastWriteTime;
    ProxyConfig loaded = LoadProxyConfig(path);
    ProxyLogger::SetLevel(loaded.logLevel);
    ParseFakeIpCidr(loaded.fakeIpCidr);
    std::unique_lock lock(g_cfgLock);
    g_cfg = std::move(loaded);
}

ProxyConfig CurrentConfig() {
    MaybeReloadConfig();
    std::shared_lock lock(g_cfgLock);
    return g_cfg;
}

bool IsNumericIpLiteral(const std::string& host) {
    in_addr v4{};
    in6_addr v6{};
    if (inet_pton(AF_INET, host.c_str(), &v4) == 1) return true;
    std::string trimmed = host;
    if (!trimmed.empty() && trimmed.front() == '[' && trimmed.back() == ']') {
        trimmed = trimmed.substr(1, trimmed.size() - 2);
    }
    auto pct = trimmed.find('%');
    if (pct != std::string::npos) trimmed = trimmed.substr(0, pct);
    return inet_pton(AF_INET6, trimmed.c_str(), &v6) == 1;
}

bool ShouldSkipFakeIpHost(const std::string& host) {
    if (host.empty() || IsNumericIpLiteral(host)) return true;
    std::string low = ToLowerAscii(host);
    if (low == "localhost" || low.ends_with(".localhost") || low.ends_with(".local") || low.ends_with(".internal")) {
        return true;
    }
    return false;
}

bool IsFakeIpV4(uint32_t netOrderIp, std::string& outDomain) {
    uint32_t hostOrder = ntohl(netOrderIp);
    std::shared_lock lock(g_fakeIpLock);
    if (g_fakeMask == 0 || (hostOrder & g_fakeMask) != g_fakeBaseNet) return false;
    auto it = g_fakeIpToDomain.find(netOrderIp);
    if (it == g_fakeIpToDomain.end()) return false;
    outDomain = it->second;
    return true;
}

uint32_t AllocateFakeIpV4(const std::string& domain) {
    std::string low = ToLowerAscii(domain);
    {
        std::shared_lock lock(g_fakeIpLock);
        auto it = g_domainToFakeIp.find(low);
        if (it != g_domainToFakeIp.end()) return it->second;
    }
    std::unique_lock lock(g_fakeIpLock);
    auto it = g_domainToFakeIp.find(low);
    if (it != g_domainToFakeIp.end()) return it->second;
    uint32_t maxHost = (~g_fakeMask) - 2;
    if (g_fakeNextHost > maxHost) g_fakeNextHost = 10;
    uint32_t ipHost = g_fakeBaseNet | (g_fakeNextHost++);
    uint32_t ipNet = htonl(ipHost);
    g_domainToFakeIp[low] = ipNet;
    g_fakeIpToDomain[ipNet] = low;
    return ipNet;
}

bool IsLoopbackOrZeroV4(uint32_t hostIp) {
    return (hostIp >> 24) == 127 || hostIp == 0;
}

bool IsPrivateOrLinkLocalV4(uint32_t hostIp) {
    uint8_t a = static_cast<uint8_t>((hostIp >> 24) & 0xFF);
    uint8_t b = static_cast<uint8_t>((hostIp >> 16) & 0xFF);
    if (a == 10) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 192 && b == 168) return true;
    if (a == 169 && b == 254) return true;
    if (a == 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
}

bool IsV4MappedV6(const in6_addr& a6, uint32_t& outV4Net) {
    static const uint8_t prefix[12]{0,0,0,0,0,0,0,0,0,0,0xFF,0xFF};
    if (std::memcmp(a6.s6_addr, prefix, 12) == 0) {
        std::memcpy(&outV4Net, a6.s6_addr + 12, 4);
        return true;
    }
    return false;
}

bool IsLoopbackOrZeroV6(const in6_addr& a6) {
    static const uint8_t loopback[16]{0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1};
    static const uint8_t zero[16]{};
    return std::memcmp(a6.s6_addr, loopback, 16) == 0 || std::memcmp(a6.s6_addr, zero, 16) == 0;
}

bool IsPrivateV6(const in6_addr& a6) {
    if ((a6.s6_addr[0] & 0xFE) == 0xFC) return true; // fc00::/7
    if (a6.s6_addr[0] == 0xFE && (a6.s6_addr[1] & 0xC0) == 0x80) return true; // fe80::/10
    return false;
}

enum class RouteAction { Direct, Proxy, Block };

RouteAction DecideRoute(const sockaddr* name, int namelen, const ProxyConfig& cfg, TargetEndpoint& outTarget) {
    if (!cfg.enabled || !name) return RouteAction::Direct;
    outTarget = TargetEndpoint{};
    std::memcpy(&outTarget.addr, name, (std::min)(static_cast<size_t>(namelen), sizeof(outTarget.addr)));
    outTarget.addrLen = namelen;

    bool isV4 = false;
    uint32_t v4Net = 0;
    if (name->sa_family == AF_INET && namelen >= static_cast<int>(sizeof(sockaddr_in))) {
        auto sin = reinterpret_cast<const sockaddr_in*>(name);
        isV4 = true;
        v4Net = sin->sin_addr.s_addr;
        outTarget.port = ntohs(sin->sin_port);
    } else if (name->sa_family == AF_INET6 && namelen >= static_cast<int>(sizeof(sockaddr_in6))) {
        auto sin6 = reinterpret_cast<const sockaddr_in6*>(name);
        outTarget.port = ntohs(sin6->sin6_port);
        if (IsV4MappedV6(sin6->sin6_addr, v4Net)) {
            isV4 = true;
        } else {
            if (IsLoopbackOrZeroV6(sin6->sin6_addr)) return RouteAction::Direct;
            if (cfg.bypassPrivate && IsPrivateV6(sin6->sin6_addr)) return RouteAction::Direct;
            if (cfg.ipv6Mode == "block") return RouteAction::Block;
            if (cfg.ipv6Mode == "direct") return RouteAction::Direct;
        }
    } else {
        return RouteAction::Direct;
    }

    if (isV4) {
        std::string domain;
        if (IsFakeIpV4(v4Net, domain)) {
            outTarget.isDomain = true;
            outTarget.domain = domain;
        } else {
            uint32_t hostIp = ntohl(v4Net);
            if (IsLoopbackOrZeroV4(hostIp)) return RouteAction::Direct;
            if (cfg.bypassPrivate && IsPrivateOrLinkLocalV4(hostIp)) return RouteAction::Direct;
        }
    }

    if (outTarget.port == 0) return RouteAction::Direct;
    if (!cfg.allowedPorts.empty()) {
        bool allowed = false;
        for (uint16_t p : cfg.allowedPorts) {
            if (p == outTarget.port) { allowed = true; break; }
        }
        if (!allowed) return RouteAction::Direct;
    }
    return RouteAction::Proxy;
}

std::string FormatTarget(const TargetEndpoint& t) {
    if (t.isDomain) return t.domain + ":" + std::to_string(t.port);
    char buf[INET6_ADDRSTRLEN]{};
    if (t.addr.ss_family == AF_INET) {
        auto sin = reinterpret_cast<const sockaddr_in*>(&t.addr);
        inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf));
        return std::string(buf) + ":" + std::to_string(t.port);
    }
    if (t.addr.ss_family == AF_INET6) {
        auto sin6 = reinterpret_cast<const sockaddr_in6*>(&t.addr);
        uint32_t v4Net = 0;
        if (IsV4MappedV6(sin6->sin6_addr, v4Net)) {
            in_addr a{}; a.s_addr = v4Net;
            inet_ntop(AF_INET, &a, buf, sizeof(buf));
            return std::string(buf) + ":" + std::to_string(t.port);
        }
        inet_ntop(AF_INET6, &sin6->sin6_addr, buf, sizeof(buf));
        return "[" + std::string(buf) + "]:" + std::to_string(t.port);
    }
    return "unknown";
}

std::string Base64Encode(const std::string& input) {
    static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    int val = 0, valb = -6;
    for (unsigned char c : input) {
        val = (val << 8) + c;
        valb += 8;
        while (valb >= 0) {
            out.push_back(tbl[(val >> valb) & 0x3F]);
            valb -= 6;
        }
    }
    if (valb > -6) out.push_back(tbl[((val << 8) >> (valb + 8)) & 0x3F]);
    while (out.size() % 4) out.push_back('=');
    return out;
}

bool ResolveProxyEndpoint(const ProxyConfig& cfg, int familyHint, sockaddr_storage& outAddr, int& outLen) {
    ADDRINFOA hints{};
    hints.ai_family = familyHint == AF_INET6 ? AF_UNSPEC : AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    std::string portStr = std::to_string(cfg.port);
    PADDRINFOA res = nullptr;
    auto realGetAddr = g_origGetAddrInfo ? g_origGetAddrInfo : getaddrinfo;
    auto realFreeAddr = g_origFreeAddrInfo ? g_origFreeAddrInfo : freeaddrinfo;
    if (realGetAddr(cfg.host.c_str(), portStr.c_str(), &hints, &res) != 0 || !res) {
        hints.ai_family = AF_UNSPEC;
        if (realGetAddr(cfg.host.c_str(), portStr.c_str(), &hints, &res) != 0 || !res) {
            return false;
        }
    }
    bool copied = false;
    for (PADDRINFOA cur = res; cur; cur = cur->ai_next) {
        if (cur->ai_family == familyHint || familyHint == AF_UNSPEC) {
            std::memcpy(&outAddr, cur->ai_addr, cur->ai_addrlen);
            outLen = static_cast<int>(cur->ai_addrlen);
            copied = true;
            break;
        }
    }
    if (!copied && res) {
        std::memcpy(&outAddr, res->ai_addr, res->ai_addrlen);
        outLen = static_cast<int>(res->ai_addrlen);
        copied = true;
    }
    realFreeAddr(res);
    return copied;
}

// Convert sockaddr_in to IPv4-mapped sockaddr_in6 if the socket was created as AF_INET6 dual-stack.
bool AdaptProxyAddrForSocket(SOCKET s, sockaddr_storage& proxyAddr, int& proxyLen) {
    WSAPROTOCOL_INFOW info{};
    int infoLen = sizeof(info);
    if (getsockopt(s, SOL_SOCKET, SO_PROTOCOL_INFOW, reinterpret_cast<char*>(&info), &infoLen) != 0)
        return true;
    if (info.iAddressFamily == AF_INET6 && proxyAddr.ss_family == AF_INET) {
        auto sin = reinterpret_cast<const sockaddr_in*>(&proxyAddr);
        sockaddr_in6 mapped{};
        mapped.sin6_family = AF_INET6;
        mapped.sin6_port = sin->sin_port;
        mapped.sin6_addr.s6_addr[10] = 0xFF;
        mapped.sin6_addr.s6_addr[11] = 0xFF;
        std::memcpy(mapped.sin6_addr.s6_addr + 12, &sin->sin_addr, 4);
        std::memcpy(&proxyAddr, &mapped, sizeof(mapped));
        proxyLen = sizeof(mapped);
    }
    return true;
}

// Synchronous I/O using OVERLAPPED.hEvent | 1 so IOCP handles on `s` never receive spurious handshake completions.
bool SendAllOob(SOCKET s, const char* data, size_t len, int timeoutMs, HANDLE ev) {
    size_t sentTotal = 0;
    while (sentTotal < len) {
        ResetEvent(ev);
        OVERLAPPED ov{};
        ov.hEvent = reinterpret_cast<HANDLE>(reinterpret_cast<ULONG_PTR>(ev) | 1);
        WSABUF buf{ static_cast<ULONG>(len - sentTotal), const_cast<CHAR*>(data + sentTotal) };
        DWORD bytes = 0;
        int rc = WSASend(s, &buf, 1, &bytes, 0, &ov, nullptr);
        if (rc == SOCKET_ERROR) {
            if (WSAGetLastError() != WSA_IO_PENDING) return false;
            if (WaitForSingleObject(ev, static_cast<DWORD>(timeoutMs)) != WAIT_OBJECT_0) {
                CancelIoEx(reinterpret_cast<HANDLE>(s), &ov);
                return false;
            }
            DWORD flags = 0;
            if (!WSAGetOverlappedResult(s, &ov, &bytes, FALSE, &flags)) return false;
        }
        if (bytes == 0) return false;
        sentTotal += bytes;
    }
    return true;
}

bool RecvExactOob(SOCKET s, char* out, size_t len, int timeoutMs, HANDLE ev) {
    size_t gotTotal = 0;
    while (gotTotal < len) {
        ResetEvent(ev);
        OVERLAPPED ov{};
        ov.hEvent = reinterpret_cast<HANDLE>(reinterpret_cast<ULONG_PTR>(ev) | 1);
        WSABUF buf{ static_cast<ULONG>(len - gotTotal), out + gotTotal };
        DWORD bytes = 0, flags = 0;
        int rc = WSARecv(s, &buf, 1, &bytes, &flags, &ov, nullptr);
        if (rc == SOCKET_ERROR) {
            if (WSAGetLastError() != WSA_IO_PENDING) return false;
            if (WaitForSingleObject(ev, static_cast<DWORD>(timeoutMs)) != WAIT_OBJECT_0) {
                CancelIoEx(reinterpret_cast<HANDLE>(s), &ov);
                return false;
            }
            if (!WSAGetOverlappedResult(s, &ov, &bytes, FALSE, &flags)) return false;
        }
        if (bytes == 0) return false;
        gotTotal += bytes;
    }
    return true;
}

bool RecvHttpHeadersOob(SOCKET s, std::string& headerBuf, int timeoutMs, HANDLE ev) {
    headerBuf.clear();
    char ch = 0;
    while (headerBuf.size() < 8192) {
        if (!RecvExactOob(s, &ch, 1, timeoutMs, ev)) return false;
        headerBuf.push_back(ch);
        if (headerBuf.size() >= 4 && headerBuf.compare(headerBuf.size() - 4, 4, "\r\n\r\n") == 0) {
            return true;
        }
    }
    return false;
}

bool PerformSocks5Handshake(SOCKET s, const TargetEndpoint& target, const ProxyConfig& cfg, HANDLE ev) {
    bool hasAuth = !cfg.username.empty() || !cfg.password.empty();
    uint8_t greet[4]{0x05, static_cast<uint8_t>(hasAuth ? 2 : 1), 0x00, 0x02};
    if (!SendAllOob(s, reinterpret_cast<const char*>(greet), hasAuth ? 4 : 3, cfg.sendTimeoutMs, ev)) return false;

    uint8_t methodRep[2]{};
    if (!RecvExactOob(s, reinterpret_cast<char*>(methodRep), 2, cfg.recvTimeoutMs, ev)) return false;
    if (methodRep[0] != 0x05 || methodRep[1] == 0xFF) return false;

    if (methodRep[1] == 0x02) {
        if (!hasAuth || cfg.username.size() > 255 || cfg.password.size() > 255) return false;
        std::vector<uint8_t> auth;
        auth.push_back(0x01);
        auth.push_back(static_cast<uint8_t>(cfg.username.size()));
        auth.insert(auth.end(), cfg.username.begin(), cfg.username.end());
        auth.push_back(static_cast<uint8_t>(cfg.password.size()));
        auth.insert(auth.end(), cfg.password.begin(), cfg.password.end());
        if (!SendAllOob(s, reinterpret_cast<const char*>(auth.data()), auth.size(), cfg.sendTimeoutMs, ev)) return false;
        uint8_t authRep[2]{};
        if (!RecvExactOob(s, reinterpret_cast<char*>(authRep), 2, cfg.recvTimeoutMs, ev)) return false;
        if (authRep[1] != 0x00) return false;
    } else if (methodRep[1] != 0x00) {
        return false;
    }

    std::vector<uint8_t> req{0x05, 0x01, 0x00};
    if (target.isDomain && target.domain.size() <= 255) {
        req.push_back(0x03);
        req.push_back(static_cast<uint8_t>(target.domain.size()));
        req.insert(req.end(), target.domain.begin(), target.domain.end());
    } else if (target.addr.ss_family == AF_INET) {
        auto sin = reinterpret_cast<const sockaddr_in*>(&target.addr);
        req.push_back(0x01);
        const uint8_t* p = reinterpret_cast<const uint8_t*>(&sin->sin_addr);
        req.insert(req.end(), p, p + 4);
    } else if (target.addr.ss_family == AF_INET6) {
        auto sin6 = reinterpret_cast<const sockaddr_in6*>(&target.addr);
        uint32_t v4Net = 0;
        if (IsV4MappedV6(sin6->sin6_addr, v4Net)) {
            req.push_back(0x01);
            const uint8_t* p = reinterpret_cast<const uint8_t*>(&v4Net);
            req.insert(req.end(), p, p + 4);
        } else {
            req.push_back(0x04);
            req.insert(req.end(), sin6->sin6_addr.s6_addr, sin6->sin6_addr.s6_addr + 16);
        }
    } else {
        return false;
    }
    uint16_t portBe = htons(target.port);
    req.push_back(static_cast<uint8_t>(portBe & 0xFF));
    req.push_back(static_cast<uint8_t>((portBe >> 8) & 0xFF));

    if (!SendAllOob(s, reinterpret_cast<const char*>(req.data()), req.size(), cfg.sendTimeoutMs, ev)) return false;

    uint8_t hdr[4]{};
    if (!RecvExactOob(s, reinterpret_cast<char*>(hdr), 4, cfg.recvTimeoutMs, ev)) return false;
    if (hdr[0] != 0x05 || hdr[1] != 0x00) return false;

    size_t tailLen = 0;
    if (hdr[3] == 0x01) tailLen = 4 + 2;
    else if (hdr[3] == 0x04) tailLen = 16 + 2;
    else if (hdr[3] == 0x03) {
        uint8_t domLen = 0;
        if (!RecvExactOob(s, reinterpret_cast<char*>(&domLen), 1, cfg.recvTimeoutMs, ev)) return false;
        tailLen = domLen + 2;
    } else {
        return false;
    }
    std::vector<uint8_t> discard(tailLen);
    return RecvExactOob(s, reinterpret_cast<char*>(discard.data()), tailLen, cfg.recvTimeoutMs, ev);
}

bool PerformHttpConnectHandshake(SOCKET s, const TargetEndpoint& target, const ProxyConfig& cfg, HANDLE ev) {
    std::string hostPort;
    if (target.isDomain) {
        hostPort = target.domain + ":" + std::to_string(target.port);
    } else {
        hostPort = FormatTarget(target);
    }
    std::string req = "CONNECT " + hostPort + " HTTP/1.1\r\nHost: " + hostPort + "\r\nProxy-Connection: Keep-Alive\r\n";
    if (!cfg.username.empty() || !cfg.password.empty()) {
        req += "Proxy-Authorization: Basic " + Base64Encode(cfg.username + ":" + cfg.password) + "\r\n";
    }
    req += "\r\n";
    if (!SendAllOob(s, req.data(), req.size(), cfg.sendTimeoutMs, ev)) return false;

    std::string resp;
    if (!RecvHttpHeadersOob(s, resp, cfg.recvTimeoutMs, ev)) return false;
    auto sp = resp.find(' ');
    if (sp == std::string::npos || sp + 4 > resp.size()) return false;
    return resp[sp + 1] == '2' && std::isdigit(static_cast<unsigned char>(resp[sp + 2])) &&
           std::isdigit(static_cast<unsigned char>(resp[sp + 3]));
}

bool PerformProxyHandshake(SOCKET s, const TargetEndpoint& target, const ProxyConfig& cfg, HANDLE ev) {
    if (cfg.type == "http") return PerformHttpConnectHandshake(s, target, cfg, ev);
    return PerformSocks5Handshake(s, target, cfg, ev);
}

bool ConnectAndHandshakeSync(SOCKET s, const TargetEndpoint& target, const ProxyConfig& cfg, int& outErr) {
    sockaddr_storage proxyAddr{};
    int proxyLen = 0;
    if (!ResolveProxyEndpoint(cfg, target.addr.ss_family, proxyAddr, proxyLen)) {
        outErr = WSAEHOSTUNREACH;
        return false;
    }
    AdaptProxyAddrForSocket(s, proxyAddr, proxyLen);

    auto realConnect = g_origConnect ? g_origConnect : connect;
    auto realIoctl = g_origIoctlSocket ? g_origIoctlSocket : ioctlsocket;

    bool wasNonBlocking = false;
    {
        std::shared_lock lock(g_socketStateLock);
        auto it = g_nonBlockingMap.find(s);
        if (it != g_nonBlockingMap.end()) wasNonBlocking = it->second;
    }

    u_long nb = 1;
    realIoctl(s, FIONBIO, &nb);
    int rc = realConnect(s, reinterpret_cast<const sockaddr*>(&proxyAddr), proxyLen);
    if (rc == SOCKET_ERROR) {
        int err = WSAGetLastError();
        if (err != WSAEWOULDBLOCK && err != WSAEINPROGRESS) {
            outErr = err;
            if (!wasNonBlocking) { u_long b = 0; realIoctl(s, FIONBIO, &b); }
            return false;
        }
        fd_set wfds{}, efds{};
        FD_ZERO(&wfds); FD_ZERO(&efds);
        FD_SET(s, &wfds); FD_SET(s, &efds);
        timeval tv{ cfg.connectTimeoutMs / 1000, (cfg.connectTimeoutMs % 1000) * 1000 };
        int sel = select(0, nullptr, &wfds, &efds, &tv);
        if (sel <= 0) {
            outErr = sel == 0 ? WSAETIMEDOUT : WSAGetLastError();
            if (!wasNonBlocking) { u_long b = 0; realIoctl(s, FIONBIO, &b); }
            return false;
        }
        int soErr = 0;
        int optLen = sizeof(soErr);
        getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&soErr), &optLen);
        if (soErr != 0) {
            outErr = soErr;
            if (!wasNonBlocking) { u_long b = 0; realIoctl(s, FIONBIO, &b); }
            return false;
        }
    }

    HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    bool ok = ev && PerformProxyHandshake(s, target, cfg, ev);
    if (ev) CloseHandle(ev);
    if (!wasNonBlocking) { u_long b = 0; realIoctl(s, FIONBIO, &b); }

    if (!ok) {
        outErr = WSAECONNREFUSED;
        return false;
    }
    {
        std::unique_lock lock(g_socketStateLock);
        g_peerMap[s] = target;
    }
    return true;
}

VOID CALLBACK RunConnectExTask(PTP_CALLBACK_INSTANCE, PVOID param, PTP_WORK work) {
    CloseThreadpoolWork(work);
    std::unique_ptr<ConnectExTask> task(static_cast<ConnectExTask*>(param));

    bool ok = false;
    DWORD bytesTransferred = 0;
    HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);

    if (ev) {
        sockaddr_storage proxyAddr{};
        int proxyLen = 0;
        if (ResolveProxyEndpoint(task->cfg, task->target.addr.ss_family, proxyAddr, proxyLen)) {
            AdaptProxyAddrForSocket(task->socket, proxyAddr, proxyLen);
            OVERLAPPED ov{};
            ov.hEvent = reinterpret_cast<HANDLE>(reinterpret_cast<ULONG_PTR>(ev) | 1);
            DWORD sentUnused = 0;
            BOOL rc = g_origConnectEx(task->socket, reinterpret_cast<const sockaddr*>(&proxyAddr), proxyLen,
                                      nullptr, 0, &sentUnused, &ov);
            if (!rc && WSAGetLastError() == WSA_IO_PENDING) {
                if (WaitForSingleObject(ev, static_cast<DWORD>(task->cfg.connectTimeoutMs)) == WAIT_OBJECT_0) {
                    DWORD flags = 0;
                    rc = WSAGetOverlappedResult(task->socket, &ov, &sentUnused, FALSE, &flags);
                } else {
                    CancelIoEx(reinterpret_cast<HANDLE>(task->socket), &ov);
                }
            }
            if (rc && PerformProxyHandshake(task->socket, task->target, task->cfg, ev)) {
                ok = true;
                if (task->sendBuffer && task->sendDataLength > 0) {
                    if (SendAllOob(task->socket, static_cast<const char*>(task->sendBuffer),
                                   task->sendDataLength, task->cfg.sendTimeoutMs, ev)) {
                        bytesTransferred = task->sendDataLength;
                    } else {
                        ok = false;
                    }
                }
            }
        }
        CloseHandle(ev);
    }

    if (ok) {
        if (task->cfg.trafficLogging) {
            ProxyLogger::Info("PROXY (" + task->cfg.type + ") " + FormatTarget(task->target) +
                              " -> " + task->cfg.host + ":" + std::to_string(task->cfg.port));
        }
        std::unique_lock lock(g_socketStateLock);
        g_peerMap[task->socket] = task->target;
    } else {
        ProxyLogger::Warn("PROXY FAIL (" + task->cfg.type + ") " + FormatTarget(task->target) +
                          " via " + task->cfg.host + ":" + std::to_string(task->cfg.port));
    }

    IocpBinding binding{};
    {
        std::shared_lock lock(g_socketStateLock);
        auto it = g_iocpMap.find(task->socket);
        if (it != g_iocpMap.end()) binding = it->second;
    }

    if (task->callerOverlapped) {
        task->callerOverlapped->Internal = ok ? 0 : static_cast<ULONG_PTR>(0xC0000236L); // STATUS_CONNECTION_REFUSED
        task->callerOverlapped->InternalHigh = bytesTransferred;
        if (binding.iocp) {
            PostQueuedCompletionStatus(binding.iocp, bytesTransferred, binding.key, task->callerOverlapped);
        } else if (task->callerOverlapped->hEvent &&
                   task->callerOverlapped->hEvent != INVALID_HANDLE_VALUE) {
            HANDLE rawEv = reinterpret_cast<HANDLE>(
                reinterpret_cast<ULONG_PTR>(task->callerOverlapped->hEvent) & ~static_cast<ULONG_PTR>(1));
            SetEvent(rawEv);
        }
    }
}

BOOL PASCAL HookedConnectEx(
    SOCKET s, const sockaddr* name, int namelen,
    PVOID lpSendBuffer, DWORD dwSendDataLength, LPDWORD lpdwBytesSent, LPOVERLAPPED lpOverlapped)
{
    auto cfg = CurrentConfig();
    TargetEndpoint target;
    RouteAction action = DecideRoute(name, namelen, cfg, target);

    if (action == RouteAction::Block) {
        WSASetLastError(WSAEACCES);
        return FALSE;
    }
    if (action == RouteAction::Direct) {
        if (cfg.trafficLogging && name) {
            TargetEndpoint dbg;
            std::memcpy(&dbg.addr, name, (std::min)(static_cast<size_t>(namelen), sizeof(dbg.addr)));
            dbg.port = name->sa_family == AF_INET
                ? ntohs(reinterpret_cast<const sockaddr_in*>(name)->sin_port)
                : name->sa_family == AF_INET6 ? ntohs(reinterpret_cast<const sockaddr_in6*>(name)->sin6_port) : 0;
            if (dbg.port != 0) ProxyLogger::Debug("DIRECT " + FormatTarget(dbg));
        }
        return g_origConnectEx(s, name, namelen, lpSendBuffer, dwSendDataLength, lpdwBytesSent, lpOverlapped);
    }

    if (!lpOverlapped) {
        int err = 0;
        if (!ConnectAndHandshakeSync(s, target, cfg, err)) {
            WSASetLastError(err);
            return FALSE;
        }
        if (lpSendBuffer && dwSendDataLength > 0) {
            HANDLE ev = CreateEventW(nullptr, TRUE, FALSE, nullptr);
            bool sent = ev && SendAllOob(s, static_cast<const char*>(lpSendBuffer), dwSendDataLength, cfg.sendTimeoutMs, ev);
            if (ev) CloseHandle(ev);
            if (!sent) { WSASetLastError(WSAECONNABORTED); return FALSE; }
            if (lpdwBytesSent) *lpdwBytesSent = dwSendDataLength;
        }
        return TRUE;
    }

    auto task = new ConnectExTask{s, target, cfg, lpSendBuffer, dwSendDataLength, lpOverlapped};
    PTP_WORK work = CreateThreadpoolWork(RunConnectExTask, task, nullptr);
    if (!work) {
        delete task;
        WSASetLastError(WSAENOBUFS);
        return FALSE;
    }
    SubmitThreadpoolWork(work);
    WSASetLastError(WSA_IO_PENDING);
    return FALSE;
}

int WSAAPI HookedConnect(SOCKET s, const sockaddr* name, int namelen) {
    auto realFn = g_origConnect ? g_origConnect : connect;
    auto cfg = CurrentConfig();
    TargetEndpoint target;
    RouteAction action = DecideRoute(name, namelen, cfg, target);
    if (action == RouteAction::Block) {
        WSASetLastError(WSAEACCES);
        return SOCKET_ERROR;
    }
    if (action == RouteAction::Direct) {
        return realFn(s, name, namelen);
    }
    int err = 0;
    if (!ConnectAndHandshakeSync(s, target, cfg, err)) {
        ProxyLogger::Warn("PROXY FAIL (" + cfg.type + ") " + FormatTarget(target));
        WSASetLastError(err);
        return SOCKET_ERROR;
    }
    if (cfg.trafficLogging) {
        ProxyLogger::Info("PROXY (" + cfg.type + ") " + FormatTarget(target) +
                          " -> " + cfg.host + ":" + std::to_string(cfg.port));
    }
    return 0;
}

int WSAAPI HookedWSAConnect(
    SOCKET s, const sockaddr* name, int namelen,
    LPWSABUF lpCallerData, LPWSABUF lpCalleeData, LPQOS lpSQOS, LPQOS lpGQOS)
{
    auto realFn = g_origWSAConnect ? g_origWSAConnect : WSAConnect;
    auto cfg = CurrentConfig();
    TargetEndpoint target;
    RouteAction action = DecideRoute(name, namelen, cfg, target);
    if (action == RouteAction::Block) {
        WSASetLastError(WSAEACCES);
        return SOCKET_ERROR;
    }
    if (action == RouteAction::Direct) {
        return realFn(s, name, namelen, lpCallerData, lpCalleeData, lpSQOS, lpGQOS);
    }
    return HookedConnect(s, name, namelen);
}

int WSAAPI HookedWSAIoctl(
    SOCKET s, DWORD dwIoControlCode,
    LPVOID lpvInBuffer, DWORD cbInBuffer,
    LPVOID lpvOutBuffer, DWORD cbOutBuffer,
    LPDWORD lpcbBytesReturned, LPWSAOVERLAPPED lpOverlapped,
    LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine)
{
    auto realFn = g_origWSAIoctl ? g_origWSAIoctl : WSAIoctl;
    int rc = realFn(s, dwIoControlCode, lpvInBuffer, cbInBuffer, lpvOutBuffer, cbOutBuffer,
                    lpcbBytesReturned, lpOverlapped, lpCompletionRoutine);
    if (rc == 0 && dwIoControlCode == SIO_GET_EXTENSION_FUNCTION_POINTER &&
        lpvInBuffer && cbInBuffer >= sizeof(GUID) &&
        lpvOutBuffer && cbOutBuffer >= sizeof(LPFN_CONNECTEX)) {
        static const GUID kConnectExGuid = WSAID_CONNECTEX;
        if (std::memcmp(lpvInBuffer, &kConnectExGuid, sizeof(GUID)) == 0) {
            auto realPtr = *reinterpret_cast<LPFN_CONNECTEX*>(lpvOutBuffer);
            if (realPtr && realPtr != HookedConnectEx) {
                g_origConnectEx = realPtr;
                *reinterpret_cast<LPFN_CONNECTEX*>(lpvOutBuffer) = HookedConnectEx;
            }
        }
    }
    return rc;
}

uint16_t ParseServicePort(const char* service) {
    if (!service || !*service) return 0;
    int p = std::atoi(service);
    if (p > 0 && p <= 65535) return static_cast<uint16_t>(p);
    if (_stricmp(service, "https") == 0) return 443;
    if (_stricmp(service, "http") == 0) return 80;
    return 0;
}

template <typename AddrInfoT>
AddrInfoT* AllocFakeAddrInfo(uint32_t fakeIpNet, uint16_t portHost, int socktype, int protocol) {
    void* mem = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(AddrInfoT) + sizeof(sockaddr_in));
    if (!mem) return nullptr;
    auto ai = static_cast<AddrInfoT*>(mem);
    auto sin = reinterpret_cast<sockaddr_in*>(static_cast<uint8_t*>(mem) + sizeof(AddrInfoT));
    sin->sin_family = AF_INET;
    sin->sin_port = htons(portHost);
    sin->sin_addr.s_addr = fakeIpNet;
    ai->ai_family = AF_INET;
    ai->ai_socktype = socktype ? socktype : SOCK_STREAM;
    ai->ai_protocol = protocol ? protocol : IPPROTO_TCP;
    ai->ai_addrlen = sizeof(sockaddr_in);
    ai->ai_addr = reinterpret_cast<sockaddr*>(sin);
    std::lock_guard lock(g_allocLock);
    g_fakeAllocs.insert(mem);
    return ai;
}

int WSAAPI HookedGetAddrInfo(PCSTR pNodeName, PCSTR pServiceName, const ADDRINFOA* pHints, PADDRINFOA* ppResult) {
    auto realFn = g_origGetAddrInfo ? g_origGetAddrInfo : getaddrinfo;
    auto cfg = CurrentConfig();
    if (cfg.enabled && cfg.fakeIpEnabled && cfg.dnsMode == "fake_ip" &&
        pNodeName && ppResult && !(pHints && (pHints->ai_flags & AI_NUMERICHOST)) &&
        !(pHints && pHints->ai_family == AF_INET6)) {
        std::string host(pNodeName);
        if (!ShouldSkipFakeIpHost(host)) {
            uint32_t fakeIp = AllocateFakeIpV4(host);
            uint16_t port = ParseServicePort(pServiceName);
            auto ai = AllocFakeAddrInfo<ADDRINFOA>(fakeIp, port,
                pHints ? pHints->ai_socktype : SOCK_STREAM, pHints ? pHints->ai_protocol : IPPROTO_TCP);
            if (ai) {
                *ppResult = ai;
                return 0;
            }
        }
    }
    return realFn(pNodeName, pServiceName, pHints, ppResult);
}

int WSAAPI HookedGetAddrInfoW(PCWSTR pNodeName, PCWSTR pServiceName, const ADDRINFOW* pHints, PADDRINFOW* ppResult) {
    auto realFn = g_origGetAddrInfoW ? g_origGetAddrInfoW : GetAddrInfoW;
    auto cfg = CurrentConfig();
    if (cfg.enabled && cfg.fakeIpEnabled && cfg.dnsMode == "fake_ip" &&
        pNodeName && ppResult && !(pHints && (pHints->ai_flags & AI_NUMERICHOST)) &&
        !(pHints && pHints->ai_family == AF_INET6)) {
        std::string host = WideToUtf8(pNodeName);
        if (!ShouldSkipFakeIpHost(host)) {
            uint32_t fakeIp = AllocateFakeIpV4(host);
            std::string svc = pServiceName ? WideToUtf8(pServiceName) : "";
            uint16_t port = ParseServicePort(svc.c_str());
            auto ai = AllocFakeAddrInfo<ADDRINFOW>(fakeIp, port,
                pHints ? pHints->ai_socktype : SOCK_STREAM, pHints ? pHints->ai_protocol : IPPROTO_TCP);
            if (ai) {
                *ppResult = ai;
                return 0;
            }
        }
    }
    return realFn(pNodeName, pServiceName, pHints, ppResult);
}

int WSAAPI HookedGetAddrInfoExW(
    PCWSTR pName, PCWSTR pServiceName, DWORD dwNameSpace, LPGUID lpNspId,
    const ADDRINFOEXW* hints, PADDRINFOEXW* ppResult, timeval* timeout,
    LPOVERLAPPED lpOverlapped, LPLOOKUPSERVICE_COMPLETION_ROUTINE lpCompletionRoutine, LPHANDLE lpHandle)
{
    auto realFn = g_origGetAddrInfoExW ? g_origGetAddrInfoExW : GetAddrInfoExW;
    auto cfg = CurrentConfig();
    if (!lpOverlapped && cfg.enabled && cfg.fakeIpEnabled && cfg.dnsMode == "fake_ip" &&
        pName && ppResult && !(hints && (hints->ai_flags & AI_NUMERICHOST)) &&
        !(hints && hints->ai_family == AF_INET6)) {
        std::string host = WideToUtf8(pName);
        if (!ShouldSkipFakeIpHost(host)) {
            uint32_t fakeIp = AllocateFakeIpV4(host);
            std::string svc = pServiceName ? WideToUtf8(pServiceName) : "";
            uint16_t port = ParseServicePort(svc.c_str());
            auto ai = AllocFakeAddrInfo<ADDRINFOEXW>(fakeIp, port,
                hints ? hints->ai_socktype : SOCK_STREAM, hints ? hints->ai_protocol : IPPROTO_TCP);
            if (ai) {
                *ppResult = ai;
                return ERROR_SUCCESS;
            }
        }
    }
    return realFn(pName, pServiceName, dwNameSpace, lpNspId, hints, ppResult, timeout, lpOverlapped, lpCompletionRoutine, lpHandle);
}

void WSAAPI HookedFreeAddrInfo(PADDRINFOA pAddrInfo) {
    if (pAddrInfo) {
        std::lock_guard lock(g_allocLock);
        if (g_fakeAllocs.erase(pAddrInfo) > 0) {
            HeapFree(GetProcessHeap(), 0, pAddrInfo);
            return;
        }
    }
    auto realFn = g_origFreeAddrInfo ? g_origFreeAddrInfo : freeaddrinfo;
    realFn(pAddrInfo);
}

void WSAAPI HookedFreeAddrInfoW(PADDRINFOW pAddrInfo) {
    if (pAddrInfo) {
        std::lock_guard lock(g_allocLock);
        if (g_fakeAllocs.erase(pAddrInfo) > 0) {
            HeapFree(GetProcessHeap(), 0, pAddrInfo);
            return;
        }
    }
    auto realFn = g_origFreeAddrInfoW ? g_origFreeAddrInfoW : FreeAddrInfoW;
    realFn(pAddrInfo);
}

void WSAAPI HookedFreeAddrInfoExW(PADDRINFOEXW pAddrInfo) {
    if (pAddrInfo) {
        std::lock_guard lock(g_allocLock);
        if (g_fakeAllocs.erase(pAddrInfo) > 0) {
            HeapFree(GetProcessHeap(), 0, pAddrInfo);
            return;
        }
    }
    auto realFn = g_origFreeAddrInfoExW ? g_origFreeAddrInfoExW : FreeAddrInfoExW;
    realFn(pAddrInfo);
}

int WSAAPI HookedIoctlSocket(SOCKET s, long cmd, u_long* argp) {
    auto realFn = g_origIoctlSocket ? g_origIoctlSocket : ioctlsocket;
    int rc = realFn(s, cmd, argp);
    if (rc == 0 && cmd == FIONBIO && argp) {
        std::unique_lock lock(g_socketStateLock);
        g_nonBlockingMap[s] = (*argp != 0);
    }
    return rc;
}

int WSAAPI HookedWSAEventSelect(SOCKET s, WSAEVENT hEventObject, long lNetworkEvents) {
    auto realFn = g_origWSAEventSelect ? g_origWSAEventSelect : WSAEventSelect;
    int rc = realFn(s, hEventObject, lNetworkEvents);
    if (rc == 0 && lNetworkEvents != 0) {
        std::unique_lock lock(g_socketStateLock);
        g_nonBlockingMap[s] = true;
    }
    return rc;
}

HANDLE WINAPI HookedCreateIoCompletionPort(HANDLE fileHandle, HANDLE existingIocp, ULONG_PTR completionKey, DWORD threads) {
    auto realFn = g_origCreateIoCompletionPort ? g_origCreateIoCompletionPort : CreateIoCompletionPort;
    HANDLE res = realFn(fileHandle, existingIocp, completionKey, threads);
    if (res && fileHandle != INVALID_HANDLE_VALUE) {
        std::unique_lock lock(g_socketStateLock);
        g_iocpMap[reinterpret_cast<SOCKET>(fileHandle)] = {res, completionKey};
    }
    return res;
}

int WSAAPI HookedCloseSocket(SOCKET s) {
    {
        std::unique_lock lock(g_socketStateLock);
        g_iocpMap.erase(s);
        g_nonBlockingMap.erase(s);
        g_peerMap.erase(s);
    }
    auto realFn = g_origCloseSocket ? g_origCloseSocket : closesocket;
    return realFn(s);
}

int WSAAPI HookedGetPeerName(SOCKET s, sockaddr* name, int* namelen) {
    if (name && namelen) {
        std::shared_lock lock(g_socketStateLock);
        auto it = g_peerMap.find(s);
        if (it != g_peerMap.end() && it->second.addrLen > 0) {
            if (*namelen < it->second.addrLen) {
                WSASetLastError(WSAEFAULT);
                return SOCKET_ERROR;
            }
            std::memcpy(name, &it->second.addr, it->second.addrLen);
            *namelen = it->second.addrLen;
            return 0;
        }
    }
    auto realFn = g_origGetPeerName ? g_origGetPeerName : getpeername;
    return realFn(s, name, namelen);
}

bool ShouldHookNetworkInThisProcess() {
    wchar_t path[MAX_PATH]{};
    GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
    std::wstring exe(path);
    auto slash = exe.find_last_of(L"\\/");
    std::string base = ToLowerAscii(WideToUtf8(slash == std::wstring::npos ? exe : exe.substr(slash + 1)));

    if (base == "crashpad_handler.exe" || base == "conhost.exe" || base == "werfault.exe") return false;
    const wchar_t* cmd = GetCommandLineW();
    if (cmd && base == "antigravity.exe") {
        if (wcsstr(cmd, L"--type=gpu-process") ||
            wcsstr(cmd, L"--type=renderer") ||
            wcsstr(cmd, L"--type=crashpad-handler") ||
            wcsstr(cmd, L"--utility-sub-type=audio.mojom.AudioService") ||
            wcsstr(cmd, L"--utility-sub-type=video_capture.mojom.VideoCaptureService")) {
            return false;
        }
    }
    return true;
}

} // namespace

void Register(const ProxyConfig& config) {
    {
        std::unique_lock lock(g_cfgLock);
        g_cfg = config;
    }
    ParseFakeIpCidr(config.fakeIpCidr);

    if (!ShouldHookNetworkInThisProcess()) {
        ProxyLogger::Debug("Skipped WinSock hooks for non-network helper process.");
        return;
    }

    HookEngine::Register("ws2_32.dll", "connect", reinterpret_cast<void*>(HookedConnect), reinterpret_cast<void**>(&g_origConnect));
    HookEngine::Register("ws2_32.dll", "WSAConnect", reinterpret_cast<void*>(HookedWSAConnect), reinterpret_cast<void**>(&g_origWSAConnect));
    HookEngine::Register("ws2_32.dll", "WSAIoctl", reinterpret_cast<void*>(HookedWSAIoctl), reinterpret_cast<void**>(&g_origWSAIoctl));
    HookEngine::Register("ws2_32.dll", "getaddrinfo", reinterpret_cast<void*>(HookedGetAddrInfo), reinterpret_cast<void**>(&g_origGetAddrInfo));
    HookEngine::Register("ws2_32.dll", "GetAddrInfoW", reinterpret_cast<void*>(HookedGetAddrInfoW), reinterpret_cast<void**>(&g_origGetAddrInfoW));
    HookEngine::Register("ws2_32.dll", "GetAddrInfoExW", reinterpret_cast<void*>(HookedGetAddrInfoExW), reinterpret_cast<void**>(&g_origGetAddrInfoExW));
    HookEngine::Register("ws2_32.dll", "freeaddrinfo", reinterpret_cast<void*>(HookedFreeAddrInfo), reinterpret_cast<void**>(&g_origFreeAddrInfo));
    HookEngine::Register("ws2_32.dll", "FreeAddrInfoW", reinterpret_cast<void*>(HookedFreeAddrInfoW), reinterpret_cast<void**>(&g_origFreeAddrInfoW));
    HookEngine::Register("ws2_32.dll", "FreeAddrInfoExW", reinterpret_cast<void*>(HookedFreeAddrInfoExW), reinterpret_cast<void**>(&g_origFreeAddrInfoExW));
    HookEngine::Register("ws2_32.dll", "ioctlsocket", reinterpret_cast<void*>(HookedIoctlSocket), reinterpret_cast<void**>(&g_origIoctlSocket));
    HookEngine::Register("ws2_32.dll", "WSAEventSelect", reinterpret_cast<void*>(HookedWSAEventSelect), reinterpret_cast<void**>(&g_origWSAEventSelect));
    HookEngine::Register("ws2_32.dll", "closesocket", reinterpret_cast<void*>(HookedCloseSocket), reinterpret_cast<void**>(&g_origCloseSocket));
    HookEngine::Register("ws2_32.dll", "getpeername", reinterpret_cast<void*>(HookedGetPeerName), reinterpret_cast<void**>(&g_origGetPeerName));
    HookEngine::Register("kernel32.dll", "CreateIoCompletionPort", reinterpret_cast<void*>(HookedCreateIoCompletionPort), reinterpret_cast<void**>(&g_origCreateIoCompletionPort));

    ProxyLogger::Info("ProxyHook armed (enabled=" + std::string(config.enabled ? "true" : "false") +
                      ", " + config.type + "://" + config.host + ":" + std::to_string(config.port) + ")");
}

void UpdateConfig(const ProxyConfig& config) {
    ParseFakeIpCidr(config.fakeIpCidr);
    std::unique_lock lock(g_cfgLock);
    g_cfg = config;
}

} // namespace SnowHalo::ProxyHook
