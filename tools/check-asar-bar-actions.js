'use strict'
// 校验 1.6.4 打包产物：手动重载按钮、悬浮窗开/关切换、自动重载与关闭按钮已移除。
const fs = require('node:fs')
const asar = require('@electron/asar')

const root = 'D:/Testing Arena/dsh-client/dist-build6/win-unpacked'
const readAsar = (name) => asar.extractFile(root + '/resources/app.asar', name).toString('utf8')

const html = readAsar('renderer/control.html')
const js = readAsar('renderer/control.js')
const css = readAsar('renderer/control.css')
const bubbleHtml = readAsar('renderer/bubble.html')
const bubbleJs = readAsar('renderer/bubble.js')
const bubbleCss = readAsar('renderer/bubble.css')
const main = readAsar('main.js')
const preload = readAsar('preload.js')
const i18n = readAsar('lib/i18n.js')

const plugins = (name) => fs.readFileSync(`${root}/resources/plugins/${name}`, 'utf8')

const checks = [
  ['悬浮条有「重新加载界面」按钮', html.includes('id="btnReloadUi"') && html.includes('data-i18n-title="bar.reloadUi"')],
  ['重载按钮走 icon-btn 家族', /class="icon-btn" id="btnReloadUi"/.test(html)],
  ['重启服务图标圈内有 S（悬浮条 + 控制台）', (html.match(/>S<\/text>/g) || []).length === 2],
  ['悬浮窗的重启图标同样带 S', (bubbleHtml.match(/>S<\/text>/g) || []).length === 1],
  ['重载界面图标保持纯循环箭头', !/id="btnReloadUi"[\s\S]{0,400}?<text/.test(html)],
  ['S 用 currentColor 填充、不描边', html.includes('fill="currentColor" stroke="none">S</text>')],
  ['主进程暴露 ui:reload', main.includes("ipcMain.handle('ui:reload'")],
  ['preload 暴露 reloadUi', preload.includes('reloadUi: () => ipcRenderer.invoke')],
  ['渲染层绑定重载', js.includes("$('btnReloadUi').addEventListener")],
  ['悬浮窗按钮改成开/关切换', js.includes('api.closeBubble()') && js.includes("api.setSurface('bubble')")],
  ['按钮标题随状态切换', js.includes('surface.closeBubble') && js.includes('aria-pressed')],
  ['悬浮条不再有关闭悬浮窗按钮', !html.includes('btnLeaveBubble')],
  ['悬浮窗窗口内关闭按钮已移除', !bubbleHtml.includes('btnHide') && !bubbleJs.includes('btnHide')],
  ['悬浮窗关闭按钮的 CSS 已清理', !bubbleCss.includes('close-btn')],
  ['布局自动重载已移除', !plugins('dsh-theme-pack/lib/applier.browser.js').includes('location.reload')],
  ['中英文案齐备', i18n.includes("'bar.reloadUi'") && i18n.includes("'surface.closeBubble'")],
  ['增强座位补丁仍在', plugins('dsh-enhanced-model-support/lib/client.js').includes('DSH_PATCH_MODEL_SEAT_CHILDREN')],
  ['没有遗留的 leaveBubble / quick.hide 词条', !i18n.includes('surface.leaveBubble') && !i18n.includes("'quick.hide'")],
]

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}`)
}
void css
console.log(failed === 0 ? '\n打包产物符合预期' : `\n${failed} 项不符`)
process.exit(failed === 0 ? 0 : 1)
