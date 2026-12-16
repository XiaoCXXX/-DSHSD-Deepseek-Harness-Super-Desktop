'use strict'
// 校验 1.8.x 打包产物（DSH 0.3.0-rc.2 + Electron 45）：
//   - 随包内核版本正确、运行时补丁都已应用
//   - 0.3.0 适配点都在（模型座位归属、路由鉴权 cookie、cordis.patch.yml 修复）
//   - Superagent 已移除、插件管理与前几版修复保留
const fs = require('node:fs')
const path = require('node:path')
const asar = require('@electron/asar')

const root = process.argv[2] || 'D:/Testing Arena/dsh-client/dist-build8/win-unpacked'
const archive = path.join(root, 'resources/app.asar')
const read = (name) => asar.extractFile(archive, name).toString('utf8')
const plugin = (name) => fs.readFileSync(path.join(root, 'resources/plugins', name), 'utf8')
const dshFile = (rel) => fs.readFileSync(path.join(root, 'resources/dsh', rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(root, 'resources', rel))

const html = read('renderer/control.html')
const css = read('renderer/control.css')
const js = read('renderer/control.js')
const main = read('main.js')
const preload = read('preload.js')
const i18n = read('lib/i18n.js')
const provision = read('lib/provision.js')
const config = read('lib/config.js')
const vendorPatch = read('lib/vendor-patch.js')
const files = asar.listPackage(archive).map((f) => f.replace(/\\/g, '/'))

const pkgVersion = JSON.parse(read('package.json')).version
const dshVersion = JSON.parse(dshFile('node_modules/@deepseek-ai/dsh/package.json')).version

const checks = [
  // —— 版本与内核
  ['客户端版本 1.8.x', pkgVersion.startsWith('1.8.'), pkgVersion],
  ['随包 DSH 是 0.3.0', dshVersion.startsWith('0.3.0'), dshVersion],
  ['随包 DSH 包含 upgrade-guide 之外的核心包', exists('dsh/node_modules/@deepseek-ai/dsh-app-boot'), ''],
  ['模型座位归属补丁已打进内核', dshFile('node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js').includes('DSH_PATCH_SEAT_OWNERSHIP'), ''],
  ['会话 dispose 补丁仍在', dshFile('node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js').includes('DSH_PATCH_SESSION_DISPOSE_COLD'), ''],
  ['requireBuiltin 加速补丁仍在', dshFile('node_modules/node-addon-native-custom-loader/lib/index.js').includes('DSH_PATCH_REQUIRE_BUILTIN_FASTPATH'), ''],

  // —— 0.3.0 适配
  ['增强插件声明了三个子 slot 并容忍重复声明', plugin('dsh-enhanced-model-support/lib/client.js').includes("'conversation.input.model.options'") && plugin('dsh-enhanced-model-support/lib/client.js').includes('is already declared'), ''],
  ['座位把 options 的 openPane 接到 pane 子 slot（团队协作可开关）', plugin('dsh-enhanced-model-support/lib/client.js').includes('openPane: openDetailPane') && plugin('dsh-enhanced-model-support/lib/client.js').includes("'conversation.input.model.pane'") && plugin('dsh-enhanced-model-support/lib/client.js').includes('entryKey: detailPane.key'), ''],
  ['路由鉴权：fetchJson 带自签 cookie', main.includes('mintSessionCookie(parsed.hostname') && main.includes('headers.cookie'), ''],
  ['cordis.patch.yml 空数组占位已修', provision.includes('repairEmptyArrayPlaceholder') && provision.includes("body === '[]'"), ''],
  ['vendor 补丁 4 已注册', vendorPatch.includes('patchModelSeatOwnership') && vendorPatch.includes("run('model-seat-ownership'"), ''],
  ['订阅插件 peer 范围放宽到 0.3.0', plugin('dsh-plugin-subscriptions/package.json').includes('0.3.0-rc.2'), ''],
  ['Electron 45 打包', fs.existsSync(path.join(root, 'DSH Desktop Client.exe')), ''],

  // —— Superagent 已移除
  ['asar 里没有 lib/superagent.js', !files.some((f) => f.endsWith('/lib/superagent.js')), ''],
  ['控制台只剩五个分区', (html.match(/data-key="/g) || []).length === 5, `count=${(html.match(/data-key="/g) || []).length}`],
  ['没有 superagent 卡片标记', !html.includes('saBox') && !html.includes('btnSaOpen'), ''],
  ['主进程没有 superagent IPC', !main.includes('superagent'), ''],
  ['preload 没有 superagent 桥接', !preload.includes('superagent'), ''],
  ['文案里没有 superagent 词条', !i18n.includes('superagent'), ''],
  ['CSS 里没有 superagent 样式', !css.includes('sa-box') && !css.includes('saPill'), ''],
  ['网格恢复五栏（logs 在第 4 行）', /data-key="logs"\] \{\s*grid-column: 1 \/ -1;\s*grid-row: 4;/.test(css), ''],

  // —— 插件管理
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
