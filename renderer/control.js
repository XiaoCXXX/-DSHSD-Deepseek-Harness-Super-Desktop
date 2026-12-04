'use strict'

// 悬浮选项栏 / 全窗口控制台 的渲染逻辑。
//
// 整体包在 IIFE 里：传统 <script> 的顶层声明会落进全局作用域，
// 与 i18n.js 等脚本的同名声明冲突会直接变成语法错误。

;(function () {

const api = window.dshClient
const { t, applyStatic, setMessages } = window.__dshI18n
const $ = (id) => document.getElementById(id)

// 随包分发的宠物插件。旧名字 dsh-whale-widget 会被客户端在启动时清理掉，
// 所以「安装」按钮必须用新名字，否则装完下一次启动就被删了。
const PET_NAME = 'dsh-desktop-pet'

let current = null
let logBuffer = []
let logFilter = 'all'
let lastSize = { width: 0, height: 0 }
let lastLanguage = ''
let editingProject = false
const MAX_LOG_LINES = 800
const isConsole = () => document.body.dataset.surface === 'console'

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function fmtMoney(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '--'
  if (number === 0) return '0.00'
  return Math.abs(number) >= 1 ? number.toFixed(2) : number.toFixed(4)
}

function formatUptime(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  const totalMinutes = Math.floor(seconds / 60)
  if (totalMinutes >= 60) {
    return t('service.uptimeHours', { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 })
  }
  return t('service.uptime', { minutes: totalMinutes, seconds: String(seconds % 60).padStart(2, '0') })
}

// ---------------------------------------------------------------- 尺寸上报

/** 面板以外必须不占视图区域，否则会挡住 DSH 界面的点击。 */
function reportSize() {
  // 拖动中不上报尺寸：主进程此时会忽略它（几何冻结），但少发一次 IPC 就少一次
  // 无谓的主进程唤醒。拖动结束后 end() 会补报一次真实尺寸。
  if (document.body.classList.contains('dragging')) return
  const rect = document.body.getBoundingClientRect()
  const width = Math.ceil(rect.width)
  const height = Math.ceil(rect.height)
  if (width === lastSize.width && height === lastSize.height) return
  lastSize = { width, height }
  api.overlayResize(lastSize)
}

function afterLayoutChange() {
  requestAnimationFrame(() => {
    reportSize()
    requestAnimationFrame(reportSize)
  })
}

// ---------------------------------------------------------------- 折叠面板

const COLLAPSE_MS = 180

/**
 * 展开/收起主面板。
 * 收起时先播放淡出动画，动画结束再 display:none——
 * 否则视图会立刻缩到悬浮条大小，看不出过渡。
 */
function setExpanded(expanded) {
  // 控制台形态铺满窗口、面板常驻展开，禁止被快捷键/双击/托盘命令意外收起成白屏
  if (isConsole()) return
  const panel = $('panel')
  const toggle = $('btnToggle')
  clearTimeout(setExpanded._timer)

  if (expanded) {
    panel.classList.remove('hidden')
    // 强制一次重排，保证从「隐藏」到「可见」之间真的产生过渡
    void panel.offsetHeight
    panel.classList.remove('panel-leaving')
    toggle.classList.add('is-open')
    toggle.setAttribute('aria-expanded', 'true')
    toggle.title = t('bar.collapse')
  } else {
    panel.classList.add('panel-leaving')
    setExpanded._timer = setTimeout(() => {
      panel.classList.add('hidden')
      panel.classList.remove('panel-leaving')
      afterLayoutChange()
    }, COLLAPSE_MS)
    toggle.classList.remove('is-open')
    toggle.setAttribute('aria-expanded', 'false')
    toggle.title = t('bar.expand')
  }
  afterLayoutChange()
}

function isExpanded() {
  return !$('panel').classList.contains('hidden')
}

function bindAccordion() {
  for (const head of document.querySelectorAll('.acc-head')) {
    head.addEventListener('click', () => {
      // 控制台形态下各卡片常驻展开，点击标题不折叠（避免隐藏内容且无箭头恢复）
      if (isConsole()) return
      head.closest('.acc').classList.toggle('open')
      afterLayoutChange()
    })
  }
}

// ---------------------------------------------------------------- 形态与主题

let lastSurface = ''

/** 服务未运行 → 全面控制台（铺满窗口、面板全开）；启动中/运行中 → 右上角悬浮条。 */
function applySurface() {
  const raw = (current && current.surface) || 'bar'
  // 悬浮窗是**另一个窗口**，主窗口在它打开时照常显示；这里按悬浮条渲染即可
  const next = raw === 'console' ? 'console' : 'bar'
  // 悬浮窗开着时，主界面要能把它关掉
  const inBubble = raw === 'bubble'
  const back = $('btnLeaveBubble')
  if (back) back.hidden = !inBubble
  const changed = next !== lastSurface
  document.documentElement.dataset.surface = next
  document.body.dataset.surface = next
  if (next === 'console') {
    const panel = $('panel')
    clearTimeout(setExpanded._timer)
    panel.classList.remove('hidden', 'panel-leaving')
    for (const acc of document.querySelectorAll('.acc')) acc.classList.add('open')
  } else if (lastSurface === 'console') {
    // 从控制台回到悬浮条：收起面板，避免一出现就铺满屏幕
    clearTimeout(setExpanded._timer)
    $('panel').classList.add('hidden')
    $('panel').classList.remove('panel-leaving')
    const toggle = $('btnToggle')
    if (toggle) {
      toggle.classList.remove('is-open')
      toggle.setAttribute('aria-expanded', 'false')
      toggle.title = t('bar.expand')
    }
  }
  if (changed && lastSurface !== '') {
    document.body.classList.add('surface-anim')
    setTimeout(() => document.body.classList.remove('surface-anim'), 260)
  }
  lastSurface = next
}

/** 客户端界面主题：只改 body 的 data-theme，颜色由 theme-tokens.css 决定。 */
function applyTheme(animate = false) {
  const next = (current && current.config && current.config.theme) || 'dsh-white-blue'
  const changed = document.body.dataset.theme !== next
  if (changed && animate) {
    // 只在切换的那一刻打开颜色过渡，避免平时悬停/重绘也被拖慢
    document.body.classList.add('theme-anim')
    clearTimeout(applyTheme._timer)
    applyTheme._timer = setTimeout(() => document.body.classList.remove('theme-anim'), 340)
  }
  document.documentElement.dataset.theme = next
  document.body.dataset.theme = next
  const scheme = getComputedStyle(document.body).colorScheme
  if (scheme) document.documentElement.style.colorScheme = scheme
}

function renderThemes() {
  const select = $('optTheme')
  if (!select) return
  const list = Array.isArray(current && current.themes) ? current.themes : []
  const signature = list.map((theme) => theme.id).join(',')
  if (select.dataset.signature !== signature) {
    select.innerHTML = list
      // 主题名走词典（词典缺失时回落到主题自带的 label）
      .map((theme) => `<option value="${escapeHtml(theme.id)}">${escapeHtml(t(`theme.${theme.id}`) === `theme.${theme.id}` ? theme.label : t(`theme.${theme.id}`))}</option>`)
      .join('')
    select.dataset.signature = signature
  }
  select.value = (current && current.config && current.config.theme) || 'dsh-white-blue'
}

function renderLanguages() {
  const select = $('optLanguage')
  if (!select) return
  const list = Array.isArray(current && current.languages) ? current.languages : []
  const signature = list.map((language) => language.id).join(',')
  if (select.dataset.signature !== signature) {
    select.innerHTML = list
      .map((language) => `<option value="${escapeHtml(language.id)}">${escapeHtml(language.label)}</option>`)
      .join('')
    select.dataset.signature = signature
  }
  select.value = (current && current.language) || 'zh'
}

// ---------------------------------------------------------------- 渲染

function renderBar() {
  const snapshot = current.server
  const pill = $('statusPill')
  if (pill) pill.dataset.state = snapshot.state
  $('bar').dataset.state = snapshot.state
  $('dot').className = `dot ${snapshot.state}`
  $('barState').textContent = t(`state.${snapshot.state}`)
  const sub = $('consoleSub')
  if (sub) {
    sub.textContent = snapshot.state === 'stopped' ? t('app.consoleSub') : t('app.consoleSubActive')
  }
  const balEl = $('barBalance')
  balEl.textContent = current.balance
    ? `${current.balance.currency || ''} ${fmtMoney(current.balance.totalBalance)}`.trim()
    : '--'
  balEl.classList.toggle('has-value', Boolean(current.balance))

  const busy = snapshot.state === 'starting' || snapshot.state === 'stopping'
  const active = snapshot.state === 'running' || snapshot.state === 'external'
  $('btnQuickStart').disabled = active || busy
  $('btnQuickStop').disabled = !active || busy
  $('btnQuickRestart').disabled = busy
  $('btnQuickRestart').classList.toggle('is-busy', busy)
}

function renderServer() {
  const snapshot = current.server
  const bits = []
  if (snapshot.port) bits.push(t('service.port', { port: snapshot.port }))
  if (snapshot.pid) bits.push(`PID ${snapshot.pid}`)
  if (snapshot.startedAt) bits.push(formatUptime(snapshot.startedAt))
  if (snapshot.cwd) bits.push(snapshot.cwd)
  $('serverMeta').textContent = bits.join('  ·  ') || '—'

  const statPort = $('statPort')
  const statUptime = $('statUptime')
  const statPid = $('statPid')
  if (statPort) statPort.textContent = snapshot.port ? `:${snapshot.port}` : '--'
  if (statUptime) statUptime.textContent = snapshot.startedAt ? formatUptime(snapshot.startedAt) : '--'
  if (statPid) statPid.textContent = snapshot.pid ? String(snapshot.pid) : '--'

  const busy = snapshot.state === 'starting' || snapshot.state === 'stopping'
  const active = snapshot.state === 'running' || snapshot.state === 'external'
  $('btnStart').disabled = active || busy
  $('btnStop').disabled = !active || busy
  $('btnRestart').disabled = busy
  $('btnRestart').classList.toggle('is-busy', busy)
  $('btnBrowser').disabled = !active

  const hint = $('serverHint')
  if (snapshot.lastError) {
    hint.textContent = t('service.hint.lastError', { message: snapshot.lastError })
    hint.className = 'hint error'
  } else if (snapshot.state === 'external') {
    hint.textContent = t('service.hint.external')
    hint.className = 'hint'
  } else if (snapshot.state === 'running') {
    hint.textContent = t('service.hint.running')
    hint.className = 'hint'
  } else {
    hint.textContent = ''
    hint.className = 'hint'
  }
}

function renderProjects(force = false) {
  // 正在编辑/新建项目时跳过状态推送触发的重绘，避免把用户未保存的表单输入冲掉
  if (editingProject && !force) return
  editingProject = false
  const host = $('projects')
  const { projects, activeProjectId } = current.config
  host.innerHTML = ''

  for (const project of projects) {
    const row = document.createElement('div')
    row.className = `project${project.id === activeProjectId ? ' active' : ''}`
    row.innerHTML = `
      <div class="radio" title="${escapeHtml(t('projects.setActive'))}"></div>
      <div class="info">
        <div class="name">${escapeHtml(project.name)}</div>
        <div class="path">${escapeHtml(project.cwd)}</div>
      </div>
      <div class="port">:${project.port}</div>
      <div class="row-actions">
        <button class="btn tiny" data-act="edit">${escapeHtml(t('projects.edit'))}</button>
        <button class="btn tiny danger" data-act="remove" ${projects.length <= 1 ? 'disabled' : ''}>${escapeHtml(t('projects.delete'))}</button>
      </div>`
    row.querySelector('.radio').addEventListener('click', async () => {
      if (project.id === current.config.activeProjectId) return
      await api.setActiveProject(project.id)
    })
    row.querySelector('[data-act="edit"]').addEventListener('click', () => editProject(row, project))
    row.querySelector('[data-act="remove"]').addEventListener('click', () => api.removeProject(project.id))
    host.appendChild(row)
  }
}

function editProject(row, project) {
  editingProject = true
  row.innerHTML = `
    <div class="editor">
      <input data-field="name" placeholder="${escapeHtml(t('projects.field.name'))}" value="${escapeHtml(project.name)}" />
      <input data-field="port" type="number" min="1" max="65535" placeholder="${escapeHtml(t('projects.field.port'))}" value="${project.port}" />
      <div class="full">
        <input data-field="cwd" placeholder="${escapeHtml(t('projects.field.cwd'))}" value="${escapeHtml(project.cwd)}" />
        <button class="btn tiny" data-act="browse">${escapeHtml(t('projects.browse'))}</button>
      </div>
      <div class="full">
        <button class="btn tiny primary" data-act="save">${escapeHtml(t('projects.save'))}</button>
        <button class="btn tiny" data-act="cancel">${escapeHtml(t('projects.cancel'))}</button>
      </div>
    </div>`
  const input = (field) => row.querySelector(`[data-field="${field}"]`)
  const cancelEdit = () => { editingProject = false; renderProjects(true); afterLayoutChange() }
  const saveEdit = async () => {
    const port = Number(input('port').value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) { input('port').focus(); return }
    editingProject = false
    await api.upsertProject({
      id: project.id,
      name: input('name').value.trim() || t('projects.untitled'),
      cwd: input('cwd').value.trim(),
      port,
    })
  }
  input('name').focus()
  afterLayoutChange()

  row.querySelector('[data-act="browse"]').addEventListener('click', async () => {
    const picked = await api.pickDirectory()
    if (picked) input('cwd').value = picked
  })
  row.querySelector('[data-act="cancel"]').addEventListener('click', cancelEdit)
  row.querySelector('[data-act="save"]').addEventListener('click', saveEdit)
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); saveEdit() }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelEdit() }
  })
}

