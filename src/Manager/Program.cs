namespace SnowHalo;

internal static class Program
{
    internal const string AppName = "SnowHalo";

    [System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    [STAThread]
    private static void Main(string[] args)
    {
        SetCurrentProcessExplicitAppUserModelID("SnowLuma.SnowHalo");
        ApplicationConfiguration.Initialize();
        var protocolUri = Array.Find(args, a => a.StartsWith("snowhalo://", StringComparison.OrdinalIgnoreCase));
        using var instance = new Mutex(true, $"Local\\{AppName}", out var firstInstance);
        if (!firstInstance)
        {
            try { ManagerActivation.Forward(protocolUri); }
            catch (Exception error) when (error is IOException or TimeoutException or UnauthorizedAccessException)
            {
                NoticeWindow.Display("无法联系已打开的 SnowHalo 管理器，请从托盘退出后重试。");
            }
            return;
        }

        ManagerWindow manager;
        try { manager = new ManagerWindow(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), protocolUri); }
        catch (UserError error) { NoticeWindow.Display(error.Message); return; }
        using (manager) Run(manager);
    }

    private static void Run(ManagerWindow manager)
    {
        using var stop = new CancellationTokenSource();
        _ = manager.Handle;
        var listener = Task.Run(() => ManagerActivation.ListenAsync(manager, stop.Token));
        try { Application.Run(manager); }
        finally
        {
            stop.Cancel();
            try { listener.Wait(1000); }
            catch (AggregateException) { }
        }
    }
}
