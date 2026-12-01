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
    [property: JsonPropertyName("use_default_private")] bool UseDefaultPrivate = true,
    [property: JsonPropertyName("default_action")] string DefaultAction = "proxy",
    bool Enabled = true);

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

internal sealed record OverlaySettings(
    bool Enabled = true,
    string Position = "top-right",
    [property: JsonPropertyName("account_email")] string AccountEmail = "");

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
    OverlaySettings? Overlay = null)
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
        Overlay: new OverlaySettings());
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

    public SnowHaloProxyConfig UpdateOverlayEmail(string email)
    {
        var cfg = Read();
        var next = cfg with { Overlay = (cfg.Overlay ?? new OverlaySettings()) with { AccountEmail = email } };
        return Save(next);
    }

    public SnowHaloProxyConfig? TryImportAntigravityProxyConfig(string? antigravityExecutable)
    {
        var exe = antigravityExecutable ?? AntigravityDesktop.FindExecutable();
        if (string.IsNullOrWhiteSpace(exe)) return null;
        var configPath = Path.Combine(Path.GetDirectoryName(exe)!, "config.json");
        if (!File.Exists(configPath)) return null;

        var raw = LocalFiles.ReadText(configPath);
        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        var current = Read();

        var proxy = current.Proxy;
        if (root.TryGetProperty("proxy", out var p) && p.ValueKind == JsonValueKind.Object)
        {
            proxy = proxy with
            {
                Enabled = true,
                Type = p.TryGetProperty("type", out var t) ? (t.GetString() ?? "socks5").ToLowerInvariant() : proxy.Type,
                Host = p.TryGetProperty("host", out var h) ? (h.GetString() ?? "127.0.0.1") : proxy.Host,
                Port = p.TryGetProperty("port", out var pt) && pt.TryGetInt32(out var pv) ? pv : proxy.Port,
                Username = p.TryGetProperty("username", out var u) ? (u.GetString() ?? "") : "",
                Password = p.TryGetProperty("password", out var pw) ? (pw.GetString() ?? "") : ""
            };
        }

        var fakeIp = current.FakeIp;
        if (root.TryGetProperty("fake_ip", out var f) && f.ValueKind == JsonValueKind.Object)
        {
            fakeIp = new FakeIpSettings(
                f.TryGetProperty("enabled", out var fe) && fe.GetBoolean(),
                f.TryGetProperty("cidr", out var fc) ? (fc.GetString() ?? "198.18.0.0/15") : "198.18.0.0/15");
        }

        var rules = current.ProxyRules ?? new ProxyRulesSettings();
        if (root.TryGetProperty("proxy_rules", out var pr) && pr.ValueKind == JsonValueKind.Object)
        {
            List<int>? ports = null;
            if (pr.TryGetProperty("allowed_ports", out var ap) && ap.ValueKind == JsonValueKind.Array)
                ports = ap.EnumerateArray().Where(x => x.TryGetInt32(out _)).Select(x => x.GetInt32()).ToList();
            rules = rules with
            {
                AllowedPorts = ports ?? rules.EffectivePorts,
                Ipv6Mode = pr.TryGetProperty("ipv6_mode", out var v6) ? (v6.GetString() ?? rules.Ipv6Mode) : rules.Ipv6Mode,
                DnsMode = pr.TryGetProperty("dns_mode", out var dns) ? (dns.GetString() ?? rules.DnsMode) : rules.DnsMode,
                UdpMode = pr.TryGetProperty("udp_mode", out var udp) ? (udp.GetString() ?? rules.UdpMode) : rules.UdpMode
            };
        }

        return Save(current with { Proxy = proxy, FakeIp = fakeIp, ProxyRules = rules });
    }

    public static object InspectLegacyPatch(string? antigravityExecutable)
    {
        var exe = antigravityExecutable ?? AntigravityDesktop.FindExecutable();
        if (string.IsNullOrWhiteSpace(exe))
            return new { hasLegacyVersionDll = false, hasLegacyConfig = false, installDir = (string?)null };
        var dir = Path.GetDirectoryName(exe)!;
        return new
        {
            hasLegacyVersionDll = File.Exists(Path.Combine(dir, "version.dll")),
            hasLegacyConfig = File.Exists(Path.Combine(dir, "config.json")),
            installDir = dir
        };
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
        var overlay = cfg.Overlay ?? new OverlaySettings();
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
            Overlay = overlay with
            {
                Position = overlay.Position is "top-left" or "bottom-right" ? overlay.Position : "top-right",
                AccountEmail = overlay.AccountEmail ?? ""
            }
        };
    }
}