// ---------------------------------------------------------------- 插件命令反馈

/**
 * 插件面板的状态行。
 *
 * 插件命令是一次 pnpm + GitHub 的长操作，成功和失败都得在界面上说出来：
 * 以前这里把 api.pluginRun() 的返回值直接丢掉，失败时用户看到的就是「点了没反应」，
 * 于是看起来就是「装插件这个功能坏了」。
 */
function pluginStatusNode() {
  let node = $('pluginStatus')
  if (node) return node
  node = document.createElement('p')
  node.id = 'pluginStatus'
  node.className = 'hint plugin-status'
  const section = document.querySelector('.acc[data-key="plugins"]')
  const hint = section ? section.querySelector('.hint') : null
  if (hint && hint.parentNode) hint.parentNode.insertBefore(node, hint)
  else if (section) {
    const body = section.querySelector('.acc-body')
    if (body) body.appendChild(node)
  }
  return node
}

const PLUGIN_TONE_COLOR = { busy: '', ok: 'var(--c-success)', error: 'var(--c-danger)' }

function setPluginStatus(text, tone) {
  const node = pluginStatusNode()
  if (!node) return
  node.textContent = text || ''
  node.style.color = PLUGIN_TONE_COLOR[tone] || ''
  afterLayoutChange()
}

