using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed record ProxyEndpointSettings(
    bool Enabled = true,
    string Type = "socks5",
    string Host = "127.0.0.1",
    int Port = 7890);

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
        if (loaded is null)
        {
            var initial = SnowHaloProxyConfig.CreateDefault();
            if (TryDetectSystemProxy() is { } sys)
            {
                initial = initial with
                {
                    Proxy = initial.Proxy with { Enabled = true, Type = sys.Type, Host = sys.Host, Port = sys.Port }
                };
            }
            Save(initial);
            return initial;
        }
        return Normalize(loaded);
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
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
            if (key is null) return null;
            var enabled = key.GetValue("ProxyEnable") as int?;
            if (enabled != 1) return null;
            if (key.GetValue("ProxyServer") is not string server || string.IsNullOrWhiteSpace(server)) return null;

            string entry = server.Split(';', StringSplitOptions.RemoveEmptyEntries)
                .FirstOrDefault(s => s.StartsWith("socks=", StringComparison.OrdinalIgnoreCase))
                ?? server.Split(';', StringSplitOptions.RemoveEmptyEntries)
                .FirstOrDefault(s => s.StartsWith("https=", StringComparison.OrdinalIgnoreCase))
                ?? server.Split(';', StringSplitOptions.RemoveEmptyEntries).First();

            string type = "http";
            if (entry.StartsWith("socks=", StringComparison.OrdinalIgnoreCase))
            {
                type = "socks5";
                entry = entry["socks=".Length..];
            }
            else if (entry.Contains('='))
            {
                entry = entry[(entry.IndexOf('=') + 1)..];
            }
            if (Uri.TryCreate(entry.Contains("://") ? entry : $"{type}://{entry}", UriKind.Absolute, out var uri) && uri.Port > 0)
            {
                return (uri.Scheme.StartsWith("socks", StringComparison.OrdinalIgnoreCase) ? "socks5" : "http", uri.Host, uri.Port);
            }
        }
        catch { }
        return null;
    }

    private static SnowHaloProxyConfig Normalize(SnowHaloProxyConfig cfg)
    {
        var p = cfg.Proxy ?? new ProxyEndpointSettings();
        var type = p.Type?.Trim().ToLowerInvariant() == "http" ? "http" : "socks5";
        var host = string.IsNullOrWhiteSpace(p.Host) ? "127.0.0.1" : p.Host.Trim();
        var port = p.Port is > 0 and <= 65535 ? p.Port : 7890;

        var timeout = cfg.Timeout ?? new TimeoutSettings();
        var rules = cfg.ProxyRules ?? new ProxyRulesSettings();
        return cfg with
        {
            Proxy = p with { Type = type, Host = host, Port = port },
            Timeout = new TimeoutSettings(
                Math.Clamp(timeout.Connect, 500, 60000),
                Math.Clamp(timeout.Send, 500, 60000),
                Math.Clamp(timeout.Recv, 500, 60000)),
            ProxyRules = rules with { Routing = rules.EffectiveRouting },
            Extensions = cfg.Extensions ?? new ExtensionSettings()
        };
    }
}
