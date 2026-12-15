// dsh-quick-ask —— 桌面客户端「便携悬浮窗」的后端。
//
// 为什么做成 DSH 插件而不是在客户端里直连 DSH 的 RPC：
//   客户端要发一次提问，得走 DSH 的 Typert Remote 协议（HTTP POST + /api/remote.mux
//   的逻辑流）并跟进生成代码的版本。放进 DSH 进程内做，用的就是 Host 自己的服务
//   （sessionController / llm），客户端只需要连一个普通的 SSE 路由。
//
// 对外只有一个路由：
//   GET  /dsh-quick/ask?id=<客户端生成的 id>&q=<问题>&session=active|dedicated&summary=model|truncate
//   POST 同上（URL 参数不变），请求体 {"images":[{"mediaType","data","name"}]}
//   —— 附图必须用 POST：图片是 base64 的几 MB，塞不进 URL。
//   响应 text/event-stream，事件：
//     event: answer   data: {"text": "<这一轮到目前为止的正文>"}
//     event: summary  data: {"text": "<一句话简答>"}
//     event: done     data: {"sessionId": "...", "answer": "..."}
//     event: error    data: {"message": "..."}
//
// 允许「只发图不发字」（DSH 的 prompt 接受「至少一个非空文本 part 或附件」），
// 但文字与图片不能都为空。
//
// 版本：0.2.0

import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { imageParts } from './image-parts.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 解析一个 DSH 内部包。
 *
 * 为什么不能直接 `import '@deepseek-ai/dsh-llm'`：桌面客户端把随包插件以
 * `link:` 方式挂进 profile，插件文件物理上在仓库的 plugins/ 下，从那里往上
 * 找 node_modules 找不到 DSH 的内部包（它们在 DSH 自己的安装目录里）。
 * DSH 0.2.0 的启动器还帮忙兜过这一步，0.2.2 起不再兜 —— 于是静态 import
 * 直接 ERR_MODULE_NOT_FOUND，整个插件不激活。
 *
 * 这里按顺序试：
 *   1) 直接 import（装到 profile/node_modules 里、或依赖已提升时能命中）；
 *   2) 以**正在运行的 DSH 入口**（process.argv[1] = .../dsh/lib/bin.js）为锚点解析；
 *   3) 以本文件为锚点解析。
 * 都失败就返回 undefined，调用方降级（只丢摘要，不影响提问本身）。
 */
async function resolveDshPackage(specifier) {
  try {
    return await import(specifier)
  } catch {
    /* 继续换锚点 */
  }
  const anchors = []
  if (process.argv[1]) anchors.push(process.argv[1])
  try {
    anchors.push(fileURLToPath(import.meta.url))
  } catch {
    /* import.meta.url 取不到就只试 argv[1] */
  }
  for (const anchor of anchors) {
    try {
      const require = createRequire(pathToFileURL(anchor))
      const entry = require.resolve(specifier)
      return await import(pathToFileURL(entry).href)
    } catch {
      /* 换下一个锚点 */
    }
  }
  return undefined
}

const llmHelpers = (await resolveDshPackage('@deepseek-ai/dsh-llm')) ?? {}
const brandHelpers = (await resolveDshPackage('@deepseek-ai/dsh-brand')) ?? {}
const BlockAssembler = llmHelpers.BlockAssembler
const createUserMessage = llmHelpers.createUserMessage
/** brandString 只是给 TS 做品牌类型，运行时就是原值；解析不到时退化成恒等函数。 */
const brandString = typeof brandHelpers.brandString === 'function'
  ? brandHelpers.brandString
  : (id) => String(id)

const name = 'dsh-quick-ask'
// 只注入跑不掉的服务。sessions / agentDefaultModel 用 ctx.get() 取：
// 万一某个部署没编排它们，缺一个也只是能力降级，不该让整个插件装不上。
const inject = ['webServer', 'sessionController', 'llm']

const ROUTE = '/dsh-quick/ask'
/** 不调模型时，简答直接截断到这个长度。 */
const TRUNCATE_CHARS = 160
/** 摘要调用最多花多久；超时就先用截断顶着，别让气泡一直转。 */
const SUMMARY_TIMEOUT_MS = 20000
/** 一问一答的总预算。 */
const ANSWER_TIMEOUT_MS = 10 * 60 * 1000
/** 专用会话的标题，方便用户在 DSH 侧边栏里认出来。 */
const DEDICATED_TITLE = '快速提问 / Quick ask'

