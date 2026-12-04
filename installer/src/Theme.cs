using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;

namespace Dshsd.Setup
{
    /// <summary>
    /// 安装程序的视觉语言 —— 与客户端控制台共用同一套 DSH 原生暗色调色板。
    ///
    /// 单文件自绘：整个安装界面没有一个系统控件，因此换主题只改这里的常量，
    /// 也不会出现 Windows 主题/DPI 变体导致的原生控件走样。
    /// </summary>
    internal static class Theme
    {
        // —— 底色与层次
        public static readonly Color PageBg = ColorTranslator.FromHtml("#0E0F12");
        public static readonly Color RailBg = ColorTranslator.FromHtml("#141519");
        public static readonly Color CardBg = ColorTranslator.FromHtml("#17181C");
        public static readonly Color CardBgAlt = ColorTranslator.FromHtml("#1C1E23");
        public static readonly Color HoverBg = ColorTranslator.FromHtml("#23262C");
        public static readonly Color PressedBg = ColorTranslator.FromHtml("#2A2E35");
        public static readonly Color Border = ColorTranslator.FromHtml("#2A2D34");
        public static readonly Color BorderStrong = ColorTranslator.FromHtml("#3A3F49");

        // —— 文字
        public static readonly Color Text = ColorTranslator.FromHtml("#F2F4F8");
        public static readonly Color TextDim = ColorTranslator.FromHtml("#A7ADB8");
        public static readonly Color TextMute = ColorTranslator.FromHtml("#6E7480");

        // —— 语义色
        public static readonly Color Accent = ColorTranslator.FromHtml("#5686FE");
        public static readonly Color AccentHover = ColorTranslator.FromHtml("#7AA2FF");
        public static readonly Color AccentDeep = ColorTranslator.FromHtml("#3C63C8");
        public static readonly Color Success = ColorTranslator.FromHtml("#4ED17E");
        public static readonly Color Danger = ColorTranslator.FromHtml("#F25A5A");
        public static readonly Color Warning = ColorTranslator.FromHtml("#F7AD31");

        // —— 字体（缺字体时逐级回落，绝不因为字体缺失而崩）
        private static readonly string UiFamily = PickFamily("Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", "Arial");
        private static readonly string MonoFamily = PickFamily("Cascadia Mono", "Consolas", "Courier New");

        /// <summary>
        /// 全局 DPI 缩放系数（1.0 = 96 DPI）。
        ///
        /// 整套界面只写 DIP 尺寸，绘制与字号都乘这个系数；因此 100%/125%/150%/200%
        /// 下布局完全一致，不会出现「字变大、控件没变」的错位。
        /// </summary>
        public static float Scale = 1f;

        public static int Px(float dip)
        {
            return (int)Math.Round(dip * Scale);
        }

        /// <summary>按 DIP 点数建字体：GDI+ 的 Point 单位固定按 96 DPI 换算，所以这里显式换算成像素。</summary>
        public static Font Ui(float size, FontStyle style)
        {
            return new Font(UiFamily, size * Scale * (96f / 72f), style, GraphicsUnit.Pixel);
        }

        public static Font Mono(float size, FontStyle style)
        {
            return new Font(MonoFamily, size * Scale * (96f / 72f), style, GraphicsUnit.Pixel);
        }

        private static string PickFamily(params string[] candidates)
        {
            try
            {
                using (InstalledFontCollection installed = new InstalledFontCollection())
                {
                    foreach (string candidate in candidates)
                    {
                        foreach (FontFamily family in installed.Families)
                        {
                            if (string.Equals(family.Name, candidate, StringComparison.OrdinalIgnoreCase))
                            {
                                return candidate;
                            }
                        }
                    }
                }
            }
            catch
            {
                // 枚举字体失败就用最后一个保底项，绘制时系统也会再回落一次
            }
            return candidates[candidates.Length - 1];
        }

        /// <summary>抗锯齿与高质量插值：自绘界面必须显式打开，否则圆角会毛刺。</summary>
        public static void Prepare(Graphics g)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        }

        /// <summary>圆角矩形路径（半径按可用尺寸收缩，避免小控件出现负半径）。</summary>
        public static GraphicsPath RoundRect(Rectangle rect, int radius)
        {
            int r = Math.Max(0, Math.Min(radius, Math.Min(rect.Width, rect.Height) / 2));
            GraphicsPath path = new GraphicsPath();
            if (r == 0)
            {
                path.AddRectangle(rect);
                return path;
            }
            int d = r * 2;
            path.AddArc(rect.X, rect.Y, d, d, 180, 90);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void FillRound(Graphics g, Rectangle rect, int radius, Color color)
        {
            using (GraphicsPath path = RoundRect(rect, radius))
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.FillPath(brush, path);
            }
        }

        public static void StrokeRound(Graphics g, Rectangle rect, int radius, Color color, float width)
        {
            using (GraphicsPath path = RoundRect(rect, radius))
            using (Pen pen = new Pen(color, width))
            {
                pen.Alignment = PenAlignment.Inset;
                g.DrawPath(pen, path);
            }
        }

