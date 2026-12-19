using System.Runtime.InteropServices;
using System.Text.Json;

namespace SnowHalo;

internal sealed partial class ManagerWindow
{
    private const int WmNcCalcSize = 0x0083;
    private const int WmNcHitTest = 0x0084;
    private const int WmNcPaint = 0x0085;
    private const int WmNcActivate = 0x0086;
    private const int WmSettingChange = 0x001a;
    private const int WmDwmCompositionChanged = 0x031e;
    private const int HtClient = 1;
    private const int HtLeft = 10;
    private const int HtRight = 11;
    private const int HtTop = 12;
    private const int HtTopLeft = 13;
    private const int HtTopRight = 14;
    private const int HtBottom = 15;
    private const int HtBottomLeft = 16;
    private const int HtBottomRight = 17;

    private const int WindowCaption = 0x00c00000;
    private const int ExtendedStyle = -20;
    private const int NoRedirectionBitmap = 0x00200000;
    private const uint RefreshFrame = 0x0020 | 0x0010 | 0x0004 | 0x0002 | 0x0001;
    private const int DwmNcRenderingPolicy = 2;
    private const int DwmNcRenderingEnabled = 2;
    private const int DwmCornerPreference = 33;
    private const int DwmRoundCorners = 2;
    private const int DwmBorderColor = 34;
    private const int DwmColorDefault = unchecked((int)0xffffffff);
    private static readonly int FrameBorderColor = ColorTranslator.ToWin32(Color.FromArgb(176, 186, 193));
    private const int DwmImmersiveDarkMode = 20;
    private const int DwmUseHostBackdropBrush = 17;
    private const int FramePixel = 1;
    private static readonly Color BackdropFallback = Color.FromArgb(241, 245, 247);
    private int ResizeBorder => LogicalToDeviceUnits(5);
    private bool? _reportedMaximized;
    private readonly WindowBackdrop _backdrop = new();

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.Style &= ~WindowCaption;
            if (AcrylicRequested) parameters.ExStyle |= NoRedirectionBitmap;
            return parameters;
        }
    }

    private static readonly Windows.UI.ViewManagement.UISettings? UiSettings =
        OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621) ? new() : null;

    private static bool AcrylicRequested =>
        UiSettings is not null && !SystemInformation.HighContrast && UiSettings.AdvancedEffectsEnabled;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyDwmFrame(Handle);
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, RefreshFrame);
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        PublishWindowState();
    }

    protected override void OnHandleDestroyed(EventArgs e)
    {
        _backdrop.Detach();
        base.OnHandleDestroyed(e);
    }

    private void ApplyAppearance() => _backdrop.SetTransparency(_actions.EffectiveTransparency);

    private static bool TryReadTransparency(JsonElement request, out int value)
    {
        value = 0;
        return request.TryGetProperty("backgroundTransparency", out var raw)
            && raw.TryGetInt32(out value) && value is >= 0 and <= 100;
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x0112 && ((long)message.WParam & 0xfff0) == 0xf060 && ModifierKeys.HasFlag(Keys.Alt))
            _exitRequested = true;

        if (message.Msg == WmNcCalcSize && message.LParam != IntPtr.Zero)
        {
            var bounds = Marshal.PtrToStructure<NativeRect>(message.LParam).ToRectangle();
            if (IsZoomed(message.HWnd))
                bounds = Rectangle.Intersect(bounds, Screen.FromRectangle(bounds).WorkingArea);
            else
                bounds.Height -= FramePixel;

            if (bounds.Width > 0 && bounds.Height > 0)
                Marshal.StructureToPtr(new NativeRect(bounds), message.LParam, false);

            message.Result = IntPtr.Zero;
            return;
        }

        if (message.Msg == WmNcHitTest)
        {
            var coordinates = (long)message.LParam;
            var screenPoint = new Point((short)(coordinates & 0xffff), (short)((coordinates >> 16) & 0xffff));
            message.Result = WindowState == FormWindowState.Normal ? ResizeHitTest(PointToClient(screenPoint)) : HtClient;
            return;
        }

        if (_backdrop.Attached && WindowState != FormWindowState.Minimized)
        {
            if (message.Msg == WmNcPaint)
            {
                message.Result = IntPtr.Zero;
                return;
            }
            if (message.Msg == WmNcActivate)
                message.LParam = new IntPtr(-1);
        }

        base.WndProc(ref message);
        if (message.Msg is WmDwmCompositionChanged or WmSettingChange)
            ApplyDwmFrame(message.HWnd);
    }

    protected override void OnPaintBackground(PaintEventArgs e)
    {
        if (!_backdrop.Attached) base.OnPaintBackground(e);
    }

    private void ApplyDwmFrame(IntPtr window)
    {
        var rendering = DwmNcRenderingEnabled;
        DwmSetWindowAttribute(window, DwmNcRenderingPolicy, in rendering, sizeof(int));
        var lightCaption = 0;
        DwmSetWindowAttribute(window, DwmImmersiveDarkMode, in lightCaption, sizeof(int));

        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000))
        {
            var corners = DwmRoundCorners;
            DwmSetWindowAttribute(window, DwmCornerPreference, in corners, sizeof(int));
            var borderColor = SystemInformation.HighContrast ? DwmColorDefault : FrameBorderColor;
            DwmSetWindowAttribute(window, DwmBorderColor, in borderColor, sizeof(int));
        }

        var wasAttached = _backdrop.Attached;
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621))
        {
            var enabled = AcrylicRequested ? 1 : 0;
            if (DwmSetWindowAttribute(window, DwmUseHostBackdropBrush, in enabled, sizeof(int)) >= 0 && enabled != 0)
            {
                try { _backdrop.Attach(window, _actions.EffectiveTransparency); }
                catch (COMException) { _backdrop.Detach(); }
            }
            else _backdrop.Detach();
        }

        var edge = new DwmMargins { Bottom = FramePixel };
        DwmExtendFrameIntoClientArea(window, in edge);
        var style = GetWindowLong(window, ExtendedStyle);
        var desired = _backdrop.Attached ? style | NoRedirectionBitmap : style & ~NoRedirectionBitmap;
        if (style != desired) SetWindowLong(window, ExtendedStyle, desired);
        if (wasAttached != _backdrop.Attached)
            PublishWindowState(force: true);
    }

    private int ResizeHitTest(Point point)
    {
        var border = ResizeBorder;
        var corner = LogicalToDeviceUnits(14);
        var x = point.X < border ? HtLeft : point.X >= ClientSize.Width - border ? HtRight : HtClient;
        if (point.Y < border)
            return point.X < corner ? HtTopLeft : point.X >= ClientSize.Width - corner ? HtTopRight : HtTop;
        if (point.Y >= ClientSize.Height - border)
            return point.X < corner ? HtBottomLeft : point.X >= ClientSize.Width - corner ? HtBottomRight : HtBottom;
        if (x != HtClient && point.Y < corner)
            return x == HtLeft ? HtTopLeft : HtTopRight;
        if (x != HtClient && point.Y >= ClientSize.Height - corner)
            return x == HtLeft ? HtBottomLeft : HtBottomRight;
        return x;
    }

    private bool HandleWindowAction(string? action, JsonElement request)
    {
        switch (action)
        {
            case "window-preview-transparency":
                if (_actions.Preferences.TransparentBackground && TryReadTransparency(request, out var percentage))
                    _backdrop.SetTransparency(percentage);
                return true;
            case "window-end-preview":
                ApplyAppearance();
                return true;
            case "window-ready":
                PublishWindowState(force: true);
                return true;
            case "window-minimize":
                WindowState = FormWindowState.Minimized;
                return true;
            case "window-toggle-maximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                return true;
            case "window-close":
                BeginInvoke((Action)Close);
                return true;
            case "window-resize":
                if (WindowState == FormWindowState.Normal
                    && request.TryGetProperty("hit", out var hitProp)
                    && hitProp.TryGetInt32(out var hit)
                    && hit is >= HtLeft and <= HtBottomRight)
                {
                    ReleaseCapture();
                    SendMessage(Handle, 0x00a1, (IntPtr)hit, IntPtr.Zero);
                }
                return true;
            default:
                return false;
        }
    }

    private void PublishWindowState(bool force = false)
    {
        if (IsDisposed || _view?.CoreWebView2?.Source != StartPage)
            return;

        var maximized = WindowState == FormWindowState.Maximized;
        if (force || _reportedMaximized != maximized)
        {
            _reportedMaximized = maximized;
            Reply(new { type = "window-state", maximized, backdropAvailable = _backdrop.Attached });
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect(Rectangle bounds)
    {
        public int Left = bounds.Left;
        public int Top = bounds.Top;
        public int Right = bounds.Right;
        public int Bottom = bounds.Bottom;

        public readonly Rectangle ToRectangle() => Rectangle.FromLTRB(Left, Top, Right, Bottom);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DwmMargins
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, in int value, int size);

    [DllImport("dwmapi.dll")]
    private static extern int DwmExtendFrameIntoClientArea(IntPtr window, in DwmMargins margins);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr window);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    private static extern int GetWindowLong(IntPtr window, int index);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
    private static extern int SetWindowLong(IntPtr window, int index, int value);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr window, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
}
