using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SnowHalo;

internal sealed record OAuthTokenPair(
    string? AccessToken,
    string? RefreshToken,
    string ClientId,
    string ClientSecret,
    DateTimeOffset? Expiry);

internal static class OAuthClient
{
    public const string DefaultClientId = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
    public const string DefaultClientSecret = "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";
    public const string AntigravityUserAgent = "antigravity/hub/2.37.0 (os_type=windows; arch=amd64)";
    private const string TokenEndpoint = "https://oauth2.googleapis.com/token";
    private const string AuthEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
    private const string UserInfoEndpoint = "https://www.googleapis.com/oauth2/v2/userinfo";
    private const string AuthScopes =
        "https://www.googleapis.com/auth/cloud-platform " +
        "https://www.googleapis.com/auth/userinfo.email " +
        "https://www.googleapis.com/auth/userinfo.profile " +
        "https://www.googleapis.com/auth/cclog " +
        "https://www.googleapis.com/auth/experimentsandconfigs";

    private static readonly string[] CloudCodeHosts =
    [
        "https://daily-cloudcode-pa.googleapis.com",
        "https://cloudcode-pa.googleapis.com"
    ];

    public static OAuthTokenPair ExtractTokens(JsonObject root)
    {
        var tok = root["token"] as JsonObject;
        var access = LocalFiles.ReadJsonString(tok, "access_token") ?? LocalFiles.ReadJsonString(root, "access_token");
        var refresh = LocalFiles.ReadJsonString(tok, "refresh_token") ?? LocalFiles.ReadJsonString(root, "refresh_token");
        var clientId = LocalFiles.ReadJsonString(tok, "client_id") ?? LocalFiles.ReadJsonString(root, "client_id") ?? DefaultClientId;
        var clientSecret = LocalFiles.ReadJsonString(tok, "client_secret") ?? LocalFiles.ReadJsonString(root, "client_secret") ?? DefaultClientSecret;

        var rawExpiry = LocalFiles.ReadJsonString(tok, "expiry") ?? LocalFiles.ReadJsonString(root, "expiry") ?? LocalFiles.ReadJsonString(root, "expired");
        DateTimeOffset? expiry = DateTimeOffset.TryParse(rawExpiry, out var parsed) ? parsed : null;

        return new OAuthTokenPair(access, refresh, clientId, clientSecret, expiry);
    }

    public static bool NeedsRefresh(OAuthTokenPair pair)
    {
        if (string.IsNullOrWhiteSpace(pair.AccessToken)) return true;
        if (pair.Expiry is null) return false;
        return pair.Expiry.Value <= DateTimeOffset.UtcNow.AddMinutes(2);
    }

