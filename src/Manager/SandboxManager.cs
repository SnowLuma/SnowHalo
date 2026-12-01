using System.Runtime.InteropServices;

namespace SnowHalo;

internal sealed record SandboxStatus(
    bool UnrestrictedSandbox,
    bool ChildInjectionEnabled,
    string? InstallationUuid,
    string? LastSelectedModel,
    string? ProductSkin,
    bool ShortcutExists,
    string ShortcutPath,
    string AgyHelperPath,
    bool AgyHelperExists);

internal sealed class SandboxManager(string dataDirectory)
{
    private static string GeminiAntigravityDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        ".gemini", "antigravity");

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
            uuid,
            model,
            skin,
            File.Exists(ShortcutPath),
            ShortcutPath,
            AgyHelperPath,
            File.Exists(AgyHelperPath));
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
}
