using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;

namespace Dshsd.Setup
{
    /// <summary>安装清单：卸载时需要知道装了什么、装了哪里、建了哪些快捷方式。</summary>
    internal sealed class InstallManifest
    {
        public string Product = "DSHSD";
        public string Version = string.Empty;
        public string DshVersion = string.Empty;
        public string InstallDir = string.Empty;
        public string InstalledAt = string.Empty;
        public bool DesktopShortcut = true;
        public bool StartMenuShortcut = true;
        public long SizeBytes;
        public string AppExe = string.Empty;

        public string UninstallExe
        {
            get { return Path.Combine(InstallDir, "uninstall.exe"); }
        }

        public static string FileName
        {
            get { return "installer.txt"; }
        }

        public string Path_
        {
            get { return Path.Combine(InstallDir, FileName); }
        }

        public void Save()
        {
            StringBuilder builder = new StringBuilder();
            builder.AppendLine("# DSHSD 安装清单（卸载程序读取，请勿手工编辑）");
            builder.AppendLine("product=" + Product);
            builder.AppendLine("version=" + Version);
            builder.AppendLine("dsh=" + DshVersion);
            builder.AppendLine("installDir=" + InstallDir);
            builder.AppendLine("appExe=" + AppExe);
            builder.AppendLine("installedAt=" + InstalledAt);
            builder.AppendLine("desktopShortcut=" + (DesktopShortcut ? "1" : "0"));
            builder.AppendLine("startMenuShortcut=" + (StartMenuShortcut ? "1" : "0"));
            builder.AppendLine("sizeBytes=" + SizeBytes.ToString(CultureInfo.InvariantCulture));
            File.WriteAllText(Path_, builder.ToString(), Encoding.UTF8);
        }

