using System.ComponentModel;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SnowHalo;

internal sealed partial class ManagerWindow : Form
{
    private const string HostName = "snowhalo.local";
    private const string StartPage = "https://" + HostName + "/index.html";
    private static readonly string WwwRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "wwwroot"));
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly string _dataDirectory;
    private readonly DesktopRuntime _runtime;
    private readonly CredentialWatcher _credentialWatcher;
    private readonly ManagerActions _actions;
    private readonly WebView2 _view = new() { Dock = DockStyle.Fill };
    private readonly NotifyIcon _tray;
    private readonly Icon? _trayIcon;
    private readonly ContextMenuStrip _trayMenu = new() { ShowImageMargin = false };
    private string? _pendingProtocolUri;
    private bool _exitRequested;

    public ManagerWindow(string localDataDirectory, string? initialProtocolUri = null)
    {
        _pendingProtocolUri = initialProtocolUri;
        _dataDirectory = Path.Combine(localDataDirectory, Program.AppName);
        var proxyStore = new ProxyConfigStore(_dataDirectory);
        var accounts = new AccountManager(_dataDirectory);
        var sandbox = new SandboxManager();
        _runtime = new DesktopRuntime(this, () => _actions?.Preferences.AntigravityExecutable);
        _runtime.StartObserving();
        _credentialWatcher = new CredentialWatcher(this, accounts);
        _credentialWatcher.Changed += (list, live) => Reply(new { type = "accounts", accounts = list, liveAccount = live });
        _credentialWatcher.Start();
        var updatesDir = Path.Combine(_dataDirectory, "Updates");
        _ = Task.Run(() => AppUpdates.CleanupStaleFiles(updatesDir));
        _actions = new ManagerActions(_dataDirectory, proxyStore, accounts, sandbox, _runtime, this,
            () => _backdrop.Attached, ApplyAppearance, ExitManager,
            new Progress<int>(percent => Reply(new { type = "update-progress", percent })));
        _runtime.Changed += status => Reply(new { type = "running", running = status });

        Text = Program.AppName;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Size = new Size(Math.Min(1240, Math.Max(900, area.Width - 48)), Math.Min(800, Math.Max(640, area.Height - 48)));
        MinimumSize = new Size(740, 560);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = BackdropFallback;
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        var trayIconPath = Path.Combine(AppContext.BaseDirectory, "tray.ico");
        _trayIcon = File.Exists(trayIconPath) ? new Icon(trayIconPath) : null;
        _trayMenu.Items.Add("打开 SnowHalo", null, (_, _) => RestoreManager());
        _trayMenu.Items.Add("启动 Antigravity", null, async (_, _) =>
        {
            try { await _runtime.StartAsync(proxyStore.ProxyConfigPath); }
            catch (UserError err) { NoticeWindow.Display(err.Message, this); }
        });
        _trayMenu.Items.Add("退出 SnowHalo", null, (_, _) => ExitManager());
        _tray = new NotifyIcon { Text = Program.AppName, Icon = _trayIcon ?? Icon, ContextMenuStrip = _trayMenu, Visible = true };
        _tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) RestoreManager(); };
        _view.DefaultBackgroundColor = Color.Transparent;
        Controls.Add(_view);
        Shown += async (_, _) => await InitializeViewAsync();
    }

    private async Task InitializeViewAsync()
    {
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(_dataDirectory, "WebView2"));
            if (IsDisposed) return;
            await _view.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            var core = _view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Profile.IsPasswordAutosaveEnabled = false;
            core.Settings.IsNonClientRegionSupportEnabled = true;
            core.AddWebResourceRequestedFilter($"https://{HostName}/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += HandleWebResourceRequested;
            core.NavigationStarting += (_, args) => args.Cancel = args.Uri != StartPage;
            core.FrameNavigationStarting += (_, args) => args.Cancel = true;
            core.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var target)
                    && target.Scheme is "http" or "https"
                    && !target.Host.Equals(HostName, StringComparison.OrdinalIgnoreCase))
                {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true })?.Dispose();
                }
            };
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (_, args) => args.Cancel = true;
            core.WebMessageReceived += ReceiveMessage;
            core.NavigationCompleted += (_, _) =>
            {
                if (_pendingProtocolUri is { } pending)
                {
                    _pendingProtocolUri = null;
                    ProcessProtocolUri(pending);
                }
            };
            core.Navigate(StartPage);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            NoticeWindow.Display("请安装 Microsoft Edge WebView2 Runtime 后重新打开此程序。", this);
            ExitManager();
        }
        catch (Exception)
        {
            if (IsDisposed) return;
            NoticeWindow.Display("无法初始化管理界面。请检查 WebView2 Runtime 和程序目录。", this);
            ExitManager();
        }
    }

    private void HandleWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        const string originPrefix = "https://" + HostName + "/";
        if (!args.Request.Uri.StartsWith(originPrefix, StringComparison.OrdinalIgnoreCase)) return;

        var relative = Uri.UnescapeDataString(args.Request.Uri[originPrefix.Length..].Split('?', '#')[0]);
        string? fullPath = null;
        if (relative.StartsWith("backgrounds/", StringComparison.OrdinalIgnoreCase))
        {
            var fileName = Path.GetFileName(relative["backgrounds/".Length..]);
            if (!string.IsNullOrEmpty(fileName))
                fullPath = Path.Combine(_dataDirectory, "backgrounds", fileName);
        }
        else
        {
            var candidate = Path.GetFullPath(Path.Combine(WwwRoot, relative.Replace('/', Path.DirectorySeparatorChar)));
            if (candidate.StartsWith(WwwRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                fullPath = candidate;
        }

        if (fullPath is null || !File.Exists(fullPath))
        {
            args.Response = _view.CoreWebView2.Environment.CreateWebResourceResponse(Stream.Null, 404, "Not Found", "");
            return;
        }

        var contentType = Path.GetExtension(fullPath).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" or ".mjs" => "application/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".json" => "application/json; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".ico" => "image/x-icon",
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".webp" => "image/webp",
            ".bmp" => "image/bmp",
            ".woff2" => "font/woff2",
            _ => "application/octet-stream"
        };
        var stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        args.Response = _view.CoreWebView2.Environment.CreateWebResourceResponse(stream, 200, "OK", $"Content-Type: {contentType}");
    }

    private async void ReceiveMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (args.Source != StartPage) return;

        string? requestId = null;
        try
        {
            using var json = JsonDocument.Parse(args.WebMessageAsJson);
            var request = json.RootElement;
            var action = request.ValueKind == JsonValueKind.Object
                && request.TryGetProperty("action", out var act) && act.ValueKind == JsonValueKind.String
                ? act.GetString() : null;
            if (HandleWindowAction(action, request)) return;
            requestId = request.ValueKind == JsonValueKind.Object
                && request.TryGetProperty("requestId", out var idProp) && idProp.ValueKind == JsonValueKind.String
                ? idProp.GetString() : null;
            if (requestId is null) return;
            var result = await _actions.DispatchAsync(action, request);
            Reply(new { requestId, ok = true, result });
        }
        catch (Exception exception) when (requestId is not null)
        {
            var error = exception switch
            {
                UserError userError => userError.Message,
                UnauthorizedAccessException => "Windows 拒绝访问目标目录或文件，请检查权限。",
                IOException => "无法读取或保存本地文件，请检查目录权限和文件占用情况。",
                Win32Exception => "Windows 无法完成该操作，请检查客户端安装和目录权限。",
                JsonException => "数据解析失败，请检查配置文件格式。",
                System.Net.Http.HttpRequestException => "网络请求失败，请检查代理连通性。",
                OperationCanceledException => "操作超时，请稍后重试。",
                _ => "操作失败，请刷新界面后重试。"
            };
            Reply(new { requestId, ok = false, error });
        }
        catch (JsonException) { }
    }

    private void Reply(object payload)
    {
        if (!IsDisposed && _view.CoreWebView2 is { } core)
            core.PostWebMessageAsJson(JsonSerializer.Serialize(payload, JsonOptions));
    }

    internal void RequestActivation(string? protocolUri = null)
    {
        if (!IsHandleCreated || IsDisposed) return;
        try
        {
            BeginInvoke(() =>
            {
                RestoreManager();
                if (!string.IsNullOrEmpty(protocolUri))
                    ProcessProtocolUri(protocolUri);
            });
        }
        catch (InvalidOperationException) { }
    }

    private void ProcessProtocolUri(string uri)
    {
        if (uri.StartsWith("snowhalo://", StringComparison.OrdinalIgnoreCase))
        {
            var route = uri["snowhalo://".Length..].Trim('/');
            Reply(new { type = "protocol", route });
        }
    }

    private void RestoreManager()
    {
        if (IsDisposed) return;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData != (Keys.Alt | Keys.F4)) return base.ProcessCmdKey(ref msg, keyData);
        ExitManager();
        return true;
    }

    private void ExitManager()
    {
        _exitRequested = true;
        Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (!e.Cancel && !_exitRequested && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _credentialWatcher.Dispose();
        _runtime.Dispose();
        _backdrop.Dispose();
        base.OnFormClosed(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _tray.Visible = false;
            _tray.Dispose();
            _trayIcon?.Dispose();
            _trayMenu.Dispose();
        }
        base.Dispose(disposing);
    }
}