/** 跑一次插件命令，并把结果写在面板上（成功、失败都要说）。 */
async function runPlugin(payload) {
  setPluginStatus(t('plugins.running'), 'busy')
  let result
  try {
    result = await api.pluginRun(payload)
  } catch (error) {
    result = { ok: false, detail: (error && error.message) || String(error) }
  }
  // 命令会改 profile 清单：重新取一次状态，让插件列表跟着变
  try {
    current = await api.getState()
    renderPlugins()
  } catch {
    /* 取不到状态就保持原样，至少状态行还能说明结果 */
  }
  if (result && result.ok) {
    setPluginStatus(t('plugins.done'), 'ok')
  } else {
    const raw = result && (result.detail || result.error || (result.code !== undefined ? `code=${result.code}` : ''))
    setPluginStatus(t('plugins.failed', { detail: raw ? String(raw).slice(0, 300) : '?' }), 'error')
  }
  return result
}

function renderPlugins() {
  const host = $('plugins')
  const list = current.plugins || []
  $('pluginCount').textContent = String(list.length)
  host.innerHTML = ''

  if (!list.some((plugin) => plugin.name === PET_NAME)) {
    const row = document.createElement('div')
    row.className = 'plugin'
    row.innerHTML = `
      <div class="info">
        <div class="name">${escapeHtml(PET_NAME)}</div>
        <div class="sub">${escapeHtml(t('plugins.notInstalled'))}</div>
      </div>
      <div class="row-actions"><button class="btn tiny primary" data-act="install">${escapeHtml(t('plugins.install'))}</button></div>`
    row.querySelector('[data-act="install"]').addEventListener('click', () => runPlugin({ mode: 'install' }))
    host.appendChild(row)
  }

  for (const plugin of list) {
    const row = document.createElement('div')
    row.className = 'plugin'
    const versionText = plugin.version ? `v${escapeHtml(plugin.version)}` : escapeHtml(t('plugins.versionUnknown'))
    const layerText = plugin.bundle ? ` · ${escapeHtml(t('plugins.uiLayer'))}` : ''
    row.innerHTML = `
      <div class="info">
        <div class="name">${escapeHtml(plugin.name)}</div>
        <div class="sub">${versionText}${layerText}</div>
      </div>
      ${plugin.bundle ? '<span class="tag">bundle</span>' : ''}
      <div class="row-actions">
        <button class="btn tiny" data-act="update">${escapeHtml(t('plugins.update'))}</button>
        <button class="btn tiny danger" data-act="remove">${escapeHtml(t('plugins.uninstall'))}</button>
      </div>`
    row.querySelector('[data-act="update"]').addEventListener('click', () => runPlugin({ mode: 'update', name: plugin.name }))
    row.querySelector('[data-act="remove"]').addEventListener('click', () => runPlugin({ mode: 'remove', name: plugin.name }))
    host.appendChild(row)
  }
  afterLayoutChange()
}

