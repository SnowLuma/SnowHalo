using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace SnowHalo;

internal sealed record ProxyProbeResult(bool Ok, string Stage, long LatencyMs, string Message);

internal sealed record EgressIpResult(
    bool Ok,
    string Via,
    string Ip,
    string City,
    string Region,
    string Country,
    string Asn,
    string OrgName,
    bool IsDatacenter,
    string? Error);

internal sealed record LayerCheckResult(string State, string Reason, string Detail);

internal sealed record GoogleAvailabilityResult(
    LayerCheckResult Network,
    LayerCheckResult GeminiApi,
    LayerCheckResult Antigravity,
    EgressIpResult Egress);

internal static class ProxyDiagnostics
{
    private static readonly string[] DatacenterKeywords =
    [
        "g-core", "digitalocean", "linode", "vultr", "hetzner", "ovh", "leaseweb",
        "contabo", "choopa", "scaleway", "oracle cloud", "google cloud", "azure",
        "amazon", "aws", "alibaba cloud", "tencent cloud", "cloudflare", "datacenter",
        "data center", "hosting", "colo", "colocation", "server"
    ];

    public static HttpClient CreateHttpClient(ProxyEndpointSettings proxy, int timeoutMs = 8000, string? userAgent = null)
    {
        var handler = new SocketsHttpHandler
        {
            ConnectTimeout = TimeSpan.FromMilliseconds(timeoutMs),
            AutomaticDecompression = DecompressionMethods.All,
            UseProxy = proxy.Enabled
        };
        if (proxy.Enabled)
        {
            var scheme = proxy.Type == "http" ? "http" : "socks5";
            var webProxy = new WebProxy($"{scheme}://{proxy.Host}:{proxy.Port}");
            if (!string.IsNullOrEmpty(proxy.Username) || !string.IsNullOrEmpty(proxy.Password))
                webProxy.Credentials = new NetworkCredential(proxy.Username, proxy.Password);
            handler.Proxy = webProxy;
        }
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromMilliseconds(timeoutMs) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd(userAgent ?? "SnowHalo/1.0");
        return client;
    }

    public static async Task<ProxyProbeResult> TestProxyAsync(ProxyEndpointSettings proxy)
    {
        if (!proxy.Enabled)
            return new ProxyProbeResult(false, "config", 0, "代理当前未开启，处于直连模式。");

        var sw = Stopwatch.StartNew();
        try
        {
            using var tcp = new TcpClient();
            using var cts = new CancellationTokenSource(5000);
            await tcp.ConnectAsync(proxy.Host, proxy.Port, cts.Token);
            using var stream = tcp.GetStream();

            return proxy.Type == "http"
                ? await TestHttpProxyAsync(stream, proxy, sw, cts.Token)
                : await TestSocks5ProxyAsync(stream, proxy, sw, cts.Token);
        }
        catch (Exception ex)
        {
            return new ProxyProbeResult(false, "tcp", sw.ElapsedMilliseconds, $"连接代理失败：{ex.Message}");
        }
    }

    private static async Task<ProxyProbeResult> TestHttpProxyAsync(
        NetworkStream stream, ProxyEndpointSettings proxy, Stopwatch sw, CancellationToken ct)
    {
        var sb = new StringBuilder("CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n");
        if (!string.IsNullOrEmpty(proxy.Username) || !string.IsNullOrEmpty(proxy.Password))
        {
            var creds = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{proxy.Username}:{proxy.Password}"));
            sb.Append($"Proxy-Authorization: Basic {creds}\r\n");
        }
        sb.Append("\r\n");
        await stream.WriteAsync(Encoding.ASCII.GetBytes(sb.ToString()), ct);

        var buf = new byte[1024];
        int n = await stream.ReadAsync(buf, ct);
        var line = Encoding.ASCII.GetString(buf, 0, n).Split("\r\n", 2)[0];
        if (line.Contains(" 200 "))
            return new ProxyProbeResult(true, "tunnel", sw.ElapsedMilliseconds, $"HTTP 隧道可用 ({sw.ElapsedMilliseconds} ms)");
        if (line.Contains(" 407 "))
            return new ProxyProbeResult(false, "auth", sw.ElapsedMilliseconds, $"HTTP 代理认证失败 ({line})");
        return new ProxyProbeResult(false, "tunnel", sw.ElapsedMilliseconds, $"HTTP 代理异常：{line}");
    }

