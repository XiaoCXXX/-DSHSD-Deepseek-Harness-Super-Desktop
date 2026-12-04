'use strict'
// 校验 1.6.5 打包产物：重启图标圈内的 S、重载按钮无 S，以及前几版修复仍在。
const fs = require('node:fs')
const asar = require('@electron/asar')

const root = process.argv[2] || 'D:/Testing Arena/dsh-client/dist-build7/win-unpacked'
const readAsar = (name) => asar.extractFile(root + '/resources/app.asar', name).toString('utf8')

const html = readAsar('renderer/control.html')
const bubbleHtml = readAsar('renderer/bubble.html')
const js = readAsar('renderer/control.js')
const main = readAsar('main.js')

const countGlyphs = (text) => (text.match(/>S<\/text>/g) || []).length
const reloadSection = html.slice(html.indexOf('id="btnReloadUi"'), html.indexOf('id="btnReloadUi"') + 500)

const checks = [
  ['控制台/悬浮条两份重启图标都带 S', countGlyphs(html) === 2, `count=${countGlyphs(html)}`],
  ['悬浮窗重启图标也带 S', countGlyphs(bubbleHtml) === 1, `count=${countGlyphs(bubbleHtml)}`],
  ['重载界面按钮没有 S（保持纯箭头）', !reloadSection.includes('<text'), ''],
  ['S 用 currentColor 填充且不描边', html.includes('fill="currentColor" stroke="none">S</text>'), ''],
  ['重载按钮仍存在并绑定 ui:reload', html.includes('id="btnReloadUi"') && main.includes("ipcMain.handle('ui:reload'"), ''],
  ['悬浮窗按钮仍是开/关切换', js.includes('api.closeBubble()') && js.includes("api.setSurface('bubble')"), ''],
  ['悬浮窗内关闭按钮仍已移除', !bubbleHtml.includes('btnHide'), ''],
  ['布局自动重载仍已移除', !fs.readFileSync(root + '/resources/plugins/dsh-theme-pack/lib/applier.browser.js', 'utf8').includes('location.reload'), ''],
]

let failed = 0
for (const [label, ok, extra] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`)
}
console.log(failed === 0 ? '\n打包产物符合预期' : `\n${failed} 项不符`)
process.exit(failed === 0 ? 0 : 1)
