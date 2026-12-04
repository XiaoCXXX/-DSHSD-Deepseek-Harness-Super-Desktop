'use strict'

// 服务状态 → 界面形态。
//
// 用户要求：启动客户端及服务未就绪（stopped / starting）时停留在「全面客户端控制台」，
// 让用户清楚看到 DSH 启动进度条与全部控制项；只有服务就绪或停止收尾时才折叠成悬浮条。

const BAR_STATES = new Set(['stopping', 'running', 'external'])

/**
 * @param {string} state ServerManager 的状态（stopped/starting/running/external/stopping）
 * @returns {'console'|'bar'}
 */
function surfaceForState(state) {
  return BAR_STATES.has(String(state || 'stopped')) ? 'bar' : 'console'
}

module.exports = { surfaceForState, BAR_STATES }
