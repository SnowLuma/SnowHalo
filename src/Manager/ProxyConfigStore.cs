using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SnowHalo;

internal sealed record ProxyEndpointSettings(
    bool Enabled = false,
    string Type = "socks5",
    string Host = "",
    int Port = 0);

internal sealed record TimeoutSettings(
    int Connect = 5000,
    int Send = 5000,
    int Recv = 5000);

internal sealed record RoutingSettings(
    [property: JsonPropertyName("use_default_private")] bool UseDefaultPrivate = true);

internal sealed record ProxyRulesSettings(
    RoutingSettings? Routing = null)
{
    public RoutingSettings EffectiveRouting => Routing ?? new RoutingSettings();
}

internal sealed record ExtensionSettings(
    [property: JsonPropertyName("markdown_context_menu")] bool MarkdownContextMenu = true,
    [property: JsonPropertyName("context_display")] bool ContextDisplay = true,
    [property: JsonPropertyName("hide_voice_buttons")] bool HideVoiceButtons = true,
    [property: JsonPropertyName("chinese_localization")] bool ChineseLocalization = false);

internal sealed record SnowHaloProxyConfig(
    ProxyEndpointSettings Proxy,
    TimeoutSettings Timeout,
    [property: JsonPropertyName("proxy_rules")] ProxyRulesSettings? ProxyRules = null,
    [property: JsonPropertyName("unrestricted_sandbox")] bool UnrestrictedSandbox = true,
    [property: JsonPropertyName("extensions")] ExtensionSettings? Extensions = null)
{
    public static SnowHaloProxyConfig CreateDefault() => new(
        new ProxyEndpointSettings(),
        new TimeoutSettings(),
        ProxyRules: new ProxyRulesSettings(new RoutingSettings()),
        UnrestrictedSandbox: true,
        Extensions: new ExtensionSettings());
}

internal sealed class ProxyConfigStore(string dataDirectory)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    public string ProxyConfigPath => Path.Combine(dataDirectory, "proxy-config.json");
    public string LaunchConfigPath => Path.Combine(dataDirectory, "launch.json");

    public SnowHaloProxyConfig Read()
    {
        var loaded = LocalFiles.ReadJson<SnowHaloProxyConfig>(ProxyConfigPath, JsonOptions);
        if (loaded is not null) return Normalize(loaded);

        var initial = SnowHaloProxyConfig.CreateDefault();
        if (TryDetectSystemProxy() is { } sys)
            initial = initial with { Proxy = new(true, sys.Type, sys.Host, sys.Port) };
        Save(initial);
        return initial;
    }

    public SnowHaloProxyConfig Save(SnowHaloProxyConfig config)
    {
        var normalized = Normalize(config);
        LocalFiles.WriteText(ProxyConfigPath, JsonSerializer.Serialize(normalized, JsonOptions));
        AntigravityDesktop.NotifyShellUpdate();
        return normalized;
    }

    public void SaveLaunchConfig(string? antigravityExecutable)
    {
        var obj = new Dictionary<string, string?> { ["antigravityExecutable"] = antigravityExecutable };
        LocalFiles.WriteText(LaunchConfigPath, JsonSerializer.Serialize(obj, JsonOptions));
    }

    public static (string Type, string Host, int Port)? TryDetectSystemProxy()
    {
        if (WinHttpGetIEProxyConfigForCurrentUser(out var ie))
        {
            var raw = Marshal.PtrToStringUni(ie.lpszProxy);
            FreeWinHttpPtrs(ie.lpszAutoConfigUrl, ie.lpszProxy, ie.lpszProxyBypass);
            if (ParseWinHttpProxyList(raw) is { } ieProxy) return ieProxy;
        }

        if (WinHttpGetDefaultProxyConfiguration(out var def))
        {
            var raw = def.dwAccessType == 3 ? Marshal.PtrToStringUni(def.lpszProxy) : null;
            FreeWinHttpPtrs(def.lpszProxy, def.lpszProxyBypass);
            if (ParseWinHttpProxyList(raw) is { } defProxy) return defProxy;
        }

        return null;
    }

    private static (string Type, string Host, int Port)? ParseWinHttpProxyList(string? server)
    {
        if (string.IsNullOrWhiteSpace(server)) return null;
        var parts = server.Split([';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var entry = parts.FirstOrDefault(s => s.StartsWith("socks=", StringComparison.OrdinalIgnoreCase))
            ?? parts.FirstOrDefault(s => s.StartsWith("https=", StringComparison.OrdinalIgnoreCase))
            ?? parts.FirstOrDefault();
        if (entry is null) return null;

        var eq = entry.IndexOf('=');
        var defType = eq > 0 && entry[..eq].Equals("socks", StringComparison.OrdinalIgnoreCase) ? "socks5" : "http";
        return TryParseProxy(eq >= 0 ? entry[(eq + 1)..] : entry, defType);
    }

    private static void FreeWinHttpPtrs(params IntPtr[] ptrs)
    {
        foreach (var ptr in ptrs)
            if (ptr != IntPtr.Zero) GlobalFree(ptr);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINHTTP_CURRENT_USER_IE_PROXY_CONFIG
    {
        public int fAutoDetect;
        public IntPtr lpszAutoConfigUrl;
        public IntPtr lpszProxy;
        public IntPtr lpszProxyBypass;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINHTTP_PROXY_INFO
    {
        public uint dwAccessType;
        public IntPtr lpszProxy;
        public IntPtr lpszProxyBypass;
    }

    [DllImport("winhttp.dll", SetLastError = true)]
    private static extern bool WinHttpGetIEProxyConfigForCurrentUser(out WINHTTP_CURRENT_USER_IE_PROXY_CONFIG pProxyConfig);

    [DllImport("winhttp.dll", SetLastError = true)]
    private static extern bool WinHttpGetDefaultProxyConfiguration(out WINHTTP_PROXY_INFO pProxyInfo);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GlobalFree(IntPtr hMem);

    private static (string Type, string Host, int Port)? TryParseProxy(string? raw, string defaultType)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var text = raw.Trim().TrimEnd('/');
        var candidate = text.Contains("://", StringComparison.Ordinal) ? text : $"{defaultType}://{text}";
        if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host) || uri.Port is <= 0 or > 65535)
            return null;
        return (uri.Scheme.StartsWith("socks", StringComparison.OrdinalIgnoreCase) ? "socks5" : "http", uri.Host.Trim('[', ']'), uri.Port);
    }

    private static SnowHaloProxyConfig Normalize(SnowHaloProxyConfig cfg)
    {
        var p = cfg.Proxy ?? new ProxyEndpointSettings();
        var type = p.Type?.Trim().ToLowerInvariant() == "http" ? "http" : "socks5";
        var host = p.Host?.Trim() ?? "";
        var port = p.Port is > 0 and <= 65535 ? p.Port : 0;
        var enabled = p.Enabled && host.Length > 0 && port > 0;

        var timeout = cfg.Timeout ?? new TimeoutSettings();
        var rules = cfg.ProxyRules ?? new ProxyRulesSettings();
        return cfg with
        {
            Proxy = p with { Enabled = enabled, Type = type, Host = host, Port = port },
            Timeout = new TimeoutSettings(
                Math.Clamp(timeout.Connect, 500, 60000),
                Math.Clamp(timeout.Send, 500, 60000),
                Math.Clamp(timeout.Recv, 500, 60000)),
            ProxyRules = rules with { Routing = rules.EffectiveRouting },
            Extensions = cfg.Extensions ?? new ExtensionSettings()
        };
    }
}
