'use strict'

// 首帧防闪白引导脚本：放在 <head> 中同步执行，在 <body> 解析与首帧栅格化之前
// 从 URL query（由主进程 loadFile 传入）立即写入 theme / surface / color-scheme。
// 避免渲染进程等待异步 IPC（getState）期间先按默认浅色白蓝闪出一帧白色。

;(function () {
  var params = new URLSearchParams(window.location.search)
  var theme = params.get('theme')
  var surface = params.get('surface')
  var root = document.documentElement
  var darkThemes = { 'dsh-dark': true, ocean: true, midnight: true }

  if (theme) {
    root.dataset.theme = theme
    root.style.colorScheme = darkThemes[theme] ? 'dark' : 'light'
  }
  if (surface === 'console' || surface === 'bar') {
    root.dataset.surface = surface
  }

  function applyToBody(body) {
    if (!body) return
    if (theme) body.dataset.theme = theme
    if (surface === 'console' || surface === 'bar') body.dataset.surface = surface
  }

  if (document.body) {
    applyToBody(document.body)
  } else if (typeof MutationObserver !== 'undefined') {
    var observer = new MutationObserver(function () {
      if (document.body) {
        applyToBody(document.body)
        observer.disconnect()
      }
    })
    observer.observe(root, { childList: true })
  }
})()
