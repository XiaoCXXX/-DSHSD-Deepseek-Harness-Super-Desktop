'use strict'

// 验证控制台的 Superagent 卡片：它现在表达「作为 DSH 模式装没装」，
// 而不是管理独立进程。用一个隔离的 user-data-dir 启动客户端，不碰用户正在用的实例。
//
//   node tools/verify-superagent.js

const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, '.verify', 'superagent')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')

const results = []
const note = (ok, label, extra) => {
  results.push(ok)
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra === undefined ? '' : '  ' + extra}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function writeConfig(dir, config) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2), 'utf8')
}

async function cdpTargets(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

function connect(port, target) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    let id = 0
    const pending = new Map()
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message))
      else entry.resolve(message.result)
    })
    ws.addEventListener('error', reject)
    ws.addEventListener('open', () => {
      const send = (method, params = {}, timeout = 20000) => new Promise((res, rej) => {
        id += 1
        const timer = setTimeout(() => { pending.delete(id); rej(new Error('CDP 超时')) }, timeout)
        pending.set(id, { resolve: (r) => { clearTimeout(timer); res(r) }, reject: (e) => { clearTimeout(timer); rej(e) } })
        ws.send(JSON.stringify({ id, method, params }))
      })
      resolve({ ws, send })
    })
  })
}

async function evaluate(send, expression, timeout = 30000) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout)
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '页面脚本抛错')
  return result.result?.value
}

async function launch(userData, cdpPort) {
  const env = { ...process.env, DSH_CLIENT_DEV: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(ELECTRON, ['.', '--hidden', `--user-data-dir=${userData}`, `--remote-debugging-port=${cdpPort}`], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const output = []
  child.stdout.on('data', (d) => output.push(String(d)))
  child.stderr.on('data', (d) => output.push(String(d)))
  const cleanup = () => {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* 已退出 */ }
  }
  for (let i = 0; i < 45; i += 1) {
    await sleep(1000)
    const targets = await cdpTargets(cdpPort)
    if (targets && targets.some((t) => t.url.includes('control.html'))) {
      return { child, targets, cleanup, output }
    }
  }
  cleanup()
  throw new Error(`CDP 未就绪（port ${cdpPort}）：\n${output.join('')}`)
}

/** 直接问主进程：这个模式装没装（与卡片读的是同一份数据）。 */
function probeMode() {
  const { modeSnapshot } = require(path.join(ROOT, 'lib', 'superagent'))
  return modeSnapshot({ profile: 'web', serverRunning: true })
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true })
  const userData = path.join(OUT_DIR, 'userdata')
  writeConfig(userData, {
    version: 1,
    // 指向正在运行的 DSH（客户端会「接管」它，不会去停它），
    // 这样卡片才能测到「模式已启用且活着」的分支。
    projects: [{ id: 'p-verify', name: 'verify', cwd: ROOT, port: 3080 }],
    activeProjectId: 'p-verify',
    adoptExternal: true,
    openUiOnStart: false,
    autoStartOnLaunch: false,
    stopServerOnQuit: false,
    theme: 'dsh-white-blue',
    language: 'zh',
  })

  console.log('\nSuperagent 模式卡片验证\n' + '─'.repeat(64))
  const mode = probeMode()
  note(typeof mode.installed === 'boolean', '模式探测可用', `installed=${mode.installed} profile=${mode.profile}`)

  const { targets, cleanup } = await launch(userData, 9237)
  try {
    const target = targets.find((t) => t.url.includes('control.html'))
    const { send } = await connect(9237, target)
    await sleep(2500)

    const card = await evaluate(send, `(() => {
      const section = document.querySelector('.acc[data-key="superagent"]')
      if (!section) return null
      return {
        title: section.querySelector('.acc-head span[data-i18n="section.superagent"]')?.textContent,
        pillText: document.getElementById('saStateLabel')?.textContent,
        pillState: document.getElementById('saPill')?.dataset.state,
        dotClass: document.getElementById('saDot')?.className,
        meta: document.getElementById('saMeta')?.textContent,
        hint: document.getElementById('saHint')?.textContent,
        hintIsError: document.getElementById('saHint')?.classList.contains('error'),
        openButton: Boolean(document.getElementById('btnSaOpen')),
        openDisabled: document.getElementById('btnSaOpen')?.disabled,
        // 旧的进程管理控件不应再存在
        legacyControls: ['btnSaStart', 'btnSaStop', 'btnSaRestart', 'saPort', 'saAutoStart', 'saLog']
          .filter((id) => document.getElementById(id)),
        gridRow: getComputedStyle(section).gridRowStart,
      }
    })()`)

    note(Boolean(card), '控制台里有 Superagent 面板')
    note(card && card.title === 'Superagent', '面板标题正确', card && card.title)
    note(card && card.legacyControls.length === 0, '不再有起停 / 端口 / 跟随启动等进程控件', card && card.legacyControls.join(','))
    note(card && card.openButton && card.openDisabled === false, '「进入 DSH 界面」可用')

    if (mode.installed) {
      note(card && card.pillText === '已作为模式启用', '卡片显示「已作为模式启用」', card && card.pillText)
      note(card && card.pillState === 'running', '状态胶囊为运行中语义', card && card.pillState)
      note(card && String(card.dotClass).includes('running'), '圆点取运行中样式', card && card.dotClass)
      note(card && String(card.meta).includes('profile web'), '地址行显示 profile 与状态目录', card && card.meta)
      note(card && card.hintIsError === false, '未安装时才用错误色提示')
    } else {
      note(card && card.pillText === '未装进当前 profile', '卡片显示未装进 profile', card && card.pillText)
      note(card && card.hintIsError === true, '未安装时提示用错误色并给下一步')
    }
  } finally {
    cleanup()
  }

  const failed = results.filter((ok) => !ok).length
  console.log('─'.repeat(64))
  console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
  console.log(`配置：${path.relative(ROOT, OUT_DIR)}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('验证失败：' + (error && error.stack ? error.stack : error))
  process.exit(1)
})
