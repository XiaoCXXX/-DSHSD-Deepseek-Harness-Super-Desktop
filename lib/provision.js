'use strict'

// 首次运行时的环境准备：确保 DSH web profile 存在，并已启用随包附带的插件。
//
// 这里刻意不依赖 pnpm —— 插件包已经随安装包分发在 DSH 的 node_modules 里
// （resolveBundleDir 的安装锚点优先，能找到它），
// 因此只需要把插件名写进 profile 清单的 dsh.profile.bundles 即可生效。

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

// 与 dsh-app-boot 的 initProfile 模板保持一致
const PATCH_TEMPLATE = `# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; \`!!js\` expressions allowed).
[]
`

const PNPM_WORKSPACE = `packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false
`

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** 读纯文本（读 .dsh-content-hash 这种非 JSON 的小文件）。 */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return undefined
  }
}

/**
 * 比较版本号（形如 1.2.3 / 0.2.10-rc.1）。
 * @returns {number} a > b 返回 1，a < b 返回 -1，相等返回 0
 */
function compareVersions(a, b) {
  const parts = (value) => String(value || '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] || 0) - (y[i] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

/**
 * 算一个目录的内容指纹（所有文件的相对路径 + **内容哈希**）。
 *
 * 用途：判断「随包插件」与「profile 里那份」是不是同一份内容。
 * 只用版本号不够——开发时改了插件代码但忘了升 version，就会永远不更新。
 *
 * 为什么不能把 mtime 算进去：`fs.cpSync` 写出来的是新文件，mtime 是**复制那一刻**，
 * 和源文件的 mtime 永远不同 → 每次都判定「内容变了」→ 每次都重装（试过，确实这样）。
 * 所以只按内容算。插件目录不大（几十 KB ~ 1 MB），代价可接受；
 * 太大就退化成「路径+大小」，至少能抓住绝大多数改动。
 *
 * @param {string} dir
 * @returns {string|null}
 */
function directoryHash(dir) {
  try {
    const parts = []
    let totalBytes = 0
    const MAX_HASH_BYTES = 8 * 1024 * 1024
    const walk = (current, prefix) => {
      const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
      for (const entry of entries) {
        // 指纹文件自身不参与，否则永远算不一致
        if (entry.name === '.dsh-content-hash') continue
        const full = path.join(current, entry.name)
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) { walk(full, rel); continue }
        const stat = fs.statSync(full)
        totalBytes += stat.size
        if (totalBytes > MAX_HASH_BYTES) {
          // 太大：退化成「路径 + 大小」，不再读内容
          parts.push(`${rel}:${stat.size}`)
          continue
        }
        const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
        parts.push(`${rel}:${digest}`)
      }
    }
    walk(dir, '')
    return crypto.createHash('sha256').update(parts.join('\n')).digest('hex')
  } catch {
    return null
  }
}

/**
 * 在 profile 的 cordis.patch.yml 里补一条 insert（把纯插件挂进配置树）。
 *
 * 为什么需要：`dsh.profile.bundles` 只接受**声明了 `dsh.bundle` 的包**。
 * 纯插件（例如 thinking-slider，只有 `dsh.client`、没有 `dsh.bundle`）写进 bundles 时，
 * DSH 启动会报
 *   dsh: skipping profile bundle "thinking-slider": ... declares no dsh.bundle
 * 并且这个插件整条不激活（界面表现为「web boot: 1 entry did not activate」）。
 * 纯插件必须走 patch 的 insert —— 和手工 `dsh plugin add` 的最终形态一致。
 *
 * @returns {boolean} 是否真的改了文件
 */
function ensurePatchInsert(dir, name) {
  const file = path.join(dir, 'cordis.patch.yml')
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    text = PATCH_TEMPLATE
  }
  // 修正老版本写坏的文件：模板注释后留着 `[]`，后面又追加了 `- insert:`。
  // YAML 里这等价于「空数组后面再跟一个序列」，DSH 0.3.0 的解析器直接拒绝启动
  // （0.2.x 只是容忍了它）。把多出来的 `[]` 行删掉即可。
  text = repairEmptyArrayPlaceholder(text)
  // 已经有了就别重复插（dedupe 按 name:，容忍带引号的写法）
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`name:\\s*['"]?${escaped}['"]?\\s*$`, 'm').test(text)) {
    fs.writeFileSync(file, text, 'utf8')
    return false
  }

  const block = `- insert:\n    - id: ${name}\n      name: ${name}`
  const trimmed = text.trim()
  // 模板初始值是注释头 + `[]`（空数组）：直接往后追加会变成非法 YAML。
  // 判断「有没有真实条目」时不能只看整个文件是否等于 '[]'——注释头会让它不等于。
  const body = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .join('\n')
  if (body === '' || body === '[]') {
    // 保留注释头，去掉 `[]` 占位，再接第一块 insert
    const header = trimmed.replace(/^\[\]\s*$/m, '').trimEnd()
    fs.writeFileSync(file, `${header ? `${header}\n` : ''}${block}\n`, 'utf8')
    return true
  }
  fs.writeFileSync(file, `${trimmed}\n\n${block}\n`, 'utf8')
  return true
}