        /// <summary>把矩形向内收 deflate 像素（用于描边不糊到边界外）。</summary>
        public static Rectangle Deflate(Rectangle rect, int delta)
        {
            return new Rectangle(rect.X + delta, rect.Y + delta, Math.Max(0, rect.Width - delta * 2), Math.Max(0, rect.Height - delta * 2));
        }

        public static void Label(Graphics g, string value, Font font, Color color, Point at)
        {
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.DrawString(value, font, brush, at);
            }
        }

        public static void Label(Graphics g, string value, Font font, Color color, Rectangle rect, StringFormat format)
        {
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.DrawString(value, font, brush, rect, format);
            }
        }

        public static StringFormat Left()
        {
            StringFormat format = new StringFormat();
            format.Alignment = StringAlignment.Near;
            format.LineAlignment = StringAlignment.Center;
            format.Trimming = StringTrimming.EllipsisCharacter;
            format.FormatFlags = StringFormatFlags.NoWrap;
            return format;
        }

        public static StringFormat Center()
        {
            StringFormat format = new StringFormat();
            format.Alignment = StringAlignment.Center;
            format.LineAlignment = StringAlignment.Center;
            format.Trimming = StringTrimming.EllipsisCharacter;
            return format;
        }

        public static StringFormat Right()
        {
            StringFormat format = new StringFormat();
            format.Alignment = StringAlignment.Far;
            format.LineAlignment = StringAlignment.Center;
            format.Trimming = StringTrimming.EllipsisCharacter;
            return format;
        }

        public static StringFormat Wrapped()
        {
            StringFormat format = new StringFormat();
            format.Alignment = StringAlignment.Near;
            format.LineAlignment = StringAlignment.Near;
            format.Trimming = StringTrimming.EllipsisWord;
            return format;
        }

        /// <summary>线性插值，用于 hover / 进度动画。</summary>
        public static float Lerp(float from, float to, float t)
        {
            if (t <= 0f) return from;
            if (t >= 1f) return to;
            return from + (to - from) * t;
        }

        public static Color Blend(Color from, Color to, float t)
        {
            float k = Math.Max(0f, Math.Min(1f, t));
            return Color.FromArgb(
                (int)(from.A + (to.A - from.A) * k),
                (int)(from.R + (to.R - from.R) * k),
                (int)(from.G + (to.G - from.G) * k),
                (int)(from.B + (to.B - from.B) * k));
        }

        /// <summary>
        /// 品牌标记：DeepSeek 鲸鱼剪影的简化矢量版本（与客户端控制台里的徽章同源）。
        /// 只依赖路径绘制，不读任何图片资源，因此安装包可以只有一个 exe。
        /// </summary>
        public static void DrawWhale(Graphics g, RectangleF box, Color color)
        {
            float x = box.X;
            float y = box.Y;
            float w = box.Width;
            float h = box.Height;
            GraphicsState state = g.Save();
            g.TranslateTransform(x, y);
            using (SolidBrush brush = new SolidBrush(color))
            {
                GraphicsPath body = new GraphicsPath();
                // 鲸鱼身体：闭合的三次贝塞尔轮廓（坐标按 0..1 归一化后再乘尺寸）
                body.AddBezier(
                    0.82f * w, 0.44f * h, 0.80f * w, 0.26f * h, 0.62f * w, 0.14f * h, 0.44f * w, 0.16f * h);
                body.AddBezier(
                    0.44f * w, 0.16f * h, 0.20f * w, 0.18f * h, 0.02f * w, 0.38f * h, 0.04f * w, 0.60f * h);
                body.AddBezier(
                    0.04f * w, 0.60f * h, 0.05f * w, 0.70f * h, 0.12f * w, 0.76f * h, 0.20f * w, 0.74f * h);
                body.AddBezier(
                    0.20f * w, 0.74f * h, 0.34f * w, 0.86f * h, 0.62f * w, 0.90f * h, 0.82f * w, 0.76f * h);
                body.AddBezier(
                    0.82f * w, 0.76f * h, 0.94f * w, 0.66f * h, 0.94f * w, 0.52f * h, 0.82f * w, 0.44f * h);
                body.CloseFigure();
                g.FillPath(brush, body);
                body.Dispose();

                GraphicsPath tail = new GraphicsPath();
                tail.AddBezier(
                    0.06f * w, 0.42f * h, 0.02f * w, 0.32f * h, 0.06f * w, 0.24f * h, 0.12f * w, 0.20f * h);
                tail.AddBezier(
                    0.12f * w, 0.20f * h, 0.15f * w, 0.30f * h, 0.17f * w, 0.38f * h, 0.19f * w, 0.44f * h);
                tail.CloseFigure();
                g.FillPath(brush, tail);
                tail.Dispose();
            }
            using (SolidBrush eye = new SolidBrush(Blend(color, PageBg, 0.82f)))
            {
                float r = Math.Max(1.2f, 0.055f * w);
                g.FillEllipse(eye, 0.60f * w - r, 0.42f * h - r, r * 2f, r * 2f);
            }
            g.Restore(state);
        }
    }
}
