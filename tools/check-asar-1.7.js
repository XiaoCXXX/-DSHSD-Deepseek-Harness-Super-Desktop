'use strict'
// 校验 1.7.0 打包产物：Superagent 已彻底移除、插件管理的新行为都在、前几版修复保留。
const fs = require('node:fs')
const asar = require('@electron/asar')

const root = process.argv[2] || 'D:/Testing Arena/dsh-client/dist-build8/win-unpacked'
const archive = root + '/resources/app.asar'
const read = (name) => asar.extractFile(archive, name).toString('utf8')
const plugin = (name) => fs.readFileSync(`${root}/resources/plugins/${name}`, 'utf8')

const html = read('renderer/control.html')
const css = read('renderer/control.css')
const js = read('renderer/control.js')
const main = read('main.js')
const preload = read('preload.js')
const i18n = read('lib/i18n.js')
const provision = read('lib/provision.js')
const config = read('lib/config.js')

const files = asar.listPackage(archive).map((f) => f.replace(/\\/g, '/'))

const checks = [
  // —— Superagent 已移除
  ['asar 里没有 lib/superagent.js', !files.some((f) => f.endsWith('/lib/superagent.js')), ''],
  ['控制台只剩五个分区', (html.match(/data-key="/g) || []).length === 5, `count=${(html.match(/data-key="/g) || []).length}`],
  ['没有 superagent 卡片标记', !html.includes('saBox') && !html.includes('btnSaOpen'), ''],
  ['主进程没有 superagent IPC', !main.includes('superagent'), ''],
  ['preload 没有 superagent 桥接', !preload.includes('superagent'), ''],
  ['文案里没有 superagent 词条', !i18n.includes('superagent'), ''],
  ['CSS 里没有 superagent 样式', !css.includes('sa-box') && !css.includes('saPill'), ''],
  ['网格恢复五栏（logs 在第 4 行）', /data-key="logs"\] \{\s*grid-column: 1 \/ -1;\s*grid-row: 4;/.test(css), ''],

  // —— 插件管理真正可用
  ['卸载会记进 disabledPlugins', config.includes('disabledPlugins') && main.includes('disabledPlugins'), ''],
  ['provision 提供 disablePlugins', provision.includes('function disablePlugins') && provision.includes('module.exports'), ''],
  ['启动时跳过被卸掉的随包插件', main.includes('filter((name) => !disabled.includes(name))'), ''],
  ['插件命令用 PROFILE_NAME 而非写死', main.includes('const PROFILE_NAME') && main.includes("'plugin', '--profile', PROFILE_NAME"), ''],
  ['缺 pnpm / 空包名 / 随包更新都有明确提示', main.includes("code: 'need-pnpm'") && main.includes("code: 'need-spec'") && main.includes("code: 'bundled'"), ''],
  ['插件列表带 bundled / present', main.includes('bundled: BUNDLED_PLUGINS.includes(name)') && main.includes('present: Boolean(packageDir)'), ''],
  ['渲染层处理目录缺失', js.includes('plugins.missingDir') && js.includes('plugin.bundled'), ''],
  ['装完给「重启服务以生效」按钮', html.includes('id="btnPluginRestart"') && js.includes("$('btnPluginRestart')"), ''],
  ['中英词条齐备', i18n.includes("'plugins.needPnpm'") && i18n.includes("'plugins.bundledUpdate'") && i18n.includes("'plugins.restart'"), ''],

  // —— 前几版修复仍在
  ['布局自动重载仍已移除', !plugin('dsh-theme-pack/lib/applier.browser.js').includes('location.reload'), ''],
  ['增强座位补丁仍在', plugin('dsh-enhanced-model-support/lib/client.js').includes('DSH_PATCH_MODEL_SEAT_CHILDREN'), ''],
  ['重启图标仍有 S', (html.match(/>S<\/text>/g) || []).length === 2, ''],
  ['重载界面按钮仍在', html.includes('id="btnReloadUi"') && main.includes("ipcMain.handle('ui:reload'"), ''],
  ['悬浮窗按钮开/关切换', js.includes('api.closeBubble()') && !html.includes('btnLeaveBubble'), ''],
]

let failed = 0
for (const [label, ok, extra] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`)
}
console.log(failed === 0 ? '\n打包产物符合预期' : `\n${failed} 项不符`)
process.exit(failed === 0 ? 0 : 1)