    private static async Task<ProxyProbeResult> TestSocks5ProxyAsync(
        NetworkStream stream, ProxyEndpointSettings proxy, Stopwatch sw, CancellationToken ct)
    {
        bool hasAuth = !string.IsNullOrEmpty(proxy.Username) || !string.IsNullOrEmpty(proxy.Password);
        byte[] greet = hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00];
        await stream.WriteAsync(greet, ct);

        var methodRep = new byte[2];
        await stream.ReadExactlyAsync(methodRep, ct);
        if (methodRep[0] != 0x05 || methodRep[1] == 0xFF)
            return new ProxyProbeResult(false, "handshake", sw.ElapsedMilliseconds, "SOCKS5 握手被拒绝。");

        if (methodRep[1] == 0x02)
        {
            var u = Encoding.UTF8.GetBytes(proxy.Username ?? "");
            var p = Encoding.UTF8.GetBytes(proxy.Password ?? "");
            var auth = new byte[3 + u.Length + p.Length];
            auth[0] = 0x01;
            auth[1] = (byte)u.Length;
            u.CopyTo(auth, 2);
            auth[2 + u.Length] = (byte)p.Length;
            p.CopyTo(auth, 3 + u.Length);
            await stream.WriteAsync(auth, ct);

            var authRep = new byte[2];
            await stream.ReadExactlyAsync(authRep, ct);
            if (authRep[1] != 0x00)
                return new ProxyProbeResult(false, "auth", sw.ElapsedMilliseconds, "SOCKS5 用户名或密码认证失败。");
        }

        var domain = Encoding.ASCII.GetBytes("www.gstatic.com");
        var req = new byte[7 + domain.Length];
        req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03;
        req[4] = (byte)domain.Length;
        domain.CopyTo(req, 5);
        req[^2] = 0x01; req[^1] = 0xBB;
        await stream.WriteAsync(req, ct);

        var hdr = new byte[4];
        await stream.ReadExactlyAsync(hdr, ct);
        if (hdr[0] != 0x05 || hdr[1] != 0x00)
            return new ProxyProbeResult(false, "tunnel", sw.ElapsedMilliseconds, $"SOCKS5 隧道失败 (0x{hdr[1]:X2})。");