function renderSettings() {
  $('optOpenAtLogin').checked = Boolean(current.openAtLogin)
  $('optAutoStart').checked = Boolean(current.config.autoStartOnLaunch)
  $('optOpenUiOnStart').checked = Boolean(current.config.openUiOnStart)
  $('optAdoptExternal').checked = Boolean(current.config.adoptExternal)
  $('optStopOnQuit').checked = Boolean(current.config.stopServerOnQuit)
  $('optAutoSurface').checked = Boolean(current.config.autoSurface)

  const resolved = current.resolved || {}
  const rows = [
    ['node', resolved.node, Boolean(resolved.node)],
    ['dsh', resolved.dsh, Boolean(resolved.dsh)],
    [t('env.whaleAssets'), resolved.whaleAssets, Boolean(resolved.whaleAssets)],
    ['DSH_HOME', resolved.dshHome, Boolean(resolved.dshHome)],
    [t('env.uiUrl'), resolved.uiUrl, Boolean(resolved.uiUrl)],
  ]
  $('env').innerHTML = rows
    .map(([label, value, ok]) => `<dt>${escapeHtml(label)}</dt><dd class="${ok ? '' : 'bad'}">${escapeHtml(value || t('common.notFound'))}</dd>`)
    .join('')
}

function renderQuickAsk() {
  const quick = (current && current.config && current.config.quickAsk) || {}
  const language = (current && current.language) || 'zh'

  const session = $('optQuickSession')
  if (session) {
    // 选项文案跟语言走，换语言要重建
    if (session.dataset.lang !== language) {
      session.innerHTML = [
        `<option value="active">${escapeHtml(t('settings.quickSessionActive'))}</option>`,
        `<option value="dedicated">${escapeHtml(t('settings.quickSessionDedicated'))}</option>`,
      ].join('')
      session.dataset.lang = language
    }
    session.value = quick.session === 'dedicated' ? 'dedicated' : 'active'
  }

  const summary = $('optQuickSummary')
  if (summary) {
    if (summary.dataset.lang !== language) {
      summary.innerHTML = [
        `<option value="model">${escapeHtml(t('settings.quickSummaryModel'))}</option>`,
        `<option value="truncate">${escapeHtml(t('settings.quickSummaryTruncate'))}</option>`,
      ].join('')
      summary.dataset.lang = language
    }
    summary.value = quick.summary === 'truncate' ? 'truncate' : 'model'
  }
}

// ---------------------------------------------------------------- 启动进度条

const STEP_INDEX = {
  prepare: 0,
  probe: 0,
  spawn: 1,
  booting: 1,
  mounting: 2,
  'loading-ui': 3,
  ready: 4,
  adopted: 4,
}

function inferStartupFallback() {
  const state = current && current.server ? current.server.state : 'stopped'
  if (state === 'running') return { active: false, phase: 'ready', percent: 100, detail: '', elapsedMs: 0, finishedMs: 0, slowHint: false }
  if (state === 'external') return { active: false, phase: 'adopted', percent: 100, detail: '', elapsedMs: 0, finishedMs: 0, slowHint: false }
  if (state === 'starting') return { active: true, phase: 'booting', percent: 45, detail: '', elapsedMs: 0, finishedMs: 0, slowHint: false }
  return { active: false, phase: 'idle', percent: 0, detail: '', elapsedMs: 0, finishedMs: 0, slowHint: false }
}

