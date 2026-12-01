using System.Text.Json;
using System.Text.Json.Nodes;

namespace SnowHalo;

internal sealed record CodeSandboxSettings(
    bool EnableTerminalSandbox,
    string PermissionPreset,
    string AutoExecutionPolicy,
    string ArtifactReviewMode,
    string BrowserJsExecutionPolicy,
    List<string> AllowGrants,
    List<string> DenyGrants,
    bool IsFullyUnrestricted);

internal sealed record ConversationContextInfo(
    string Id,
    long PbBytes,
    double ContextPercent,
    int ArtifactCount,
    string BrainPath,
    DateTimeOffset UpdatedAt,
    long? TokensUsed = null,
    long? MaxContextTokens = null,
    string? ModelName = null);

internal sealed record SandboxStatus(
    CodeSandboxSettings CodeSandbox,
    string GeminiConfigPath,
    List<ConversationContextInfo> RecentContexts);

internal sealed class SandboxManager
{
    private static readonly JsonSerializerOptions PrettyJson = new() { WriteIndented = true };

    private static string GeminiDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini");

    public string GeminiConfigPath => Path.Combine(GeminiDir, "config", "config.json");

    public SandboxStatus GetStatus() => new(ReadCodeSandboxSettings(), GeminiConfigPath, ListRecentContexts());

    public static List<ConversationContextInfo> ListRecentContexts(int limit = 15)
    {
        var baseDir = Path.Combine(GeminiDir, "antigravity");
        var convDir = Path.Combine(baseDir, "conversations");
        var brainDir = Path.Combine(baseDir, "brain");
        if (!Directory.Exists(convDir)) return [];

        var dirInfo = new DirectoryInfo(convDir);
        var entries = dirInfo.EnumerateFiles("*.db")
            .Concat(dirInfo.EnumerateFiles("*.pb"))
            .GroupBy(f => Path.GetFileNameWithoutExtension(f.Name), StringComparer.OrdinalIgnoreCase)
            .Select(g =>
            {
                var primary = g.OrderByDescending(f => f.LastWriteTimeUtc).First();
                var wal = new FileInfo(primary.FullName + "-wal");
                long totalBytes = primary.Length + (wal.Exists ? wal.Length : 0);
                var updated = wal.Exists && wal.LastWriteTimeUtc > primary.LastWriteTimeUtc
                    ? wal.LastWriteTimeUtc : primary.LastWriteTimeUtc;
                return (Id: g.Key, File: primary, TotalBytes: totalBytes, UpdatedUtc: updated);
            })
            .OrderByDescending(x => x.UpdatedUtc)
            .Take(limit)
            .ToList();

        if (entries.Count == 0) return [];
        double scaleMax = Math.Max(entries.Max(x => x.TotalBytes), 20L * 1024 * 1024);
        var cache = ReadContextCache();

        var result = new List<ConversationContextInfo>(entries.Count);
        foreach (var item in entries)
        {
            var brainPath = Path.Combine(brainDir, item.Id);
            int artifacts = Directory.Exists(brainPath)
                ? Directory.EnumerateFiles(brainPath, "*", SearchOption.TopDirectoryOnly).Count()
                : 0;
            cache.TryGetValue(item.Id, out var cached);
            double pct = cached is { Max: > 0 }
                ? Math.Clamp(Math.Round((double)cached.Used / cached.Max * 100.0, 1), 0, 100)
                : Math.Clamp(Math.Round(item.TotalBytes / scaleMax * 100.0, 1), 1, 100);
            result.Add(new ConversationContextInfo(
                item.Id,
                item.TotalBytes,
                pct,
                artifacts,
                Directory.Exists(brainPath) ? brainPath : item.File.FullName,
                new DateTimeOffset(item.UpdatedUtc, TimeSpan.Zero),
                cached?.Used,
                cached?.Max > 0 ? cached.Max : null,
                cached?.Model));
        }
        return result;
    }

    private sealed record CachedContextEntry(long Used, long Max, string? Model);

