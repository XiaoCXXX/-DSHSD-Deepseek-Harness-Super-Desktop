using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace Dshsd.Setup
{
    /// <summary>
    /// 安装/卸载程序入口。
    ///
    /// 同一棵源码树编译出两个可执行文件：
    ///   - SETUP        : DSHSD-Setup-&lt;version&gt;.exe，尾部追加了载荷，负责安装
    ///   - UNINSTALLER  : uninstall.exe，随安装包落盘，负责卸载
    ///
    /// 启动顺序有个硬性要求：**先把「要不要交给子进程做」判断完，再拿单实例锁**。
    /// 提权重启与卸载搬迁都要等子进程结束，如果父进程握着锁，子进程一进来就被
    /// 判定为「已有实例」直接退出（返回 0），表现为「什么都没干却报成功」。
    /// </summary>
    internal static class Program
    {
        private const string MutexName = "Local\\DSHSD-Installer";

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool MoveFileEx(string existingFileName, string newFileName, int flags);

        private const int MoveFileDelayUntilReboot = 0x4;
        private const int ErrorCancelled = 1223;

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
            }
            catch
            {
                // 视觉样式初始化失败不影响自绘界面
            }

            try
            {
#if SETUP
                return RunSetupEntry(args);
#else
                return RunUninstallEntry(args);
#endif
            }
            catch (Exception error)
            {
                Ops.LogFile log = new Ops.LogFile(null);
                log.Write("fatal: " + error);
                try
                {
                    MessageBox.Show(error.Message, Ops.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                catch
                {
                    // 无桌面会话：退出码已经说明结果
                }
                return 1;
            }
        }

        /// <summary>只有真正动手的那一个实例才持有单实例锁。</summary>
        private static bool TryOwnInstance()
        {
            bool createdNew;
            Mutex gate = new Mutex(true, MutexName, out createdNew);
            if (!createdNew)
            {
                gate.Dispose();
                return false;
            }
            // 把锁挂在进程生命周期上：退出时自动释放，不需要手工 Dispose
            GC.KeepAlive(gate);
            return true;
        }

#if SETUP
        private static int RunSetupEntry(string[] args)
        {
            SetupOptions options = SetupOptions.Parse(args);
            Ops.LogFile log = new Ops.LogFile(options.LogPath);
            log.Write("setup " + BuildInfo.Version + " pid=" + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture));
            log.Write("args: " + string.Join(" ", args));
            log.Write("install target: " + options.InstallDir);

            // 危险目录优先拒绝：这一步必须早于提权，否则「被拒绝的目标」会先弹一个 UAC
            if (!Ops.GuardTargetDirectory(options.InstallDir))
            {
                string message = "目标目录看起来不是安装目录，已拒绝写入：" + options.InstallDir;
                log.Write("refused: " + options.InstallDir);
                if (!options.Silent)
                {
                    MessageBox.Show(message, Ops.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                return 1;
            }

            // 受保护位置需要管理员权限：以提权实例重新启动自己（载荷就在同一个 exe 里）
            if (options.NeedsElevation())
            {
                log.Write("elevation required for " + options.InstallDir);
                return RelaunchElevated(args, log, options.Silent);
            }

            if (!TryOwnInstance())
            {
                log.Write("another instance is already running, exit");
                return 0;
            }

            if (options.Silent)
            {
                Job job = new Job();
                job.Cancel = new CancellationTokenSource();
                bool ok = SetupRunner.Run(options, job, log);
                log.Write("silent setup exit=" + (ok ? "0" : "1"));
                return ok ? 0 : 1;
            }

            try
            {
                using (SetupWindow window = new SetupWindow(options, log))
                {
                    DialogResult result = window.ShowDialog();
                    // Retry = 目标目录需要提权，交给提权实例继续
                    if (result == DialogResult.Retry) return RelaunchElevated(args, log, false);
                }
            }
            catch (Exception error)
            {
                log.Write("UI crashed: " + error);
                Fail(log, error);
                return 1;
            }
            return 0;
        }
#endif

#if UNINSTALLER
        private static int RunUninstallEntry(string[] args)
        {
            UninstallOptions options = UninstallOptions.Parse(args);
            Ops.LogFile log = new Ops.LogFile(options.LogPath);
            log.Write("uninstall pid=" + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture));
            log.Write("install dir: " + options.InstallDir);

            if (!options.FromTemp)
            {
                // 卸载程序自己就在要删除的目录里：先搬到临时目录再跑，
                // 否则「删除目录」这一步永远会失败在自己身上。
                return RelocateAndRelaunch(options, log);
            }

            if (!TryOwnInstance())
            {
                log.Write("another instance is already running, exit");
                return 0;
            }

            if (options.Silent)
            {
                Job job = new Job();
                job.Cancel = new CancellationTokenSource();
                bool ok = UninstallRunner.Run(options, job, log);
                log.Write("silent uninstall exit=" + (ok ? "0" : "1"));
                ScheduleSelfDelete(log);
                return ok ? 0 : 1;
            }

            try
            {
                using (UninstallWindow window = new UninstallWindow(options, log))
                {
                    window.ShowDialog();
                }
            }
            catch (Exception error)
            {
                log.Write("UI crashed: " + error);
                Fail(log, error);
                return 1;
            }
            ScheduleSelfDelete(log);
            return 0;
        }

        /// <summary>把自身复制到临时目录并重启一个实例；静默模式等它结束并转交退出码。</summary>
        private static int RelocateAndRelaunch(UninstallOptions options, Ops.LogFile log)
        {
            try
            {
                string temp = Path.Combine(Path.GetTempPath(), "dshsd-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
                File.Copy(Application.ExecutablePath, temp, true);

                List<string> forwarded = new List<string>();
                forwarded.Add("/FROMTEMP");
                forwarded.Add("/D=\"" + options.InstallDir + "\"");
                if (options.Silent) forwarded.Add("/S");
                forwarded.Add(options.KeepUserData ? "/KEEPDATA" : "/PURGEDATA");
                if (!string.IsNullOrEmpty(options.LogPath)) forwarded.Add("/LOG=\"" + options.LogPath + "\"");

                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = temp;
                start.Arguments = string.Join(" ", forwarded.ToArray());
                start.UseShellExecute = false;
                start.WorkingDirectory = Path.GetTempPath();
                Process child = Process.Start(start);
                log.Write("relocated to " + temp + " pid=" + child.Id.ToString(CultureInfo.InvariantCulture));

                // 刻意**不等待**子进程：
                // 本进程的镜像就是「即将被删除的目录里的 uninstall.exe」，子进程删掉它之后，
                // 父进程再退出时操作系统会给出 -1 之类的伪失败码，调用方会误判为卸载失败。
                // 所以这里只负责把活交出去并返回 0；需要确认结果的自动化请轮询
                // 「安装目录是否消失 / 卸载登记是否被移除」（installer/verify.js 就是这么做的）。
                log.Write("handed off; returning without waiting");
                return 0;
            }
            catch (Exception error)
            {
                log.Write("relocate failed: " + error.Message);
                Fail(log, error);
                return 1;
            }
        }

        /// <summary>临时副本无法自己删除自己：安排到下次重启时清理。</summary>
        private static void ScheduleSelfDelete(Ops.LogFile log)
        {
            try
            {
                if (MoveFileEx(Application.ExecutablePath, null, MoveFileDelayUntilReboot)) return;
            }
            catch
            {
                // 落到下面的日志即可
            }
            log.Write("could not schedule self-delete for " + Application.ExecutablePath);
        }
#endif

        /// <summary>提权重启：UAC 被拒绝时明确返回“已取消”，不伪装成失败。</summary>
        private static int RelaunchElevated(string[] args, Ops.LogFile log, bool silent)
        {
            try
            {
                List<string> forwarded = new List<string>();
                bool flagged = false;
                foreach (string arg in args)
                {
                    forwarded.Add(arg);
                    if (string.Equals(arg.Trim(), "/ELEVATED", StringComparison.OrdinalIgnoreCase)) flagged = true;
                }
                if (!flagged) forwarded.Add("/ELEVATED");

                ProcessStartInfo start = new ProcessStartInfo();
                start.FileName = Application.ExecutablePath;
                start.Arguments = string.Join(" ", forwarded.ToArray());
                start.UseShellExecute = true;
                start.Verb = "runas";
                start.WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath);

                Process child = Process.Start(start);
                if (child == null) return 2;
                child.WaitForExit();
                log.Write("elevated child exit=" + child.ExitCode.ToString(CultureInfo.InvariantCulture));
                return child.ExitCode;
            }
            catch (Win32Exception error)
            {
                log.Write("elevation cancelled: " + error.NativeErrorCode.ToString(CultureInfo.InvariantCulture));
                if (error.NativeErrorCode == ErrorCancelled && !silent)
                {
                    try
                    {
                        MessageBox.Show(
                            "安装到该位置需要管理员权限，操作已取消。\n\n"
                            + "可以选择默认的「仅当前用户」位置重新安装，或以管理员身份重新运行安装包。",
                            Ops.ProductName,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                    }
                    catch
                    {
                        // 无桌面会话时跳过对话框
                    }
                }
                return 2;
            }
            catch (Exception error)
            {
                log.Write("elevation failed: " + error.Message);
                return 1;
            }
        }

        private static void Fail(Ops.LogFile log, Exception error)
        {
            log.Write(error.ToString());
            try
            {
                MessageBox.Show(
                    error.Message + "\n\n详细日志：" + (string.IsNullOrEmpty(log.Path_) ? "(未启用，可用 /LOG=<路径> 重新运行)" : log.Path_),
                    Ops.ProductName,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            catch
            {
                // 无桌面会话时不做任何事，退出码已经说明结果
            }
        }
    }
}
