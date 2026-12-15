'use strict'

// 构建前的物料准备：把 DSH 本体与随包插件放到 vendor/ 下，
// 供 electron-builder 通过 extraResources 打进安装包。
//   node tools/stage-vendor.js
//
// 随包插件全部来自仓库的 plugins/ 目录（本仓库自己的代码），
// 不再从 GitHub 拉取任何第三方插件。
//
// 可通过环境变量覆盖：
//   DSH_VERSION   要打包的 @deepseek-ai/dsh 版本（默认 0.3.0-rc.2）
//
// 注意：上游目前**从未发布过正式版**（没有无后缀的 X.Y.Z），npm 的 latest
// 标签本身就是一个 rc，所以这里钉的就是 latest 指向的那个版本（当前 0.3.0-rc.2）。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { patchDshRoot } = require('./patch-vendor-console')
const { applyDshPatches } = require('../lib/vendor-patch')

const ROOT = path.resolve(__dirname, '..')
const VENDOR_DSH = path.join(ROOT, 'vendor', 'dsh')
const VENDOR_PLUGINS = path.join(ROOT, 'vendor', 'plugins')
const DSH_VERSION = process.env.DSH_VERSION || '0.3.0-rc.2'
/**
 * 已被取代的插件名：它们的源码已经不在仓库里，但老版本构建可能把它们留在 vendor/。
 * 留着会被打进安装包并重新启用，用户机器上就会出现两个挂件。
 */
const LEGACY_PLUGIN_NAMES = ['dsh-whale-widget', 'thinking-slider', 'dsh-subscription-usage']

const log = (message) => console.log(`[stage] ${message}`)

/**
 * 用「先改名、再删除」替换 vendor/dsh。
 *
 * 为什么不是直接 `rmSync(vendor/dsh)`：客户端跑起来后会锁住这个目录里的文件，
 * 直接递归删除会在删到一半时抛 EPERM —— 结果留下**一棵半删的树**，
 * 既不能启动也没法当作参照，比不升级糟糕得多（这个坑已经踩过一次）。
 *
 * 改名是原子的：客户端即使在运行，改名通常也能成功，而且无论后续删除成不成功，
 * 都不会留下半删的活树。删不掉就留着，下次构建再清。
 */
function replaceDshTree() {
  const outgoing = `${VENDOR_DSH}.outgoing`
  fs.rmSync(outgoing, { recursive: true, force: true })
  try {
    fs.renameSync(VENDOR_DSH, outgoing)
  } catch (error) {
    throw new Error(
      `无法替换 vendor/dsh（${error.code || error.message}）。\n`
      + '  最常见的原因是客户端正在运行、锁着这个目录。\n'
      + '  请先从托盘退出客户端（右键托盘图标 → 退出客户端），再重新运行 npm run stage。',
    )
  }
  try {
    fs.rmSync(outgoing, { recursive: true, force: true })
  } catch {
    log('旧内核暂时删不掉（客户端可能仍在运行），已改名为 vendor/dsh.outgoing，下次构建会自动清理')
  }
}