function renderStartup(override) {
  const box = $('startupBox')
  if (!box) return
  const data = override || (current && current.startup) || inferStartupFallback()
  const phase = String(data.phase || 'idle')
  const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)))
  const visualState = phase === 'error'
    ? 'error'
    : (phase === 'ready' || phase === 'adopted')
      ? 'ready'
      : data.active
        ? 'active'
        : 'idle'

  box.dataset.phase = phase
  box.dataset.state = visualState

  const labelEl = $('startupLabel')
  const labelKey = `startup.phase.${phase}`
  const labelText = t(labelKey)
  if (labelEl) labelEl.textContent = labelText === labelKey ? t('startup.phase.booting') : labelText

  const pctEl = $('startupPct')
  if (pctEl) pctEl.textContent = `${pct}%`

  const barEl = $('startupBar')
  if (barEl) barEl.setAttribute('aria-valuenow', String(pct))
  const fillEl = $('startupFill')
  if (fillEl) fillEl.style.width = `${pct}%`

  const elapsedEl = $('startupElapsed')
  if (elapsedEl) {
    const ms = Number(data.active ? data.elapsedMs : data.finishedMs) || 0
    if (ms > 0 && (data.active || visualState === 'ready' || visualState === 'error')) {
      const sec = (ms / 1000).toFixed(1)
      elapsedEl.textContent = data.active ? t('startup.elapsed', { sec }) : t('startup.doneElapsed', { sec })
    } else {
      elapsedEl.textContent = ''
    }
  }

  // 步骤芯片状态：prepare -> booting -> mounting -> ui
  const steps = document.querySelectorAll('#startupSteps .startup-step')
  const activeIdx = phase === 'error'
    ? Math.min(3, Math.max(0, Math.floor(pct / 26)))
    : (STEP_INDEX[phase] ?? -1)
  steps.forEach((step, idx) => {
    step.classList.remove('is-done', 'is-active', 'is-error')
    if (visualState === 'ready') {
      step.classList.add('is-done')
    } else if (visualState === 'error') {
      if (idx < activeIdx) step.classList.add('is-done')
      else if (idx === activeIdx) step.classList.add('is-error')
    } else if (visualState === 'active') {
      if (idx < activeIdx) step.classList.add('is-done')
      else if (idx === activeIdx) step.classList.add('is-active')
    }
  })

  const detailEl = $('startupDetail')
  if (detailEl) {
    if (data.slowHint && data.active) {
      detailEl.hidden = false
      detailEl.className = 'startup-detail is-slow'
      detailEl.textContent = t('startup.slowHint')
    } else if (data.detail && (visualState === 'active' || visualState === 'error')) {
      detailEl.hidden = false
      detailEl.className = 'startup-detail'
      detailEl.textContent = data.detail
    } else {
      detailEl.hidden = true
      detailEl.textContent = ''
    }
  }
}

function renderAll({ animateTheme = false } = {}) {
  if (!current) return
  applyTheme(animateTheme)
  renderThemes()
  renderLanguages()
  renderQuickAsk()
  applySurface()
  renderBar()
  renderStartup()
  renderServer()
  renderProjects()
  renderPlugins()
  renderSuperagent()
  renderSettings()
  afterLayoutChange()
}

// ---------------------------------------------------------------- Superagent

/**
 * Superagent 是**另一个 DSH 实例**（独立 profile + 端口），因此这里只反映它的进程状态，
 * 不碰主服务的状态机：主服务在跑、Superagent 停着，是正常情况，反之亦然。
 */
function renderSuperagent() {
  const box = $('saBox')
  if (!box) return
  const sa = (current && current.superagent) || null
  const state = sa ? String(sa.state || 'stopped') : 'stopped'
  box.dataset.state = state

  // 文案按状态契约取值：failed 也回落成「已停止」，颜色由 data-state 表达（§2.10、§3.2）
  const stateText = sa ? t(`state.${state === 'failed' ? 'stopped' : state}`) : '--'

  // 折叠头徽标 + 状态胶囊：两侧同源，避免出现「徽标在跑、胶囊说停」的分裂感
  const badge = $('saState')
  if (badge) {
    badge.dataset.state = state
    badge.textContent = stateText
    badge.title = stateText
  }
  const pill = $('saPill')
  if (pill) {
    pill.dataset.state = state
    pill.title = stateText
  }
  const dot = $('saDot')
  if (dot) {
    // .dot 的状态是 class（running/external/starting/stopping），不是 data-state
    dot.className = state === 'running' || state === 'external' || state === 'starting' || state === 'stopping'
      ? `dot ${state}`
      : 'dot'
  }
  const label = $('saStateLabel')
  if (label) label.textContent = stateText

  const meta = $('saMeta')
  if (meta) {
    if (!sa) meta.textContent = '—'
    else if (!sa.deployed) meta.textContent = t('superagent.notDeployed')
    else if (state === 'running') meta.textContent = sa.url
    else meta.textContent = t('superagent.profile', { profile: sa.profile, port: sa.port })
  }

  const running = state === 'running'
  const busy = state === 'starting' || state === 'stopping'
  const deployed = Boolean(sa && sa.deployed)
  if ($('btnSaStart')) $('btnSaStart').disabled = running || busy || !deployed
  if ($('btnSaStop')) $('btnSaStop').disabled = !running || busy
  if ($('btnSaRestart')) {
    $('btnSaRestart').disabled = busy || !deployed
    $('btnSaRestart').classList.toggle('is-busy', busy)
  }
  if ($('btnSaOpenBrowser')) $('btnSaOpenBrowser').disabled = !running
  if ($('btnSaOpenWindow')) $('btnSaOpenWindow').disabled = !running

  const portInput = $('saPort')
  if (portInput && document.activeElement !== portInput && sa) portInput.value = String(sa.port)
  if (portInput) portInput.disabled = running || busy
  if ($('saAutoStart')) $('saAutoStart').checked = Boolean(sa && sa.autoStart)

  // 提示行按 §7.4：失败态用 .hint.error，其余是普通 hint
  const hint = $('saHint')
  if (hint) {
    let text = t('superagent.hint')
    let isError = false
    if (sa && !sa.deployed) text = t('superagent.notDeployed')
    else if (state === 'running') text = t('superagent.readyHint')
    else if (state === 'failed' && sa && sa.lastError) {
      text = sa.lastError
      isError = true
    }
    hint.textContent = text
    hint.classList.toggle('error', isError)
  }

  const logBox = $('saLog')
  if (logBox) {
    const lines = (sa && Array.isArray(sa.recentLog) ? sa.recentLog : []).slice(-6)
    logBox.hidden = lines.length === 0 || state === 'stopped'
    logBox.textContent = lines.join('\n')
  }
}

