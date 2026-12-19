using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SnowHalo;

internal sealed record ModelQuotaInfo(string ModelId, string DisplayName, double RemainingPercent, string? ResetTime);

internal sealed record QuotaBucketInfo(
    string BucketId,
    string Window,
    string Label,
    double RemainingPercent,
    string? ResetTime);

internal sealed record QuotaPoolInfo(
    string PoolId,
    string DisplayName,
    string ModelsSummary,
    List<string> ModelNames,
    List<QuotaBucketInfo> Buckets);

internal sealed record AccountQuotaSnapshot(
    string Tier,
    string? ProjectId,
    bool Eligible,
    string StatusText,
    List<ModelQuotaInfo> Models,
    DateTimeOffset CheckedAt,
    List<QuotaPoolInfo>? Pools = null);

internal sealed record StoredAccountRecord(
    Guid Id,
    string Email,
    string Label,
    string AuthMethod,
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
    private static readonly JsonSerializerOptions PrettyJsonOptions = new() { WriteIndented = true };
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> _probeLocks = new();
    private readonly object _storeLock = new();
    private List<StoredAccountRecord>? _cachedAccounts;
    private string AccountsPath => Path.Combine(dataDirectory, "accounts.json");

    private static string AppStoragePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        "Antigravity", "app_storage.json");

    private static string InstallationIdPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        ".gemini", "antigravity", "installation_id");

    public LiveAccountInfo ReadLiveAccount() => ParseLiveAccount(CredentialVault.ReadGenericCredential());

    public (LiveAccountInfo Live, List<AccountSummaryView> Accounts) SyncAndGetSnapshot(string? liveRaw = null, bool useProvidedRaw = false)
    {
        var raw = useProvidedRaw ? liveRaw : CredentialVault.ReadGenericCredential();
        var (live, credObj) = ParseLiveAccountWithCred(raw);
        if (credObj is not null)
            CaptureLiveCredential(raw!, credObj, live.Email);
        return (live, ListAccounts(live));
    }

    public List<AccountSummaryView> ListAccounts() => ListAccounts(ReadLiveAccount());

    private List<AccountSummaryView> ListAccounts(LiveAccountInfo live)
    {
        var accounts = ReadAccounts();
        return accounts.Select(a =>
        {
            bool hasRefresh = !string.IsNullOrWhiteSpace(OAuthClient.ExtractTokens(a.Credential).RefreshToken);
            bool isCurrent = live.SignedIn && !string.IsNullOrWhiteSpace(live.Email) &&
                string.Equals(live.Email, a.Email, StringComparison.OrdinalIgnoreCase);
            return new AccountSummaryView(a.Id, a.Email, a.Label, a.AuthMethod, isCurrent, hasRefresh, a.UpdatedAt, a.Quota);
        }).OrderByDescending(a => a.IsCurrent).ThenByDescending(a => a.UpdatedAt).ToList();
    }

    private static LiveAccountInfo ParseLiveAccount(string? raw) => ParseLiveAccountWithCred(raw).Live;

    private static (LiveAccountInfo Live, JsonObject? CredObj) ParseLiveAccountWithCred(string? raw)
    {
        string? email = null;
        string? method = null;
        bool hasRefresh = false;
        JsonObject? credObj = null;

        if (!string.IsNullOrWhiteSpace(raw))
        {
            try
            {
                if (JsonNode.Parse(raw) is JsonObject parsed)
                {
                    credObj = parsed;
                    email = LocalFiles.ReadJsonString(credObj, "id_token_email") ?? LocalFiles.ReadJsonString(credObj, "email");
                    method = LocalFiles.ReadJsonString(credObj, "auth_method") ?? LocalFiles.ReadJsonString(credObj, "type");
                    hasRefresh = !string.IsNullOrWhiteSpace(OAuthClient.ExtractTokens(credObj).RefreshToken);
                }
            }
            catch { }
        }

        email ??= ReadEmailFromAppStorage();
        string? installId = File.Exists(InstallationIdPath) ? LocalFiles.ReadText(InstallationIdPath).Trim() : null;
        return (new LiveAccountInfo(!string.IsNullOrWhiteSpace(raw), email, method, hasRefresh, installId), credObj);
    }

    private void CaptureLiveCredential(string raw, JsonObject credObj, string? email)
    {
        if (string.IsNullOrWhiteSpace(email)) return;
        var liveTokens = OAuthClient.ExtractTokens(credObj);
        if (string.IsNullOrWhiteSpace(liveTokens.AccessToken) && string.IsNullOrWhiteSpace(liveTokens.RefreshToken))
            return;

        lock (_storeLock)
        {
            var accounts = ReadAccounts();
            int idx = accounts.FindIndex(a => string.Equals(a.Email, email, StringComparison.OrdinalIgnoreCase));
            if (idx < 0)
            {
                SaveFromRawJson(raw, null);
                return;
            }

            var storedTokens = OAuthClient.ExtractTokens(accounts[idx].Credential);
            if (!string.Equals(storedTokens.RefreshToken, liveTokens.RefreshToken, StringComparison.Ordinal) ||
                (!string.IsNullOrWhiteSpace(liveTokens.AccessToken) &&
                 !string.Equals(storedTokens.AccessToken, liveTokens.AccessToken, StringComparison.Ordinal)))
            {
                SaveFromRawJson(raw, null);
            }
        }
    }

    public async Task<AccountSummaryView> OAuthLoginAsync(ProxyEndpointSettings proxy, CancellationToken ct)
    {
        var credJson = await OAuthClient.InteractiveLoginAsync(proxy, ct);
        return SaveFromRawJson(credJson, null);
    }

    public void EnsureLiveAccountCaptured()
    {
        var raw = CredentialVault.ReadGenericCredential();
        if (string.IsNullOrWhiteSpace(raw)) return;
        var (live, credObj) = ParseLiveAccountWithCred(raw);
        if (credObj is not null)
            CaptureLiveCredential(raw, credObj, live.Email);
    }

    public AccountSummaryView ImportAccount(string jsonInput, string? customLabel = null)
    {
        if (string.IsNullOrWhiteSpace(jsonInput))
            throw new UserError("请粘贴有效的账号凭证 JSON。");

        JsonObject root;
        try { root = JsonNode.Parse(jsonInput) as JsonObject ?? throw new UserError("JSON 根节点必须是对象。"); }
        catch (JsonException) { throw new UserError("JSON 格式无效，请检查后重试。"); }

        var email = LocalFiles.ReadJsonString(root, "id_token_email") ?? LocalFiles.ReadJsonString(root, "email");
        if (string.IsNullOrWhiteSpace(email))
            throw new UserError("导入的凭证缺少邮箱字段（id_token_email 或 email）。");

        var tokens = OAuthClient.ExtractTokens(root);
        if (string.IsNullOrWhiteSpace(tokens.AccessToken) && string.IsNullOrWhiteSpace(tokens.RefreshToken))
            throw new UserError("未在 JSON 中找到 token、access_token 或 refresh_token 字段。");

        var tokenObj = root["token"] as JsonObject ?? new JsonObject
        {
            ["access_token"] = tokens.AccessToken ?? "",
            ["refresh_token"] = tokens.RefreshToken ?? "",
            ["token_type"] = LocalFiles.ReadJsonString(root, "token_type") ?? "Bearer",
            ["expiry"] = (tokens.Expiry ?? DateTimeOffset.UtcNow.AddHours(1)).ToString("O"),
            ["client_id"] = tokens.ClientId,
            ["client_secret"] = tokens.ClientSecret
        };

        var normalized = new JsonObject
        {
            ["token"] = tokenObj.DeepClone(),
            ["auth_method"] = LocalFiles.ReadJsonString(root, "auth_method") ?? LocalFiles.ReadJsonString(root, "type") ?? "oauth",
            ["id_token_email"] = email,
            ["writer_id"] = LocalFiles.ReadJsonString(root, "writer_id") ?? Guid.NewGuid().ToString("D")
        };
        if (root["unified"] is JsonValue unifiedVal && unifiedVal.TryGetValue<bool>(out var isUnified) && isUnified)
            normalized["unified"] = true;
        return SaveFromRawJson(normalized.ToJsonString(), customLabel);
    }

    public string ExportAccount(Guid accountId)
    {
        var entry = ReadAccounts().Find(a => a.Id == accountId)
            ?? throw new UserError("找不到指定的账号记录。");
        return entry.Credential.ToJsonString(PrettyJsonOptions);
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
        _probeLocks.TryRemove(accountId, out _);
    }

    public void EnsureAccountExists(Guid accountId)
    {
        if (ReadAccounts().Find(a => a.Id == accountId) is null)
            throw new UserError("找不到指定的账号记录。");
    }

    public string SwitchAccount(Guid accountId)
    {
        var entry = ReadAccounts().Find(a => a.Id == accountId)
            ?? throw new UserError("找不到指定的账号记录。");
        CredentialVault.WriteGenericCredential(
            CredentialVault.AntigravityTarget,
            CredentialVault.AntigravityUserName,
            entry.Credential.ToJsonString());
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
            var payload = string.IsNullOrWhiteSpace(projectId) ? "{}" : JsonSerializer.Serialize(new { project = projectId });
            var famTask = OAuthClient.PostCloudCodeAsync(client, "/v1internal:fetchAvailableModels", payload, token);
            var rqsTask = OAuthClient.PostCloudCodeAsync(client, "/v1internal:retrieveUserQuotaSummary", payload, token);
            await Task.WhenAll(famTask, rqsTask);
            var (famStatus, famBody) = await famTask;
            var (rqsStatus, rqsBody) = await rqsTask;

            var models = (int)famStatus is >= 200 and < 300 ? ParseQuotaModels(famBody) : [];
            var pools = BuildQuotaPools((int)rqsStatus is >= 200 and < 300 ? rqsBody : null, models);
            var snapshot = new AccountQuotaSnapshot(tier, projectId, eligible, eligible ? "可用" : "受限", models, DateTimeOffset.UtcNow, pools);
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
            CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, CredentialVault.AntigravityUserName, entry.Credential.ToJsonString());

        return refreshed.AccessToken!;
    }

    private static async Task<string?> EnsureLiveTokenAsync(JsonObject liveObj, ProxyEndpointSettings proxy)
    {
        var pair = OAuthClient.ExtractTokens(liveObj);
        if (!OAuthClient.NeedsRefresh(pair) && !string.IsNullOrWhiteSpace(pair.AccessToken))
            return pair.AccessToken;

        var refreshed = await OAuthClient.TryRefreshAsync(liveObj, proxy);
        if (!refreshed.Ok) return pair.AccessToken;

        CredentialVault.WriteGenericCredential(CredentialVault.AntigravityTarget, CredentialVault.AntigravityUserName, liveObj.ToJsonString());
        return refreshed.AccessToken;
    }

    private static (string Tier, string? ProjectId, bool Eligible) ParseLoadCodeAssist(string lcaBody)
    {
        using var doc = JsonDocument.Parse(lcaBody);
        var root = doc.RootElement;

        string tier = "Standard";
        if (root.TryGetProperty("paidTier", out var pt) && pt.ValueKind == JsonValueKind.Object)
            tier = LocalFiles.ReadJsonString(pt, "name") ?? LocalFiles.ReadJsonString(pt, "id") ?? "Paid";
        else if (root.TryGetProperty("currentTier", out var ct) && ct.ValueKind == JsonValueKind.Object)
            tier = LocalFiles.ReadJsonString(ct, "name") ?? LocalFiles.ReadJsonString(ct, "id") ?? "Free";

        string? projectId = null;
        if (root.TryGetProperty("cloudaicompanionProject", out var proj))
            projectId = proj.ValueKind == JsonValueKind.String ? proj.GetString()
                : proj.ValueKind == JsonValueKind.Object ? LocalFiles.ReadJsonString(proj, "id") : null;

        bool eligible = !(root.TryGetProperty("ineligibleTiers", out var inel)
            && inel.ValueKind == JsonValueKind.Array
            && inel.GetArrayLength() > 0
            && string.IsNullOrEmpty(projectId));

        return (tier, projectId, eligible);
    }

    private static List<ModelQuotaInfo> ParseQuotaModels(string famBody)
    {
        using var doc = JsonDocument.Parse(famBody);
        var root = doc.RootElement;
        if (!root.TryGetProperty("models", out var modelsObj) || modelsObj.ValueKind != JsonValueKind.Object)
            return [];

        var tabIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (root.TryGetProperty("tabModelIds", out var tabArr) && tabArr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in tabArr.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.String && item.GetString() is { } s) tabIds.Add(s);
            }
        }

        var byDisplayName = new Dictionary<string, ModelQuotaInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var prop in modelsObj.EnumerateObject())
        {
            if (prop.Name.StartsWith("tab_", StringComparison.OrdinalIgnoreCase) || tabIds.Contains(prop.Name))
                continue;

            var val = prop.Value;
            if (!val.TryGetProperty("quotaInfo", out var qi) || qi.ValueKind != JsonValueKind.Object) continue;

            var disp = LocalFiles.ReadJsonString(val, "displayName")?.Trim();
            if (string.IsNullOrWhiteSpace(disp))
            {
                disp = HumanizeModelId(prop.Name);
                if (string.IsNullOrWhiteSpace(disp)) continue;
            }

            var reset = LocalFiles.ReadJsonString(qi, "resetTime");
            double rem = ParseRemainingPercent(qi, reset);

            if (!byDisplayName.TryGetValue(disp, out var existing) || rem < existing.RemainingPercent)
                byDisplayName[disp] = new ModelQuotaInfo(prop.Name, disp, rem, reset);
        }

        return byDisplayName.Values
            .OrderBy(m => ModelSortOrder(m.DisplayName, m.ModelId))
            .ThenBy(m => m.DisplayName, StringComparer.OrdinalIgnoreCase)
            .Take(40)
            .ToList();
    }

    private static List<QuotaPoolInfo> BuildQuotaPools(string? rqsBody, List<ModelQuotaInfo> models)
    {
        var pools = new List<QuotaPoolInfo>();
        bool hasGeminiPool = false;
        bool hasClaudePool = false;

        if (!string.IsNullOrWhiteSpace(rqsBody))
        {
            try
            {
                using var doc = JsonDocument.Parse(rqsBody);
                if (doc.RootElement.TryGetProperty("groups", out var groupsEl) && groupsEl.ValueKind == JsonValueKind.Array)
                    ParseQuotaGroups(groupsEl, pools, models, ref hasGeminiPool, ref hasClaudePool);
            }
            catch { }
        }

        if (!hasGeminiPool)
            AddFallbackPools(pools, "gemini", models.Where(m => ClassifyFamily(m.DisplayName, m.ModelId) == "gemini"));
        if (!hasClaudePool)
            AddFallbackPools(pools, "claude", models.Where(m => ClassifyFamily(m.DisplayName, m.ModelId) == "claude"));
        AddFallbackPools(pools, "other", models.Where(m => ClassifyFamily(m.DisplayName, m.ModelId) == "other"));

        return pools
            .OrderBy(p => p.PoolId.StartsWith("gemini", StringComparison.OrdinalIgnoreCase) ? 0
                : p.PoolId.StartsWith("claude", StringComparison.OrdinalIgnoreCase) ? 1 : 2)
            .ToList();
    }

    private static void ParseQuotaGroups(
        JsonElement groupsEl,
        List<QuotaPoolInfo> pools,
        List<ModelQuotaInfo> models,
        ref bool hasGeminiPool,
        ref bool hasClaudePool)
    {
        foreach (var grp in groupsEl.EnumerateArray())
        {
            if (!grp.TryGetProperty("buckets", out var bucketsEl) || bucketsEl.ValueKind != JsonValueKind.Array)
                continue;

            var rawTitle = LocalFiles.ReadJsonString(grp, "displayName") ?? "";
            var rawDesc = LocalFiles.ReadJsonString(grp, "description") ?? "";
            var rawBuckets = new List<(string Id, string Window, string Label, double Rem, string? Reset)>();

            foreach (var b in bucketsEl.EnumerateArray())
            {
                var bId = LocalFiles.ReadJsonString(b, "bucketId") ?? "";
                var window = (LocalFiles.ReadJsonString(b, "window") ?? "").Trim().ToLowerInvariant();
                var bDisp = LocalFiles.ReadJsonString(b, "displayName") ?? bId;
                var reset = LocalFiles.ReadJsonString(b, "resetTime");
                double rem = ParseRemainingPercent(b, reset);
                string label = window switch
                {
                    "5h" => "5 小时额度",
                    "weekly" => "每周额度",
                    _ => string.IsNullOrWhiteSpace(bDisp) ? bId : bDisp
                };
                rawBuckets.Add((bId, window, label, rem, reset));
            }

            if (rawBuckets.Count == 0) continue;

            if (rawBuckets.Any(b => b.Window is "5h" or "weekly"))
            {
                string family = ClassifyFamily(rawTitle, [.. rawBuckets.Select(b => b.Id)]);
                if (family == "gemini") hasGeminiPool = true;
                else if (family == "claude") hasClaudePool = true;

                var poolModels = ResolvePoolModels(family, rawDesc, models);
                var orderedBuckets = rawBuckets
                    .OrderBy(b => b.Window == "5h" ? 0 : b.Window == "weekly" ? 1 : 2)
                    .Select(b => new QuotaBucketInfo(b.Id, b.Window, b.Label, b.Rem, b.Reset))
                    .ToList();

                pools.Add(new QuotaPoolInfo(
                    family == "other" ? rawTitle : family,
                    FormatPoolTitle(family, rawTitle),
                    string.Join(" · ", poolModels),
                    poolModels,
                    orderedBuckets));
                continue;
            }

            // Prod retrieveUserQuotaSummary returns per-model buckets; collapse shared pools
            foreach (var bucketGrp in rawBuckets.GroupBy(b => (
                Family: ClassifyFamily(b.Label, [b.Id]),
                b.Rem,
                Reset: b.Reset ?? "")))
            {
                string fam = bucketGrp.Key.Family;
                if (fam == "gemini") hasGeminiPool = true;
                else if (fam == "claude") hasClaudePool = true;

                var names = bucketGrp.Select(b => b.Label).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                string title = fam == "other" && names.Count == 1 ? names[0] : FormatPoolTitle(fam, rawTitle);
                var first = bucketGrp.First();
                pools.Add(new QuotaPoolInfo(
                    $"{fam}-{pools.Count}",
                    title,
                    string.Join(" · ", names),
                    names,
                    [new QuotaBucketInfo(first.Id, "", "当前周期", first.Rem, first.Reset)]));
            }
        }
    }

    private static void AddFallbackPools(List<QuotaPoolInfo> pools, string family, IEnumerable<ModelQuotaInfo> familyModels)
    {
        var list = familyModels.ToList();
        if (list.Count == 0) return;

        foreach (var grp in list.GroupBy(m => (m.RemainingPercent, Reset: m.ResetTime ?? "")))
        {
            var names = grp.Select(m => m.DisplayName).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var first = grp.First();
            string title = family == "other" && names.Count == 1 ? names[0] : FormatPoolTitle(family, "");
            pools.Add(new QuotaPoolInfo(
                pools.Any(p => p.PoolId == family) ? $"{family}-{pools.Count}" : family,
                title,
                string.Join(" · ", names),
                names,
                [new QuotaBucketInfo($"{family}-quota", "5h", "当前周期", first.RemainingPercent, first.ResetTime)]));
        }
    }

    private static List<string> ResolvePoolModels(string family, string description, List<ModelQuotaInfo> models)
    {
        var matched = models
            .Where(m => ClassifyFamily(m.DisplayName, m.ModelId) == family)
            .Select(m => m.DisplayName)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (matched.Count > 0) return matched;

        const string prefix = "Models within this group:";
        int idx = description.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return [];
        return description[(idx + prefix.Length)..]
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();
    }

    private static string ClassifyFamily(string text, params string[] ids)
    {
        if (text.Contains("gemini", StringComparison.OrdinalIgnoreCase)
            || ids.Any(id => id.StartsWith("gemini", StringComparison.OrdinalIgnoreCase)))
            return "gemini";
        if (text.Contains("claude", StringComparison.OrdinalIgnoreCase)
            || text.Contains("gpt", StringComparison.OrdinalIgnoreCase)
            || ids.Any(id => id.StartsWith("3p", StringComparison.OrdinalIgnoreCase)
                || id.StartsWith("claude", StringComparison.OrdinalIgnoreCase)
                || id.StartsWith("gpt", StringComparison.OrdinalIgnoreCase)))
            return "claude";
        return "other";
    }

    private static string FormatPoolTitle(string family, string rawTitle) => family switch
    {
        "gemini" => "Gemini 模型池",
        "claude" => "Claude / GPT 模型池",
        _ => string.IsNullOrWhiteSpace(rawTitle) ? "其他模型" : rawTitle
    };

    private static double ParseRemainingPercent(JsonElement obj, string? resetTime)
    {
        if (obj.TryGetProperty("remainingFraction", out var rf) && rf.TryGetDouble(out var d))
            return Math.Clamp(Math.Round(d * 100, 1), 0, 100);
        if (!string.IsNullOrWhiteSpace(resetTime)
            && DateTimeOffset.TryParse(resetTime, out var rt)
            && rt > DateTimeOffset.UtcNow)
            return 0.0;
        return 100.0;
    }

    private static string? HumanizeModelId(string modelId)
    {
        if (!modelId.StartsWith("gemini-", StringComparison.OrdinalIgnoreCase)
            && !modelId.StartsWith("claude-", StringComparison.OrdinalIgnoreCase)
            && !modelId.StartsWith("gpt-", StringComparison.OrdinalIgnoreCase))
            return null;

        var parts = modelId.Split('-', StringSplitOptions.RemoveEmptyEntries).ToList();
        if (parts.Count > 1 && parts[^1] is "sonar" or "tiered" or "disabled")
            parts.RemoveAt(parts.Count - 1);

        string? suffix = null;
        if (parts.Count > 2 && parts[^1] is "low" or "medium" or "high" or "xhigh" or "max" or "thinking")
        {
            suffix = parts[^1] switch
            {
                "xhigh" => "XHigh",
                _ => char.ToUpperInvariant(parts[^1][0]) + parts[^1][1..]
            };
            parts.RemoveAt(parts.Count - 1);
        }

        var formatted = new List<string>(parts.Count);
        for (int i = 0; i < parts.Count; i++)
        {
            var p = parts[i];
            if (p.Equals("gpt", StringComparison.OrdinalIgnoreCase) || p.Equals("oss", StringComparison.OrdinalIgnoreCase))
                formatted.Add(p.ToUpperInvariant());
            else if (double.TryParse(p, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out _))
                formatted.Add(p);
            else
                formatted.Add(char.ToUpperInvariant(p[0]) + p[1..]);
        }

        var name = string.Join(' ', formatted);
        return suffix is null ? name : $"{name} ({suffix})";
    }

    private static int ModelSortOrder(string displayName, string modelId)
    {
        if (modelId.Contains("gemini-4", StringComparison.OrdinalIgnoreCase)
            || displayName.Contains("Gemini 4", StringComparison.OrdinalIgnoreCase)) return 0;
        if (modelId.Contains("gemini-3.8", StringComparison.OrdinalIgnoreCase)
            || displayName.Contains("Gemini 3.8", StringComparison.OrdinalIgnoreCase)) return 1;
        if (displayName.Contains("Gemini", StringComparison.OrdinalIgnoreCase)) return 2;
        if (displayName.Contains("Claude", StringComparison.OrdinalIgnoreCase)) return 3;
        return 4;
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
        var email = LocalFiles.ReadJsonString(credObj, "id_token_email") ?? LocalFiles.ReadJsonString(credObj, "email")
            ?? ReadLiveAccount().Email
            ?? throw new UserError("凭据中未包含邮箱信息。");
        var method = LocalFiles.ReadJsonString(credObj, "auth_method") ?? LocalFiles.ReadJsonString(credObj, "type") ?? "oauth";

        var accounts = ReadAccounts();
        int idx = accounts.FindIndex(a => string.Equals(a.Email, email, StringComparison.OrdinalIgnoreCase));
        var label = !string.IsNullOrWhiteSpace(customLabel) ? customLabel.Trim()
            : idx >= 0 ? accounts[idx].Label : email.Split('@')[0];

        var record = idx >= 0
            ? accounts[idx] with
            {
                Label = label,
                AuthMethod = method,
                Credential = credObj,
                UpdatedAt = DateTimeOffset.UtcNow
            }
            : new StoredAccountRecord(Guid.NewGuid(), email, label, method, credObj, DateTimeOffset.UtcNow);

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
            return LocalFiles.ReadJsonString(doc.RootElement, "agy.onboarding.lastLoginUsername");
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

    private List<StoredAccountRecord> ReadAccounts()
    {
        lock (_storeLock)
        {
            _cachedAccounts ??= File.Exists(AccountsPath)
                ? LocalFiles.ReadJson<List<StoredAccountRecord>>(AccountsPath, JsonOptions) ?? []
                : [];
            return [.. _cachedAccounts];
        }
    }

    private void WriteAccounts(List<StoredAccountRecord> accounts)
    {
        lock (_storeLock)
        {
            _cachedAccounts = [.. accounts];
            LocalFiles.WriteText(AccountsPath, JsonSerializer.Serialize(_cachedAccounts, JsonOptions));
        }
    }
}
