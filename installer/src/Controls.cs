using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Text;

namespace Dshsd.Setup
{
    /// <summary>
    /// 自绘控件基类：安装程序不使用任何系统控件，避免 Windows 版本/主题/DPI
    /// 差异带来的原生控件外观不一致。所有控件都画在同一条 GDI+ 画布上。
    /// </summary>
    internal abstract class Widget
    {
        public Rectangle Bounds;
        public bool Visible = true;
        public bool Enabled = true;
        public bool Hover;
        public bool Press;

        public event EventHandler Clicked;

        public bool HitTest(Point point)
        {
            return Visible && Enabled && Bounds.Contains(point);
        }

        public virtual void Draw(Graphics g)
        {
        }

        public virtual void OnMouseMove(Point point)
        {
            Hover = HitTest(point);
        }

        public virtual void OnMouseDown(Point point)
        {
            Press = HitTest(point);
        }

        public virtual void OnMouseUp(Point point)
        {
            bool fire = Press && HitTest(point);
            Press = false;
            if (fire) RaiseClicked();
        }

        public virtual void OnMouseLeave()
        {
            Hover = false;
            Press = false;
        }

        protected void RaiseClicked()
        {
            EventHandler handler = Clicked;
            if (handler != null) handler(this, EventArgs.Empty);
        }

        /// <summary>为整棵控件树铺一次 hover 状态（鼠标当前不在任何控件上时用）。</summary>
        public static void ClearHover(IEnumerable<Widget> widgets)
        {
            foreach (Widget widget in widgets) widget.OnMouseLeave();
        }
    }

    /// <summary>扁平按钮：主操作（品牌蓝实心）、次操作（描边）、危险操作。</summary>
    internal sealed class ButtonWidget : Widget
    {
        public enum Style
        {
            Primary,
            Ghost,
            Danger
        }

        private readonly Font _font = Theme.Ui(9.5f, FontStyle.Bold);

        public string Text = string.Empty;
        public Style Kind = Style.Ghost;

        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            Color fill;
            Color border;
            Color label;

            if (Kind == Style.Primary)
            {
                fill = Enabled ? (Hover ? Theme.AccentHover : Theme.Accent) : Theme.CardBgAlt;
                if (Press && Enabled) fill = Theme.AccentDeep;
                border = fill;
                label = Enabled ? Color.White : Theme.TextMute;
            }
            else if (Kind == Style.Danger)
            {
                fill = Press ? Theme.Blend(Theme.Danger, Theme.PageBg, 0.72f)
                    : Hover ? Theme.Blend(Theme.Danger, Theme.PageBg, 0.8f)
                    : Theme.Blend(Theme.Danger, Theme.PageBg, 0.86f);
                border = Theme.Blend(Theme.Danger, Theme.PageBg, 0.55f);
                label = Theme.Danger;
            }
            else
            {
                fill = Press ? Theme.PressedBg : Hover ? Theme.HoverBg : Theme.CardBgAlt;
                border = Hover ? Theme.BorderStrong : Theme.Border;
                label = Enabled ? Theme.Text : Theme.TextMute;
            }

            Theme.FillRound(g, Bounds, 8, fill);
            if (Kind != Style.Primary)
            {
                Theme.StrokeRound(g, Theme.Deflate(Bounds, 0), 8, border, 1f);
            }

            using (StringFormat format = Theme.Center())
            {
                Theme.Label(g, Text, _font, label, Bounds, format);
            }
        }

        public override void OnMouseMove(Point point)
        {
            base.OnMouseMove(point);
            if (Enabled) Cursor = true;
        }

