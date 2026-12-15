'use strict'

// DSH 桌面客户端 —— Electron 主进程。
//
// 单窗口分层架构（不再有独立的控制台窗口，也没有「服务未运行」占位页）：
//   dshView          DSH 本体界面（运行/加载时显示，铺满窗口）
//   overlayView      悬浮选项栏（透明、最上层，只占自身所需区域，
//                    因此面板以外的鼠标事件照常落到下面的 DSH 界面上）
// 服务停止时直接收起 dshView，露出窗口底色，由悬浮栏显示状态。
//
// 托盘常驻，悬停显示服务状态与 DeepSeek 余额。

const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { spawn, execFileSync } = require('node:child_process')
const {
  app,
  BrowserWindow,
  WebContentsView,
  Tray,
  Menu,
  ipcMain,
  shell,
  dialog,
  nativeImage,
  nativeTheme,
  session,
  screen,
} = require('electron')

const { Config } = require('./lib/config')
const { Logger } = require('./lib/logger')
const { ServerManager, probePort } = require('./lib/server-manager')
const { mintSessionCookie, dshHome } = require('./lib/auth-cookie')
const { findNodeBin, findDshBin, findWhaleAssets } = require('./lib/dsh-locator')
const { resolveRuntime, resolvePackageDir, bundledPluginDir, profileDir } = require('./lib/runtime')
const { ensureProfile, disablePlugins, removePathSafely } = require('./lib/provision')
const { surfaceForState } = require('./lib/surface')
const { normalizeThemeId, themeList, getTheme } = require('./lib/themes')
const { t, messagesFor, normalizeLanguage, languageEntry, LANGUAGES } = require('./lib/i18n')
const { writeDshLanguage } = require('./lib/dsh-settings')
const { capture } = require('./lib/screenshot')
const { applyDshPatches } = require('./lib/vendor-patch')
const { installLinkPolicy } = require('./lib/links')

const PARTITION = 'persist:dsh'
/** 桌面宠物（原第三方小鲸鱼挂件的二次开发版），源码在仓库的 plugins/ 下。 */
const PET_NAME = 'dsh-desktop-pet'
/** 插件面板里「安装/更新/删除」的默认目标（我们自己的包，给包名即可）。 */
const PET_SPEC = 'dsh-desktop-pet'
/**
 * 已经被取代的旧插件名。
 *
 * 0.1.4 及更早的版本随包分发的是上游的 `dsh-whale-widget`，它会把挂件挂进 profile。
 * 改名之后如果不清理，用户升级上来会**同时加载两个挂件**（屏幕上两个小鲸鱼）。
 * 所以每次启动都检查一遍：在 bundles 里就摘掉，并把目录删掉。
 */
const LEGACY_PLUGIN_NAMES = ['dsh-whale-widget', 'thinking-slider', 'dsh-subscription-usage']
/** 快速提问后端，便携悬浮窗靠它拿回答。源码在仓库的 plugins/ 下。 */
const QUICK_NAME = 'dsh-quick-ask'
/** 主题包：一次切换同时驱动 DSH 界面的 --dsw-* 令牌与客户端界面。同样在 plugins/ 下。 */
const THEME_NAME = 'dsh-theme-pack'
/**
 * 增强模型座位（DSH – Enhanced Model Support）：一个座位同时提供模型选择、
 * 思考强度与订阅用量。
 *
 * 思考强度条的原作者是 **Motuo24**（MIT）：
 * https://github.com/Motuo24/dsh-thinking-slider
 * 本仓库在其基础上合并了订阅用量、档位配色与 1017 徽标，源码内嵌在仓库的
 * plugins/dsh-enhanced-model-support 下（含其 LICENSE），署名同时出现在两个
 * README 的第三方组件表里。旧的 thinking-slider / dsh-subscription-usage 见
 * LEGACY_PLUGIN_NAMES，升级时会被摘除。
 */
const ENHANCED_NAME = 'dsh-enhanced-model-support'
/**
 * 订阅模型提供方：ChatGPT/Codex、Claude、Grok、GitHub Copilot、Google Antigravity。
 *
 * 第三方插件，原作者 **V1ki**（MIT）：
 * https://github.com/V1ki/dsh-plugin-subscriptions
 * 源码内嵌在仓库 plugins/dsh-plugin-subscriptions 下（含其 LICENSE，以及它唯一的
 * 运行时依赖 undici）。内置的是把 peer 范围放宽到 0.2.1-rc.2 的构建，对应上游
 * PR #156；上游合入后可以换回官方发行版。
 */
const SUBSCRIPTIONS_NAME = 'dsh-plugin-subscriptions'
/** 随包分发、每次启动都要确保已启用的插件。 */
const BUNDLED_PLUGINS = [PET_NAME, QUICK_NAME, THEME_NAME, ENHANCED_NAME, SUBSCRIPTIONS_NAME]
const OVERLAY_MARGIN = 14
const DEFAULT_OVERLAY_SIZE = { width: 268, height: 46 }

let config
let logger
let server
let tray = null
let mainWindow = null
let dshView = null
let overlayView = null
let balance = null
let balanceTimer = null
let quitting = false
let quitAfterStop = false
let overlaySize = { ...DEFAULT_OVERLAY_SIZE }
let surface = 'console'
/** 本次客户端会话的手动形态：每次启动固定先进入控制台页面（console），不沿用上次退出时的 bar/bubble。 */
let sessionSurface = 'console'
/** 当前页面是用哪个服务实例（token）加载的：服务换了实例就要重新加载界面。 */
let loadedUiToken = null

// ---------------------------------------------------------------- 启动进度状态机

const STARTUP_PHASE_BANDS = {
  idle: { min: 0, max: 0, tauSec: 1 },
  prepare: { min: 8, max: 18, tauSec: 1.5 },
  probe: { min: 20, max: 28, tauSec: 1.5 },
  spawn: { min: 30, max: 36, tauSec: 1.8 },
  booting: { min: 38, max: 76, tauSec: 7.0 },
  mounting: { min: 78, max: 86, tauSec: 2.5 },
  'loading-ui': { min: 88, max: 96, tauSec: 2.2 },
  ready: { min: 100, max: 100, tauSec: 1 },
  adopted: { min: 100, max: 100, tauSec: 1 },
  error: { min: 15, max: 15, tauSec: 1 },
}

const STARTUP_SLOW_HINT_MS = 12_000
let startupTicker = null
let startupState = {
  active: false,
  phase: 'idle',
  percent: 0,
  detail: '',
  startedAt: 0,
  phaseStartedAt: 0,
  finishedMs: 0,
}

function startupSnapshot() {
  const now = Date.now()
  let percent = startupState.percent
  const elapsedMs = startupState.active && startupState.startedAt
    ? Math.max(0, now - startupState.startedAt)
    : startupState.finishedMs
  if (startupState.active) {
    const band = STARTUP_PHASE_BANDS[startupState.phase] || STARTUP_PHASE_BANDS.booting
    const phaseSec = Math.max(0, (now - (startupState.phaseStartedAt || now)) / 1000)
    const target = band.min + (band.max - band.min) * (1 - Math.exp(-phaseSec / band.tauSec))
    percent = Math.min(band.max, Math.max(percent, Math.round(target)))
    startupState.percent = percent
  }
  return {
    active: startupState.active,
    phase: startupState.phase,
    percent,
    detail: startupState.detail || '',
    elapsedMs,
    finishedMs: startupState.finishedMs,
    slowHint: Boolean(startupState.active && elapsedMs >= STARTUP_SLOW_HINT_MS),
  }
}

function broadcastStartup() {
  if (overlayView && !overlayView.webContents.isDestroyed()) {
    overlayView.webContents.send('startup', startupSnapshot())
  }
}

function stopStartupTicker() {
  if (!startupTicker) return
  clearInterval(startupTicker)
  startupTicker = null
}

function startStartupTracking(initialPhase = 'prepare', detail = '') {
  const now = Date.now()
  const band = STARTUP_PHASE_BANDS[initialPhase] || STARTUP_PHASE_BANDS.prepare
  startupState = {
    active: true,
    phase: initialPhase,
    percent: band.min,
    detail: String(detail || ''),
    startedAt: now,
    phaseStartedAt: now,
    finishedMs: 0,
  }
  stopStartupTicker()
  startupTicker = setInterval(() => {
    if (!startupState.active) { stopStartupTicker(); return }
    broadcastStartup()
  }, 250)
  startupTicker.unref?.()
  broadcastStartup()
}

function setStartupPhase(phase, detail = '') {
  if (!startupState.active) startStartupTracking(phase, detail)
  const band = STARTUP_PHASE_BANDS[phase] || STARTUP_PHASE_BANDS.booting
  if (startupState.phase !== phase) {
    startupState.phase = phase
    startupState.phaseStartedAt = Date.now()
  }
  startupState.percent = Math.max(startupState.percent, band.min)
  if (detail !== undefined && detail !== '') startupState.detail = String(detail)
  broadcastStartup()
}

function finishStartupTracking(phase = 'ready', detail = '') {
  stopStartupTicker()
  const elapsed = startupState.startedAt ? Math.max(0, Date.now() - startupState.startedAt) : 0
  startupState = {
    active: false,
    phase: phase === 'adopted' ? 'adopted' : 'ready',
    percent: 100,
    detail: String(detail || ''),
    startedAt: 0,
    phaseStartedAt: 0,
    finishedMs: elapsed,
  }
  broadcastStartup()
}

function failStartupTracking(errorDetail = '') {
  stopStartupTicker()
  const elapsed = startupState.startedAt ? Math.max(0, Date.now() - startupState.startedAt) : 0
  startupState = {
    active: false,
    phase: 'error',
    percent: Math.max(15, Math.min(92, startupState.percent || 15)),
    detail: String(errorDetail || ''),
    startedAt: 0,
    phaseStartedAt: 0,
    finishedMs: elapsed,
  }
  broadcastStartup()
}

