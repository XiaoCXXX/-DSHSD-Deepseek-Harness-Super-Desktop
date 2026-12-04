'use strict'

// Superagent（dsh-superagent bundle）的进程管理。
//
// 它和主服务是**两个独立的 DSH 实例**：各自一个 profile、各自一个端口，
// 因此可以同时运行——主服务照常服务日常会话，Superagent 在它自己的端口上
// 提供面板、监听 GitHub / Feishu、执行 Ticket。
//
// 这里只做三件事：按 profile 起进程、从 stdout 里抓到启动令牌、把状态说清楚。
// 具体策略（Sources / Policy / Executor）都在 Superagent 自己的面板里配置。

const { spawn, execFile } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')

const TOKEN_PATTERN = /[?&]token=([A-Za-z0-9_-]+)/
// dsh web 启动后打印的一行：`dsh web: http://127.0.0.1:3082/?token=...`
// 端口以这一行为准：profile 的 cordis.patch.yml 可能覆盖命令行传的 --port。
const URL_PATTERN = /(https?:\/\/[0-9A-Za-z.\-]+:\d+)\/?\?token=([A-Za-z0-9_-]+)/
const READY_TIMEOUT_MS = 120_000

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * @param {object} options
 * @param {() => object} options.config  读取当前配置（主进程注入）
 * @param {() => object} options.runtime 解析运行时的函数（resolveRuntime）
 * @param {object} options.logger
 * @param {(key: string, params?: object) => string} options.tr 取词
 */
class SuperagentManager extends EventEmitter {
  constructor({ config, runtime, logger, tr }) {
    super()
    this.config = config
    this.runtime = runtime
    this.logger = logger
    this.tr = tr
    this.child = null
    this.token = null
    this.actualPort = null
    this.startedAt = 0
    /** @type {'stopped'|'starting'|'running'|'stopping'|'failed'} */
    this.state = 'stopped'
    this.lastError = null
    this.lastLog = []
  }

  settings() {
    const raw = (this.config().superagent) || {}
    return {
      port: Number.isInteger(raw.port) && raw.port > 0 ? raw.port : 3082,
      profile: typeof raw.profile === 'string' && raw.profile.trim() ? raw.profile.trim() : 'superagent',
      autoStart: Boolean(raw.autoStart),
    }
  }

  snapshot() {
    const { port, profile, autoStart } = this.settings()
    const effectivePort = this.actualPort || port
    return {
      state: this.state,
      port: effectivePort,
      configuredPort: port,
      profile,
      autoStart,
      // profile 目录是否存在 = 这个 bundle 是否已经部署过
      deployed: this._deployed(),
      pid: this.child ? this.child.pid : null,
      startedAt: this.startedAt,
      lastError: this.lastError,
      // 面板地址带启动令牌：没有令牌时先给出裸地址，界面会提示尚未就绪
      url: this.token
        ? `http://127.0.0.1:${effectivePort}/?token=${encodeURIComponent(this.token)}`
        : `http://127.0.0.1:${effectivePort}/`,
      hasToken: Boolean(this.token),
      portOverridden: Boolean(this.actualPort && this.actualPort !== port),
      recentLog: this.lastLog.slice(-8),
    }
  }

  /** $DSH_HOME/profiles/<profile> 是否存在。 */
  _deployed() {
    try {
      const home = process.env.DSH_HOME || path.join(require('node:os').homedir(), '.dsh')
      return fs.existsSync(path.join(home, 'profiles', this.settings().profile, 'package.json'))
    } catch {
      return false
    }
  }

  /**
   * 把面板端口写进 profile 的 cordis.patch.yml。
   *
   * 必须这么做：profile 的补丁层**优先于**命令行 `--port`，所以只改客户端配置的话，
   * 实际监听的还是 profile 里那个端口（表现为「改了端口没生效」）。
   * 这里保持文件里其它内容原样，只替换 webserver 段的 port。
   */
  syncProfilePort() {
    try {
      const home = process.env.DSH_HOME || path.join(require('node:os').homedir(), '.dsh')
      const file = path.join(home, 'profiles', this.settings().profile, 'cordis.patch.yml')
      if (!fs.existsSync(file)) return false
      const { port } = this.settings()
      const text = fs.readFileSync(file, 'utf8')
      const block = /(- id: webserver\s*\n(?:[ \t]+.*\n)*?[ \t]+port:[ \t]*)(\d+)/
      let next
      if (block.test(text)) {
        next = text.replace(block, (_all, head) => `${head}${port}`)
      } else {
        next = `${text.replace(/\s*$/, '')}\n- id: webserver\n  config:\n    host: 127.0.0.1\n    port: ${port}\n`
      }
      if (/port:[ \t]*\d+/.test(text) && next === text) return true
      fs.writeFileSync(file, next, 'utf8')
      return true
    } catch (error) {
      this._pushLog(`could not sync the profile port: ${error.message}`)
      return false
    }
  }

  _setState(state) {
    this.state = state
    this.emit('state', this.snapshot())
  }

  _pushLog(line) {
    const text = String(line || '').trim()
    if (!text) return
    this.lastLog.push(text.slice(0, 400))
    if (this.lastLog.length > 40) this.lastLog.shift()
  }