        /// <summary>由宿主窗口根据控件状态统一设置鼠标指针，控件只提供意图。</summary>
        public bool Cursor;
    }

    /// <summary>勾选项：自绘圆角方框 + 标题 + 可选说明行。</summary>
    internal sealed class CheckWidget : Widget
    {
        private readonly Font _title = Theme.Ui(9.5f, FontStyle.Regular);
        private readonly Font _note = Theme.Ui(8.5f, FontStyle.Regular);

        public bool Checked;
        public string Label = string.Empty;
        public string Note = string.Empty;

        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            int box = Theme.Px(18f);
            int gap = Theme.Px(10f);
            Rectangle boxRect = new Rectangle(Bounds.X, Bounds.Y + (Bounds.Height - box) / 2, box, box);
            Color fill = Checked ? Theme.Accent : (Hover ? Theme.HoverBg : Theme.CardBgAlt);
            Color borderColor = Checked ? Theme.Accent : (Hover ? Theme.BorderStrong : Theme.Border);
            Theme.FillRound(g, boxRect, Theme.Px(5f), fill);
            Theme.StrokeRound(g, boxRect, Theme.Px(5f), borderColor, 1f);

            if (Checked)
            {
                using (Pen pen = new Pen(Color.White, Math.Max(1.6f, Theme.Scale * 1.9f)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    g.DrawLines(pen, new Point[]
                    {
                        new Point(boxRect.X + (int)(box * 0.22f), boxRect.Y + (int)(box * 0.5f)),
                        new Point(boxRect.X + (int)(box * 0.4f), boxRect.Y + (int)(box * 0.68f)),
                        new Point(boxRect.X + (int)(box * 0.78f), boxRect.Y + (int)(box * 0.28f))
                    });
                }
            }

            int textX = boxRect.Right + gap;
            Rectangle textRect = new Rectangle(textX, Bounds.Y, Math.Max(0, Bounds.Right - textX), Bounds.Height);
            using (StringFormat left = Theme.Left())
            {
                if (string.IsNullOrEmpty(Note))
                {
                    Theme.Label(g, Label, _title, Hover ? Theme.Text : Theme.Blend(Theme.Text, Theme.TextDim, 0.25f), textRect, left);
                }
                else
                {
                    Rectangle top = new Rectangle(textRect.X, textRect.Y + 3, textRect.Width, textRect.Height / 2);
                    Rectangle bottom = new Rectangle(textRect.X, textRect.Y + textRect.Height / 2 + 1, textRect.Width, textRect.Height / 2 - 2);
                    Theme.Label(g, Label, _title, Hover ? Theme.Text : Theme.Blend(Theme.Text, Theme.TextDim, 0.25f), top, left);
                    Theme.Label(g, Note, _note, Theme.TextMute, bottom, left);
                }
            }
        }

        public override void OnMouseUp(Point point)
        {
            bool fire = Press && HitTest(point);
            Press = false;
            if (!fire) return;
            Checked = !Checked;
            RaiseClicked();
        }

        public override void OnMouseMove(Point point)
        {
            base.OnMouseMove(point);
            Cursor = Enabled;
        }

        public bool Cursor;
    }

    /// <summary>安装目录行：只读路径 + “浏览”按钮区域。</summary>
    internal sealed class PathWidget : Widget
    {
        private readonly Font _path = Theme.Mono(9f, FontStyle.Regular);
        private readonly Font _browse = Theme.Ui(9f, FontStyle.Bold);

        public string Value = string.Empty;

        private Rectangle BrowseRect
        {
            get
            {
                int width = Theme.Px(64f);
                int pad = Theme.Px(6f);
                return new Rectangle(Bounds.Right - width - pad, Bounds.Y + pad, width, Bounds.Height - pad * 2);
            }
        }

        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            int radius = Theme.Px(8f);
            Theme.FillRound(g, Bounds, radius, Theme.CardBgAlt);
            Theme.StrokeRound(g, Bounds, radius, Hover ? Theme.BorderStrong : Theme.Border, 1f);

            Rectangle browse = BrowseRect;
            Rectangle textRect = new Rectangle(Bounds.X + Theme.Px(12f), Bounds.Y, Math.Max(0, browse.Left - Bounds.X - Theme.Px(20f)), Bounds.Height);
            using (StringFormat left = Theme.Left())
            {
                Theme.Label(g, Value, _path, Theme.Text, textRect, left);
            }

            bool browHover = Hover && browse.Contains(CursorPoint);
            Theme.FillRound(g, browse, Theme.Px(6f), browHover ? Theme.HoverBg : Theme.CardBg);
            Theme.StrokeRound(g, browse, Theme.Px(6f), browHover ? Theme.BorderStrong : Theme.Border, 1f);
            using (StringFormat center = Theme.Center())
            {
                Theme.Label(g, Loc.T("browse"), _browse, Theme.TextDim, browse, center);
            }
        }

        public Point CursorPoint = Point.Empty;

        public bool BrowseHit(Point point)
        {
            return Visible && Enabled && BrowseRect.Contains(point);
        }

        public event EventHandler BrowseClicked;

        public void RaiseBrowse()
        {
            EventHandler handler = BrowseClicked;
            if (handler != null) handler(this, EventArgs.Empty);
        }

        public override void OnMouseMove(Point point)
        {
            CursorPoint = point;
            base.OnMouseMove(point);
            Cursor = true;
        }

        public bool Cursor;

        public override void OnMouseUp(Point point)
        {
            bool inside = HitTest(point);
            Press = false;
            if (!inside) return;
            if (BrowseRect.Contains(point)) RaiseBrowse();
        }
    }

    /// <summary>
    /// 进度条：不确定态（启动/收尾）与确定态共用一条轨道，带流动高光。
    /// </summary>
    internal sealed class ProgressWidget : Widget
    {
        public float Value;
        public bool Indeterminate;
        public Color AccentColor = Theme.Accent;
        private float _phase;

        public void Tick()
        {
            _phase += 0.018f;
            if (_phase > 1f) _phase -= 1f;
        }

        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            int height = Bounds.Height;
            Theme.FillRound(g, Bounds, height / 2, Theme.CardBgAlt);

            float ratio = Indeterminate ? 0.28f : Math.Max(0f, Math.Min(1f, Value));
            int fillWidth = (int)Math.Round(Bounds.Width * ratio);
            if (fillWidth <= 0) return;

            Rectangle fill = new Rectangle(Bounds.X, Bounds.Y, Math.Max(height, fillWidth), height);
            using (GraphicsPath path = Theme.RoundRect(fill, height / 2))
            {
                using (LinearGradientBrush brush = new LinearGradientBrush(
                    new Rectangle(fill.X, fill.Y, Math.Max(2, fill.Width), fill.Height),
                    Theme.Blend(AccentColor, Color.White, 0.06f),
                    AccentColor,
                    LinearGradientMode.Horizontal))
                {
                    g.FillPath(brush, path);
                }

                // 流动高光：只在不做精确读数的阶段出现，避免干扰“百分比是否诚实”的观感
                int bandWidth = Math.Max(60, fill.Width / 4);
                int bandX = fill.X + (int)((fill.Width + bandWidth) * _phase) - bandWidth;
                Rectangle band = Rectangle.Intersect(fill, new Rectangle(bandX, fill.Y, bandWidth, fill.Height));
                if (band.Width > 2)
                {
                    Region old = g.Clip;
                    g.SetClip(path);
                    using (LinearGradientBrush shine = new LinearGradientBrush(
                        new Rectangle(band.X, band.Y, band.Width, band.Height),
                        Color.FromArgb(0, 255, 255, 255),
                        Color.FromArgb(0, 255, 255, 255),
                        LinearGradientMode.Horizontal))
                    {
                        ColorBlend blend = new ColorBlend(3);
                        blend.Colors = new Color[]
                        {
                            Color.FromArgb(0, 255, 255, 255),
                            Color.FromArgb(Indeterminate ? 90 : 46, 255, 255, 255),
                            Color.FromArgb(0, 255, 255, 255)
                        };
                        blend.Positions = new float[] { 0f, 0.5f, 1f };
                        shine.InterpolationColors = blend;
                        g.FillRectangle(shine, band);
                    }
                    g.Clip = old;
                }
            }
        }
    }

    /// <summary>可折叠的详细日志：只在用户主动展开时显示，默认不打扰。</summary>
    internal sealed class LogWidget : Widget
    {
        private readonly Font _mono = Theme.Mono(8f, FontStyle.Regular);
        private readonly List<string> _lines = new List<string>();
        private const int MaxLines = 600;

        public void Append(string line)
        {
            if (line == null) return;
            string[] parts = line.Replace("\r", string.Empty).Split('\n');
            foreach (string part in parts)
            {
                if (part.Length == 0) continue;
                _lines.Add(part);
                if (_lines.Count > MaxLines) _lines.RemoveRange(0, _lines.Count - MaxLines);
            }
        }

        public void Clear()
        {
            _lines.Clear();
        }

        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            Theme.FillRound(g, Bounds, 8, Theme.PageBg);
            Theme.StrokeRound(g, Bounds, 8, Theme.Border, 1f);

            float lineHeight = _mono.GetHeight(g) + 1f;
            int visible = Math.Max(1, (int)((Bounds.Height - 12) / lineHeight));
            int start = Math.Max(0, _lines.Count - visible);

            using (StringFormat left = Theme.Left())
            {
                left.FormatFlags = StringFormatFlags.NoWrap;
                float y = Bounds.Y + 6;
                for (int i = start; i < _lines.Count; i++)
                {
                    string text = _lines[i];
                    if (text.Length > 160) text = text.Substring(0, 160) + "…";
                    Rectangle row = new Rectangle(Bounds.X + 8, (int)y, Bounds.Width - 16, (int)lineHeight);
                    Color color = text.StartsWith("!", StringComparison.Ordinal) ? Theme.Warning
                        : text.StartsWith("x", StringComparison.Ordinal) ? Theme.Danger
                        : Theme.TextMute;
                    Theme.Label(g, text, _mono, color, row, left);
                    y += lineHeight;
                }
            }
        }
    }

    /// <summary>纯文字行：标题 / 正文 / 提示各有自己的字号与颜色。</summary>
    internal sealed class TextWidget : Widget
    {
        public enum Tone
        {
            Title,
            Subtitle,
            Body,
            Hint,
            Path,
            Success,
            Danger,
            Warning
        }

        public string Value = string.Empty;
        public Tone Kind = Tone.Body;
        public StringAlignment Align = StringAlignment.Near;
        public bool Wrap;

        private Font FontFor(Tone tone)
        {
            switch (tone)
            {
                case Tone.Title: return Theme.Ui(19f, FontStyle.Bold);
                case Tone.Subtitle: return Theme.Ui(10f, FontStyle.Regular);
                case Tone.Hint: return Theme.Ui(8.5f, FontStyle.Regular);
                case Tone.Path: return Theme.Mono(8.5f, FontStyle.Regular);
                default: return Theme.Ui(9.5f, FontStyle.Regular);
            }
        }

        private Color ColorFor(Tone tone)
        {
            switch (tone)
            {
                case Tone.Title: return Theme.Text;
                case Tone.Subtitle: return Theme.TextDim;
                case Tone.Hint: return Theme.TextMute;
                case Tone.Path: return Theme.TextDim;
                case Tone.Success: return Theme.Success;
                case Tone.Danger: return Theme.Danger;
                case Tone.Warning: return Theme.Warning;
                default: return Theme.Text;
            }
        }

        public override void Draw(Graphics g)
        {
            if (!Visible || string.IsNullOrEmpty(Value)) return;
            using (Font font = FontFor(Kind))
            {
                StringFormat format = Wrap ? Theme.Wrapped() : (Align == StringAlignment.Far ? Theme.Right()
                    : Align == StringAlignment.Center ? Theme.Center() : Theme.Left());
                Theme.Label(g, Value, font, ColorFor(Kind), Bounds, format);
            }
        }

        public void DrawAt(Graphics g, int x, int y, int width)
        {
            Bounds = new Rectangle(x, y, width, Bounds.Height);
            Draw(g);
        }
    }

    /// <summary>细分割线。</summary>
    internal sealed class RuleWidget : Widget
    {
        public override void Draw(Graphics g)
        {
            if (!Visible) return;
            using (Pen pen = new Pen(Theme.Border, 1f))
            {
                g.DrawLine(pen, Bounds.Left, Bounds.Top, Bounds.Right, Bounds.Top);
            }
        }
    }
}