function resetStartupTracking() {
  stopStartupTicker()
  startupState = {
    active: false,
    phase: 'idle',
    percent: 0,
    detail: '',
    startedAt: 0,
    phaseStartedAt: 0,
    finishedMs: 0,
  }
  broadcastStartup()
}
/**
 * 悬浮栏是否正在被拖动。
 *
 * 拖动期间**冻结叠加视图的几何尺寸**，只允许改位置。原因是「反复闪烁」：
 * 视图尺寸一旦在拖动过程中变化，setBounds 会重排整块透明视图，肉眼就是闪。
 * 而尺寸变化是随时可能发生的——余额轮询刷新文本会让悬浮条变宽变窄一两像素，
 * ResizeObserver 随即上报新尺寸，主进程就重新摆一次视图。用户一秒内能看到好几次。
 *
 * 所以拖动期间 overlay:resize 与 positionOverlay 一律跳过，松手后再按真实
 * 内容尺寸校正一次。
 *
 * @type {{timer: NodeJS.Timeout|null}|null}
 */
let overlayDrag = null

/** 拖动兜底：这么久没有新的位移上报就认为拖动已结束，自动解冻。 */
const DRAG_IDLE_MS = 2000

/** --hidden：窗口与托盘一律不显示，仅供开发期自动化验证使用。 */
const HIDDEN = process.argv.includes('--hidden')

// 隐藏的窗口会被 Chromium 节流，导致 CDP 截图取不到帧；验证模式下关掉节流。
if (HIDDEN) {
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

// ---------------------------------------------------------------- 工具

function fetchJson(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    // DSH 0.3.0 起，插件注册的 HTTP 路由默认要求已认证（`auth: 'required'`）。
    // 本地请求也需要带上我们自签的会话 cookie，否则会拿到 401。
    const headers = {}
    try {
      const parsed = new URL(url)
      const minted = mintSessionCookie(parsed.hostname, parsed.port ? Number(parsed.port) : 80)
      if (minted) headers.cookie = `${minted.name}=${minted.value}`
    } catch {
      // 地址解析失败就不带 cookie：与升级前行为一致
    }
    const request = http.request(url, { method: 'GET', timeout: timeoutMs, headers }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        return resolve(undefined)
      }
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => {
        try { resolve(JSON.parse(body)) } catch { resolve(undefined) }
      })
    })
    request.on('timeout', () => { request.destroy(); resolve(undefined) })
    request.on('error', () => resolve(undefined))
    request.end()
  })
}

/** 金额格式化：避免出现 0.27000000000000013 这类浮点噪声。 */
function fmtMoney(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '--'
  if (number === 0) return '0.00'
  return Math.abs(number) >= 1 ? number.toFixed(2) : number.toFixed(4)
}

function uiUrl(port, token) {
  return token
    ? `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`
    : `http://127.0.0.1:${port}/`
}

/**
 * 窗口 / 托盘 / 快捷方式用的图标。
 *
 * 来源是构建期由 tools/make-icon.js 生成的多尺寸 icon.ico（形象 + 牌子上的 DSHSD）。
 * 这里刻意不再从插件素材目录找 PNG —— 旧实现找的是 `DSniang1.png`，
 * 那个文件随形象更新已被删除，于是 `createFromPath` 返回空图、窗口和托盘都没有图标。
 *
 * 打包后图标在 resources 下；开发期在仓库 assets/ 下。
 */
function appIcon() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : undefined,
    path.join(path.dirname(process.execPath), 'resources', 'icon.ico'),
    path.join(__dirname, 'assets', 'icon.ico'),
  ].filter(Boolean)
  for (const file of candidates) {
    try {
      const image = nativeImage.createFromPath(file)
      if (!image.isEmpty()) return image
    } catch { /* 试下一个 */ }
  }
  return nativeImage.createEmpty()
}

function trayImage() {
  const image = appIcon()
  return image.isEmpty() ? image : image.resize({ width: 18, height: 18, quality: 'best' })
}

// ---------------------------------------------------------------- 插件清单

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** 随 DSH 内置、不作为用户插件展示的 bundle。 */
const BUILTIN_BUNDLES = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])

/**
 * 客户端启动的服务用的是 DSH 的哪个 profile。
 *
 * `dsh web` 就是 `dsh --profile web`，所以插件命令必须对着同一个 profile 操作；
 * 早先这里在插件命令里写死了 'web'，两处一旦不同步（例如以后换成别的模板），
 * 插件面板就会改到一个服务根本不读的 profile 上。
 */
const PROFILE_NAME = 'web'

/**
 * 列出已启用的插件：以 profile 清单的 dsh.profile.bundles 为准
 * （这才是真正生效的层），并附带 dependencies 里记录到的来源。
 */
function listPlugins() {
  const dir = profileDir(dshHome())
  const manifest = readJson(path.join(dir, 'package.json'))
  if (!manifest) return []

  const runtime = resolveRuntime()
  const names = new Set()
  for (const name of manifest.dsh?.profile?.bundles || []) names.add(name)
  for (const name of Object.keys(manifest.dependencies || {})) names.add(name)
  for (const name of BUILTIN_BUNDLES) names.delete(name)

  return [...names].map((name) => {
    const packageDir = resolvePackageDir(name, { dshRoot: runtime.dshRoot, profile: dir })
    const pkg = packageDir ? readJson(path.join(packageDir, 'package.json')) : undefined
    return {
      name,
      spec: manifest.dependencies?.[name] || '随包分发',
      version: pkg?.version || null,
      bundle: Boolean(pkg?.dsh?.bundle?.patch),
      // 随包分发的插件：界面上的「安装」要按 link: 装回随包源码，而不是去 registry 找
      bundled: BUNDLED_PLUGINS.includes(name),
      // 客户端界面用它把「宠物」这一项标出来（换过名的历史字段，前端仍在读）
      whale: name === PET_NAME,
      present: Boolean(packageDir),
    }
  })
}

/** 启动服务前准备运行环境：确保 profile 存在且已启用随包插件。 */
/**
 * 清掉被取代的旧插件：从 profile 的 bundles 里摘掉，并删除它的目录。
 *
 * 为什么必须做：`dsh-whale-widget` 改名成 `dsh-desktop-pet` 之后，老用户的 profile
 * 里仍留着旧插件且是启用状态——两个插件都往页面注入挂件，结果屏幕上出现两个小鲸鱼。
 * 只改 bundles 不删目录也不够：bundles 是「加载清单」，但插件目录还在的话
 * 用户手动 `dsh plugin add` 或某些回退路径仍可能把它捡回来。
 *
 * 只删我们**确知**是自己分发过的名字（LEGACY_PLUGIN_NAMES），不做任何模糊匹配。
 *
 * @param {string} dir profile 目录
 * @returns {{removed:string[], failed:string[]}}
 */
function removeLegacyPlugins(dir) {
  const removed = []
  const failed = []
  for (const name of LEGACY_PLUGIN_NAMES) {
    let touched = false

    // 1) 从 bundles 摘掉
    const manifestPath = path.join(dir, 'package.json')
    try {
      const manifest = readJson(manifestPath)
      const bundles = manifest?.dsh?.profile?.bundles
      if (Array.isArray(bundles) && bundles.includes(name)) {
        manifest.dsh.profile.bundles = bundles.filter((entry) => entry !== name)
        // 顺手清掉 dependencies 里的声明，否则 pnpm 下次还会去装
        if (manifest.dependencies && name in manifest.dependencies) delete manifest.dependencies[name]
        fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
        touched = true
      }
    } catch (error) {
      failed.push(`${name}(bundles: ${error?.message || error})`)
      continue
    }

    // 2) 删掉插件目录（只在确实存在时动手）
    //    用 removePathSafely：profile 里可能是指向仓库源码的 junction，
    //    直接 rmSync 会穿进去把源码删光。
    const target = path.join(dir, 'node_modules', name)
    if (fs.existsSync(target)) {
      if (removePathSafely(target, dir)) {
        touched = true
      } else {
        failed.push(`${name}(目录被占用或指向外部)`)
        continue
      }
    }

    if (touched) removed.push(name)
  }
  return { removed, failed }
}

/**
 * 摘掉指向「目录已经不在」的本地链接依赖（`link:` / `file:`）。
 *
 * 为什么必须做：profile 清单里只要留着一个死链，`dsh plugin add/remove/update`
 * 的收尾步骤（把新装上的 bundle 并进 dsh.profile.bundles）就会在解析阶段抛错：
 *   Error: dsh: cannot resolve profile bundle "xxx" ...
 * pnpm 那一步其实已经装成功了，但命令以 1 退出，客户端只能显示失败——
 * 而且此后**装什么都失败**，看起来就是「安装插件功能坏了」。
 * 这类死链的成因都是环境变动：开发副本被清理、目录被挪走、盘符变了。
 *
 * 改清单前先留一份 `.bak-before-prune-<时间>`，事后可以照着恢复。
 *
 * @param {string} dir profile 目录
 * @returns {string[]} 被摘掉的包名
 */
function pruneDeadLinkDependencies(dir) {
  const manifestPath = path.join(dir, 'package.json')
  const manifest = readJson(manifestPath)
  const dependencies = manifest?.dependencies
  if (!dependencies || typeof dependencies !== 'object') return []

  const dead = []
  for (const [name, spec] of Object.entries(dependencies)) {
    const match = /^(?:link|file):(.+)$/i.exec(String(spec).trim())
    if (!match) continue
    const target = path.resolve(dir, match[1])
    if (fs.existsSync(path.join(target, 'package.json'))) continue
    dead.push(name)
  }
  if (dead.length === 0) return []

  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    fs.copyFileSync(manifestPath, `${manifestPath}.bak-before-prune-${stamp}`)
  } catch {
    // 备份失败也要继续：不摘掉死链，插件就永远装不上
  }

  for (const name of dead) delete dependencies[name]
  const bundles = manifest.dsh?.profile?.bundles
  if (Array.isArray(bundles)) {
    manifest.dsh.profile.bundles = bundles.filter((entry) => !dead.includes(entry))
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return dead
}