  /** 端口上是否已有实例（客户端之外启动的也算，此时直接接管展示）。 */
  probe() {
    const { port } = this.settings()
    return new Promise((resolve) => {
      const request = http.request({ host: '127.0.0.1', port, path: '/', method: 'GET', timeout: 1200 }, (response) => {
        response.resume()
        resolve({ alive: true, status: response.statusCode })
      })
      request.on('timeout', () => { request.destroy(); resolve({ alive: false }) })
      request.on('error', () => resolve({ alive: false }))
      request.end()
    })
  }

  /**
   * 启动 Superagent 实例。
   * 与主服务相同的运行时：随包 DSH（Electron 内置 Node）。
   */
  async start({ cwd } = {}) {
    if (this.state === 'running' || this.state === 'starting') {
      return { ok: true, already: true, state: this.state }
    }

    const { port, profile } = this.settings()

    // 端口上已经有实例：视为「外部启动」，只接管展示，不去抢它的进程
    const probe = await this.probe()
    if (probe.alive) {
      this.logger.info(this.tr('log.superagent.adopted', { port }))
      this._pushLog(`127.0.0.1:${port} already listening (HTTP ${probe.status || '?'})`)
      this._setState('running')
      return { ok: true, external: true }
    }

    const runtime = this.runtime()
    if (!runtime.nodeBin || !runtime.dshBin) {
      this.lastError = this.tr('log.server.noRuntime')
      this._setState('failed')
      return { ok: false, error: this.lastError }
    }

    this.lastError = null
    this.token = null
    this.actualPort = null
    this.lastLog = []
    this._setState('starting')
    this.logger.info(this.tr('log.superagent.starting', { profile, port }))

    // profile 里的 webserver 配置优先级高于命令行，先把端口同步过去再启动
    this.syncProfilePort()

    // 位置参数是 profile 名：`dsh <profile> <app-args...>`
    const args = [...runtime.nodeArgs, runtime.dshBin, profile, '--port', String(port), '--no-open']
    const child = spawn(runtime.nodeBin, args, {
      cwd: cwd || undefined,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...runtime.env },
    })
    this.child = child
    this.startedAt = Date.now()

    const ready = new Promise((resolve) => {
      let settled = false
      const finish = (result) => {
        if (settled) return
        settled = true
        resolve(result)
      }

      const handle = (stream) => (buffer) => {
        const text = String(buffer)
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue
          this._pushLog(line)
          this.logger.write('server', `[superagent] ${line}`)
          if (/did not activate|ValidationError|incompatible with dsh/i.test(line)) {
            this.lastError = line.trim().slice(0, 300)
          }
        }
        if (!this.token) {
          const match = URL_PATTERN.exec(text)
          if (match) {
            this.token = match[2]
            const actual = /:(\d+)$/.exec(match[1])
            this.actualPort = actual ? Number(actual[1]) : null
            if (this.actualPort && this.actualPort !== this.settings().port) {
              this._pushLog(`port ${this.settings().port} overridden by the profile: serving on ${this.actualPort}`)
            }
            this._setState('running')
            finish({ ok: true })
          }
        }
      }

      child.stdout.on('data', handle('stdout'))
      child.stderr.on('data', handle('stderr'))

      child.on('error', (error) => {
        this.lastError = error.message
        this.logger.error(this.tr('log.superagent.spawnFailed', { message: error.message }))
        this.child = null
        this._setState('failed')
        finish({ ok: false, error: error.message })
      })

      child.on('exit', (code, signal) => {
        this.logger.info(this.tr('log.superagent.exited', { code: String(code), signal: signal || '-' }))
        this.child = null
        this.token = null
        this.startedAt = 0
        if (this.state !== 'stopping') this._setState(code === 0 ? 'stopped' : 'failed')
        finish({ ok: false, error: `Superagent 进程已退出（code=${code}）` })
      })

      setTimeout(async () => {
        if (settled) return
        // 超时也再探一次端口：令牌可能没被打印出来，但服务已经在监听
        const late = await this.probe()
        if (late.alive) {
          this._setState('running')
          finish({ ok: true })
        } else {
          this.lastError = this.lastError || 'Superagent 启动超时'
          finish({ ok: false, error: this.lastError })
        }
      }, READY_TIMEOUT_MS)
    })

    const result = await ready
    if (!result.ok) {
      this.stop().catch(() => {})
    }
    return result
  }

  async stop() {
    if (!this.child) {
      if (this.state !== 'stopped') this._setState('stopped')
    } else {
      const child = this.child
      this._setState('stopping')
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
      // 等它自己收尾；五秒还没走就强杀（它没有需要保住的子进程树）
      for (let i = 0; i < 50 && this.child === child; i += 1) await delay(100)
      if (this.child === child) {
        try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      }
      this.child = null
      this.token = null
      this.startedAt = 0
      this._setState('stopped')
    }
    return { ok: true }
  }

  async restart(options) {
    await this.stop()
    await delay(400)
    return this.start(options)
  }

  /** 退出客户端时收掉自己拉起的实例（外部启动的不动）。 */
  async dispose() {
    if (this.child) await this.stop()
  }
}

module.exports = { SuperagentManager }