        public static InstallManifest Load(string installDir)
        {
            string file = Path.Combine(installDir, FileName);
            InstallManifest manifest = new InstallManifest();
            manifest.InstallDir = installDir;
            if (!File.Exists(file)) return manifest;

            foreach (string raw in File.ReadAllLines(file, Encoding.UTF8))
            {
                string line = raw.Trim();
                if (line.Length == 0 || line[0] == '#') continue;
                int split = line.IndexOf('=');
                if (split <= 0) continue;
                string key = line.Substring(0, split).Trim();
                string value = line.Substring(split + 1).Trim();
                switch (key)
                {
                    case "product": manifest.Product = value; break;
                    case "version": manifest.Version = value; break;
                    case "dsh": manifest.DshVersion = value; break;
                    case "installDir": manifest.InstallDir = value; break;
                    case "appExe": manifest.AppExe = value; break;
                    case "installedAt": manifest.InstalledAt = value; break;
                    case "desktopShortcut": manifest.DesktopShortcut = value == "1"; break;
                    case "startMenuShortcut": manifest.StartMenuShortcut = value == "1"; break;
                    case "sizeBytes":
                        long size;
                        if (long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out size)) manifest.SizeBytes = size;
                        break;
                }
            }
            if (string.IsNullOrEmpty(manifest.AppExe)) manifest.AppExe = Path.Combine(installDir, Ops.AppExeName);
            return manifest;
        }
    }

    /// <summary>安装/卸载期间对操作系统做的全部写操作都集中在这里，便于审查与复用。</summary>
    internal static class Ops
    {
        public const string ProductName = "DSHSD";
        public const string FullName = "DSH Desktop Client";
        public const string AppExeName = "DSH Desktop Client.exe";
        public const string UninstallKeyName = "DSHSD";
        public const string LoginValueName = "electron.app.DSH Desktop Client";
        public const string Publisher = "XiaoCXXX";
        public const string ProjectUrl = "https://github.com/XiaoCXXX/-DSHSD-Deepseek-Harness-Super-Desktop";

        public static bool IsElevated
        {
            get
            {
                try
                {
                    using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
                    {
                        WindowsPrincipal principal = new WindowsPrincipal(identity);
                        return principal.IsInRole(WindowsBuiltInRole.Administrator);
                    }
                }
                catch
                {
                    return false;
                }
            }
        }

        /// <summary>默认按用户安装：不触发 UAC，装的也只是一份便携运行时。</summary>
        public static string DefaultInstallDir()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(local, "Programs", ProductName);
        }

        /// <summary>Electron 的 userData 目录（会话、设置、凭据都在这里）。</summary>
        public static string AppDataDir()
        {
            string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            return Path.Combine(roaming, "dsh-desktop-client");
        }

        public static string DesktopShortcutPath()
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            return Path.Combine(desktop, ProductName + ".lnk");
        }

        public static string StartMenuShortcutPath()
        {
            string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            return Path.Combine(programs, ProductName + ".lnk");
        }

        public static long FreeBytes(string directory)
        {
            try
            {
                string root = Path.GetPathRoot(Path.GetFullPath(directory));
                if (string.IsNullOrEmpty(root)) return 0;
                DriveInfo drive = new DriveInfo(root);
                return drive.AvailableFreeSpace;
            }
            catch
            {
                return 0;
            }
        }

        /// <summary>逐级找到第一个不存在的祖先，试建再删，用于判断目录是否可写（不触发 UAC）。</summary>
        public static bool CanWriteInto(string directory)
        {
            try
            {
                string probe = Path.Combine(directory, ".dshsd-write-probe");
                Directory.CreateDirectory(directory);
                File.WriteAllText(probe, "probe");
                File.Delete(probe);
                return true;
            }
            catch
            {
                return false;
            }
        }

        /// <summary>
        /// 拒绝把「明显不是安装目录」的路径当目标：盘符根、系统目录、用户主目录本身。
        /// 安装第一步会递归删除目标目录，这道闸门是最后一道保险（卸载同样走它）。
        /// </summary>
        public static bool GuardTargetDirectory(string dir)
        {
            try
            {
                string full = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar);
                if (full.Length < 4) return false;

                string root = Path.GetPathRoot(full);
                if (root != null && string.Equals(full, root.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) return false;

                string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
                if (!string.IsNullOrEmpty(windows) && full.StartsWith(windows, StringComparison.OrdinalIgnoreCase)) return false;

                string system = Environment.GetFolderPath(Environment.SpecialFolder.System);
                if (!string.IsNullOrEmpty(system) && full.StartsWith(system, StringComparison.OrdinalIgnoreCase)) return false;

                string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                if (!string.IsNullOrEmpty(profile) && string.Equals(full, profile.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) return false;

                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                if (!string.IsNullOrEmpty(desktop) && string.Equals(full, desktop.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase)) return false;

                return true;
            }
            catch
            {
                return false;
            }
        }

        /// <summary>
        /// 关掉「从指定目录启动」的客户端进程。
        ///
        /// 只按可执行文件所在目录匹配：绝不会误杀用户从别处（例如便携目录）运行的副本，
        /// 也不会因为同名进程属于别人而误伤。
        /// </summary>
        public static List<string> RunningInstancesFrom(string installDir)
        {
            List<string> found = new List<string>();
            string prefix = Path.GetFullPath(installDir);
            if (!prefix.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal))
            {
                prefix += Path.DirectorySeparatorChar;
            }

            Process[] processes;
            try
            {
                processes = Process.GetProcesses();
            }
            catch
            {
                return found;
            }

            foreach (Process process in processes)
            {
                try
                {
                    string path = process.MainModule.FileName;
                    if (path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    {
                        found.Add(process.Id.ToString(CultureInfo.InvariantCulture) + " " + Path.GetFileName(path));
                    }
                }
                catch
                {
                    // 跨会话/系统进程读不到 MainModule，直接跳过
                }
                finally
                {
                    process.Dispose();
                }
            }
            return found;
        }

        /// <summary>结束指定目录下运行中的客户端（先温和请求，再强制）。</summary>
        public static void StopInstancesFrom(string installDir, Action<string> log)
        {
            string prefix = Path.GetFullPath(installDir);
            if (!prefix.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal))
            {
                prefix += Path.DirectorySeparatorChar;
            }

            List<Process> victims = new List<Process>();
            try
            {
                foreach (Process process in Process.GetProcesses())
                {
                    bool match = false;
                    try
                    {
                        string path = process.MainModule.FileName;
                        match = path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
                    }
                    catch
                    {
                        match = false;
                    }

                    if (match) victims.Add(process);
                    else process.Dispose();
                }
            }
            catch
            {
                return;
            }

            foreach (Process process in victims)
            {
                try
                {
                    if (log != null) log("! 关闭正在运行的进程 PID " + process.Id.ToString(CultureInfo.InvariantCulture));
                    bool closed = process.CloseMainWindow();
                    if (!closed || !process.WaitForExit(4000))
                    {
                        process.Kill();
                        process.WaitForExit(4000);
                    }
                }
                catch
                {
                    // 已经退出或无权操作：后面的删除步骤会给出更准确的失败信息
                }
                finally
                {
                    process.Dispose();
                }
            }
        }

        /// <summary>递归删除目录并回调整体进度；被占用的文件会跳过并计入失败数。</summary>
        public static int DeleteTree(string directory, Action<string> log)
        {
            if (!Directory.Exists(directory)) return 0;
            int failures = 0;

            string[] files;
            try
            {
                files = Directory.GetFiles(directory, "*", SearchOption.AllDirectories);
            }
            catch
            {
                files = new string[0];
            }

            foreach (string file in files)
            {
                try
                {
                    File.SetAttributes(file, FileAttributes.Normal);
                    File.Delete(file);
                }
                catch
                {
                    failures += 1;
                }
            }

            // 由深到浅删目录，避免父目录先没了子目录删不掉
            List<string> dirs = new List<string>();
            try
            {
                dirs.AddRange(Directory.GetDirectories(directory, "*", SearchOption.AllDirectories));
            }
            catch
            {
                // 忽略：下面统一尝试
            }
            dirs.Sort(delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
            dirs.Add(directory);

            foreach (string dir in dirs)
            {
                try
                {
                    Directory.Delete(dir, false);
                }
                catch
                {
                    if (!string.Equals(dir, directory, StringComparison.OrdinalIgnoreCase)) failures += 1;
                }
            }

            if (log != null && failures > 0)
            {
                log("! 有 " + failures.ToString(CultureInfo.InvariantCulture) + " 个文件/目录未能删除（可能仍被占用）");
            }
            return failures;
        }

        // ------------------------------------------------------------ 快捷方式

        [ComImport]
        [Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLinkCom
        {
        }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("000214F9-0000-0000-C000-000000000046")]
        private interface IShellLinkW
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int maxPath, IntPtr findData, uint flags);
            void GetIDList(out IntPtr pidl);
            void SetIDList(IntPtr pidl);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int maxName);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int maxPath);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int maxPath);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
            void GetHotkey(out short hotkey);
            void SetHotkey(short hotkey);
            void GetShowCmd(out int showCmd);
            void SetShowCmd(int showCmd);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder iconPath, int maxPath, out int iconIndex);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string iconPath, int iconIndex);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pathRel, uint reserved);
            void Resolve(IntPtr hwnd, uint flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
        }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("0000010b-0000-0000-C000-000000000046")]
        private interface IPersistFile
        {
            void GetClassID(out Guid classId);
            [PreserveSig]
            int IsDirty();
            void Load([MarshalAs(UnmanagedType.LPWStr)] string fileName, uint mode);
            void Save([MarshalAs(UnmanagedType.LPWStr)] string fileName, [MarshalAs(UnmanagedType.Bool)] bool remember);
            void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string fileName);
            void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string fileName);
        }

        public static void CreateShortcut(string shortcutPath, string targetExe, string workingDir, string description)
        {
            string directory = Path.GetDirectoryName(shortcutPath);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);

            IShellLinkW link = (IShellLinkW)new ShellLinkCom();
            try
            {
                link.SetPath(targetExe);
                link.SetWorkingDirectory(workingDir);
                link.SetDescription(description);
                link.SetIconLocation(targetExe, 0);
                ((IPersistFile)link).Save(shortcutPath, true);
            }
            finally
            {
                Marshal.FinalReleaseComObject(link);
            }
        }

        public static void DeleteShortcut(string shortcutPath)
        {
            try
            {
                if (File.Exists(shortcutPath)) File.Delete(shortcutPath);
            }
            catch
            {
                // 快捷方式删不掉不影响卸载结果
            }
        }

        // ------------------------------------------------------------ 注册表

        private static RegistryKey UninstallRoot(bool machineWide)
        {
            return machineWide
                ? Registry.LocalMachine.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\" + UninstallKeyName)
                : Registry.CurrentUser.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\" + UninstallKeyName);
        }

        public static void RegisterUninstall(InstallManifest manifest, bool machineWide)
        {
            using (RegistryKey key = UninstallRoot(machineWide))
            {
                if (key == null) return;
                string exe = Path.Combine(manifest.InstallDir, AppExeName);
                string uninstall = Path.Combine(manifest.InstallDir, "uninstall.exe");
                key.SetValue("DisplayName", ProductName + " · " + FullName, RegistryValueKind.String);
                key.SetValue("DisplayVersion", manifest.Version, RegistryValueKind.String);
                key.SetValue("Publisher", Publisher, RegistryValueKind.String);
                key.SetValue("InstallLocation", manifest.InstallDir, RegistryValueKind.String);
                key.SetValue("DisplayIcon", exe + ",0", RegistryValueKind.String);
                key.SetValue("UninstallString", "\"" + uninstall + "\"", RegistryValueKind.String);
                key.SetValue("QuietUninstallString", "\"" + uninstall + "\" /S", RegistryValueKind.String);
                key.SetValue("URLInfoAbout", ProjectUrl, RegistryValueKind.String);
                key.SetValue("HelpLink", ProjectUrl, RegistryValueKind.String);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd", CultureInfo.InvariantCulture), RegistryValueKind.String);
                long kb = manifest.SizeBytes / 1024;
                if (kb > 0 && kb < int.MaxValue) key.SetValue("EstimatedSize", (int)kb, RegistryValueKind.DWord);
            }
        }

        public static void UnregisterUninstall()
        {
            try
            {
                using (RegistryKey parent = Registry.CurrentUser.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", true))
                {
                    if (parent != null) parent.DeleteSubKeyTree(UninstallKeyName, false);
                }
            }
            catch
            {
                // 忽略：条目可能本来就不存在
            }
            try
            {
                using (RegistryKey parent = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", true))
                {
                    if (parent != null) parent.DeleteSubKeyTree(UninstallKeyName, false);
                }
            }
            catch
            {
                // 非管理员时删不掉机器级条目，属于正常情况
            }
        }

        public static void SetAutoStart(bool enabled, string exePath)
        {
            try
            {
                using (RegistryKey run = Registry.CurrentUser.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Run"))
                {
                    if (run == null) return;
                    if (enabled) run.SetValue(LoginValueName, "\"" + exePath + "\"", RegistryValueKind.String);
                    else run.DeleteValue(LoginValueName, false);
                }
            }
            catch
            {
                // 写不进去就跳过：客户端自己的设置页也能开关这一项
            }
        }

        // ------------------------------------------------------------ 日志

        /// <summary>写 UTF-8 日志（/LOG=path）。不带时间戳以外的格式，方便用记事本看。</summary>
        public sealed class LogFile
        {
            private string _path;
            private readonly object _gate = new object();

            public LogFile(string path)
            {
                _path = path;
                if (string.IsNullOrEmpty(_path)) return;
                try
                {
                    string dir = Path.GetDirectoryName(_path);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    File.WriteAllText(_path, "DSHSD installer log " + DateTime.Now.ToString("u", CultureInfo.InvariantCulture) + Environment.NewLine, Encoding.UTF8);
                }
                catch
                {
                    _path = null;
                }
            }

            public string Path_
            {
                get { return _path == null ? string.Empty : _path; }
            }

            public void Write(string line)
            {
                if (string.IsNullOrEmpty(_path) || line == null) return;
                lock (_gate)
                {
                    try
                    {
                        File.AppendAllText(_path, DateTime.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture) + "  " + line + Environment.NewLine, Encoding.UTF8);
                    }
                    catch
                    {
                        // 日志失败不能影响安装
                    }
                }
            }
        }
    }
}
