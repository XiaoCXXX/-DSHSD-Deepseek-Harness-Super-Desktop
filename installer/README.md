# DSHSD 安装包（自带 UI，不依赖系统安装框架）

本目录是 DSHSD 自己的安装程序源码：一个 `.NET Framework 4.x` 的 WinForms 程序，
整套界面用 GDI+ 自绘，载荷以自定义容器格式追加在 exe 尾部。

**为什么不用 NSIS / MSI**：NSIS 是逐文件写入的，4 万多个小文件会让安装变成 I/O 密集
的等待；MSI 还要依赖 Windows Installer 服务与它自己的 UI 规则。这里的做法是把
「安装」压缩成一个动作：**多线程解压一个已经分片好的容器**，安装耗时主要由磁盘带宽
决定，而 UI 完全由我们自己画。

---

## 1. 构建

```powershell
npm run stage                     # 准备 vendor/dsh 与随包插件（会裁剪运行时）
npx electron-builder --config electron-builder.config.js --win --dir --publish never "-c.directories.output=dist-build"
npm run build:installer           # 生成 dist-installer/DSHSD-Setup-<version>.exe
npm run verify:installer          # 静默安装 → 校验 → 卸载，全程只碰临时目录
```

`installer/build.js` 会：

1. 用 `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 编译 `uninstall.exe`；
2. 把 `dist-build/win-unpacked` 的全部文件 + `uninstall.exe` 打成载荷；
3. 编译安装程序壳（带真实的载荷体积/文件数，用于界面提示）；
4. 拼接 `壳 + 载荷 + 尾部索引`，输出安装包与 `.sha256`、`installer-meta.json`。

依赖：Windows 自带的 .NET Framework 4.x（Win10/11 均预装）与 `csc.exe`，
不需要安装 .NET SDK、NSIS 或任何三方打包工具。

## 2. 载荷容器格式（v1）

```
[安装程序壳 (PE)]
[载荷]
  +0     "DSHSDPAY"          8B   magic
  +8     u32 version = 1
  +12    u32 entryCount
  +16    u64 dataStart       相对载荷起点的数据区偏移
  +24    u64 totalRaw
  +32    u64 totalStored
  +40    24B 保留（0）
  +64    文件表，entryCount 条，每条：
            u16 pathLen
            pathLen × UTF-8 路径（'/' 分隔，相对安装根目录）
            u64 offset        相对载荷起点的数据偏移
            u64 sizeRaw
            u64 sizeStored
            u32 crc32         原始字节的 IEEE CRC-32
            u8  method        0 = 原样存储，1 = raw deflate
            u8[3] 保留
[尾部] 32B（文件最后）
  +0     "DSHSDEND"          8B
  +8     u64 payloadStart    载荷在 exe 内的绝对偏移
  +16    u64 payloadLength
  +24    u64 保留
```

要点：

- **偏移全部相对载荷起点**：壳与载荷可以各自独立生成，拼接时不需要回头改数字；
- **每个文件一条独立的 deflate 流**：所以解压可以多线程并行，每个线程各自 `seek`，
  互不干扰（zip 的单一数据流做不到这一点）；
- **逐文件 CRC32**：解压后立即校验，写坏一个文件就整体失败，不会留下半坏安装；
- **尾部是唯一的“绝对偏移”**：即使安装包被追加了别的数据（例如签名工具），
  解析也只有一处依赖文件末尾。

## 3. 安装流程

1. 解析参数 → 判断是否需要提权（默认装到 `%LOCALAPPDATA%\Programs\DSHSD`，**不触发 UAC**）；
2. 关掉「从目标目录启动」的客户端进程（只按可执行文件路径匹配，绝不误杀别处的副本）；
3. 删除旧版本文件（用户数据在 `%APPDATA%\dsh-desktop-client`，不在这里）；
4. 多线程解压载荷；
5. 创建桌面 / 开始菜单快捷方式（COM `IShellLink`）；
6. 写 `installer.txt` 清单、HKCU 卸载登记、可选的 `HKCU\...\Run` 自启项；
7. 收尾（可选启动客户端）。

卸载时 `uninstall.exe` 会先把自身复制到临时目录再运行，因此安装目录可以被完整删除；
临时副本用 `MoveFileEx(..., DELAY_UNTIL_REBOOT)` 安排下次重启清理。

安全闸门：`Ops.GuardTargetDirectory()` 拒绝盘符根、`Windows`、`System32`、用户主目录
本身等明显不是安装目录的路径——安装第一步会递归删除目标目录，这是最后一道保险。

## 4. 命令行

| 参数 | 说明 |
| --- | --- |
| `/S`、`/SILENT` | 静默安装（无窗口），退出码 0/1 |
| `/D=<目录>` | 安装目录（默认 `%LOCALAPPDATA%\Programs\DSHSD`） |
| `/NODESKTOP` / `/NOSTARTMENU` | 不创建对应快捷方式 |
| `/NOLAUNCH` | 安装完成后不自动启动 |
| `/AUTOSTART` / `/NOAUTOSTART` | 写入 / 不写入开机自启 |
| `/LOG=<文件>` | 写安装日志 |
| `/ELEVATED` | 内部使用：标记当前进程已是提权实例 |
| `/KEEPDATA`（卸载） | 保留 `%APPDATA%\dsh-desktop-client`（默认） |
| `/PURGEDATA`（卸载） | 连同用户数据一起删除 |

UI 语言跟随系统区域：中文环境中文，其余英文（`Loc.cs`）。

## 5. 已知取舍

- **体积**：载荷 1.17 GB → 安装包 405 MB。deflate 的压缩率低于 NSIS 的 LZMA
  solid 模式（旧包 182 MB），但换来的是可并行解压与逐文件校验；如需更小体积，
  可在 `build.js` 里把大文件的 level 提到 9（构建更慢、安装速度不变）。
- **未做代码签名**：安装包没有 Authenticode 签名，SmartScreen 会提示「未知发布者」。
  配置 `CSC_LINK` / `CSC_KEY_PASSWORD` 或用 `signtool sign /f` 补签即可，
  追加签名不会破坏载荷（尾部索引仍然在文件末尾解析）。
- **目录选择器**用的是系统 `FolderBrowserDialog`：这是安装程序里唯一一个系统原生素材，
  换成 `IFileOpenDialog` 可以让它也是暗色的，代价是多一份 COM 互操作。
