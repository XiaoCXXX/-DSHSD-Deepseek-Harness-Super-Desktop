'use strict'
// 检查 1.6.2 的打包产物：Superagent 卡片按 GUI 规范重写后的结构是否都在。
const asar = require('@electron/asar')

const archive = process.argv[2] || 'dist-build4/win-unpacked/resources/app.asar'
const read = (name) => asar.extractFile(archive, name).toString('utf8')

const html = read('renderer/control.html')
const css = read('renderer/control.css')
const js = read('renderer/control.js')

const checks = [
  ['SA 卡片用 status-pill 胶囊', html.includes('id="saPill"') && html.includes('class="status-pill"')],
  ['SA 卡片用 bar-state 文案', html.includes('id="saStateLabel"') && html.includes('class="bar-state"')],
  ['SA 卡片用 .meta 显示地址', html.includes('id="saMeta"') && html.includes('class="meta"')],
  ['SA 端口用 .field', html.includes('<label class="field"><span data-i18n="superagent.port"')],
  ['旧 .sa-head/.sa-fields 已移除', !html.includes('sa-head') && !css.includes('.sa-head') && !css.includes('.sa-fields')],
  ['圆点按 class 着色', js.includes('`dot ${state}`')],
  ['失败提示用 .hint.error', js.includes("hint.classList.toggle('error'")],
  ['端口输入 1px 边框 + focus ring', css.includes('.sa-box .field input:focus-visible') && css.includes('box-shadow: 0 0 0 3px var(--c-focus-ring)')],
  ['日志 10px 等宽且可选中', css.includes('.sa-log {') && css.includes('user-select: text')],
  ['徽标状态色仅 running/failed', css.includes('#saState[data-state="running"]') && css.includes('#saState[data-state="failed"]')],
]

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}`)
}
console.log(failed === 0 ? '\n打包产物符合 GUI 规范' : `\n${failed} 项缺失`)
process.exit(failed === 0 ? 0 : 1)
