'use strict'

// 打包形态端到端验证（不需要真的构建安装包）：
//   1) 全新 DSH_HOME（模拟干净机器）
//   2) 用 ensureProfile 预置 profile 并启用随包插件
//   3) 以 Electron 内置 Node + --expose-internals 运行随包 DSH
//   4) 验证服务起来、页面注入与插件路由可用（0.3.0 起路由默认要求会话 cookie）
//   node tools/verify-packaged.js

const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const DSH_BIN = path.join(ROOT, 'vendor', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const HOME = path.join(ROOT, '.packtest', 'clean-home')
const PORT = 3096
const BUNDLED = ['dsh-desktop-pet', 'dsh-quick-ask', 'dsh-theme-pack', 'dsh-enhanced-model-support', 'dsh-plugin-subscriptions']

const { ensureProfile } = require('../lib/provision')
const { bundledPluginDir, profileDir } = require('../lib/runtime')
const { mintSessionCookie } = require('../lib/auth-cookie')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const EXPECTED_DSH = /-dsh([\d.]+(?:-[a-z0-9.]+)?)$/.exec(PACKAGE_VERSION)?.[1] || ''

function request(pathname, cookie = '', timeoutMs = 6000) {
  return new Promise((resolve) => {
    const headers = cookie ? { cookie } : {}
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: 'GET', timeout: timeoutMs, headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: body.slice(0, 100000) }))
    })
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: '超时' }) })
    req.on('error', (e) => resolve({ status: 0, error: e.message }))
    req.end()
  })
}

async function main() {
  const report = []
  const note = (ok, label, value) => {
    report.push({ ok, label })
    console.log(`  ${ok ? '✅' : '❌'} ${label}${value ? `  ${value}` : ''}`)
  }

  console.log(`\n打包形态端到端验证（DSH ${EXPECTED_DSH}）\n${'─'.repeat(60)}`)

  // 全新的干净家目录
  fs.rmSync(HOME, { recursive: true, force: true })
  fs.mkdirSync(HOME, { recursive: true })
  process.env.DSH_HOME = HOME
  note(true, '已创建全新 DSH_HOME', HOME)

  note(fs.existsSync(DSH_BIN), '随包 DSH 存在', path.relative(ROOT, DSH_BIN))
  const installedDsh = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version
  note(installedDsh === EXPECTED_DSH, '随包 DSH 版本与客户端版本号一致', `${installedDsh}`)

  // 预置 profile
  const dir = profileDir(HOME)
  note(!fs.existsSync(path.join(dir, 'package.json')), '初始状态：profile 不存在')

  const plugins = BUNDLED.map((name) => ({ name, sourceDir: bundledPluginDir(name) }))
  const result = ensureProfile({ dir, plugins, log: (m) => console.log(`     · ${m}`) })
  note(fs.existsSync(path.join(dir, 'package.json')), 'profile 清单已生成')
  note(BUNDLED.every((name) => result.bundles.includes(name)), '五个随包插件都写入了 bundles', result.bundles.join(', '))
  note(fs.existsSync(path.join(dir, 'cordis.patch.yml')), 'cordis.patch.yml 已生成')
  note(fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')), 'pnpm-workspace.yaml 已生成')
  note(BUNDLED.every((name) => fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))), '五个插件都复制到了 profile/node_modules')

  // 以 Electron 内置 Node 启动随包 DSH
  const env = { ...process.env, DSH_HOME: HOME, ELECTRON_RUN_AS_NODE: '1' }
  delete env.DSH_CLIENT_RUNTIME
  console.log('  … 启动随包 DSH（Electron 内置 Node）')
  const child = spawn(ELECTRON, ['--expose-internals', DSH_BIN, 'web', '--port', String(PORT), '--no-open'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const output = []
  child.stdout.on('data', (d) => output.push(String(d)))
  child.stderr.on('data', (d) => output.push(String(d)))

  const cleanup = () => {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* 已退出 */ }
  }
  process.on('exit', cleanup)

  // 等服务真正就绪：以 stdout 里的启动令牌为准
  let root = { status: 0 }
  let sawToken = false
  for (let i = 0; i < 120; i++) {
    await sleep(1000)
    if (child.exitCode !== null) break
    if (!sawToken && /\?token=/.test(output.join(''))) {
      sawToken = true
      console.log('  … 已捕获启动令牌，开始探测路由')
    }
    if (!sawToken) continue
    root = await request('/')
    if (root.status === 401 || root.status === 200) break
  }

  if (!sawToken || child.exitCode !== null) {
    console.log('\n--- 进程输出尾部 ---')
    console.log(output.join('').split('\n').slice(-25).join('\n'))
  }

  note(sawToken, '已捕获启动令牌（表明 web 已就绪）')
  note(child.exitCode === null, '服务进程保持存活', child.exitCode === null ? '' : `已退出 code=${child.exitCode}`)
  note(root.status === 401 || root.status === 200, '服务已监听并可响应', `GET / -> ${root.status}`)

  // 0.3.0 起插件路由默认要求认证：从全新 home 里读 DSH 生成的密钥自签 cookie
  const minted = mintSessionCookie('127.0.0.1', PORT)
  note(Boolean(minted), '能从新 home 自签会话 cookie', minted ? minted.name.slice(0, 16) + '…' : '失败')
  const cookie = minted ? `${minted.name}=${minted.value}` : ''

  note((await request('/dsh-pet/widget.js')).status === 401, '无 cookie 时插件路由被拒（401）')
  const page = await request('/', cookie)
  note(page.status === 200, '带 cookie 可打开页面', `GET / -> ${page.status}`)
  note(page.body.includes('/dsh-theme/prepaint.css'), 'index 注入了 /dsh-theme/prepaint.css')
  note(page.body.includes('/dsh-theme/theme.js'), 'index 注入了 /dsh-theme/theme.js')
  note(page.body.includes('/dsh-pet/widget.js'), 'index 注入了 /dsh-pet/widget.js')

  for (const [label, pathname] of [
    ['宠物脚本', '/dsh-pet/widget.js'],
    ['宠物余额', '/dsh-pet/balance.json'],
    ['宠物图片', '/dsh-pet/image.png'],
    ['主题脚本', '/dsh-theme/theme.js'],
    ['主题数据', '/dsh-theme/theme.json'],
    ['主题预涂', '/dsh-theme/prepaint.css'],
    ['快速提问', '/dsh-quick/ask'],
  ]) {
    const res = await request(pathname, cookie)
    note([200, 400, 405].includes(res.status), `路由可用：${label}`, `${pathname} -> ${res.status}`)
  }

  cleanup()
  await sleep(500)

  const failed = report.filter((r) => !r.ok).length
  console.log(`${'─'.repeat(60)}\n${failed === 0 ? '全部通过' : `${failed} 项失败`}\n`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('验证脚本异常：', error)
  process.exit(1)
})