/** 记住专用会话 id 的小状态文件，用于跨重启把快速提问集中到同一个会话。 */
function stateFile() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, '.dsh-quick-ask.json')
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeState(patch) {
  try {
    const file = stateFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({ ...readState(), ...patch }, null, 2)}\n`, 'utf8')
  } catch (error) {
    console.log(`[quick-ask] 专用会话 id 记不下来：${error?.message || error}`)
  }
}

/** 把一段文本压到 TRUNCATE_CHARS 以内，尽量断在句子边界。 */
function truncate(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  if (flat.length <= TRUNCATE_CHARS) return flat
  const head = flat.slice(0, TRUNCATE_CHARS)
  const marks = ['。', '.', '！', '!', '？', '?', '；', ';']
  const cut = Math.max(...marks.map((mark) => head.lastIndexOf(mark)))
  return `${cut > TRUNCATE_CHARS * 0.5 ? head.slice(0, cut + 1) : head}…`
}

/** 图片 part 的校验规则在 ./image-parts.js（单独文件，便于脱离 DSH 运行时单测）。 */

/** 读请求体（带图时是 JSON）。超过上限就放弃，避免被一个大 body 拖住。 */
function readBody(req, limit = 24 * 1024 * 1024) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        req.destroy()
        resolve('')
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}


/** 从一个 assistant 消息里取纯文本（tool-call 块不算）。 */
function textOfMessage(message) {
  const content = message && Array.isArray(message.content) ? message.content : []
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

/**
 * 提问的 requestId 会被回显成用户消息的 rpcId；字段名在几个包之间不完全一致，这里都认。
 * 拿不到也不致命：调用方有兜底（超时后按「下一条 assistant/message」算）。
 */
function rpcIdOf(event) {
  const data = event && event.data
  if (!data || typeof data !== 'object') return undefined
  return data.rpcId ?? data.source?.rpcId ?? data.message?.source?.rpcId
}

/**
 * 子代理会话不进「当前活跃会话」的候选。
 * 只认 header.origin —— fork 出来的会话也会带 parentSession，但 origin 不是 subagent。
 */
function isSubagent(session) {
  return Boolean(session && session.header && session.header.origin === 'subagent')
}

/** turn/end 的 reason → 失败原因；成功返回 null。 */
function turnFailure(reason) {
  if (!reason || typeof reason !== 'object') return null
  if (reason.kind === 'completed') return null
  if (reason.kind === 'error') {
    const failure = reason.error || {}
    return `模型出错：${failure.message || failure.code || 'unknown'}`
  }
  if (reason.kind === 'aborted') return '这一轮被中止了'
  if (reason.kind === 'max-tokens') return '回答达到输出上限'
  return `这一轮没有正常结束（${reason.kind}）`
}

function apply(ctx) {
  /** sessionId -> watch。同一会话同时只允许一个在等的提问。 */
  const watches = new Map()
  /** 最近出现过事件的普通会话，作为「当前活跃会话」的优先候选。 */
  let lastActiveSessionId = null
  /** 专用会话 id，建一次就复用。 */
  let dedicatedSessionId = null

  function emit(res, type, payload) {
    if (res.writableEnded) return
    res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
  }

  // ---------------------------------------------------------------- 无推理档位

  // 悬浮窗的要求是「越快越好」，所以快速提问那一轮一律关掉推理。
  //
  // DSH 0.3.0 起，`agent/request` 瀑布不再允许改 provider/model/reasoningEffort
  // （改了会直接抛错，表现为这一轮永远不出结果），官方要求「在 step 准备之前
  // 调 agent.model.select()」。专用会话本来就是快速提问专用的，把「关闭推理」
  // 记到会话的选择上正合适；而且不走 sessionController.selectModel —— 那条路会
  // 顺手 agentDefaultModel.saveSelection()，把用户以后所有新会话的默认档位改掉。
  async function silenceReasoning(sessionId) {
    try {
      // sessionController 的 agents 是运行时属性（TS 里 private）：用它把会话
      // resume 成 live Agent，才能在其 step 准备前调 model.select()。
      const controller = ctx.sessionController
      const resolver = controller && controller.agents
      if (!resolver || typeof resolver.resolveAgent !== 'function') return
      const found = await resolver.resolveAgent(sessionId)
      const agent = found && found.agent
      const model = agent && agent.model
      if (!model || typeof model.select !== 'function') return
      const current = typeof model.current === 'function' ? model.current() : undefined
      if (!current || !current.provider || !current.model) return
      if (current.reasoningEffort === 'off') return
      const selection = { provider: current.provider, model: current.model, reasoningEffort: 'off' }
      // 先让 llm 校验这个档位：模型压根没声明 off 时别硬改，沿用默认档位。
      if (ctx.llm && typeof ctx.llm.resolveCallConfig === 'function') {
        try {
          await ctx.llm.resolveCallConfig(selection)
        } catch {
          return
        }
      }
      model.select(selection)
      console.log(`[quick-ask] 会话 ${sessionId} 关闭推理（${current.provider}/${current.model}）`)
    } catch (error) {
      // 拿不到内部句柄就沿用默认档位：答案照出，只是会带推理。
      console.log(`[quick-ask] 关闭推理失败（沿用默认档位）：${error?.message || error}`)
    }
  }

  // ---------------------------------------------------------------- 会话观察

  ctx.on('session/event', (session, event) => {
    const sessionId = session && session.id
    if (!sessionId) return
    if (!isSubagent(session)) lastActiveSessionId = sessionId
    const watch = watches.get(sessionId)
    if (watch) watch.observe(event)
  })

  ctx.on('session/disposed', (session) => {
    const watch = session && session.id ? watches.get(session.id) : null
    if (watch) watch.fail(new Error('会话已销毁'))
  })

  // ---------------------------------------------------------------- 选会话

  /** 最近活跃的普通会话：优先「刚有过事件的那个」，否则用列表里最新的。 */
  async function activeSession() {
    if (lastActiveSessionId) {
      const live = ctx.get('sessions')?.get?.(lastActiveSessionId)
      // 已经被回收的会话也可能还能 resume，交给 sessionController 处理
      if (live === undefined || !isSubagent(live)) return lastActiveSessionId
      lastActiveSessionId = null
    }
    try {
      const { items } = await ctx.sessionController.list({}, AbortSignal.timeout(5000))
      const ordinary = items.filter((row) => row.origin !== 'subagent')
      if (ordinary.length > 0) return ordinary[0].sessionId
    } catch (error) {
      ctx.logger?.warn?.(`[quick-ask] 列会话失败：${error?.message || error}`)
    }
    return null
  }

  /**
   * 专用会话。要求是「所有快速提问集中在一个会话里」，所以必须跨重启复用。
   *
   * 做法：id 记在 $DSH_HOME/.dsh-quick-ask.json，下次启动先用 `list()` 做一次**冷读**
   * 确认它还在（不激活 Agent、不消耗任何东西），在就直接交给 prompt；不在就新建。
   *
   * 两个踩过的坑，记在这里免得重犯：
   *   1. `list()` 返回的 SessionSummary **没有 title 字段**，只有 `projections?` 那个
   *      可能缺失的缓存提示。所以不能靠标题认自己的会话，得靠记下来的 id。
   *   2. 不要先 `create({sessionId})` 去「收养」旧会话——收养本身会成功，但之后
   *      prompt 进去那一轮永远不产生任何事件。恢复会话是 prompt 自己的职责。
   */
  async function dedicatedSession() {
    if (dedicatedSessionId) return dedicatedSessionId

    const saved = readState().dedicatedSessionId
    if (saved) {
      try {
        const { items } = await ctx.sessionController.list({}, AbortSignal.timeout(5000))
        if (items.some((row) => row.sessionId === saved)) {
          dedicatedSessionId = saved
          console.log(`[quick-ask] 复用专用会话 ${saved}`)
          return dedicatedSessionId
        }
        console.log(`[quick-ask] 记录的专用会话 ${saved} 已不在，改为新建`)
      } catch (error) {
        console.log(`[quick-ask] 列会话失败，改为新建专用会话：${error?.message || error}`)
      }
    }

    const created = await ctx.sessionController.create({ cwd: process.cwd() })
    dedicatedSessionId = created.sessionId
    writeState({ dedicatedSessionId })
    try {
      await ctx.sessionController.rename({ sessionId: dedicatedSessionId, title: DEDICATED_TITLE })
    } catch { /* 标题是锦上添花 */ }
    console.log(`[quick-ask] 新建专用会话 ${dedicatedSessionId}`)
    return dedicatedSessionId
  }

  async function targetSession(mode) {
    if (mode === 'active') {
      const active = await activeSession()
      // 活跃会话实在找不到才退回专用会话；默认（mode 缺省）就是专用会话，
      // 悬浮窗的提问必须独立分开，不能因为参数没传对就漏进正在聊的那段对话。
      return active || dedicatedSession()
    }
    return dedicatedSession()
  }

  // ---------------------------------------------------------------- 一句话简答

  /** 摘要走哪个模型：优先这一轮回答实际用的路由，其次部署默认。 */
  function summaryRoute(used) {
    if (used && used.provider && used.model) return { provider: used.provider, model: used.model }
    try {
      const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
      if (fallback && fallback.provider && fallback.model) return fallback
    } catch { /* 拿不到就走截断 */ }
    return null
  }

  async function summarize(answer, used, sessionId) {
    const route = summaryRoute(used)
    if (!route) return null
    // 摘要依赖 dsh-llm 的组装器。解析不到就跳过摘要（调用方会退回截断），
    // 不能因为一个可选能力把整个提问流程带崩。
    if (typeof BlockAssembler !== 'function' || typeof createUserMessage !== 'function') {
      console.warn('[quick-ask] 拿不到 @deepseek-ai/dsh-llm 的 BlockAssembler，摘要降级为截断')
      return null
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS)
    const call = async (extra) => {
      const assembler = new BlockAssembler()
      for await (const chunk of ctx.llm.stream({
        provider: route.provider,
        model: route.model,
        messages: [createUserMessage({
          content: [{
            type: 'text',
            text: `把下面这段回答压缩成一句话，直接输出这句话本身，不要任何前后缀：\n\n${answer}`,
          }],
          source: { kind: 'plugin', plugin: name },
        })],
        system: '你在做摘要。只输出一句话，不要 Markdown、不要引号、不要解释。用回答本身的语言。',
        maxTokens: 256,
        sessionId,
        signal: controller.signal,
        ...extra,
      })) {
        assembler.push(chunk)
      }
      if (assembler.finish.kind !== 'stop') return null
      const text = assembler.blocks()
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join(' ')
        .trim()
      return text || null
    }
    try {
      // 摘要同样不要推理：模型直接给一句话
      try {
        return await call({ reasoningEffort: 'off' })
      } catch (error) {
        // 换一个不认 off 的适配器时就退回默认档位，别把摘要整条丢掉
        if (!/reasoning effort|UNSUPPORTED_REASONING_EFFORT/i.test(String(error?.message || error))) throw error
        return await call({})
      }
    } finally {
      clearTimeout(timer)
    }
  }

  // ---------------------------------------------------------------- 一次提问

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const question = String(url.searchParams.get('q') || '').trim()
    // 缺省即专用会话：只有显式传 session=active 才复用当前活跃会话
    const mode = url.searchParams.get('session') === 'active' ? 'active' : 'dedicated'
    const summaryMode = url.searchParams.get('summary') === 'truncate' ? 'truncate' : 'model'
    const id = String(url.searchParams.get('id') || '')

    // 带图时是 POST + JSON 体；不带图是普通 GET，body 为空。
    // 图片只能走请求体：base64 的几 MB 塞不进 URL。
    let images = []
    if (req.method === 'POST') {
      const raw = await readBody(req)
      if (raw) {
        try {
          images = imageParts(JSON.parse(raw).images)
        } catch (error) {
          console.log(`[quick-ask] 请求体解析失败，按纯文本提问继续：${error?.message || error}`)
        }
      }
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })

    // 允许「只发图不问字」：DSH 的 prompt 接受「至少一个非空文本 part 或附件」
    if (!question && !images.length) {
      emit(res, 'error', { message: '问题和图片不能都为空' })
      res.end()
      return
    }

    let sessionId
    try {
      sessionId = await targetSession(mode)
      console.log(`[quick-ask] 提问落入会话 ${sessionId}（模式 ${mode}）`)
    } catch (error) {
      emit(res, 'error', { message: `无法打开会话：${error?.message || error}` })
      res.end()
      return
    }
    if (!sessionId) {
      emit(res, 'error', { message: '没有可用的会话' })
      res.end()
      return
    }
    if (watches.has(sessionId)) {
      emit(res, 'error', { message: '该会话上已经有一个快速提问在跑' })
      res.end()
      return
    }

    const requestId = brandString(id || `quick-${Date.now().toString(36)}`)
    let settle
    const done = new Promise((resolve) => { settle = resolve })

    const watch = {
      phase: 'awaiting',     // awaiting → running → done
      turn: null,
      answer: '',
      route: null,
      timer: null,
      observe(event) {
        const data = event && event.data
        if (watch.phase === 'awaiting') {
          // 用户消息把提问的 rpcId 回显在 source 上，用它认领这一轮
          if (rpcIdOf(event) !== requestId) return
          watch.phase = 'running'
        }
        if (watch.phase !== 'running') return
        // turn/start 是我们唯一能拿到轮次号的地方（user/message 的 data 就是消息本身，
        // 没有 turn 字段）。认出来之后，只统计这一轮的事件。
        if (event.type === 'turn/start' && data && typeof data.turn === 'number') {
          if (watch.turn === null) watch.turn = data.turn
          return
        }
        // 认准自己那一轮，别把会话里别的 turn 算进来
        if (watch.turn !== null && data && typeof data.turn === 'number' && data.turn !== watch.turn) return

        if (event.type === 'assistant/message') {
          const message = data && data.message
          // interrupted 的只是被取消时已交付的前缀，不作为最终答案
          const text = textOfMessage(message)
          if (text) {
            watch.answer = text
            watch.route = (message && message.source) || watch.route
            emit(res, 'answer', { text })
          }
          return
        }
        if (event.type === 'turn/end') {
          const failure = turnFailure(data && data.reason)
          if (failure) watch.fail(new Error(failure))
          else watch.finish()
        }
      },
      async finish() {
        if (watch.phase === 'done') return
        watch.phase = 'done'
        clearTimeout(watch.timer)
        watches.delete(sessionId)
        const answer = watch.answer
        let summary = ''
        if (summaryMode === 'model' && answer) {
          try {
            summary = await summarize(answer, watch.route, sessionId) || ''
          } catch (error) {
            ctx.logger?.warn?.(`[quick-ask] 摘要失败，退回截断：${error?.message || error}`)
          }
        }
        if (!summary) summary = truncate(answer)
        emit(res, 'summary', { text: summary })
        emit(res, 'done', { sessionId, answer })
        res.end()
        settle()
      },
      fail(error) {
        if (watch.phase === 'done') return
        watch.phase = 'done'
        clearTimeout(watch.timer)
        watches.delete(sessionId)
        emit(res, 'error', { message: error?.message || String(error) })
        res.end()
        settle()
      },
    }

    watches.set(sessionId, watch)
    watch.timer = setTimeout(() => watch.fail(new Error('回答超时')), ANSWER_TIMEOUT_MS)
    // rpcId 回显的字段名不是公开契约。等 5 秒还没配上，就按「下一条 assistant/message」算，
    // 免得因为字段改名而永远挂在这里。
    const grace = setTimeout(() => {
      if (watch.phase === 'awaiting') watch.phase = 'running'
    }, 5000)
    done.then(() => clearTimeout(grace))

    res.on('close', () => {
      if (watch.phase !== 'done') {
        clearTimeout(watch.timer)
        clearTimeout(grace)
        watches.delete(sessionId)
        watch.phase = 'done'
        settle()
      }
    })

    try {
      // 文本 part 在前、图片在后：模型先读到问题再看图。
      // 纯图片提问时不塞空的文本 part（空 part 会被 DSH 的校验判为无效内容）。
      const content = []
      if (question) content.push({ type: 'text', text: question })
      for (const part of images) content.push(part)
      if (images.length) {
        console.log(`[quick-ask] 附带 ${images.length} 张图（${images.map((p) => p.mediaType).join(', ')}）`)
      }
      // 关推理必须在 step 准备之前调 agent.model.select()（0.3.0 起 waterfall 不让改）
      await silenceReasoning(sessionId)
      await ctx.sessionController.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content,
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }, AbortSignal.timeout(15000))
    } catch (error) {
      watch.fail(new Error(`发送失败：${error?.message || error}`))
      return
    }

    await done
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    handler: (req, res) => {
      handle(req, res).catch((error) => {
        ctx.logger?.warn?.(`[quick-ask] 未捕获错误：${error?.message || error}`)
        try {
          emit(res, 'error', { message: String(error?.message || error) })
          if (!res.writableEnded) res.end()
        } catch { /* 连接已经没了 */ }
      })
    },
  }))
}

export { name, inject, apply }
