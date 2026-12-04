'use strict'

// 探测正在运行的 DSH（默认 3080）首页里注入了哪些客户端模块：
// 用来确认 @deepseek-ai/dsh-client-ui-agent-team 之类的界面插件是否还在。
//
//   node tools/probe-client-modules.js [port]

const path = require('node:path')
const { mintSessionCookie } = require('../lib/auth-cookie')

const port = Number(process.argv[2] || 3080)

;(async () => {
  const minted = mintSessionCookie('127.0.0.1', port)
  const headers = {
    accept: 'text/html,application/xhtml+xml',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0 Safari/537.36',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  }
  if (minted) headers.cookie = `${minted.name}=${minted.value}`

  const response = await fetch(`http://127.0.0.1:${port}/`, { headers, signal: AbortSignal.timeout(20000) })
  const html = await response.text()
  console.log(`status ${response.status}, bytes ${html.length}, cookie ${minted ? 'minted' : 'none'}`)
  if (response.status !== 200) {
    console.log(html.slice(0, 300))
    process.exit(1)
  }

  // 客户端插件清单以 JSON 形式内嵌在页面里（形如 {"id":"…","url":"plugins/??…"}）
  const ids = []
  for (const match of html.matchAll(/"id":"([^"]+)","url":"plugins\/\?\?([^"&]+)/g)) {
    ids.push({ id: match[1], url: match[2] })
  }
  const unique = [...new Map(ids.map((entry) => [entry.id, entry])).values()].sort((a, b) => a.id.localeCompare(b.id))
  console.log(`\nclient modules (${unique.length}):`)
  for (const entry of unique) console.log('  ' + entry.id)

  const interesting = ['agent-team', 'subagent', 'agent-preset', 'settings-subagent', 'enhanced-model-support', 'model-selection']
  console.log('\ninteresting:')
  for (const key of interesting) {
    const hit = unique.filter((entry) => entry.id.includes(key))
    console.log(`  ${key.padEnd(26)} ${hit.length ? hit.map((e) => e.id).join(', ') : '—'}`)
  }
})().catch((error) => {
  console.error('probe failed: ' + error.message)
  process.exit(1)
})