// ---------------------------------------------------------------- 日志

function logLineHtml(line) {
  return `<div class="log-line"><span class="ts">${escapeHtml(line.at)}</span> <span class="src src-${escapeHtml(line.source)}">[${escapeHtml(line.source)}]</span> <span class="msg">${escapeHtml(line.text)}</span>\n</div>`
}

function updateLogCount(count) {
  const badge = $('logCount')
  if (badge) badge.textContent = String(count)
}

function renderLogs() {
  const host = $('logs')
  const lines = logFilter === 'all' ? logBuffer : logBuffer.filter((line) => line.source === logFilter)
  updateLogCount(lines.length)
  if (lines.length === 0) {
    host.innerHTML = `<div class="log-empty">${escapeHtml(t('logs.empty'))}</div>`
    return
  }
  host.innerHTML = lines.map(logLineHtml).join('')
  host.scrollTop = host.scrollHeight
}

function appendLog(line) {
  logBuffer.push(line)
  if (logBuffer.length > MAX_LOG_LINES) logBuffer.splice(0, logBuffer.length - MAX_LOG_LINES)
  if (logFilter !== 'all' && line.source !== logFilter) return
  const host = $('logs')
  const empty = host.querySelector('.log-empty')
  if (empty) empty.remove()
  const atBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 60
  host.insertAdjacentHTML('beforeend', logLineHtml(line))
  while (host.children.length > MAX_LOG_LINES) host.removeChild(host.firstElementChild)
  updateLogCount(host.children.length)
  if (atBottom) host.scrollTop = host.scrollHeight
}

// ---------------------------------------------------------------- 语言

/** 语言变化时重新取词典并整屏重绘（静态文案 + 动态文案）。 */
async function refreshLanguage() {
  const payload = await api.i18nMessages()
  setMessages(payload.language, payload.messages)
  lastLanguage = payload.language
  applyStatic()
  $('btnToggle').title = isExpanded() ? t('bar.collapse') : t('bar.expand')
  renderAll()
  renderLogs()
}

// ---------------------------------------------------------------- 拖动

/**
 * 悬浮栏拖动。
 *
 * 背景：悬浮栏不是独立窗口，而是主窗口里的一个**子视图**（WebContentsView），
 * 位置由主进程按「右上角」算出来。所以「拖动」= 不断上报新的左上角坐标，
 * 主进程 setBounds 之后再回报。视图本身只覆盖面板那一小块，
 * 鼠标一旦移出面板就收不到 mousemove 了 —— 所以这里用
 * **指针捕获**（setPointerCapture）把事件留在面板上，这是关键。
 *
 * 坐标换算：面板左上角在窗口里的位置 = 拖动开始时的位置 + 鼠标位移。
 * 我们不知道面板当前在窗口的哪个坐标，但**位移**是准的，
 * 所以用「起点用未知量表示、每次上报相对位移」的方式交给主进程去夹边界。
 */
let overlayPos = null   // 面板左上角在**窗口**里的坐标，由主进程随 state 推送

