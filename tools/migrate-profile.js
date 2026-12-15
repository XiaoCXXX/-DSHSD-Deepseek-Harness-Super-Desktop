'use strict'

// 把现有 web profile 迁移到当前随包 DSH（0.3.0-rc.2）可用的状态。
//   node tools/migrate-profile.js [profileDir]
//
// 做三件事（全部可逆，改前留 .bak-migrate-<时间>）：
//
// 1) 修死链：`dsh-theme-pack` 曾经指向 `D:\Testing Arena\dsh-theme-pack`（已不存在的
//    工作区目录）。0.2.2 的 `dsh plugin` 在 reconcile 阶段会因为它整条失败，
//    于是「装什么都失败」。改成指向客户端自带的 plugins/dsh-theme-pack。
//
// 2) 去掉重复的订阅栈：`dsh-enhanced-model-support` 已经内置了
//    dsh-plugin-subscriptions 的 provider 适配器；两个同时启用时后者会抛
//    `an adapter for provider "codex" is already registered`，整个 fiber 不激活。
//    保留 enhanced-model-support，把独立的 subscriptions 从 bundles/依赖里摘掉
//    （包目录保留，随时可以加回来）。
//
// 3) 摘掉明确声明不兼容 0.2.2 的插件：`dsh-unrestricted` 的 engines.dsh 是
//    `>=0.2.0-rc.2 <0.2.2-0`，新版会直接跳过它并每次启动告警。这里把它从
//    bundles 摘掉（依赖保留），要启用时用 `dsh plugin allow-version` 显式授权。

const fs = require('node:fs')
const path = require('node:path')

const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function main() {
  const profileDir = process.argv[2]
    || path.join(process.env.DSH_HOME || path.join(require('node:os').homedir(), '.dsh'), 'profiles', 'web')
  const manifestPath = path.join(profileDir, 'package.json')
  if (!fs.existsSync(manifestPath)) {
    console.error(`找不到 profile 清单：${manifestPath}`)
    process.exit(1)
  }

  const manifest = readJson(manifestPath)
  manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {}
  manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object' ? manifest.dsh.profile : {}
  const bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : [...BASE_BUNDLES]
  const dependencies = manifest.dependencies && typeof manifest.dependencies === 'object' ? manifest.dependencies : {}

  const changes = []

  // 1) 死链
  const themeSpec = dependencies['dsh-theme-pack']
  if (typeof themeSpec === 'string' && /^link:/i.test(themeSpec)) {
    const target = path.resolve(profileDir, themeSpec.replace(/^link:/i, ''))
    if (!fs.existsSync(path.join(target, 'package.json'))) {
      const fallback = path.resolve(__dirname, '..', 'plugins', 'dsh-theme-pack')
      if (fs.existsSync(path.join(fallback, 'package.json'))) {
        dependencies['dsh-theme-pack'] = `link:${fallback.replace(/\\/g, '/')}`
        changes.push(`dsh-theme-pack 死链 → ${dependencies['dsh-theme-pack']}`)
      }
    }
  }

  // 2) 重复订阅栈
  if (bundles.includes('dsh-enhanced-model-support') && bundles.includes('dsh-plugin-subscriptions')) {
    const at = bundles.indexOf('dsh-plugin-subscriptions')
    bundles.splice(at, 1)
    if (dependencies['dsh-plugin-subscriptions']) delete dependencies['dsh-plugin-subscriptions']
    changes.push('移除 dsh-plugin-subscriptions（与 dsh-enhanced-model-support 重复注册 provider）')
  }

  // 3) 明确不兼容 0.2.2 的插件
  for (const name of ['dsh-unrestricted']) {
    if (!bundles.includes(name)) continue
    bundles.splice(bundles.indexOf(name), 1)
    changes.push(`从 bundles 移除 ${name}（engines.dsh 不含 0.2.2，需要时用 dsh plugin allow-version 授权）`)
  }

  if (changes.length === 0) {
    console.log('无需迁移：profile 已经符合 0.2.2 的要求。')
    return
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  fs.copyFileSync(manifestPath, `${manifestPath}.bak-migrate-${stamp}`)
  manifest.dependencies = dependencies
  manifest.dsh.profile.bundles = bundles
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  console.log(`已迁移 ${profileDir}`)
  for (const change of changes) console.log(`  · ${change}`)
  console.log(`备份：package.json.bak-migrate-${stamp}`)
  console.log('\n下一步：退出客户端 → npm run stage（会装 0.2.2 并打补丁）→ npm run build')
}

if (require.main === module) main()

module.exports = { main }
