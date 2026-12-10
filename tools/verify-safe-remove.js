'use strict'
// 回归测试：removePathSafely 绝不能穿过 junction / symlink 删掉目标目录的内容。
// 这个 bug 真的发生过：客户端卸插件把仓库里的插件源码删空了。
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const { removePathSafely } = require('../lib/provision')

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-rm-'))
const profile = path.join(base, 'profile')
const source = path.join(base, 'source')
fs.mkdirSync(path.join(profile, 'node_modules'), { recursive: true })
fs.mkdirSync(source, { recursive: true })
fs.writeFileSync(path.join(source, 'keep.js'), 'console.log(1)\n')

// 1) junction：指向 profile 外的源码目录
const junction = path.join(profile, 'node_modules', 'linked-plugin')
execFileSync('cmd', ['/c', 'mklink', '/J', junction, source], { stdio: 'ignore' })

// 2) 真实目录：在 profile 内
const realDir = path.join(profile, 'node_modules', 'real-plugin')
fs.mkdirSync(realDir, { recursive: true })
fs.writeFileSync(path.join(realDir, 'index.js'), 'x\n')

// 3) 真实目录：伪装成「在 profile 外」——用 profile 外的路径直接传进去
const outside = path.join(base, 'outside')
fs.mkdirSync(outside, { recursive: true })
fs.writeFileSync(path.join(outside, 'important.txt'), 'do not delete\n')

const checks = []
const note = (ok, label, extra) => {
  checks.push(ok)
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`)
}

const junctionResult = removePathSafely(junction, profile)
note(junctionResult === true, 'junction 被摘掉（返回 true）')
note(!fs.existsSync(junction), 'junction 本身已不存在')
note(fs.existsSync(path.join(source, 'keep.js')), '★ junction 指向的源码目录完好无损')

const realResult = removePathSafely(realDir, profile)
note(realResult === true && !fs.existsSync(realDir), 'profile 内的真实目录被删除')

const outsideResult = removePathSafely(outside, profile)
note(outsideResult === false, 'profile 外的目录被拒绝删除（返回 false）')
note(fs.existsSync(path.join(outside, 'important.txt')), '★ profile 外目录的内容完好')

const missingResult = removePathSafely(path.join(profile, 'nope'), profile)
note(missingResult === false, '不存在的路径安全返回 false')

fs.rmSync(base, { recursive: true, force: true })
const failed = checks.filter((ok) => !ok).length
console.log(failed === 0 ? '\nremovePathSafely 全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