function bindDrag() {
  const handle = $('dragHandle')
  if (!handle) return

  let dragging = false
  let startX = 0
  let startY = 0
  let sentX = 0
  let sentY = 0
  let frame = 0          // requestAnimationFrame 句柄：把多次 pointermove 合并成一帧一次
  let pendingX = 0
  let pendingY = 0

  /** 把累积的位移发出去。一帧最多一次，避免 IPC 把主进程打满。 */
  function flush() {
    frame = 0
    if (!pendingX && !pendingY) return
    const dx = pendingX
    const dy = pendingY
    pendingX = 0
    pendingY = 0
    sentX += dx
    sentY += dy
    api.overlayMove({ dx, dy, commit: false })
  }

  handle.addEventListener('pointerdown', (event) => {
    // 控制台形态铺满窗口，没有「位置」可言
    if (document.body.dataset.surface === 'console') return
    if (event.button !== 0) return
    dragging = true
    // ⚠ 必须用 **screenX/screenY**（屏幕坐标），不能用 clientX/clientY。
    //
    // client 坐标是「相对本视图页面」的，而这个视图**正是被拖动的对象**：
    // 视图每移动 Δ，同一个静止的鼠标其 clientX 就跟着变 Δ。于是
    //     pendingX = (clientX − startX) − sentX
    // 把视图自己的位移又算了一遍，形成正反馈 —— 实测表现为「走一步停一步」，
    // 拖 64px 只走 32px，肉眼就是来回抖/闪。
    // 屏幕坐标只由鼠标决定，与视图位置无关，所以基准必须用屏幕坐标。
    startX = event.screenX
    startY = event.screenY
    sentX = 0
    sentY = 0
    pendingX = 0
    pendingY = 0
    // 指针捕获：视图只覆盖面板这一小块，不捕获的话鼠标一移出面板就丢事件
    try { handle.setPointerCapture(event.pointerId) } catch { /* 不支持就算了 */ }
    document.body.classList.add('dragging')
    event.preventDefault()
    event.stopPropagation()
  })

  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return
    // 待发量 = 目标总位移 − 已发出的量。用「总位移」而不是逐次累加，
    // 这样即使某一帧被合并掉，最终位置依然精确。
    pendingX = (event.screenX - startX) - sentX
    pendingY = (event.screenY - startY) - sentY
    if (!pendingX && !pendingY) return
    if (!frame) frame = requestAnimationFrame(flush)
  })

  const end = (event) => {
    if (!dragging) return
    dragging = false
    if (frame) { cancelAnimationFrame(frame); frame = 0 }
    pendingX = 0
    pendingY = 0
    try { handle.releasePointerCapture(event.pointerId) } catch { /* 已释放 */ }
    document.body.classList.remove('dragging')
    // 松手：用**精确的总位移**再报一次（不带 commit:false → 主进程落盘并解冻）
    api.overlayMove({
      dx: (event.screenX - startX) - sentX,
      dy: (event.screenY - startY) - sentY,
    }).finally(() => {
      // 顺序很重要：必须等解冻之后再报尺寸，否则会被主进程当成拖动中的上报丢掉。
      // 拖动期间余额文本可能已经变过，悬浮条实际宽度和冻结时不一样了。
      reportSize()
    })
  }
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)

  // 双击把手 = 回到默认位置（右上角）
  handle.addEventListener('dblclick', (event) => {
    event.preventDefault()
    api.overlayMove({ mode: 'reset' })
  })
}

// ---------------------------------------------------------------- 事件

function bind() {
  $('btnToggle').addEventListener('click', () => setExpanded(!isExpanded()))
  $('btnQuickStart').addEventListener('click', () => api.start())
  $('btnQuickStop').addEventListener('click', () => api.stop())
  $('btnQuickRestart').addEventListener('click', () => api.restart())

  $('btnStart').addEventListener('click', () => api.start())
  $('btnStop').addEventListener('click', () => api.stop())
  $('btnRestart').addEventListener('click', () => api.restart())
  $('btnBrowser').addEventListener('click', () => api.openInBrowser())

  // 界面形态手动切换：悬浮条里是图标、控制台里是带文字的按钮，行为一致
  $('btnSurfaceBar').addEventListener('click', () => api.setSurface('toggle'))
  $('btnSurfaceConsole').addEventListener('click', () => api.setSurface('toggle'))
  $('btnBubble').addEventListener('click', () => api.setSurface('bubble'))
  $('btnLeaveBubble').addEventListener('click', () => api.setSurface('bar'))
  $('optAutoSurface').addEventListener('change', (e) => api.patchConfig({ autoSurface: e.target.checked }))

  $('optQuickSession').addEventListener('change', (e) => {
    api.patchConfig({ quickAsk: { session: e.target.value } })
  })
  $('optQuickSummary').addEventListener('change', (e) => {
    api.patchConfig({ quickAsk: { summary: e.target.value } })
  })

  $('btnAddProject').addEventListener('click', () => {
    if (editingProject) {
      const existing = $('projects').querySelector('.editor input')
      if (existing) existing.focus()
      return
    }
    const host = $('projects')
    const row = document.createElement('div')
    row.className = 'project'
    host.appendChild(row)
    editProject(row, { id: '', name: t('projects.newName'), cwd: current.project?.cwd || '', port: 3081 })
  })

  $('optOpenAtLogin').addEventListener('change', (e) => api.patchConfig({ openAtLogin: e.target.checked }))
  $('optAutoStart').addEventListener('change', (e) => api.patchConfig({ autoStartOnLaunch: e.target.checked }))
  $('optOpenUiOnStart').addEventListener('change', (e) => api.patchConfig({ openUiOnStart: e.target.checked }))
  $('optAdoptExternal').addEventListener('change', (e) => api.patchConfig({ adoptExternal: e.target.checked }))
  $('optStopOnQuit').addEventListener('change', (e) => api.patchConfig({ stopServerOnQuit: e.target.checked }))

  // —— Superagent：起停、打开面板、端口与随启动开关
  $('btnSaStart').addEventListener('click', async () => {
    await api.superagentStart()
    afterLayoutChange()
  })
  $('btnSaStop').addEventListener('click', async () => {
    await api.superagentStop()
    afterLayoutChange()
  })
  $('btnSaRestart').addEventListener('click', async () => {
    await api.superagentRestart()
    afterLayoutChange()
  })
  $('btnSaOpenBrowser').addEventListener('click', () => api.superagentOpen('browser'))
  $('btnSaOpenWindow').addEventListener('click', () => api.superagentOpen('window'))
  $('saAutoStart').addEventListener('change', (e) => {
    api.patchConfig({ superagent: { autoStart: e.target.checked } })
  })
  $('saPort').addEventListener('change', (e) => {
    const port = Number(e.target.value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      if (current && current.superagent) e.target.value = String(current.superagent.port)
      return
    }
    api.patchConfig({ superagent: { port } })
  })

  $('optTheme').addEventListener('change', (e) => {
    // 先本地切（带动画），再由主进程同步给 DSH 侧的注入脚本
    if (current) current.config = { ...current.config, theme: e.target.value }
    applyTheme(true)
    api.patchConfig({ theme: e.target.value })
  })

  $('optLanguage').addEventListener('change', (e) => {
    api.patchConfig({ language: e.target.value })
  })

  $('btnPluginInstallSpec').addEventListener('click', async () => {
    const spec = $('pluginSpec').value.trim()
    if (!spec) { $('pluginSpec').focus(); return }
    const result = await runPlugin({ mode: 'install', spec })
    // 只有成功才清空：失败时留着，方便改一下再试
    if (result && result.ok) $('pluginSpec').value = ''
  })
  $('pluginSpec').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      $('btnPluginInstallSpec').click()
    }
  })

  $('btnLogClear').addEventListener('click', async () => {
    await api.logsClear()
    logBuffer = []
    renderLogs()
  })
  $('btnLogFile').addEventListener('click', () => api.logsOpenFile())

  for (const chip of document.querySelectorAll('#logFilters .chip')) {
    chip.addEventListener('click', () => {
      for (const other of document.querySelectorAll('#logFilters .chip')) other.classList.remove('active')
      chip.classList.add('active')
      logFilter = chip.dataset.source
      renderLogs()
    })
  }

  $('btnHideWindow').addEventListener('click', () => api.hideWindow())
  $('btnQuit').addEventListener('click', () => api.quit())

  // 点击悬浮条空白处也可展开（仅悬浮条形态，控制台形态面板常驻展开）
  $('bar').addEventListener('dblclick', (event) => {
    if (isConsole()) return
    if (event.target.closest('button, .drag-handle')) return
    setExpanded(!isExpanded())
  })

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !isConsole() && isExpanded()) setExpanded(false)
  })
}

