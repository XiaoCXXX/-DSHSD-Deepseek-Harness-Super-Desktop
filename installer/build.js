'use strict'

// 构建 DSHSD 安装包（自带 UI；不使用 NSIS / MSI 等系统安装框架）。
//
//   node installer/build.js                       载荷取 dist-build/win-unpacked
//   node installer/build.js --app <dir> --out <dir>
//
// 产物：
//   <out>/DSHSD-Setup-<version>.exe          安装程序（C# 壳 + 追加的载荷）
//   <out>/DSHSD-Setup-<version>.exe.sha256   校验和
//   <out>/installer-meta.json                版本/体积/载荷统计
//
// 为什么自己定载荷格式而不用 zip：追加在 exe 尾部的 zip 会让中央目录里的绝对偏移
// 全部失效（.NET 与资源管理器都读不回来）；而这里需要的是「多线程各自 seek 读 +
// 逐文件 CRC」——所以用一张定长表 + 每文件独立的 raw-deflate 流，偏移全部相对
// 载荷起点，壳与载荷可以各自独立生成。格式详见 installer/README.md。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(__dirname, 'src')
const BUILD_DIR = path.join(__dirname, 'build')
const FRAMEWORK = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319'
const CSC = path.join(FRAMEWORK, 'csc.exe')
const REFS = ['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll']

// 共享源码（两套 exe 都编）：与流程无关的部分
const SHARED_SOURCES = ['Theme.cs', 'Controls.cs', 'Payload.cs', 'Loc.cs', 'Ops.cs', 'Options.cs', 'Shell.cs', 'Program.cs']

const PAYLOAD_MAGIC = 'DSHSDPAY'
const FOOTER_MAGIC = 'DSHSDEND'
const HEADER_SIZE = 64
const FOOTER_SIZE = 32
const LARGE_FILE = 8 * 1024 * 1024

// 已经压缩过的类型直接存：deflate 一遍只会更慢，体积几乎不变
const STORE_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif', '.heic',
  '.mp3', '.mp4', '.m4a', '.ogg', '.webm', '.opus',
  '.woff', '.woff2', '.br', '.gz', '.zip', '.7z', '.xz', '.zst', '.rar',
  '.pdf',
])

const log = (message) => console.log('[installer] ' + message)
const fail = (message) => {
  console.error('[installer] 失败：' + message)
  process.exit(1)
}

function parseArgs(argv) {
  const options = {
    app: path.join(ROOT, 'dist-build', 'win-unpacked'),
    out: path.join(ROOT, 'dist-installer'),
    version: null,
    dsh: null,
    icon: path.join(ROOT, 'assets', 'icon.ico'),
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--app') options.app = path.resolve(argv[(i += 1)])
    else if (arg === '--out') options.out = path.resolve(argv[(i += 1)])
    else if (arg === '--version') options.version = argv[(i += 1)]
    else if (arg === '--dsh') options.dsh = argv[(i += 1)]
    else if (arg === '--icon') options.icon = path.resolve(argv[(i += 1)])
  }
  return options
}

// ---------------------------------------------------------------- CRC32

