using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace Dshsd.Setup
{
    /// <summary>
    /// 安装程序的窗口外壳：无边框、圆角、自绘标题栏，右侧内容区由子类逐页填充。
    ///
    /// 为什么要自绘而不是用 WinForms 默认控件：Windows 自带的控件在不同主题、
    /// 不同 DPI、不同系统版本下外观差异极大，而安装程序恰恰是「用户第一次看到的
    /// 东西」。这里整窗自绘，只有一条绘制路径，视觉与客户端控制台一致。
    /// </summary>
    internal abstract class ShellForm : Form
    {
        private const int CS_DROPSHADOW = 0x00020000;
        private const int WM_NCHITTEST = 0x0084;
        private const int WM_NCLBUTTONDBLCLK = 0x00A3;
        private const int HTCLIENT = 1;
        private const int HTCAPTION = 2;

        private readonly List<Widget> _widgets = new List<Widget>();
        private readonly Timer _clock;
        private readonly float _scale = 1f;
        private readonly int _dipWidth;
        private readonly int _dipHeight;
        private bool _closeHover;
        private bool _closePress;

        protected ShellForm(int dipWidth, int dipHeight)
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint
                | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = true;
            BackColor = Theme.PageBg;
            KeyPreview = true;
            Text = Ops.ProductName;

            _dipWidth = dipWidth;
            _dipHeight = dipHeight;
            _scale = DetectScale();
            Theme.Scale = _scale;

            ClientSize = new Size(S(dipWidth), S(dipHeight));
            ApplyRoundedRegion();

            _clock = new Timer();
            _clock.Interval = 33;
            _clock.Tick += delegate { OnClock(); };
            _clock.Start();
        }

        /// <summary>
        /// 在窗口句柄创建之前就要知道缩放：布局在构造函数里一次性算完，
        /// 否则 HiDPI 下会出现「字号放大、间距没放大」的错位。
        /// </summary>
        private static float DetectScale()
        {
            try
            {
                using (Graphics screen = Graphics.FromHwnd(IntPtr.Zero))
                {
                    float dpi = screen.DpiX;
                    if (dpi > 0f) return dpi / 96f;
                }
            }
            catch
            {
                // 落到 1.0：界面仍然可用，只是不放大
            }
            return 1f;
        }

        /// <summary>DPI 缩放系数：整窗布局只写 DIP 尺寸，这里统一乘出来。</summary>
        protected int S(float dip)
        {
            return (int)Math.Round(dip * _scale);
        }

        protected int RailWidth
        {
            get { return S(248f); }
        }

        protected Rectangle ContentRect
        {
            get
            {
                int pad = S(28f);
                return new Rectangle(RailWidth + pad, S(64f), ClientSize.Width - RailWidth - pad * 2, ClientSize.Height - S(64f) - pad);
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            SaneSize();
            ApplyRoundedRegion();
        }

        /// <summary>
        /// 兜底：如果句柄创建后拿到的 DPI 与构造时探测的不同（例如窗口被拖到另一块屏），
        /// 这里把窗口尺寸校正到 DIP 对应的实际像素，布局本身仍然按 DIP 算。
        /// </summary>
        private void SaneSize()
        {
            try
            {
                Size want = new Size(S(_dipWidth), S(_dipHeight));
                if (ClientSize != want) ClientSize = want;
            }
            catch
            {
                // 保持现有尺寸
            }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams parameters = base.CreateParams;
                parameters.ClassStyle |= CS_DROPSHADOW;
                return parameters;
            }
        }

        private void ApplyRoundedRegion()
        {
            try
            {
                using (GraphicsPath path = Theme.RoundRect(new Rectangle(0, 0, Math.Max(1, ClientSize.Width), Math.Max(1, ClientSize.Height)), S(12f)))
                {
                    Region region = new Region(path);
                    Region old = Region;
                    Region = region;
                    if (old != null) old.Dispose();
                }
            }
            catch
            {
                // 极端 DPI 组合下宁可要直角也不要崩
            }
        }

        // ------------------------------------------------------------ 页面切换

        protected void SetWidgets(IEnumerable<Widget> widgets)
        {
            _widgets.Clear();
            foreach (Widget widget in widgets) _widgets.Add(widget);
            Invalidate();
        }

        protected IEnumerable<Widget> Widgets
        {
            get { return _widgets; }
        }

        protected virtual void OnClock()
        {
        }

        protected void TickProgress()
        {
            foreach (Widget widget in _widgets)
            {
                ProgressWidget progress = widget as ProgressWidget;
                if (progress != null) progress.Tick();
            }
            Invalidate();
        }

        // ------------------------------------------------------------ 输入

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            Point p = e.Location;
            _closeHover = CloseRect.Contains(p);
            bool wantsHand = _closeHover;
            foreach (Widget widget in _widgets)
            {
                widget.OnMouseMove(p);
                ButtonWidget button = widget as ButtonWidget;
                if (button != null && button.Cursor) wantsHand = true;
                CheckWidget check = widget as CheckWidget;
                if (check != null && check.Cursor) wantsHand = true;
                PathWidget path = widget as PathWidget;
                if (path != null && path.Cursor) wantsHand = true;
            }
            Cursor = wantsHand ? Cursors.Hand : Cursors.Default;
            Invalidate();
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            _closeHover = false;
            Widget.ClearHover(_widgets);
            Invalidate();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            if (CloseRect.Contains(e.Location))
            {
                _closePress = true;
                return;
            }
            foreach (Widget widget in _widgets) widget.OnMouseDown(e.Location);
            Invalidate();
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left) return;
            if (_closePress)
            {
                _closePress = false;
                if (CloseRect.Contains(e.Location)) RequestClose();
                return;
            }
            foreach (Widget widget in _widgets) widget.OnMouseUp(e.Location);
            Invalidate();
        }

        /// <summary>关闭按钮：安装中询问取消，空闲时直接退出。</summary>
        protected virtual void RequestClose()
        {
            Close();
        }

        // ------------------------------------------------------------ 窗口拖动

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCLBUTTONDBLCLK)
            {
                // 自绘外壳不支持「双击标题栏最大化」
                return;
            }

            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if ((int)m.Result == HTCLIENT)
                {
                    int packed = m.LParam.ToInt32();
                    int x = (short)(packed & 0xFFFF);
                    int y = (short)((packed >> 16) & 0xFFFF);
                    Point client = PointToClient(new Point(x, y));
                    if (client.Y <= S(56f) && client.X < ClientSize.Width - S(64f))
                    {
                        m.Result = (IntPtr)HTCAPTION;
                    }
                }
                return;
            }

            base.WndProc(ref m);
        }

        private Rectangle CloseRect
        {
            get { return new Rectangle(ClientSize.Width - S(46f), S(16f), S(30f), S(30f)); }
        }

        // ------------------------------------------------------------ 绘制

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            Theme.Prepare(g);

            using (SolidBrush page = new SolidBrush(Theme.PageBg))
            {
                g.FillRectangle(page, ClientRectangle);
            }

            DrawRail(g);
            DrawTitleBar(g);
            DrawContent(g);

            foreach (Widget widget in _widgets)
            {
                if (widget.Visible) widget.Draw(g);
            }

            using (Pen border = new Pen(Theme.Border, 1f))
            {
                using (GraphicsPath path = Theme.RoundRect(new Rectangle(0, 0, ClientSize.Width - 1, ClientSize.Height - 1), S(12f)))
                {
                    g.DrawPath(border, path);
                }
            }
        }

        private void DrawRail(Graphics g)
        {
            Rectangle rail = new Rectangle(0, 0, RailWidth, ClientSize.Height);
            using (LinearGradientBrush brush = new LinearGradientBrush(
                new Rectangle(0, 0, rail.Width, rail.Height),
                Theme.RailBg,
                Theme.Blend(Theme.RailBg, Theme.Accent, 0.08f),
                LinearGradientMode.Vertical))
            {
                g.FillRectangle(brush, rail);
            }

            // 徽标：直接用软件图标（构建时把 assets/icon.ico 的 128px PNG 嵌进 exe）
            int badge = S(46f);
            Rectangle badgeRect = new Rectangle(S(26f), S(34f), badge, badge);
            if (!DrawBrandIcon(g, badgeRect))
            {
                // 资源缺失时退回矢量鲸鱼，安装向导不会因此崩掉
                using (LinearGradientBrush brush = new LinearGradientBrush(
                    badgeRect,
                    Theme.Blend(Theme.Accent, Color.White, 0.12f),
                    Theme.AccentDeep,
                    LinearGradientMode.Vertical))
                {
                    using (GraphicsPath path = Theme.RoundRect(badgeRect, S(13f)))
                    {
                        g.FillPath(brush, path);
                    }
                }
                Theme.DrawWhale(g, new RectangleF(badgeRect.X + badge * 0.16f, badgeRect.Y + badge * 0.2f, badge * 0.68f, badge * 0.6f), Color.White);
            }

            using (Font title = Theme.Ui(15f, FontStyle.Bold))
            using (Font tagline = Theme.Ui(8.5f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            {
                Theme.Label(g, Ops.ProductName, title, Theme.Text, new Rectangle(badgeRect.Right + S(14f), S(34f), RailWidth - badgeRect.Right - S(20f), S(26f)), left);
                Theme.Label(g, Ops.FullName, tagline, Theme.TextDim, new Rectangle(badgeRect.Right + S(14f), S(58f), RailWidth - badgeRect.Right - S(20f), S(18f)), left);
            }

            Rule(g, S(96f));

            using (Font label = Theme.Ui(8f, FontStyle.Bold))
            using (Font value = Theme.Mono(9f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            {
                int y = S(112f);
                Theme.Label(g, Loc.T("version").ToUpperInvariant(), label, Theme.TextMute, new Rectangle(S(28f), y, RailWidth - S(48f), S(16f)), left);
                Theme.Label(g, BuildInfo.Version, value, Theme.Blend(Theme.Text, Theme.TextDim, 0.2f), new Rectangle(S(28f), y + S(18f), RailWidth - S(48f), S(18f)), left);

                y += S(52f);
                Theme.Label(g, Loc.T("builtin").ToUpperInvariant(), label, Theme.TextMute, new Rectangle(S(28f), y, RailWidth - S(48f), S(16f)), left);
                Theme.Label(g, "dsh " + BuildInfo.DshVersion, value, Theme.Blend(Theme.Text, Theme.TextDim, 0.2f), new Rectangle(S(28f), y + S(18f), RailWidth - S(48f), S(18f)), left);
            }

            // 底部：安装包自身的体积/文件数，让用户对「装了多少东西」有预期
            using (Font foot = Theme.Ui(8f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            {
                string summary = Loc.Size(BuildInfo.PayloadBytes) + " · " + BuildInfo.PayloadFiles + " files";
                Theme.Label(g, summary, foot, Theme.TextMute, new Rectangle(S(28f), ClientSize.Height - S(38f), RailWidth - S(48f), S(18f)), left);
            }
        }

        /// <summary>
        /// 把嵌进 exe 的软件图标画进徽标方块（圆角裁切）。
        ///
        /// 图标来自 assets/icon.ico 的 128px PNG 档，构建时以 /resource: 嵌入；
        /// 读不到就返回 false，由调用方退回矢量鲸鱼。
        /// </summary>
        private static bool DrawBrandIcon(Graphics g, Rectangle box)
        {
            Bitmap icon = BrandIcon();
            if (icon == null) return false;
            GraphicsState state = g.Save();
            try
            {
                using (GraphicsPath clip = Theme.RoundRect(box, (int)Math.Round(box.Width * 0.28f)))
                {
                    g.SetClip(clip);
                }
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(icon, box);
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                g.Restore(state);
            }
        }

        private static Bitmap _brandIcon;
        private static bool _brandIconTried;

        /// <summary>懒加载嵌入的图标位图；只尝试一次，失败后一直走矢量兜底。</summary>
        private static Bitmap BrandIcon()
        {
            if (_brandIconTried) return _brandIcon;
            _brandIconTried = true;
            try
            {
                System.IO.Stream stream = typeof(ShellForm).Assembly.GetManifestResourceStream("DSHSD.BrandIcon.png");
                if (stream == null) return null;
                using (stream)
                {
                    using (Bitmap loaded = new Bitmap(stream))
                    {
                        _brandIcon = new Bitmap(loaded);
                    }
                }
            }
            catch
            {
                _brandIcon = null;
            }
            return _brandIcon;
        }

        private void Rule(Graphics g, int y)
        {
            using (Pen pen = new Pen(Theme.Border, 1f))
            {
                g.DrawLine(pen, S(26f), y, RailWidth - S(26f), y);
            }
        }

        private void DrawTitleBar(Graphics g)
        {
            Rectangle close = CloseRect;
            Color fill = _closePress ? Theme.PressedBg : _closeHover ? Theme.HoverBg : Color.Transparent;
            if (fill != Color.Transparent)
            {
                Theme.FillRound(g, close, S(7f), fill);
            }

            using (Pen pen = new Pen(_closePress || _closeHover ? Theme.Text : Theme.TextDim, 1.6f))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                int inset = S(11f);
                g.DrawLine(pen, close.Left + inset, close.Top + inset, close.Right - inset, close.Bottom - inset);
                g.DrawLine(pen, close.Right - inset, close.Top + inset, close.Left + inset, close.Bottom - inset);
            }
        }

        protected abstract void DrawContent(Graphics g);

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _clock.Stop();
                _clock.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