// ---------------------------------------------------------------- 启动

async function main() {
  bind()
  bindDrag()
  bindAccordion()
  $('panel').querySelector('.acc[data-key="service"]').classList.add('open')

  // 并行拉取词典、初始状态与日志，显著缩短控制台首屏就绪时间
  const [payload, lines, initialState] = await Promise.all([
    api.i18nMessages(),
    api.logsTail(),
    api.getState(),
  ])
  setMessages(payload.language, payload.messages)
  lastLanguage = payload.language
  applyStatic()

  logBuffer = Array.isArray(lines) ? lines.slice(-MAX_LOG_LINES) : []
  renderLogs()

  api.onLog((line) => appendLog(line))
  if (typeof api.onStartup === 'function') {
    api.onStartup((progress) => {
      if (current) current.startup = progress
      renderStartup(progress)
    })
  }
  api.onBalance((value) => {
    if (!current) return
    current.balance = value
    renderBar()
  })
  api.onState((next) => {
    const languageChanged = Boolean(next.language) && next.language !== lastLanguage
    const themeChanged = Boolean(next.config) && current && next.config.theme !== current.config.theme
    current = next
    // 面板的窗口坐标随状态更新——拖动时以它为基准
    if (next.overlayPos) overlayPos = next.overlayPos
    if (languageChanged) {
      // 语言变了：先换词典再整屏重绘（refreshLanguage 内部会 renderAll）
      refreshLanguage()
      return
    }
    renderAll({ animateTheme: themeChanged })
  })
  api.onOverlayCommand((command) => {
    if (isConsole()) return
    if (command === 'toggle') setExpanded(!isExpanded())
    else if (command === 'expand') setExpanded(true)
    else if (command === 'collapse') setExpanded(false)
  })

  current = initialState
  if (current && current.overlayPos) overlayPos = current.overlayPos
  renderAll()

  new ResizeObserver(reportSize).observe(document.body)
  reportSize()
  setTimeout(reportSize, 120)
  setTimeout(reportSize, 400)

  setInterval(() => { if (current) renderServer() }, 1000)
}

// 验证钩子：tools/verify.js 用它直接切形态/主题/语言，不必真的去停服务
window.__dshControl = {
  setSurface(surface) {
    current = { ...(current || {}), surface }
    applySurface()
    return document.body.dataset.surface
  },
  setTheme(id) {
    current = { ...(current || {}), config: { ...((current && current.config) || {}), theme: id } }
    applyTheme(true)
    return document.body.dataset.theme
  },
  setStartup(progress) {
    if (current) current.startup = progress
    renderStartup(progress)
    return $('startupBox') ? $('startupBox').dataset.phase : null
  },
  async setLanguage(id) {
    await api.patchConfig({ language: id })
    return lastLanguage
  },
  get surface() { return document.body.dataset.surface },
  get theme() { return document.body.dataset.theme },
  get language() { return lastLanguage },
}

main()

})()
