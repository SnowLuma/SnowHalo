namespace SnowHalo;

internal sealed class CredentialWatcher : IDisposable
{
    private const int DebounceMs = 250;

    private readonly Control _dispatcher;
    private readonly AccountManager _accounts;
    private readonly object _sync = new();
    private readonly System.Threading.Timer _debounce;
    private FileSystemWatcher? _watcher;
    private string? _lastRaw;
    private bool _disposed;

    public event Action<List<AccountSummaryView>, LiveAccountInfo>? Changed;

    public CredentialWatcher(Control dispatcher, AccountManager accounts)
    {
        _dispatcher = dispatcher;
        _accounts = accounts;
        _debounce = new System.Threading.Timer(_ => SyncIfChanged(), null, Timeout.Infinite, Timeout.Infinite);
    }

    public void Start()
    {
        if (_disposed || _watcher is not null) return;
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "Credentials");
        if (!Directory.Exists(dir)) return;

        try { _lastRaw = CredentialVault.ReadGenericCredential(); }
        catch { }

        try
        {
            var watcher = new FileSystemWatcher(dir)
            {
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime,
                IncludeSubdirectories = false
            };
            watcher.Created += (_, _) => ScheduleSync();
            watcher.Changed += (_, _) => ScheduleSync();
            watcher.Deleted += (_, _) => ScheduleSync();
            watcher.Renamed += (_, _) => ScheduleSync();
            watcher.Error += (_, _) => ScheduleSync();
            watcher.EnableRaisingEvents = true;
            _watcher = watcher;
        }
        catch { }
    }

    private void ScheduleSync()
    {
        lock (_sync)
        {
            if (_disposed) return;
            _debounce.Change(DebounceMs, Timeout.Infinite);
        }
    }

    private void SyncIfChanged()
    {
        if (_disposed) return;

        string? currentRaw;
        try { currentRaw = CredentialVault.ReadGenericCredential(); }
        catch { return; }

        lock (_sync)
        {
            if (_disposed) return;
            if (string.Equals(_lastRaw, currentRaw, StringComparison.Ordinal)) return;
            _lastRaw = currentRaw;
        }

        List<AccountSummaryView> list;
        LiveAccountInfo live;
        try
        {
            _accounts.EnsureLiveAccountCaptured();
            list = _accounts.ListAccounts();
            live = _accounts.ReadLiveAccount();
        }
        catch { return; }

        if (_disposed || _dispatcher.IsDisposed || !_dispatcher.IsHandleCreated) return;
        try
        {
            _dispatcher.BeginInvoke(() =>
            {
                if (!_disposed) Changed?.Invoke(list, live);
            });
        }
        catch (InvalidOperationException) { }
    }

    public void Dispose()
    {
        FileSystemWatcher? watcher;
        lock (_sync)
        {
            if (_disposed) return;
            _disposed = true;
            watcher = _watcher;
            _watcher = null;
        }
        if (watcher is not null)
        {
            watcher.EnableRaisingEvents = false;
            watcher.Dispose();
        }
        _debounce.Dispose();
    }
}