/**
 * 去掉「注释头 + `[]` + 后续条目」这种坏结构里多余的 `[]` 行。
 *
 * 只删「后面还有非注释内容」的 `[]`；文件本来就只是注释 + `[]`（还没写过条目）
 * 时保持原样，交给 ensurePatchInsert 决定。
 * @param {string} text
 * @returns {string}
 */
function repairEmptyArrayPlaceholder(text) {
  const lines = text.split('\n')
  const idx = lines.findIndex((line) => line.trim() === '[]')
  if (idx < 0) return text
  const rest = lines.slice(idx + 1).map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'))
  if (rest.length === 0) return text
  lines.splice(idx, 1)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}

/**
 * 把用户显式卸掉的插件从 profile 里真正摘掉（bundles / patch insert / 目录）。
 *
 * 只在「启动时确保随包插件」之后跑一次：随包插件缺失会被重新补上，所以卸载必须
 * 显式覆盖它，否则插件面板里的「卸载」等于摆设。用户重新安装时，客户端会先把
 * 名字移出 disabledPlugins，下一次启动 `ensureProfile` 就会把它装回来。
 *
 * @param {string} dir - profile 目录
 * @param {string[]} names - 要摘掉的包名
 * @returns {{changed:boolean, removed:string[]}}
 */
function disablePlugins(dir, names = []) {
  const wanted = new Set(names.filter((name) => typeof name === 'string' && name.trim()))
  // 内置 bundle 是 DSH 自己的骨架，不允许被客户端卸掉
  for (const builtin of BASE_BUNDLES) wanted.delete(builtin)
  if (wanted.size === 0) return { changed: false, removed: [] }

  let changed = false
  const removed = []

  // 1) dsh.profile.bundles + dependencies
  const manifestPath = path.join(dir, 'package.json')
  try {
    const manifest = readJson(manifestPath)
    if (manifest) {
      const bundles = manifest.dsh?.profile?.bundles
      if (Array.isArray(bundles)) {
        const kept = bundles.filter((name) => !wanted.has(name))
        if (kept.length !== bundles.length) {
          manifest.dsh.profile.bundles = kept
          changed = true
        }
      }
      for (const name of wanted) {
        if (manifest.dependencies && name in manifest.dependencies) {
          delete manifest.dependencies[name]
          changed = true
        }
      }
      if (changed) fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    }
  } catch {
    // 清单写不进去就不算卸掉；下面照样删目录，下次启动会重新装回来
  }

  // 2) cordis.patch.yml 里由 ensurePatchInsert 写下的 `- insert:` 块
  const patchFile = path.join(dir, 'cordis.patch.yml')
  if (fs.existsSync(patchFile)) {
    try {
      let text = fs.readFileSync(patchFile, 'utf8')
      for (const name of wanted) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        // 形如：「- insert:\n    - id: X\n      name: X」，整块删掉
        const blockPattern = new RegExp(`(^|\\n)- insert:\\n(?: {2,}[^\\n]*\\n)*? {2,}-? ?id: ${escaped}\\n {2,}name: ${escaped}\\n`, 'm')
        const before = text
        text = text.replace(blockPattern, '$1')
        if (text !== before) changed = true
      }
      fs.writeFileSync(patchFile, text.replace(/\n{3,}/g, '\n\n'), 'utf8')
    } catch {
      // 同上：patch 失败不影响删目录
    }
  }

  // 3) 插件目录
  for (const name of wanted) {
    const target = path.join(dir, 'node_modules', name)
    if (!fs.existsSync(target)) {
      removed.push(name)
      continue
    }
    if (removePathSafely(target, dir)) {
      removed.push(name)
      changed = true
    }
  }

  return { changed, removed }
}