function prepareEnvironment() {
  const dir = profileDir(dshHome())
  const runtime = resolveRuntime()

  // 先给随包 DSH 落地运行时补丁，再让服务进程起来（补丁只对下一次启动生效）。
  // 装在 Program Files 时目录只读，打不上也不要紧：界面自检会兜底恢复。
  applyRuntimePatches(runtime)

  // 先清旧的，再装新的：这样即使清理失败也不会把新插件顶掉
  const legacy = removeLegacyPlugins(dir)
  if (legacy.removed.length > 0) {
    logger.info(tr('log.legacyPluginRemoved', { names: legacy.removed.join(', ') }))
  }
  for (const failure of legacy.failed) {
    logger.error(tr('log.legacyPluginRemoveFailed', { detail: failure }))
  }

  // 用户显式卸掉的随包插件不参与「确保存在」，并在确保之后真正摘掉，
  // 否则插件面板里的卸载会在下次启动被撤销。
  const disabled = config.all().disabledPlugins || []
  const plugins = BUNDLED_PLUGINS
    .filter((name) => !disabled.includes(name))
    .map((name) => ({ name, sourceDir: bundledPluginDir(name) }))
  const result = ensureProfile({
    dir,
    plugins,
    log: (key, params) => logger.info(tr(key, params)),
  })
  if (disabled.length > 0) {
    const applied = disablePlugins(dir, disabled)
    if (applied.changed) {
      logger.info(tr('log.pluginDisabled', { names: applied.removed.join(', ') || disabled.join(', ') }))
    }
  }
  for (const { name, sourceDir } of plugins) {
    if (!sourceDir) {
      logger.error(tr('log.pluginSourceMissing', { name }))
    } else if (!resolvePackageDir(name, { dshRoot: runtime.dshRoot, profile: dir })) {
      logger.error(tr('log.pluginNotInstalled', { name }))
    }
  }
  return { ...result, runtime: runtime.mode, legacy }
}

/**
 * 给随包 DSH 打运行时补丁（幂等，启动时跑一次）。
 * 见 lib/vendor-patch.js —— 目前只有「会话日志页 dispose 之后状态停在 loading」这一条。
 * @param {{dshRoot?: string}} runtime resolveRuntime() 的结果
 */
function applyRuntimePatches(runtime) {
  if (!runtime || !runtime.dshRoot) return
  const outcome = applyDshPatches(runtime.dshRoot, (message) => logger.info(tr('log.runtimePatch', { detail: message })))
  if (outcome.applied > 0) {
    logger.info(tr('log.runtimePatched', { count: String(outcome.applied) }))
  }
}

// ---------------------------------------------------------------- 状态

/** 生效的界面语言：显式配置优先，否则跟随系统语言。 */
function effectiveLanguage() {
  const configured = config.all().language
  if (configured) return normalizeLanguage(configured)
  return String(app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/** 当前语言的取词。 */
function tr(key, params) {
  return t(effectiveLanguage(), key, params)
}

/**
 * 当前应显示的界面形态。
 * 自动模式跟随服务状态；手动模式用用户选定的形态（未选过则按状态推导一次）。
 * 'bubble'（便携悬浮窗）只能手动选——它跟服务状态无关，自动推导不出来。
 * @param {string} state - 服务状态
 * @returns {'bar'|'console'|'bubble'}
 */
function currentSurface(state) {
  const derived = surfaceForState(state)
  if (config.all().autoSurface) return derived
  if (sessionSurface === 'bar' || sessionSurface === 'console' || sessionSurface === 'bubble') {
    return sessionSurface
  }
  return 'console'
}

/** 把当前语言同步给 DSH 自身（写 $DSH_HOME/settings.yaml 的 locale.preference）。 */
function syncLanguageToDsh() {
  try {
    const entry = languageEntry(effectiveLanguage())
    const result = writeDshLanguage(dshHome(), entry.dsh)
    if (result.changed) logger.info(tr('log.languageSynced', { language: entry.dsh, file: result.file }))
  } catch (error) {
    logger.error(tr('log.languageSyncFailed', { message: error?.message || error }))
  }
}

function fullState() {
  const project = config.activeProject()
  const serverSnapshot = server ? server.snapshot() : { state: 'stopped' }
  return {
    server: serverSnapshot,
    startup: startupSnapshot(),
    // 界面形态：默认启动先进入控制台页面；开启自动模式时跟随服务状态
    surface: currentSurface(serverSnapshot.state),
    // 悬浮栏当前在窗口里的左上角坐标。
    // 渲染层不知道这个值（它是子视图，自身坐标恒从 0,0 起算），而拖动需要绝对坐标，
    // 所以由主进程算好推给它——拖动时以它为基准加鼠标位移。
    overlayPos: (() => {
      if (!overlayView || overlayView.webContents.isDestroyed()) return null
      const bounds = overlayView.getBounds()
      return { x: bounds.x, y: bounds.y }
    })(),
    themes: themeList(),
    language: effectiveLanguage(),
    languages: LANGUAGES.map((language) => ({ id: language.id, label: language.label })),
    config: config.all(),
    project,
    balance,
    plugins: listPlugins(),
    resolved: (() => {
      const runtime = resolveRuntime()
      return {
        runtime: runtime.mode,
        node: runtime.nodeBin || findNodeBin(),
        dsh: runtime.dshBin || findDshBin(),
        whaleAssets: findWhaleAssets() || null,
        dshHome: dshHome(),
        uiUrl: project ? `http://127.0.0.1:${project.port}/` : null,
      }
    })(),
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    versions: { electron: process.versions.electron, node: process.versions.node },
  }
}

/**
 * 主进程侧的当前形态。
 * 必须与 fullState() 用同一个来源——曾经这里直接用 surfaceForState()，
 * 忽略了手动选择，导致「渲染层按控制台铺满、视图 bounds 却还是悬浮条大小」，
 * 界面被挤在右上角一小块且无法操作。
 * @returns {'bar'|'console'}
 */
function activeSurface() {
  return currentSurface(server ? server.snapshot().state : 'stopped')
}

function pushState() {
  const nextSurface = activeSurface()
  const surfaceChanged = nextSurface !== surface
  let previous = surface
  if (surfaceChanged) {
    previous = surface
    surface = nextSurface
    syncOverlayBackground()
  }
  const snapshot = fullState()
  if (overlayView && !overlayView.webContents.isDestroyed()) {
    overlayView.webContents.send('state', snapshot)
  }
  if (surfaceChanged) {
    // 形态切换立刻重排：控制台铺满窗口，悬浮条锚定右上角
    if (mainWindow && !mainWindow.isDestroyed()) layoutViews()
    // 悬浮窗形态要换成另一个窗口来承载
    applySurfaceWindows(previous, nextSurface)
  }
  if (bubbleWindow && !bubbleWindow.isDestroyed()) {
    bubbleWindow.webContents.send('state', snapshot)
  }
  updateTray()
}

/**
 * 定时刷新托盘：菜单里那一行「已运行 Xh Ym」要跟着时间走。
 *
 * 为什么需要定时器：托盘菜单是静态的，`Menu.buildFromTemplate()` 之后文字就定死了，
 * 不会自己更新。重建一个 Menu 很便宜（就几个 label），所以按 tick 重建即可。
 *
 * 30 秒是折中：分钟内足够准，又不会频繁打扰系统。
 */
const TRAY_TICK_MS = 30 * 1000
let trayTicker = null

function startTrayTicker() {
  if (trayTicker) return
  trayTicker = setInterval(() => {
    // 服务没在跑时 startedAt 是 0，菜单里不会出现这一行，也就没必要空转
    if (!server || !server.snapshot().startedAt) return
    updateTray()
  }, TRAY_TICK_MS)
  // 别让这个定时器拖住进程退出
  trayTicker.unref?.()
}

function stopTrayTicker() {
  if (!trayTicker) return
  clearInterval(trayTicker)
  trayTicker = null
}

function sendOverlay(command) {
  if (overlayView && !overlayView.webContents.isDestroyed()) {
    overlayView.webContents.send('overlay:command', command)
  }
}

function themePageBg(themeId) {
  const theme = getTheme(themeId || (config && config.all().theme))
  return (theme && theme.palette && theme.palette.pageBg) || '#FFFFFF'
}

/** 根据当前形态切换叠加视图底色：控制台铺满窗口用不透明主题底色（杜绝闪白），悬浮条保持透明。 */
function syncOverlayBackground(themeId) {
  if (!overlayView || overlayView.webContents.isDestroyed()) return
  const bg = activeSurface() === 'console' ? themePageBg(themeId) : '#00000000'
  overlayView.setBackgroundColor(bg)
}

/** 同步窗口、DSH 视图与原生控件明暗基底，避免深色主题打开选项/控制台或下拉菜单时闪白。 */
function syncWindowBackground(themeId) {
  const theme = getTheme(themeId || (config && config.all().theme))
  const bg = themePageBg(themeId)
  if (nativeTheme) {
    nativeTheme.themeSource = theme && theme.colorScheme === 'dark' ? 'dark' : 'light'
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(bg)
  if (dshView) dshView.setBackgroundColor(bg)
  syncOverlayBackground(themeId)
}

/** 把客户端主题同步给 DSH 侧：主题包读 $DSH_HOME/.dsh-theme.json，注入的页面脚本轮询后应用。 */
function syncThemeToDsh(themeId) {
  const id = normalizeThemeId(themeId)
  syncWindowBackground(id)
  try {
    const file = path.join(dshHome(), '.dsh-theme.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ theme: id, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    logger.info(tr('log.themeSynced', { theme: id }))
  } catch (error) {
    logger.error(tr('log.themeSyncFailed', { message: error?.message || error }))
  }
}

/**
 * 标记录拖动正在进行，并续上兜底计时器。
 *
 * 拖动中渲染层每帧都会上报位移；任何一次上报都会把计时器往后推。
 * 一旦指针事件丢失（指针移出窗口后抬起、渲染进程崩），计时器兜底解冻，
 * 免得视图几何被永久冻住。
 */
function markOverlayDragging() {
  if (!overlayDrag) overlayDrag = { timer: null }
  if (overlayDrag.timer) clearTimeout(overlayDrag.timer)
  overlayDrag.timer = setTimeout(() => { overlayDrag = null }, DRAG_IDLE_MS)
  if (overlayDrag.timer.unref) overlayDrag.timer.unref()
}

/** 拖动结束：解冻，并按当前真实内容尺寸重新摆一次。 */
function endOverlayDragging() {
  if (!overlayDrag) return
  if (overlayDrag.timer) clearTimeout(overlayDrag.timer)
  overlayDrag = null
  if (mainWindow && !mainWindow.isDestroyed()) positionOverlay(...mainWindow.getContentSize())
}

// ---------------------------------------------------------------- 视图布局

function layoutViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const [width, height] = mainWindow.getContentSize()
  if (dshView) dshView.setBounds({ x: 0, y: 0, width, height })
  positionOverlay(width, height)
}

/**
 * 定位悬浮选项栏。
 *
 * 两种位置来源：
 *   - 默认锚定**右上角**（避开右下角的桌面宠物）
 *   - 用户拖过之后，用记下来的 `overlayPos`（相对窗口左上角的偏移）
 *
 * 拖动位置会做**边界收敛**：窗口缩小后原来的坐标可能把面板挤出去，
 * 所以每次都把 x/y 夹回可视范围，而不是只依赖拖动那一刻的合法性。
 */
function positionOverlay(windowWidth, windowHeight) {
  if (!overlayView) return
  // 拖动中：几何尺寸冻结，位置由 overlay:move 每帧直接设置，这里不要插手
  if (overlayDrag) return
  // 控制台形态：叠加视图铺满窗口（内容本来就要占满，也不需要点击穿透）
  if (activeSurface() === 'console') {
    overlayView.setBounds({ x: 0, y: 0, width: windowWidth, height: windowHeight })
    return
  }
  const width = Math.max(120, Math.min(overlaySize.width, windowWidth - OVERLAY_MARGIN * 2))
  const height = Math.max(40, Math.min(overlaySize.height, windowHeight - OVERLAY_MARGIN * 2))

  const saved = config.all().overlayPos
  let x
  let y
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    x = saved.x
    y = saved.y
  } else {
    // 默认右上角
    x = windowWidth - width - OVERLAY_MARGIN
    y = OVERLAY_MARGIN
  }
  // 夹回可视范围：面板必须完整可见（用户要求「整个选项栏都显示出来」）
  const maxX = Math.max(OVERLAY_MARGIN, windowWidth - width - OVERLAY_MARGIN)
  const maxY = Math.max(OVERLAY_MARGIN, windowHeight - height - OVERLAY_MARGIN)
  x = Math.min(Math.max(OVERLAY_MARGIN, x), maxX)
  y = Math.min(Math.max(OVERLAY_MARGIN, y), maxY)

  overlayView.setBounds({ x: Math.round(x), y: Math.round(y), width, height })
}

/**
 * 给承载 DSH 界面的 web view 装「链接落点」策略：外部网页交给系统默认浏览器。
 *
 * 以前这里没有 window-open 策略，Chat 里点引用链接、设置里的帮助/联系链接，
 * Electron 会用自带窗口打开网页——那个窗口没有扩展、没有站点登录态，也没有
 * 针对站点的兼容处理，不少网页会登录/支付/WebGL 显示异常。现在：
 *  - window.open / target=_blank 的外链 → shell.openExternal，并拒绝创建 Electron 窗
 *  - 同标签直接导航到外站 → 拦下并改走系统浏览器，DSH 界面不会被顶掉
 *  - DSH 自己的 loopback 页面、about:blank（账号登录弹窗）仍留在应用内
 * 规则本体在 lib/links.js（由 tools/verify-links.js 验证）。
 */
function installLinkPolicyForView(view) {
  installLinkPolicy({
    webContents: view.webContents,
    getPorts: () => {
      const ports = new Set()
      for (const project of config?.all()?.projects ?? []) {
        if (project?.port) ports.add(Number(project.port))
      }
      const active = config?.activeProject()
      if (active?.port) ports.add(Number(active.port))
      return ports
    },
    openExternal: (url) => shell.openExternal(url),
    onError: (error) => logger?.error?.(`openExternal failed: ${error?.message || error}`),
  })
}

function createWindow() {
  // 初始尺寸不能大过工作区：以前固定 1440×940，在 125%/小屏上是**窗口比屏幕大**，
  // 右边和下边（正好是输入框）会落到屏幕外，看起来就像「所有东西都到外面了」。
  const work = screen.getPrimaryDisplay().workAreaSize
  const initialBg = themePageBg()
  mainWindow = new BrowserWindow({
    width: Math.min(1440, Math.max(900, work.width - 40)),
    height: Math.min(940, Math.max(600, work.height - 40)),
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'DSH',
    icon: appIcon(),
    backgroundColor: initialBg,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  mainWindow.setMenuBarVisibility(false)
  mainWindow.on('resize', layoutViews)
  mainWindow.on('maximize', layoutViews)
  mainWindow.on('unmaximize', layoutViews)
  mainWindow.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    mainWindow.hide()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    dshView = null
    overlayView = null
  })

  // 1) DSH 本体界面（远程内容，不挂 preload）
  dshView = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  dshView.setBackgroundColor(initialBg)
  mainWindow.contentView.addChildView(dshView)
  dshView.setVisible(false)
  // Ctrl+R / F5：只重载 DSH 界面（不重启服务）。界面卡进坏状态时，
  // 用户不必去托盘退出整个客户端，按一下就能自己救回来。
  dshView.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const key = String(input.key || '')
    if (!(key === 'F5' || ((input.control || input.meta) && key.toLowerCase() === 'r'))) return
    event.preventDefault()
    reloadUi('shortcut')
  })
  // 外部网页（聊天引用、帮助/联系链接等）交给系统默认浏览器，见 installLinkPolicyForView。
  installLinkPolicyForView(dshView)

  // 2) 悬浮选项栏 / 控制台视图（最上层；控制台形态用主题底色防闪白，悬浮条形态透明）
  const initialTheme = normalizeThemeId(config.all().theme)
  const initialSurface = activeSurface()
  surface = initialSurface
  overlayView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      transparent: true,
    },
  })
  overlayView.setBackgroundColor(initialSurface === 'console' ? initialBg : '#00000000')
  overlayView.webContents.loadFile(path.join(__dirname, 'renderer', 'control.html'), {
    query: { theme: initialTheme, surface: initialSurface },
  })
  mainWindow.contentView.addChildView(overlayView)

  for (const view of [dshView, overlayView]) {
    view.webContents.setBackgroundThrottling(false)
  }

  layoutViews()
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  if (!HIDDEN) {
    mainWindow.show()
    mainWindow.focus()
  }
}

