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

internal sealed record TimeAnalyticsSnapshot(
    int Total24h,
    int Total7d,
    int[] Hourly24,
    int[] Daily7,
    string UpdatedAt);

internal sealed record SandboxStatus(
    CodeSandboxSettings CodeSandbox,
    string GeminiConfigPath);

internal sealed class SandboxManager
{
    private static readonly JsonSerializerOptions PrettyJson = new() { WriteIndented = true };

    private static string GeminiDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini");

    public string GeminiConfigPath => Path.Combine(GeminiDir, "config", "config.json");

    public SandboxStatus GetStatus() => new(ReadCodeSandboxSettings(), GeminiConfigPath);

    public static TimeAnalyticsSnapshot ReadTimeAnalytics()
    {
        var hourly = new int[24];
        var daily = new int[7];
        var convDir = Path.Combine(GeminiDir, "antigravity", "conversations");
        var nowUtc = DateTime.UtcNow;
        var nowLocalDate = DateTime.Now.Date;
        int total24 = 0, total7d = 0;

        if (Directory.Exists(convDir))
        {
            try
            {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var files = new DirectoryInfo(convDir)
                    .EnumerateFiles()
                    .Where(f => f.Extension.Equals(".db", StringComparison.OrdinalIgnoreCase)
                             || f.Extension.Equals(".pb", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(f => f.LastWriteTimeUtc);

                foreach (var f in files)
                {
                    var key = Path.GetFileNameWithoutExtension(f.Name);
                    if (!seen.Add(key)) continue;

                    var mtimeUtc = f.LastWriteTimeUtc;
                    var ageHours = (nowUtc - mtimeUtc).TotalHours;
                    if (ageHours is >= 0 and < 24)
                    {
                        int idx24 = Math.Clamp(23 - (int)Math.Floor(ageHours), 0, 23);
                        hourly[idx24]++;
                        total24++;
                    }

                    int dayDiff = (nowLocalDate - mtimeUtc.ToLocalTime().Date).Days;
                    if (dayDiff is >= 0 and < 7)
                    {
                        daily[6 - dayDiff]++;
                        total7d++;
                    }
                }
            }
            catch { }
        }

        return new TimeAnalyticsSnapshot(total24, total7d, hourly, daily, DateTimeOffset.UtcNow.ToString("O"));
    }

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
        LocalFiles.ReadJsonString(obj, key);

    private static string ValidateEnum(string? value, string[] allowed, string fallback) =>
        !string.IsNullOrWhiteSpace(value) && allowed.Contains(value, StringComparer.Ordinal) ? value : fallback;
}
