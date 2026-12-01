#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include "ProxyBridge.h"

#include <atomic>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace SnowHalo::ProxyBridge {
namespace {

INIT_ONCE g_initOnce = INIT_ONCE_STATIC_INIT;
ProxyConfig g_config;
SOCKET g_listenSock = INVALID_SOCKET;
HANDLE g_acceptThread = nullptr;
std::atomic<bool> g_running{false};
std::atomic<uint16_t> g_port{0};

bool SetSocketTimeouts(SOCKET s, const ProxyConfig& cfg) {
    DWORD rcv = static_cast<DWORD>(cfg.recvTimeoutMs);
    DWORD snd = static_cast<DWORD>(cfg.sendTimeoutMs);
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&rcv), sizeof(rcv));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&snd), sizeof(snd));
    BOOL nodelay = TRUE;
    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));
    return true;
}

bool SendAll(SOCKET s, const char* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        int n = send(s, data + sent, static_cast<int>(len - sent), 0);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

bool RecvExact(SOCKET s, char* out, size_t len) {
    size_t got = 0;
    while (got < len) {
        int n = recv(s, out + got, static_cast<int>(len - got), 0);
        if (n <= 0) return false;
        got += static_cast<size_t>(n);
    }
    return true;
}

bool RecvHttpHead(SOCKET s, std::string& head, std::string& overflow) {
    head.clear();
    overflow.clear();
    char buf[4096];
    while (head.size() < 16384) {
        int n = recv(s, buf, sizeof(buf), 0);
        if (n <= 0) return false;
        size_t oldLen = head.size();
        head.append(buf, static_cast<size_t>(n));
        size_t scanStart = oldLen >= 3 ? oldLen - 3 : 0;
        auto end = head.find("\r\n\r\n", scanStart);
        if (end != std::string::npos) {
            size_t bodyStart = end + 4;
            if (bodyStart < head.size()) {
                overflow = head.substr(bodyStart);
                head.resize(bodyStart);
            }
            return true;
        }
    }
    return false;
}

bool ParseHostPort(const std::string& authority, std::string& host, uint16_t& port, uint16_t defaultPort) {
    host.clear();
    port = defaultPort;
    if (authority.empty()) return false;

    if (authority.front() == '[') {
        auto close = authority.find(']');
        if (close == std::string::npos) return false;
        host = authority.substr(1, close - 1);
        if (close + 1 < authority.size() && authority[close + 1] == ':') {
            int p = std::atoi(authority.substr(close + 2).c_str());
            if (p <= 0 || p > 65535) return false;
            port = static_cast<uint16_t>(p);
        }
        return !host.empty();
    }

    auto colon = authority.rfind(':');
    if (colon != std::string::npos) {
        host = authority.substr(0, colon);
        int p = std::atoi(authority.substr(colon + 1).c_str());
        if (p <= 0 || p > 65535) return false;
        port = static_cast<uint16_t>(p);
        return !host.empty();
    }
    host = authority;
    return !host.empty();
}

SOCKET ConnectTcp(const std::string& host, uint16_t port, const ProxyConfig& cfg) {
    ADDRINFOA hints{};
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    std::string portStr = std::to_string(port);
    PADDRINFOA res = nullptr;
    if (getaddrinfo(host.c_str(), portStr.c_str(), &hints, &res) != 0 || !res) return INVALID_SOCKET;

    SOCKET sock = INVALID_SOCKET;
    for (PADDRINFOA cur = res; cur; cur = cur->ai_next) {
        SOCKET cand = socket(cur->ai_family, cur->ai_socktype, cur->ai_protocol);
        if (cand == INVALID_SOCKET) continue;
        SetSocketTimeouts(cand, cfg);
        if (connect(cand, cur->ai_addr, static_cast<int>(cur->ai_addrlen)) == 0) {
            sock = cand;
            break;
        }
        closesocket(cand);
    }
    freeaddrinfo(res);
    return sock;
}

bool HandshakeSocks5(SOCKET upstream, const std::string& targetHost, uint16_t targetPort) {
    static constexpr uint8_t greet[3]{0x05, 0x01, 0x00};
    if (!SendAll(upstream, reinterpret_cast<const char*>(greet), sizeof(greet))) return false;

    uint8_t methodRep[2]{};
    if (!RecvExact(upstream, reinterpret_cast<char*>(methodRep), 2) || methodRep[0] != 0x05 || methodRep[1] != 0x00) {
        return false;
    }

    std::vector<uint8_t> req{0x05, 0x01, 0x00};
    in_addr v4{};
    in6_addr v6{};
    if (inet_pton(AF_INET, targetHost.c_str(), &v4) == 1) {
        req.push_back(0x01);
        auto p = reinterpret_cast<const uint8_t*>(&v4);
        req.insert(req.end(), p, p + 4);
    } else if (inet_pton(AF_INET6, targetHost.c_str(), &v6) == 1) {
        req.push_back(0x04);
        req.insert(req.end(), v6.s6_addr, v6.s6_addr + 16);
    } else if (targetHost.size() <= 255) {
        req.push_back(0x03);
        req.push_back(static_cast<uint8_t>(targetHost.size()));
        req.insert(req.end(), targetHost.begin(), targetHost.end());
    } else {
        return false;
    }
    uint16_t portBe = htons(targetPort);
    req.push_back(static_cast<uint8_t>(portBe & 0xFF));
    req.push_back(static_cast<uint8_t>((portBe >> 8) & 0xFF));

    if (!SendAll(upstream, reinterpret_cast<const char*>(req.data()), req.size())) return false;

    uint8_t hdr[4]{};
    if (!RecvExact(upstream, reinterpret_cast<char*>(hdr), 4) || hdr[0] != 0x05 || hdr[1] != 0x00) return false;
    size_t tailLen = 0;
    if (hdr[3] == 0x01) tailLen = 6;
    else if (hdr[3] == 0x04) tailLen = 18;
    else if (hdr[3] == 0x03) {
        uint8_t domLen = 0;
        if (!RecvExact(upstream, reinterpret_cast<char*>(&domLen), 1)) return false;
        tailLen = static_cast<size_t>(domLen) + 2;
    } else {
        return false;
    }
    std::vector<uint8_t> tail(tailLen);
    return RecvExact(upstream, reinterpret_cast<char*>(tail.data()), tailLen);
}

bool HandshakeHttpUpstream(SOCKET upstream, const std::string& authority) {
    std::string req = "CONNECT " + authority + " HTTP/1.1\r\nHost: " + authority + "\r\nProxy-Connection: Keep-Alive\r\n\r\n";
    if (!SendAll(upstream, req.data(), req.size())) return false;
    std::string respHead, overflow;
    if (!RecvHttpHead(upstream, respHead, overflow)) return false;
    auto sp = respHead.find(' ');
    return sp != std::string::npos && sp + 4 <= respHead.size() && respHead[sp + 1] == '2';
}

void RelayBidirectional(SOCKET a, SOCKET b) {
    DWORD zero = 0;
    setsockopt(a, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&zero), sizeof(zero));
    setsockopt(b, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&zero), sizeof(zero));

    WSAPOLLFD fds[2]{};
    fds[0].fd = a;
    fds[1].fd = b;
    char buf[16384];
    bool aOpen = true, bOpen = true;

    while (aOpen && bOpen && g_running.load(std::memory_order_relaxed)) {
        fds[0].events = POLLRDNORM;
        fds[1].events = POLLRDNORM;
        fds[0].revents = 0;
        fds[1].revents = 0;
        int rc = WSAPoll(fds, 2, 1000);
        if (rc < 0) break;
        if (rc == 0) continue;

        if (fds[0].revents & (POLLRDNORM | POLLHUP | POLLERR)) {
            int n = recv(a, buf, sizeof(buf), 0);
            if (n <= 0) { shutdown(b, SD_SEND); aOpen = false; }
            else if (!SendAll(b, buf, static_cast<size_t>(n))) break;
        }
        if (fds[1].revents & (POLLRDNORM | POLLHUP | POLLERR)) {
            int n = recv(b, buf, sizeof(buf), 0);
            if (n <= 0) { shutdown(a, SD_SEND); bOpen = false; }
            else if (!SendAll(a, buf, static_cast<size_t>(n))) break;
        }
    }
}