let crcTable = null
function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i += 1) {
      let value = i
      for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1)
      crcTable[i] = value >>> 0
    }
  }
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buffer.length; i += 1) crc = crcTable[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

// ---------------------------------------------------------------- 编译

function buildInfoSource(values) {
  return [
    'namespace Dshsd.Setup',
    '{',
    '    internal static class BuildInfo',
    '    {',
    '        public const string Version = "' + values.version + '";',
    '        public const string DshVersion = "' + values.dsh + '";',
    '        public const long PayloadBytes = ' + values.bytes + 'L;',
    '        public const int PayloadFiles = ' + values.files + ';',
    '        public const string BuildDate = "' + values.date + '";',
    '    }',
    '}',
    '',
  ].join('\n')
}

function compile(label, outFile, define, flowSource, buildInfo, iconPath, resourcePath) {
  fs.mkdirSync(BUILD_DIR, { recursive: true })
  const infoFile = path.join(BUILD_DIR, label + '.BuildInfo.g.cs')
  fs.writeFileSync(infoFile, buildInfo, 'utf8')

  const args = [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/warn:4',
    '/codepage:65001',
    '/langversion:5',
    '/win32manifest:' + path.join(SRC_DIR, 'app.manifest'),
    '/out:' + outFile,
    '/define:' + define,
  ]
  if (iconPath && fs.existsSync(iconPath)) args.push('/win32icon:' + iconPath)
  // 徽标用的 PNG 嵌进 exe：安装向导左上角画的就是软件图标本身（与 exe 图标同源）
  if (resourcePath && fs.existsSync(resourcePath)) args.push('/resource:' + resourcePath + ',DSHSD.BrandIcon.png')
  for (const ref of REFS) args.push('/reference:' + path.join(FRAMEWORK, ref))
  for (const source of SHARED_SOURCES) args.push(path.join(SRC_DIR, source))
  args.push(path.join(SRC_DIR, flowSource))
  args.push(infoFile)

  log('编译 ' + label + '（' + flowSource + '）')
  const started = Date.now()
  const result = spawnSync(CSC, args, { encoding: 'utf8', windowsHide: true })
  const output = String((result.stdout || '') + (result.stderr || '')).trim()
  if (result.status !== 0) fail(label + ' 编译失败（exit=' + result.status + '）：\n' + output)
  if (output.length > 0) console.log(output)
  log('  ' + label + ' OK，用时 ' + ((Date.now() - started) / 1000).toFixed(1) + 's，'
    + (fs.statSync(outFile).size / 1024).toFixed(0) + ' KB')
}

// ---------------------------------------------------------------- 收集文件

function collectFiles(rootDir, extras) {
  const entries = []
  const walk = (dir, prefix) => {
    const items = fs.readdirSync(dir, { withFileTypes: true })
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const item of items) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full, prefix + item.name + '/')
        continue
      }
      if (!item.isFile()) continue
      entries.push({ path: prefix + item.name, absolute: full, size: fs.statSync(full).size })
    }
  }
  walk(rootDir, '')
  for (const extra of extras) {
    entries.push({ path: extra.path, absolute: extra.absolute, size: fs.statSync(extra.absolute).size })
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return entries
}

// ---------------------------------------------------------------- 打包载荷

function compressEntry(entry) {
  return new Promise((resolve, reject) => {
    fs.readFile(entry.absolute, (readError, raw) => {
      if (readError) return reject(readError)
      const ext = path.extname(entry.path).toLowerCase()
      if (raw.length === 0 || STORE_EXT.has(ext)) {
        return resolve({ raw, stored: raw, method: 0 })
      }
      const level = raw.length > 2 * 1024 * 1024 ? 6 : 9
      zlib.deflateRaw(raw, { level, memLevel: 9 }, (error, compressed) => {
        if (error) return reject(error)
        if (compressed.length >= raw.length * 0.98) return resolve({ raw, stored: raw, method: 0 })
        resolve({ raw, stored: compressed, method: 1 })
      })
    })
  })
}

