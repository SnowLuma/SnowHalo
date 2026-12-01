using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace SnowHalo;

internal sealed record RunningStatus(
    bool Running,
    int? MainPid,
    bool ShellInjected,
    List<ProcessSnapshot> Processes,
    string? Error,
    long Version);

internal sealed class DesktopRuntime(Control dispatcher, Func<string?> getConfiguredExecutable) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(1);
    private readonly Dictionary<int, Process> _watched = [];
    private readonly System.Windows.Forms.Timer _pollTimer = new() { Interval = 3500 };
    private bool _disposed, _rescanQueued, _scanning;
    private WinEventProc? _windowCreated;
    private IntPtr _windowHook;

    public RunningStatus Status { get; private set; } = new(false, null, false, [], null, 0);
    public event Action<RunningStatus>? Changed;

    private void Post(Action action)
    {
        if (_disposed || dispatcher.IsDisposed || !dispatcher.IsHandleCreated) return;
        try { dispatcher.BeginInvoke(() => { if (!_disposed) action(); }); }
        catch (InvalidOperationException) { }
    }

    private async void QueueScan()
    {
        _rescanQueued = true;
        if (_scanning) return;
        _scanning = true;
        try
        {
            do
            {
                _rescanQueued = false;
                await RefreshAsync();
            } while (_rescanQueued && !_disposed);
        }
        catch { }
        finally { _scanning = false; }
    }

    public void StartObserving()
    {
        _windowCreated = (_, _, window, objectId, childId, _, _) =>
        {
            if (objectId != 0 || childId != 0) return;
            var name = new StringBuilder(64);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() == "SnowHalo.Shell.Events") Post(QueueScan);
        };
        _windowHook = SetWinEventHook(0x8000, 0x8000, IntPtr.Zero, _windowCreated, 0, 0, 2);
        _pollTimer.Tick += (_, _) => QueueScan();
        _pollTimer.Start();
    }

    public async Task<RunningStatus> RefreshAsync()
    {
        await _gate.WaitAsync();
        try
        {
            if (_disposed) return Status;
            var exe = getConfiguredExecutable();
            var info = await Task.Run(() => AntigravityDesktop.InspectRuntime(exe));
            if (_disposed) return Status;
            SyncWatchers(info.Processes.Select(p => p.Pid));
            Publish(info);
        }
        catch (Exception error) when (error is UserError or Win32Exception or IOException)
        {
            if (!_disposed)
            {
                Status = Status with { Error = error.Message, Version = Status.Version + 1 };
                Changed?.Invoke(Status);
            }
        }
        finally { _gate.Release(); }
        return Status;
    }

    public async Task<string> StartAsync(string? configPath = null)
    {
        string msg;
        await _gate.WaitAsync();
        try { msg = await AntigravityDesktop.LaunchAsync(configPath); }
        finally { _gate.Release(); }
        await RefreshAsync();
        return msg;
    }

    public async Task<string> StopAsync()
    {
        await _gate.WaitAsync();
        try { await AntigravityDesktop.StopAllAsync(); }
        finally { _gate.Release(); }
        await RefreshAsync();
        return "已关闭 Antigravity 进程。";
    }

    public async Task<string> RestartAsync(string? configPath = null)
    {
        await _gate.WaitAsync();
        try
        {
            await AntigravityDesktop.StopAllAsync();
            await AntigravityDesktop.LaunchAsync(configPath);
        }
        finally { _gate.Release(); }
        await RefreshAsync();
        return "已重启 Antigravity。";
    }

    private void SyncWatchers(IEnumerable<int> activePids)
    {
        var active = activePids.ToHashSet();
        foreach (int pid in _watched.Keys.Where(pid => !active.Contains(pid)).ToArray())
        {
            _watched[pid].Dispose();
            _watched.Remove(pid);
        }
        foreach (int pid in active)
        {
            if (_watched.ContainsKey(pid)) continue;
            Process? process = null;
            try
            {
                process = Process.GetProcessById(pid);
                process.Exited += (_, _) => Post(QueueScan);
                process.EnableRaisingEvents = true;
                _watched[pid] = process;
            }
            catch
            {
                process?.Dispose();
            }
        }
    }

    private void Publish(ClientRuntimeInfo info)
    {
        bool same = Status.Running == info.Running
            && Status.MainPid == info.MainPid
            && Status.ShellInjected == info.ShellInjected
            && Status.Error == info.Error
            && Status.Processes.Count == info.Processes.Count
            && Status.Processes.Zip(info.Processes).All(pair => pair.First == pair.Second);
        if (same) return;
        Status = new(info.Running, info.MainPid, info.ShellInjected, info.Processes, info.Error, Status.Version + 1);
        Changed?.Invoke(Status);
    }

    public void Dispose()
    {
        _disposed = true;
        _pollTimer.Stop();
        _pollTimer.Dispose();
        if (_windowHook != IntPtr.Zero) UnhookWinEvent(_windowHook);
        foreach (var process in _watched.Values) process.Dispose();
        _watched.Clear();
    }

    private delegate void WinEventProc(IntPtr hook, uint eventId, IntPtr window, int objectId, int childId, uint thread, uint time);
    [DllImport("user32.dll")]
    private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int count);
}
