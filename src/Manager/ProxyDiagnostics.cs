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

    public static HttpClient CreateHttpClient(ProxyEndpointSettings proxy, int timeoutMs = 8000)
    {
        var handler = new SocketsHttpHandler
        {
            ConnectTimeout = TimeSpan.FromMilliseconds(timeoutMs),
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
        client.DefaultRequestHeaders.UserAgent.ParseAdd("SnowHalo/1.0");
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

            if (proxy.Type == "http")
            {
                var sb = new StringBuilder();
                sb.Append("CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n");
                if (!string.IsNullOrEmpty(proxy.Username) || !string.IsNullOrEmpty(proxy.Password))
                {
                    var creds = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{proxy.Username}:{proxy.Password}"));
                    sb.Append($"Proxy-Authorization: Basic {creds}\r\n");
                }
                sb.Append("\r\n");
                var reqBytes = Encoding.ASCII.GetBytes(sb.ToString());
                await stream.WriteAsync(reqBytes, cts.Token);
                var buf = new byte[1024];
                int n = await stream.ReadAsync(buf, cts.Token);
                var resp = Encoding.ASCII.GetString(buf, 0, n);
                var line = resp.Split("\r\n", 2)[0];
                if (line.Contains(" 200 "))
                    return new ProxyProbeResult(true, "tunnel", sw.ElapsedMilliseconds, $"HTTP 隧道握手成功 ({sw.ElapsedMilliseconds} ms)");
                if (line.Contains(" 407 "))
                    return new ProxyProbeResult(false, "auth", sw.ElapsedMilliseconds, $"HTTP 代理认证失败 ({line})");
                return new ProxyProbeResult(false, "tunnel", sw.ElapsedMilliseconds, $"HTTP 代理返回异常：{line}");
            }
            else
            {
                bool hasAuth = !string.IsNullOrEmpty(proxy.Username) || !string.IsNullOrEmpty(proxy.Password);
                byte[] greet = hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00];
                await stream.WriteAsync(greet, cts.Token);
                var methodRep = new byte[2];
                await stream.ReadExactlyAsync(methodRep, cts.Token);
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
                    await stream.WriteAsync(auth, cts.Token);
                    var authRep = new byte[2];
                    await stream.ReadExactlyAsync(authRep, cts.Token);
                    if (authRep[1] != 0x00)
                        return new ProxyProbeResult(false, "auth", sw.ElapsedMilliseconds, "SOCKS5 用户名或密码认证失败。");
                }

                var domain = Encoding.ASCII.GetBytes("www.gstatic.com");
                var req = new byte[7 + domain.Length];
                req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03;
                req[4] = (byte)domain.Length;
                domain.CopyTo(req, 5);
                req[^2] = 0x01; req[^1] = 0xBB; // 443
                await stream.WriteAsync(req, cts.Token);
                var hdr = new byte[4];
                await stream.ReadExactlyAsync(hdr, cts.Token);
                if (hdr[0] != 0x05 || hdr[1] != 0x00)
                    return new ProxyProbeResult(false, "tunnel", sw.ElapsedMilliseconds, $"SOCKS5 隧道建立失败（状态码 0x{hdr[1]:X2}）。");

                return new ProxyProbeResult(true, "tunnel", sw.ElapsedMilliseconds, $"SOCKS5 代理隧道可用 ({sw.ElapsedMilliseconds} ms)");
            }
        }
        catch (Exception ex)
        {
            return new ProxyProbeResult(false, "tcp", sw.ElapsedMilliseconds, $"连接代理失败：{ex.Message}");
        }
    }

    public static async Task<EgressIpResult> ProbeEgressIpAsync(ProxyEndpointSettings proxy)
    {
        if (proxy.Enabled)
        {
            var viaProxy = await QueryIpInfoAsync(proxy, "proxy");
            if (viaProxy.Ok) return viaProxy;
            var fallback = await QueryIpInfoAsync(proxy with { Enabled = false }, "direct");
            return fallback with { Error = $"代理查询失败（{viaProxy.Error}），以下为直连出口" };
        }
        return await QueryIpInfoAsync(proxy, "direct");
    }

    private static async Task<EgressIpResult> QueryIpInfoAsync(ProxyEndpointSettings proxy, string via)
    {
        try
        {
            using var client = CreateHttpClient(proxy, 8000);
            var jsonText = await client.GetStringAsync("https://ipinfo.io/json");
            using var doc = JsonDocument.Parse(jsonText);
            var root = doc.RootElement;
            var ip = root.TryGetProperty("ip", out var pIp) ? (pIp.GetString() ?? "") : "";
            var city = root.TryGetProperty("city", out var pCity) ? (pCity.GetString() ?? "") : "";
            var region = root.TryGetProperty("region", out var pReg) ? (pReg.GetString() ?? "") : "";
            var country = root.TryGetProperty("country", out var pCty) ? (pCty.GetString() ?? "") : "";
            var org = root.TryGetProperty("org", out var pOrg) ? (pOrg.GetString() ?? "") : "";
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
            return new EgressIpResult(false, via, "", "", "", "", "", "", false, ex.Message);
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
                return new LayerCheckResult("ok", "region-ok", "Gemini API 地区允许访问");
            return resp.IsSuccessStatusCode
                ? new LayerCheckResult("ok", "http-200", "Gemini API 正常响应")
                : new LayerCheckResult("inconclusive", $"http-{(int)resp.StatusCode}", $"返回 HTTP {(int)resp.StatusCode}");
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
            using var client = CreateHttpClient(proxy, 7000);
            using var req = new HttpRequestMessage(HttpMethod.Post, "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist");
            req.Content = new StringContent("{\"metadata\":{\"ideType\":\"ANTIGRAVITY\"}}", Encoding.UTF8, "application/json");
            if (!string.IsNullOrWhiteSpace(accessToken))
                req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", accessToken);

            using var resp = await client.SendAsync(req);
            var body = await resp.Content.ReadAsStringAsync();
            if (body.Contains("UNSUPPORTED_LOCATION", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("User location is not supported", StringComparison.OrdinalIgnoreCase) ||
                body.Contains("1008", StringComparison.OrdinalIgnoreCase))
                return new LayerCheckResult("blocked", "unsupported-location", "Antigravity 后端拒绝当前出口地区 (403/1008)");
            if (resp.IsSuccessStatusCode)
                return new LayerCheckResult("ok", "http-200", "Antigravity 后端链路可用");
            if (resp.StatusCode == HttpStatusCode.Unauthorized)
                return new LayerCheckResult("inconclusive", "auth-required", "服务端连通正常（需携带有效登录令牌做完整校验）");
            return new LayerCheckResult("inconclusive", $"http-{(int)resp.StatusCode}", $"返回 HTTP {(int)resp.StatusCode}");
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
        long start = Math.Max(0, fs.Length - 256 * 1024);
        fs.Seek(start, SeekOrigin.Begin);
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
}