async function buildPayload(entries, payloadPath) {
  const tableSize = entries.reduce((sum, entry) => sum + 2 + Buffer.byteLength(entry.path, 'utf8') + 32, 0)
  let cursor = HEADER_SIZE + tableSize
  const dataStart = cursor

  const fd = fs.openSync(payloadPath, 'w')
  fs.writeSync(fd, Buffer.alloc(HEADER_SIZE), 0, HEADER_SIZE, 0)

  const tableChunks = []
  const pending = []
  const CONCURRENCY = Math.max(2, Math.min(os.cpus().length, 6))
  let doneFiles = 0
  let totalRaw = 0
  let totalStored = 0
  const startedAt = Date.now()

  const writeResult = (entry, result) => {
    const pathBytes = Buffer.from(entry.path, 'utf8')
    if (pathBytes.length > 0xFFFF) throw new Error('路径过长：' + entry.path)

    const prefix = Buffer.alloc(2)
    prefix.writeUInt16LE(pathBytes.length, 0)

    const fixed = Buffer.alloc(32)
    fixed.writeBigUInt64LE(BigInt(cursor), 0) // 相对载荷起点的偏移
    fixed.writeBigUInt64LE(BigInt(result.raw.length), 8)
    fixed.writeBigUInt64LE(BigInt(result.stored.length), 16)
    fixed.writeUInt32LE(crc32(result.raw), 24)
    fixed.writeUInt8(result.method, 28)

    tableChunks.push(prefix, pathBytes, fixed)
    fs.writeSync(fd, result.stored, 0, result.stored.length, cursor)
    cursor += result.stored.length
    totalRaw += result.raw.length
    totalStored += result.stored.length
    doneFiles += 1

    if (doneFiles % 2000 === 0 || doneFiles === entries.length) {
      const seconds = Math.max(0.001, (Date.now() - startedAt) / 1000)
      log('  打包 ' + doneFiles + '/' + entries.length + '  ' + (totalRaw / 1024 / 1024 / seconds).toFixed(1) + ' MB/s')
    }
  }

  for (const entry of entries) {
    if (entry.size > LARGE_FILE) {
      while (pending.length > 0) {
        const job = pending.shift()
        writeResult(job.entry, await job.promise)
      }
      writeResult(entry, await compressEntry(entry))
      continue
    }
    pending.push({ entry, promise: compressEntry(entry) })
    if (pending.length >= CONCURRENCY) {
      const job = pending.shift()
      writeResult(job.entry, await job.promise)
    }
  }
  while (pending.length > 0) {
    const job = pending.shift()
    writeResult(job.entry, await job.promise)
  }

  const table = Buffer.concat(tableChunks)
  fs.writeSync(fd, table, 0, table.length, HEADER_SIZE)
  if (cursor !== dataStart + totalStored) throw new Error('载荷布局自检失败：写入长度与偏移不一致')

  const header = Buffer.alloc(HEADER_SIZE)
  header.write(PAYLOAD_MAGIC, 0, 'ascii')
  header.writeUInt32LE(1, 8)
  header.writeUInt32LE(entries.length, 12)
  header.writeBigUInt64LE(BigInt(dataStart), 16)
  header.writeBigUInt64LE(BigInt(totalRaw), 24)
  header.writeBigUInt64LE(BigInt(totalStored), 32)
  fs.writeSync(fd, header, 0, HEADER_SIZE, 0)
  fs.closeSync(fd)

  return { payloadLength: cursor, totalRaw, totalStored }
}

function copyFileInto(outFd, sourcePath, atOffset) {
  const inFd = fs.openSync(sourcePath, 'r')
  const buffer = Buffer.alloc(4 * 1024 * 1024)
  let position = 0
  while (true) {
    const read = fs.readSync(inFd, buffer, 0, buffer.length, position)
    if (read <= 0) break
    fs.writeSync(outFd, buffer, 0, read, atOffset + position)
    position += read
  }
  fs.closeSync(inFd)
  return position
}

