'use strict'

// 插件管理的集成验证：用隔离的 user-data-dir + 隔离的 DSH_HOME，
// 直接调主进程的 plugin:run，检查「卸载会记住、随包插件不给更新、空 spec 被拦下」。
//
//   node tools/verify-plugins.js

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, '.verify', 'plugins')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const CDP_PORT = 9241

const results = []
const note = (ok, label, extra) => {
  results.push(ok)
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra === undefined ? '' : '  ' + extra}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function cdpTargets() {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(2000) })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

function connect(target) {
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
      const send = (method, params = {}, timeout = 240000) => new Promise((res, rej) => {
        id += 1
        const timer = setTimeout(() => { pending.delete(id); rej(new Error('CDP 超时')) }, timeout)
        pending.set(id, { resolve: (r) => { clearTimeout(timer); res(r) }, reject: (e) => { clearTimeout(timer); rej(e) } })
        ws.send(JSON.stringify({ id, method, params }))
      })
      resolve({ ws, send })
    })
  })
}

async function evaluate(send, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '页面脚本抛错')
  return result.result?.value
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true })
  const userData = path.join(OUT, 'userdata')
  const dshHome = path.join(OUT, 'dsh-home')
  fs.mkdirSync(path.join(dshHome, 'profiles'), { recursive: true })

  // 隔离的 profile：从真实 profile 复制（含 node_modules，pnpm 的链接按绝对路径，能直接解析）
  fs.cpSync(path.join(os.homedir(), '.dsh', 'profiles', 'web'), path.join(dshHome, 'profiles', 'web'), { recursive: true })
  fs.copyFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), path.join(dshHome, '.credentials.yaml'))

  const profileDir = path.join(dshHome, 'profiles', 'web')
  const manifestPath = path.join(profileDir, 'package.json')
  const profile = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    version: 1,
    projects: [{ id: 'p-v', name: 'verify', cwd: ROOT, port: 3095 }],
    activeProjectId: 'p-v',
    adoptExternal: false,
    openUiOnStart: false,
    autoStartOnLaunch: false,
    stopServerOnQuit: false,
    theme: 'dsh-white-blue',
    language: 'zh',
  }, null, 2), 'utf8')

  console.log('\n插件管理验证（隔离 profile）\n' + '─'.repeat(64))

  const env = { ...process.env, DSH_HOME: dshHome }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(ELECTRON, ['.', '--hidden', `--user-data-dir=${userData}`, `--remote-debugging-port=${CDP_PORT}`], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const output = []
  child.stdout.on('data', (d) => output.push(String(d)))
  child.stderr.on('data', (d) => output.push(String(d)))
  const stop = () => {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* 已退出 */ }
  }

  try {
    let target = null
    for (let i = 0; i < 45 && !target; i += 1) {
      await sleep(1000)
      const targets = await cdpTargets()
      target = targets && targets.find((t) => t.url.includes('control.html'))
    }
    if (!target) throw new Error('CDP 未就绪：\n' + output.join(''))

    const { send } = await connect(target)
    await sleep(2000)

    // ---- 1. 列表带 bundled / present 标记
    const list = await evaluate(send, `window.dshClient.getState().then((s) => s.plugins)`)
    note(Array.isArray(list) && list.length > 0, '插件列表可读', `${list.length} 个`)
    note(list.every((p) => typeof p.present === 'boolean'), '每项都带 present 标记')
    note(list.some((p) => p.bundled === true), '随包插件带 bundled 标记',
      list.filter((p) => p.bundled).map((p) => p.name).join(', '))

    // ---- 2. 空 spec 被拦下（不再偷偷装宠物）
    const empty = await evaluate(send, `window.dshClient.pluginRun({ mode: 'install', spec: '' })`)
    note(empty.ok === false && empty.code === 'need-spec', '空包名被拦下并给提示', JSON.stringify(empty))

    // ---- 3. 随包链接插件不给「更新」
    const bundled = list.find((p) => p.bundled && String(p.spec).startsWith('link:'))
    if (bundled) {
      const upd = await evaluate(send, `window.dshClient.pluginRun({ mode: 'update', name: ${JSON.stringify(bundled.name)} })`)
      note(upd.ok === false && upd.code === 'bundled', '随包插件拒绝 pnpm 更新并说明原因', bundled.name)
    } else {
      note(false, '找不到 link: 形式的随包插件用于测试')
    }

    // ---- 4. 真的装一个 npm 插件
    const install = await evaluate(send, `window.dshClient.pluginRun({ mode: 'install', spec: 'dsh-thinking-slider' })`)
    note(install.ok === true, '从 npm 安装插件成功', `code=${install.code}`)
    note('dsh-thinking-slider' in (profile().dependencies || {}), 'profile 清单里出现新依赖')
    note((profile().dsh.profile.bundles || []).includes('dsh-thinking-slider'), 'bundles 里出现新插件')

    // ---- 5. 卸载它：不写进 disabledPlugins（非随包）
    const remove = await evaluate(send, `window.dshClient.pluginRun({ mode: 'remove', name: 'dsh-thinking-slider' })`)
    note(remove.ok === true, '卸载插件成功', `code=${remove.code}`)
    const afterRemove = await evaluate(send, `window.dshClient.getState()`)
    note(!(afterRemove.config.disabledPlugins || []).includes('dsh-thinking-slider'),
      '非随包插件卸载后不写 disabledPlugins')

    // ---- 6. 卸载随包插件：要记住
    const bundledName = list.find((p) => p.bundled)?.name
    const removeBundled = await evaluate(send, `window.dshClient.pluginRun({ mode: 'remove', name: ${JSON.stringify(bundledName)} })`)
    note(removeBundled.ok === true, `卸载随包插件成功（${bundledName}）`, `code=${removeBundled.code}`)
    const afterBundled = await evaluate(send, `window.dshClient.getState()`)
    note((afterBundled.config.disabledPlugins || []).includes(bundledName),
      '随包插件卸载后写进 disabledPlugins（下次启动不会再被装回来）',
      JSON.stringify(afterBundled.config.disabledPlugins))
    note(!(profile().dsh.profile.bundles || []).includes(bundledName), 'bundles 里已移除该插件')
  } finally {
    stop()
  }

  const failed = results.filter((ok) => !ok).length
  console.log('─'.repeat(64))
  console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('验证失败：' + (error && error.stack ? error.stack : error))
  process.exit(1)
})

