'use strict'

// 在真实的 DSH 实例上检查「模型座位菜单」里是否出现智能体团队协作开关。
//
//   electron.exe tools/check-team-toggle.js <port>
//
// 用 lib/auth-cookie.js 自签 cookie（与客户端主进程同一套机制），因此不需要 token URL。

const { app, BrowserWindow, session } = require('electron')

const port = Number(process.argv[process.argv.length - 1] || 3080)
const TEAM_TEXT = ['启用智能体团队协作', 'Agent teamwork', '智能体团队']

async function main() {
  const { mintSessionCookie } = require('../lib/auth-cookie')
  const minted = mintSessionCookie('127.0.0.1', port)
  if (minted) {
    await session.defaultSession.cookies.set({
      url: `http://127.0.0.1:${port}/`,
      name: minted.name,
      value: minted.value,
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      expirationDate: minted.expiresAt / 1000,
    })
  }

  const win = new BrowserWindow({ show: false, width: 1440, height: 900 })
  await win.loadURL(`http://127.0.0.1:${port}/`)
  await new Promise((resolve) => setTimeout(resolve, 8000))

  const report = await win.webContents.executeJavaScript(`(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const teamText = ${JSON.stringify(TEAM_TEXT)};
    const out = { url: location.href, title: document.title };

    const readSeat = async (label) => {
      const seat = document.querySelector('.ths-trigger');
      if (!seat) return { label, seat: false, bodyText: document.body.innerText.slice(0, 200) };
      seat.click();
      await wait(900);
      const menu = document.querySelector('.ths-menu');
      const slot = document.querySelector('.ths-modelOptionsSlot');
      const info = {
        label,
        seatText: seat.innerText.replace(/\\s+/g, ' ').slice(0, 60),
        menuText: menu ? menu.innerText.replace(/\\s+/g, ' ').slice(0, 400) : null,
        slotText: slot ? slot.innerText.replace(/\\s+/g, ' ').slice(0, 300) : null,
        slotHtml: slot ? slot.innerHTML.slice(0, 300) : null,
        found: Boolean(menu && teamText.some((t) => menu.innerText.includes(t))),
      };
      seat.click();
      await wait(400);
      return info;
    };

    out.landing = await readSeat('landing');

    // 进一个已有会话再看一次（团队开关的作用域是 session）
    const sidebar = [...document.querySelectorAll('a, button, [role="treeitem"], [role="link"]')];
    const sessionEntry = sidebar.find((el) => {
      const text = (el.innerText || '').trim();
      return text.length > 3 && text.length < 80 && !/新会话|插件|设置|工作区|更多|搜索|侧边栏|DeepSeek|预览版|自动化|视图/.test(text);
    });
    if (sessionEntry) {
      sessionEntry.click();
      await wait(4000);
      out.sessionUrl = location.href;
      out.sessionEntryText = sessionEntry.innerText.replace(/\\s+/g, ' ').slice(0, 60);
      out.session = await readSeat('session');
    } else {
      out.sessionSkipped = true;
    }
    out.found = out.landing.found || Boolean(out.session && out.session.found);
    return out;
  })()`)

  console.log(JSON.stringify(report, null, 2))
  app.quit()
}

app.whenReady().then(main).catch((error) => {
  console.error('check failed:', error && error.message)
  app.quit()
})
