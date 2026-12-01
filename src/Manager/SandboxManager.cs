using System.Runtime.InteropServices;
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

internal sealed record SandboxStatus(
    bool ElectronNoSandbox,
    bool ChildInjectionEnabled,
    CodeSandboxSettings CodeSandbox,
    string GeminiConfigPath,
    string? InstallationUuid,
    string? LastSelectedModel,
    string? ProductSkin,
    bool ShortcutExists,
    string ShortcutPath,
    string AgyHelperPath,
    bool AgyHelperExists);

internal sealed class SandboxManager(string dataDirectory)
{
    private static readonly JsonSerializerOptions PrettyJson = new() { WriteIndented = true };

    private static string GeminiDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini");

    private static string GeminiAntigravityDir => Path.Combine(GeminiDir, "antigravity");
    public string GeminiConfigPath => Path.Combine(GeminiDir, "config", "config.json");

    public string ShortcutPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolderOption.DoNotVerify),
        "Antigravity (SnowHalo).lnk");

    public string AgyHelperPath => Path.Combine(dataDirectory, "bin", "agy-unrestricted.cmd");

    public SandboxStatus GetStatus(SnowHaloProxyConfig cfg)
    {
        string? uuid = null;
        string? model = null;
        string? skin = null;

        var idPath = Path.Combine(GeminiAntigravityDir, "installation_id");
        if (File.Exists(idPath)) uuid = LocalFiles.ReadText(idPath).Trim();

        var pbtxtPath = Path.Combine(GeminiAntigravityDir, "antigravity_state.pbtxt");
        if (File.Exists(pbtxtPath))
        {
            foreach (var line in LocalFiles.ReadText(pbtxtPath).Split('\n'))
            {
                var trimmed = line.Trim();
                if (trimmed.StartsWith("last_selected_agent_model:", StringComparison.Ordinal))
                    model = trimmed["last_selected_agent_model:".Length..].Trim();
                else if (trimmed.StartsWith("product_skin:", StringComparison.Ordinal))
                    skin = trimmed["product_skin:".Length..].Trim();
            }
        }

        return new SandboxStatus(
            cfg.UnrestrictedSandbox,
            cfg.ChildInjection,
            ReadCodeSandboxSettings(),
            GeminiConfigPath,
            uuid,
            model,
            skin,
            File.Exists(ShortcutPath),
            ShortcutPath,
            AgyHelperPath,
            File.Exists(AgyHelperPath));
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

    public CodeSandboxSettings ApplyUnrestrictedPreset(bool unrestricted)
    {
        var current = ReadCodeSandboxSettings();
        if (unrestricted)
        {
            return SaveCodeSandboxSettings(current with
            {
                EnableTerminalSandbox = false,
                PermissionPreset = "AGENT_PERMISSION_PRESET_TURBO",
                AutoExecutionPolicy = "CASCADE_COMMANDS_AUTO_EXECUTION_EAGER",
                ArtifactReviewMode = "ARTIFACT_REVIEW_MODE_TURBO",
                BrowserJsExecutionPolicy = "BROWSER_JS_EXECUTION_POLICY_TURBO"
            });
        }
        return SaveCodeSandboxSettings(current with
        {
            EnableTerminalSandbox = true,
            PermissionPreset = "AGENT_PERMISSION_PRESET_DEFAULT",
            AutoExecutionPolicy = "CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX",
            ArtifactReviewMode = "ARTIFACT_REVIEW_MODE_AUTO",
            BrowserJsExecutionPolicy = "BROWSER_JS_EXECUTION_POLICY_MODEL_DECIDES"
        });
    }

    public void CreateOrUpdateDesktopShortcut(string? antigravityExecutable)
    {
        var launcher = Path.Combine(AppContext.BaseDirectory, "SnowHaloLauncher.exe");
        if (!File.Exists(launcher))
            throw new UserError("找不到 SnowHaloLauncher.exe。");
        var iconTarget = antigravityExecutable ?? AntigravityDesktop.FindExecutable() ?? launcher;

        var shellType = Type.GetTypeFromProgID("WScript.Shell")
            ?? throw new UserError("无法创建 Windows 快捷方式对象。");
        dynamic shell = Activator.CreateInstance(shellType)!;
        try
        {
            dynamic shortcut = shell.CreateShortcut(ShortcutPath);
            try
            {
                shortcut.TargetPath = launcher;
                shortcut.WorkingDirectory = AppContext.BaseDirectory;
                shortcut.Description = "通过 SnowHalo 启动 Antigravity（透明代理 + 无限制沙盒 + 界面状态显示）";
                shortcut.IconLocation = $"{iconTarget},0";
                shortcut.Save();
            }
            finally { Marshal.FinalReleaseComObject(shortcut); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    public void RemoveDesktopShortcut()
    {
        if (File.Exists(ShortcutPath)) File.Delete(ShortcutPath);
    }

    public string EnsureAgyUnrestrictedHelper()
    {
        var script = "@echo off\r\n" +
                     "REM SnowHalo Unrestricted CLI Helper\r\n" +
                     "agy --dangerously-skip-permissions %*\r\n";
        LocalFiles.WriteText(AgyHelperPath, script);
        return AgyHelperPath;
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