void HandleClient(SOCKET client) {
    SetSocketTimeouts(client, g_config);

    std::string reqHead, overflow;
    if (!RecvHttpHead(client, reqHead, overflow)) {
        closesocket(client);
        return;
    }

    auto lineEnd = reqHead.find("\r\n");
    std::string line = lineEnd == std::string::npos ? reqHead : reqHead.substr(0, lineEnd);
    auto sp1 = line.find(' ');
    auto sp2 = sp1 == std::string::npos ? std::string::npos : line.find(' ', sp1 + 1);
    if (sp1 == std::string::npos || sp2 == std::string::npos) {
        closesocket(client);
        return;
    }

    std::string method = line.substr(0, sp1);
    std::string target = line.substr(sp1 + 1, sp2 - sp1 - 1);
    bool isConnect = _stricmp(method.c_str(), "CONNECT") == 0;

    std::string host;
    uint16_t port = 80;
    std::string forwardHead;
    if (isConnect) {
        if (!ParseHostPort(target, host, port, 443)) { closesocket(client); return; }
    } else {
        auto schemeEnd = target.find("://");
        if (schemeEnd == std::string::npos) { closesocket(client); return; }
        std::string scheme = ToLowerAscii(target.substr(0, schemeEnd));
        uint16_t defPort = scheme == "https" ? 443 : 80;
        size_t authStart = schemeEnd + 3;
        size_t pathPos = target.find('/', authStart);
        std::string authority = pathPos == std::string::npos ? target.substr(authStart) : target.substr(authStart, pathPos - authStart);
        if (!ParseHostPort(authority, host, port, defPort)) { closesocket(client); return; }
        std::string relPath = pathPos == std::string::npos ? "/" : target.substr(pathPos);
        std::string ver = line.substr(sp2 + 1);
        forwardHead = method + " " + relPath + " " + ver + "\r\n";
        if (lineEnd != std::string::npos) forwardHead.append(reqHead, lineEnd + 2, std::string::npos);
    }

    SOCKET upstream = ConnectTcp(g_config.host, static_cast<uint16_t>(g_config.port), g_config);
    if (upstream == INVALID_SOCKET) {
        static constexpr char kErr502[] = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";
        SendAll(client, kErr502, sizeof(kErr502) - 1);
        closesocket(client);
        return;
    }

    if (g_config.type == "http") {
        if (!isConnect) {
            if (SendAll(upstream, reqHead.data(), reqHead.size()) &&
                (overflow.empty() || SendAll(upstream, overflow.data(), overflow.size()))) {
                RelayBidirectional(client, upstream);
            }
            closesocket(upstream);
            closesocket(client);
            return;
        }
        if (!HandshakeHttpUpstream(upstream, host + ":" + std::to_string(port))) {
            static constexpr char kErr502[] = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";
            SendAll(client, kErr502, sizeof(kErr502) - 1);
            closesocket(upstream);
            closesocket(client);
            return;
        }
    } else if (!HandshakeSocks5(upstream, host, port)) {
        static constexpr char kErr502[] = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";
        SendAll(client, kErr502, sizeof(kErr502) - 1);
        closesocket(upstream);
        closesocket(client);
        return;
    }

    if (isConnect) {
        static constexpr char kOk200[] = "HTTP/1.1 200 Connection Established\r\n\r\n";
        if (!SendAll(client, kOk200, sizeof(kOk200) - 1)) {
            closesocket(upstream);
            closesocket(client);
            return;
        }
        if (!overflow.empty() && !SendAll(upstream, overflow.data(), overflow.size())) {
            closesocket(upstream);
            closesocket(client);
            return;
        }
    } else {
        if (!SendAll(upstream, forwardHead.data(), forwardHead.size()) ||
            (!overflow.empty() && !SendAll(upstream, overflow.data(), overflow.size()))) {
            closesocket(upstream);
            closesocket(client);
            return;
        }
    }

    RelayBidirectional(client, upstream);
    closesocket(upstream);
    closesocket(client);
}

