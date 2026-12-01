using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text;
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
    private string LegacyVaultPath => Path.Combine(dataDirectory, "accounts.vault.json");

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

        if (!string.IsNullOrWhiteSpace(raw))
        {
            try
            {
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                email = TryGetStr(root, "id_token_email") ?? TryGetStr(root, "email");
                method = TryGetStr(root, "auth_method");
                if (root.TryGetProperty("token", out var tok) && tok.ValueKind == JsonValueKind.Object)
                    hasRefresh = !string.IsNullOrWhiteSpace(TryGetStr(tok, "refresh_token"));
                else
                    hasRefresh = !string.IsNullOrWhiteSpace(TryGetStr(root, "refresh_token"));
            }
            catch { }
        }

        if (string.IsNullOrWhiteSpace(email) && File.Exists(AppStoragePath))
        {
            try
            {
                using var doc = JsonDocument.Parse(LocalFiles.ReadText(AppStoragePath));
                if (doc.RootElement.TryGetProperty("agy.onboarding.lastLoginUsername", out var u) && u.ValueKind == JsonValueKind.String)
                    email = u.GetString();
            }
            catch { }
        }

        string? installId = File.Exists(InstallationIdPath) ? LocalFiles.ReadText(InstallationIdPath).Trim() : null;
        return new LiveAccountInfo(!string.IsNullOrWhiteSpace(raw), email, method, hasRefresh, installId);
    }

    public List<AccountSummaryView> ListAccounts()
    {
        var live = ReadLiveAccount();
        var accounts = ReadAccounts();
        return accounts.Select(a =>
        {
            bool hasRefresh = HasRefreshToken(a.Credential);
            bool isCurrent = live.SignedIn && !string.IsNullOrWhiteSpace(live.Email) &&
                string.Equals(live.Email, a.Email, StringComparison.OrdinalIgnoreCase);
            return new AccountSummaryView(a.Id, a.Email, a.Label, a.AuthMethod, isCurrent, hasRefresh, a.UpdatedAt, a.Quota);
        }).OrderByDescending(a => a.IsCurrent).ThenByDescending(a => a.UpdatedAt).ToList();
    }

    public AccountSummaryView CaptureCurrentAccount(string? customLabel = null)
    {
        var raw = CredentialVault.ReadGenericCredential()
            ?? throw new UserError("本机 Antigravity 当前未登录（Windows 凭据管理器中无 gemini:antigravity 凭据）。");
        return SaveFromRawJson(raw, customLabel);
    }

    public AccountSummaryView ImportAccount(string jsonInput, string? customLabel = null)
    {
        if (string.IsNullOrWhiteSpace(jsonInput))
            throw new UserError("请粘贴有效的账号凭证 JSON。");

        JsonObject root;
        try { root = JsonNode.Parse(jsonInput) as JsonObject ?? throw new UserError("JSON 根节点必须是对象。"); }
        catch (JsonException) { throw new UserError("JSON 格式无效，请检查后重试。"); }

        string? email = GetStr(root, "id_token_email") ?? GetStr(root, "email");
        var tokenObj = root["token"] as JsonObject;
        if (tokenObj is null)
        {
            var access = GetStr(root, "access_token");
            var refresh = GetStr(root, "refresh_token");
            if (string.IsNullOrWhiteSpace(access) && string.IsNullOrWhiteSpace(refresh))
                throw new UserError("未在 JSON 中找到 token、access_token 或 refresh_token 字段。");
            tokenObj = new JsonObject
            {
                ["access_token"] = access ?? "",
                ["refresh_token"] = refresh ?? "",
                ["token_type"] = GetStr(root, "token_type") ?? "Bearer",
                ["expiry"] = GetStr(root, "expiry") ?? DateTimeOffset.UtcNow.AddHours(1).ToString("O"),
                ["scope"] = GetStr(root, "scope") ?? "openid email profile https://www.googleapis.com/auth/cloud-platform"
            };
        }

        if (string.IsNullOrWhiteSpace(email))
            throw new UserError("导入的凭证缺少邮箱字段（id_token_email 或 email）。");

        var normalized = new JsonObject
        {
            ["token"] = tokenObj.DeepClone(),
            ["auth_method"] = GetStr(root, "auth_method") ?? "oauth",
            ["id_token_email"] = email,
            ["writer_id"] = GetStr(root, "writer_id") ?? Guid.NewGuid().ToString("D")
        };
        return SaveFromRawJson(normalized.ToJsonString(), customLabel);
    }

    public string ExportAccount(Guid accountId)
    {
        var accounts = ReadAccounts();
        var entry = accounts.Find(a => a.Id == accountId) ?? throw new UserError("找不到指定的账号记录。");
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

    public string SwitchAccount(Guid accountId, ProxyConfigStore proxyStore)
    {
        var accounts = ReadAccounts();
        var entry = accounts.Find(a => a.Id == accountId) ?? throw new UserError("找不到指定的账号记录。");
        var plain = entry.Credential.ToJsonString();

        CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, "antigravity", plain);
        UpdateAppStorageEmail(entry.Email);
        proxyStore.UpdateOverlayEmail(entry.Email);
        return entry.Email;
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
            var root = entry.Credential;
            var tokenObj = root["token"] as JsonObject;
            var accessToken = GetStr(tokenObj, "access_token") ?? GetStr(root, "access_token");
            if (string.IsNullOrWhiteSpace(accessToken))
                throw new UserError("该账号缺少 access_token，请在 Antigravity 中登录后重新捕获。");

            using var client = ProxyDiagnostics.CreateHttpClient(proxy, 10000);
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

            using var lcaReq = new HttpRequestMessage(HttpMethod.Post, "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist");
            lcaReq.Content = new StringContent("{\"metadata\":{\"ideType\":\"ANTIGRAVITY\"}}", Encoding.UTF8, "application/json");
            using var lcaResp = await client.SendAsync(lcaReq);
            var lcaBody = await lcaResp.Content.ReadAsStringAsync();

            if (!lcaResp.IsSuccessStatusCode)
            {
                var statusMsg = lcaResp.StatusCode == System.Net.HttpStatusCode.Unauthorized
                    ? "Access Token 已过期，请重新捕获登录凭据"
                    : lcaBody.Contains("UNSUPPORTED_LOCATION", StringComparison.OrdinalIgnoreCase)
                        ? "当前代理出口地区不受支持 (403)"
                        : $"查询失败 (HTTP {(int)lcaResp.StatusCode})";
                var failed = new AccountQuotaSnapshot("未知", null, false, statusMsg, [], DateTimeOffset.UtcNow);
                accounts[idx] = entry with { Quota = failed };
                WriteAccounts(accounts);
                return failed;
            }

            string tier = "Standard";
            string? projectId = null;
            bool eligible = true;
            using (var lcaDoc = JsonDocument.Parse(lcaBody))
            {
                var r = lcaDoc.RootElement;
                if (r.TryGetProperty("paidTier", out var pt) && pt.ValueKind == JsonValueKind.Object)
                    tier = TryGetStr(pt, "name") ?? TryGetStr(pt, "id") ?? "Paid";
                else if (r.TryGetProperty("currentTier", out var ct) && ct.ValueKind == JsonValueKind.Object)
                    tier = TryGetStr(ct, "name") ?? TryGetStr(ct, "id") ?? "Free";

                if (r.TryGetProperty("cloudaicompanionProject", out var proj))
                {
                    if (proj.ValueKind == JsonValueKind.String) projectId = proj.GetString();
                    else if (proj.ValueKind == JsonValueKind.Object) projectId = TryGetStr(proj, "id");
                }
                if (r.TryGetProperty("ineligibleTiers", out var inel) && inel.ValueKind == JsonValueKind.Array && inel.GetArrayLength() > 0 && string.IsNullOrEmpty(projectId))
                    eligible = false;
            }

            var models = new List<ModelQuotaInfo>();
            var famPayload = string.IsNullOrWhiteSpace(projectId) ? "{}" : JsonSerializer.Serialize(new { project = projectId });
            using var famReq = new HttpRequestMessage(HttpMethod.Post, "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels");
            famReq.Content = new StringContent(famPayload, Encoding.UTF8, "application/json");
            using var famResp = await client.SendAsync(famReq);
            if (famResp.IsSuccessStatusCode)
            {
                var famBody = await famResp.Content.ReadAsStringAsync();
                using var famDoc = JsonDocument.Parse(famBody);
                if (famDoc.RootElement.TryGetProperty("models", out var modelsObj) && modelsObj.ValueKind == JsonValueKind.Object)
                {
                    foreach (var prop in modelsObj.EnumerateObject())
                    {
                        var val = prop.Value;
                        if (!val.TryGetProperty("quotaInfo", out var qi) || qi.ValueKind != JsonValueKind.Object) continue;
                        double rem = qi.TryGetProperty("remainingFraction", out var rf) && rf.TryGetDouble(out var d) ? Math.Round(d * 100, 1) : 100.0;
                        var reset = TryGetStr(qi, "resetTime");
                        var disp = TryGetStr(val, "displayName") ?? prop.Name;
                        models.Add(new ModelQuotaInfo(prop.Name, disp, rem, reset));
                    }
                }
            }

            var snapshot = new AccountQuotaSnapshot(
                tier,
                projectId,
                eligible,
                eligible ? "可用" : "受限",
                models.OrderBy(m => m.RemainingPercent).Take(12).ToList(),
                DateTimeOffset.UtcNow);
            accounts[idx] = entry with { Quota = snapshot };
            WriteAccounts(accounts);
            return snapshot;
        }
        finally
        {
            gate.Release();
        }
    }

    private AccountSummaryView SaveFromRawJson(string rawJson, string? customLabel)
    {
        var credObj = JsonNode.Parse(rawJson) as JsonObject
            ?? throw new UserError("凭据 JSON 格式无效。");
        var email = GetStr(credObj, "id_token_email") ?? GetStr(credObj, "email")
            ?? ReadLiveAccount().Email
            ?? throw new UserError("凭据中未包含邮箱信息。");
        var method = GetStr(credObj, "auth_method") ?? "oauth";
        var installId = File.Exists(InstallationIdPath) ? LocalFiles.ReadText(InstallationIdPath).Trim() : null;

        var accounts = ReadAccounts();
        int idx = accounts.FindIndex(a => string.Equals(a.Email, email, StringComparison.OrdinalIgnoreCase));
        var label = !string.IsNullOrWhiteSpace(customLabel) ? customLabel.Trim()
            : idx >= 0 ? accounts[idx].Label : email.Split('@')[0];

        StoredAccountRecord record;
        if (idx >= 0)
        {
            record = accounts[idx] with
            {
                Label = label,
                AuthMethod = method,
                InstallationId = installId ?? accounts[idx].InstallationId,
                Credential = credObj,
                UpdatedAt = DateTimeOffset.UtcNow
            };
            accounts[idx] = record;
        }
        else
        {
            record = new StoredAccountRecord(
                Guid.NewGuid(),
                email,
                label,
                method,
                installId,
                credObj,
                DateTimeOffset.UtcNow);
            accounts.Add(record);
        }
        WriteAccounts(accounts);
        return new AccountSummaryView(record.Id, record.Email, record.Label, record.AuthMethod, true, HasRefreshToken(credObj), record.UpdatedAt, record.Quota);
    }

    private static void UpdateAppStorageEmail(string email)
    {
        if (!File.Exists(AppStoragePath)) return;
        try
        {
            var raw = LocalFiles.ReadText(AppStoragePath);
            var obj = JsonNode.Parse(raw) as JsonObject;
            if (obj is null) return;
            obj["agy.onboarding.lastLoginUsername"] = email;
            LocalFiles.WriteText(AppStoragePath, obj.ToJsonString(JsonOptions));
        }
        catch { }
    }

    private sealed record LegacyRecord(
        Guid Id,
        string Email,
        string Label,
        string AuthMethod,
        string? InstallationId,
        string ProtectedPayload,
        DateTimeOffset UpdatedAt,
        AccountQuotaSnapshot? Quota = null);

    private List<StoredAccountRecord> ReadAccounts()
    {
        if (File.Exists(AccountsPath))
            return LocalFiles.ReadJson<List<StoredAccountRecord>>(AccountsPath, JsonOptions) ?? [];

        if (File.Exists(LegacyVaultPath))
        {
            var legacy = LocalFiles.ReadJson<List<LegacyRecord>>(LegacyVaultPath, JsonOptions) ?? [];
            var migrated = new List<StoredAccountRecord>();
            foreach (var item in legacy)
            {
                var plain = CredentialVault.TryUnprotectLegacyString(item.ProtectedPayload);
                if (plain is null) continue;
                if (JsonNode.Parse(plain) is JsonObject cred)
                    migrated.Add(new StoredAccountRecord(item.Id, item.Email, item.Label, item.AuthMethod, item.InstallationId, cred, item.UpdatedAt, item.Quota));
            }
            WriteAccounts(migrated);
            try { File.Delete(LegacyVaultPath); } catch { }
            return migrated;
        }
        return [];
    }

    private void WriteAccounts(List<StoredAccountRecord> accounts) =>
        LocalFiles.WriteText(AccountsPath, JsonSerializer.Serialize(accounts, JsonOptions));

    private static bool HasRefreshToken(JsonObject root)
    {
        if (root["token"] is JsonObject t)
            return !string.IsNullOrWhiteSpace(GetStr(t, "refresh_token"));
        return !string.IsNullOrWhiteSpace(GetStr(root, "refresh_token"));
    }

    private static string? TryGetStr(JsonElement el, string key) =>
        el.TryGetProperty(key, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static string? GetStr(JsonObject? obj, string key) =>
        obj?[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
}
