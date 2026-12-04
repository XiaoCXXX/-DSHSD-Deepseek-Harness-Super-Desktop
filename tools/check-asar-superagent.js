'use strict'
// 检查打包后的 app.asar 里确实包含本次改动的产物。
const asar = require('@electron/asar')

const archive = process.argv[2] || 'dist-build2/win-unpacked/resources/app.asar'
const read = (name) => asar.extractFile(archive, name).toString('utf8')

const html = read('renderer/control.html')
const js = read('renderer/control.js')
const css = read('renderer/control.css')
const main = read('main.js')
const preload = read('preload.js')
const i18n = read('lib/i18n.js')
const superagent = read('lib/superagent.js')

const checks = [
  ['control.html 有 Superagent 面板', html.includes('data-key="superagent"')],
  ['control.html 有五个按钮', ['btnSaStart', 'btnSaStop', 'btnSaRestart', 'btnSaOpenBrowser', 'btnSaOpenWindow'].every((id) => html.includes(id))],
  ['control.js 有 renderSuperagent', js.includes('function renderSuperagent') && js.includes('renderSuperagent()')],
  ['control.js 绑定起停按钮', js.includes("$('btnSaStart').addEventListener")],
  ['control.css 有 Superagent 样式', css.includes('.sa-box')],
  ['main.js 有 superagent IPC', main.includes("'superagent:start'") && main.includes("'superagent:open'")],
  ['main.js 接入管理器', main.includes('new SuperagentManager') && main.includes('superagent: superagent ? superagent.snapshot()')],
  ['preload 暴露 bridge', preload.includes('superagentStart') && preload.includes('superagentOpen')],
  ['i18n 含中英文案', i18n.includes("'section.superagent'") && i18n.includes('启动 Superagent')],
  ['lib/superagent.js 有端口同步', superagent.includes('syncProfilePort') && superagent.includes('URL_PATTERN')],
]

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}`)
}
console.log(failed === 0 ? '\n打包产物包含全部改动' : `\n${failed} 项缺失`)
process.exit(failed === 0 ? 0 : 1)
