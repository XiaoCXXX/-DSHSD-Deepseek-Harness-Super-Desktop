#if UNINSTALLER
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace Dshsd.Setup
{
    /// <summary>真正的卸载动作；与界面解耦，静默卸载走同一条路径。</summary>
    internal static class UninstallRunner
    {
        public static bool Run(UninstallOptions options, Job job, Ops.LogFile log)
        {
            string dir = options.InstallDir;
            try
            {
                job.StartedAt = DateTime.UtcNow;
                job.Phase = Loc.T("phasePrepare");
                log.Write("uninstall target: " + dir);

                InstallManifest manifest = InstallManifest.Load(dir);
                log.Write("manifest version: " + manifest.Version);

                job.Phase = Loc.T("phaseRemoveOld");
                if (Ops.RunningInstancesFrom(dir).Count > 0)
                {
                    Ops.StopInstancesFrom(dir, job.Append);
                }

                // 快捷方式：清单里记的和默认路径都删一遍，避免老版本残留
                Ops.DeleteShortcut(Ops.DesktopShortcutPath());
                Ops.DeleteShortcut(Ops.StartMenuShortcutPath());
                job.Append("shortcuts removed");

                job.Phase = Loc.T("phaseRegister");
                Ops.UnregisterUninstall();
                Ops.SetAutoStart(false, string.Empty);
                job.Append("registry entries removed");

                job.Phase = Loc.T("phaseCleanup");
                if (Directory.Exists(dir) && Ops.GuardTargetDirectory(dir))
                {
                    // 卸载程序是从临时目录里跑的，所以这里可以删掉整个安装目录
                    Ops.DeleteTree(dir, job.Append);
                }
                if (Directory.Exists(dir))
                {
                    job.Append("! 安装目录未能完全删除：" + dir);
                }

                if (!options.KeepUserData)
                {
                    string appData = Ops.AppDataDir();
                    if (Directory.Exists(appData))
                    {
                        job.Append("purging user data: " + appData);
                        Ops.DeleteTree(appData, job.Append);
                    }
                }

                job.Phase = Loc.T("phaseFinish");
                log.Write("uninstall finished");
                return true;
            }
            catch (Exception error)
            {
                Exception real = SetupRunnerUnwrap(error);
                job.Error = real.Message;
                job.ErrorStep = job.Phase;
                log.Write("FAILED: " + real.GetType().Name + ": " + real.Message);
                return false;
            }
        }

        /// <summary>卸载侧只需要剥掉 AggregateException，独立实现一份避免引用 setup 专用的类型。</summary>
        private static Exception SetupRunnerUnwrap(Exception error)
        {
            AggregateException aggregate = error as AggregateException;
            if (aggregate == null) return error;
            foreach (Exception inner in aggregate.Flatten().InnerExceptions) return inner;
            return error;
        }
    }

    /// <summary>卸载向导窗口：确认 → 进度 → 完成 / 失败。</summary>
    internal sealed class UninstallWindow : ShellForm
    {
        private enum Page
        {
            Confirm,
            Progress,
            Done,
            Failed
        }

        private readonly UninstallOptions _options;
        private readonly Ops.LogFile _log;
        private Page _page = Page.Confirm;
        private Job _job;
        private bool _showDetails;

        private CheckWidget _keep;
        private ButtonWidget _uninstall;
        private ButtonWidget _cancel;
        private ProgressWidget _progress;
        private TextWidget _phase;
        private TextWidget _stats;
        private LogWidget _logView;
        private ButtonWidget _toggleLog;
        private ButtonWidget _close;
        private ButtonWidget _retry;

        public UninstallWindow(UninstallOptions options, Ops.LogFile log)
            : base(880, 560)
        {
            _options = options;
            _log = log;
            BuildConfirm();
        }

        private void BuildConfirm()
        {
            _page = Page.Confirm;
            Rectangle content = ContentRect;
            int buttonY = content.Bottom - S(44f);

            _keep = new CheckWidget();
            _keep.Label = Loc.T("optKeepData");
            _keep.Checked = _options.KeepUserData;
            _keep.Bounds = new Rectangle(content.Left, content.Top + S(152f), content.Width, S(30f));
            _keep.Clicked += delegate { _options.KeepUserData = _keep.Checked; Invalidate(); };

            _uninstall = new ButtonWidget();
            _uninstall.Text = Loc.T("uninstall");
            _uninstall.Kind = ButtonWidget.Style.Danger;
            _uninstall.Bounds = new Rectangle(content.Right - S(132f), buttonY, S(132f), S(44f));
            _uninstall.Clicked += delegate { BeginUninstall(); };

            _cancel = new ButtonWidget();
            _cancel.Text = Loc.T("cancel");
            _cancel.Bounds = new Rectangle(content.Right - S(132f) - S(12f) - S(96f), buttonY, S(96f), S(44f));
            _cancel.Clicked += delegate { Close(); };

            System.Collections.Generic.List<Widget> widgets = new System.Collections.Generic.List<Widget>();
            widgets.Add(_keep);
            widgets.Add(_cancel);
            widgets.Add(_uninstall);
            SetWidgets(widgets);
        }

        private void BeginUninstall()
        {
            _job = new Job();
            _job.Cancel = new CancellationTokenSource();
            BuildProgress();
            Thread worker = new Thread(Worker);
            worker.IsBackground = true;
            worker.Start();
        }

        private void Worker()
        {
            bool ok = UninstallRunner.Run(_options, _job, _log);
            try
            {
                if (ok) BeginInvoke(new Action(delegate { BuildDone(); Invalidate(); }));
                else BeginInvoke(new Action(delegate { BuildFailed(); Invalidate(); }));
            }
            catch
            {
                // 窗口已关闭：结果已写入日志
            }
        }

        private void BuildProgress()
        {
            _page = Page.Progress;
            Rectangle content = ContentRect;

            _phase = new TextWidget();
            _phase.Kind = TextWidget.Tone.Title;
            _phase.Value = Loc.T("phasePrepare");
            _phase.Bounds = new Rectangle(content.Left, content.Top, content.Width, S(38f));

            _progress = new ProgressWidget();
            _progress.Indeterminate = true;
            _progress.AccentColor = Theme.Danger;
            _progress.Bounds = new Rectangle(content.Left, content.Top + S(74f), content.Width, S(10f));

            _stats = new TextWidget();
            _stats.Kind = TextWidget.Tone.Hint;
            _stats.Bounds = new Rectangle(content.Left, content.Top + S(96f), content.Width, S(20f));

            _logView = new LogWidget();
            _logView.Visible = false;
            _logView.Bounds = new Rectangle(content.Left, content.Top + S(132f), content.Width, content.Height - S(132f) - S(56f));

            _toggleLog = new ButtonWidget();
            _toggleLog.Text = Loc.T("details");
            _toggleLog.Bounds = new Rectangle(content.Left, content.Bottom - S(44f), S(120f), S(40f));
            _toggleLog.Clicked += delegate
            {
                _showDetails = !_showDetails;
                _logView.Visible = _showDetails;
                Invalidate();
            };

            System.Collections.Generic.List<Widget> widgets = new System.Collections.Generic.List<Widget>();
            widgets.Add(_phase);
            widgets.Add(_progress);
            widgets.Add(_stats);
            widgets.Add(_logView);
            widgets.Add(_toggleLog);
            SetWidgets(widgets);
        }

        private void BuildDone()
        {
            _page = Page.Done;
            Rectangle content = ContentRect;

            _close = new ButtonWidget();
            _close.Text = Loc.T("done");
            _close.Kind = ButtonWidget.Style.Primary;
            _close.Bounds = new Rectangle(content.Right - S(120f), content.Bottom - S(44f), S(120f), S(44f));
            _close.Clicked += delegate { Close(); };

            System.Collections.Generic.List<Widget> widgets = new System.Collections.Generic.List<Widget>();
            widgets.Add(_close);
            SetWidgets(widgets);
        }

        private void BuildFailed()
        {
            _page = Page.Failed;
            Rectangle content = ContentRect;

            _retry = new ButtonWidget();
            _retry.Text = Loc.T("retry");
            _retry.Kind = ButtonWidget.Style.Primary;
            _retry.Bounds = new Rectangle(content.Right - S(120f), content.Bottom - S(44f), S(120f), S(44f));
            _retry.Clicked += delegate
            {
                _job = new Job();
                _job.Cancel = new CancellationTokenSource();
                BuildProgress();
                Thread worker = new Thread(Worker);
                worker.IsBackground = true;
                worker.Start();
            };

            _close = new ButtonWidget();
            _close.Text = Loc.T("close");
            _close.Bounds = new Rectangle(content.Right - S(120f) - S(12f) - S(96f), content.Bottom - S(44f), S(96f), S(44f));
            _close.Clicked += delegate { Close(); };

            System.Collections.Generic.List<Widget> widgets = new System.Collections.Generic.List<Widget>();
            widgets.Add(_retry);
            widgets.Add(_close);
            SetWidgets(widgets);
        }

        protected override void DrawContent(Graphics g)
        {
            if (_page == Page.Confirm) DrawConfirm(g);
            else if (_page == Page.Progress) DrawProgress(g);
            else if (_page == Page.Done) DrawDone(g);
            else DrawFailed(g);
        }

        private void DrawConfirm(Graphics g)
        {
            Rectangle content = ContentRect;
            InstallManifest manifest = InstallManifest.Load(_options.InstallDir);
            using (Font title = Theme.Ui(19f, FontStyle.Bold))
            using (Font body = Theme.Ui(9.5f, FontStyle.Regular))
            using (Font mono = Theme.Mono(9f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            using (StringFormat right = Theme.Right())
            using (StringFormat wrapped = Theme.Wrapped())
            {
                Theme.Label(g, Loc.T("uninstallTitle"), title, Theme.Text,
                    new Rectangle(content.Left, content.Top, content.Width, S(30f)), left);
                Theme.Label(g, Loc.T("uninstallSubtitle"), body, Theme.TextDim,
                    new Rectangle(content.Left, content.Top + S(36f), content.Width, S(44f)), wrapped);

                Rectangle box = new Rectangle(content.Left, content.Top + S(94f), content.Width, S(46f));
                Theme.FillRound(g, box, S(8f), Theme.CardBgAlt);
                Theme.StrokeRound(g, box, S(8f), Theme.Border, 1f);
                Theme.Label(g, _options.InstallDir, mono, Theme.Text,
                    new Rectangle(box.X + S(12f), box.Y, box.Width - S(150f), box.Height), left);
                if (!string.IsNullOrEmpty(manifest.Version))
                {
                    Theme.Label(g, Loc.T("version") + " " + manifest.Version, body, Theme.TextMute,
                        new Rectangle(box.X + S(12f), box.Y, box.Width - S(24f), box.Height), right);
                }
            }
        }

        private void DrawProgress(Graphics g)
        {
            Rectangle content = ContentRect;
            if (_job == null) return;
            _phase.Value = string.IsNullOrEmpty(_job.Phase) ? Loc.T("phasePrepare") : _job.Phase;
            TimeSpan elapsed = DateTime.UtcNow - _job.StartedAt;
            _stats.Value = Loc.Format("elapsed", Loc.Duration(elapsed));

            using (Font note = Theme.Ui(9f, FontStyle.Regular))
            using (StringFormat wrapped = Theme.Wrapped())
            {
                Theme.Label(g, Loc.T("uninstallRunning"), note, Theme.TextDim,
                    new Rectangle(content.Left, content.Top + S(44f), content.Width, S(24f)), wrapped);
            }

            if (_showDetails)
            {
                _logView.Clear();
                foreach (string line in _job.SnapshotLog()) _logView.Append(line);
            }
        }

        private void DrawDone(Graphics g)
        {
            Rectangle content = ContentRect;
            int iconSize = S(54f);
            Rectangle icon = new Rectangle(content.Left, content.Top + S(6f), iconSize, iconSize);
            Theme.FillRound(g, icon, iconSize / 2, Theme.Blend(Theme.Success, Theme.PageBg, 0.82f));
            using (Pen pen = new Pen(Theme.Success, 2.6f))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                g.DrawLines(pen, new Point[]
                {
                    new Point(icon.Left + S(15f), icon.Top + S(28f)),
                    new Point(icon.Left + S(24f), icon.Top + S(37f)),
                    new Point(icon.Left + S(40f), icon.Top + S(19f))
                });
            }

            using (Font title = Theme.Ui(19f, FontStyle.Bold))
            using (Font body = Theme.Ui(9.5f, FontStyle.Regular))
            using (Font mono = Theme.Mono(9f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            using (StringFormat wrapped = Theme.Wrapped())
            {
                int textLeft = icon.Right + S(18f);
                Theme.Label(g, Loc.T("uninstallDoneTitle"), title, Theme.Text,
                    new Rectangle(textLeft, content.Top + S(4f), content.Width - iconSize, S(32f)), left);
                string bodyText = _options.KeepUserData ? Loc.T("uninstallDoneBody") : Loc.T("uninstallDoneNoData");
                Theme.Label(g, bodyText, body, Theme.TextDim,
                    new Rectangle(textLeft, content.Top + S(40f), content.Width - iconSize, S(48f)), wrapped);

                if (_options.KeepUserData)
                {
                    Rectangle box = new Rectangle(content.Left, content.Top + S(110f), content.Width, S(36f));
                    Theme.FillRound(g, box, S(8f), Theme.CardBgAlt);
                    Theme.StrokeRound(g, box, S(8f), Theme.Border, 1f);
                    Theme.Label(g, Ops.AppDataDir(), mono, Theme.Text,
                        new Rectangle(box.X + S(12f), box.Y, box.Width - S(24f), box.Height), left);
                }
            }
        }

        private void DrawFailed(Graphics g)
        {
            Rectangle content = ContentRect;
            int iconSize = S(54f);
            Rectangle icon = new Rectangle(content.Left, content.Top + S(6f), iconSize, iconSize);
            Theme.FillRound(g, icon, iconSize / 2, Theme.Blend(Theme.Danger, Theme.PageBg, 0.82f));
            using (Pen pen = new Pen(Theme.Danger, 2.6f))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                g.DrawLine(pen, icon.Left + S(19f), icon.Top + S(19f), icon.Right - S(19f), icon.Bottom - S(19f));
                g.DrawLine(pen, icon.Right - S(19f), icon.Top + S(19f), icon.Left + S(19f), icon.Bottom - S(19f));
            }

            using (Font title = Theme.Ui(19f, FontStyle.Bold))
            using (Font body = Theme.Ui(9.5f, FontStyle.Regular))
            using (Font mono = Theme.Mono(8.5f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            using (StringFormat wrapped = Theme.Wrapped())
            {
                int textLeft = icon.Right + S(18f);
                Theme.Label(g, Loc.T("uninstallErrorTitle"), title, Theme.Danger,
                    new Rectangle(textLeft, content.Top + S(4f), content.Width - iconSize, S(32f)), left);
                Theme.Label(g, Loc.T("uninstallErrorBody"), body, Theme.TextDim,
                    new Rectangle(textLeft, content.Top + S(40f), content.Width - iconSize, S(44f)), wrapped);

                string step = _job == null ? string.Empty : _job.ErrorStep;
                string message = _job == null ? string.Empty : _job.Error;
                Rectangle box = new Rectangle(content.Left, content.Top + S(104f), content.Width, S(96f));
                Theme.FillRound(g, box, S(8f), Theme.CardBgAlt);
                Theme.StrokeRound(g, box, S(8f), Theme.Border, 1f);
                Theme.Label(g, step, mono, Theme.TextMute,
                    new Rectangle(box.X + S(12f), box.Y + S(8f), box.Width - S(24f), S(18f)), left);
                Theme.Label(g, message, mono, Theme.Text,
                    new Rectangle(box.X + S(12f), box.Y + S(28f), box.Width - S(24f), box.Height - S(36f)), wrapped);
            }
        }

        protected override void OnClock()
        {
            if (_page == Page.Progress)
            {
                _progress.Tick();
                Invalidate();
            }
        }
    }
}
#endif
