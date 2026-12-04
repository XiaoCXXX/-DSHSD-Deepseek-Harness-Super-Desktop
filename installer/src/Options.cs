using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

namespace Dshsd.Setup
{
    /// <summary>安装参数（命令行解析结果 + 默认值）。</summary>
    internal sealed class SetupOptions
    {
        public string InstallDir;
        public bool DesktopShortcut = true;
        public bool StartMenuShortcut = true;
        public bool LaunchAfter = true;
        public bool AutoStart;
        public bool Silent;
        public bool Elevated;
        public string LogPath;

        public static SetupOptions Parse(string[] args)
        {
            SetupOptions options = new SetupOptions();
            options.InstallDir = Ops.DefaultInstallDir();

            foreach (string raw in args)
            {
                string arg = raw.Trim();
                if (arg.Length == 0) continue;
                string upper = arg.ToUpperInvariant();

                if (upper == "/S" || upper == "/SILENT" || upper == "-S" || upper == "--SILENT") options.Silent = true;
                else if (upper == "/NODESKTOP") options.DesktopShortcut = false;
                else if (upper == "/NOSTARTMENU") options.StartMenuShortcut = false;
                else if (upper == "/NOLAUNCH") options.LaunchAfter = false;
                else if (upper == "/AUTOSTART") options.AutoStart = true;
                else if (upper == "/NOAUTOSTART") options.AutoStart = false;
                else if (upper == "/ELEVATED") options.Elevated = true;
                else if (upper.StartsWith("/LOG=", StringComparison.Ordinal)) options.LogPath = arg.Substring(5).Trim('"');
                else if (upper.StartsWith("/D=", StringComparison.Ordinal)) options.InstallDir = arg.Substring(3).Trim('"');
                else if (upper.StartsWith("/DIR=", StringComparison.Ordinal)) options.InstallDir = arg.Substring(5).Trim('"');
            }

            options.InstallDir = NormalizeDir(options.InstallDir);
            return options;
        }

        /// <summary>把用户输入的目录规范化：展开环境变量、取绝对路径、去掉尾部分隔符。</summary>
        public static string NormalizeDir(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return Ops.DefaultInstallDir();
            string full;
            try
            {
                full = Path.GetFullPath(Environment.ExpandEnvironmentVariables(dir));
            }
            catch
            {
                full = Ops.DefaultInstallDir();
            }
            full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (full.Length == 0) full = Ops.DefaultInstallDir();
            return full;
        }

        /// <summary>安装到受保护位置时需要提权；默认的 %LOCALAPPDATA%\Programs 不需要。</summary>
        public bool NeedsElevation()
        {
            if (Ops.IsElevated) return false;
            return !Ops.CanWriteInto(InstallDir);
        }

        public bool IsMachineWide
        {
            get { return Ops.IsElevated; }
        }
    }

    /// <summary>卸载参数。</summary>
    internal sealed class UninstallOptions
    {
        public string InstallDir;
        public bool Silent;
        public bool FromTemp;
        public bool KeepUserData = true;
        public string LogPath;

        public static UninstallOptions Parse(string[] args)
        {
            UninstallOptions options = new UninstallOptions();
            foreach (string raw in args)
            {
                string arg = raw.Trim();
                if (arg.Length == 0) continue;
                string upper = arg.ToUpperInvariant();
                if (upper == "/S" || upper == "/SILENT" || upper == "--SILENT") options.Silent = true;
                else if (upper == "/FROMTEMP") options.FromTemp = true;
                else if (upper == "/KEEPDATA") options.KeepUserData = true;
                else if (upper == "/PURGEDATA") options.KeepUserData = false;
                else if (upper.StartsWith("/LOG=", StringComparison.Ordinal)) options.LogPath = arg.Substring(5).Trim('"');
                else if (upper.StartsWith("/D=", StringComparison.Ordinal)) options.InstallDir = arg.Substring(3).Trim('"');
            }
            if (string.IsNullOrEmpty(options.InstallDir))
            {
                // 没显式给目录时用自身所在目录：卸载程序就装在安装目录里
                try
                {
                    options.InstallDir = Path.GetDirectoryName(System.Windows.Forms.Application.ExecutablePath);
                }
                catch
                {
                    options.InstallDir = Ops.DefaultInstallDir();
                }
            }
            options.InstallDir = SetupOptions.NormalizeDir(options.InstallDir);
            return options;
        }
    }

    /// <summary>
    /// 安装/卸载进度的共享状态。
    ///
    /// 工作线程只写、界面线程按帧读，因此所有跨线程字段都用 Interlocked / volatile，
    /// 不需要在 UI 线程上做任何锁，也不会因为频繁 Invoke 拖慢解压。
    /// </summary>
    internal sealed class Job
    {
        private readonly object _gate = new object();
        private readonly List<string> _log = new List<string>();
        private long _bytes;
        private int _files;

        public volatile string Phase = string.Empty;
        public volatile string Detail = string.Empty;
        public volatile string Error = string.Empty;
        public volatile string ErrorStep = string.Empty;
        public volatile bool Cancelled;
        public DateTime StartedAt = DateTime.UtcNow;
        public int TotalFiles;
        public long TotalBytes;
        public CancellationTokenSource Cancel;

        public long BytesDone
        {
            get { return Interlocked.Read(ref _bytes); }
            set { Interlocked.Exchange(ref _bytes, value); }
        }

        public int FilesDone
        {
            get { return Interlocked.CompareExchange(ref _files, 0, 0); }
            set { Interlocked.Exchange(ref _files, value); }
        }

        public void Append(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            lock (_gate)
            {
                _log.Add(line);
                if (_log.Count > 800) _log.RemoveRange(0, _log.Count - 800);
            }
        }

        public string[] SnapshotLog()
        {
            lock (_gate)
            {
                return _log.ToArray();
            }
        }
    }
}
