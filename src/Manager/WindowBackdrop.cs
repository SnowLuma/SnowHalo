using System.Numerics;
using System.Runtime.InteropServices;
using Windows.System;
using Windows.UI.Composition;
using Windows.UI.Composition.Desktop;
using WinRT;

namespace SnowHalo;

internal sealed class WindowBackdrop : IDisposable
{
    private DispatcherQueueController? _ownedQueue;
    private Compositor? _compositor;
    private DesktopWindowTarget? _target;
    private CompositionColorBrush? _tintBrush;

    public bool Attached => _target is not null;

    public void Attach(IntPtr window, int transparency)
    {
        if (Attached) return;
        if (DispatcherQueue.GetForCurrentThread() is null)
        {
            var options = new DispatcherQueueOptions(Marshal.SizeOf<DispatcherQueueOptions>(), 2, 2);
            Marshal.ThrowExceptionForHR(CreateDispatcherQueueController(options, out var queue));
            try { _ownedQueue = DispatcherQueueController.FromAbi(queue); }
            finally { Marshal.Release(queue); }
        }

        _compositor = new Compositor();
        _compositor.As<ICompositorDesktopInterop>().CreateDesktopWindowTarget(window, false, out var target);
        try { _target = DesktopWindowTarget.FromAbi(target); }
        finally { Marshal.Release(target); }

        var background = _compositor.CreateSpriteVisual();
        background.RelativeSizeAdjustment = Vector2.One;
        background.Brush = _compositor.CreateHostBackdropBrush();
        var tint = _compositor.CreateSpriteVisual();
        tint.RelativeSizeAdjustment = Vector2.One;
        _tintBrush = _compositor.CreateColorBrush();
        SetTransparency(transparency);
        tint.Brush = _tintBrush;
        background.Children.InsertAtTop(tint);

        _target.Root = background;
    }

    public void SetTransparency(int percent)
    {
        if (_tintBrush is not null)
            _tintBrush.Color = Windows.UI.Color.FromArgb((byte)Math.Round(255 * (100 - percent) / 100d), 245, 249, 251);
    }

    public void Detach()
    {
        _tintBrush = null;
        _target?.Dispose();
        _target = null;
        _compositor?.Dispose();
        _compositor = null;
    }

    public void Dispose()
    {
        Detach();
        if (_ownedQueue is not null)
        {
            _ = _ownedQueue.ShutdownQueueAsync();
            _ownedQueue = null;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private readonly record struct DispatcherQueueOptions(int Size, int ThreadType, int ApartmentType);

    [DllImport("CoreMessaging.dll")]
    private static extern int CreateDispatcherQueueController(DispatcherQueueOptions options, out IntPtr controller);

    [ComImport, Guid("29E691FA-4567-4DCA-B319-D0F207EB6807"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ICompositorDesktopInterop
    {
        void CreateDesktopWindowTarget(IntPtr window, [MarshalAs(UnmanagedType.Bool)] bool topmost, out IntPtr target);
        void EnsureOnThread(uint threadId);
    }
}
