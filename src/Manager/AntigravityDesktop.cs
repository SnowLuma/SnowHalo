using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed record ProcessSnapshot(int Pid, int ParentPid, string Name, string Role, bool Injected, int Depth);

internal sealed record ClientRuntimeInfo(
    bool Running,
    int? MainPid,
    bool ShellInjected,
    List<ProcessSnapshot> Processes,
    string? Executable,
    string? Error,
    long TotalMemoryMb = 0);

internal static class AntigravityDesktop
{
    private const uint WmCopyData = 0x004A;
    private static readonly IntPtr ShellUpdateTag = new(0x53485550); // "SHUP"
    private sealed record CachedProcMeta(string BaseName, string Role, bool Injected, int Probes);
    private static readonly ConcurrentDictionary<int, CachedProcMeta> ProcMetaCache = new();
    private static string? _cachedAutoExe;
    private static long _cachedAutoExeTick;

    public static string? FindExecutable()
    {
        long now = Environment.TickCount64;
        var cachedPath = Volatile.Read(ref _cachedAutoExe);
        long cachedTick = Volatile.Read(ref _cachedAutoExeTick);
        if (cachedPath is not null && now - cachedTick < 30_000 && File.Exists(cachedPath))
            return cachedPath;

        var localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string[] candidates =
        [
            Path.Combine(localApp, "Programs", "Antigravity", "Antigravity.exe"),
            Path.Combine(localApp, "Programs", "antigravity", "Antigravity.exe"),
            Path.Combine(programFiles, "Antigravity", "Antigravity.exe")
        ];
        string? resolved = null;
        foreach (var path in candidates)
        {
            if (File.Exists(path)) { resolved = Path.GetFullPath(path); break; }
        }

        resolved ??= FindInUninstallRegistry(Registry.CurrentUser) ?? FindInUninstallRegistry(Registry.LocalMachine);
        if (resolved is not null)
        {
            Volatile.Write(ref _cachedAutoExe, resolved);
            Volatile.Write(ref _cachedAutoExeTick, now);
        }
        return resolved;
    }

    private static string? FindInUninstallRegistry(RegistryKey hive)
    {
        try
        {
            using var uninstall = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall");
            if (uninstall is null) return null;
            foreach (var subName in uninstall.GetSubKeyNames())
            {
                using var sub = uninstall.OpenSubKey(subName);
                if (sub?.GetValue("DisplayName") is not string name ||
                    !name.Contains("Antigravity", StringComparison.OrdinalIgnoreCase)) continue;

                if (sub.GetValue("InstallLocation") is string installLoc && !string.IsNullOrWhiteSpace(installLoc))
                {
                    var exe = Path.Combine(installLoc.Trim('"'), "Antigravity.exe");
                    if (File.Exists(exe)) return Path.GetFullPath(exe);
                }

                if (sub.GetValue("DisplayIcon") is string icon && !string.IsNullOrWhiteSpace(icon))
                {
                    var exe = icon.Split(',')[0].Trim().Trim('"');
                    if (File.Exists(exe) && Path.GetFileName(exe).Equals("Antigravity.exe", StringComparison.OrdinalIgnoreCase))
                        return Path.GetFullPath(exe);
                }
            }
        }
        catch (Exception e) when (e is UnauthorizedAccessException or System.Security.SecurityException) { }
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
        var all = SnapshotAllProcesses();
        var list = BuildProcessTree(shellPid, all);
        int? mainPid = shellPid ?? list.FirstOrDefault(p => p.Name.Equals("Antigravity", StringComparison.OrdinalIgnoreCase) && p.Depth == 0)?.Pid;
        long memMb = SumProcessMemoryMb(all);

        return new ClientRuntimeInfo(
            list.Count > 0,
            mainPid,
            shellPid.HasValue || list.Any(p => p.Injected),
            list,
            exe,
            error,
            memMb);
    }

    private sealed record RawProc(int Pid, int ParentPid, string ExeName, string BaseName);

