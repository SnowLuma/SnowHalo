using System.ComponentModel;
using System.Diagnostics;

namespace SnowHalo;

internal sealed record RunningStatus(
    bool Running,
    int? MainPid,
    bool ShellInjected,
    List<ProcessSnapshot> Processes,
    string? Error,
    long Version,
    long TotalMemoryMb = 0);

internal sealed class DesktopRuntime(Control dispatcher, Func<string?> getConfiguredExecutable) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(1);
    private readonly Dictionary<int, Process> _watched = [];
    private readonly EventWaitHandle _shellChanged = new(false, EventResetMode.AutoReset, @"Local\SnowHalo.ShellChanged");
    private RegisteredWaitHandle? _shellWait;
    private bool _disposed, _rescanQueued, _scanning;

    public RunningStatus Status { get; private set; } = new(false, null, false, [], null, 0);
    public string? LastExecutable { get; private set; }
    public string? LastExecutableError { get; private set; }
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
        if (_scanning || _disposed) return;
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
        _shellWait ??= ThreadPool.RegisterWaitForSingleObject(
            _shellChanged,
            (_, _) => Post(QueueScan),
            null,
            Timeout.Infinite,
            executeOnlyOnce: false);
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
            LastExecutable = info.Executable;
            LastExecutableError = info.Error;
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
            && Math.Abs(Status.TotalMemoryMb - info.TotalMemoryMb) < 16
            && Status.Processes.Count == info.Processes.Count
            && Status.Processes.Zip(info.Processes).All(pair => pair.First == pair.Second);
        if (same) return;
        Status = new(info.Running, info.MainPid, info.ShellInjected, info.Processes, info.Error, Status.Version + 1, info.TotalMemoryMb);
        Changed?.Invoke(Status);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _shellWait?.Unregister(null);
        _shellWait = null;
        _shellChanged.Dispose();
        foreach (var process in _watched.Values) process.Dispose();
        _watched.Clear();
    }
}