// ---------------------------------------------------------------- 便携悬浮窗

// 「便携悬浮窗」模式下整个客户端只剩两件东西：悬浮控制台 + 可以打字的气泡。
// 它用一个独立的无边框置顶小窗承载——主窗口不能改 frame，形态之间来回切会很难看。
// 提问走随包插件 dsh-quick-ask 暴露的 SSE 路由：插件在 DSH 进程内用
// sessionController 发问、用 session/event 收答案，客户端不需要碰 DSH 的内部协议。

/** 够放下控制条和几轮问答，又不至于挡住视线。 */
const BUBBLE_WIDTH = 380
const BUBBLE_HEIGHT = 540
/** 随包插件 dsh-quick-ask 的路由（GET + text/event-stream）。 */
const QUICK_PATH = '/dsh-quick/ask'
/** 气泡里最多保留多少轮，避免长期开着无限增长。 */
const QUICK_MAX_TURNS = 40

let bubbleWindow = null
/** 正在进行的提问：{ id, req }；同一时刻只允许一个。 */
let quickActive = null
/** 快速提问历史（仅内存）：气泡窗口重开时据此恢复。 */
const quickTurns = []

function createBubbleWindow() {
  if (bubbleWindow && !bubbleWindow.isDestroyed()) return bubbleWindow
  bubbleWindow = new BrowserWindow({
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    minWidth: 300,
    minHeight: 280,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'DSH',
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      transparent: true,
    },
  })
  bubbleWindow.setMenuBarVisibility(false)
  // floating 层：普通窗口之上，但不至于盖住系统对话框
  bubbleWindow.setAlwaysOnTop(true, 'floating')
  bubbleWindow.loadFile(path.join(__dirname, 'renderer', 'bubble.html'), {
    query: { theme: normalizeThemeId(config.all().theme) },
  })
  bubbleWindow.webContents.setBackgroundThrottling(false)
  bubbleWindow.on('close', (event) => {
    if (quitting) return
    // 关掉悬浮窗 = 收起，不是退出客户端
    event.preventDefault()
    bubbleWindow.hide()
  })
  bubbleWindow.on('closed', () => { bubbleWindow = null })
  return bubbleWindow
}

/**
 * 关掉便携悬浮窗：收起它，并回到「能看到 DSH 界面」的形态。
 *
 * 主窗口在悬浮窗形态下是**一直可见**的（用户要求），所以这里只收悬浮窗，
 * 并把形态从 bubble 切回 bar。之前悬浮窗的 ✕ 复用了主窗口的 app:hideWindow，
 * 结果「关悬浮窗」把主界面藏了、悬浮窗自己还在——反了。
 */
function closeBubbleWindow() {
  if (bubbleWindow && !bubbleWindow.isDestroyed()) bubbleWindow.hide()
  if (activeSurface() === 'bubble') {
    sessionSurface = 'bar'
    config.patch({ surface: 'bar' })
    pushState()          // 形态变化由 pushState 负责收悬浮窗、把主窗口叫到前面
  } else {
    showWindow()
  }
  return { ok: true }
}

/** 形态发生切换时，决定该露哪个窗口。只在真正变化时动作，避免反复抢焦点。 */
function applySurfaceWindows(previous, next) {
  if (previous === next) return
  if (next === 'bubble') {
    const win = createBubbleWindow()
    // 便携悬浮窗与主窗口并存：这里刻意不隐藏主窗口，主要界面必须一直在（用户要求）
    if (!HIDDEN && !win.isVisible()) win.showInactive()
    return
  }
  if (bubbleWindow && !bubbleWindow.isDestroyed()) bubbleWindow.hide()
  // 从悬浮窗切回来看 DSH 界面：把主窗口叫回来
  if (previous === 'bubble') showWindow()
}

function pushQuickEvent(event) {
  if (bubbleWindow && !bubbleWindow.isDestroyed()) {
    bubbleWindow.webContents.send('quick:event', event)
  }
}

function trimQuickTurns() {
  while (quickTurns.length > QUICK_MAX_TURNS) quickTurns.shift()
}

/** 历史里缩略图的最长边。 */
const SHOT_THUMB_PX = 160