/**
 * 安全删除一个插件目录：**绝不穿过**符号链接 / 目录联接（junction）。
 *
 * 为什么必须这么小心：开发机的 profile 里常常用 `link:` 或 junction 指向仓库里的
 * 插件源码目录。`fs.rmSync(dir, {recursive:true})` 在 Windows 上会**跟进去删掉目标
 * 目录的内容**——表现为「客户端装/卸一个插件，仓库源码被清空」。这类事故没有任何
 * 报错，只是文件凭空消失。
 *
 * 规则：
 *   - 是链接（symlink / junction）→ 只删链接本身（unlink），目标原样保留；
 *   - 是真实目录 → 先确认它的 realpath 仍在 profile 目录内，再递归删除。
 *
 * @param {string} target 要删的路径
 * @param {string} containIn 允许删除的根目录（profile 目录）
 * @returns {boolean} 是否真的删掉了
 */
function removePathSafely(target, containIn) {
  let stat
  try {
    stat = fs.lstatSync(target)
  } catch {
    return false
  }

  // 链接（含 Windows junction）：只摘链接
  let isLink = stat.isSymbolicLink()
  if (!isLink && typeof stat.isJunction === 'function' && stat.isJunction()) isLink = true
  if (!isLink) {
    // junction 在部分 Node 版本上既不是 symlink 也没有 isJunction：能 readlink 就算链接
    try {
      fs.readlinkSync(target)
      isLink = true
    } catch {
      isLink = false
    }
  }
  if (isLink) {
    try {
      fs.unlinkSync(target)
      return true
    } catch {
      return false
    }
  }

  // 真实目录：必须落在 profile 内，避免把别处的东西删掉
  try {
    const real = fs.realpathSync(target)
    const root = fs.realpathSync(containIn)
    const normalized = (value) => value.replace(/[\\/]+$/, '').toLowerCase()
    if (!normalized(real).startsWith(normalized(root) + path.sep.toLowerCase()) && normalized(real) !== normalized(root)) {
      return false
    }
  } catch {
    return false
  }

  try {
    fs.rmSync(target, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

/**
 * 确保 profile 就绪。
 * @param {object} options
 * @param {string} options.dir - profile 目录
 * @param {string[]} options.plugins - 需要确保启用的插件包名
 * @param {(message:string)=>void} [options.log] - 日志回调
 * @returns {{dir:string,changed:boolean,bundles:string[],created:boolean}}
 */
function ensureProfile({ dir, plugins = [], log = () => {} }) {
  const created = !fs.existsSync(path.join(dir, 'package.json'))
  fs.mkdirSync(dir, { recursive: true })

  const manifestPath = path.join(dir, 'package.json')
  let manifest = readJson(manifestPath)
  if (!manifest || typeof manifest !== 'object') {
    manifest = {
      name: `dsh-profile-${path.basename(dir)}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...BASE_BUNDLES] } },
    }
    log('log.provision.createdProfile')
  }

  // 这两个文件与 dsh 自带模板一致；缺失时补齐，已存在则不动
  const patchPath = path.join(dir, 'cordis.patch.yml')
  if (!fs.existsSync(patchPath)) fs.writeFileSync(patchPath, PATCH_TEMPLATE, 'utf8')
  // 老版本可能写过「注释头 + [] + 条目」的坏 YAML（DSH 0.3.0 起会直接拒绝启动）：
  // 每次确保 profile 都顺手修一下，已有用户升级后不需要手工改文件。
  try {
    const rawPatch = fs.readFileSync(patchPath, 'utf8')
    const repaired = repairEmptyArrayPlaceholder(rawPatch)
    if (repaired !== rawPatch) {
      fs.writeFileSync(patchPath, repaired, 'utf8')
      log('log.provision.repairedPatch')
      changed = true
    }
  } catch {
    // 读不了就按原样交给 DSH 报错
  }
  const workspacePath = path.join(dir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(workspacePath)) fs.writeFileSync(workspacePath, PNPM_WORKSPACE, 'utf8')

  manifest.dependencies = manifest.dependencies && typeof manifest.dependencies === 'object'
    ? manifest.dependencies
    : {}
  manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {}
  manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object'
    ? manifest.dsh.profile
    : {}
  // 这里以前还会补一个 `patchReload: 'live'`。DSH 0.1.7 把该字段整个删掉了
  // （initProfile 的签名从 (dir, bundles, patchReload) 变成 (dir, bundles)），
  // profile 清单里现在只认 dsh.profile.bundles。继续写它只会误导人，
  // 所以不再补，也不再往新建的清单里塞。
  if (manifest.dsh.profile.patchReload !== undefined) delete manifest.dsh.profile.patchReload

  const bundles = Array.isArray(manifest.dsh.profile.bundles) && manifest.dsh.profile.bundles.length > 0
    ? [...manifest.dsh.profile.bundles]
    : [...BASE_BUNDLES]

  let changed = created
  for (const entry of plugins) {
    const name = typeof entry === 'string' ? entry : entry.name
    const sourceDir = typeof entry === 'string' ? undefined : entry.sourceDir

    // 插件必须能从 profile 目录解析到：bundle 是以 ES module 从 profile 位置 import 的，
    // 只放进 DSH 安装锚点并不够，因此复制一份到 profile 的 node_modules。
    //
    // 覆盖策略：缺失时安装；已存在则**只在随包版本更新时**才覆盖。
    // 这样安装包升级能把新版插件带给老用户，又不会把用户手动装过的更新版本降级。
    if (sourceDir && fs.existsSync(sourceDir)) {
      const target = path.join(dir, 'node_modules', name)
      const sourcePkg = readJson(path.join(sourceDir, 'package.json'))
      const installedPkg = readJson(path.join(target, 'package.json'))
      const bundledVersion = sourcePkg?.version
      const installedVersion = installedPkg?.version
      const missing = installedVersion === undefined
      const isUpgrade = !missing && Boolean(bundledVersion) &&
        compareVersions(bundledVersion, installedVersion) > 0

      // 「同版本但内容不同」也要覆盖。
      //
      // 原来只比版本号：开发时改了插件代码却忘了升 version，客户端就永远不会
      // 把新代码复制进 profile——表现是「重启了也没变化」，排查时极易误判成
      // 「代码没生效」或「重启不彻底」。用一个内容指纹兜住这种情况。
      const bundledHash = directoryHash(sourceDir)
      // 指纹文件是**纯 hex 文本**，不能用 readJson 读（JSON.parse 会抛错并返回 undefined，
      // 结果每次都被判成「内容变了」→ 每次重装）。
      const installedHash = missing ? null : readText(path.join(target, '.dsh-content-hash'))
      const contentChanged = !missing && bundledHash !== null &&
        installedHash !== bundledHash

      if (missing || isUpgrade || contentChanged) {
        // 先摘掉旧的（可能是指向仓库源码的 junction，绝不能穿进去删）
        removePathSafely(target, dir)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.cpSync(sourceDir, target, { recursive: true })
        // 记下这次复制的内容指纹，下次用来判断是否需要再覆盖
        if (bundledHash) {
          fs.writeFileSync(path.join(target, '.dsh-content-hash'), bundledHash, 'utf8')
        }
        changed = true
        if (missing) {
          log('log.provision.installedPlugin', { name, version: bundledVersion || '' })
        } else if (isUpgrade) {
          log('log.provision.upgradedPlugin', { name, from: installedVersion, to: bundledVersion })
        } else {
          log('log.provision.refreshedPlugin', { name, version: bundledVersion || '' })
        }
      }
    }

    // 是不是「bundle」由包自己声明：只有 package.json 里有 `dsh.bundle` 的包才能写进
    // dsh.profile.bundles。纯插件（只有 dsh.client）写进去会被 DSH 跳过并报错，
    // 整条插件不激活 —— 之前 thinking-slider 就是这么坏掉的（客户端重启后报
    // 「Failed to load plugins / web boot: 1 entry did not activate」）。
    const declaresBundle = Boolean(readJson(path.join(dir, 'node_modules', name, 'package.json'))?.dsh?.bundle)
    if (declaresBundle) {
      if (!bundles.includes(name)) {
        bundles.push(name)
        changed = true
        log('log.provision.enabledPlugin', { name })
      }
    } else {
      // 纯插件：从 bundles 里摘掉（修正历史遗留），改走 patch 的 insert
      const at = bundles.indexOf(name)
      if (at !== -1) {
        bundles.splice(at, 1)
        changed = true
        log('log.provision.demotedPlugin', { name })
      }
      if (ensurePatchInsert(dir, name)) {
        changed = true
        log('log.provision.enabledPlugin', { name })
      }
    }
  }

  manifest.dsh.profile.bundles = bundles
  if (changed) fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  return { dir, changed, bundles, created }
}

/**
 * 读取 profile 中已启用的插件（排除随 DSH 内置的 bundle）。
 * @returns {string[]}
 */
function enabledPlugins(dir) {
  const manifest = readJson(path.join(dir, 'package.json'))
  const bundles = manifest?.dsh?.profile?.bundles
  if (!Array.isArray(bundles)) return []
  return bundles.filter((name) => !BASE_BUNDLES.includes(name))
}

module.exports = { ensureProfile, enabledPlugins, disablePlugins, removePathSafely, BASE_BUNDLES }