        return new ProxyProbeResult(true, "tunnel", sw.ElapsedMilliseconds, $"SOCKS5 隧道可用 ({sw.ElapsedMilliseconds} ms)");
    }

    public static async Task<EgressIpResult> ProbeEgressIpAsync(ProxyEndpointSettings proxy)
    {
        if (!proxy.Enabled) return await QueryIpInfoAsync(proxy, "direct");
        var viaProxy = await QueryIpInfoAsync(proxy, "proxy");
        if (viaProxy.Ok) return viaProxy;
        var fallback = await QueryIpInfoAsync(proxy with { Enabled = false }, "direct");
        return fallback with { Error = $"代理查询失败（{viaProxy.Error}），已回退直连出口" };
    }

    private static async Task<EgressIpResult> QueryIpInfoAsync(ProxyEndpointSettings proxy, string via)
    {
        Exception? lastEx = null;
        using var client = CreateHttpClient(proxy, 8000);

        // 1) ipwho.is (avoids shared-proxy 429 rate limits on ipinfo.io)
        try
        {
            var raw = await client.GetStringAsync("https://ipwho.is/");
            using var doc = JsonDocument.Parse(raw);
            var r = doc.RootElement;
            if (!r.TryGetProperty("success", out var okProp) || okProp.ValueKind != JsonValueKind.False)
            {
                var ip = TryStr(r, "ip");
                var city = TryStr(r, "city");
                var region = TryStr(r, "region");
                var country = TryStr(r, "country_code");
                string asn = "", orgName = "";
                if (r.TryGetProperty("connection", out var conn) && conn.ValueKind == JsonValueKind.Object)
                {
                    if (conn.TryGetProperty("asn", out var asnEl) && asnEl.TryGetInt32(out int asnNum) && asnNum > 0)
                        asn = $"AS{asnNum}";
                    orgName = TryStr(conn, "org");
                    if (string.IsNullOrWhiteSpace(orgName)) orgName = TryStr(conn, "isp");
                }
                if (!string.IsNullOrEmpty(ip))
                {
                    bool isDc = DatacenterKeywords.Any(k => orgName.Contains(k, StringComparison.OrdinalIgnoreCase));
                    return new EgressIpResult(true, via, ip, city, region, country, asn, orgName, isDc, null);
                }
            }
        }
        catch (Exception ex) { lastEx = ex; }

        // 2) Fallback: ipinfo.io
        try
        {
            var jsonText = await client.GetStringAsync("https://ipinfo.io/json");
            using var doc = JsonDocument.Parse(jsonText);
            var root = doc.RootElement;
            var ip = TryStr(root, "ip");
            var city = TryStr(root, "city");
            var region = TryStr(root, "region");
            var country = TryStr(root, "country");
            var org = TryStr(root, "org");

            var asn = "";
            var orgName = org;
            if (org.StartsWith("AS", StringComparison.OrdinalIgnoreCase))
            {
                var sp = org.IndexOf(' ');
                if (sp > 0) { asn = org[..sp]; orgName = org[(sp + 1)..].Trim(); }
            }

            bool isDc = DatacenterKeywords.Any(k => org.Contains(k, StringComparison.OrdinalIgnoreCase));
            return new EgressIpResult(true, via, ip, city, region, country, asn, orgName, isDc, null);
        }
        catch (Exception ex)
        {
            return new EgressIpResult(false, via, "", "", "", "", "", "", false, (lastEx ?? ex).Message);
        }
    }

    public static async Task<GoogleAvailabilityResult> CheckGoogleAvailabilityAsync(ProxyEndpointSettings proxy, string? accessToken = null)
    {
        var egressTask = ProbeEgressIpAsync(proxy);
        var netTask = CheckNetworkLayerAsync(proxy);
        var gemTask = CheckGeminiLayerAsync(proxy);
        var agTask = CheckAntigravityLayerAsync(proxy, accessToken);
        await Task.WhenAll(egressTask, netTask, gemTask, agTask);
        return new GoogleAvailabilityResult(await netTask, await gemTask, await agTask, await egressTask);
    }

    private static async Task<LayerCheckResult> CheckNetworkLayerAsync(ProxyEndpointSettings proxy)
    {
        try
        {
            using var client = CreateHttpClient(proxy, 7000);
            var sw = Stopwatch.StartNew();
            using var resp = await client.GetAsync("https://www.gstatic.com/generate_204");
            return new LayerCheckResult("ok", $"http-{(int)resp.StatusCode}", $"Google 网络连通正常 ({sw.ElapsedMilliseconds} ms)");
        }
        catch (Exception ex)
        {
            return new LayerCheckResult("blocked", "network-error", $"无法连接到 Google：{ex.Message}");
        }
    }

    private static async Task<LayerCheckResult> CheckGeminiLayerAsync(ProxyEndpointSettings proxy)
    {
        try
        {
            using var client = CreateHttpClient(proxy, 7000);
            using var resp = await client.GetAsync("https://generativelanguage.googleapis.com/v1beta/models?key=SNOWHALO_PROBE_INVALID");
            var body = await resp.Content.ReadAsStringAsync();
            if (body.Contains("User location is not supported", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("FAILED_PRECONDITION", StringComparison.OrdinalIgnoreCase))
                return new LayerCheckResult("blocked", "location", "Gemini API 拒绝当前出口地区");
            if (body.Contains("API_KEY_INVALID", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("API key not valid", StringComparison.OrdinalIgnoreCase))
                return new LayerCheckResult("ok", "region-ok", "Gemini API 地区可用");
            return resp.IsSuccessStatusCode
                ? new LayerCheckResult("ok", "http-200", "Gemini API 正常")
                : new LayerCheckResult("inconclusive", $"http-{(int)resp.StatusCode}", $"HTTP {(int)resp.StatusCode}");
        }
        catch (Exception ex)
        {
            return new LayerCheckResult("inconclusive", "error", ex.Message);
        }
    }

    private static async Task<LayerCheckResult> CheckAntigravityLayerAsync(ProxyEndpointSettings proxy, string? accessToken)
    {
        try
        {
            using var client = CreateHttpClient(proxy, 8000, OAuthClient.AntigravityUserAgent);
            var (status, body) = await OAuthClient.PostCloudCodeAsync(
                client, "/v1internal:loadCodeAssist", "{\"metadata\":{\"ideType\":\"ANTIGRAVITY\"}}", accessToken);

            if (body.Contains("UNSUPPORTED_LOCATION", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("User location is not supported", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("1008", StringComparison.OrdinalIgnoreCase))
                return new LayerCheckResult("blocked", "unsupported-location", "Antigravity 拒绝当前出口地区 (403/1008)");

            if (status == HttpStatusCode.Unauthorized)
                return string.IsNullOrWhiteSpace(accessToken)
                    ? new LayerCheckResult("inconclusive", "no-account", "链路可达（本机未登录或未导入账号）")
                    : new LayerCheckResult("blocked", "token-invalid", "账号 OAuth 令牌失效，请重新登录捕获");

            if ((int)status is >= 200 and < 300)
            {
                using var doc = JsonDocument.Parse(body);
                var tier = doc.RootElement.TryGetProperty("paidTier", out var pt) && pt.TryGetProperty("name", out var pn)
                    ? pn.GetString()
                    : doc.RootElement.TryGetProperty("currentTier", out var ct) && ct.TryGetProperty("name", out var cn)
                        ? cn.GetString() : null;
                return new LayerCheckResult("ok", "verified", string.IsNullOrWhiteSpace(tier) ? "已认证 · 链路可用" : $"已认证 · {tier} · 链路可用");
            }

            return new LayerCheckResult("inconclusive", $"http-{(int)status}", $"HTTP {(int)status}");
        }
        catch (Exception ex)
        {
            return new LayerCheckResult("inconclusive", "error", ex.Message);
        }
    }

    public static string[] ReadLogTail(string dataDirectory, int maxLines = 250)
    {
        var path = Path.Combine(dataDirectory, "logs", "proxy.log");
        if (!File.Exists(path)) return [];
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        fs.Seek(Math.Max(0, fs.Length - 256 * 1024), SeekOrigin.Begin);
        using var reader = new StreamReader(fs, Encoding.UTF8);
        var lines = reader.ReadToEnd().Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries);
        return lines.Length <= maxLines ? lines : lines[^maxLines..];
    }

    public static void ClearLogs(string dataDirectory)
    {
        var logDir = Path.Combine(dataDirectory, "logs");
        if (!Directory.Exists(logDir)) return;
        foreach (var file in Directory.EnumerateFiles(logDir, "*.log*"))
        {
            try { File.WriteAllText(file, ""); }
            catch { }
        }
    }

    private static string TryStr(JsonElement root, string key) =>
        root.TryGetProperty(key, out var p) && p.ValueKind == JsonValueKind.String ? (p.GetString() ?? "") : "";
}