/**
 * 为对话历史做一张小缩略图。
 *
 * 为什么不能直接把整张图留在 quickTurns 里：一次截图 base64 动辄 0.7–1MB，
 * 历史上限是 40 轮、每轮最多 4 张，全留在内存里能涨到上百 MB。
 * 完整图片已经发给 DSH 存在会话里了，客户端这边留一张小图便于回看就够了。
 *
 * @param {{mediaType?:string, data?:string}} shot
 * @returns {{mediaType:string, data:string, width:number, height:number}|null}
 */
function shotThumbnail(shot) {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(String(shot && shot.data || ''), 'base64'))
    if (image.isEmpty()) return null
    const size = image.getSize()
    const longest = Math.max(size.width, size.height)
    const scale = longest > SHOT_THUMB_PX ? SHOT_THUMB_PX / longest : 1
    const small = scale < 1
      ? image.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good',
      })
      : image
    return {
      mediaType: 'image/png',
      data: small.toPNG().toString('base64'),
      // 尺寸标的是**原图**的，缩略图只负责显示
      width: size.width,
      height: size.height,
    }
  } catch {
    return null
  }
}

/**
 * 向随包插件发起一次快速提问，并把 SSE 事件转发给气泡窗口。
 *
 * 带图时用 POST：图片是 base64 的几 MB，塞不进 URL，只能放请求体。
 * URL 上的查询参数（id/q/session/summary）保持不变，所以插件侧解析逻辑不用动。
 *
 * @param {string} question
 * @param {Array<{mediaType:string, data:string, name?:string}>} [images]
 * @returns {{ok:boolean, id?:string, error?:string}}
 */
function startQuickAsk(question, images = []) {
  const project = config.activeProject()
  if (!project) return { ok: false, error: tr('quick.noProject') }
  if (quickActive) return { ok: false, error: tr('quick.busy') }
  if (server.snapshot().state !== 'running' && server.snapshot().state !== 'external') {
    return { ok: false, error: tr('quick.notRunning') }
  }

  const minted = mintSessionCookie('127.0.0.1', project.port)
  if (!minted) return { ok: false, error: tr('quick.noCookie') }

  const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  // 发给 DSH 的是原图；留在历史里的只有缩略图，避免内存被 base64 撑爆
  const shots = images.map((img) => ({
    mediaType: img && img.mediaType,
    data: img && img.data,
    name: img && img.name,
  }))
  const thumbs = shots.map(shotThumbnail).filter(Boolean)
  const turn = { id, question, answer: '', summary: '', status: 'running', error: '', images: thumbs }
  quickTurns.push(turn)
  trimQuickTurns()

  // 缺省即专用会话；只有显式 active 才复用当前活跃会话。
  // 这条要和插件侧 targetSession 的判定保持一致，否则配置写歪了就会静默混进活跃对话。
  const targetMode = config.all().quickAsk.session === 'active' ? 'active' : 'dedicated'
  const query = new URLSearchParams({
    id,
    q: question,
    session: targetMode,
    summary: config.all().quickAsk.summary,
  })
  const body = shots.length ? Buffer.from(JSON.stringify({ images: shots }), 'utf8') : null
  logger.info(tr('log.quickDispatch', { session: targetMode, summary: query.get('summary') }))
  const req = http.request({
    host: '127.0.0.1',
    port: project.port,
    path: `${QUICK_PATH}?${query.toString()}`,
    method: body ? 'POST' : 'GET',
    headers: body
      ? {
        accept: 'text/event-stream',
        'x-dsh-floating-hub': '1',
        cookie: `${minted.name}=${minted.value}`,
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(body.length),
      }
      : { accept: 'text/event-stream', 'x-dsh-floating-hub': '1', cookie: `${minted.name}=${minted.value}` },
  }, (res) => {
    if (res.statusCode !== 200) {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => finishQuick(turn, {
        type: 'error',
        message: tr('quick.httpError', { status: res.statusCode, body: body.slice(0, 160) }),
      }))
      return
    }
    res.setEncoding('utf8')
    let buffer = ''
    res.on('data', (chunk) => {
      buffer += chunk
      // SSE：事件之间用空行分隔
      let at
      while ((at = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        const event = parseSse(raw)
        if (event) consumeQuickEvent(turn, event)
      }
    })
    res.on('end', () => {
      if (turn.status === 'running') finishQuick(turn, { type: 'error', message: tr('quick.closed') })
    })
  })

  req.on('error', (error) => {
    finishQuick(turn, { type: 'error', message: tr('quick.netError', { message: error.message }) })
  })
  // 带图时把 JSON 体写进去；不带图就是普通的 GET，直接把请求收尾
  if (body) req.write(body)
  req.end()
  quickActive = { id, req }
  // 事件与历史都用缩略图：渲染层只需要「显示了哪张图」，原图已经交给 DSH 了
  pushQuickEvent({ type: 'start', id, question, images: thumbs })
  return { ok: true, id }
}

function parseSse(raw) {
  let name = 'message'
  const dataLines = []
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
  }
  if (dataLines.length === 0) return null
  try {
    return { type: name, ...JSON.parse(dataLines.join('\n')) }
  } catch {
    return null
  }
}

function consumeQuickEvent(turn, event) {
  if (event.type === 'answer') {
    turn.answer = String(event.text || '')
    pushQuickEvent({ type: 'answer', id: turn.id, text: turn.answer })
    return
  }
  if (event.type === 'summary') {
    turn.summary = String(event.text || '')
    pushQuickEvent({ type: 'summary', id: turn.id, text: turn.summary })
    return
  }
  if (event.type === 'done') {
    finishQuick(turn, { type: 'done', answer: turn.answer, sessionId: event.sessionId })
    return
  }
  if (event.type === 'error') {
    finishQuick(turn, { type: 'error', message: String(event.message || tr('quick.failed')) })
  }
}

function finishQuick(turn, event) {
  if (turn.status !== 'running') return
  if (event.type === 'done') {
    turn.status = 'done'
    if (typeof event.answer === 'string' && event.answer) turn.answer = event.answer
    if (!turn.summary) turn.summary = turn.answer
    turn.sessionId = event.sessionId || ''
  } else {
    turn.status = 'failed'
    turn.error = event.message || tr('quick.failed')
  }
  quickActive = null
  pushQuickEvent({ ...event, id: turn.id })
  logger.info(tr('log.quickDone', { id: turn.id, status: turn.status }))
}

function cancelQuickAsk() {
  if (quickActive) {
    try { quickActive.req.destroy() } catch { /* 已经结束 */ }
    const turn = quickTurns.find((item) => item.id === quickActive.id)
    if (turn && turn.status === 'running') {
      turn.status = 'failed'
      turn.error = tr('quick.cancelled')
      pushQuickEvent({ type: 'error', id: turn.id, message: turn.error })
    }
    quickActive = null
  }
  return { ok: true }
}

/** 「查看完整回答」：切回能看到 DSH 界面的形态，并把窗口叫到前面。 */
function openQuickInDsh() {
  if (activeSurface() === 'bubble') {
    sessionSurface = 'bar'
    config.patch({ surface: 'bar' })
    pushState()          // 形态变化由 pushState 检测并切换窗口
  } else {
    showWindow()
  }
  return { ok: true }
}

// ---------------------------------------------------------------- 界面加载

async function authenticate(port, token) {
  if (token) return { url: uiUrl(port, token), mode: 'token' }

  const minted = mintSessionCookie('127.0.0.1', port)
  if (minted) {
    try {
      await session.fromPartition(PARTITION).cookies.set({
        url: `http://127.0.0.1:${port}/`,
        name: minted.name,
        value: minted.value,
        path: '/',
        httpOnly: true,
        sameSite: 'strict',
        expirationDate: minted.expiresAt / 1000,
      })
      logger.info(tr('log.mintedCookie', { authority: minted.authority }))
      return { url: uiUrl(port), mode: 'minted-cookie' }
    } catch (error) {
      logger.error(tr('log.cookieWriteFailed', { message: error.message }))
    }
  }
  logger.info(tr('log.anonymous'))
  return { url: uiUrl(port), mode: 'anonymous' }
}

async function loadDsh() {
  const project = config.activeProject()
  if (!project || !dshView) return
  const { url, mode } = await authenticate(project.port, server.token)
  logger.info(tr('log.loadUi', { mode, url }))
  dshView.setVisible(true)
  await dshView.webContents.loadURL(url).catch((error) => {
    logger.error(tr('log.uiLoadFailed', { message: error.message }))
  })
  // 记下这页是照着哪个服务实例加载的：服务重启后 token 会换新的，
  // 页面还连着旧的实例，界面就会停在半加载状态。
  loadedUiToken = server.token ?? null
}

/**
 * 重载 DSH 界面（不动服务、不重启客户端）。
 *
 * 这里刻意走 loadDsh() 而不是 webContents.reload()：reload 会沿用地址栏里那个
 * `?token=`，而服务重启后旧 token 已经失效（cookie 也可能过期），直接 reload
 * 可能停在 401 页面。loadDsh() 会重新签发 cookie / 取当前 token 再导航。
 */
function reloadUi(reason) {
  if (!dshView || dshView.webContents.isDestroyed()) return { ok: false }
  if (dshView.webContents.isLoading()) return { ok: false }
  const snapshot = server ? server.snapshot() : { state: 'stopped' }
  if (snapshot.state !== 'running' && snapshot.state !== 'external') return { ok: false }
  if (logger) logger.info(tr('log.uiReload', { reason: reason || 'manual' }))
  loadDsh().catch((error) => {
    if (logger) logger.error(tr('log.uiLoadFailed', { message: error?.message || error }))
  })
  return { ok: true }
}

/** 服务未运行时收起 DSH 视图，露出窗口底色，状态由悬浮栏表达。
 *  （不再有独立的「服务未运行」占位页——它在启动过程中会造成突兀的闪切。） */
function showIdle() {
  if (dshView) dshView.setVisible(false)
}

async function openUi() {
  const project = config.activeProject()
  if (!project) return
  showWindow()

  const snapshot = server.snapshot()
  if (snapshot.state === 'running' || snapshot.state === 'external') {
    await loadDsh()
    return
  }
  const probe = await probePort('127.0.0.1', project.port)
  if (probe.alive) {
    await server.refresh(project)
    await loadDsh()
    return
  }
  showIdle()
}

