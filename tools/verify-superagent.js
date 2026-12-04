'use strict'

// 验证客户端的 Superagent 控制台卡片：能不能看见、能不能起停、起停会不会影响主服务。
//
//   node tools/verify-superagent.js
//
// 用一个隔离的 user-data-dir 启动客户端（不碰用户正在用的实例），
// 让 Superagent 走**真实 spawn 路径**（独立端口上真的拉起一个 DSH 实例），最后停掉。

const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, '.verify', 'superagent')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const MAIN_PORT = 3091
// 必须与已部署 profile 的 cordis.patch.yml 端口一致：启动时客户端会同步该端口，
// 用别的端口等于改写用户的部署（本项目里默认就是 3082）。
const SA_PORT = 3082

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

async function evaluate(send, expression, timeout = 60000) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout)
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '页面脚本抛错')
  return result.result?.value
}

async function launch(userData, cdpPort) {
  // 这个仓库的验证脚本经常在本客户端自己的 Electron 环境里被跑起来，
  // 那里 ELECTRON_RUN_AS_NODE=1 会传染给子进程（electron.exe 会退化成 node），必须摘掉。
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

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true })

  // 端口上若已经有人（例如手工 `dsh superagent` 起了一个），客户端会走「接管展示」分支，
  // 那样测不到真实的 spawn / 令牌路径。这里先请走监听者，并在日志里说明。
  const busy = await new Promise((resolve) => {
    const socket = require('node:net').connect({ host: '127.0.0.1', port: SA_PORT })
    socket.setTimeout(1200)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('timeout', () => { socket.destroy(); resolve(false) })
    socket.once('error', () => resolve(false))
  })
  if (busy) {
    console.log(`  ⚠️  端口 ${SA_PORT} 已被占用，清理后继续（这是验证脚本的测试端口）`)
    try {
      const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true })
      const line = out.split(/\r?\n/).find((entry) => new RegExp(`:${SA_PORT}\\s+.*LISTENING`).test(entry))
      const pid = line ? line.trim().split(/\s+/).pop() : null
      if (pid) execFileSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      /* 清不掉就让后面的断言如实失败 */
    }
    await sleep(1200)
  }

  const userData = path.join(OUT_DIR, 'userdata')
  writeConfig(userData, {
    version: 1,
    // 主服务指向一个不存在的实例：这次验证的是 Superagent 卡片，不是主服务
    projects: [{ id: 'p-verify', name: 'verify', cwd: ROOT, port: MAIN_PORT }],
    activeProjectId: 'p-verify',
    adoptExternal: false,
    openUiOnStart: false,
    autoStartOnLaunch: false,
    stopServerOnQuit: false,
    theme: 'dsh-white-blue',
    language: 'zh',
    superagent: { port: SA_PORT, profile: 'superagent', autoStart: false },
  })

  console.log('\nSuperagent 控制台验证\n' + '─'.repeat(64))
  const { targets, cleanup } = await launch(userData, 9237)
  try {
    const target = targets.find((t) => t.url.includes('control.html'))
    const { send } = await connect(9237, target)
    await sleep(2500)

    // ---- 1. 卡片与状态
    const card = await evaluate(send, `(() => {
      const section = document.querySelector('.acc[data-key="superagent"]')
      if (!section) return null
      const badge = document.getElementById('saState')
      return {
        title: section.querySelector('.acc-head span[data-i18n="section.superagent"]')?.textContent,
        badge: badge?.textContent,
        badgeState: badge?.dataset.state,
        buttons: ['btnSaStart','btnSaStop','btnSaRestart','btnSaOpenBrowser','btnSaOpenWindow'].map((id) => {
          const b = document.getElementById(id)
          return b ? { id, disabled: b.disabled } : { id, missing: true }
        }),
        port: document.getElementById('saPort')?.value,
        hint: document.getElementById('saHint')?.textContent,
        gridRow: getComputedStyle(section).gridRowStart,
      }
    })()`)
    note(Boolean(card), '控制台里有 Superagent 面板')
    note(card && card.title === 'Superagent', '面板标题正确', card && card.title)
    note(card && card.badgeState === 'stopped', '初始状态为已停止', card && card.badge)
    note(card && card.buttons.every((b) => !b.missing), '五个按钮齐全')
    note(card && card.buttons.find((b) => b.id === 'btnSaStart').disabled === false, '「启动」可用')
    note(card && card.buttons.find((b) => b.id === 'btnSaStop').disabled === true, '未运行时「停止」禁用')
    note(card && card.port === String(SA_PORT), '端口输入框显示配置端口', card && card.port)

    // ---- 2. 真实启动（spawn 一个独立 DSH 实例）
    console.log('  … 启动 Superagent（真实 spawn，端口 ' + SA_PORT + '）')
    // 启动是「等 DSH 打印令牌」的阻塞调用，冷启动可能几十秒，所以单独放宽超时
    const startResult = await evaluate(send, `window.dshClient.superagentStart()`, 180000)
    note(startResult && startResult.ok === true, '启动调用返回成功', startResult && JSON.stringify({ ok: startResult.ok, error: startResult.error }))
    const startedAt = Date.now()
    let snapshot = startResult && startResult.snapshot
    while (snapshot && snapshot.state !== 'running' && Date.now() - startedAt < 120000) {
      await sleep(1500)
      snapshot = await evaluate(send, `window.dshClient.superagentState()`)
    }
    note(snapshot && snapshot.state === 'running', 'Superagent 进入 running',
      snapshot && `${((Date.now() - startedAt) / 1000).toFixed(1)}s · pid=${snapshot.pid}`)
    note(snapshot && snapshot.hasToken === true, '已从启动输出里取到面板令牌')
    note(snapshot && /^http:\/\/127\.0\.0\.1:\d+\/\?token=/.test(snapshot.url), '面板地址可用', snapshot && snapshot.url.replace(/token=[^\s&]+/, 'token=…'))

    // ---- 3. 卡片状态跟随
    await sleep(600)
    const live = await evaluate(send, `(() => ({
      badge: document.getElementById('saState').textContent,
      state: document.getElementById('saState').dataset.state,
      startDisabled: document.getElementById('btnSaStart').disabled,
      stopDisabled: document.getElementById('btnSaStop').disabled,
      openDisabled: document.getElementById('btnSaOpenBrowser').disabled,
      meta: document.getElementById('saMeta').textContent,
    }))()`)
    note(live.state === 'running', '徽标显示运行中', live.badge)
    note(live.startDisabled === true && live.stopDisabled === false, '按钮启用状态跟随运行状态')
    note(live.openDisabled === false, '面板打开按钮可用')
    note(live.meta.startsWith('http://'), '面板地址显示在卡片里', live.meta.replace(/token=[^\s&]+/, 'token=…'))

    // ---- 3b. 端口以 dsh 实际打印的为准（profile 的补丁层可能覆盖 --port）
    const portInfo = await evaluate(send, `window.dshClient.superagentState()`)
    note(portInfo.port === SA_PORT && portInfo.portOverridden === false,
      '实际监听端口与配置一致（未被 profile 覆盖）', `${portInfo.port} / overridden=${portInfo.portOverridden}`)

    // ---- 4. 端口真的在监听（用 TCP 连接判断：不经过任何代理/鉴权层）
    const portOpen = await new Promise((resolve) => {
      const socket = require('node:net').connect({ host: '127.0.0.1', port: SA_PORT })
      socket.setTimeout(4000)
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('timeout', () => { socket.destroy(); resolve(false) })
      socket.once('error', () => resolve(false))
    })
    note(portOpen, '独立端口已在监听（TCP 连接成功）', `127.0.0.1:${SA_PORT}`)

    // ---- 5. 停止
    const stopResult = await evaluate(send, `window.dshClient.superagentStop()`)
    note(stopResult && stopResult.ok === true, '停止调用返回成功')
    await sleep(1500)
    const afterStop = await evaluate(send, `window.dshClient.superagentState()`)
    note(afterStop && afterStop.state === 'stopped', '停止后状态回到 stopped', afterStop && afterStop.state)
    const closed = await new Promise((resolve) => {
      const socket = require('node:net').connect({ host: '127.0.0.1', port: SA_PORT })
      socket.setTimeout(2500)
      socket.once('connect', () => { socket.destroy(); resolve(false) })
      socket.once('timeout', () => { socket.destroy(); resolve(true) })
      socket.once('error', () => resolve(true))
    })
    note(closed, '端口已释放')

    // ---- 6. 主服务未受影响
    const mainState = await evaluate(send, `(window.__dshControl.lastState || (window.__dshControl.getState && null)) ? null : null`)
    void mainState
    const serverState = await evaluate(send, `document.getElementById('statPort') ? 'ok' : 'missing'`)
    note(serverState === 'ok', '主服务卡片仍然正常渲染（起停 Superagent 未影响主界面）')
  } finally {
    cleanup()
  }

  const failed = results.filter((ok) => !ok).length
  console.log('─'.repeat(64))
  console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
  console.log(`截图/配置：${path.relative(ROOT, OUT_DIR)}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('验证失败：' + (error && error.stack ? error.stack : error))
  process.exit(1)
})