function inferDshVersion(appDir) {
  try {
    const manifest = path.join(appDir, 'resources', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    return JSON.parse(fs.readFileSync(manifest, 'utf8')).version
  } catch {
    return 'unknown'
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const version = options.version || pkg.version
  const dshVersion = options.dsh || inferDshVersion(options.app)
  const date = new Date().toISOString().slice(0, 10)

  if (!fs.existsSync(CSC)) fail('找不到 .NET Framework 编译器：' + CSC)
  if (!fs.existsSync(options.app)) fail('找不到载荷目录：' + options.app + '（先运行 npm run build:dir）')
  if (!fs.existsSync(options.icon)) log('警告：缺少图标 ' + options.icon + '，安装包将没有图标')
  fs.mkdirSync(options.out, { recursive: true })

  const staging = path.join(BUILD_DIR, 'staging')
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(staging, { recursive: true })

  log('版本 ' + version + '，内置 dsh ' + dshVersion)

  // 0) 徽标 PNG：从 assets/icon.ico 里抽一档（与软件图标逐字节同源），嵌进两个 exe
  const brandPng = path.join(staging, 'brand-icon.png')
  try {
    const { pickEntry } = require('../tools/extract-icon-png')
    const entry = pickEntry(128)
    fs.writeFileSync(brandPng, entry.buffer)
    log('徽标：' + entry.width + 'x' + entry.height + ' PNG（取自 assets/icon.ico）')
  } catch (error) {
    log('警告：抽不出徽标 PNG（' + (error && error.message) + '），安装向导会退回矢量鲸鱼')
  }

  // 1) 卸载程序：只依赖共享代码，先编出来再打进载荷
  const uninstallerExe = path.join(staging, 'uninstall.exe')
  compile('uninstaller', uninstallerExe, 'UNINSTALLER', 'Uninstall.cs',
    buildInfoSource({ version, dsh: dshVersion, bytes: 0, files: 0, date }), options.icon, brandPng)

  // 2) 载荷：应用目录 + 卸载程序
  const entries = collectFiles(options.app, [{ path: 'uninstall.exe', absolute: uninstallerExe }])
  const rawBytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  log('载荷 ' + entries.length + ' 个文件，原始 ' + (rawBytes / 1024 / 1024).toFixed(1) + ' MB')

  const payloadPath = path.join(staging, 'payload.bin')
  const payload = await buildPayload(entries, payloadPath)
  log('压缩完成：' + (payload.totalRaw / 1024 / 1024).toFixed(1) + ' MB → '
    + (payload.totalStored / 1024 / 1024).toFixed(1) + ' MB')

  // 3) 安装程序壳：带真实统计数字（体积提示、页脚）
  const stubExe = path.join(staging, 'setup-stub.exe')
  compile('setup', stubExe, 'SETUP', 'Setup.cs',
    buildInfoSource({ version, dsh: dshVersion, bytes: payload.totalRaw, files: entries.length, date }), options.icon, brandPng)

  // 4) 拼接：壳 + 载荷 + 尾部索引（尾部是唯一的“魔术数 <-> 偏移”，其余全部相对）
  const finalExe = path.join(options.out, 'DSHSD-Setup-' + version + '.exe')
  fs.rmSync(finalExe, { force: true })
  const outFd = fs.openSync(finalExe, 'w')
  const stubBytes = fs.readFileSync(stubExe)
  fs.writeSync(outFd, stubBytes, 0, stubBytes.length, 0)

  const payloadStart = stubBytes.length
  const payloadLength = copyFileInto(outFd, payloadPath, payloadStart)

  const footer = Buffer.alloc(FOOTER_SIZE)
  footer.write(FOOTER_MAGIC, 0, 'ascii')
  footer.writeBigUInt64LE(BigInt(payloadStart), 8)
  footer.writeBigUInt64LE(BigInt(payloadLength), 16)
  fs.writeSync(outFd, footer, 0, footer.length, payloadStart + payloadLength)
  fs.closeSync(outFd)

  // 5) 校验和与元数据
  const size = fs.statSync(finalExe).size
  const digest = crypto.createHash('sha256').update(fs.readFileSync(finalExe)).digest('hex')
  fs.writeFileSync(finalExe + '.sha256', digest + '  ' + path.basename(finalExe) + '\n', 'utf8')
  fs.writeFileSync(path.join(options.out, 'installer-meta.json'), JSON.stringify({
    product: 'DSHSD',
    version,
    dsh: dshVersion,
    file: path.basename(finalExe),
    bytes: size,
    sha256: digest,
    payload: { files: entries.length, rawBytes: payload.totalRaw, storedBytes: payload.totalStored },
    builtAt: new Date().toISOString(),
  }, null, 2) + '\n', 'utf8')

  fs.rmSync(staging, { recursive: true, force: true })

  log('安装包完成：' + finalExe)
  log('  体积 ' + (size / 1024 / 1024).toFixed(1) + ' MB · 文件数 ' + entries.length)
  log('  sha256 ' + digest)
}

main().catch((error) => fail(error && error.stack ? error.stack : String(error)))
