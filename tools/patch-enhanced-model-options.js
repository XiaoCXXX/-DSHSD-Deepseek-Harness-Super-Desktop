'use strict'
// 修复 dsh-enhanced-model-support 接管模型座位后「智能体团队协作」开关消失的问题。
//
// 根因（对照原生 @deepseek-ai/dsh-client-ui-model-selection/src/client/index.ts:172-194）：
//   座位注册必须用 `children` 声明它的子 slot：
//       children: {
//         'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
//         'conversation.input.model.options': { kind: 'list',   scope: 'session' },
//       }
//   原生座位声明了，智能体团队协作的「启用智能体团队协作」开关就是注入在
//   `conversation.input.model.options` 里的。
//   增强插件以 priority -2 接管了整个座位，却**没有声明 children**，于是：
//     - 子 slot 根本不存在，注入无处附着 → 开关不显示（功能还在，只是没入口）；
//     - `renderSlot('conversation.input.model.label')` 也拿不到内容，只能走内联兜底。
//
// 本脚本做两件事（都带标记，可重复执行）：
//   1. 在 register 选项里补 `children` 声明；
//   2. 在菜单「模型 / 思考强度」两行之后渲染 `conversation.input.model.options`。

const fs = require('node:fs')
const path = require('node:path')

const CHILDREN_MARKER = 'DSH_PATCH_MODEL_SEAT_CHILDREN'
const SLOT_MARKER = 'DSH_PATCH_MODEL_OPTIONS_SLOT'

const file = process.argv[2] || path.join(__dirname, '..', 'plugins', 'dsh-enhanced-model-support', 'lib', 'client.js')
let source = fs.readFileSync(file, 'utf8')
const before = source

// ---- 1. children 声明
if (!source.includes(CHILDREN_MARKER)) {
  const pattern = /(name: 'conversation\.input\.model',\s*\n\s*priority: -2,\s*\n\s*locale: NS,)(\s*\n)/g
  const matches = source.match(pattern)
  if (!matches || matches.length !== 1) {
    console.error(`register 锚点出现 ${matches ? matches.length : 0} 次（应为 1），放弃`)
    process.exit(1)
  }
  source = source.replace(pattern, (_all, head, tail) => {
    return head + '\n\t\t\t\t\t// ' + CHILDREN_MARKER + ' 声明子 slot，否则智能体团队协作等注入无处附着'
      + '\n\t\t\t\t\tchildren: {'
      + "\n\t\t\t\t\t\t'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },"
      + "\n\t\t\t\t\t\t'conversation.input.model.options': { kind: 'list', scope: 'session' }"
      + '\n\t\t\t\t\t},' + tail
  })
}

// ---- 2. 在菜单里渲染 options 子 slot
if (!source.includes(SLOT_MARKER)) {
  const anchor = "\t\t\t\t\t\trpc !== undefined && React.createElement('div', { key: 'usage', className: 'ths-usageSlot' }"
  const count = source.split(anchor).length - 1
  if (count !== 1) {
    console.error(`usage 锚点出现 ${count} 次（应为 1），放弃`)
    process.exit(1)
  }
  const injected = [
    '\t\t\t\t\t\t// ' + SLOT_MARKER,
    '\t\t\t\t\t\t// 与原生座位一致：在「模型 / 思考强度」之后渲染会话级选项（智能体团队协作开关）。',
    "\t\t\t\t\t\tReact.createElement('div', { key: 'model-options', className: 'ths-modelOptionsSlot' }, (() => {",
    '\t\t\t\t\t\t\tif (renderSlot === undefined) return null;',
    '\t\t\t\t\t\t\ttry {',
    "\t\t\t\t\t\t\t\tconst slotted = renderSlot('conversation.input.model.options', {",
    '\t\t\t\t\t\t\t\t\tlocked: Boolean(locked || busy),',
    '\t\t\t\t\t\t\t\t\tdismiss: () => close(),',
    '\t\t\t\t\t\t\t\t\treportFailure: (message) => setSelectError(String(message))',
    '\t\t\t\t\t\t\t\t});',
    '\t\t\t\t\t\t\t\treturn slotted === undefined ? null : slotted;',
    '\t\t\t\t\t\t\t} catch {',
    '\t\t\t\t\t\t\t\treturn null;',
    '\t\t\t\t\t\t\t}',
    '\t\t\t\t\t\t})()),',
    '',
  ].join('\n')
  source = source.replace(anchor, injected + anchor)
}

if (source === before) {
  console.log('已经是目标状态，无需修改：' + file)
  process.exit(0)
}

fs.writeFileSync(file, source, 'utf8')

const { execFileSync } = require('node:child_process')
try {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
} catch {
  console.error('语法检查失败')
  process.exit(1)
}

const hasChildren = fs.readFileSync(file, 'utf8').includes(CHILDREN_MARKER)
console.log(`已修补：children=${hasChildren} slot=${fs.readFileSync(file, 'utf8').includes(SLOT_MARKER)} (${file})`)
