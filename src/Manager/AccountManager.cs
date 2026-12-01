using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SnowHalo;

internal sealed record ModelQuotaInfo(string ModelId, string DisplayName, double RemainingPercent, string? ResetTime);

internal sealed record AccountQuotaSnapshot(
    string Tier,
    string? ProjectId,
    bool Eligible,
    string StatusText,
    List<ModelQuotaInfo> Models,
    DateTimeOffset CheckedAt);

internal sealed record StoredAccountRecord(
    Guid Id,
    string Email,
    string Label,
    string AuthMethod,
    string? InstallationId,
    JsonObject Credential,
    DateTimeOffset UpdatedAt,
    AccountQuotaSnapshot? Quota = null);

internal sealed record AccountSummaryView(
    Guid Id,
    string Email,
    string Label,
    string AuthMethod,
    bool IsCurrent,
    bool HasRefreshToken,
    DateTimeOffset UpdatedAt,
    AccountQuotaSnapshot? Quota);

internal sealed record LiveAccountInfo(
    bool SignedIn,
    string? Email,
    string? AuthMethod,
    bool HasRefreshToken,
    string? InstallationId);

internal sealed class AccountManager(string dataDirectory)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _probeLocks = new();
    private string AccountsPath => Path.Combine(dataDirectory, "accounts.json");

    private static string AppStoragePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        "Antigravity", "app_storage.json");

    private static string InstallationIdPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        ".gemini", "antigravity", "installation_id");

    public LiveAccountInfo ReadLiveAccount()
    {
        var raw = CredentialVault.ReadGenericCredential();
        string? email = null;
        string? method = null;
        bool hasRefresh = false;

        if (!string.IsNullOrWhiteSpace(raw) && JsonNode.Parse(raw) is JsonObject credObj)
        {
            email = GetStr(credObj, "id_token_email") ?? GetStr(credObj, "email");
            method = GetStr(credObj, "auth_method") ?? GetStr(credObj, "type");
            hasRefresh = !string.IsNullOrWhiteSpace(OAuthClient.ExtractTokens(credObj).RefreshToken);
        }

        email ??= ReadEmailFromAppStorage();
        string? installId = File.Exists(InstallationIdPath) ? LocalFiles.ReadText(InstallationIdPath).Trim() : null;
        return new LiveAccountInfo(!string.IsNullOrWhiteSpace(raw), email, method, hasRefresh, installId);
    }

    public List<AccountSummaryView> ListAccounts()
    {
        var live = ReadLiveAccount();
        var accounts = ReadAccounts();
        return accounts.Select(a =>
        {
            bool hasRefresh = !string.IsNullOrWhiteSpace(OAuthClient.ExtractTokens(a.Credential).RefreshToken);
            bool isCurrent = live.SignedIn && !string.IsNullOrWhiteSpace(live.Email) &&
                string.Equals(live.Email, a.Email, StringComparison.OrdinalIgnoreCase);
            return new AccountSummaryView(a.Id, a.Email, a.Label, a.AuthMethod, isCurrent, hasRefresh, a.UpdatedAt, a.Quota);
        }).OrderByDescending(a => a.IsCurrent).ThenByDescending(a => a.UpdatedAt).ToList();
    }

    public async Task<AccountSummaryView> OAuthLoginAsync(ProxyEndpointSettings proxy, CancellationToken ct)
    {
        var credJson = await OAuthClient.InteractiveLoginAsync(proxy, ct);
        return SaveFromRawJson(credJson, null);
    }

    public AccountSummaryView CaptureCurrentAccount(string? customLabel = null)
    {
        var raw = CredentialVault.ReadGenericCredential()
            ?? throw new UserError("本机 Antigravity 当前未登录（Windows 凭据管理器中无 gemini:antigravity 凭据）。");
        return SaveFromRawJson(raw, customLabel);
    }

    public void EnsureLiveAccountCaptured()
    {
        var raw = CredentialVault.ReadGenericCredential();
        if (string.IsNullOrWhiteSpace(raw)) return;
        try
        {
            if (JsonNode.Parse(raw) is not JsonObject credObj) return;
            var email = GetStr(credObj, "id_token_email") ?? GetStr(credObj, "email") ?? ReadEmailFromAppStorage();
            if (string.IsNullOrWhiteSpace(email)) return;

            var accounts = ReadAccounts();
            int idx = accounts.FindIndex(a => string.Equals(a.Email, email, StringComparison.OrdinalIgnoreCase));
            var liveTokens = OAuthClient.ExtractTokens(credObj);
            if (string.IsNullOrWhiteSpace(liveTokens.AccessToken) && string.IsNullOrWhiteSpace(liveTokens.RefreshToken))
                return;

            if (idx < 0)
            {
                SaveFromRawJson(raw, null);
                return;
            }

            var storedTokens = OAuthClient.ExtractTokens(accounts[idx].Credential);
            if (!string.Equals(storedTokens.RefreshToken, liveTokens.RefreshToken, StringComparison.Ordinal) ||
                (!string.IsNullOrWhiteSpace(liveTokens.AccessToken) && string.IsNullOrWhiteSpace(storedTokens.AccessToken)))
            {
                SaveFromRawJson(raw, null);
            }
        }
        catch { }
    }

    public AccountSummaryView ImportAccount(string jsonInput, string? customLabel = null)
    {
        if (string.IsNullOrWhiteSpace(jsonInput))
            throw new UserError("请粘贴有效的账号凭证 JSON。");

        JsonObject root;
        try { root = JsonNode.Parse(jsonInput) as JsonObject ?? throw new UserError("JSON 根节点必须是对象。"); }
        catch (JsonException) { throw new UserError("JSON 格式无效，请检查后重试。"); }

        var email = GetStr(root, "id_token_email") ?? GetStr(root, "email");
        if (string.IsNullOrWhiteSpace(email))
            throw new UserError("导入的凭证缺少邮箱字段（id_token_email 或 email）。");

        var tokens = OAuthClient.ExtractTokens(root);
        if (string.IsNullOrWhiteSpace(tokens.AccessToken) && string.IsNullOrWhiteSpace(tokens.RefreshToken))
            throw new UserError("未在 JSON 中找到 token、access_token 或 refresh_token 字段。");

        var tokenObj = root["token"] as JsonObject ?? new JsonObject
        {
            ["access_token"] = tokens.AccessToken ?? "",
            ["refresh_token"] = tokens.RefreshToken ?? "",
            ["token_type"] = GetStr(root, "token_type") ?? "Bearer",
            ["expiry"] = (tokens.Expiry ?? DateTimeOffset.UtcNow.AddHours(1)).ToString("O"),
            ["client_id"] = tokens.ClientId,
            ["client_secret"] = tokens.ClientSecret
        };

        var normalized = new JsonObject
        {
            ["token"] = tokenObj.DeepClone(),
            ["auth_method"] = GetStr(root, "auth_method") ?? GetStr(root, "type") ?? "oauth",
            ["id_token_email"] = email,
            ["writer_id"] = GetStr(root, "writer_id") ?? Guid.NewGuid().ToString("D")
        };
        return SaveFromRawJson(normalized.ToJsonString(), customLabel);
    }

    public string ExportAccount(Guid accountId)
    {
        var entry = ReadAccounts().Find(a => a.Id == accountId)
            ?? throw new UserError("找不到指定的账号记录。");
        return entry.Credential.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    public void RenameAccount(Guid accountId, string label)
    {
        label = LocalFiles.RequireText(label, 80, "请输入有效的账号备注名称。");
        var accounts = ReadAccounts();
        int idx = accounts.FindIndex(a => a.Id == accountId);
        if (idx < 0) throw new UserError("找不到指定的账号记录。");
        accounts[idx] = accounts[idx] with { Label = label };
        WriteAccounts(accounts);
    }

    public void DeleteAccount(Guid accountId)
    {
        var accounts = ReadAccounts();
        if (accounts.RemoveAll(a => a.Id == accountId) == 0)
            throw new UserError("找不到指定的账号记录。");
        WriteAccounts(accounts);
    }

    public string SwitchAccount(Guid accountId)
    {
        var entry = ReadAccounts().Find(a => a.Id == accountId)
            ?? throw new UserError("找不到指定的账号记录。");
        CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, "antigravity", entry.Credential.ToJsonString());
        UpdateAppStorageEmail(entry.Email);
        return entry.Email;
    }

    public async Task<string?> ResolveFreshAccessTokenAsync(ProxyEndpointSettings proxy)
    {
        var liveRaw = CredentialVault.ReadGenericCredential();
        if (!string.IsNullOrWhiteSpace(liveRaw) && JsonNode.Parse(liveRaw) is JsonObject liveObj)
        {
            var tok = await EnsureLiveTokenAsync(liveObj, proxy);
            if (!string.IsNullOrWhiteSpace(tok)) return tok;
        }

        var accounts = ReadAccounts();
        if (accounts.Count == 0) return null;

        int idx = 0;
        var entry = accounts[idx];
        var pair = OAuthClient.ExtractTokens(entry.Credential);
        if (!OAuthClient.NeedsRefresh(pair) && !string.IsNullOrWhiteSpace(pair.AccessToken))
            return pair.AccessToken;

        var refreshed = await OAuthClient.TryRefreshAsync(entry.Credential, proxy);
        if (!refreshed.Ok) return pair.AccessToken;

        accounts[idx] = entry with { UpdatedAt = DateTimeOffset.UtcNow };
        WriteAccounts(accounts);
        return refreshed.AccessToken;
    }

    public async Task<AccountQuotaSnapshot> ProbeQuotaAsync(Guid accountId, ProxyEndpointSettings proxy)
    {
        var gate = _probeLocks.GetOrAdd(accountId, _ => new SemaphoreSlim(1));
        await gate.WaitAsync();
        try
        {
            var accounts = ReadAccounts();
            int idx = accounts.FindIndex(a => a.Id == accountId);
            if (idx < 0) throw new UserError("找不到指定的账号记录。");

            var entry = accounts[idx];
            var token = await EnsureStoredTokenAsync(entry, accounts, idx, proxy, forceRefresh: false);

            using var client = ProxyDiagnostics.CreateHttpClient(proxy, 10000, OAuthClient.AntigravityUserAgent);
            var (lcaStatus, lcaBody) = await OAuthClient.PostCloudCodeAsync(
                client, "/v1internal:loadCodeAssist", "{\"metadata\":{\"ideType\":\"ANTIGRAVITY\"}}", token);

            if (lcaStatus == HttpStatusCode.Unauthorized)
            {
                token = await EnsureStoredTokenAsync(entry, accounts, idx, proxy, forceRefresh: true);
                (lcaStatus, lcaBody) = await OAuthClient.PostCloudCodeAsync(
                    client, "/v1internal:loadCodeAssist", "{\"metadata\":{\"ideType\":\"ANTIGRAVITY\"}}", token);
            }

            if ((int)lcaStatus < 200 || (int)lcaStatus >= 300)
            {
                var statusMsg = MapCloudCodeError(lcaStatus, lcaBody);
                var failed = new AccountQuotaSnapshot("未知", null, false, statusMsg, [], DateTimeOffset.UtcNow);
                accounts[idx] = entry with { Quota = failed };
                WriteAccounts(accounts);
                return failed;
            }

            var (tier, projectId, eligible) = ParseLoadCodeAssist(lcaBody);
            var famPayload = string.IsNullOrWhiteSpace(projectId) ? "{}" : JsonSerializer.Serialize(new { project = projectId });
            var (famStatus, famBody) = await OAuthClient.PostCloudCodeAsync(
                client, "/v1internal:fetchAvailableModels", famPayload, token);

            var models = (int)famStatus is >= 200 and < 300 ? ParseQuotaModels(famBody) : [];
            var snapshot = new AccountQuotaSnapshot(tier, projectId, eligible, eligible ? "可用" : "受限", models, DateTimeOffset.UtcNow);
            accounts[idx] = entry with { Quota = snapshot };
            WriteAccounts(accounts);
            return snapshot;
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<string> EnsureStoredTokenAsync(
        StoredAccountRecord entry, List<StoredAccountRecord> accounts, int idx, ProxyEndpointSettings proxy, bool forceRefresh)
    {
        var pair = OAuthClient.ExtractTokens(entry.Credential);
        if (!forceRefresh && !OAuthClient.NeedsRefresh(pair) && !string.IsNullOrWhiteSpace(pair.AccessToken))
            return pair.AccessToken;

        var refreshed = await OAuthClient.TryRefreshAsync(entry.Credential, proxy);
        if (!refreshed.Ok)
        {
            if (!forceRefresh && !string.IsNullOrWhiteSpace(pair.AccessToken)) return pair.AccessToken;
            throw new UserError(refreshed.Error ?? "该账号缺少有效的 access_token 或 refresh_token，请重新登录捕获。");
        }

        accounts[idx] = entry with { UpdatedAt = DateTimeOffset.UtcNow };
        WriteAccounts(accounts);

        var live = ReadLiveAccount();
        if (live.SignedIn && string.Equals(live.Email, entry.Email, StringComparison.OrdinalIgnoreCase))
            CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, "antigravity", entry.Credential.ToJsonString());

        return refreshed.AccessToken!;
    }

    private static async Task<string?> EnsureLiveTokenAsync(JsonObject liveObj, ProxyEndpointSettings proxy)
    {
        var pair = OAuthClient.ExtractTokens(liveObj);
        if (!OAuthClient.NeedsRefresh(pair) && !string.IsNullOrWhiteSpace(pair.AccessToken))
            return pair.AccessToken;

        var refreshed = await OAuthClient.TryRefreshAsync(liveObj, proxy);
        if (!refreshed.Ok) return pair.AccessToken;

        CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, "antigravity", liveObj.ToJsonString());
        return refreshed.AccessToken;
    }

    private static (string Tier, string? ProjectId, bool Eligible) ParseLoadCodeAssist(string lcaBody)
    {
        using var doc = JsonDocument.Parse(lcaBody);
        var root = doc.RootElement;

        string tier = "Standard";
        if (root.TryGetProperty("paidTier", out var pt) && pt.ValueKind == JsonValueKind.Object)
            tier = TryGetStr(pt, "name") ?? TryGetStr(pt, "id") ?? "Paid";
        else if (root.TryGetProperty("currentTier", out var ct) && ct.ValueKind == JsonValueKind.Object)
            tier = TryGetStr(ct, "name") ?? TryGetStr(ct, "id") ?? "Free";

        string? projectId = null;
        if (root.TryGetProperty("cloudaicompanionProject", out var proj))
            projectId = proj.ValueKind == JsonValueKind.String ? proj.GetString()
                : proj.ValueKind == JsonValueKind.Object ? TryGetStr(proj, "id") : null;

        bool eligible = !(root.TryGetProperty("ineligibleTiers", out var inel)
            && inel.ValueKind == JsonValueKind.Array
            && inel.GetArrayLength() > 0
            && string.IsNullOrEmpty(projectId));

        return (tier, projectId, eligible);
    }

    private static List<ModelQuotaInfo> ParseQuotaModels(string famBody)
    {
        using var doc = JsonDocument.Parse(famBody);
        if (!doc.RootElement.TryGetProperty("models", out var modelsObj) || modelsObj.ValueKind != JsonValueKind.Object)
            return [];

        var byDisplayName = new Dictionary<string, ModelQuotaInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var prop in modelsObj.EnumerateObject())
        {
            var val = prop.Value;
            if (!val.TryGetProperty("quotaInfo", out var qi) || qi.ValueKind != JsonValueKind.Object) continue;

            var disp = TryGetStr(val, "displayName")?.Trim();
            if (string.IsNullOrWhiteSpace(disp)) continue; // Skip internal tab/tiered codenames

            var reset = TryGetStr(qi, "resetTime");
            double rem = qi.TryGetProperty("remainingFraction", out var rf) && rf.TryGetDouble(out var d)
                ? Math.Clamp(Math.Round(d * 100, 1), 0, 100)
                : string.IsNullOrWhiteSpace(reset) ? 100.0 : 0.0; // Proto3 omits 0.0 when resetTime is present

            if (!byDisplayName.TryGetValue(disp, out var existing) || rem < existing.RemainingPercent)
                byDisplayName[disp] = new ModelQuotaInfo(prop.Name, disp, rem, reset);
        }

        return byDisplayName.Values
            .OrderBy(m => m.RemainingPercent)
            .ThenBy(m => m.DisplayName, StringComparer.OrdinalIgnoreCase)
            .Take(12)
            .ToList();
    }

    private static string MapCloudCodeError(HttpStatusCode status, string body)
    {
        if (status == HttpStatusCode.Unauthorized) return "登录令牌失效，请重新捕获凭据";
        if (body.Contains("UNSUPPORTED_LOCATION", StringComparison.OrdinalIgnoreCase)) return "当前代理出口地区不受支持 (403)";
        if (body.Contains("VALIDATION_REQUIRED", StringComparison.OrdinalIgnoreCase)) return "账号需要安全验证 (403)";
        return $"查询失败 (HTTP {(int)status})";
    }

    private AccountSummaryView SaveFromRawJson(string rawJson, string? customLabel)
    {
        var credObj = JsonNode.Parse(rawJson) as JsonObject ?? throw new UserError("凭据 JSON 格式无效。");
        var email = GetStr(credObj, "id_token_email") ?? GetStr(credObj, "email")
            ?? ReadLiveAccount().Email
            ?? throw new UserError("凭据中未包含邮箱信息。");
        var method = GetStr(credObj, "auth_method") ?? GetStr(credObj, "type") ?? "oauth";
        var installId = File.Exists(InstallationIdPath) ? LocalFiles.ReadText(InstallationIdPath).Trim() : null;

        var accounts = ReadAccounts();
        int idx = accounts.FindIndex(a => string.Equals(a.Email, email, StringComparison.OrdinalIgnoreCase));
        var label = !string.IsNullOrWhiteSpace(customLabel) ? customLabel.Trim()
            : idx >= 0 ? accounts[idx].Label : email.Split('@')[0];

        var record = idx >= 0
            ? accounts[idx] with
            {
                Label = label,
                AuthMethod = method,
                InstallationId = installId ?? accounts[idx].InstallationId,
                Credential = credObj,
                UpdatedAt = DateTimeOffset.UtcNow
            }
            : new StoredAccountRecord(Guid.NewGuid(), email, label, method, installId, credObj, DateTimeOffset.UtcNow);

        if (idx >= 0) accounts[idx] = record;
        else accounts.Add(record);

        WriteAccounts(accounts);
        bool hasRefresh = !string.IsNullOrWhiteSpace(OAuthClient.ExtractTokens(credObj).RefreshToken);
        return new AccountSummaryView(record.Id, record.Email, record.Label, record.AuthMethod, true, hasRefresh, record.UpdatedAt, record.Quota);
    }

    private static string? ReadEmailFromAppStorage()
    {
        if (!File.Exists(AppStoragePath)) return null;
        try
        {
            using var doc = JsonDocument.Parse(LocalFiles.ReadText(AppStoragePath));
            return TryGetStr(doc.RootElement, "agy.onboarding.lastLoginUsername");
        }
        catch { return null; }
    }

    private static void UpdateAppStorageEmail(string email)
    {
        if (!File.Exists(AppStoragePath)) return;
        try
        {
            if (JsonNode.Parse(LocalFiles.ReadText(AppStoragePath)) is not JsonObject obj) return;
            obj["agy.onboarding.lastLoginUsername"] = email;
            LocalFiles.WriteText(AppStoragePath, obj.ToJsonString(JsonOptions));
        }
        catch { }
    }

    private List<StoredAccountRecord> ReadAccounts() =>
        File.Exists(AccountsPath)
            ? LocalFiles.ReadJson<List<StoredAccountRecord>>(AccountsPath, JsonOptions) ?? []
            : [];

    private void WriteAccounts(List<StoredAccountRecord> accounts) =>
        LocalFiles.WriteText(AccountsPath, JsonSerializer.Serialize(accounts, JsonOptions));

    private static string? TryGetStr(JsonElement el, string key) =>
        el.TryGetProperty(key, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static string? GetStr(JsonObject? obj, string key) =>
        obj?[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
}
