using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace SnowHalo;

internal static class DesktopLocator
{
    public static void Locate(string shortcutPath, string label, Form owner)
    {
        if (!File.Exists(shortcutPath))
            throw new UserError("找不到桌面快捷方式，请先创建或修复后再定位。");

        var startPoint = Cursor.Position;
        MinimizeAllWindows(owner);

        var target = FindDesktopIconCenter(shortcutPath)
            ?? throw new UserError("未能在桌面图标中找到该快捷方式，请确认桌面已显示图标或先点击修复。");

        var overlay = new LocatorOverlay(startPoint, target, label);
        overlay.Show();
    }

    private static void MinimizeAllWindows(Form owner)
    {
        owner.WindowState = FormWindowState.Minimized;
        try
        {
            var shellType = Type.GetTypeFromProgID("Shell.Application");
            if (shellType is null) return;
            dynamic? shell = Activator.CreateInstance(shellType);
            if (shell is null) return;
            try { shell.MinimizeAll(); }
            finally { Marshal.FinalReleaseComObject(shell); }
        }
        catch (COMException) { }
    }

    private static Point? FindDesktopIconCenter(string shortcutPath)
    {
        try
        {
            var targetFull = Path.GetFullPath(shortcutPath);
            var shellWindowsType = Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39"));
            if (shellWindowsType is null) return null;
            var shellWindows = (IShellWindows)Activator.CreateInstance(shellWindowsType)!;
            try
            {
                object empty = Type.Missing;
                var dispatch = shellWindows.FindWindowSW(ref empty, ref empty, 8 /* SWC_DESKTOP */, out var desktopHwnd, 1 /* SWFO_NEEDDISPATCH */);
                if (dispatch is null) return null;
                try
                {
                    var sp = (IServiceProvider)dispatch;
                    var sidBrowser = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
                    var iidBrowser = new Guid("000214E2-0000-0000-C000-000000000046");
                    sp.QueryService(ref sidBrowser, ref iidBrowser, out var browserObj);
                    var browser = (IShellBrowser)browserObj;
                    try
                    {
                        browser.QueryActiveShellView(out var view);
                        try
                        {
                            var folderView = (IFolderView)view;
                            var iidFolder = new Guid("000214E6-0000-0000-C000-000000000046");
                            folderView.GetFolder(ref iidFolder, out var folderObj);
                            var folder = (IShellFolder)folderObj;
                            try
                            {
                                folderView.ItemCount(0, out int count);
                                for (int i = 0; i < count; i++)
                                {
                                    folderView.Item(i, out var pidl);
                                    if (pidl == IntPtr.Zero) continue;
                                    try
                                    {
                                        folder.GetDisplayNameOf(pidl, 0x8000 /* SHGDN_FORPARSING */, out var strret);
                                        var itemPath = StrRetToString(ref strret, pidl);
                                        if (itemPath is null) continue;
                                        var matched = string.Equals(itemPath, targetFull, StringComparison.OrdinalIgnoreCase)
                                            || string.Equals(Path.GetFileName(itemPath), Path.GetFileName(targetFull), StringComparison.OrdinalIgnoreCase);
                                        if (!matched) continue;
                                        folderView.GetItemPosition(pidl, out var pt);
                                        var listHwnd = FindDesktopListView(desktopHwnd);
                                        if (listHwnd != IntPtr.Zero) ClientToScreen(listHwnd, ref pt);
                                        var offset = LogicalOffset(listHwnd != IntPtr.Zero ? listHwnd : desktopHwnd);
                                        return new Point(pt.X + offset, pt.Y + offset);
                                    }
                                    finally { Marshal.FreeCoTaskMem(pidl); }
                                }
                            }
                            finally { Marshal.FinalReleaseComObject(folder); }
                        }
                        finally { Marshal.FinalReleaseComObject(view); }
                    }
                    finally { Marshal.FinalReleaseComObject(browser); }
                }
                finally { Marshal.FinalReleaseComObject(dispatch); }
            }
            finally { Marshal.FinalReleaseComObject(shellWindows); }
        }
        catch (Exception) { }
        return null;
    }

