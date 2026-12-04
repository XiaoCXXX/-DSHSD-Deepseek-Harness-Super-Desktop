'use strict'

// 验证自定义安装包：静默安装到临时目录 → 校验文件树与登记项 → 卸载 → 校验清理。
//
//   node installer/verify.js [--exe <安装包路径>]
//
// 只操作临时目录，不会碰 %LOCALAPPDATA% 里真实的安装；但会读取真实安装包内容。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, '.verify', 'installer')
const PAYLOAD_MAGIC = 'DSHSDPAY'
const FOOTER_MAGIC = 'DSHSDEND'

const report = []
const note = (ok, label, value) => {
  report.push(ok)
  console.log(`  ${ok ? '✅' : '❌'} ${label}${value === undefined ? '' : '  ' + value}`)
}

function parseArgs(argv) {
  const options = { exe: null }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--exe') options.exe = path.resolve(argv[(i += 1)])
  }
  if (!options.exe) {
    const dir = path.join(ROOT, 'dist-installer')
    const candidates = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((name) => /^DSHSD-Setup-.*\.exe$/i.test(name))
      : []
    if (candidates.length === 0) throw new Error('找不到安装包，请先运行 node installer/build.js')
    candidates.sort()
    options.exe = path.join(dir, candidates[candidates.length - 1])
  }
  return options
}

/** 直接从 exe 尾部读回载荷表，用来核对安装结果（与安装器自己的解析口径一致）。 */
function readPayload(exePath) {
  const fd = fs.openSync(exePath, 'r')
  const size = fs.fstatSync(fd).size
  const footer = Buffer.alloc(32)
  fs.readSync(fd, footer, 0, 32, size - 32)
  if (footer.subarray(0, 8).toString('ascii') !== FOOTER_MAGIC) throw new Error('尾部标记不匹配')
  const payloadStart = Number(footer.readBigUInt64LE(8))
  const payloadLength = Number(footer.readBigUInt64LE(16))

  const header = Buffer.alloc(64)
  fs.readSync(fd, header, 0, 64, payloadStart)
  if (header.subarray(0, 8).toString('ascii') !== PAYLOAD_MAGIC) throw new Error('载荷头不匹配')
  const version = header.readUInt32LE(8)
  const count = header.readUInt32LE(12)
  const totalRaw = Number(header.readBigUInt64LE(24))
  const totalStored = Number(header.readBigUInt64LE(32))

  let cursor = payloadStart + 64
  const entries = []
  const scratch = Buffer.alloc(64)
  for (let i = 0; i < count; i += 1) {
    fs.readSync(fd, scratch, 0, 2, cursor)
    const pathLength = scratch.readUInt16LE(0)
    const pathBytes = Buffer.alloc(pathLength)
    fs.readSync(fd, pathBytes, 0, pathLength, cursor + 2)
    const fixed = Buffer.alloc(32)
    fs.readSync(fd, fixed, 0, 32, cursor + 2 + pathLength)
    entries.push({
      path: pathBytes.toString('utf8'),
      offset: Number(fixed.readBigUInt64LE(0)),
      sizeRaw: Number(fixed.readBigUInt64LE(8)),
      sizeStored: Number(fixed.readBigUInt64LE(16)),
      crc: fixed.readUInt32LE(24),
      method: fixed.readUInt8(28),
    })
    cursor += 2 + pathLength + 32
  }
  return { fd, payloadStart, payloadLength, version, count, totalRaw, totalStored, entries }
}

function extractSample(payload, entry) {
  const stored = Buffer.alloc(entry.sizeStored)
  fs.readSync(payload.fd, stored, 0, entry.sizeStored, payload.payloadStart + entry.offset)
  const raw = entry.method === 1 ? zlib.inflateRawSync(stored) : stored
  return raw
}