VOID CALLBACK ClientWork(PTP_CALLBACK_INSTANCE, PVOID param, PTP_WORK work) {
    CloseThreadpoolWork(work);
    HandleClient(static_cast<SOCKET>(reinterpret_cast<ULONG_PTR>(param)));
}

DWORD WINAPI AcceptLoop(LPVOID) {
    while (g_running.load(std::memory_order_relaxed)) {
        SOCKET s = g_listenSock;
        if (s == INVALID_SOCKET) break;
        SOCKET client = accept(s, nullptr, nullptr);
        if (client == INVALID_SOCKET) {
            if (!g_running.load(std::memory_order_relaxed)) break;
            continue;
        }
        PTP_WORK work = CreateThreadpoolWork(ClientWork, reinterpret_cast<PVOID>(static_cast<ULONG_PTR>(client)), nullptr);
        if (work) SubmitThreadpoolWork(work);
        else closesocket(client);
    }
    return 0;
}

BOOL CALLBACK InitBridgeOnce(PINIT_ONCE, PVOID param, PVOID*) {
    g_config = *static_cast<const ProxyConfig*>(param);

    WSADATA wsa{};
    WSAStartup(MAKEWORD(2, 2), &wsa);

    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return TRUE;

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;

    if (bind(s, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) != 0 ||
        listen(s, SOMAXCONN) != 0) {
        closesocket(s);
        return TRUE;
    }

    int len = sizeof(addr);
    if (getsockname(s, reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
        closesocket(s);
        return TRUE;
    }

    g_listenSock = s;
    g_running.store(true, std::memory_order_release);
    g_port.store(ntohs(addr.sin_port), std::memory_order_release);
    g_acceptThread = CreateThread(nullptr, 0, AcceptLoop, nullptr, 0, nullptr);
    return TRUE;
}

} // namespace

uint16_t EnsureRunning(const ProxyConfig& config) {
    uint16_t existing = g_port.load(std::memory_order_acquire);
    if (existing != 0) return existing;
    InitOnceExecuteOnce(&g_initOnce, InitBridgeOnce, const_cast<ProxyConfig*>(&config), nullptr);
    return g_port.load(std::memory_order_acquire);
}

void Shutdown() {
    g_running.store(false, std::memory_order_release);
    g_port.store(0, std::memory_order_release);
    SOCKET s = static_cast<SOCKET>(reinterpret_cast<ULONG_PTR>(
        InterlockedExchangePointer(reinterpret_cast<void* volatile*>(&g_listenSock), reinterpret_cast<void*>(static_cast<ULONG_PTR>(INVALID_SOCKET)))));
    if (s != INVALID_SOCKET) closesocket(s);

    HANDLE thr = InterlockedExchangePointer(&g_acceptThread, nullptr);
    if (thr) {
        WaitForSingleObject(thr, 2000);
        CloseHandle(thr);
    }
}

} // namespace SnowHalo::ProxyBridge
