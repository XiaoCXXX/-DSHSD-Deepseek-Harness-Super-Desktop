'use strict'
// 校验「控制台徽标 = 软件图标」在源码与打包产物里都成立。
const fs = require('node:fs')
const asar = require('@electron/asar')

const root = process.argv[2] || 'D:/Testing Arena/dsh-client/dist-build10/win-unpacked'
const archive = `${root}/resources/app.asar`
const read = (name) => asar.extractFile(archive, name).toString('utf8')

const list = asar.listPackage(archive).map((f) => f.replace(/\\/g, '/'))
const html = read('renderer/control.html')
const css = read('renderer/control.css')
const sourcePng = fs.readFileSync('D:/Testing Arena/dsh-client/renderer/brand-icon.png')

let packedPng = null
try {
  packedPng = asar.extractFile(archive, 'renderer/brand-icon.png')
} catch {
  packedPng = null
}

const checks = [
  ['asar 里有 renderer/brand-icon.png', list.some((f) => f.endsWith('/brand-icon.png')), ''],
  ['打包的 PNG 与源码逐字节一致', packedPng !== null && Buffer.compare(Buffer.from(packedPng), sourcePng) === 0, `${sourcePng.length} bytes`],
  ['徽标用 <img src="brand-icon.png">', html.includes('class="brand-icon" src="brand-icon.png"'), ''],
  ['旧的矢量鲸鱼已从徽标移除', !html.includes('M19.8 11.4'), ''],
  ['CSS 有 .brand-icon 规则', css.includes('.brand-badge .brand-icon'), ''],
  ['徽标不再是渐变色块', !/\.brand-badge \{[^}]*linear-gradient/.test(css), ''],
]

let failed = 0
for (const [label, ok, extra] of checks) {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`)
}
console.log(failed === 0 ? '\n控制台徽标已沿用软件图标' : `\n${failed} 项不符`)
process.exit(failed === 0 ? 0 : 1)