// ---------------------------------------------------------------- 托盘

/**
 * 格式化「DSH 已经跑了多久」。
 *
 * 只在托盘里用，所以尽量短：<1h 显示 `12m 34s`，否则 `3h 05m`，跨天再加天数。
 * 服务没跑（startedAt 为 0）时返回 null，调用方据此不显示这一行。
 *
 * @param {number} startedAt 毫秒时间戳；0 表示没在跑
 * @returns {string|null}
 */
function formatUptime(startedAt) {
  if (!startedAt) return null
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}h`
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  return `${minutes}m ${String(secs).padStart(2, '0')}s`
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return
  const project = config.activeProject()
  const snapshot = server ? server.snapshot() : { state: 'stopped' }
  const label = tr(`state.${snapshot.state}`)

  // tooltip 显示：标题 · 状态 / 端口 / 已运行多久。
  // 余额**不在这里**了——它归桌面宠物负责（气泡里能看到余额+峰谷+每轮花费），
  // 托盘再显示一遍是重复信息。这里换成运行时长，是托盘独有的、有用的信息。
  let tooltip = `${tr('app.title')} · ${label}`
  if (project) tooltip += `\n${tr('service.port', { port: project.port })}`
  const uptime = formatUptime(snapshot.startedAt)
  if (uptime) tooltip += `\n${tr('tray.uptime', { value: uptime })}`
  tray.setToolTip(tooltip)
  tray.setContextMenu(buildTrayMenu())
}

function buildTrayMenu() {
  const snapshot = server ? server.snapshot() : { state: 'stopped' }
  const busy = snapshot.state === 'starting' || snapshot.state === 'stopping'
  const active = snapshot.state === 'running' || snapshot.state === 'external'

  // 余额两行已换成「已运行多久」一行。
  //
  // 托盘菜单是**静态**的（buildFromTemplate 那一刻把文字定死），而运行时长要一直在走。
  // 所以 updateTray() 会被定时调用重建菜单（见 startUptimeTicker）。
  // 也就是说：菜单里这条时间戳最多比真实值晚一个 tick。
  const uptime = formatUptime(snapshot.startedAt)
  return Menu.buildFromTemplate([
    { label: tr('tray.status', { state: tr(`state.${snapshot.state}`) }), enabled: false },
    ...(uptime ? [{ label: tr('tray.uptime', { value: uptime }), enabled: false }] : []),
    { type: 'separator' },
    { label: tr('tray.showWindow'), click: () => openUi() },
    { label: tr('tray.toggleOverlay'), click: () => sendOverlay('toggle') },
    { label: tr('tray.reloadUi'), enabled: active, click: () => reloadUi('tray') },
    { type: 'separator' },
    { label: tr('bar.start'), enabled: !active && !busy, click: () => doStart() },
    { label: tr('bar.stop'), enabled: active && !busy, click: () => doStop() },
    { label: tr('bar.restart'), enabled: !busy, click: () => doRestart() },
    { type: 'separator' },
    {
      label: tr('tray.projects'),
      submenu: config.all().projects.map((project) => ({
        label: `${project.name}  ·  ${project.port}`,
        type: 'radio',
        checked: project.id === config.all().activeProjectId,
        click: () => switchProject(config.setActive(project.id)),
      })),
    },
    {
      label: tr('settings.openAtLogin'),
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => setOpenAtLogin(item.checked),
    },
    { type: 'separator' },
    { label: tr('tray.quit'), click: () => { quitting = true; app.quit() } },
  ])
}

function setOpenAtLogin(enabled) {
  config.patch({ openAtLogin: enabled })
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: app.isPackaged ? [] : [path.resolve(__dirname)],
  })
  pushState()
}

function createTray() {
  if (HIDDEN) return
  tray = new Tray(trayImage())
  tray.setToolTip(tr('app.title'))
  tray.setContextMenu(buildTrayMenu())
  tray.on('click', () => openUi())
  tray.on('double-click', () => sendOverlay('toggle'))
  // 托盘里的「已运行 X」要一直走，靠这个定时器重建菜单
  startTrayTicker()
}

// ---------------------------------------------------------------- 服务控制

function maybeEnterDshAfterStart() {
  if (!config.all().openUiOnStart || HIDDEN) return
  if (activeSurface() !== 'console') return
  // 留 650ms 让用户看清进度条到 100% 就绪，再平滑切入 DSH 界面
  setTimeout(() => {
    const snap = server ? server.snapshot() : { state: 'stopped' }
    if (snap.state !== 'running' && snap.state !== 'external') return
    if (activeSurface() !== 'console') return
    sessionSurface = 'bar'
    pushState()
  }, 650)
}

async function doStart({ skipPrepare = false } = {}) {
  const project = config.activeProject()
  if (!project) return { ok: false, error: tr('quick.noProject') }
  // 走我们自己的启动/重启流程时先清掉「页面属于哪个实例」的标记：
  // 流程末尾会自己 loadDsh()，不必再让 state 监听补一次重载（否则会加载两遍）。
  loadedUiToken = null
  if (!startupState.active) {
    startStartupTracking(skipPrepare ? 'probe' : 'prepare')
  }
  if (!skipPrepare) {
    setStartupPhase('prepare')
    try {
      prepareEnvironment()
    } catch (error) {
      logger.error(tr('log.envPrepFailed', { message: error.message }))
    }
  }
  const result = await server.start(project)
  pushState()
  if (result.ok) {
    setStartupPhase('loading-ui', `127.0.0.1:${project.port}`)
    await loadDsh()
    finishStartupTracking(result.external ? 'adopted' : 'ready', `127.0.0.1:${project.port}`)
    startBalancePolling()
    pushState()
    maybeEnterDshAfterStart()
  } else {
    failStartupTracking(result.error || tr('dialog.unknownError'))
    pushState()
    dialog.showErrorBox(tr('dialog.startFailed'), result.error || tr('dialog.unknownError'))
  }
  return result
}

async function doStop() {
  loadedUiToken = null
  resetStartupTracking()
  await server.stop()
  stopBalancePolling()
  balance = null
  showIdle()
  pushState()
  return { ok: true }
}

async function doRestart() {
  const project = config.activeProject()
  if (!project) return { ok: false, error: tr('quick.noProject') }
  loadedUiToken = null
  stopBalancePolling()
  startStartupTracking('prepare')
  const result = await server.restart(project)
  pushState()
  if (result.ok) {
    setStartupPhase('loading-ui', `127.0.0.1:${project.port}`)
    await loadDsh()
    finishStartupTracking(result.external ? 'adopted' : 'ready', `127.0.0.1:${project.port}`)
    startBalancePolling()
    pushState()
    maybeEnterDshAfterStart()
  } else {
    failStartupTracking(result.error || tr('dialog.unknownError'))
    pushState()
  }
  return result
}

async function switchProject(project) {
  // 只有「由本客户端启动」的服务才停掉；接管来的外部实例保持不动
  if (server.snapshot().state === 'running') await server.stop()
  await server.refresh(project)
  const snapshot = server.snapshot()
  if (snapshot.state === 'running' || snapshot.state === 'external') {
    await loadDsh()
    finishStartupTracking(snapshot.state === 'external' ? 'adopted' : 'ready', `127.0.0.1:${project.port}`)
  } else {
    resetStartupTracking()
    showIdle()
    stopBalancePolling()
    balance = null
  }
  pushState()
  return project
}

// ---------------------------------------------------------------- 余额轮询

function broadcastBalance() {
  if (overlayView && !overlayView.webContents.isDestroyed()) {
    overlayView.webContents.send('balance', balance)
  }
  if (bubbleWindow && !bubbleWindow.isDestroyed()) {
    bubbleWindow.webContents.send('balance', balance)
  }
}

function startBalancePolling() {
  stopBalancePolling()
  const tick = async () => {
    const project = config.activeProject()
    if (!project) return
    const snapshot = server.snapshot()
    if (snapshot.state !== 'running' && snapshot.state !== 'external') {
      balance = null
    } else {
      const data = await fetchJson(`http://127.0.0.1:${project.port}/dsh-pet/balance.json`)
      balance = data && data.ok ? data : null
    }
    updateTray()
    broadcastBalance()
  }
  tick()
  balanceTimer = setInterval(tick, 30_000)
}

function stopBalancePolling() {
  if (balanceTimer) clearInterval(balanceTimer)
  balanceTimer = null
}

// ---------------------------------------------------------------- 插件命令

