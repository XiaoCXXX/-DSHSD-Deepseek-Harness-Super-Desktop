'use strict'

// 从 assets/icon.ico 里取出内嵌的 PNG 条目（这个 .ico 的每一档都是 PNG 编码的），
// 直接按字节切片写出，不经过任何解码——所以没有任何缩放损失。
//
//   node tools/extract-icon-png.js [目标文件] [目标边长=128]
//
// 用途：
//   - `renderer/brand-icon.png`：控制台左上角品牌徽标直接用软件图标；
//   - 安装包构建时把同一张 PNG 嵌进 exe 资源，让安装向导的徽标与软件图标一致。

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const ICO = path.join(ROOT, 'assets', 'icon.ico')

/**
 * @param {number} wanted 期望边长
 * @returns {{width:number,height:number,buffer:Buffer}}
 */
function pickEntry(wanted) {
  const buf = fs.readFileSync(ICO)
  const count = buf.readUInt16LE(4)
  const entries = []
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16
    const width = buf[off] === 0 ? 256 : buf[off]
    const height = buf[off + 1] === 0 ? 256 : buf[off + 1]
    const size = buf.readUInt32LE(off + 8)
    const offset = buf.readUInt32LE(off + 12)
    const isPng = buf[offset] === 0x89 && buf[offset + 1] === 0x50
    if (!isPng) continue
    entries.push({ width, height, buffer: buf.subarray(offset, offset + size) })
  }
  if (entries.length === 0) throw new Error('icon.ico 里没有 PNG 条目')
  // 选「不小于目标、且最接近目标」的那一档；都比目标小时取最大
  const sorted = entries.sort((a, b) => a.width - b.width)
  const atLeast = sorted.find((entry) => entry.width >= wanted)
  return atLeast || sorted[sorted.length - 1]
}

function main() {
  const target = path.resolve(process.argv[2] || path.join(ROOT, 'renderer', 'brand-icon.png'))
  const wanted = Number(process.argv[3] || 128)
  const entry = pickEntry(wanted)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, entry.buffer)
  console.log(`icon: ${entry.width}x${entry.height} PNG (${entry.buffer.length} bytes) → ${path.relative(ROOT, target)}`)
}

if (require.main === module) main()
module.exports = { pickEntry }