    private static int LogicalOffset(IntPtr hwnd)
    {
        var dpi = hwnd != IntPtr.Zero ? GetDpiForWindow(hwnd) : 96u;
        return (int)Math.Round(24 * (dpi == 0 ? 96u : dpi) / 96.0);
    }

    private static IntPtr FindDesktopListView(IntPtr desktopHwnd)
    {
        var defView = FindWindowEx(desktopHwnd, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (defView == IntPtr.Zero)
        {
            var worker = IntPtr.Zero;
            while ((worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null)) != IntPtr.Zero)
            {
                defView = FindWindowEx(worker, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (defView != IntPtr.Zero) break;
            }
        }
        return defView == IntPtr.Zero ? IntPtr.Zero : FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
    }

    private static string? StrRetToString(ref STRRET strret, IntPtr pidl)
    {
        var sb = new System.Text.StringBuilder(1024);
        return StrRetToBuf(ref strret, pidl, sb, (uint)sb.Capacity) == 0 ? sb.ToString() : null;
    }

    private sealed class LocatorOverlay : Form
    {
        private const int DelayMs = 220;
        private const int MoveMs = 950;
        private const int HoldMs = 2600;
        private const int FadeMs = 450;
        private const int TotalMs = DelayMs + MoveMs + HoldMs + FadeMs;

        private readonly Screen _screen;
        private readonly Rectangle _bounds;
        private readonly PointF _p0, _p1, _p2, _p3;
        private readonly string _label;
        private readonly System.Windows.Forms.Timer _timer = new() { Interval = 16 };
        private readonly long _startTick = Environment.TickCount64;
        private Bitmap? _frameBuffer;
        private IntPtr _memDc;
        private IntPtr _dib;
        private IntPtr _oldBitmap;

        public LocatorOverlay(Point startScreen, Point targetScreen, string label)
        {
            _label = label;
            _screen = Screen.FromPoint(targetScreen);
            var virtualScreen = SystemInformation.VirtualScreen;

            var end = new PointF(targetScreen.X, targetScreen.Y);
            var rawStart = new PointF(startScreen.X, startScreen.Y);
            if (!virtualScreen.Contains(startScreen) || Distance(rawStart, end) < 80)
            {
                var sb = _screen.Bounds;
                rawStart = new PointF(
                    Math.Clamp(end.X + 260, sb.Left + 40, sb.Right - 40),
                    Math.Clamp(end.Y + 180, sb.Top + 40, sb.Bottom - 40));
            }

            var dx = end.X - rawStart.X;
            var dy = end.Y - rawStart.Y;
            var curveOffset = Math.Clamp(MathF.Sqrt(dx * dx + dy * dy) * 0.22f, 40f, 140f);
            var sign = rawStart.Y >= end.Y ? -1f : 1f;
            var c1 = new PointF(rawStart.X + dx * 0.28f, rawStart.Y + dy * 0.1f + sign * curveOffset * 0.45f);
            var c2 = new PointF(rawStart.X + dx * 0.72f, end.Y - dy * 0.12f - sign * curveOffset * 0.35f);

            var minX = Math.Min(Math.Min(rawStart.X, end.X), Math.Min(c1.X, c2.X)) - 48f;
            var maxX = Math.Max(Math.Max(rawStart.X, end.X), Math.Max(c1.X, c2.X)) + 48f;
            var minY = Math.Min(Math.Min(rawStart.Y, end.Y), Math.Min(c1.Y, c2.Y)) - 48f;
            var maxY = Math.Max(Math.Max(rawStart.Y, end.Y), Math.Max(c1.Y, c2.Y)) + 48f;
            minX = Math.Min(minX, end.X - 300f);
            maxX = Math.Max(maxX, end.X + 300f);
            minY = Math.Min(minY, end.Y - 64f);
            maxY = Math.Max(maxY, end.Y + 48f);

            var desired = Rectangle.FromLTRB(
                (int)MathF.Floor(minX), (int)MathF.Floor(minY),
                (int)MathF.Ceiling(maxX), (int)MathF.Ceiling(maxY));
            _bounds = Rectangle.Intersect(desired, virtualScreen);

            _p0 = new PointF(rawStart.X - _bounds.Left, rawStart.Y - _bounds.Top);
            _p1 = new PointF(c1.X - _bounds.Left, c1.Y - _bounds.Top);
            _p2 = new PointF(c2.X - _bounds.Left, c2.Y - _bounds.Top);
            _p3 = new PointF(end.X - _bounds.Left, end.Y - _bounds.Top);

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            Bounds = _bounds;

            _timer.Interval = DelayMs;
            _timer.Tick += (_, _) =>
            {
                if (_timer.Interval != 16) _timer.Interval = 16;
                RenderFrame();
            };
            _timer.Start();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000080 | 0x08000000;
                return cp;
            }
        }

        protected override bool ShowWithoutActivation => true;

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            SetWindowPos(Handle, new IntPtr(-1), _bounds.Left, _bounds.Top, _bounds.Width, _bounds.Height, 0x0010);
            RenderFrame();
        }

