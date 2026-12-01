using System.Buffers.Binary;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed record ProcessSnapshot(int Pid, string Name, bool Injected);
internal sealed record ClientRuntimeInfo(
    bool Running,
    int? MainPid,
    bool ShellInjected,
    List<ProcessSnapshot> Processes,
    string? Executable,
    string? Error);

internal static class AntigravityDesktop
{
    private const uint WmCopyData = 0x004A;
    private static readonly IntPtr ShellUpdateTag = new(0x53485550); // "SHUP"

    public static string? FindExecutable()
    {
        var localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string[] candidates =
        [
            Path.Combine(localApp, "Programs", "Antigravity", "Antigravity.exe"),
            Path.Combine(localApp, "Programs", "antigravity", "Antigravity.exe"),
            Path.Combine(programFiles, "Antigravity", "Antigravity.exe")
        ];
        foreach (var path in candidates)
        {
            if (File.Exists(path)) return Path.GetFullPath(path);
        }

        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            try
            {
                using var uninstall = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall");
                if (uninstall is null) continue;
                foreach (var subName in uninstall.GetSubKeyNames())
                {
                    using var sub = uninstall.OpenSubKey(subName);
                    if (sub?.GetValue("DisplayName") is not string name ||
                        !name.Contains("Antigravity", StringComparison.OrdinalIgnoreCase)) continue;
                    var installLoc = sub.GetValue("InstallLocation") as string;
                    if (!string.IsNullOrWhiteSpace(installLoc))
                    {
                        var exe = Path.Combine(installLoc.Trim('"'), "Antigravity.exe");
                        if (File.Exists(exe)) return Path.GetFullPath(exe);
                    }
                    var icon = sub.GetValue("DisplayIcon") as string;
                    if (!string.IsNullOrWhiteSpace(icon))
                    {
                        var exe = icon.Split(',')[0].Trim().Trim('"');
                        if (File.Exists(exe) && Path.GetFileName(exe).Equals("Antigravity.exe", StringComparison.OrdinalIgnoreCase))
                            return Path.GetFullPath(exe);
                    }
                }
            }
            catch (Exception e) when (e is UnauthorizedAccessException or System.Security.SecurityException) { }
        }
        return null;
    }

    public static string ValidateExecutable(string path)
    {
        if (!Path.IsPathFullyQualified(path) || !File.Exists(path))
            throw new UserError("找不到指定的 Antigravity 客户端，请在设置中重新选择。");
        if (!Path.GetFileName(path).Equals("Antigravity.exe", StringComparison.OrdinalIgnoreCase))
            throw new UserError("请选择 Antigravity 客户端的 Antigravity.exe。");
        return Path.GetFullPath(path);
    }

    public static IntPtr ShellWindow() => FindWindow("SnowHalo.Shell.Events", "SnowHalo.Shell.Main");

    public static int? FindShellPid() =>
        GetWindowThreadProcessId(ShellWindow(), out int pid) == 0 ? null : pid;

    public static ClientRuntimeInfo InspectRuntime(string? configuredExecutable)
    {
        string? exe = null;
        string? error = null;
        try
        {
            exe = !string.IsNullOrWhiteSpace(configuredExecutable)
                ? (File.Exists(configuredExecutable) ? configuredExecutable : throw new UserError("指定的 Antigravity.exe 不存在。"))
                : FindExecutable();
        }
        catch (UserError ue) { error = ue.Message; }

        var shellPid = FindShellPid();
        var list = new List<ProcessSnapshot>();
        foreach (var procName in new[] { "Antigravity", "language_server" })
        {
            foreach (var proc in Process.GetProcessesByName(procName))
            {
                try
                {
                    bool injected = shellPid == proc.Id || HasSnowHaloModule(proc);
                    list.Add(new ProcessSnapshot(proc.Id, proc.ProcessName, injected));
                }
                catch { }
                finally { proc.Dispose(); }
            }
        }

        int? mainPid = shellPid ?? list.FirstOrDefault(p => p.Name.Equals("Antigravity", StringComparison.OrdinalIgnoreCase))?.Pid;
        return new ClientRuntimeInfo(
            list.Count > 0,
            mainPid,
            shellPid.HasValue || list.Any(p => p.Injected),
            list.OrderBy(p => p.Name).ThenBy(p => p.Pid).ToList(),
            exe,
            error);
    }

    private static bool HasSnowHaloModule(Process proc)
    {
        try
        {
            foreach (ProcessModule m in proc.Modules)
            {
                if (m.ModuleName.Equals("SnowHaloShell.dll", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
        }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException or NotSupportedException) { }
        return false;
    }

    public static async Task<string> LaunchAsync(string? configPath = null)
    {
        var info = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, "SnowHaloLauncher.exe"))
        {
            WorkingDirectory = AppContext.BaseDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8
        };
        if (!string.IsNullOrWhiteSpace(configPath))
        {
            info.ArgumentList.Add("--config");
            info.ArgumentList.Add(configPath);
        }
        info.ArgumentList.Add("--report");

        using var launcher = Process.Start(info) ?? throw new UserError("无法启动原生 C++ 启动器 SnowHaloLauncher.exe。");
        var diagnostic = launcher.StandardError.ReadToEndAsync();

        var buffer = new byte[8];
        int read = 0;
        while (read < buffer.Length)
        {
            int n = await launcher.StandardOutput.BaseStream.ReadAsync(buffer.AsMemory(read));
            if (n == 0) break;
            read += n;
        }
        await launcher.WaitForExitAsync();

        var message = await diagnostic;
        if (read < buffer.Length)
            throw new UserError(string.IsNullOrWhiteSpace(message) ? $"启动器异常退出（退出码 {launcher.ExitCode}）。" : message);

        int error = BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(0, 4));
        if (error != 0) throw new UserError(string.IsNullOrWhiteSpace(message) ? $"启动器失败（错误码 {error}）。" : message);
        return "已通过 SnowHalo 启动 Antigravity。";
    }

    public static async Task StopAllAsync()
    {
        foreach (var name in new[] { "Antigravity", "language_server" })
        {
            foreach (var proc in Process.GetProcessesByName(name))
            {
                try
                {
                    proc.Kill(entireProcessTree: true);
                    await proc.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
                }
                catch { }
                finally { proc.Dispose(); }
            }
        }
        await Task.Delay(300);
    }

    public static void NotifyShellUpdate()
    {
        var sink = ShellWindow();
        if (sink == IntPtr.Zero) return;
        byte[] payload = Encoding.Unicode.GetBytes("reload\0");
        var pinned = GCHandle.Alloc(payload, GCHandleType.Pinned);
        try
        {
            var data = new CopyDataStruct
            {
                DwData = ShellUpdateTag,
                CbData = payload.Length,
                LpData = pinned.AddrOfPinnedObject()
            };
            SendMessageTimeout(sink, WmCopyData, IntPtr.Zero, ref data, 0x0002 /* SMTO_ABORTIFHUNG */, 250, out _);
        }
        finally { pinned.Free(); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CopyDataStruct
    {
        public IntPtr DwData;
        public int CbData;
        public IntPtr LpData;
    }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wParam, ref CopyDataStruct lParam,
        uint flags, uint timeout, out IntPtr result);
}
