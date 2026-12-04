#if SETUP
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace Dshsd.Setup
{
    /// <summary>真正的安装动作：与界面完全解耦，静默安装与图形安装走同一条代码路径。</summary>
    internal static class SetupRunner
    {
        public static bool Run(SetupOptions options, Job job, Ops.LogFile log)
        {
            string dir = SetupOptions.NormalizeDir(options.InstallDir);
            try
            {
                job.StartedAt = DateTime.UtcNow;
                job.Phase = Loc.T("phasePrepare");
                log.Write("install target: " + dir);
                if (!Ops.GuardTargetDirectory(dir))
                {
                    throw new PayloadException("目标目录看起来不是安装目录，已拒绝写入：" + dir);
                }

                // 1) 关掉「从这个目录启动」的客户端，否则覆盖会失败
                List<string> running = Ops.RunningInstancesFrom(dir);
                foreach (string item in running) log.Write("running instance: " + item);
                if (running.Count > 0)
                {
                    job.Detail = Loc.T("phaseRemoveOld");
                    Ops.StopInstancesFrom(dir, job.Append);
                }

                // 2) 清掉旧版本的文件：用户数据在 %APPDATA%，不在这里，所以是安全的
                job.Phase = Loc.T("phaseRemoveOld");
                if (Directory.Exists(dir))
                {
                    log.Write("removing previous files");
                    Ops.DeleteTree(dir, job.Append);
                    if (Directory.Exists(dir))
                    {
                        throw new PayloadException("无法清空旧版本目录（可能有文件仍被占用）：" + dir);
                    }
                }
                Directory.CreateDirectory(dir);

                // 3) 解压载荷：多线程 + 逐文件 CRC 校验
                job.Phase = Loc.T("phaseExtract");
                using (PayloadReader reader = PayloadReader.Open(Application.ExecutablePath))
                {
                    job.TotalFiles = reader.FileCount;
                    job.TotalBytes = reader.TotalRaw;
                    log.Write("payload: " + reader.FileCount.ToString(CultureInfo.InvariantCulture) + " files, "
                        + Loc.Size(reader.TotalRaw) + " raw / " + Loc.Size(reader.TotalStored) + " stored");

                    int lastReport = 0;
                    reader.ExtractAll(dir, delegate(int files, long bytes, string path)
                    {
                        job.FilesDone = files;
                        job.BytesDone = bytes;
                        // 每 1500 个文件记一行：日志本身不能成为瓶颈
                        if (files - lastReport >= 1500)
                        {
                            lastReport = files;
                            job.Append(files.ToString(CultureInfo.InvariantCulture) + "/"
                                + reader.FileCount.ToString(CultureInfo.InvariantCulture) + " " + path);
                        }
                    }, job.Cancel.Token);
                }

                if (job.Cancel.IsCancellationRequested) throw new OperationCanceledException();

                // 4) 快捷方式
                job.Phase = Loc.T("phaseShortcut");
                string exe = Path.Combine(dir, Ops.AppExeName);
                if (!File.Exists(exe)) throw new PayloadException("安装包内缺少主程序：" + Ops.AppExeName);

                Ops.DeleteShortcut(Ops.DesktopShortcutPath());
                Ops.DeleteShortcut(Ops.StartMenuShortcutPath());
                if (options.DesktopShortcut)
                {
                    Ops.CreateShortcut(Ops.DesktopShortcutPath(), exe, dir, Ops.FullName);
                    job.Append("desktop shortcut: " + Ops.DesktopShortcutPath());
                }
                if (options.StartMenuShortcut)
                {
                    Ops.CreateShortcut(Ops.StartMenuShortcutPath(), exe, dir, Ops.FullName);
                    job.Append("start menu shortcut: " + Ops.StartMenuShortcutPath());
                }

                // 5) 安装清单 + 卸载登记 + 开机自启
                job.Phase = Loc.T("phaseRegister");
                InstallManifest manifest = new InstallManifest();
                manifest.Version = BuildInfo.Version;
                manifest.DshVersion = BuildInfo.DshVersion;
                manifest.InstallDir = dir;
                manifest.AppExe = exe;
                manifest.InstalledAt = DateTime.Now.ToString("u", CultureInfo.InvariantCulture);
                manifest.DesktopShortcut = options.DesktopShortcut;
                manifest.StartMenuShortcut = options.StartMenuShortcut;
                manifest.SizeBytes = BuildInfo.PayloadBytes;
                manifest.Save();
                Ops.RegisterUninstall(manifest, options.IsMachineWide);
                Ops.SetAutoStart(options.AutoStart, exe);
                job.Append("registered uninstall entry");

                // 6) 收尾
                job.Phase = Loc.T("phaseFinish");
                job.FilesDone = job.TotalFiles;
                job.BytesDone = job.TotalBytes;
                log.Write("install finished");

                if (options.LaunchAfter)
                {
                    try
                    {
                        ProcessStartInfo start = new ProcessStartInfo();
                        start.FileName = exe;
                        start.WorkingDirectory = dir;
                        start.UseShellExecute = true;
                        Process.Start(start);
                        log.Write("launched app");
                    }
                    catch (Exception error)
                    {
                        job.Append("! 无法自动启动客户端：" + error.Message);
                    }
                }
                return true;
            }
            catch (OperationCanceledException)
            {
                job.Cancelled = true;
                log.Write("cancelled by user");
                CleanupPartial(dir, job, log);
                return false;
            }
            catch (Exception error)
            {
                Exception real = Unwrap(error);
                job.Error = real.Message;
                job.ErrorStep = job.Phase;
                log.Write("FAILED: " + real.GetType().Name + ": " + real.Message);
                return false;
            }
        }

        /// <summary>Parallel.For 会把手下的异常包成 AggregateException，这里剥到最内层。</summary>
        public static Exception Unwrap(Exception error)
        {
            AggregateException aggregate = error as AggregateException;
            if (aggregate == null) return error;
            foreach (Exception inner in aggregate.Flatten().InnerExceptions)
            {
                return inner;
            }
            return error;
        }

        private static void CleanupPartial(string dir, Job job, Ops.LogFile log)
        {
            try
            {
                if (Directory.Exists(dir) && Ops.GuardTargetDirectory(dir))
                {
                    Ops.DeleteTree(dir, job.Append);
                    log.Write("partial install removed");
                }
            }
            catch (Exception error)
            {
                log.Write("cleanup failed: " + error.Message);
            }
        }
    }

    /// <summary>安装向导窗口：选项 → 进度 → 完成 / 失败。</summary>
    internal sealed class SetupWindow : ShellForm
    {
        private enum Page
        {
            Options,
            Progress,
            Done,
            Failed
        }

        private readonly SetupOptions _options;
        private readonly Ops.LogFile _log;
        private Page _page = Page.Options;
        private Job _job;
        private DateTime _finishedAt;

        private PathWidget _path;
        private CheckWidget _desktop;
        private CheckWidget _startMenu;
        private CheckWidget _launch;
        private CheckWidget _login;
        private ButtonWidget _install;
        private ButtonWidget _cancel;
        private TextWidget _spaceHint;
        private TextWidget _runningHint;
        private ProgressWidget _progress;
        private TextWidget _phaseText;
        private TextWidget _statsText;
        private LogWidget _logView;
        private ButtonWidget _toggleLog;
        private ButtonWidget _retry;
        private ButtonWidget _closeOnFail;
        private ButtonWidget _open;
        private ButtonWidget _doneClose;
        private bool _logOpen;

        public SetupWindow(SetupOptions options, Ops.LogFile log)
            : base(900, 620)
        {
            _options = options;
            _log = log;
            BuildOptions();
        }

        // ------------------------------------------------------------ 选项页

        private void BuildOptions()
        {
            _page = Page.Options;
            Rectangle content = ContentRect;
            int left = content.Left;

            _path = new PathWidget();
            _path.Value = _options.InstallDir;
            _path.Bounds = new Rectangle(left, content.Top + S(104f), content.Width, S(38f));
            _path.BrowseClicked += delegate { BrowseForFolder(); };

            _spaceHint = new TextWidget();
            _spaceHint.Kind = TextWidget.Tone.Hint;
            _spaceHint.Bounds = new Rectangle(left, content.Top + S(148f), content.Width, S(18f));

            _desktop = MakeCheck(Loc.T("optDesktop"), content.Top + S(182f));
            _startMenu = MakeCheck(Loc.T("optStartMenu"), content.Top + S(214f));
            _launch = MakeCheck(Loc.T("optLaunch"), content.Top + S(246f));
            _login = MakeCheck(Loc.T("optLogin"), content.Top + S(278f));
            _desktop.Checked = _options.DesktopShortcut;
            _startMenu.Checked = _options.StartMenuShortcut;
            _launch.Checked = _options.LaunchAfter;
            _login.Checked = _options.AutoStart;

            _runningHint = new TextWidget();
            _runningHint.Kind = TextWidget.Tone.Warning;
            _runningHint.Wrap = true;
            _runningHint.Bounds = new Rectangle(left, content.Top + S(316f), content.Width, S(36f));

            int buttonY = content.Bottom - S(44f);

            _install = new ButtonWidget();
            _install.Text = Loc.T("install");
            _install.Kind = ButtonWidget.Style.Primary;
            _install.Bounds = new Rectangle(content.Right - S(132f), buttonY, S(132f), S(44f));
            _install.Clicked += delegate { BeginInstall(); };

            _cancel = new ButtonWidget();
            _cancel.Text = Loc.T("cancel");
            _cancel.Bounds = new Rectangle(content.Right - S(132f) - S(12f) - S(96f), buttonY, S(96f), S(44f));
            _cancel.Clicked += delegate { Close(); };

            RefreshOptionsState();

            List<Widget> widgets = new List<Widget>();
            widgets.Add(_path);
            widgets.Add(_spaceHint);
            widgets.Add(_desktop);
            widgets.Add(_startMenu);
            widgets.Add(_launch);
            widgets.Add(_login);
            widgets.Add(_runningHint);
            widgets.Add(_cancel);
            widgets.Add(_install);
            SetWidgets(widgets);
        }

        private CheckWidget MakeCheck(string label, int y)
        {
            CheckWidget check = new CheckWidget();
            check.Label = label;
            check.Bounds = new Rectangle(ContentRect.Left, y, ContentRect.Width, S(30f));
            check.Clicked += delegate { RefreshOptionsState(); };
            return check;
        }

        private void RefreshOptionsState()
        {
            if (_path == null) return;
            _options.InstallDir = SetupOptions.NormalizeDir(_path.Value);
            _path.Value = _options.InstallDir;
            _options.DesktopShortcut = _desktop.Checked;
            _options.StartMenuShortcut = _startMenu.Checked;
            _options.LaunchAfter = _launch.Checked;
            _options.AutoStart = _login.Checked;

            long free = Ops.FreeBytes(_options.InstallDir);
            long need = (long)(BuildInfo.PayloadBytes * 1.06d) + (64L << 20);
            if (free > 0 && free < need)
            {
                _spaceHint.Value = Loc.Format("spaceShort", Loc.Size(need - free));
                _spaceHint.Kind = TextWidget.Tone.Danger;
                _install.Enabled = false;
            }
            else
            {
                _spaceHint.Value = Loc.Format("spaceHint", Loc.Size(need), Loc.Size(BuildInfo.PayloadBytes));
                _spaceHint.Kind = TextWidget.Tone.Hint;
                _install.Enabled = true;
            }

            bool running = Ops.RunningInstancesFrom(_options.InstallDir).Count > 0;
            _runningHint.Value = running ? Loc.T("runningHint") : string.Empty;
        }

        private void BrowseForFolder()
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = Loc.T("pathLabel");
                dialog.ShowNewFolderButton = true;
                dialog.SelectedPath = _options.InstallDir;
                if (dialog.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dialog.SelectedPath))
                {
                    _path.Value = SetupOptions.NormalizeDir(dialog.SelectedPath);
                    RefreshOptionsState();
                    Invalidate();
                }
            }
        }

        // ------------------------------------------------------------ 安装

        private void BeginInstall()
        {
            if (!Ops.GuardTargetDirectory(_options.InstallDir))
            {
                MessageBox.Show(this, "目标目录不安全：" + _options.InstallDir, Ops.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            if (_options.NeedsElevation())
            {
                // 交给 Program 以提权实例重新启动，本窗口退出
                DialogResult = DialogResult.Retry;
                Close();
                return;
            }

            _job = new Job();
            _job.Cancel = new CancellationTokenSource();
            BuildProgress();

            Thread worker = new Thread(Worker);
            worker.IsBackground = true;
            worker.Start();
        }

        private void Worker()
        {
            bool ok = SetupRunner.Run(_options, _job, _log);
            _finishedAt = DateTime.UtcNow;
            try
            {
                if (ok) BeginInvoke(new Action(delegate { BuildDone(); Invalidate(); }));
                else BeginInvoke(new Action(delegate { BuildFailed(); Invalidate(); }));
            }
            catch
            {
                // 窗口已被用户关掉：安装结果已经写进日志
            }
        }

        // ------------------------------------------------------------ 进度页

        private void BuildProgress()
        {
            _page = Page.Progress;
            Rectangle content = ContentRect;

            _phaseText = new TextWidget();
            _phaseText.Kind = TextWidget.Tone.Title;
            _phaseText.Value = Loc.T("phasePrepare");
            _phaseText.Bounds = new Rectangle(content.Left, content.Top, content.Width, S(38f));

            _progress = new ProgressWidget();
            _progress.Indeterminate = true;
            _progress.Bounds = new Rectangle(content.Left, content.Top + S(74f), content.Width, S(10f));

            _statsText = new TextWidget();
            _statsText.Kind = TextWidget.Tone.Hint;
            _statsText.Bounds = new Rectangle(content.Left, content.Top + S(96f), content.Width, S(20f));

            _logView = new LogWidget();
            _logView.Visible = false;
            _logView.Bounds = new Rectangle(content.Left, content.Top + S(132f), content.Width, content.Height - S(132f) - S(56f));

            _toggleLog = new ButtonWidget();
            _toggleLog.Text = Loc.T("details");
            _toggleLog.Bounds = new Rectangle(content.Left, content.Bottom - S(44f), S(120f), S(40f));
            _toggleLog.Clicked += delegate
            {
                _logOpen = !_logOpen;
                _logView.Visible = _logOpen;
                if (_logOpen && _job != null)
                {
                    _logView.Clear();
                    foreach (string line in _job.SnapshotLog()) _logView.Append(line);
                }
                Invalidate();
            };

            _cancel = new ButtonWidget();
            _cancel.Text = Loc.T("cancel");
            _cancel.Bounds = new Rectangle(content.Right - S(96f), content.Bottom - S(44f), S(96f), S(40f));
            _cancel.Clicked += delegate
            {
                if (_job != null && _job.Cancel != null && !_job.Cancel.IsCancellationRequested)
                {
                    _job.Cancel.Cancel();
                    _cancel.Text = Loc.T("cancelPending");
                    _cancel.Enabled = false;
                    _job.Append("! 用户请求取消安装");
                }
            };

            List<Widget> widgets = new List<Widget>();
            widgets.Add(_phaseText);
            widgets.Add(_progress);
            widgets.Add(_statsText);
            widgets.Add(_logView);
            widgets.Add(_toggleLog);
            widgets.Add(_cancel);
            SetWidgets(widgets);
        }

        // ------------------------------------------------------------ 完成 / 失败页

        private void BuildDone()
        {
            _page = Page.Done;
            Rectangle content = ContentRect;
            int buttonY = content.Bottom - S(44f);

            _open = new ButtonWidget();
            _open.Text = Loc.T("open");
            _open.Kind = ButtonWidget.Style.Primary;
            _open.Bounds = new Rectangle(content.Right - S(140f), buttonY, S(140f), S(44f));
            _open.Clicked += delegate
            {
                try
                {
                    ProcessStartInfo start = new ProcessStartInfo();
                    start.FileName = Path.Combine(_options.InstallDir, Ops.AppExeName);
                    start.WorkingDirectory = _options.InstallDir;
                    start.UseShellExecute = true;
                    Process.Start(start);
                }
                catch (Exception error)
                {
                    MessageBox.Show(this, error.Message, Ops.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                Close();
            };

            _doneClose = new ButtonWidget();
            _doneClose.Text = Loc.T("close");
            _doneClose.Bounds = new Rectangle(content.Right - S(140f) - S(12f) - S(96f), buttonY, S(96f), S(44f));
            _doneClose.Clicked += delegate { Close(); };

            List<Widget> widgets = new List<Widget>();
            widgets.Add(_doneClose);
            widgets.Add(_open);
            SetWidgets(widgets);
        }

        private void BuildFailed()
        {
            _page = Page.Failed;
            Rectangle content = ContentRect;
            int buttonY = content.Bottom - S(44f);

            _retry = new ButtonWidget();
            _retry.Text = Loc.T("retry");
            _retry.Kind = ButtonWidget.Style.Primary;
            _retry.Bounds = new Rectangle(content.Right - S(120f), buttonY, S(120f), S(44f));
            _retry.Clicked += delegate { BuildOptions(); };

            _closeOnFail = new ButtonWidget();
            _closeOnFail.Text = Loc.T("close");
            _closeOnFail.Bounds = new Rectangle(content.Right - S(120f) - S(12f) - S(96f), buttonY, S(96f), S(44f));
            _closeOnFail.Clicked += delegate { Close(); };

            List<Widget> widgets = new List<Widget>();
            widgets.Add(_retry);
            widgets.Add(_closeOnFail);
            SetWidgets(widgets);
        }

        // ------------------------------------------------------------ 绘制

        protected override void DrawContent(Graphics g)
        {
            if (_page == Page.Options) DrawOptions(g);
            else if (_page == Page.Progress) DrawProgress(g);
            else if (_page == Page.Done) DrawDone(g);
            else DrawFailed(g);
        }

        private void DrawOptions(Graphics g)
        {
            Rectangle content = ContentRect;
            using (Font title = Theme.Ui(19f, FontStyle.Bold))
            using (Font subtitle = Theme.Ui(9.5f, FontStyle.Regular))
            using (Font label = Theme.Ui(8.5f, FontStyle.Bold))
            using (StringFormat left = Theme.Left())
            using (StringFormat wrapped = Theme.Wrapped())
            {
                Theme.Label(g, Loc.T("setupTitle"), title, Theme.Text, new Rectangle(content.Left, content.Top, content.Width, S(30f)), left);
                Theme.Label(g, Loc.T("setupSubtitle"), subtitle, Theme.TextDim, new Rectangle(content.Left, content.Top + S(36f), content.Width, S(40f)), wrapped);
                Theme.Label(g, Loc.T("pathLabel"), label, Theme.TextMute, new Rectangle(content.Left, content.Top + S(84f), content.Width, S(16f)), left);
            }

            using (Pen pen = new Pen(Theme.Border, 1f))
            {
                g.DrawLine(pen, content.Left, _login.Bounds.Bottom + S(10f), content.Right, _login.Bounds.Bottom + S(10f));
            }
        }

        private void DrawProgress(Graphics g)
        {
            Rectangle content = ContentRect;
            if (_job == null) return;

            double ratio = 0d;
            if (_job.TotalBytes > 0) ratio = (double)_job.BytesDone / _job.TotalBytes;
            if (_job.TotalFiles > 0 && _job.FilesDone >= _job.TotalFiles) ratio = Math.Max(ratio, 0.99d);

            _phaseText.Value = string.IsNullOrEmpty(_job.Phase) ? Loc.T("phasePrepare") : _job.Phase;
            _progress.Indeterminate = ratio <= 0.001d;
            _progress.Value = (float)Math.Max(0d, Math.Min(1d, ratio));

            TimeSpan elapsed = DateTime.UtcNow - _job.StartedAt;
            double bytesPerSecond = elapsed.TotalSeconds > 0.3d ? _job.BytesDone / elapsed.TotalSeconds : 0d;

            List<string> parts = new List<string>();
            if (_job.TotalFiles > 0)
            {
                parts.Add(Loc.Format("filesOf",
                    _job.FilesDone.ToString(CultureInfo.InvariantCulture),
                    _job.TotalFiles.ToString(CultureInfo.InvariantCulture)));
            }
            if (bytesPerSecond > 0)
            {
                parts.Add(Loc.Format("speed", Loc.Size((long)bytesPerSecond)));
                if (ratio > 0.02d && ratio < 0.999d)
                {
                    double remainingSeconds = elapsed.TotalSeconds * (1d - ratio) / ratio;
                    if (remainingSeconds > 0d && remainingSeconds < 3600d)
                    {
                        parts.Add(Loc.Format("remaining", Loc.Duration(TimeSpan.FromSeconds(remainingSeconds))));
                    }
                }
            }
            parts.Add(Loc.Format("elapsed", Loc.Duration(elapsed)));
            _statsText.Value = string.Join("  ·  ", parts.ToArray());

            using (Font note = Theme.Ui(9f, FontStyle.Regular))
            using (StringFormat wrapped = Theme.Wrapped())
            {
                Theme.Label(g, _job.Detail, note, Theme.TextDim,
                    new Rectangle(content.Left, content.Top + S(44f), content.Width, S(24f)), wrapped);
            }

            if (_logOpen)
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
                Theme.Label(g, Loc.T("doneTitle"), title, Theme.Text,
                    new Rectangle(textLeft, content.Top + S(4f), content.Width - iconSize, S(32f)), left);
                Theme.Label(g, Loc.T("doneBody"), body, Theme.TextDim,
                    new Rectangle(textLeft, content.Top + S(40f), content.Width - iconSize, S(40f)), wrapped);

                Rectangle pathRect = new Rectangle(content.Left, content.Top + S(108f), content.Width, S(36f));
                Theme.FillRound(g, pathRect, S(8f), Theme.CardBgAlt);
                Theme.StrokeRound(g, pathRect, S(8f), Theme.Border, 1f);
                Theme.Label(g, _options.InstallDir, mono, Theme.Text,
                    new Rectangle(pathRect.X + S(12f), pathRect.Y, pathRect.Width - S(24f), pathRect.Height), left);

                TimeSpan took = _job == null ? TimeSpan.Zero : _finishedAt - _job.StartedAt;
                string stats = Loc.Format("doneTook", Loc.Duration(took), Loc.Size(BuildInfo.PayloadBytes));
                Theme.Label(g, stats, body, Theme.TextMute,
                    new Rectangle(content.Left, content.Top + S(156f), content.Width, S(22f)), left);
                Theme.Label(g, Loc.T("doneLaunchHint"), body, Theme.TextMute,
                    new Rectangle(content.Left, content.Top + S(182f), content.Width, S(40f)), wrapped);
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

            bool cancelled = _job != null && _job.Cancelled;
            using (Font title = Theme.Ui(19f, FontStyle.Bold))
            using (Font body = Theme.Ui(9.5f, FontStyle.Regular))
            using (Font mono = Theme.Mono(8.5f, FontStyle.Regular))
            using (StringFormat left = Theme.Left())
            using (StringFormat wrapped = Theme.Wrapped())
            {
                int textLeft = icon.Right + S(18f);
                string titleText = cancelled ? Loc.T("cancel") : Loc.T("errorTitle");
                Theme.Label(g, titleText, title, cancelled ? Theme.Text : Theme.Danger,
                    new Rectangle(textLeft, content.Top + S(4f), content.Width - iconSize, S(32f)), left);
                Theme.Label(g, Loc.T("errorBody"), body, Theme.TextDim,
                    new Rectangle(textLeft, content.Top + S(40f), content.Width - iconSize, S(40f)), wrapped);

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

        // ------------------------------------------------------------ 生命周期

        protected override void OnClock()
        {
            if (_page == Page.Progress)
            {
                _progress.Tick();
                Invalidate();
                return;
            }

            if (_page == Page.Options && _runningHint != null)
            {
                bool running = Ops.RunningInstancesFrom(_options.InstallDir).Count > 0;
                bool shown = _runningHint.Value.Length > 0;
                if (running != shown)
                {
                    RefreshOptionsState();
                    Invalidate();
                }
            }
        }

        protected override void RequestClose()
        {
            if (_page == Page.Progress && _job != null && _job.Cancel != null && !_job.Cancel.IsCancellationRequested)
            {
                _job.Cancel.Cancel();
                _cancel.Text = Loc.T("cancelPending");
                _cancel.Enabled = false;
                _job.Append("! 用户请求取消安装");
                return;
            }
            Close();
        }
    }
}
#endif