function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i]
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function dirSize(dir) {
  let files = 0
  let bytes = 0
  const walk = (current) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, item.name)
      if (item.isDirectory()) walk(full)
      else if (item.isFile()) {
        files += 1
        bytes += fs.statSync(full).size
      }
    }
  }
  walk(dir)
  return { files, bytes }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  fs.mkdirSync(OUT, { recursive: true })
  console.log(`\n自定义安装包验证\n${'─'.repeat(62)}`)
  console.log(`  安装包 ${path.relative(ROOT, options.exe)}`)

  const stat = fs.statSync(options.exe)
  note(stat.size > 100 * 1024 * 1024, '安装包体积合理', `${(stat.size / 1024 / 1024).toFixed(1)} MB`)

  // ---- 1. 载荷结构与逐文件校验
  const payload = readPayload(options.exe)
  note(payload.version === 1, '载荷格式版本为 1', String(payload.version))
  note(payload.count > 10000, '载荷文件数符合预期', String(payload.count))
  note(payload.totalStored < payload.totalRaw, '载荷确实被压缩',
    `${(payload.totalRaw / 1024 / 1024).toFixed(0)} MB → ${(payload.totalStored / 1024 / 1024).toFixed(0)} MB`)

  let verified = 0
  let crcFailures = 0
  const step = Math.max(1, Math.floor(payload.count / 120))
  for (let i = 0; i < payload.count; i += step) {
    const entry = payload.entries[i]
    const raw = extractSample(payload, entry)
    if (raw.length !== entry.sizeRaw || crc32(raw) !== entry.crc) crcFailures += 1
    verified += 1
  }
  note(crcFailures === 0, '抽样文件解压后长度与 CRC 全部匹配',
    `抽样 ${verified} / ${payload.count}，不符 ${crcFailures}`)

  const hasExe = payload.entries.some((entry) => entry.path === 'DSH Desktop Client.exe')
  const hasUninstaller = payload.entries.some((entry) => entry.path === 'uninstall.exe')
  const hasAsar = payload.entries.some((entry) => entry.path === 'resources/app.asar')
  const hasDsh = payload.entries.some((entry) => entry.path === 'resources/dsh/node_modules/@deepseek-ai/dsh/package.json')
  note(hasExe && hasAsar && hasDsh && hasUninstaller, '载荷包含主程序 / app.asar / 内置 DSH / 卸载程序',
    JSON.stringify({ hasExe, hasAsar, hasDsh, hasUninstaller }))
  fs.closeSync(payload.fd)

  // ---- 2. 静默安装到临时目录
  const target = path.join(OUT, 'target')
  const logFile = path.join(OUT, 'install.log')
  fs.rmSync(target, { recursive: true, force: true })
  fs.rmSync(logFile, { force: true })

  const sha = crypto.createHash('sha256').update(fs.readFileSync(options.exe)).digest('hex')
  const sidecar = options.exe + '.sha256'
  note(fs.existsSync(sidecar) && fs.readFileSync(sidecar, 'utf8').startsWith(sha), 'sha256 旁文件与安装包一致', sha.slice(0, 16) + '…')

  console.log('  … 静默安装到临时目录（真实解压）')
  const installStart = Date.now()
  const install = spawnSync(options.exe, [
    '/S', `/D=${target}`, '/NOLAUNCH', '/NODESKTOP', '/NOSTARTMENU', `/LOG=${logFile}`,
  ], { encoding: 'utf8', windowsHide: true, timeout: 20 * 60 * 1000 })
  const installMs = Date.now() - installStart
  note(install.status === 0, '静默安装退出码为 0', `exit=${install.status}，用时 ${(installMs / 1000).toFixed(1)}s`)

  const installed = dirSize(target)
  note(fs.existsSync(path.join(target, 'DSH Desktop Client.exe')), '主程序已落盘')
  note(fs.existsSync(path.join(target, 'uninstall.exe')), '卸载程序已落盘')
  note(fs.existsSync(path.join(target, 'installer.txt')), '安装清单已写入')
  note(installed.files >= payload.count - 5, '安装出的文件数与载荷一致',
    `${installed.files} / ${payload.count}`)
  note(Math.abs(installed.bytes - payload.totalRaw) < 1024 * 1024, '安装出的总字节与载荷一致',
    `${(installed.bytes / 1024 / 1024).toFixed(1)} MB / ${(payload.totalRaw / 1024 / 1024).toFixed(1)} MB`)
  note(installMs < 6 * 60 * 1000, '安装耗时在可接受范围内（无逐文件安装框架开销）', `${(installMs / 1000).toFixed(1)}s`)

  // ---- 3. 卸载登记
  const regQuery = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DSHSD'],
    { encoding: 'utf8', windowsHide: true })
  note(regQuery.status === 0, '已写入「应用和功能」卸载登记')

  // ---- 4. 静默卸载
  //     只测 /KEEPDATA：用户数据目录（%APPDATA%\dsh-desktop-client）是**真实**的，
  //     用 /PURGEDATA 会把开发机上正在用的客户端配置一起删掉。
  //     卸载是异步的：uninstall.exe 把自身复制到临时目录后即刻返回，由临时副本完成删除，
  //     所以这里轮询「目录是否消失」而不是只看退出码。
  console.log('  … 静默卸载（保留用户数据）')
  const uninstallLog = path.join(OUT, 'uninstall.log')
  fs.rmSync(uninstallLog, { force: true })
  const uninstall = spawnSync(path.join(target, 'uninstall.exe'), ['/S', '/KEEPDATA', `/LOG=${uninstallLog}`],
    { encoding: 'utf8', windowsHide: true, timeout: 2 * 60 * 1000 })
  note(uninstall.status === 0, '静默卸载命令被接受', `exit=${uninstall.status}`)

  const uninstallStarted = Date.now()
  while (fs.existsSync(target) && Date.now() - uninstallStarted < 120000) {
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  note(!fs.existsSync(target), '安装目录已被完整删除',
    `${((Date.now() - uninstallStarted) / 1000).toFixed(1)}s`)
  const appDataDir = path.join(process.env.APPDATA || '', 'dsh-desktop-client')
  note(fs.existsSync(path.join(appDataDir, 'config.json')),
    '用户数据目录未被误删（/KEEPDATA）', path.relative(process.env.APPDATA || '', appDataDir))

  let registryGone = false
  for (let i = 0; i < 40 && !registryGone; i += 1) {
    const probe = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DSHSD'],
      { encoding: 'utf8', windowsHide: true })
    registryGone = probe.status !== 0
    if (!registryGone) await new Promise((resolve) => setTimeout(resolve, 250))
  }
  note(registryGone, '卸载登记已移除')

  // ---- 5. 失败路径：拒绝危险目标目录（必须**不弹 UAC**、**不写任何文件**）
  const guardLog = path.join(OUT, 'guard.log')
  fs.rmSync(guardLog, { force: true })
  const windowsTarget = path.join(process.env.SystemRoot || 'C:\\Windows', 'DSH Desktop Client.exe')
  const windowsTouchedBefore = fs.existsSync(windowsTarget)
  const guard = spawnSync(options.exe, ['/S', `/D=${process.env.SystemRoot || 'C:\\Windows'}`, '/NOLAUNCH', `/LOG=${guardLog}`],
    { encoding: 'utf8', windowsHide: true, timeout: 60 * 1000 })
  note(guard.status !== 0, '拒绝把系统目录当安装目录', `exit=${guard.status}`)
  note(!fs.existsSync(windowsTarget) && windowsTouchedBefore === false,
    '被拒绝的目标目录里没有写入任何文件')
  note(fs.existsSync(guardLog) && /refused/.test(fs.readFileSync(guardLog, 'utf8')),
    '拒绝原因已写进日志（没有走到提权）')

  // 注意：这里刻意**不**做任何全局 taskkill。
  // 开发机上通常同时跑着用户自己的客户端副本，按进程名一律杀掉会把用户的会话直接打断；
  // 安装器内部的清理是按「可执行文件所在目录」精确匹配的，不需要测试脚本代劳。

  const failed = report.filter((ok) => !ok).length
  console.log('─'.repeat(62))
  console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
  console.log(`日志：${path.relative(ROOT, OUT)}`)
  process.exit(failed === 0 ? 0 : 1)
}

main()
