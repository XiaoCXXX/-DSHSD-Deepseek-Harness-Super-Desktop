'use strict'

// 链接落点策略（主进程用）：哪些 URL 属于 DSH 自己的界面，哪些必须交给系统浏览器。
//
// 背景：DSH 的 Web 界面由本机 dsh 服务提供（http://127.0.0.1:<项目端口>）。聊天里的
// 引用链接、设置里的帮助/联系链接等都是普通外部网页。Electron 在没有 window-open
// 策略时，会用自带窗口打开它们——那个窗口没有扩展、没有站点登录态、也没有针对站点
// 的兼容处理，很多网页会显示异常（登录、支付、WebGL、字体等）。
//
// 所以主进程用 installLinkPolicy() 把外部 http(s)（以及 mailto/tel）一律交给
// shell.openExternal（系统默认浏览器），只把 DSH 自己的 loopback 页面和
// about:blank（账号登录弹窗用）留在应用内。

/**
 * 判断 URL 是否属于 DSH 自己的界面。
 *
 * @param {string} rawUrl 待判断的 URL。
 * @param {Iterable<number>|number} ports dsh 项目正在监听的端口（可多个）。
 * @returns {boolean} true 表示可以留在应用内打开/导航。
 */
function isDshOwnUrl(rawUrl, ports) {
  let url
  try {
    url = new URL(String(rawUrl))
  } catch {
    return false
  }
  // 应用自己创建的文档：账号登录的 about:blank 弹窗、blob/data 预览、本地打包页面。
  if (url.protocol === 'about:' || url.protocol === 'blob:' || url.protocol === 'data:' || url.protocol === 'file:') return true
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

  const portList = []
  if (typeof ports === 'number') portList.push(ports)
  else if (ports) for (const port of ports) portList.push(Number(port))
  const usable = portList.filter((port) => Number.isFinite(port) && port > 0)
  if (usable.length === 0) return false

  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1' || url.hostname === '[::1]'
  if (!loopback) return false
  const candidate = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  return usable.includes(candidate)
}

/**
 * 判断 URL 是否是系统可以接管的链接（默认浏览器 / 邮件 / 电话）。
 *
 * @param {string} rawUrl 待判断的 URL。
 * @returns {boolean} true 表示应交给 shell.openExternal。
 */
function isExternalOpenableUrl(rawUrl) {
  return /^(https?|mailto|tel):/i.test(String(rawUrl))
}

/**
 * 给承载页面界的 webContents 安装链接落点策略：
 *  - window.open / target=_blank 的外链 → openExternal，并拒绝创建 Electron 窗
 *  - 同标签直接导航到外站 → 拦下并 openExternal，页面本身不被顶掉
 *  - DSH 自己的 loopback 页面与 about:blank 保持原样
 *
 * @param {object} options
 * @param {import('electron').WebContents} options.webContents 目标 webContents。
 * @param {() => Iterable<number>|number} options.getPorts 返回 dsh 项目端口（延迟取，项目可能切换）。
 * @param {(url: string) => unknown} options.openExternal 实际打开外部 URL 的副作用（主进程传 shell.openExternal）。
 * @param {(error: Error) => void} [options.onError] 打开失败时的回调。
 */
function installLinkPolicy({ webContents, getPorts, openExternal, onError }) {
  if (!webContents || typeof webContents.setWindowOpenHandler !== 'function') {
    throw new TypeError('installLinkPolicy 需要一个 Electron webContents')
  }
  if (typeof getPorts !== 'function' || typeof openExternal !== 'function') {
    throw new TypeError('installLinkPolicy 需要 getPorts() 与 openExternal(url)')
  }
  const reportError = (error) => {
    if (typeof onError === 'function') onError(error)
  }
  const openExternally = (url) => {
    if (!isExternalOpenableUrl(url)) return
    try {
      const pending = openExternal(url)
      if (pending && typeof pending.catch === 'function') pending.catch(reportError)
    } catch (error) {
      reportError(error)
    }
  }
  webContents.setWindowOpenHandler((details) => {
    const url = String(details?.url || '')
    if (isDshOwnUrl(url, getPorts())) return { action: 'allow' }
    openExternally(url)
    return { action: 'deny' }
  })
  webContents.on('will-navigate', (event, url) => {
    const target = String(url || '')
    if (isDshOwnUrl(target, getPorts())) return
    if (!/^https?:\/\//i.test(target)) return
    event.preventDefault()
    openExternally(target)
  })
}

module.exports = { isDshOwnUrl, isExternalOpenableUrl, installLinkPolicy }
