using System.Runtime.InteropServices;

namespace SnowHalo;

internal sealed record ShortcutStatus(bool Exists, bool NeedsRepair, string? Path);

internal sealed class DesktopShortcuts(string desktopDir)
{
    private const string LinkTag = "SnowHalo:Antigravity";
    private const string LinkFileName = "Antigravity (SnowHalo).lnk";
    private static string LauncherPath => Path.Combine(AppContext.BaseDirectory, "SnowHaloLauncher.exe");
    private static string FallbackIconPath => Path.Combine(AppContext.BaseDirectory, "favicon.ico");

    public ShortcutStatus Inspect(string proxyConfigPath, string? clientExecutable)
    {
        var path = Find();
        if (path is null) return new ShortcutStatus(false, false, null);

        var expectedArgs = BuildArgs(proxyConfigPath);
        var expectedIcon = ResolveIcon(clientExecutable);
        bool needsRepair = WithLink(path, link =>
            !string.Equals((string)link.TargetPath, LauncherPath, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals((string)link.Arguments, expectedArgs, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals((string)link.IconLocation, expectedIcon, StringComparison.OrdinalIgnoreCase));

        return new ShortcutStatus(true, needsRepair, path);
    }

    public ShortcutStatus Ensure(string proxyConfigPath, string? clientExecutable)
    {
        Directory.CreateDirectory(desktopDir);
        var target = Find() ?? Path.Combine(desktopDir, LinkFileName);
        var temporary = Path.Combine(desktopDir, $".SnowHalo-{Guid.NewGuid():N}.lnk");
        try
        {
            Write(temporary, proxyConfigPath, clientExecutable);
            File.Move(temporary, target, overwrite: true);
        }
        finally
        {
            File.Delete(temporary);
            NotifyDesktop();
        }
        return new ShortcutStatus(true, false, target);
    }

    public ShortcutStatus Remove()
    {
        var path = Find();
        if (path is not null)
        {
            if ((File.GetAttributes(path) & FileAttributes.ReadOnly) != 0)
                throw new UserError("桌面快捷方式为只读，请取消只读属性后重试。");
            File.Delete(path);
            NotifyDesktop();
        }
        return new ShortcutStatus(false, false, null);
    }

    private void Write(string path, string proxyConfigPath, string? clientExecutable)
    {
        var workDir = !string.IsNullOrWhiteSpace(clientExecutable) && File.Exists(clientExecutable)
            ? Path.GetDirectoryName(clientExecutable)!
            : AppContext.BaseDirectory;
        var args = BuildArgs(proxyConfigPath);
        var icon = ResolveIcon(clientExecutable);

        WithLink(path, link =>
        {
            link.TargetPath = LauncherPath;
            link.Arguments = args;
            link.WorkingDirectory = workDir;
            link.IconLocation = icon;
            link.Description = LinkTag;
            link.Save();
            return true;
        });
    }

    public string? Find()
    {
        if (!Directory.Exists(desktopDir)) return null;
        object shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", throwOnError: true)!)!;
        try
        {
            var expected = Path.Combine(desktopDir, LinkFileName);
            if (File.Exists(expected) && IsOwned(shell, expected)) return expected;
            return Directory.EnumerateFiles(desktopDir, "*.lnk").FirstOrDefault(path => IsOwned(shell, path));
        }
        finally
        {
            Marshal.FinalReleaseComObject(shell);
        }
    }

    private static bool IsOwned(object shell, string path)
    {
        try
        {
            object link = ((dynamic)shell).CreateShortcut(path);
            try { return string.Equals((string)((dynamic)link).Description, LinkTag, StringComparison.Ordinal); }
            finally { Marshal.FinalReleaseComObject(link); }
        }
        catch (COMException) { return false; }
    }

    private static string BuildArgs(string proxyConfigPath) =>
        string.IsNullOrWhiteSpace(proxyConfigPath) ? "" : $"--config \"{Path.TrimEndingDirectorySeparator(proxyConfigPath)}\"";

    private static string ResolveIcon(string? clientExecutable) =>
        !string.IsNullOrWhiteSpace(clientExecutable) && File.Exists(clientExecutable)
            ? $"{Path.GetFullPath(clientExecutable)},0"
            : $"{FallbackIconPath},0";

    private static T WithLink<T>(string path, Func<dynamic, T> action)
    {
        object shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", throwOnError: true)!)!;
        try
        {
            object link = ((dynamic)shell).CreateShortcut(path);
            try { return action(link); }
            finally { Marshal.FinalReleaseComObject(link); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    private void NotifyDesktop() => SHChangeNotify(0x1000 /* SHCNE_UPDATEDIR */,
        0x3005 /* SHCNF_PATHW | SHCNF_FLUSHNOWAIT */, desktopDir, IntPtr.Zero);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern void SHChangeNotify(int eventId, uint flags, string item, IntPtr unused);
}
