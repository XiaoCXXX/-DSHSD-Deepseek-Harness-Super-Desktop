'use strict'
// 检查打包产物里的 Superagent 卡片：它现在是「作为 DSH 模式」的只读状态卡，
// 既有 GUI 规范（复用 status-pill / meta / row / hint），也没有进程管理控件。
const asar = require('@electron/asar')

const archive = process.argv[2] || 'dist-build4/win-unpacked/resources/app.asar'
const read = (name) => asar.extractFile(archive, name).toString('utf8')

const html = read('renderer/control.html')
const css = read('renderer/control.css')
const js = read('renderer/control.js')
const preload = read('preload.js')
const main = read('main.js')
const i18n = read('lib/i18n.js')

const section = (() => {
  const start = html.indexOf('data-key="superagent"')
  const end = html.indexOf('data-key="logs"')
  return start >= 0 && end > start ? html.slice(start, end) : ''
})()

const checks = [
  ['卡片存在', section.length > 0],
  ['用 status-pill + dot + bar-state', section.includes('id="saPill"') && section.includes('id="saDot"') && section.includes('id="saStateLabel"')],
  ['用 .meta 显示 profile 与状态目录', /class="meta" id="saMeta"/.test(section)],
  ['只有「进入 DSH 界面」这一个动作', section.includes('id="btnSaOpen"') && (section.match(/id="btnSa/g) || []).length === 1],
  ['没有起停 / 端口 / 跟随启动控件', !/btnSaStart|btnSaStop|saPort|saAutoStart|saLog/.test(section)],
  ['提示行用 .hint', /class="hint" id="saHint"/.test(section)],
  ['渲染函数表达模式状态', js.includes('modeOn') && js.includes('modeMeta')],
  ['桥接只暴露 superagent:mode', preload.includes('superagentMode') && !preload.includes('superagentStart')],
  ['主进程只保留只读探测', main.includes("ipcMain.handle('superagent:mode'") && !main.includes('SuperagentManager')],
  ['中英文案齐备', i18n.includes("'superagent.modeOn'") && i18n.includes("'superagent.enterDsh'")],
  ['旧的 .sa-head 结构没有回来', !html.includes('sa-head') && !css.includes('.sa-head')],
]

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}`)
}
console.log(failed === 0 ? '\n打包产物符合「模式卡片」预期' : `\n${failed} 项缺失`)
process.exit(failed === 0 ? 0 : 1)