    private static long SumProcessMemoryMb(List<RawProc> all)
    {
        long totalBytes = 0;
        foreach (var raw in all)
        {
            if (!raw.BaseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase) && !IsLanguageServerName(raw.BaseName))
                continue;
            try
            {
                using var proc = Process.GetProcessById(raw.Pid);
                totalBytes += proc.WorkingSet64;
            }
            catch { }
        }
        return totalBytes / (1024 * 1024);
    }

    private static List<ProcessSnapshot> BuildProcessTree(int? shellPid, List<RawProc> all)
    {
        var byPid = all.ToDictionary(p => p.Pid);
        var childrenMap = new Dictionary<int, List<RawProc>>();
        foreach (var p in all)
        {
            if (!childrenMap.TryGetValue(p.ParentPid, out var children))
                childrenMap[p.ParentPid] = children = [];
            children.Add(p);
        }

        // Antigravity roots + standalone language_server roots if parent exited
        var roots = all
            .Where(p => p.BaseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase)
                && (!byPid.TryGetValue(p.ParentPid, out var parent)
                    || !parent.BaseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase)))
            .OrderBy(p => p.Pid == shellPid ? 0 : 1)
            .ThenBy(p => p.Pid)
            .ToList();

        var visited = new HashSet<int>();
        var result = new List<ProcessSnapshot>();

        void Visit(RawProc raw, int depth)
        {
            if (!visited.Add(raw.Pid)) return;
            bool isAntigravity = raw.BaseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase);
            bool isLs = IsLanguageServerName(raw.BaseName);
            if (!isAntigravity && !isLs) return;

            var (role, injected, isPrimary) = ResolveCachedProcMeta(raw, depth, shellPid);
            int childDepth = isPrimary ? depth + 1 : depth;
            if (isPrimary)
                result.Add(new ProcessSnapshot(raw.Pid, raw.ParentPid, raw.BaseName, role, injected, depth));

            if (!childrenMap.TryGetValue(raw.Pid, out var children)) return;
            foreach (var child in children.OrderBy(c => c.BaseName).ThenBy(c => c.Pid))
                Visit(child, childDepth);
        }

        foreach (var root in roots)
            Visit(root, 0);

        foreach (var ls in all.Where(p => IsLanguageServerName(p.BaseName) && !visited.Contains(p.Pid)))
            Visit(ls, 0);

        foreach (var stalePid in ProcMetaCache.Keys)
        {
            if (!byPid.ContainsKey(stalePid)) ProcMetaCache.TryRemove(stalePid, out _);
        }

        return result;
    }

    private static (string Role, bool Injected, bool IsPrimary) ResolveCachedProcMeta(RawProc raw, int depth, int? shellPid)
    {
        if (ProcMetaCache.TryGetValue(raw.Pid, out var cached) &&
            cached.BaseName.Equals(raw.BaseName, StringComparison.OrdinalIgnoreCase))
        {
            bool isPrimaryCached = IsPrimaryTargetRole(cached.BaseName, cached.Role);
            bool quickInjected = cached.Injected || shellPid == raw.Pid;
            if (!isPrimaryCached || quickInjected || cached.Probes >= 2)
                return (cached.Role, quickInjected, isPrimaryCached);

            var updated = cached with { Injected = HasSnowHaloModule(raw.Pid), Probes = cached.Probes + 1 };
            ProcMetaCache[raw.Pid] = updated;
            return (updated.Role, updated.Injected, isPrimaryCached);
        }

        string role = ClassifyRole(raw.BaseName, raw.Pid, depth);
        bool isPrimary = IsPrimaryTargetRole(raw.BaseName, role);
        bool injected = isPrimary && (shellPid == raw.Pid || HasSnowHaloModule(raw.Pid));
        ProcMetaCache[raw.Pid] = new CachedProcMeta(raw.BaseName, role, injected, 1);
        return (role, injected, isPrimary);
    }

    private static bool IsLanguageServerName(string baseName) =>
        baseName.StartsWith("language_server", StringComparison.OrdinalIgnoreCase);

    private static bool IsPrimaryTargetRole(string baseName, string role) =>
        IsLanguageServerName(baseName) ||
        (baseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase) && (role == "主进程" || role == "主窗口"));

    private static string ClassifyRole(string baseName, int pid, int depth)
    {
        if (IsLanguageServerName(baseName)) return "语言服务器";
        if (!baseName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase)) return baseName;

        var cmd = ReadProcessCommandLine(pid);
        if (cmd.Contains("--type=", StringComparison.OrdinalIgnoreCase)) return "辅助进程";
        return depth == 0 ? "主进程" : "主窗口";
    }

    private static List<RawProc> SnapshotAllProcesses()
    {
        var list = new List<RawProc>();
        IntPtr snap = CreateToolhelp32Snapshot(0x00000002 /* TH32CS_SNAPPROCESS */, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return list;
        try
        {
            var pe = new ProcessEntry32W { dwSize = (uint)Marshal.SizeOf<ProcessEntry32W>() };
            if (!Process32FirstW(snap, ref pe)) return list;
            do
            {
                string exe = pe.szExeFile ?? "";
                string baseName = Path.GetFileNameWithoutExtension(exe);
                list.Add(new RawProc((int)pe.th32ProcessID, (int)pe.th32ParentProcessID, exe, baseName));
            } while (Process32NextW(snap, ref pe));
        }
        finally { CloseHandle(snap); }
        return list;
    }

    private static string ReadProcessCommandLine(int pid)
    {
        IntPtr handle = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
        if (handle == IntPtr.Zero) return "";
        try
        {
            int status = NtQueryInformationProcess(handle, 60 /* ProcessCommandLineInformation */, IntPtr.Zero, 0, out int size);
            if (size <= 0 || (status != 0 && status != unchecked((int)0xC0000004) && status != unchecked((int)0xC0000023)))
                return "";

            IntPtr buf = Marshal.AllocHGlobal(size);
            try
            {
                if (NtQueryInformationProcess(handle, 60, buf, size, out _) != 0) return "";
                var us = Marshal.PtrToStructure<UnicodeString>(buf);
                return us.Buffer == IntPtr.Zero || us.Length == 0
                    ? ""
                    : Marshal.PtrToStringUni(us.Buffer, us.Length / 2) ?? "";
            }
            finally { Marshal.FreeHGlobal(buf); }
        }
        finally { CloseHandle(handle); }
    }

    private static bool HasSnowHaloModule(int pid)
    {
        try
        {
            using var proc = Process.GetProcessById(pid);
            foreach (ProcessModule m in proc.Modules)
            {
                if (m.ModuleName.Equals("SnowHaloShell.dll", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
        }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException or NotSupportedException or ArgumentException) { }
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
        var targets = new List<Process>();
        foreach (var proc in Process.GetProcesses())
        {
            bool match = false;
            try
            {
                match = proc.ProcessName.Equals("Antigravity", StringComparison.OrdinalIgnoreCase)
                    || IsLanguageServerName(proc.ProcessName);
            }
            catch { }
            if (match) targets.Add(proc);
            else proc.Dispose();
        }

        foreach (var proc in targets)
        {
            try
            {
                proc.Kill(entireProcessTree: true);
                await proc.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            }
            catch { }
            finally { proc.Dispose(); }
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

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry32W
    {
        public uint dwSize, cntUsage, th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString
    {
        public ushort Length, MaximumLength;
        public IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CopyDataStruct
    {
        public IntPtr DwData;
        public int CbData;
        public IntPtr LpData;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry32W entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry32W entry);

    [DllImport("kernel32.dll")]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, IntPtr info, int size, out int returnLength);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string windowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wParam, ref CopyDataStruct lParam,
        uint flags, uint timeout, out IntPtr result);
}