/** 读 vendor 里实际装着的 @deepseek-ai/dsh 版本；没装或读不出来返回 undefined。 */
function installedDshVersion() {
  try {
    const manifest = path.join(VENDOR_DSH, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version
  } catch {
    return undefined
  }
}

function ensureDsh() {
  const entry = path.join(VENDOR_DSH, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const installed = installedDshVersion()

  // 版本一致才算「已就绪」。
  // 以前这里只判断 bin.js 存不存在，于是 DSH_VERSION 一旦装过就再也改不动了——
  // 改版本号跑 stage 会直接跳过，静默打出一个旧内核的安装包。
  if (installed !== undefined && installed === DSH_VERSION && fs.existsSync(entry)) {
    log(`随包 DSH 已就绪：@deepseek-ai/dsh@${installed}`)
    return
  }

  // 目录存在但版本读不出来 = 半删或损坏的树，也必须整份换掉，
  // 否则 npm 只会往上补文件，旧版本的残骸会一直留在里面。
  if (fs.existsSync(VENDOR_DSH)) {
    // 必须整份换掉：直接覆盖安装的话，旧版本特有的子包会留在
    // vendor/dsh/node_modules 里，新旧混装比不升级更难查。
    log(installed === undefined
      ? 'vendor/dsh 存在但读不出内核版本（半删或损坏），替换它'
      : `随包 DSH 版本不符（现有 ${installed} → 目标 ${DSH_VERSION}），替换 vendor/dsh`)
    replaceDshTree()
  } else {
    log(`安装 @deepseek-ai/dsh@${DSH_VERSION} → vendor/dsh（首次较慢）`)
  }

  fs.mkdirSync(VENDOR_DSH, { recursive: true })
  fs.writeFileSync(
    path.join(VENDOR_DSH, 'package.json'),
    JSON.stringify({ name: 'dsh-bundled-runtime', version: '1.0.0', private: true }, null, 2),
  )
  const args = ['install', '--prefix', VENDOR_DSH, `@deepseek-ai/dsh@${DSH_VERSION}`, '--ignore-scripts', '--no-audit', '--no-fund']
  // 优先直接用 node 跑 npm-cli.js：走 `npm` 会经由 npm.cmd → cmd.exe，
  // 在没有控制台的宿主里每个 cmd.exe 都会新建一个可见的控制台窗口。
  const npmCli = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => fs.existsSync(candidate))
  if (npmCli) execFileSync(process.execPath, [npmCli, ...args], { stdio: 'inherit' })
  else execFileSync('npm', args, { stdio: 'inherit', shell: true })

  const after = installedDshVersion()
  if (after !== DSH_VERSION) {
    throw new Error(`安装后版本仍为 ${after ?? '(读不到)'}，期望 ${DSH_VERSION}`)
  }
  log(`已安装 @deepseek-ai/dsh@${after}`)
}

/**
 * 删掉 vendor/plugins 下已被取代的插件。
 *
 * 原来这里有一整段 `ensureWhale()`：找不到 `vendor/plugins/dsh-whale-widget` 就
 * **从 GitHub 把它拉回来**。小鲸鱼改名成 dsh-desktop-pet 之后，那段逻辑变成了
 * 纯粹的危害——每次构建都会把已被取代的插件重新下载进 vendor，进而打进安装包，
 * 用户机器上就会出现两个挂件。所以整段删除，换成这条防御性清理：
 * vendor 里如果还留着旧目录（例如从老版本切过来），就地删掉。
 */
function removeLegacyVendored() {
  for (const name of LEGACY_PLUGIN_NAMES) {
    const target = path.join(VENDOR_PLUGINS, name)
    if (!fs.existsSync(target)) continue
    fs.rmSync(target, { recursive: true, force: true })
    log(`已移除被取代的随包插件：${name}`)
  }
}

/**
 * 随仓库自带的插件（不是第三方，源码就在 plugins/ 下）。
 * 这类插件每次构建都整份覆盖——它是我们自己的代码，不存在「用户装过更新版」的问题。
 */
function ensureOwnPlugins() {
  const sourceRoot = path.join(ROOT, 'plugins')
  if (!fs.existsSync(sourceRoot)) return
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const from = path.join(sourceRoot, entry.name)
    const to = path.join(VENDOR_PLUGINS, entry.name)
    fs.mkdirSync(VENDOR_PLUGINS, { recursive: true })
    fs.rmSync(to, { recursive: true, force: true })
    fs.cpSync(from, to, { recursive: true })
    const version = JSON.parse(fs.readFileSync(path.join(to, 'package.json'), 'utf8')).version
    log(`已复制自带插件 ${entry.name} v${version}`)
  }
}

/** 用 node 直接跑 npm-cli，避免在无控制台宿主里每次调用都弹出一个 cmd 窗口。 */
function runNpm(args, options = {}) {
  const npmCli = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => fs.existsSync(candidate))
  if (npmCli) execFileSync(process.execPath, [npmCli, ...args], { stdio: 'inherit', ...options })
  else execFileSync('npm', args, { stdio: 'inherit', shell: true, ...options })
}

/** 删掉插件目录里运行时不用的文件：sourcemap、类型声明、文档、测试。 */
function prunePluginTree(root) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (/[\\/](test|tests|__tests__|spec)[\\/]/i.test(full + path.sep)) {
          fs.rmSync(full, { recursive: true, force: true })
          continue
        }
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      // LICENSE 这类文档必须保留，否则 MIT 的分发义务就断了
      if (/^(license|licence|copying|notice)/i.test(entry.name)) continue
      if (/\.(map|d\.ts|md|markdown)$/i.test(entry.name)) {
        try { fs.rmSync(full, { force: true }) } catch { /* 只读文件跳过 */ }
      }
    }
  }
  walk(root)
}

