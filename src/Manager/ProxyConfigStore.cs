using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed record ProxyEndpointSettings(
    bool Enabled = true,
    string Type = "socks5",
    string Host = "127.0.0.1",
    int Port = 7890,
    string Username = "",
    string Password = "");

internal sealed record FakeIpSettings(
    bool Enabled = true,
    string Cidr = "198.18.0.0/15");

internal sealed record TimeoutSettings(
    int Connect = 5000,
    int Send = 5000,
    int Recv = 5000);

internal sealed record RoutingSettings(
    [property: JsonPropertyName("use_default_private")] bool UseDefaultPrivate = true);

internal sealed record ProxyRulesSettings(
    [property: JsonPropertyName("allowed_ports")] List<int>? AllowedPorts = null,
    [property: JsonPropertyName("udp_mode")] string UdpMode = "auto",
    [property: JsonPropertyName("ipv6_mode")] string Ipv6Mode = "proxy",
    [property: JsonPropertyName("dns_mode")] string DnsMode = "fake_ip",
    RoutingSettings? Routing = null)
{
    public List<int> EffectivePorts => AllowedPorts ?? [80, 443];
    public RoutingSettings EffectiveRouting => Routing ?? new RoutingSettings();
}

internal sealed record ExtensionSettings(
    [property: JsonPropertyName("markdown_context_menu")] bool MarkdownContextMenu = true,
    [property: JsonPropertyName("context_display")] bool ContextDisplay = true);

internal sealed record SnowHaloProxyConfig(
    ProxyEndpointSettings Proxy,
    [property: JsonPropertyName("fake_ip")] FakeIpSettings FakeIp,
    TimeoutSettings Timeout,
    [property: JsonPropertyName("child_injection")] bool ChildInjection = true,
    [property: JsonPropertyName("child_injection_mode")] string ChildInjectionMode = "filtered",
    [property: JsonPropertyName("target_processes")] List<string>? TargetProcesses = null,
    [property: JsonPropertyName("child_injection_exclude")] List<string>? ChildInjectionExclude = null,
    [property: JsonPropertyName("proxy_rules")] ProxyRulesSettings? ProxyRules = null,
    [property: JsonPropertyName("log_level")] string LogLevel = "info",
    [property: JsonPropertyName("traffic_logging")] bool TrafficLogging = true,
    [property: JsonPropertyName("unrestricted_sandbox")] bool UnrestrictedSandbox = true,
    [property: JsonPropertyName("extensions")] ExtensionSettings? Extensions = null)
{
    public static SnowHaloProxyConfig CreateDefault() => new(
        new ProxyEndpointSettings(),
        new FakeIpSettings(),
        new TimeoutSettings(),
        ChildInjection: true,
        ChildInjectionMode: "filtered",
        TargetProcesses: ["Antigravity.exe", "language_server.exe", "language_server_windows", "node.exe", "agy.exe"],
        ChildInjectionExclude: ["crashpad_handler.exe", "conhost.exe", "WerFault.exe"],
        ProxyRules: new ProxyRulesSettings([80, 443], "auto", "proxy", "fake_ip", new RoutingSettings()),
        LogLevel: "info",
        TrafficLogging: true,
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

        var fake = cfg.FakeIp ?? new FakeIpSettings();
        var timeout = cfg.Timeout ?? new TimeoutSettings();
        var rules = cfg.ProxyRules ?? new ProxyRulesSettings();
        return cfg with
        {
            Proxy = p with { Type = type, Host = host, Port = port, Username = p.Username ?? "", Password = p.Password ?? "" },
            FakeIp = fake with { Cidr = string.IsNullOrWhiteSpace(fake.Cidr) ? "198.18.0.0/15" : fake.Cidr.Trim() },
            Timeout = new TimeoutSettings(
                Math.Clamp(timeout.Connect, 500, 60000),
                Math.Clamp(timeout.Send, 500, 60000),
                Math.Clamp(timeout.Recv, 500, 60000)),
            TargetProcesses = cfg.TargetProcesses is { Count: > 0 } ? cfg.TargetProcesses : ["Antigravity.exe", "language_server.exe", "language_server_windows", "node.exe", "agy.exe"],
            ChildInjectionExclude = cfg.ChildInjectionExclude ?? ["crashpad_handler.exe", "conhost.exe", "WerFault.exe"],
            ProxyRules = rules with
            {
                AllowedPorts = rules.EffectivePorts,
                Routing = rules.EffectiveRouting,
                DnsMode = rules.DnsMode is "direct" ? "direct" : "fake_ip",
                Ipv6Mode = rules.Ipv6Mode is "direct" or "block" ? rules.Ipv6Mode : "proxy",
                UdpMode = rules.UdpMode is "block" ? "block" : "auto"
            },
            Extensions = cfg.Extensions ?? new ExtensionSettings()
        };
    }
}
