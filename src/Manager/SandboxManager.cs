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
    DateTimeOffset UpdatedAt);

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

        var files = new DirectoryInfo(convDir)
            .EnumerateFiles("*.pb")
            .OrderByDescending(f => f.LastWriteTimeUtc)
            .Take(limit);

        var result = new List<ConversationContextInfo>();
        foreach (var file in files)
        {
            var id = Path.GetFileNameWithoutExtension(file.Name);
            var brainPath = Path.Combine(brainDir, id);
            int artifacts = Directory.Exists(brainPath)
                ? Directory.EnumerateFiles(brainPath, "*", SearchOption.TopDirectoryOnly).Count()
                : 0;
            // Empirical footprint ratio relative to a ~1.5 MB typical long conversation window
            double pct = Math.Clamp(Math.Round(file.Length / 15000.0, 1), 1, 100);
            result.Add(new ConversationContextInfo(
                id,
                file.Length,
                pct,
                artifacts,
                Directory.Exists(brainPath) ? brainPath : file.FullName,
                new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero)));
        }
        return result;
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
        obj?[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static string ValidateEnum(string? value, string[] allowed, string fallback) =>
        !string.IsNullOrWhiteSpace(value) && allowed.Contains(value, StringComparer.Ordinal) ? value : fallback;
}