/**
 * 订阅模型提供方（第三方，MIT，© V1ki）。
 *
 * 它通过 `ctx.llm.registerAdapter` 注册 ChatGPT/Codex、Claude、Grok、GitHub Copilot、
 * Google Antigravity 五家订阅提供方，装好后模型菜单里就能直接选订阅模型。
 *
 * 为什么构建时才从 npm 取、而不是把源码放进 plugins/ 提交：
 * 它的 Antigravity 客户端里带着**上游硬编码的 Google OAuth 凭据**，提交会把第三方
 * 密钥写进 git 历史，GitHub 的密钥扫描会直接拒绝推送。所以沿用 vendor/dsh 的模式：
 * 只在构建机下载进 vendor/（已 gitignore），仓库里不留密钥。
 *
 * 下载后做三件事：把 peer 范围放宽到当前内核（对应上游 PR #156）、把唯一运行时依赖
 * undici 嵌套进插件目录（Node 无需包管理器即可解析）、裁掉运行时不用的文件。
 */
const SUBSCRIPTIONS_VERSION = process.env.SUBSCRIPTIONS_VERSION || '0.9.9'
const SUBSCRIPTIONS_UNDICI_VERSION = process.env.SUBSCRIPTIONS_UNDICI_VERSION || '7.30.0'
const SUBSCRIPTIONS_DIR = path.join(VENDOR_PLUGINS, 'dsh-plugin-subscriptions')
const SUBSCRIPTIONS_MARKER = path.join(SUBSCRIPTIONS_DIR, '.staged.json')