        private void RenderFrame()
        {
            var elapsed = (int)(Environment.TickCount64 - _startTick);
            if (elapsed >= TotalMs)
            {
                _timer.Stop();
                Close();
                return;
            }
            if (elapsed < DelayMs) return;

            var tMove = Math.Clamp((elapsed - DelayMs) / (float)MoveMs, 0f, 1f);
            var eased = EaseInOutCubic(tMove);
            var afterMove = Math.Max(0, elapsed - DelayMs - MoveMs);
            var globalAlpha = elapsed > DelayMs + MoveMs + HoldMs
                ? 1f - Math.Clamp((elapsed - (DelayMs + MoveMs + HoldMs)) / (float)FadeMs, 0f, 1f)
                : 1f;

            if (_bounds.Width <= 0 || _bounds.Height <= 0 || !EnsureFrameBuffer()) return;
            using (var g = Graphics.FromImage(_frameBuffer!))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                const int steps = 48;
                var pts = new List<PointF>(steps + 1) { _p0 };
                var maxStep = Math.Max(1, (int)MathF.Ceiling(steps * eased));
                for (int i = 1; i <= maxStep; i++)
                {
                    var t = i == maxStep ? eased : i / (float)steps;
                    var pt = EvalBezier(_p0, _p1, _p2, _p3, t);
                    if (Distance(pts[^1], pt) >= 1f || i == maxStep) pts.Add(pt);
                }

                if (pts.Count >= 2 && Distance(pts[0], pts[^1]) >= 2f)
                {
                    var pathFade = afterMove > 0 ? Math.Max(0.25f, 1f - afterMove / 1600f) : 1f;
                    var trailAlpha = Math.Clamp((int)(175 * globalAlpha * pathFade), 0, 255);
                    if (trailAlpha > 0)
                    {
                        var arr = pts.ToArray();
                        using var glowPen = new Pen(Color.FromArgb((int)(trailAlpha * 0.35f), 49, 156, 166), 7f)
                        { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
                        using var corePen = new Pen(Color.FromArgb(trailAlpha, 32, 86, 92), 2.5f)
                        { DashStyle = DashStyle.Dash, StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
                        g.DrawLines(glowPen, arr);
                        g.DrawLines(corePen, arr);
                    }
                }

                if (tMove >= 0.85f)
                {
                    var pulseT = (afterMove % 1200) / 1200f;
                    var radius = 12f + pulseT * 28f;
                    var ringAlpha = Math.Clamp((int)((1f - pulseT) * 190 * globalAlpha), 0, 255);
                    if (ringAlpha > 0)
                    {
                        using var ringPen = new Pen(Color.FromArgb(ringAlpha, 32, 86, 92), 2.2f);
                        g.DrawEllipse(ringPen, _p3.X - radius, _p3.Y - radius, radius * 2, radius * 2);
                    }

                    var dotAlpha = Math.Clamp((int)(220 * globalAlpha), 0, 255);
                    if (dotAlpha > 0)
                    {
                        using var dotBrush = new SolidBrush(Color.FromArgb(dotAlpha, 32, 86, 92));
                        g.FillEllipse(dotBrush, _p3.X - 4.5f, _p3.Y - 4.5f, 9f, 9f);
                    }
                }

                DrawVirtualCursor(g, pts[^1], globalAlpha);
                if (afterMove > 0)
                    DrawMessageCard(g, _p3, Math.Clamp(afterMove / 240f, 0f, 1f) * globalAlpha);
            }

            UpdateLayered();
        }

        private static void DrawVirtualCursor(Graphics g, PointF pos, float alpha)
        {
            var a = (int)(255 * alpha);
            if (a <= 0) return;
            PointF[] arrow =
            [
                new(pos.X, pos.Y), new(pos.X, pos.Y + 18), new(pos.X + 4.5f, pos.Y + 14),
                new(pos.X + 8.5f, pos.Y + 21.5f), new(pos.X + 11.2f, pos.Y + 20.1f),
                new(pos.X + 7.2f, pos.Y + 12.6f), new(pos.X + 13f, pos.Y + 12.2f)
            ];
            using var shadow = new SolidBrush(Color.FromArgb((int)(65 * alpha), 15, 25, 32));
            g.TranslateTransform(1.5f, 2f);
            g.FillPolygon(shadow, arrow);
            g.TranslateTransform(-1.5f, -2f);

            using var fill = new SolidBrush(Color.FromArgb(a, 255, 255, 255));
            using var stroke = new Pen(Color.FromArgb(a, 28, 40, 50), 1.6f) { LineJoin = LineJoin.Round };
            g.FillPolygon(fill, arrow);
            g.DrawPolygon(stroke, arrow);
        }

        private void DrawMessageCard(Graphics g, PointF anchor, float alpha)
        {
            if (alpha <= 0.01f) return;
            using var font = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold, GraphicsUnit.Point);
            var size = g.MeasureString(_label, font);
            var textW = Math.Clamp(size.Width + 14f, 64f, 260f);
            var textH = 26f;

            var work = _screen.WorkingArea;
            var relWork = new RectangleF(work.Left - _bounds.Left, work.Top - _bounds.Top, work.Width, work.Height);
            var goRight = anchor.X + 26f + textW <= relWork.Right - 16f;
            var elbowX = goRight ? anchor.X + 22f : anchor.X - 22f;
            var lineEndX = goRight ? elbowX + textW : elbowX - textW;
            var baseY = Math.Clamp(anchor.Y - 12f, relWork.Top + 32f, relWork.Bottom - 16f);

            using var linePen = new Pen(Color.FromArgb((int)(210 * alpha), 32, 86, 92), 1.6f)
            { StartCap = LineCap.Round, EndCap = LineCap.Round };
            g.DrawLine(linePen, anchor.X, anchor.Y, elbowX, baseY);
            g.DrawLine(linePen, elbowX, baseY, lineEndX, baseY);

            var textX = goRight ? elbowX + 4f : lineEndX + 4f;
            var textY = baseY - textH - 2f;

            using var haloBrush = new SolidBrush(Color.FromArgb((int)(145 * alpha), 245, 249, 251));
            using var haloPath = RoundedRect(new RectangleF(textX - 4f, textY + 1f, textW - 2f, textH - 2f), 6f);
            g.FillPath(haloBrush, haloPath);

            using var textBrush = new SolidBrush(Color.FromArgb((int)(245 * alpha), 24, 38, 46));
            using var sf = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap };
            g.DrawString(_label, font, textBrush, new RectangleF(textX, textY + 3f, textW - 8f, textH), sf);
        }

        private bool EnsureFrameBuffer()
        {
            if (_frameBuffer is not null) return true;
            var screenDc = GetDC(IntPtr.Zero);
            var memDc = CreateCompatibleDC(screenDc);
            ReleaseDC(IntPtr.Zero, screenDc);
            if (memDc == IntPtr.Zero) return false;

            var bmi = new BITMAPINFO
            {
                biSize = Marshal.SizeOf<BITMAPINFO>(),
                biWidth = _bounds.Width,
                biHeight = -_bounds.Height,
                biPlanes = 1,
                biBitCount = 32
            };
            var dib = CreateDIBSection(memDc, ref bmi, 0, out var bits, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero || bits == IntPtr.Zero)
            {
                if (dib != IntPtr.Zero) DeleteObject(dib);
                DeleteDC(memDc);
                return false;
            }
            _memDc = memDc;
            _dib = dib;
            _oldBitmap = SelectObject(memDc, dib);
            _frameBuffer = new Bitmap(_bounds.Width, _bounds.Height, _bounds.Width * 4,
                System.Drawing.Imaging.PixelFormat.Format32bppPArgb, bits);
            return true;
        }

        private void ReleaseFrameBuffer()
        {
            _frameBuffer?.Dispose();
            _frameBuffer = null;
            if (_memDc != IntPtr.Zero)
            {
                if (_oldBitmap != IntPtr.Zero) SelectObject(_memDc, _oldBitmap);
                DeleteDC(_memDc);
                _memDc = IntPtr.Zero;
                _oldBitmap = IntPtr.Zero;
            }
            if (_dib != IntPtr.Zero) { DeleteObject(_dib); _dib = IntPtr.Zero; }
        }

        private void UpdateLayered()
        {
            var screenDc = GetDC(IntPtr.Zero);
            try
            {
                var size = new SIZE(_bounds.Width, _bounds.Height);
                var src = new POINT(0, 0);
                var dst = new POINT(_bounds.Left, _bounds.Top);
                var blend = new BLENDFUNCTION { SourceConstantAlpha = 255, AlphaFormat = 1 };
                UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, _memDc, ref src, 0, ref blend, 2);
            }
            finally { ReleaseDC(IntPtr.Zero, screenDc); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _timer.Dispose();
            ReleaseFrameBuffer();
            base.Dispose(disposing);
        }

        private static float Distance(PointF a, PointF b)
        {
            var dx = a.X - b.X;
            var dy = a.Y - b.Y;
            return MathF.Sqrt(dx * dx + dy * dy);
        }

        private static float EaseInOutCubic(float t) => t < 0.5f ? 4f * t * t * t : 1f - MathF.Pow(-2f * t + 2f, 3f) / 2f;

        private static PointF EvalBezier(PointF p0, PointF p1, PointF p2, PointF p3, float t)
        {
            var u = 1f - t;
            return new PointF(
                u * u * u * p0.X + 3f * u * u * t * p1.X + 3f * u * t * t * p2.X + t * t * t * p3.X,
                u * u * u * p0.Y + 3f * u * u * t * p1.Y + 3f * u * t * t * p2.Y + t * t * t * p3.Y);
        }

        private static GraphicsPath RoundedRect(RectangleF r, float radius)
        {
            var d = radius * 2f;
            var path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }
    [StructLayout(LayoutKind.Sequential)] private struct SIZE { public int cx, cy; public SIZE(int w, int h) { cx = w; cy = h; } }
    [StructLayout(LayoutKind.Sequential)] private struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO
    {
        public int biSize, biWidth, biHeight;
        public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
        public uint bmiColors;
    }
    [StructLayout(LayoutKind.Explicit, Size = 272)] private struct STRRET { [FieldOffset(0)] public uint uType; }

    [ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IShellWindows
    {
        int Count { get; }
        [return: MarshalAs(UnmanagedType.IDispatch)] object Item(object index);
        [return: MarshalAs(UnmanagedType.IUnknown)] object _NewEnum();
        void Register([MarshalAs(UnmanagedType.IDispatch)] object pid, int hwnd, int swClass, out int plCookie);
        void RegisterPending(int lThreadId, ref object pvarloc, ref object pvarlocRoot, int swClass, out int plCookie);
        void Revoke(int lCookie);
        void OnNavigate(int lCookie, ref object pvarLoc);
        void OnActivated(int lCookie, bool fActive);
        [return: MarshalAs(UnmanagedType.IDispatch)]
        object? FindWindowSW(ref object pvarLoc, ref object pvarLocRoot, int swClass, out IntPtr phwnd, int swfwOptions);
    }

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IServiceProvider { void QueryService(ref Guid guidService, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppvObject); }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellBrowser
    {
        void GetWindow(out IntPtr phwnd); void ContextSensitiveHelp(bool fEnterMode);
        void InsertMenusSB(IntPtr hmenuShared, IntPtr lpMenuWidths); void SetMenuSB(IntPtr hmenuShared, IntPtr holemenuRes, IntPtr hwndActiveObject);
        void RemoveMenusSB(IntPtr hmenuShared); void SetStatusTextSB([MarshalAs(UnmanagedType.LPWStr)] string pszStatusText);
        void EnableModelessSB(bool fEnable); void TranslateAcceleratorSB(IntPtr lpmsg, short wID);
        void BrowseObject(IntPtr pidl, uint wFlags); void GetViewStateStream(uint grfMode, out IStream ppStrm);
        void GetControlWindow(uint id, out IntPtr lphwnd); void SendControlMsg(uint id, uint uMsg, IntPtr wParam, IntPtr lParam, out IntPtr pret);
        void QueryActiveShellView([MarshalAs(UnmanagedType.IUnknown)] out object ppshv);
    }

    [ComImport, Guid("CDE725B0-CCC9-4519-917E-325D72FAB4CE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFolderView
    {
        void GetCurrentViewMode(out uint pViewMode); void SetCurrentViewMode(uint ViewMode);
        void GetFolder(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void Item(int iItemIndex, out IntPtr ppidl); void ItemCount(uint uFlags, out int pcItems);
        void Items(uint uFlags, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        void GetSelectionMarkedItem(out int piItem); void GetFocusedItem(out int piItem);
        void GetItemPosition(IntPtr pidl, out POINT ppt);
    }

    [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellFolder
    {
        void ParseDisplayName(IntPtr hwnd, IntPtr pbc, [MarshalAs(UnmanagedType.LPWStr)] string pszDisplayName, out uint pchEaten, out IntPtr ppidl, ref uint pdwAttributes);
        void EnumObjects(IntPtr hwnd, uint grfFlags, out IntPtr ppenumIDList);
        void BindToObject(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
        void BindToStorage(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
        [PreserveSig] int CompareIDs(IntPtr lParam, IntPtr pidl1, IntPtr pidl2);
        void CreateViewObject(IntPtr hwndOwner, ref Guid riid, out IntPtr ppv);
        void GetAttributesOf(uint cidl, IntPtr apidl, ref uint rgfInOut);
        void GetUIObjectOf(IntPtr hwndOwner, uint cidl, IntPtr apidl, ref Guid riid, IntPtr rgfReserved, out IntPtr ppv);
        void GetDisplayNameOf(IntPtr pidl, uint uFlags, out STRRET pName);
    }

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] private static extern int StrRetToBuf(ref STRRET pstr, IntPtr pidl, System.Text.StringBuilder pszBuf, uint cchBuf);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string? className, string? windowName);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT pt);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint usage, out IntPtr ppvBits, IntPtr hSection, uint offset);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
        IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
}