    public static async Task<(bool Ok, string? AccessToken, string? Error)> TryRefreshAsync(
        JsonObject root, ProxyEndpointSettings proxy)
    {
        var pair = ExtractTokens(root);
        if (string.IsNullOrWhiteSpace(pair.RefreshToken))
            return (false, pair.AccessToken, "缺少 refresh_token，请重新登录捕获");

        using var client = ProxyDiagnostics.CreateHttpClient(proxy, 10000, AntigravityUserAgent);
        using var body = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = pair.ClientId,
            ["client_secret"] = pair.ClientSecret,
            ["refresh_token"] = pair.RefreshToken,
            ["grant_type"] = "refresh_token"
        });

        try
        {
            using var resp = await client.PostAsync(TokenEndpoint, body);
            var jsonText = await resp.Content.ReadAsStringAsync();
            if (!resp.IsSuccessStatusCode)
                return (false, pair.AccessToken, $"OAuth 刷新失败 ({FormatOAuthError(resp.StatusCode, jsonText)})");

            using var doc = JsonDocument.Parse(jsonText);
            if (!doc.RootElement.TryGetProperty("access_token", out var atProp) || atProp.ValueKind != JsonValueKind.String)
                return (false, pair.AccessToken, "OAuth 响应未返回 access_token");

            var newAccess = atProp.GetString();
            if (string.IsNullOrWhiteSpace(newAccess))
                return (false, pair.AccessToken, "OAuth 返回空的 access_token");

            int expiresIn = doc.RootElement.TryGetProperty("expires_in", out var eiProp) && eiProp.TryGetInt32(out var secs)
                ? secs : 3600;
            var expiryIso = DateTimeOffset.UtcNow.AddSeconds(expiresIn).ToString("O");

            var target = root["token"] as JsonObject ?? root;
            target["access_token"] = newAccess;
            target["expires_in"] = expiresIn;
            target["expiry"] = expiryIso;

            return (true, newAccess, null);
        }
        catch (Exception ex)
        {
            return (false, pair.AccessToken, $"OAuth 刷新网络异常：{ex.Message}");
        }
    }

    public static async Task<(HttpStatusCode Status, string Body)> PostCloudCodeAsync(
        HttpClient client, string path, string payloadJson, string? accessToken = null)
    {
        Exception? lastError = null;
        HttpStatusCode lastStatus = 0;
        string lastBody = "";

        foreach (var host in CloudCodeHosts)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, host + path);
                req.Content = new StringContent(payloadJson, Encoding.UTF8, "application/json");
                if (!string.IsNullOrWhiteSpace(accessToken))
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

                using var resp = await client.SendAsync(req);
                lastStatus = resp.StatusCode;
                lastBody = await resp.Content.ReadAsStringAsync();

                if ((int)resp.StatusCode < 500 && resp.StatusCode != HttpStatusCode.NotFound)
                    return (lastStatus, lastBody);
            }
            catch (Exception ex)
            {
                lastError = ex;
            }
        }

        if (lastStatus != 0) return (lastStatus, lastBody);
        throw lastError ?? new HttpRequestException("无法连接 CloudCode 服务端");
    }

    public static async Task<string> InteractiveLoginAsync(ProxyEndpointSettings proxy, CancellationToken ct)
    {
        int port = ReserveLoopbackPort();
        var redirectUri = $"http://127.0.0.1:{port}/oauth-callback";
        var prefix = redirectUri + "/";

        var verifier = Base64Url(RandomNumberGenerator.GetBytes(32));
        var challenge = Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
        var expectedState = Base64Url(RandomNumberGenerator.GetBytes(24));

        var authUrl = AuthEndpoint + "?" + string.Join("&",
            $"client_id={Uri.EscapeDataString(DefaultClientId)}",
            $"redirect_uri={Uri.EscapeDataString(redirectUri)}",
            "response_type=code",
            $"scope={Uri.EscapeDataString(AuthScopes)}",
            "access_type=offline",
            "prompt=consent",
            $"state={Uri.EscapeDataString(expectedState)}",
            $"code_challenge={Uri.EscapeDataString(challenge)}",
            "code_challenge_method=S256");

        using var listener = new HttpListener();
        listener.Prefixes.Add(prefix);
        listener.Start();

        Process.Start(new ProcessStartInfo(authUrl) { UseShellExecute = true })?.Dispose();

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(2));

        string code;
        try
        {
            var context = await listener.GetContextAsync().WaitAsync(timeout.Token);
            var query = ParseQueryString(context.Request.Url?.Query ?? "");
            var error = query.GetValueOrDefault("error");
            var state = query.GetValueOrDefault("state");
            code = query.GetValueOrDefault("code") ?? "";

            bool ok = string.IsNullOrEmpty(error) && state == expectedState && !string.IsNullOrEmpty(code);
            await WriteCallbackResponseAsync(context.Response, ok ? "登录授权成功，请关闭此标签页返回 SnowHalo。" : $"登录未完成：{error ?? "state 校验失败"}", ok);
            if (!ok)
                throw new UserError(string.IsNullOrEmpty(error) ? "Google OAuth 回调校验失败。" : $"Google OAuth 拒绝授权：{error}");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new UserError("OAuth 登录等待超时（120 秒），请重试。");
        }
        catch (OperationCanceledException)
        {
            throw new UserError("已取消 OAuth 登录。");
        }

        using var client = ProxyDiagnostics.CreateHttpClient(proxy, 15000, AntigravityUserAgent);
        using var tokenForm = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = DefaultClientId,
            ["client_secret"] = DefaultClientSecret,
            ["code"] = code,
            ["code_verifier"] = verifier,
            ["redirect_uri"] = redirectUri,
            ["grant_type"] = "authorization_code"
        });

        using var tokenResp = await client.PostAsync(TokenEndpoint, tokenForm, ct);
        var tokenRaw = await tokenResp.Content.ReadAsStringAsync(ct);
        if (!tokenResp.IsSuccessStatusCode)
            throw new UserError($"交换 OAuth 令牌失败 ({FormatOAuthError(tokenResp.StatusCode, tokenRaw)})。");

        using var tokenDoc = JsonDocument.Parse(tokenRaw);
        var tr = tokenDoc.RootElement;
        var accessToken = tr.TryGetProperty("access_token", out var at) ? at.GetString() : null;
        var refreshToken = tr.TryGetProperty("refresh_token", out var rt) ? rt.GetString() : null;
        if (string.IsNullOrWhiteSpace(accessToken))
            throw new UserError("Google OAuth 未返回有效的 access_token。");

        int expiresIn = tr.TryGetProperty("expires_in", out var ei) && ei.TryGetInt32(out var s) ? s : 3600;
        var expiry = DateTimeOffset.UtcNow.AddSeconds(expiresIn).ToString("O");

        using var userReq = new HttpRequestMessage(HttpMethod.Get, UserInfoEndpoint);
        userReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        using var userResp = await client.SendAsync(userReq, ct);
        string? email = null;
        if (userResp.IsSuccessStatusCode)
        {
            using var userDoc = JsonDocument.Parse(await userResp.Content.ReadAsStringAsync(ct));
            if (userDoc.RootElement.TryGetProperty("email", out var em)) email = em.GetString();
        }
        if (string.IsNullOrWhiteSpace(email))
            throw new UserError("已获取 OAuth 令牌，但无法读取 Google 账号邮箱。");

        var cred = new JsonObject
        {
            ["token"] = new JsonObject
            {
                ["access_token"] = accessToken,
                ["refresh_token"] = refreshToken ?? "",
                ["token_type"] = "Bearer",
                ["expires_in"] = expiresIn,
                ["expiry"] = expiry
            },
            ["auth_method"] = "consumer",
            ["id_token_email"] = email,
            ["writer_id"] = Guid.NewGuid().ToString("D")
        };
        return cred.ToJsonString();
    }

    private static int ReserveLoopbackPort()
    {
        using var sock = new TcpListener(IPAddress.Loopback, 0);
        sock.Start();
        int port = ((IPEndPoint)sock.LocalEndpoint).Port;
        sock.Stop();
        return port;
    }

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static Dictionary<string, string> ParseQueryString(string query)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var part in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var kv = part.Split('=', 2);
            map[Uri.UnescapeDataString(kv[0])] = kv.Length > 1 ? Uri.UnescapeDataString(kv[1].Replace('+', ' ')) : "";
        }
        return map;
    }

    private static async Task WriteCallbackResponseAsync(HttpListenerResponse response, string text, bool ok)
    {
        var html = $$"""
            <!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>SnowHalo OAuth</title></head>
            <body style="font-family:'Segoe UI Variable Text','Microsoft YaHei UI',sans-serif;display:grid;place-items:center;height:90vh;margin:0;color:#1c2832;background:#f2f6f7;">
              <div style="text-align:center;padding:24px 32px;border-top:2px solid {{(ok ? "#23595e" : "#902c40")}};">
                <h2 style="margin:0 0 8px;font-weight:600;">SnowHalo</h2>
                <p style="margin:0;color:#374b59;">{{WebUtility.HtmlEncode(text)}}</p>
              </div>
            </body></html>
            """;
        var bytes = Encoding.UTF8.GetBytes(html);
        response.ContentType = "text/html; charset=utf-8";
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes);
        response.Close();
    }

    private static string FormatOAuthError(HttpStatusCode status, string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String)
                return $"HTTP {(int)status}: {err.GetString()}";
        }
        catch { }
        return $"HTTP {(int)status}";
    }
}
