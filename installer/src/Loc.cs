using System;
using System.Collections.Generic;
using System.Globalization;

namespace Dshsd.Setup
{
    /// <summary>
    /// 安装/卸载界面的双语文案。
    ///
    /// 只跟随系统区域语言做一次判断（中文环境用中文，其余用英文），
    /// 不额外提供语言切换控件——安装程序停留时间很短，语言开关只会增加噪音。
    /// </summary>
    internal static class Loc
    {
        private static readonly bool Chinese = DetectChinese();

        private static bool DetectChinese()
        {
            try
            {
                CultureInfo culture = CultureInfo.CurrentUICulture;
                return string.Equals(culture.TwoLetterISOLanguageName, "zh", StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static readonly Dictionary<string, string[]> Table = new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            { "browse", new[] { "浏览…", "Browse…" } },
            { "back", new[] { "返回", "Back" } },
            { "cancel", new[] { "取消", "Cancel" } },
            { "close", new[] { "关闭", "Close" } },
            { "install", new[] { "开始安装", "Install" } },
            { "retry", new[] { "重试", "Retry" } },
            { "open", new[] { "启动 DSHSD", "Launch DSHSD" } },
            { "done", new[] { "完成", "Done" } },
            { "uninstall", new[] { "卸载", "Uninstall" } },
            { "details", new[] { "详细日志", "Details" } },

            { "setupTitle", new[] { "安装 DSHSD", "Install DSHSD" } },
            { "setupSubtitle", new[] { "DeepSeek Harness 桌面客户端 · 自带运行时，无需安装 Node.js", "DeepSeek Harness desktop client · ships its own runtime, no Node.js required" } },
            { "pathLabel", new[] { "安装位置", "Install location" } },
            { "spaceHint", new[] { "需要 {0} 可用空间（解压后约 {1}）", "Needs {0} free (about {1} after extraction)" } },
            { "spaceShort", new[] { "可用空间不足：还需要 {0}", "Not enough free space: {0} more needed" } },
            { "optDesktop", new[] { "创建桌面快捷方式", "Create a desktop shortcut" } },
            { "optStartMenu", new[] { "添加到开始菜单", "Add to the Start menu" } },
            { "optLaunch", new[] { "安装完成后启动 DSHSD", "Launch DSHSD when finished" } },
            { "optLogin", new[] { "开机时自动启动", "Start DSHSD when I sign in" } },
            { "optKeepData", new[] { "保留用户数据（会话、设置与凭据）", "Keep user data (sessions, settings, credentials)" } },
            { "runningHint", new[] { "检测到已有 DSHSD 在该目录运行，安装前会先关闭它。", "A copy of DSHSD in this folder is running; it will be closed before installing." } },

            { "phasePrepare", new[] { "正在准备安装…", "Preparing…" } },
            { "phaseExtract", new[] { "正在解压文件", "Extracting files" } },
            { "phaseRemoveOld", new[] { "正在清理旧版本", "Removing the previous version" } },
            { "phaseShortcut", new[] { "正在创建快捷方式", "Creating shortcuts" } },
            { "phaseRegister", new[] { "正在写入系统登记", "Registering the application" } },
            { "phaseFinish", new[] { "正在收尾", "Finishing up" } },
            { "phaseCleanup", new[] { "正在清理安装包", "Cleaning up" } },

            { "filesOf", new[] { "{0} / {1} 个文件", "{0} of {1} files" } },
            { "speed", new[] { "{0}/秒", "{0}/s" } },
            { "elapsed", new[] { "已用时 {0}", "{0} elapsed" } },
            { "remaining", new[] { "剩余约 {0}", "about {0} left" } },
            { "cancelPending", new[] { "正在安全地停止安装…", "Stopping safely…" } },

            { "doneTitle", new[] { "安装完成", "Installation complete" } },
            { "doneBody", new[] { "DSHSD 已安装到下面的位置，可以从桌面或开始菜单启动。", "DSHSD is installed in the folder below; start it from the desktop or the Start menu." } },
            { "doneTook", new[] { "用时 {0} · 写入 {1}", "Took {0} · wrote {1}" } },
            { "doneLaunchHint", new[] { "首次启动会先打开控制台，并在后台拉起 DSH 服务。", "The first launch opens the console and starts the DSH service in the background." } },

            { "errorTitle", new[] { "安装没有完成", "Installation did not finish" } },
            { "errorBody", new[] { "安装过程在下面这一步失败。已写入的文件可以安全地重试覆盖。", "The step below failed. Rerunning the installer safely overwrites what was written." } },

            { "uninstallTitle", new[] { "卸载 DSHSD", "Uninstall DSHSD" } },
            { "uninstallSubtitle", new[] { "将删除程序文件、快捷方式与卸载登记，用户数据默认保留。", "This removes program files, shortcuts and the uninstall entry; user data is kept by default." } },
            { "uninstallFrom", new[] { "程序位置", "Installed in" } },
            { "uninstallRunning", new[] { "关闭正在运行的 DSHSD 后再继续卸载。", "Running copies of DSHSD will be closed before removal." } },
            { "uninstallDoneTitle", new[] { "卸载完成", "Uninstalled" } },
            { "uninstallDoneBody", new[] { "程序文件已删除。用户数据仍保留在下面这个目录里，需要时可手动删除。", "Program files are gone. User data is still in the folder below; delete it yourself if you want it gone." } },
            { "uninstallDoneNoData", new[] { "程序文件与用户数据均已删除。", "Program files and user data have been removed." } },
            { "uninstallErrorTitle", new[] { "卸载没有完成", "Uninstall did not finish" } },
            { "uninstallErrorBody", new[] { "部分文件可能仍被占用，关掉相关程序后重试即可。", "Some files may still be in use; close related programs and retry." } },
            { "version", new[] { "版本", "Version" } },
            { "builtin", new[] { "内置 DSH", "Bundled DSH" } }
        };

        public static string T(string key)
        {
            string[] pair;
            if (!Table.TryGetValue(key, out pair)) return key;
            return Chinese ? pair[0] : pair[1];
        }

        public static string Format(string key, params object[] args)
        {
            try
            {
                return string.Format(CultureInfo.CurrentCulture, T(key), args);
            }
            catch
            {
                return T(key);
            }
        }

        /// <summary>把字节数写成紧凑的人类可读形式（安装过程里出现的所有尺寸都用它）。</summary>
        public static string Size(long bytes)
        {
            const double Kb = 1024d;
            if (bytes < Kb) return bytes.ToString(CultureInfo.InvariantCulture) + " B";
            double value = bytes / Kb;
            if (value < Kb) return value.ToString("0.#", CultureInfo.InvariantCulture) + " KB";
            value /= Kb;
            if (value < Kb) return value.ToString("0.#", CultureInfo.InvariantCulture) + " MB";
            value /= Kb;
            return value.ToString("0.##", CultureInfo.InvariantCulture) + " GB";
        }

        public static string Duration(TimeSpan span)
        {
            if (span.TotalSeconds < 1) return "<1s";
            if (span.TotalSeconds < 60) return ((int)Math.Round(span.TotalSeconds)).ToString(CultureInfo.InvariantCulture) + "s";
            int minutes = (int)span.TotalMinutes;
            int seconds = span.Seconds;
            return minutes.ToString(CultureInfo.InvariantCulture) + "m " + seconds.ToString("00", CultureInfo.InvariantCulture) + "s";
        }
    }
}
