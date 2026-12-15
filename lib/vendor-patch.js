'use strict'

// 随包 DSH 的运行时补丁。
//
// 这里只放「必须在客户端启动阶段、DSH 进程拉起之前」落到 vendor 目录里的小改动。
// 打包时 tools/stage-vendor.js 也会调用同一份逻辑，所以开发期和安装包只维护一处。
//
// 两个补丁都必须同时兼容 **未压缩**（0.2.0-rc.2）与 **压缩后**（0.2.2-rc.5+）两种
// 源码形态：上游每个版本的打包方式都可能在「好看的多行」和「一行压缩」之间跳。
//
// 用法：
//   const { applyDshPatches } = require('./vendor-patch')
//   applyDshPatches(dshRoot, (message) => logger.info(message))

const fs = require('node:fs')
const path = require('node:path')

// ---------------------------------------------------------------- 补丁 1：dispose 后的会话状态

/**
 * 修 DSH 会话日志页的状态机竞态：dispose() 之后 openState 可能永远停在 "loading"。
 *
 * `SessionLogPage.doOpen()` 一进来就把 `openState` 置成 "loading"，等远端首页返回
 * 再置成 "open"。但中途有「代际（openGeneration）检查」，dispose() 会
 * `openGeneration++` 并丢掉 events。于是「首页还在飞的时候被 dispose」
 * （切会话、释放引用、连接重建都会走到）就有：doOpen 从 stale 分支直接 return，
 * 没把 openState 置成 "open"；而 dispose() 自己又没复位 openState
 * ⇒ 这个会话实例的 openState 永远停在 "loading"。
 *
 * 界面侧 `ConversationMainPanel` 正是用 `session.openState === "loading"` 判 settling：
 * settling 下输入框不是 sticky 在底部，而是直接排在（空）内容区最上面 —— 也就是
 * 用户报的「输入框跑到最上面、下面一片空白」。刷新页面能好，是因为重建了会话实例。
 *
 * 0.2.2-rc.5 里这个洞**还在**（dispose 依旧只做 openGeneration++ / events.dispose），
 * 所以补丁继续保留；只是源码变成压缩版，锚点改成「找 dispose 尾部」而不是固定缩进。
 */
const SESSION_OPEN_MARKER = 'DSH_PATCH_SESSION_DISPOSE_COLD'
const SESSION_OPEN_PACKAGE = path.join('node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'lib', 'client.js')

/** dispose() 的特征开头：只有它带 stopObservingInbox（压缩版）。 */
const DISPOSE_HEAD = 'dispose(){this.stopObservingInbox()'
/** 未压缩形态下 dispose() 的开头（0.2.0-rc.2）。 */
const DISPOSE_HEAD_PRETTY = 'async dispose() {'
/** 两个版本 dispose 尾部都以它收尾（resync() 里同前缀但后面还跟着别的语句）。 */
const DISPOSE_TAIL = /await events\?\.dispose\(\)(;?)(\s*\})/

function patchSessionDispose(dshRoot, log) {
  const file = path.join(dshRoot, SESSION_OPEN_PACKAGE)
  if (!fs.existsSync(file)) {
    log('  跳过（不存在）：dsh-api-session-controller/lib/client.js')
    return 'missing'
  }
  const original = fs.readFileSync(file, 'utf8')
  if (original.includes(SESSION_OPEN_MARKER)) {
    log('  已打过补丁，跳过：session dispose → openState=cold')
    return 'already'
  }

  // 定位 dispose()：压缩版用 DISPOSE_HEAD，未压缩版用 DISPOSE_HEAD_PRETTY。
  const candidates = [DISPOSE_HEAD, DISPOSE_HEAD_PRETTY]
    .map((head) => ({ head, at: original.indexOf(head) }))
    .filter((entry) => entry.at >= 0)
  if (candidates.length === 0) {
    throw new Error('找不到 dispose()（session log page），DSH 版本可能又变了')
  }

  for (const { head, at } of candidates) {
    // 只看 dispose() 之后的一小段，避免误伤 resync()（同样有 events?.dispose()）
    const window = original.slice(at, at + 1400)
    const match = DISPOSE_TAIL.exec(window)
    if (!match) continue
    const insertAt = at + match.index + match[0].length - match[2].length
    // 前导分号必须留：压缩版原文是 `await events?.dispose()}`，没有分号，
    // 直接接 `this.xxx` 会变成 `dispose() this.xxx` 语法错误（真踩过：整个
    // 客户端 bundle 解析失败 → web boot 报 5 个 required entries did not activate）。
    const reset = `;/* ${SESSION_OPEN_MARKER} */`
      + 'this.openState=`cold`;this.openError=null;this.notifier.markDirty();'
    const next = original.slice(0, insertAt) + reset + original.slice(insertAt)
    // 打完必须能解析，否则宁可放弃补丁也不能把 bundle 弄坏。
    try {
      // eslint-disable-next-line no-new-func
      new Function(next)
    } catch (error) {
      throw new Error(`补丁后语法错误，已放弃：${error.message}`)
    }
    const backup = `${file}.orig`
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, original)
    fs.writeFileSync(file, next)
    log(`  已打补丁：session dispose → openState=cold（${head === DISPOSE_HEAD ? '压缩版' : '未压缩版'}）`)
    return 'patched'
  }

  throw new Error('dispose() 里找不到 events.dispose() 收尾，补丁锚点失配')
}

