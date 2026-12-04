'use strict'

// 「外部网页交给系统默认浏览器」的落点策略验证。
//
// 用真实 Electron webContents 验证 lib/links.js 的 installLinkPolicy：
//   - window.open 打开外链 → 不创建 Electron 窗口、交给 openExternal（这里用桩，不真开浏览器）
//   - about:blank（账号登录弹窗）→ 仍允许应用内窗口
//   - 同标签直接跳外站 → 被拦截，不导航，转交 openExternal
//
//   node tools/run-electron.js tools/verify-links.js
//   （或 npm run verify:links）

delete process.env.ELECTRON_RUN_AS_NODE

const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { installLinkPolicy, isDshOwnUrl } = require(path.join(__dirname, '..', 'lib', 'links'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

async function main() {
  const win = new BrowserWindow({
    show: false,
    width: 640,
    height: 480,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  await win.loadURL('data:text/html,<a id="ext" target="_blank" href="https://example.com/page">ext</a>')
  const opened = []
  installLinkPolicy({
    webContents: win.webContents,
    getPorts: () => new Set([3080]),
    openExternal: (url) => opened.push(url),
    onError: (error) => console.error('openExternal 桩报错：', error.message),
  })

  // 1) 外部链接 window.open：拒绝创建 Electron 窗口，转交系统浏览器
  const windowsBefore = BrowserWindow.getAllWindows().length
  await win.webContents.executeJavaScript(`(window.open('https://example.com/popup?x=1', '_blank', 'noopener,noreferrer'), 'called')`)
  await sleep(200)
  check(
    '外部 window.open 不创建 Electron 窗口',
    BrowserWindow.getAllWindows().length === windowsBefore,
    `窗口数 ${windowsBefore} -> ${BrowserWindow.getAllWindows().length}`,
  )
  check('外部 window.open 转交 openExternal', opened.includes('https://example.com/popup?x=1'), JSON.stringify(opened))

  // 2) about:blank 弹窗（账号登录用）仍留在应用内
  const beforePopup = BrowserWindow.getAllWindows().length
  await win.webContents.executeJavaScript(`(window.open('about:blank', '_blank'), 'called')`)
  await sleep(300)
  check(
    'about:blank 弹窗仍允许应用内打开',
    BrowserWindow.getAllWindows().length === beforePopup + 1,
    `窗口数 ${beforePopup} -> ${BrowserWindow.getAllWindows().length}`,
  )
  for (const extra of BrowserWindow.getAllWindows()) {
    if (extra !== win) extra.destroy()
  }

  // 3) mailto 也交给系统
  await win.webContents.executeJavaScript(`(window.open('mailto:support@example.com', '_blank'), 'called')`)
  await sleep(150)
  check('mailto 转交 openExternal', opened.includes('mailto:support@example.com'))

  // 4) 同标签直接跳外站：拦截、不导航、转交系统浏览器
  const openedBefore = opened.length
  const urlBefore = win.webContents.getURL()
  await win.webContents.executeJavaScript(`location.href = 'https://example.com/nav'`)
  await sleep(400)
  check(
    '同标签外站导航被拦截且不改变当前页',
    opened.length === openedBefore + 1 && win.webContents.getURL() === urlBefore,
    win.webContents.getURL(),
  )

  // 5) 策略函数本身
  check('本机项目端口视为应用内地址', isDshOwnUrl('http://127.0.0.1:3080/?token=x', new Set([3080])) === true)
  check('其它本机端口视为外部地址', isDshOwnUrl('http://127.0.0.1:5173/', new Set([3080])) === false)
  check('外网站视为外部地址', isDshOwnUrl('https://github.com/deepseek-ai/deepseek-harness', new Set([3080])) === false)

  win.destroy()
  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  app.exit(failed.length === 0 ? 0 : 1)
}

app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
