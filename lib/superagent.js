'use strict'

// Superagent 作为「DSH 的一个模式」时的客户端侧探测。
//
// 它不再是独立进程 / 独立端口：bundle 装进当前 DSH profile， orchestrator 在同一个
// DSH 实例里跑，面板以「Superagent」条目出现在同一套界面（客户端里就是 DSH 视图）。
// 因此客户端只需要回答三个问题：装没装、装在哪、状态目录在哪。

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BUNDLE = 'dsh-superagent'

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** 当前 DSH profile 目录（`dsh web` 默认 profile 为 web）。 */
function profileDir(profile = 'web') {
  return path.join(dshHome(), 'profiles', profile)
}

/** 从 profile 的 cordis.patch.yml 里读 `- id: dsh-superagent` 的 stateDir。 */
function readStateDir(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8')
    const block = text.split(/- id:\s*dsh-superagent\b/)[1]
    if (!block) return null
    const match = /stateDir:\s*(.+)/.exec(block)
    if (!match) return null
    return match[1].trim().replace(/^['"]|['"]$/g, '')
  } catch {
    return null
  }
}

function readBundles(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const bundles = pkg?.dsh?.profile?.bundles
    return Array.isArray(bundles) ? bundles : []
  } catch {
    return []
  }
}

/**
 * @param {{profile?: string, serverRunning?: boolean}} options
 */
function modeSnapshot({ profile = 'web', serverRunning = false } = {}) {
  const dir = profileDir(profile)
  const bundles = readBundles(dir)
  const installed = bundles.includes(BUNDLE)
  const stateDir = readStateDir(dir)
  const dbFile = stateDir ? path.join(stateDir, 'orchestrator.sqlite') : null

  return {
    // 是否作为模式装进当前 profile
    installed,
    profile,
    bundles: bundles.filter((name) => name === BUNDLE),
    stateDir,
    // orchestrator 数据库是否已经存在 = 这个模式至少跑起来过一次
    hasState: Boolean(dbFile && fs.existsSync(dbFile)),
    // 主服务在跑的时候，模式才是活着的（它跑在同一个 DSH 进程里）
    active: installed && serverRunning,
    profileFile: path.join(dir, 'package.json'),
  }
}

module.exports = { modeSnapshot, BUNDLE, profileDir }
