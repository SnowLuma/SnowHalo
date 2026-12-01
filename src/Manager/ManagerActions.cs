using System.Diagnostics;
using System.Text.Json;

namespace SnowHalo;

internal sealed record Preferences(
    bool TransparentBackground = true,
    int BackgroundTransparency = 37,
    string? AntigravityExecutable = null,
    bool AutoStartPrompted = false,
    bool ShortcutPrompted = false,
    bool RestartOnSwitch = true,
    string? CustomBackground = null);

internal sealed class ManagerActions(
    string dataDirectory,
    ProxyConfigStore proxyStore,
    AccountManager accountManager,
    SandboxManager sandboxManager,
    DesktopRuntime runtime,
    Form owner,
    Func<bool> backdropAttached,
    Action applyAppearance,
    IProgress<int> updateProgress)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly DesktopShortcuts _shortcuts = new(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
    private readonly AppUpdates _updates = new();
    private CancellationTokenSource? _oauthCts;
    private string PreferencesPath => Path.Combine(dataDirectory, "preferences.json");

    public Preferences Preferences { get; private set; } = ReadPreferences(Path.Combine(dataDirectory, "preferences.json"));
    public int EffectiveTransparency => Preferences.TransparentBackground ? Preferences.BackgroundTransparency : 0;

    public async Task<object?> DispatchAsync(string? action, JsonElement request)
    {
        switch (action)
        {
            case "state":
                Preferences = await Task.Run(() => ReadPreferences(PreferencesPath));
                return await StateAsync();
            case "check-update":
                return await _updates.CheckAsync();
            case "download-update":
                var download = await _updates.DownloadAsync(Path.Combine(dataDirectory, "Updates"), updateProgress);
                Process.Start(new ProcessStartInfo(download) { UseShellExecute = true })?.Dispose();
                return download;
            case "oauth-login":
                _oauthCts?.Cancel();
                _oauthCts?.Dispose();
                _oauthCts = new CancellationTokenSource();
                var logged = await accountManager.OAuthLoginAsync(proxyStore.Read().Proxy, _oauthCts.Token);
                return new { account = logged, accounts = accountManager.ListAccounts(), live = accountManager.ReadLiveAccount() };
            case "cancel-oauth-login":
                _oauthCts?.Cancel();
                return true;
            case "refresh-contexts":
                return SandboxManager.ListRecentContexts();
            case "launch-antigravity":
                proxyStore.SaveLaunchConfig(Preferences.AntigravityExecutable);
                return await runtime.StartAsync(proxyStore.ProxyConfigPath);
            case "stop-antigravity":
                return await runtime.StopAsync();
            case "restart-antigravity":
                proxyStore.SaveLaunchConfig(Preferences.AntigravityExecutable);
                return await runtime.RestartAsync(proxyStore.ProxyConfigPath);

            // Proxy config & diagnostics
            case "save-proxy-config":
                var nextCfg = Read<SnowHaloProxyConfig>(request);
                var savedCfg = proxyStore.Save(nextCfg);
                return new { config = savedCfg, sandbox = sandboxManager.GetStatus() };
            case "detect-system-proxy":
                var sys = ProxyConfigStore.TryDetectSystemProxy()
                    ?? throw new UserError("当前 Windows 未启用系统代理。");
                return new { type = sys.Type, host = sys.Host, port = sys.Port };
            case "probe-proxy":
                var probeCfg = request.TryGetProperty("proxy", out var pEl)
                    ? JsonSerializer.Deserialize<ProxyEndpointSettings>(pEl.GetRawText(), JsonOptions) ?? proxyStore.Read().Proxy
                    : proxyStore.Read().Proxy;
                return await ProxyDiagnostics.TestProxyAsync(probeCfg);
            case "probe-google":
                var cfgForCheck = proxyStore.Read();
                var token = await accountManager.ResolveFreshAccessTokenAsync(cfgForCheck.Proxy);
                return await ProxyDiagnostics.CheckGoogleAvailabilityAsync(cfgForCheck.Proxy, token);
            case "read-logs":
                return ProxyDiagnostics.ReadLogTail(dataDirectory);
            case "clear-logs":
                ProxyDiagnostics.ClearLogs(dataDirectory);
                return Array.Empty<string>();

            // Account management
            case "capture-account":
                var capLabel = TryGetStr(request, "label");
                var captured = accountManager.CaptureCurrentAccount(capLabel);
                return new { captured, accounts = accountManager.ListAccounts(), live = accountManager.ReadLiveAccount() };
            case "import-account":
                var rawJson = TryGetStr(request, "json") ?? "";
                var impLabel = TryGetStr(request, "label");
                var imp = accountManager.ImportAccount(rawJson, impLabel);
                return new { imported = imp, accounts = accountManager.ListAccounts(), live = accountManager.ReadLiveAccount() };
            case "export-account":
                var expId = ReadGuid(request, "id");
                return new { json = accountManager.ExportAccount(expId) };
            case "rename-account":
                accountManager.RenameAccount(ReadGuid(request, "id"), TryGetStr(request, "label") ?? "");
                return new { accounts = accountManager.ListAccounts() };
            case "delete-account":
                accountManager.DeleteAccount(ReadGuid(request, "id"));
                return new { accounts = accountManager.ListAccounts() };
            case "switch-account":
                var swId = ReadGuid(request, "id");
                var restart = request.TryGetProperty("restart", out var rs) && rs.ValueKind is JsonValueKind.True or JsonValueKind.False
                    ? rs.GetBoolean()
                    : Preferences.RestartOnSwitch;
                var email = accountManager.SwitchAccount(swId);
                if (restart && runtime.Status.Running)
                {
                    proxyStore.SaveLaunchConfig(Preferences.AntigravityExecutable);
                    await runtime.RestartAsync(proxyStore.ProxyConfigPath);
                }
                return new { email, accounts = accountManager.ListAccounts(), live = accountManager.ReadLiveAccount() };
            case "set-restart-on-switch":
                var restartVal = request.TryGetProperty("enabled", out var rv) && rv.ValueKind == JsonValueKind.True;
                SavePreferences(Preferences with { RestartOnSwitch = restartVal });
                return Preferences;
            case "create-shortcut":
            case "repair-shortcut":
                var clientExe = Preferences.AntigravityExecutable ?? AntigravityDesktop.FindExecutable();
                proxyStore.SaveLaunchConfig(Preferences.AntigravityExecutable);
                var ensured = _shortcuts.Ensure(proxyStore.ProxyConfigPath, clientExe);
                if (request.TryGetProperty("prompted", out var pr) && pr.ValueKind == JsonValueKind.True)
                    SavePreferences(Preferences with { ShortcutPrompted = true });
                return new { shortcut = ensured, preferences = Preferences };
            case "dismiss-shortcut-prompt":
                SavePreferences(Preferences with { ShortcutPrompted = true });
                return Preferences;
            case "remove-shortcut":
                return _shortcuts.Remove();
            case "locate-shortcut":
                var path = _shortcuts.Find()
                    ?? throw new UserError("尚未创建桌面快捷方式，请先创建后再定位。");
                DesktopLocator.Locate(path, "Antigravity (SnowHalo)", owner);
                return true;
            case "probe-account-quota":
                var qId = ReadGuid(request, "id");
                var quota = await accountManager.ProbeQuotaAsync(qId, proxyStore.Read().Proxy);
                return new { quota, accounts = accountManager.ListAccounts() };

            // Sandbox & Explorer
            case "save-code-sandbox":
                var csReq = Read<CodeSandboxSettings>(request);
                var nextUnrestricted = csReq.PermissionPreset == "SNOWHALO_UNRESTRICTED";
                var normalizedCs = nextUnrestricted
                    ? csReq with
                    {
                        EnableTerminalSandbox = false,
                        PermissionPreset = "AGENT_PERMISSION_PRESET_TURBO",
                        AutoExecutionPolicy = "CASCADE_COMMANDS_AUTO_EXECUTION_EAGER",
                        ArtifactReviewMode = "ARTIFACT_REVIEW_MODE_TURBO",
                        BrowserJsExecutionPolicy = "BROWSER_JS_EXECUTION_POLICY_TURBO"
                    }
                    : csReq;
                sandboxManager.SaveCodeSandboxSettings(normalizedCs);
                var cfgAfterCs = proxyStore.Save(proxyStore.Read() with { UnrestrictedSandbox = nextUnrestricted });
                return new { config = cfgAfterCs, sandbox = sandboxManager.GetStatus() };
            case "open-in-explorer":
                OpenInExplorer(TryGetStr(request, "path"));
                return true;
            case "open-data-dir":
                Directory.CreateDirectory(dataDirectory);
                Process.Start(new ProcessStartInfo(dataDirectory) { UseShellExecute = true })?.Dispose();
                return true;

            // Preferences & Appearance
            case "pick-antigravity-path":
                return PickAntigravityExecutable();
            case "reset-antigravity-path":
                SavePreferences(Preferences with { AntigravityExecutable = null });
                proxyStore.SaveLaunchConfig(null);
                return true;
            case "set-appearance":
                return SetAppearance(Read<AppearanceRequest>(request));
            case "pick-background":
                return PickBackground();
            case "reset-background":
                return ResetBackground();
            case "set-auto-start":
                return SetAutoStart(Read<AutoStartRequest>(request));
            default:
                throw new UserError("当前操作不可用。");
        }
    }

    private async Task<object> StateAsync()
    {
        var proxyConfig = await Task.Run(() => proxyStore.Read());
        await Task.Run(() => accountManager.EnsureLiveAccountCaptured());
        var live = await Task.Run(() => accountManager.ReadLiveAccount());
        var accounts = await Task.Run(() => accountManager.ListAccounts());
        var sandbox = await Task.Run(() => sandboxManager.GetStatus());
        var running = await runtime.RefreshAsync();
        var clientInfo = await Task.Run(() => AntigravityDesktop.InspectRuntime(Preferences.AntigravityExecutable));
        var shortcut = await Task.Run(() => _shortcuts.Inspect(proxyStore.ProxyConfigPath, Preferences.AntigravityExecutable ?? clientInfo.Executable));

        return new
        {
            app = new { version = AppUpdates.CurrentVersion, installed = AppUpdates.Installed },
            client = new { executable = clientInfo.Executable, error = clientInfo.Error },
            shortcut,
            running,
            proxyConfig,
            liveAccount = live,
            accounts,
            sandbox,
            preferences = Preferences,
            autoStartEnabled = AutoStart.IsEnabled(),
            backdropAvailable = backdropAttached()
        };
    }

    private bool PickAntigravityExecutable()
    {
        using var picker = new OpenFileDialog
        {
            Title = "选择 Antigravity 客户端",
            Filter = "Antigravity 客户端 (Antigravity.exe)|Antigravity.exe",
            InitialDirectory = Path.GetDirectoryName(Preferences.AntigravityExecutable ?? AntigravityDesktop.FindExecutable() ?? ""),
            RestoreDirectory = true
        };
        if (picker.ShowDialog(owner) != DialogResult.OK) return false;
        var executable = AntigravityDesktop.ValidateExecutable(picker.FileName);
        SavePreferences(Preferences with { AntigravityExecutable = executable });
        proxyStore.SaveLaunchConfig(executable);
        return true;
    }

    private Preferences SetAppearance(AppearanceRequest request)
    {
        var transparency = request.BackgroundTransparency is >= 0 and <= 100
            ? request.BackgroundTransparency.Value : Preferences.BackgroundTransparency;
        var next = Preferences with
        {
            TransparentBackground = request.TransparentBackground ?? Preferences.TransparentBackground,
            BackgroundTransparency = transparency
        };
        SavePreferences(next);
        applyAppearance();
        return next;
    }

    private Preferences? PickBackground()
    {
        using var picker = new OpenFileDialog
        {
            Title = "选择背景图片",
            Filter = "图片文件 (*.png;*.jpg;*.jpeg;*.webp;*.bmp)|*.png;*.jpg;*.jpeg;*.webp;*.bmp",
            RestoreDirectory = true
        };
        if (picker.ShowDialog(owner) != DialogResult.OK) return null;
        var bgDir = Path.Combine(dataDirectory, "backgrounds");
        Directory.CreateDirectory(bgDir);
        var ext = Path.GetExtension(picker.FileName).ToLowerInvariant();
        var fileName = $"bg-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}{ext}";
        var target = Path.Combine(bgDir, fileName);
        File.Copy(picker.FileName, target, overwrite: true);
        if (!string.IsNullOrEmpty(Preferences.CustomBackground))
        {
            var old = Path.Combine(bgDir, Preferences.CustomBackground);
            if (File.Exists(old)) try { File.Delete(old); } catch { }
        }
        var next = Preferences with { CustomBackground = fileName };
        SavePreferences(next);
        return next;
    }

    private Preferences ResetBackground()
    {
        if (!string.IsNullOrEmpty(Preferences.CustomBackground))
        {
            var old = Path.Combine(dataDirectory, "backgrounds", Preferences.CustomBackground);
            if (File.Exists(old)) try { File.Delete(old); } catch { }
        }
        var next = Preferences with { CustomBackground = null };
        SavePreferences(next);
        return next;
    }

    private object SetAutoStart(AutoStartRequest request)
    {
        if (request.Enabled is { } enabled) AutoStart.SetEnabled(enabled);
        var next = request.Prompted == true ? Preferences with { AutoStartPrompted = true } : Preferences;
        SavePreferences(next);
        return new { autoStartEnabled = AutoStart.IsEnabled(), preferences = next };
    }

    private void SavePreferences(Preferences preferences)
    {
        Preferences = preferences;
        LocalFiles.WriteText(PreferencesPath, JsonSerializer.Serialize(preferences, JsonOptions));
    }

    private static Preferences ReadPreferences(string path) =>
        LocalFiles.ReadJson<Preferences>(path, JsonOptions) ?? new Preferences();

    private static void OpenInExplorer(string? rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) throw new UserError("路径为空。");
        var full = Path.GetFullPath(rawPath.Trim());
        if (File.Exists(full))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{full}\"") { UseShellExecute = true })?.Dispose();
            return;
        }
        if (Directory.Exists(full))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{full}\"") { UseShellExecute = true })?.Dispose();
            return;
        }
        var parent = Path.GetDirectoryName(full);
        if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{parent}\"") { UseShellExecute = true })?.Dispose();
            return;
        }
        throw new UserError("找不到目标路径。");
    }

    private static T Read<T>(JsonElement request) =>
        JsonSerializer.Deserialize<T>(request.TryGetProperty("payload", out var payload) ? payload.GetRawText() : request.GetRawText(), JsonOptions)
        ?? throw new UserError("请求参数无效。");

    private static Guid ReadGuid(JsonElement request, string prop) =>
        request.TryGetProperty(prop, out var p) && Guid.TryParse(p.GetString(), out var g)
            ? g : throw new UserError("缺少有效的标识 ID。");

    private static string? TryGetStr(JsonElement request, string prop) =>
        request.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private sealed record AppearanceRequest(bool? TransparentBackground, int? BackgroundTransparency);
    private sealed record AutoStartRequest(bool? Enabled, bool? Prompted);
}
