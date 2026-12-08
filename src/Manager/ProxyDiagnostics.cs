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

internal sealed record TraceHop(string Name, string Detail, long LatencyMs, string State);

internal sealed record NetworkTraceResult(
    bool Ok,
    bool FromCache,
    string CacheState,
    long TotalMs,
    string? ExitIp,
    string? Colo,
    string? Country,
    DateTimeOffset CheckedAt,
    List<TraceHop> Hops);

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
            handler.Proxy = new WebProxy($"{scheme}://{proxy.Host}:{proxy.Port}");
        }
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromMilliseconds(timeoutMs) };
        client.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", userAgent ?? "SnowHalo/1.0");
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
                ? await TestHttpProxyAsync(stream, sw, cts.Token)
                : await TestSocks5ProxyAsync(stream, sw, cts.Token);
        }
        catch (Exception ex)
        {
            return new ProxyProbeResult(false, "tcp", sw.ElapsedMilliseconds, $"连接代理失败：{ex.Message}");
        }
    }

    private static async Task<ProxyProbeResult> TestHttpProxyAsync(
        NetworkStream stream, Stopwatch sw, CancellationToken ct)
    {
        var req = "CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(req), ct);

        var buf = new byte[1024];
        int n = await stream.ReadAsync(buf, ct);
        var line = Encoding.ASCII.GetString(buf, 0, n).Split("\r\n", 2)[0];
        if (line.Contains(" 200 "))
            return new ProxyProbeResult(true, "tunnel", sw.ElapsedMilliseconds, $"HTTP 隧道可用 ({sw.ElapsedMilliseconds} ms)");
        return new ProxyProbeResult(false, "tunnel", sw.ElapsedMilliseconds, $"HTTP 代理异常：{line}");
    }

    private static async Task<ProxyProbeResult> TestSocks5ProxyAsync(
        NetworkStream stream, Stopwatch sw, CancellationToken ct)
    {
        byte[] greet = [0x05, 0x01, 0x00];
        await stream.WriteAsync(greet, ct);

        var methodRep = new byte[2];
        await stream.ReadExactlyAsync(methodRep, ct);
        if (methodRep[0] != 0x05 || methodRep[1] != 0x00)
            return new ProxyProbeResult(false, "handshake", sw.ElapsedMilliseconds, "SOCKS5 握手被拒绝。");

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
                var ip = (LocalFiles.ReadJsonString(r, "ip") ?? "");
                var city = (LocalFiles.ReadJsonString(r, "city") ?? "");
                var region = (LocalFiles.ReadJsonString(r, "region") ?? "");
                var country = (LocalFiles.ReadJsonString(r, "country_code") ?? "");
                string asn = "", orgName = "";
                if (r.TryGetProperty("connection", out var conn) && conn.ValueKind == JsonValueKind.Object)
                {
                    if (conn.TryGetProperty("asn", out var asnEl) && asnEl.TryGetInt32(out int asnNum) && asnNum > 0)
                        asn = $"AS{asnNum}";
                    orgName = (LocalFiles.ReadJsonString(conn, "org") ?? "");
                    if (string.IsNullOrWhiteSpace(orgName)) orgName = (LocalFiles.ReadJsonString(conn, "isp") ?? "");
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
            var ip = (LocalFiles.ReadJsonString(root, "ip") ?? "");
            var city = (LocalFiles.ReadJsonString(root, "city") ?? "");
            var region = (LocalFiles.ReadJsonString(root, "region") ?? "");
            var country = (LocalFiles.ReadJsonString(root, "country") ?? "");
            var org = (LocalFiles.ReadJsonString(root, "org") ?? "");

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

    private static readonly JsonSerializerOptions TraceJsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    public static NetworkTraceResult? ReadCachedTrace(string dataDirectory)
    {
        var path = Path.Combine(dataDirectory, "trace-cache.json");
        var cached = LocalFiles.ReadJson<NetworkTraceResult>(path, TraceJsonOptions);
        return cached is null ? null : cached with { FromCache = true, CacheState = "HIT" };
    }

    public static async Task<NetworkTraceResult> TraceNetworkAsync(ProxyEndpointSettings proxy, string dataDirectory)
    {
        var hops = new List<TraceHop> { new("本机", "客户端", 0, "ok") };
        long proxyMs = 0;
        bool proxyOk = true;
        if (proxy.Enabled)
        {
            var probe = await TestProxyAsync(proxy);
            proxyMs = probe.LatencyMs;
            proxyOk = probe.Ok;
            hops.Add(new("本地代理", $"{proxy.Type.ToUpperInvariant()} {proxy.Port}", proxyMs, proxyOk ? "ok" : "bad"));
        }
        else
        {
            hops.Add(new("出站方式", "直连", 0, "ok"));
        }

        string? ip = null, colo = null, country = null;
        long edgeMs = 0, googleMs = 0;
        bool edgeOk = false, googleOk = false;

        if (proxyOk)
        {
            try
            {
                using var edgeClient = CreateHttpClient(proxy, 6000);
                var sw = Stopwatch.StartNew();
                var traceText = await edgeClient.GetStringAsync("https://www.cloudflare.com/cdn-cgi/trace");
                edgeMs = sw.ElapsedMilliseconds;
                foreach (var line in traceText.Split('\n', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    var k = line[..eq].Trim();
                    var v = line[(eq + 1)..].Trim();
                    if (k == "ip") ip = v;
                    else if (k == "colo") colo = v;
                    else if (k == "loc") country = v;
                }
                edgeOk = !string.IsNullOrWhiteSpace(colo) || !string.IsNullOrWhiteSpace(ip);
            }
            catch { }
            hops.Add(new("边缘路由", string.IsNullOrWhiteSpace(colo) ? "未知" : $"{colo}{(string.IsNullOrWhiteSpace(country) ? "" : $" · {country}")}", edgeMs, edgeOk ? "ok" : "warn"));

            try
            {
                using var gClient = CreateHttpClient(proxy, 6000);
                var sw = Stopwatch.StartNew();
                using var resp = await gClient.GetAsync("https://www.gstatic.com/generate_204");
                googleMs = sw.ElapsedMilliseconds;
                googleOk = resp.IsSuccessStatusCode || resp.StatusCode == HttpStatusCode.NoContent;
            }
            catch { }
            hops.Add(new("Google", googleOk ? "HTTP 204" : "不可达", googleMs, googleOk ? "ok" : "bad"));
        }
        else
        {
            hops.Add(new("边缘路由", "未连通", 0, "idle"));
            hops.Add(new("Google", "未连通", 0, "idle"));
        }

        var result = new NetworkTraceResult(
            proxyOk && googleOk,
            false,
            "LIVE",
            Math.Max(googleMs, edgeMs),
            ip,
            colo,
            country,
            DateTimeOffset.UtcNow,
            hops);

        try
        {
            LocalFiles.WriteText(Path.Combine(dataDirectory, "trace-cache.json"), JsonSerializer.Serialize(result, TraceJsonOptions));
        }
        catch { }

        return result;
    }
}