function ensureSubscriptions() {
  if (fs.existsSync(SUBSCRIPTIONS_MARKER)) {
    try {
      const marker = JSON.parse(fs.readFileSync(SUBSCRIPTIONS_MARKER, 'utf8'))
      if (marker.version === SUBSCRIPTIONS_VERSION
        && marker.undici === SUBSCRIPTIONS_UNDICI_VERSION
        && marker.dsh === DSH_VERSION
        && fs.existsSync(path.join(SUBSCRIPTIONS_DIR, 'lib', 'index.js'))) {
        log(`订阅插件已就绪：dsh-plugin-subscriptions@${marker.version}（undici ${marker.undici}）`)
        return
      }
    } catch {
      // 标记损坏就当作未就绪，重新下载
    }
  }

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-subs-'))
  try {
    fs.rmSync(SUBSCRIPTIONS_DIR, { recursive: true, force: true })
    fs.mkdirSync(SUBSCRIPTIONS_DIR, { recursive: true })

    log(`下载 dsh-plugin-subscriptions@${SUBSCRIPTIONS_VERSION} 与 undici@${SUBSCRIPTIONS_UNDICI_VERSION}（首次较慢）`)
    runNpm(['pack', `dsh-plugin-subscriptions@${SUBSCRIPTIONS_VERSION}`, `undici@${SUBSCRIPTIONS_UNDICI_VERSION}`, '--pack-destination', staging, '--silent'])

    const tarballs = fs.readdirSync(staging).filter((name) => name.endsWith('.tgz'))
    const pluginTarball = tarballs.find((name) => name.startsWith('dsh-plugin-subscriptions-'))
    const undiciTarball = tarballs.find((name) => name.startsWith('undici-'))
    if (pluginTarball === undefined || undiciTarball === undefined) {
      throw new Error(`npm pack 未产出预期 tarball：${tarballs.join(', ') || '(空)'}`)
    }

    execFileSync('tar', ['-xzf', path.join(staging, pluginTarball), '-C', SUBSCRIPTIONS_DIR, '--strip-components=1'], { stdio: 'inherit' })
    const undiciDir = path.join(SUBSCRIPTIONS_DIR, 'node_modules', 'undici')
    fs.mkdirSync(undiciDir, { recursive: true })
    execFileSync('tar', ['-xzf', path.join(staging, undiciTarball), '-C', undiciDir, '--strip-components=1'], { stdio: 'inherit' })

    // 放宽 peer 范围：上游发行版的区间止于 0.2.0-rc.2，dsh-app-boot 会因此跳过整包
    const manifestPath = path.join(SUBSCRIPTIONS_DIR, 'package.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    let widened = 0
    for (const name of Object.keys(manifest.peerDependencies || {})) {
      if (!name.startsWith('@deepseek-ai/')) continue
      const range = manifest.peerDependencies[name]
      if (range.includes(DSH_VERSION)) continue
      manifest.peerDependencies[name] = `${range} || ${DSH_VERSION}`
      widened += 1
    }
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    prunePluginTree(SUBSCRIPTIONS_DIR)
    fs.writeFileSync(SUBSCRIPTIONS_MARKER, `${JSON.stringify({ version: SUBSCRIPTIONS_VERSION, undici: SUBSCRIPTIONS_UNDICI_VERSION, dsh: DSH_VERSION }, null, 2)}\n`, 'utf8')
    log(`已准备订阅插件：dsh-plugin-subscriptions@${SUBSCRIPTIONS_VERSION}（放宽 ${widened} 条 peer 范围）`)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

/**
 * 删掉随包内核里运行时用不到的文件。
 *
 * 安装包真正的成本不是体积，而是**文件数**：6.3 万个文件让 NSIS 逐文件写盘，
 * 装一次要很久。sourcemap、类型声明、文档、测试目录、别的架构的预编译
 * 加起来约 2.7 万个文件 / 170 MB，删掉后安装明显变快。
 *
 * 保守原则：只删「确定不参与运行」的类别，且每类都把释放量记进日志，
 * 出问题能立刻定位是哪一类删多了。
 */
const PRUNE_RULES = [
  { name: 'sourcemaps', match: (file) => file.endsWith('.map') },
  { name: 'type declarations', match: (file) => /\.d\.(ts|mts|cts)$/.test(file) },
  { name: 'docs', match: (file) => /\.(md|markdown)$/i.test(file) && !/^(license|licence|copying|notice|third[-_]?party)/i.test(path.basename(file)) },
  { name: 'tests', match: (file) => /[\\/](test|tests|__tests__|spec)[\\/]/.test(file) },
  { name: 'foreign prebuilds', match: (file) => /[\\/](win32-arm64|arm64|aarch64|darwin|linux|android)[\\/]/i.test(file) }
]

function pruneVendorDsh() {
  const root = path.join(VENDOR_DSH, 'node_modules')
  if (!fs.existsSync(root)) return
  const freed = new Map(PRUNE_RULES.map((rule) => [rule.name, { files: 0, bytes: 0 }]))
  let visited = 0

  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      // .bin 里是符号链接/脚本，删了会影响 bin 解析
      if (entry.name === '.bin') continue
      visited += 1
      if (entry.isDirectory()) {
        const rule = PRUNE_RULES.find((candidate) => candidate.name === 'foreign prebuilds' && candidate.match(full + path.sep))
        if (rule) {
          const size = directorySize(full)
          fs.rmSync(full, { recursive: true, force: true })
          freed.get(rule.name).files += size.files
          freed.get(rule.name).bytes += size.bytes
          continue
        }
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const rule = PRUNE_RULES.find((candidate) => candidate.name !== 'foreign prebuilds' && candidate.match(full))
      if (!rule) continue
      try {
        const { size } = fs.statSync(full)
        fs.rmSync(full, { force: true })
        freed.get(rule.name).files += 1
        freed.get(rule.name).bytes += size
      } catch {
        // 只读文件删不掉就跳过，不值得让整次构建失败
      }
    }
  }

  const directorySize = (dir) => {
    let files = 0
    let bytes = 0
    const stack = [dir]
    while (stack.length > 0) {
      const current = stack.pop()
      let entries
      try {
        entries = fs.readdirSync(current, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) stack.push(full)
        else if (entry.isFile()) {
          files += 1
          try { bytes += fs.statSync(full).size } catch { /* 忽略 */ }
        }
      }
    }
    return { files, bytes }
  }

  walk(root)
  let totalFiles = 0
  let totalBytes = 0
  for (const [name, stat] of freed) {
    if (stat.files === 0) continue
    totalFiles += stat.files
    totalBytes += stat.bytes
    log(`裁剪 ${name}：${stat.files} 个文件，${(stat.bytes / 1024 / 1024).toFixed(1)} MB`)
  }
  log(`裁剪完成：共 ${totalFiles} 个文件，${(totalBytes / 1024 / 1024).toFixed(1)} MB（遍历 ${visited} 项）`)
}

try {
  ensureDsh()
  // 桌面客户端的 DSH 跑在 Electron（无控制台的 GUI 进程）里，不补这个标志的话
  // 每条 shell 命令都会弹出一个可见的控制台窗口。
  patchDshRoot(VENDOR_DSH, log)
  // 运行时补丁：会话日志 dispose 后的 openState 复位（0.2.2 上游仍未修），
  // 以及老版本认识较新版本的 job/* 事件（0.2.2 已内置，会自动跳过）。
  // 见 lib/vendor-patch.js。
  applyDshPatches(VENDOR_DSH, log)
  pruneVendorDsh()
  removeLegacyVendored()
  ensureOwnPlugins()
  ensureSubscriptions()
  log('物料准备完成')
} catch (error) {
  console.error(`[stage] 失败：${error.message}`)
  process.exit(1)
}