// ---------------------------------------------------------------- 补丁 2：较新的 job/* 事件

/**
 * 让老版本认识 `job/registered` / `job/settled`。
 *
 * 症状：老会话点开是空白正文，发消息报 `resume fail for the session`，网关原文：
 *   contains event type "job/registered" ... unknown to this harness and not marked
 *   ignorable; refusing to interpret the log — it was likely written by a newer harness
 *
 * 0.2.0-rc.2 的已知事件词表里没有这两种，会把**整份日志**拒绝解析；0.2.2-rc.5 已经内置，
 * 所以这个补丁在新版上会**自动跳过**（见下面的内置判断）。
 *
 * 词表在 4 个地方各有一份内联拷贝，必须都覆盖：
 *   dsh-session/lib/types/known-event-types.js    （共享模块）
 *   dsh-session/lib/index.js                      （打包产物，真正被 import 的那份）
 *   dsh-session-persistence-jsonl/lib/worker.cjs  （读 .jsonl.zstd 的 worker）
 *   dsh-api-session-controller/lib/client.js      （浏览器端）
 */
const JOB_EVENTS_MARKER = 'DSH_PATCH_JOB_EVENTS'
const JOB_EVENT_PACKAGES = [
  path.join('node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'types', 'known-event-types.js'),
  path.join('node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'index.js'),
  path.join('node_modules', '@deepseek-ai', 'dsh-session-persistence-jsonl', 'lib', 'worker.cjs'),
  path.join('node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'lib', 'client.js'),
]

function patchJobEventVocabulary(dshRoot, log) {
  let patched = 0
  let already = 0
  let missing = 0
  let builtIn = 0

  for (const relative of JOB_EVENT_PACKAGES) {
    const file = path.join(dshRoot, relative)
    if (!fs.existsSync(file)) {
      missing += 1
      continue
    }
    const original = fs.readFileSync(file, 'utf8')

    // 新版 DSH 已经认识这两个事件 → 不需要补，也不能重复插。
    if (original.includes(JOB_EVENTS_MARKER)) {
      already += 1
      continue
    }
    if (original.includes('job/registered')) {
      builtIn += 1
      continue
    }

    const setAt = original.indexOf('KNOWN_SESSION_EVENT_TYPES = new Set([')
    if (setAt < 0) {
      missing += 1
      continue
    }
    const tail = original.slice(setAt)
    const match = tail.match(/^([ \t]*)(['"])image\/offload\2,\s*$/m)
    if (!match) {
      missing += 1
      continue
    }
    const indent = match[1]
    const quote = match[2]
    const anchor = `${indent}${quote}image/offload${quote},`
    const replacement = [
      `${indent}// ${JOB_EVENTS_MARKER}：job/registered 与 job/settled 是较新版本 DSH 的后台任务事件。`,
      `${indent}// 旧版本读到不认识的类型会整份日志拒绝解析（会话空白正文、发消息 resume failed）。`,
      `${indent}// 它们只描述后台任务的登记/结算，跳过不影响对话重建。`,
      `${indent}${quote}job/registered${quote},`,
      `${indent}${quote}job/settled${quote},`,
      anchor,
    ].join('\n')
    const at = setAt + match.index
    const backup = `${file}.orig`
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, original)
    fs.writeFileSync(file, original.slice(0, at) + replacement + original.slice(at + anchor.length))
    patched += 1
  }

  if (patched > 0) log(`  已补事件词表 ${patched} 处（job/registered、job/settled）`)
  if (patched === 0 && builtIn > 0) log('  事件词表已内置 job/*，无需补丁')
  if (patched === 0 && already === 0 && builtIn === 0 && missing > 0) {
    throw new Error('事件词表补丁锚点全部失配，DSH 版本可能变了')
  }
  return patched > 0 ? 'patched' : 'already'
}

// ---------------------------------------------------------------- 补丁 3：requireBuiltin 加速通道

/**
 * 在已传入 `--expose-internals` 时，让 `node-addon-native-custom-loader` 优先走原生 `require(moduleId)`。
 *
 * 根因：DSH 0.2.2 的 dsh-app-boot 与 dsh-hmr 在启动阶段会调用 ~7 次
 * `node-addon-require-builtin.requireBuiltin(...)`。在 Electron 打包进程（244 MB 可执行文件）
 * 下，原生 N-API 插件每次扫描内置符号表耗时 ~170ms，合计白白拖慢启动 ~1.2 秒；
 * 而客户端运行时已显式传入 `--expose-internals`，直接 `require(moduleId)` 仅需 0.1ms。
 * 失败时自动回落到原 `binding.requireBuiltin(moduleId)`，行为 100% 兼容。
 */
const REQUIRE_BUILTIN_MARKER = 'DSH_PATCH_REQUIRE_BUILTIN_FASTPATH'
const REQUIRE_BUILTIN_PACKAGE = path.join('node_modules', 'node-addon-native-custom-loader', 'lib', 'index.js')

function patchRequireBuiltinFastPath(dshRoot, log) {
  const file = path.join(dshRoot, REQUIRE_BUILTIN_PACKAGE)
  if (!fs.existsSync(file)) {
    log('  跳过（不存在）：node-addon-native-custom-loader/lib/index.js')
    return 'missing'
  }
  const original = fs.readFileSync(file, 'utf8')
  if (original.includes(REQUIRE_BUILTIN_MARKER)) {
    log('  已打过补丁，跳过：requireBuiltin --expose-internals 加速')
    return 'already'
  }
  const anchor = /requireBuiltin\(moduleId\)\s*\{\s*return binding\.requireBuiltin\(moduleId\);/
  const match = anchor.exec(original)
  if (!match) {
    log('  跳过（锚点未命中）：node-addon-native-custom-loader/lib/index.js')
    return 'missing'
  }
  const replacement = [
    'requireBuiltin(moduleId) {',
    `            /* ${REQUIRE_BUILTIN_MARKER} */`,
    '            if (process.execArgv.includes(\'--expose-internals\')) {',
    '                try { return require(moduleId); } catch {}',
    '            }',
    '            return binding.requireBuiltin(moduleId);',
  ].join('\n')
  const next = original.slice(0, match.index) + replacement + original.slice(match.index + match[0].length)
  try {
    // eslint-disable-next-line no-new-func
    new Function(next)
  } catch (error) {
    throw new Error(`requireBuiltin 补丁语法错误，已放弃：${error.message}`)
  }
  const backup = `${file}.orig`
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, original)
  fs.writeFileSync(file, next)
  log('  已打补丁：requireBuiltin --expose-internals 加速')
  return 'patched'
}

// ---------------------------------------------------------------- 补丁 4：模型座位归属

/**
 * 让原生的 `conversation.input.model` 座位条目在「子 slot 已被别人声明」时让路。
 *
 * 背景：DSH 0.3.0 的 slot 运行时规定一个子 slot 只能有一个声明者，重复声明会抛
 *   slot "conversation.input.model.label" is already declared (by an entry in ...)
 * 并把后注册的条目整个拒掉。
 *
 * 本客户端自带 dsh-enhanced-model-support，它要接管 composer 的模型座位，
 * 并且必须由它声明 `.label` / `.options` / `.pane` 三个子 slot（0.3.0 起
 * renderSlot 只允许渲染该条目自己 children 里的 key）。原生 model-selection
 * 也声明同样三个 key，于是两边必有一边注册失败并在控制台抛错。
 *
 * 做法：把原生那条注册包一层 try/catch —— 遇到 "is already declared" 就跳过
 * 座位注册（原生插件的 /model 命令与 modelDirectories 服务不受影响）。
 * 增强插件被用户卸载时，原生仍按原样注册并声明子 slot，功能完整。
 */
const SEAT_OWNERSHIP_MARKER = 'DSH_PATCH_SEAT_OWNERSHIP'
const MODEL_SEAT_PACKAGE = path.join('node_modules', '@deepseek-ai', 'dsh-client-ui-model-selection', 'lib', 'client.js')
const SEAT_REGISTER_HEAD = 'scope.slots.inject(`conversation.input.model`,()=>scope.slots.register({'
const SEAT_REGISTER_TAIL = '},ModelSelect))'

function patchModelSeatOwnership(dshRoot, log) {
  const file = path.join(dshRoot, MODEL_SEAT_PACKAGE)
  if (!fs.existsSync(file)) {
    log('  跳过（不存在）：dsh-client-ui-model-selection/lib/client.js')
    return 'missing'
  }
  const original = fs.readFileSync(file, 'utf8')
  if (original.includes(SEAT_OWNERSHIP_MARKER)) {
    log('  已打过补丁，跳过：模型座位归属（原生让路）')
    return 'already'
  }
  const at = original.indexOf(SEAT_REGISTER_HEAD)
  if (at < 0) {
    log('  跳过（锚点未命中）：dsh-client-ui-model-selection/lib/client.js')
    return 'missing'
  }
  const end = original.indexOf(SEAT_REGISTER_TAIL, at)
  if (end < 0) {
    log('  跳过（尾锚点未命中）：dsh-client-ui-model-selection/lib/client.js')
    return 'missing'
  }
  const inner = original.slice(at + SEAT_REGISTER_HEAD.length, end)
  const replacement =
    'scope.slots.inject(`conversation.input.model`,()=>{'
    + `/* ${SEAT_OWNERSHIP_MARKER} */`
    + `const seat={${inner}};`
    + 'try{return scope.slots.register(seat,ModelSelect)}'
    + 'catch(e){if(String(e&&e.message).includes("already declared"))return()=>{};throw e}})'
  const next = original.slice(0, at) + replacement + original.slice(end + SEAT_REGISTER_TAIL.length)
  try {
    // eslint-disable-next-line no-new-func
    new Function(next)
  } catch (error) {
    throw new Error(`模型座位补丁后语法错误，已放弃：${error.message}`)
  }
  const backup = `${file}.orig`
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, original)
  fs.writeFileSync(file, next)
  log('  已打补丁：模型座位归属（原生 model-selection 让路给增强座位）')
  return 'patched'
}

// ---------------------------------------------------------------- 汇总

/**
 * 把随包 DSH 需要的运行时补丁全部应用一遍。
 *
 * 失败不抛：安装目录常常是只读的（Program Files），补丁打不上只影响「卡住要刷新」
 * 这一个体验问题，界面自检（main.js 的 startUiWatchdog）仍会兜底。
 *
 * @param {string|undefined} dshRoot
 * @param {(message: string) => void} [log]
 * @returns {{applied: number, results: Array<{patch: string, status: string}>}}
 */
function applyDshPatches(dshRoot, log = () => {}) {
  if (!dshRoot) return { applied: 0, results: [] }
  const results = []
  const run = (patch, fn) => {
    try {
      results.push({ patch, status: fn(dshRoot, log) })
    } catch (error) {
      log(`  ${patch} 打补丁失败：${error.message}`)
      results.push({ patch, status: 'failed' })
    }
  }
  run('session-open', patchSessionDispose)
  run('job-events', patchJobEventVocabulary)
  run('require-builtin-fastpath', patchRequireBuiltinFastPath)
  run('model-seat-ownership', patchModelSeatOwnership)
  return { applied: results.filter((r) => r.status === 'patched').length, results }
}

module.exports = {
  applyDshPatches,
  patchSessionDispose,
  patchJobEventVocabulary,
  patchRequireBuiltinFastPath,
  patchModelSeatOwnership,
  SESSION_OPEN_MARKER,
  JOB_EVENTS_MARKER,
  REQUIRE_BUILTIN_MARKER,
  SEAT_OWNERSHIP_MARKER,
}