function hasPnpm() {
  try {
    execFileSync('where', ['pnpm'], { windowsHide: true, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** 从插件命令的输出尾巴里挑一行最能说明问题的，供界面显示。 */
function lastFailureLine(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = String(lines[i]).trim()
    if (!line) continue
    if (/error|ERR_|cannot |not found|denied|ENOENT|EACCES|失败|无法/i.test(line)) return line.slice(0, 300)
  }
  const last = lines.length > 0 ? String(lines[lines.length - 1]).trim() : ''
  return last.slice(0, 300)
}

function runPluginCommand({ mode, name, spec, bundled: installBundled }) {
  return new Promise((resolve) => {
    const runtime = resolveRuntime()
    if (!runtime.dshBin || !runtime.nodeBin) {
      const error = tr('log.runtimeMissing')
      logger.error(error)
      return resolve({ ok: false, error })
    }
    // 装/卸插件走的是 `dsh plugin` → pnpm。缺 pnpm 时先给一句人话，
    // 而不是把 pnpm 的原始报错丢给用户。
    if (!hasPnpm()) {
      const error = tr('plugins.needPnpm')
      logger.error(error)
      return resolve({ ok: false, error, code: 'need-pnpm' })
    }

    const dir = profileDir(dshHome())
    const manifest = readJson(path.join(dir, 'package.json')) || {}
    const dependencies = manifest.dependencies || {}
    const bundled = BUNDLED_PLUGINS.includes(name)

    // 死链先清掉：否则 pnpm 装完之后 dsh 的收尾步骤会抛错，整条命令报失败
    const prunedLinks = pruneDeadLinkDependencies(dir)
    if (prunedLinks.length > 0) {
      logger.error(tr('log.pluginPrunedLinks', { names: prunedLinks.join(', ') }))
    }

    // 逐模式校验：错误要在这里拦下，别让它变成 pnpm 的一行天书
    let args
    if (mode === 'install') {
      let target = String(spec || '').trim()
      // 「装回随包插件」：它没有发布到 npm，按包名去 registry 找必然 404，
      // 所以直接用随包源码目录作为 link: 目标。
      if (installBundled) {
        const source = bundledPluginDir(name)
        if (!source) return resolve({ ok: false, error: tr('log.pluginSourceMissing', { name }) })
        target = `link:${source}`
      }
      if (!target) return resolve({ ok: false, error: tr('plugins.needSpec'), code: 'need-spec' })
      args = ['plugin', '--profile', PROFILE_NAME, 'add', target]
    } else if (mode === 'update') {
      if (!name) return resolve({ ok: false, error: tr('plugins.needName'), code: 'need-name' })
      // 随包分发的插件写成 link: 指向安装目录，pnpm update 对链接依赖无从下手；
      // 它们的「更新」其实是升级客户端，这里直接说清楚。
      const declared = String(dependencies[name] || '')
      if (/^(?:link|file):/i.test(declared)) {
        return resolve({ ok: false, error: tr('plugins.bundledUpdate'), code: 'bundled', bundled: true })
      }
      args = ['plugin', '--profile', PROFILE_NAME, 'update', name]
    } else if (mode === 'remove') {
      if (!name) return resolve({ ok: false, error: tr('plugins.needName'), code: 'need-name' })
      // 随包插件由客户端直接复制进 profile（只写 bundles，没写进 dependencies），
      // `dsh plugin remove` 走 pnpm 时会报「not in dependencies」而失败。
      // 这种情况直接按客户端自己的摘除逻辑处理：从 bundles / patch / node_modules 摘掉，
      // 还是随包插件的就记进 disabledPlugins（下次启动不再装回来）。
      const declared = String(dependencies[name] || '')
      const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : []
      if (!declared && bundles.includes(name)) {
        try {
          disablePlugins(dir, [name])
        } catch {
          // 目录被占用就先只改清单；下次启动的 ensureProfile 会再兜底
        }
        const disabled = new Set(config.all().disabledPlugins || [])
        if (bundled) disabled.add(name)
        config.patch({ disabledPlugins: [...disabled] })
        pushState()
        logger.info(tr('log.pluginRemovedDirectly', { name }))
        return resolve({ ok: true, code: 0, direct: true })
      }
      args = ['plugin', '--profile', PROFILE_NAME, 'remove', name]
    } else {
      return resolve({ ok: false, error: `未知操作：${mode}` })
    }

    const fullArgs = [...runtime.nodeArgs, runtime.dshBin, ...args]
    logger.info(tr('log.exec', { command: `${runtime.nodeBin} ${fullArgs.join(' ')}` }))
    const child = spawn(runtime.nodeBin, fullArgs, {
      cwd: config.activeProject()?.cwd || undefined,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // 不要注入 GIT_CONFIG_* 这类名字含 KEY/TOKEN/SECRET 的变量：
      // dsh-subprocess 会按 /KEY|PASSWORD|SECRET|TOKEN/i 清洗子进程环境，
      // GIT_CONFIG_KEY_n 会被丢掉而 GIT_CONFIG_COUNT/VALUE_n 留下，
      // git 随即报 "missing config key GIT_CONFIG_KEY_n" 并拒绝执行任何命令。
      env: {
        ...process.env,
        ...runtime.env,
      },
    })
    // 留一份输出尾巴：失败时界面要能说出「为什么」，不能只显示一个 code
    const tail = []
    const remember = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue
        tail.push(line)
        if (tail.length > 12) tail.shift()
      }
    }
    child.stdout.on('data', (chunk) => {
      logger.write('plugin', String(chunk))
      remember(chunk)
    })
    child.stderr.on('data', (chunk) => {
      logger.write('plugin', String(chunk))
      remember(chunk)
    })
    child.on('error', (error) => {
      logger.error(tr('log.pluginSpawnFailed', { message: error.message }))
      resolve({ ok: false, error: error.message })
    })
    child.on('exit', (code) => {
      logger.info(tr('log.pluginFinished', { code }))
      const ok = code === 0
      if (ok) {
        // 记住用户的卸载/重装意图：随包插件每次启动都会被「确保存在」，
        // 没有这份名单，卸载在下次启动就会被撤销。
        try {
          const disabled = new Set(config.all().disabledPlugins || [])
          // 只有随包分发的插件需要这份名单：它们每次启动都会被「确保存在」。
          // 普通 npm 插件卸载后 pnpm 已经把它从清单里删了，不需要额外记。
          if (mode === 'remove' && bundled) disabled.add(name)
          if (mode === 'install') {
            const target = String(spec || '').trim().replace(/^.*[\\/]/, '')
            for (const known of [name, spec, target]) if (known) disabled.delete(known)
          }
          config.patch({ disabledPlugins: [...disabled] })
        } catch (error) {
          logger.error(tr('log.pluginStateSaveFailed', { message: error?.message || error }))
        }
        // 卸载随包插件时，pnpm 已经把它从清单里摘掉了；这里再兜一次目录与 patch，
        // 免得残留一个「目录还在、bundles 里没有」的半状态。
        if (bundled) {
          try {
            disablePlugins(dir, config.all().disabledPlugins || [])
          } catch {
            // 目录被占用就等下次启动
          }
        }
      }
      pushState()
      resolve({ ok, code, detail: ok ? undefined : lastFailureLine(tail) })
    })
  })
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('state:get', () => fullState())
  ipcMain.handle('i18n:messages', () => ({
    language: effectiveLanguage(),
    messages: messagesFor(effectiveLanguage()),
  }))
  ipcMain.handle('app:quit', () => { quitting = true; app.quit(); return { ok: true } })
  ipcMain.handle('app:hideWindow', () => { if (mainWindow) mainWindow.hide(); return { ok: true } })
  // 悬浮窗的 ✕ 走这条：收悬浮窗、回主界面，不碰主窗口的显示状态
  ipcMain.handle('bubble:close', () => closeBubbleWindow())
  // 悬浮条上的「重新加载界面」：只重载 DSH 视图，不动服务与客户端进程
  ipcMain.handle('ui:reload', () => reloadUi('manual'))

  ipcMain.handle('server:start', () => doStart())
  ipcMain.handle('server:stop', () => doStop())
  ipcMain.handle('server:restart', () => doRestart())
  ipcMain.handle('server:openBrowser', async () => {
    const project = config.activeProject()
    if (!project) return { ok: false }
    const { url } = await authenticate(project.port, server.token)
    await shell.openExternal(url)
    return { ok: true }
  })

  ipcMain.handle('config:patch', (_event, patch) => {
    config.patch(patch || {})
    if (patch && 'openAtLogin' in patch) setOpenAtLogin(Boolean(patch.openAtLogin))

    if (patch && 'theme' in patch) syncThemeToDsh(config.all().theme)
    // 语言：一次切换同时作用于本客户端（渲染层重新取词）与 DSH 自身
    if (patch && 'language' in patch) syncLanguageToDsh()
    pushState()
    return config.all()
  })

  ipcMain.handle('project:setActive', (_event, id) => switchProject(config.setActive(id)))

  /**
   * 切换界面形态。手动切换隐含「我要自己控制」，因此会同时关掉自动切换，
   * 否则下一次服务状态变化就会把它顶回去。设置里的开关可以再打开自动模式。
   */
  ipcMain.handle('surface:set', (_event, value) => {
    const state = server ? server.snapshot().state : 'stopped'
    let next
    if (value === 'toggle') next = currentSurface(state) === 'console' ? 'bar' : 'console'
    else if (value === 'bubble') next = 'bubble'
    else if (value === 'console') next = 'console'
    else next = 'bar'
    sessionSurface = next
    config.patch({ surface: next, autoSurface: false })
    pushState()
    return next
  })

  // ---------------------------------------------------------- 便携悬浮窗

  /**
   * 截图。'region' 先弹全屏框选层，'full' 直接抓整个显示器。
   * 返回的 image 已经是 DSH 能直接吃的图片 part（尺寸与体积都裁剪过）。
   */
  ipcMain.handle('screen:capture', async (_event, payload) => {
    const mode = payload && payload.mode === 'full' ? 'full' : 'region'
    const result = await capture({ mode, hint: tr('shot.selectHint') })
    if (result.ok || result.canceled) return result
    logger.warn(tr('shot.failed', { message: result.error }))
    return { ok: false, error: tr('shot.failed', { message: result.error }) }
  })

  ipcMain.handle('quick:ask', (_event, payload) => {
    const question = String(payload?.question || '').trim()
    const images = Array.isArray(payload?.images) ? payload.images : []
    // 允许「只发图不问字」：DSH 的 prompt 接受「至少一个非空文本 part 或附件」
    if (!question && !images.length) return { ok: false, error: tr('quick.emptyQuestion') }
    return startQuickAsk(question, images)
  })
  ipcMain.handle('quick:cancel', () => cancelQuickAsk())
  ipcMain.handle('quick:history', () => quickTurns)
  ipcMain.handle('quick:openInDsh', () => openQuickInDsh())

  ipcMain.handle('project:upsert', async (_event, project) => {
    const saved = config.upsertProject(project || {})
    if (saved.id === config.all().activeProjectId) await switchProject(saved)
    else pushState()
    return saved
  })

  ipcMain.handle('project:remove', async (_event, id) => {
    const ok = config.removeProject(id)
    await switchProject(config.activeProject())
    return { ok }
  })

  ipcMain.handle('dialog:pickDirectory', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: tr('dialog.pickDirectory'),
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('logs:tail', () => logger.tail(500))
  ipcMain.handle('logs:clear', () => { logger.clear(); return { ok: true } })
  ipcMain.handle('logs:openFile', async () => { await shell.openPath(logger.file); return { ok: true } })

  ipcMain.handle('plugins:list', () => listPlugins())
  ipcMain.handle('plugin:run', (_event, payload) => runPluginCommand(payload || {}))

  ipcMain.handle('balance:refresh', async () => {
    const project = config.activeProject()
    if (!project) return null
    const data = await fetchJson(`http://127.0.0.1:${project.port}/dsh-pet/balance.json`)
    balance = data && data.ok ? data : null
    updateTray()
    broadcastBalance()
    return balance
  })

  /** 悬浮栏上报自身内容尺寸；主进程据此精确设置视图大小，
   *  面板以外的区域因此仍能正常点击到下面的 DSH 界面。 */
  ipcMain.handle('overlay:resize', (_event, size) => {
    // 控制台形态由主进程铺满窗口，忽略上报尺寸，否则会被缩回悬浮条大小
    if (activeSurface() === 'console') return { ok: true, ignored: true }
    // 拖动中尺寸冻结：余额/耗时刷新导致的几像素宽度变化会让透明视图重排，表现就是闪
    if (overlayDrag) return { ok: true, ignored: true }
    const width = Math.max(40, Math.round(Number(size?.width) || DEFAULT_OVERLAY_SIZE.width))
    const height = Math.max(40, Math.round(Number(size?.height) || DEFAULT_OVERLAY_SIZE.height))
    if (width === overlaySize.width && height === overlaySize.height) return { ok: true }
    overlaySize = { width, height }
    if (mainWindow && !mainWindow.isDestroyed()) positionOverlay(...mainWindow.getContentSize())
    return { ok: true }
  })

  /**
   * 悬浮栏拖动。
   *
   * 渲染层只上报**鼠标位移**（dx/dy），主进程拿自己那份真实 bounds 做基准算新位置。
   *
   * 为什么不传绝对坐标：渲染层是子视图，自身坐标系恒从 0,0 起算，它拿不到
   * 「面板在窗口里的哪个位置」。之前让它用 state.overlayPos 做基准，那个值是
   * pushState() 时算的、拖动过程中不更新，所以第二次拖动会从过期坐标算起、
   * 位置越拖越偏。改成传位移后，基准永远取主进程**当下**的 bounds，不会过期。
   *
   * pos 里带 mode：
   *   'drag'  —— 拖动中，按位移移动
   *   'reset' —— 双击复位，回到右上角
   */
  /**
   * 悬浮栏拖动。
   *
   * 渲染层只上报**鼠标位移**（dx/dy 增量），主进程拿自己那份真实 bounds 做基准
   * 算新位置。
   *
   * 为什么不传绝对坐标：渲染层是子视图，自身坐标系恒从 0,0 起算，拿不到
   * 「面板在窗口里的位置」。之前让它用 state.overlayPos 做基准，那个值是
   * pushState() 时算的、拖动过程中不更新，所以第二次拖动会从过期坐标算起、
   * 位置越拖越偏。
   *
   * 性能：拖动过程中**绝不写磁盘**。pointermove 一秒能来几十次，
   * 每次 config.patch() 都会落一次盘，直接表现就是拖动又卡又飘（实测就是这个问题）。
   * 所以 drag 阶段只改内存与 setBounds，位置在**松手那一次**（commit: true）才写盘。
   */
  function handleOverlayMove(payload) {
    if (!overlayView || overlayView.webContents.isDestroyed()) return { ok: false }
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false }
    const [windowWidth, windowHeight] = mainWindow.getContentSize()

    let x
    let y
    const mode = payload && payload.mode

    if (mode === 'reset') {
      const width = Math.max(120, Math.min(overlaySize.width, windowWidth - OVERLAY_MARGIN * 2))
      x = windowWidth - width - OVERLAY_MARGIN
      y = OVERLAY_MARGIN
    } else if (mode === 'absolute') {
      // 绝对定位：自动化测试用，也方便以后加「吸附到某角」
      x = Number(payload.x)
      y = Number(payload.y)
    } else {
      // 位移模式：基准取**当前** bounds（永远是最新的，不会过期）
      const bounds = overlayView.getBounds()
      const dx = Number(payload && payload.dx)
      const dy = Number(payload && payload.dy)
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return { ok: false }
      x = bounds.x + dx
      y = bounds.y + dy
    }

    const width = Math.max(120, Math.min(overlaySize.width, windowWidth - OVERLAY_MARGIN * 2))
    const height = Math.max(40, Math.min(overlaySize.height, windowHeight - OVERLAY_MARGIN * 2))
    const maxX = Math.max(OVERLAY_MARGIN, windowWidth - width - OVERLAY_MARGIN)
    const maxY = Math.max(OVERLAY_MARGIN, windowHeight - height - OVERLAY_MARGIN)
    const clamped = {
      x: Math.round(Math.min(Math.max(OVERLAY_MARGIN, x), maxX)),
      y: Math.round(Math.min(Math.max(OVERLAY_MARGIN, y), maxY)),
    }

    // 位置先落到内存（拖动期间读配置的地方要用），但**不写盘**
    config.all().overlayPos = clamped
    // 拖动中只改位置，**尺寸一律沿用当前 bounds**，不让任何尺寸变化参与进来。
    // 位置没变就**不要碰 setBounds**：高 DPI 下（如 200%）一串 pointermove 常常落到
    // 同一个整数 DIP 坐标，对透明视图重复下发同样的 setBounds 仍会触发合成器搬运，
    // 一秒几十次就是肉眼看到的闪烁。
    const current = overlayView.getBounds()
    if (current.x !== clamped.x || current.y !== clamped.y) {
      overlayView.setBounds({ ...current, x: clamped.x, y: clamped.y })
    }

    // 只有松手（或复位）那一次才落盘
    if (!payload || payload.commit !== false) {
      endOverlayDragging()
      config.save()
    } else {
      markOverlayDragging()
    }
    return { ok: true, pos: clamped }
  }

  ipcMain.handle('overlay:move', (_event, payload) => handleOverlayMove(payload))
  ipcMain.handle('overlay:resetPos', () => handleOverlayMove({ mode: 'reset' }))
}

// ---------------------------------------------------------------- 生命周期

app.on('second-instance', () => openUi())

app.whenReady().then(async () => {
  config = new Config(app.getPath('userData'))
  logger = new Logger(path.join(app.getPath('logs'), 'dsh-client.log'))
  // 把规范化后的配置写回文件：老配置里的非法/缺失字段就地纠正，
  // 免得「设置界面显示的值」和「实际生效的值」长期不一致。
  const normalized = config.normalize()
  if (normalized.changed && normalized.reason === 'normalized') {
    logger.info(tr('log.configNormalized'))
  }
  server = new ServerManager({ logger, tr })
  syncThemeToDsh(config.all().theme)
  // 让 DSH 的界面语言与客户端保持一致（写 settings.yaml，DSH 监听该文件即时生效）
  syncLanguageToDsh()

  server.on('state', () => {
    // 服务换了实例（重启后 token 会变）：页面还连着上一个实例，会话内容会
    // 停在加载不出来的状态。这里主动把界面重新加载到新实例上。
    const snapshot = server.snapshot()
    const alive = snapshot.state === 'running' || snapshot.state === 'external'
    if (alive && loadedUiToken !== null && snapshot.token !== loadedUiToken) {
      reloadUi('server-instance-changed')
    }
    pushState()
  })
  server.on('progress', ({ phase, detail }) => {
    if (phase === 'probe') setStartupPhase('probe', detail)
    else if (phase === 'spawn') setStartupPhase('spawn', detail)
    else if (phase === 'booting') setStartupPhase('booting', detail)
    else if (phase === 'mounting') setStartupPhase('mounting', detail)
    else if (phase === 'server-ready' || phase === 'adopted') setStartupPhase('loading-ui', detail)
    else if (phase === 'error') failStartupTracking(detail)
  })
  logger.on('line', (line) => {
    if (overlayView && !overlayView.webContents.isDestroyed()) {
      overlayView.webContents.send('log', line)
    }
  })

  app.setLoginItemSettings({
    openAtLogin: config.all().openAtLogin,
    path: process.execPath,
    args: app.isPackaged ? [] : [path.resolve(__dirname)],
  })

  registerIpc()
  createTray()
  createWindow()

  // 等控制台视图完成首帧加载（兜底 500ms）后立即展示窗口，
  // 确保客户端启动时**先进入控制台页面**，且深色主题首帧不闪白、不被后台启动阻塞。
  await new Promise((resolve) => {
    if (!overlayView || overlayView.webContents.isDestroyed() || !overlayView.webContents.isLoading()) {
      return resolve()
    }
    let settled = false
    const done = () => { if (!settled) { settled = true; resolve() } }
    overlayView.webContents.once('did-finish-load', done)
    setTimeout(done, 500)
  })
  pushState()
  if (!HIDDEN) showWindow()

  // 后台异步准备环境与服务，控制台进度条实时反馈每一阶段
  startStartupTracking('prepare')
  try {
    prepareEnvironment()
  } catch (error) {
    logger.error(tr('log.envPrepFailed', { message: error.message }))
  }

  const project = config.activeProject()
  if (project) {
    if (config.all().adoptExternal) {
      setStartupPhase('probe', `127.0.0.1:${project.port}`)
      await server.refresh(project)
      if (server.snapshot().state === 'external') {
        logger.info(tr('log.adopted', { port: project.port }))
        startBalancePolling()
      }
    }
    const snapshot = server.snapshot()
    if (snapshot.state === 'running' || snapshot.state === 'external') {
      // 后台预加载 DSH 界面，但保持停留在控制台页面，等待用户点击进入
      setStartupPhase('loading-ui', `127.0.0.1:${project.port}`)
      await loadDsh()
      finishStartupTracking(snapshot.state === 'external' ? 'adopted' : 'ready', `127.0.0.1:${project.port}`)
    } else if (config.all().autoStartOnLaunch) {
      logger.info(tr('log.autoStart'))
      await doStart({ skipPrepare: true })
    } else {
      resetStartupTracking()
      showIdle()
    }
  } else {
    resetStartupTracking()
  }

  pushState()
})

app.on('window-all-closed', () => {
  // 托盘常驻：不因窗口关闭而退出
})

app.on('before-quit', async (event) => {
  if (quitAfterStop) return
  quitting = true
  stopBalancePolling()
  stopStartupTicker()
  if (config.all().stopServerOnQuit && server && server.child) {
    event.preventDefault()
    quitAfterStop = true
    await server.dispose({ kill: true })
    logger.info(tr('log.stoppedByClient'))
    app.quit()
  }
})

process.on('uncaughtException', (error) => {
  if (logger) logger.error(tr('log.uncaught', { message: error?.stack || error?.message || error }))
})
