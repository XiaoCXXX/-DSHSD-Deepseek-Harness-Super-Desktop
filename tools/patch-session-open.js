'use strict'

// CLI：给一个 DSH 根目录打「会话日志页 dispose 复位」补丁。
//   node tools/patch-session-open.js <dshRoot...>
//
// 补丁本身（以及为什么需要它）在 lib/vendor-patch.js —— 客户端启动时也会调用
// 同一份逻辑，保证「跑起来就是修好的」，不需要用户手动执行本脚本。
// 这个 CLI 只是给构建 / 排查用的入口。

const path = require('node:path')
const { patchSessionDispose, SESSION_OPEN_MARKER } = require('../lib/vendor-patch')

function main() {
  const roots = process.argv.slice(2)
  if (roots.length === 0) {
    console.error('用法：node tools/patch-session-open.js <dshRoot> [更多 dshRoot...]')
    console.error('  dshRoot 是包含 node_modules/@deepseek-ai/ 的目录（如 vendor/dsh）')
    process.exit(2)
  }
  const log = (message) => console.log(message)
  const results = roots.map((root) => {
    const resolved = path.resolve(root)
    log(resolved)
    return patchSessionDispose(resolved, log)
  })
  const failed = results.filter((r) => r === 'missing').length
  console.log(failed === 0 ? '\n完成。' : `\n${failed} 个目标缺少 dsh-api-session-controller。`)
}

if (require.main === module) main()

module.exports = { patchSessionDispose, PATCH_MARKER: SESSION_OPEN_MARKER }