    private static Dictionary<string, CachedContextEntry> ReadContextCache()
    {
        var map = new Dictionary<string, CachedContextEntry>(StringComparer.OrdinalIgnoreCase);
        var cachePath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "SnowHalo", "context-cache.json");
        if (!File.Exists(cachePath)) return map;
        try
        {
            using var doc = JsonDocument.Parse(LocalFiles.ReadText(cachePath));
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return map;
            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                if (prop.Value.ValueKind != JsonValueKind.Object) continue;
                long used = prop.Value.TryGetProperty("used", out var u) && u.TryGetInt64(out var uv) ? uv : 0;
                long max = prop.Value.TryGetProperty("max", out var m) && m.TryGetInt64(out var mv) ? mv : 0;
                string? model = TryGetStr(prop.Value, "model");
                if (max > 0 || used > 0) map[prop.Name] = new CachedContextEntry(used, max, model);
            }
        }
        catch { }
        return map;
    }

    private static string? TryGetStr(JsonElement el, string key) =>
        el.TryGetProperty(key, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    public CodeSandboxSettings ReadCodeSandboxSettings()
    {
        var root = ReadGeminiConfigObject();
        var us = root["userSettings"] as JsonObject;

        bool terminalSandbox = us?["enableTerminalSandbox"] is JsonValue tv && tv.TryGetValue<bool>(out var tb) ? tb : true;
        string preset = GetStr(us, "permissionPreset") ?? "AGENT_PERMISSION_PRESET_DEFAULT";
        string autoExec = GetStr(us, "autoExecutionPolicy") ?? "CASCADE_COMMANDS_AUTO_EXECUTION_AUTO";
        string review = GetStr(us, "artifactReviewMode") ?? "ARTIFACT_REVIEW_MODE_AUTO";
        string browserJs = GetStr(us, "browserJsExecutionPolicy") ?? "BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES";

        var grants = us?["globalPermissionGrants"] as JsonObject;
        var allow = ReadStringArray(grants?["allow"] as JsonArray);
        var deny = ReadStringArray(grants?["deny"] as JsonArray);

        bool unrestricted = !terminalSandbox
            && preset == "AGENT_PERMISSION_PRESET_TURBO"
            && autoExec == "CASCADE_COMMANDS_AUTO_EXECUTION_EAGER";

        return new CodeSandboxSettings(terminalSandbox, preset, autoExec, review, browserJs, allow, deny, unrestricted);
    }

    public CodeSandboxSettings SaveCodeSandboxSettings(CodeSandboxSettings next)
    {
        var root = ReadGeminiConfigObject();
        var us = root["userSettings"] as JsonObject ?? new JsonObject();
        root["userSettings"] = us;

        us["enableTerminalSandbox"] = next.EnableTerminalSandbox;
        us["sandboxEnabledAtV2Migration"] = next.EnableTerminalSandbox;
        us["permissionPreset"] = ValidateEnum(next.PermissionPreset,
            ["AGENT_PERMISSION_PRESET_TURBO", "AGENT_PERMISSION_PRESET_AUTO", "AGENT_PERMISSION_PRESET_DEFAULT", "AGENT_PERMISSION_PRESET_REQUEST_REVIEW", "AGENT_PERMISSION_PRESET_VETTED"],
            "AGENT_PERMISSION_PRESET_DEFAULT");
        us["autoExecutionPolicy"] = ValidateEnum(next.AutoExecutionPolicy,
            ["CASCADE_COMMANDS_AUTO_EXECUTION_EAGER", "CASCADE_COMMANDS_AUTO_EXECUTION_AUTO", "CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX", "CASCADE_COMMANDS_AUTO_EXECUTION_OFF"],
            "CASCADE_COMMANDS_AUTO_EXECUTION_AUTO");
        us["artifactReviewMode"] = ValidateEnum(next.ArtifactReviewMode,
            ["ARTIFACT_REVIEW_MODE_TURBO", "ARTIFACT_REVIEW_MODE_AUTO", "ARTIFACT_REVIEW_MODE_ALWAYS"],
            "ARTIFACT_REVIEW_MODE_AUTO");
        us["browserJsExecutionPolicy"] = ValidateEnum(next.BrowserJsExecutionPolicy,
            ["BROWSER_JS_EXECUTION_POLICY_TURBO", "BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES", "BROWSER_JS_EXECUTION_POLICY_ALWAYS_ASK", "BROWSER_JS_EXECUTION_POLICY_DISABLED"],
            "BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES");

        var grants = us["globalPermissionGrants"] as JsonObject ?? new JsonObject();
        if (next.AllowGrants is not null)
        {
            var arr = new JsonArray();
            foreach (var item in next.AllowGrants.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
                arr.Add(item.Trim());
            grants["allow"] = arr;
        }
        if (next.DenyGrants is not null)
        {
            var arr = new JsonArray();
            foreach (var item in next.DenyGrants.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
                arr.Add(item.Trim());
            grants["deny"] = arr;
        }
        us["globalPermissionGrants"] = grants;

        LocalFiles.WriteText(GeminiConfigPath, root.ToJsonString(PrettyJson));
        return ReadCodeSandboxSettings();
    }

    private JsonObject ReadGeminiConfigObject()
    {
        if (!File.Exists(GeminiConfigPath)) return new JsonObject();
        try
        {
            var raw = LocalFiles.ReadText(GeminiConfigPath);
            return JsonNode.Parse(raw) as JsonObject ?? new JsonObject();
        }
        catch (JsonException)
        {
            throw new UserError($"无法解析 {GeminiConfigPath}，请检查 JSON 格式。");
        }
    }

    private static List<string> ReadStringArray(JsonArray? arr)
    {
        var list = new List<string>();
        if (arr is null) return list;
        foreach (var node in arr)
        {
            if (node is JsonValue v && v.TryGetValue<string>(out var s) && !string.IsNullOrWhiteSpace(s))
                list.Add(s);
        }
        return list;
    }

    private static string? GetStr(JsonObject? obj, string key) =>
        obj?[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static string ValidateEnum(string? value, string[] allowed, string fallback) =>
        !string.IsNullOrWhiteSpace(value) && allowed.Contains(value, StringComparer.Ordinal) ? value : fallback;
}
