# DSH 客户端 GUI 设计语言（开发必读 / 冻结规范）

> **状态：冻结的视觉规范。** 这套界面的原始视觉设计由 Gemini 完成，之后已无法继续访问该模型。本文是从现存代码逐行逆向整理出的**唯一权威设计说明**，用于让任何其他模型/开发者在修改、扩展、重写客户端界面时保持完全一致的风格。
>
> **适用范围**：`dsh-client` 的全部自有界面——悬浮条（`bar`）、全窗口控制台（`console`）、便携悬浮窗（`bubble`）、屏幕框选层（`capture`），以及客户端与 DSH Web 界面之间的主题/语言同步。
>
> **强制规则**：任何涉及 UI、CSS、HTML、主题、图标、文案、交互动效的任务，**动手前必须完整阅读本文**（尤其是第 2 节的不可变约束、第 11 节的已知陷阱与第 12 节的自检流程）。仓库根目录的 `AGENTS.md` / `CLAUDE.md` 会在模型会话开始时自动加载并指向本文。

---

## 0. 十秒钟速览（Do / Don't）

| 必须做 | 绝不做 |
|---|---|
| 颜色只用 `--c-*` 令牌；派生色用 `color-mix(in srgb, var(--c-*) …)` | 手改 `renderer/theme-tokens.css`；在 CSS 里写死 hex/rgb |
| 全局 `corner-shape: superellipse(1.5)`；圆/胶囊显式 `corner-shape: round` | 用大圆角、方形胶囊、粗描边替代发丝线 |
| 边框 0.5px `--c-hairline` / `--c-hairline-strong`；阴影用 `--c-elevation-*` | 用 1px+ 实线分割、自创阴影层 |
| 12.5px/1.5 系统字体栈；数字 `tabular-nums` | 引入外部字体、放大字号体系 |
| 面板 380px（悬浮）/ Bento `1.08fr : .92fr`（控制台）/ 悬浮窗 380×540 | 随意改尺寸、栅格、留白节奏 |
| 动效 `.12–.3s` + `cubic-bezier(.22,1,.36,1)`；尊重 `prefers-reduced-motion` | 全局常驻 transition、夸张弹跳、无限装饰动画 |
| 文案走 `lib/i18n.js` 的 `data-i18n` / `t()`，中英同时补 | 硬编码文案、裸错误码、感叹号 |
| 新组件先复用 `.btn` / `.icon-btn` / `.acc` / `.badge` / `.chip` / `.stat-tile` 家族 | 另起一套类名和视觉语言 |
| 文本节点渲染（`textContent`），图标内联 SVG + `currentColor` | `innerHTML` 拼用户内容、图标字体/图片资源 |

---

## 1. 设计哲学（为什么长这样）

1. **一个产品，不是四块面板。** 悬浮条、控制台、悬浮窗、框选层由同一次提交 `c96f15c feat(ui): rebuild every client surface on the DSH design language` 统一；四个表面共享同一套原语：超椭圆曲率、0.5px 发丝线、毛玻璃、语义状态胶囊、细滚动条、内联 SVG、克制动效。
2. **克制、密集但可读。** 正文 12.5px，辅助 10.5–11.5px，图标 24–28px；靠层级面、软底与 elevation 建立层次，而不是靠粗线和大色块。悬浮窗 380×540 的取舍原话是「够放下控制条和几轮问答，又不至于挡住视线」（`main.js:922-928`）。
3. **状态先于装饰。** 动效只用来解释状态：启动脉冲、忙旋转、流式光标、进度 shimmer、入场 rise；`prefers-reduced-motion` 下全部压到 `.001ms`。
4. **单一色彩真源，两个平面同步。** `lib/themes.js` 的角色色板 → 生成器 → 客户端 `--c-*`；同一主题 id 同时驱动 DSH Web 侧的 `--dsw-alias-*`（`lib/themes.js:3-11`、`README.zh.md:136-147`）。语言同理：客户端是唯一入口，同时写 `$DSH_HOME/settings.yaml` 的 `locale.preference`（`README.zh.md:222-234`）。
5. **无闪白、无图片资源。** 主题在首帧前由 `<head>` 同步脚本写入；图标全是内联 SVG；框选层不加载主题令牌，因为它必须盖在任意内容之上（`capture.css:1-6`）。

### 1.1 三种/四种表面与切换契约

| 表面 | 触发 | 视觉 |
|---|---|---|
| `body[data-surface="bar"]` | 服务启动中/运行时 | 右上角透明毛玻璃悬浮条，`body padding:8px`，`#root` 右对齐、gap 8px |
| `body[data-surface="console"]` | 服务未运行或手动切入 | 铺满窗口的 Bento 双栏控制台，`max-width:1320px`，窗口 <899px 退回单列 |
| `bubble.html` 独立窗口 | `▣`/`❐` 进入便携悬浮窗 | 380×540 无边框置顶窗口，与主窗口并存，`showInactive()` 不抢焦点 |
| `capture.html` 全屏层 | `⛶`/`▣` 截图 | 固定暗色 + 品牌蓝，不跟随主题 |

`data-theme` 与 `data-surface` **同时写在 `<html>` 和 `<body>` 上**（`control.js:140-141,176-177`、`theme-tokens.css:3-4`）。

---

## 2. 不可变约束（违反即视为回归）

1. **`renderer/theme-tokens.css` 是生成物，禁止手改。** 数据源为 `lib/themes.js` 的 `rolesToTokens()`，生成器 `tools/gen-theme-css.js`；`node tools/gen-theme-css.js --check` 会做字节比对（`tools/gen-theme-css.js:3-30`、`tools/verify.js:62-64`）。改色只能改 `lib/themes.js` 的 palette/panelBg 再生成；新增主题 id 还要同步 `THEME_IDS`、`main.js` 校验与 `lib/i18n.js` 的 `theme.<id>` 词条。
2. **CSS 中不写死颜色。** 唯一允许的字面量是三处固定光照效果：滑块阴影 `rgba(0,0,0,.24)`（`control.css:722`）、控制台顶栏 inset 高光 `rgba(255,255,255,.18)`（`:871`）、shimmer `rgba(255,255,255,.28)`（`:1037`）。框选层和截图缩略图移除钮是刻意例外（见 §8.4）。
3. **原生 `<select>` 的 hover 必须是不透明的 `--c-btn-hover`。** 半透明 `--c-hover-soft` 在 Windows Chromium 上会退化成刺眼纯白（`control.css:759-763`，代码里有明确注释）；同时保留 `color-scheme:inherit` 与 `option` 显式配色。
4. **不要破坏首帧主题链路。** `main.js` 用 `query:{theme,surface}` 加载页面 → `<head>` 内同步 `theme-boot.js` 写 `dataset.theme/surface/colorScheme` + `MutationObserver` 兜底 → `theme-tokens.css` 同时匹配 `:root[data-theme]` 与 `body[data-theme]` → 主进程设置窗口/视图/`nativeTheme` 背景色。任一环缺失都会深色主题闪白（`theme-boot.js:7-39`、`main.js:689-710,894-897`）。
5. **控制台形态下 `setExpanded()` 与卡片头点击必须直接 return**（`control.js:83-84,115-120`），`#btnToggle` 隐藏，panel 常驻展开且去壳（`control.css:885-886,1149-1163`）；切回 bar 时收起 panel 并复位 `aria-expanded`。历史上这里的 bug 会让控制台塌成一个无法恢复的空页面。
6. **不要全局开启过渡。** 颜色过渡只在 `.theme-anim` 的 340ms 窗口内用 `!important` 生效（`control.css:1350-1354`）；拖动中必须 `transition:none !important`（`:95-96`）。
7. **识别特征不能动**：`tabular-nums`、0.5px 发丝线、`superellipse(1.5)`+`round`、5px 滚动条、380px 面板、`1.08fr/.92fr` 网格、11–13px 字号。
8. **文本可选中性**：body 全局 `user-select:none`，但 `.logs`/`.sa-log`/`.env dd`/悬浮窗 `.thread`/`#input` 必须 `user-select:text`（`control.css:33,625,787,1326`、`bubble.css:260-273,573-586`）。
9. **拖动用 `screenX/screenY` + `setPointerCapture`**，不能用 client 坐标（视图自身在移动，会正反馈抖动），拖动中跳过尺寸上报、解冻后补报（`control.js:747-835,53-64,817-825`）。
10. **状态字符串是契约**：`running / external / starting / stopping / stopped / error`，Superagent 另有 `failed`；必须原样用于 `data-state` 与 `t('state.'+…)`。启动阶段另有 `prepare/probe/spawn/booting/mounting/loading-ui/ready/adopted/error`，缺失词条回落 `booting`（`control.js:546`）。
11. **正文一律文本节点**，绝不拼 `innerHTML`（`bubble.js:3-7,56-61`）；渲染层 `contextIsolation:true` + `nodeIntegration:false`，CSP 只允许 `self`（悬浮窗额外允许 `img-src data:` 用于 base64 截图）。

---

## 3. 色彩系统

### 3.1 令牌角色（共 60 个 + `color-scheme`）

默认主题 `dsh-white-blue`（DSH 原生白蓝）与 `dsh-dark` 的关键值（`renderer/theme-tokens.css:6-199`）：

| 组 | 令牌 | 白蓝 | 暗色 |
|---|---|---|---|
| 页面/面板 | `--c-page` | `#FFFFFF` | `#151517` |
| | `--c-panel` / `--c-panel-glass` | `rgba(255,255,255,.90)` | `rgba(35,35,36,.88)` |
| 层级面 | `--c-surface` / `--c-surface-2` | `#F5F6F7` | `#2C2C2E` |
| | `--c-surface-3` | `#EBEEF2` | `#353638` |
| | `--c-item-bg` | `#FFFFFF` | `#232324` |
| 边框 | `--c-border` / `--c-border-soft` / `--c-border-strong` | `#E1E5EE` / `#EEF0F4` / `#CAD2DB` | `#35373C` / `#2B2C2F` / `#474A52` |
| 发丝线 | `--c-hairline` / `--c-hairline-strong` | `rgba(15,17,21,.08)` / `.16` | `rgba(255,255,255,.10)` / `.18` |
| 文本 | `--c-text` / `--c-text-dim` / `--c-text-mute` | `#0F1115` / `#61666B` / `#81858C` | `#F9FAFB` / `#CFD3D6` / `#979DA6` |
| 强调 | `--c-accent` / `--c-accent-strong` / `--c-accent-soft` | `#4176E6` / `#2F4C8F` / `#EDF3FE` | `#5686FE` / `#7AAAFF` / `#232C3F` |
| 语义 | `--c-success` / `--c-warning` / `--c-danger` | `#16A34A` / `#DD8629` / `#DC2626` | `#4ED17E` / `#F7AD31` / `#F25A5A` |
| 语义软底 | `--c-*-soft` | success 11% / warning 12% / danger 10% `color-mix(..., transparent)` | 统一 16% |
| 按钮 | `--c-btn` / `--c-btn-border` / `--c-btn-hover` | `#F5F6F7` / `#E1E5EE` / `#F1F3F5` | `#2C2C2E` / `#35373C` / `#353638` |
| | `--c-hover-soft` | `rgba(38,49,72,.055)` | `rgba(255,255,255,.07)` |
| | `--c-btn-primary-bg` / `-hover` / `-border` / `-text` | `#4176E6` / 88%混黑 / `#4176E6` / `#FFF` | 64%混底 / 78%混底 / 58%混白边 / `#F3F6FC` |
| | `--c-danger-btn-bg` / `-border` / `-text` | danger 8%混白 / 45%混边框 / `#DC2626` | 15%混底 / 45%混边框 / `#F25A5A` |
| CTA | `--c-cta-bg` / `-hover` / `-text` | `#0F1115` / 84%混蓝 / `#FFF` | 72%混蓝底 / 88%混蓝 / `#F3F6FC` |
| 开关 | `--c-switch-on` / `-off` | `#4176E6` / `#CAD2DB` | 62%混蓝 / 76%混边框色 |
| 其它 | `--c-badge-grad-end` | `color-mix(#4176E6 70%, #8FB4FF)` | `color-mix(#5686FE 52%, #2C2C2E)` |
| | `--c-input-bg` / `--c-logs-bg` / `--c-code-bg` | `#FFF` / `#F9FAFB` / `#F9FAFB` | `#232324` / `#1B1B1C` / `#1B1B1C` |
| | `--c-scroll` / `--c-scroll-hover` / `--c-thumb-bg` | `#DCDCDC` / `#C2C6CC` / `#FFF` | `#3C3C3D` / `#545557` / `#DCE2EE` |
| | `--c-active-item-bg` / `-border` | `#E4EDFD` / `#4176E6` | `#283142` / `#5686FE` |
| | `--c-tag-border` / `--c-tag-text` | `#4176E6` / `#2F4C8F` | `#5686FE` / `#7AAAFF` |
| | `--c-primary-bg` / `-border` / `-text` | `#EDF3FE` / `#4176E6` / `#2F4C8F` | `#232C3F` / `#5686FE` / `#7AAAFF` |
| | `--c-focus-ring` / `--c-hero-glow` | accent 32%透明 / accent 8%透明 | accent 32% / accent 14% |
| 阴影 | `--c-bar-shadow` | `0 0 0 .5px rgba(15,17,21,.10), 0 12px 34px rgba(15,23,42,.12), 0 3px 10px rgba(15,23,42,.05)` | `0 0 0 .5px rgba(255,255,255,.14), 0 12px 34px rgba(0,0,0,.52), 0 3px 10px rgba(0,0,0,.34)` |
| | `--c-shadow` | `0 0 0 .5px rgba(15,17,21,.08), 0 6px 20px rgba(15,23,42,.07)` | `0 0 0 .5px rgba(255,255,255,.10), 0 6px 20px rgba(0,0,0,.38)` |
| | `--c-elevation-bar` | `0 0 0 .5px rgba(15,17,21,.10), 0 10px 32px rgba(15,23,42,.10), 0 2px 8px rgba(15,23,42,.04)` | `0 0 0 .5px rgba(255,255,255,.14), 0 10px 32px rgba(0,0,0,.48), 0 2px 8px rgba(0,0,0,.28)` |
| | `--c-elevation-card` | `0 0 0 .5px rgba(15,17,21,.07), 0 3px 12px rgba(15,23,42,.04), 0 1px 3px rgba(15,23,42,.03)` | `0 0 0 .5px rgba(255,255,255,.09), 0 3px 12px rgba(0,0,0,.26)` |

六套合法主题（顺序固定，`lib/themes.js:13-17`）：`dsh-white-blue`（默认）、`dsh-dark`、`ice`（`#0E7FD8`）、`ocean`（`#2FA8C9`，深色基底）、`midnight`（`#5B7BFF`，深色基底）、`contrast`（`#0033CC`，面板透明度 `.98`）。完整值见 `theme-tokens.css:201-459`。深色集合为 `dsh-dark / ocean / midnight`（`theme-boot.js:12`）。

### 3.2 语义状态 → 令牌映射

| 状态 | 胶囊/圆点 | 出处 |
|---|---|---|
| `running` | 胶囊 `--c-success-soft` + success 26% 边；圆点 `--c-success` + `0 0 0 3px` success 22% 光环 | `control.css:111-114,134-137` |
| `external`（接管） | 胶囊 `--c-accent-soft` + accent 28% 边；圆点 accent + 22% 光环；文案「运行中 · 接管」 | `control.css:115-118,138-141` |
| `starting` / `stopping` | 胶囊 `--c-warning-soft` + warning 30% 边；圆点 warning + `pulse-dot 1.3s`；按钮 `is-busy` 旋转 | `control.css:119-150,253-259` |
| `stopped` | 胶囊默认 `--c-hover-soft` + hairline；圆点 `--c-text-mute` | `control.css:100-109,125-133` |
| `error` / `failed` | `--c-danger` 文字；soft 底 + danger 38% 边；Superagent `failed` 保留 `data-state` 供样式，文案回落「已停止」 | `control.css:924-927,952-955,1334-1338`、`control.js:629-637` |
| 启动进度 active | **accent**（不是 warning）：accent 34% 边、accent 脉冲点、accent 进度条 shimmer | `control.css:918-920,944-959,999-1042` |

悬浮窗的 `stopped/error` 用 danger-soft + 30% 边（`bubble.css:87-148`），与控制台的「停止=中性」略有差异，按各自文件执行。

### 3.3 `color-mix` 惯例

- 软底统一由令牌生成，不在组件里另调百分比。
- 语义边框强调：`color-mix(in srgb, var(--c-<semantic>) 26%~42%, transparent)`（胶囊 26/28/30%、按钮 hover 42%、soft-cta 32%）。
- 启动盒状态边框把语义色与 `--c-hairline` 混合（active 34% / ready 28% / error 38%），保留发丝线感。
- 面板底色来自主题 `panelBg`，不是 CSS 硬编码。

---

## 4. 排版

- **全局**：`12.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`；`-webkit-font-smoothing: antialiased`；`user-select:none`（`control.css:24-34`）。框选层复用同一字体栈（`capture.css:16-28`）。
- **等宽栈**：`"SF Mono", "JetBrains Mono", Consolas, "Cascadia Mono", monospace`（日志 `.logs`、`.meta`、`.sa-log`）；简版 `"SF Mono", Consolas, monospace`（项目路径/端口、插件名、`.env dd`）。

| 字号/字重 | 用途 |
|---|---|
| 16px / 600 / 1.28 / `-.015em` | 控制台主标题 `.console-title` |
| 13.5px / 600 | 控制台卡片头、`.stat-val` |
| 12.5px（继承） | 悬浮条状态、bar-state/balance、卡片头、Superagent 状态 |
| 12px / 500 | `.btn`、`.toggle`、`.field`、`.startup-label`、`.log-empty` |
| 11.5px | 输入框、`select`、状态文字、插件名、余额、框选尺寸读数 |
| 11px | `.meta`、`.hint`、启动耗时/详情、日志（11px/1.58）、悬浮窗余额/脚注 |
| 10.5px / 600 | `.badge`、`.chip`、`.settings-card-title`（`+.05em`）、`.stat-label`、`.startup-step`、`.env`、项目 path/port |
| 10px / 600 | `.plugin .tag`、`.sa-log`、缩略图尺寸 |

- `font-variant-numeric: tabular-nums` 用于余额、徽标、日志时间戳、启动百分比/耗时、指标值、SA 端口、框选尺寸；金额 `--` / `0.00` / ≥1 两位小数 / <1 四位小数（`control.js:35-40`）。
- 字距：`.bar-state .01em`、`.console-title -.015em`、`.settings-card-title .05em`。
- 中文文案克制口语化，英文自然完整句；详见 §11。

---

## 5. 形状、表面与阴影

### 5.1 超椭圆（识别特征）

三个表面各有一段相同的能力检测，必须保留：

```css
@supports (corner-shape: superellipse(1.5)) {
  *, *::before, *::after { corner-shape: superellipse(1.5); }
}
```

圆形/胶囊控件显式覆盖 `corner-shape: round`：状态胶囊、圆点、badge、chip、tag、开关与滑块、进度轨/填充、步骤点、设置卡标题圆点、SA 圆点、滚动条滑块、框选手柄（`control.css:13-19`、`bubble.css:9-14`、`capture.css:10-14`）。

### 5.2 圆角速查表

| 组件 | 悬浮条形态 | 控制台形态 | 悬浮窗 |
|---|---|---|---|
| 主容器 `.bar` / `#bubble` | 14px | 18px（去毛玻璃） | 16px |
| `.panel` | 16px | 0（去壳，直接栅格） | — |
| `.acc` | 12px | 16px | — |
| `.acc-head` | 9px | 0 + 底部发丝线 | — |
| `.icon-btn` | 8px | 9px（30×30） | 8px（24×24） |
| `.btn` / `.btn.tiny` | 8px / 7px | 同 | 同 |
| input / select | 8px | 8px | 输入框宿主 14px |
| `.project` / `.plugin` | 10px | — | — |
| `.settings-card` / `.stat-tile` | 11px | 11px | — |
| `.logs` / `.sa-log` | 10px / 8px | 同 | — |
| 品牌徽标 | — | 12px（40×40 渐变） | 12px（40×40 渐变） |
| 提问/回答气泡 | — | — | 14px 14px 4px 14px / 14px 14px 14px 4px |
| 胶囊类 | 999px + `round` | 同 | 同 |

### 5.3 发丝线 / 玻璃 / 阴影 / 滚动条

- 边框一律 **0.5px**；例外：普通输入框 `1px --c-border`、radio `1.5px --c-border-strong`、悬浮窗主框 `1px --c-hairline-strong`、`bar-divider` 为 `1px×15px`。
- 悬浮条：`backdrop-filter: blur(28px) saturate(155%)` + `--c-elevation-bar`；面板：`blur(32px) saturate(155%)` + `--c-bar-shadow`；悬浮窗主体：`blur(28px) saturate(155%)` + `inset 0 1px 0 rgba(255,255,255,.22)` + `--c-elevation-bar`。
- 控制台形态刻意**关闭**毛玻璃（`backdrop-filter:none`）并改用不透明 `--c-item-bg`，顶栏叠加 inset 高光 + `--c-elevation-card`（`control.css:868,870-872,1155`）。
- 阴影只用 `--c-elevation-bar` / `--c-elevation-card` / `--c-bar-shadow`；品牌徽标 `0 4px 14px color-mix(primary 28%)`、主按钮 `0 1px 3px color-mix(primary 24%)` 是固定例外。
- 滚动条：宽/高 5px、track 透明、thumb `--c-scroll`、999px+round、hover `--c-scroll-hover`；悬浮窗另写 `scrollbar-width:thin` + `scrollbar-color`（`bubble.css:271-281`）。
- 日志/SA 日志/`.env dd`/悬浮窗对话与输入框 `user-select:text`。

---

## 6. 布局

### 6.1 悬浮条与面板

`body padding:8px`，`#root` flex column `gap:8px; align-items:flex-end`；`.bar` `gap:5px; padding:5px 7px`；按钮组 `gap:3px`；状态胶囊 `padding:3px 8px 3px 7px; gap:6px`；余额 `padding:2px 6px`。展开面板 `width:380px; max-height:640px; overflow-y:auto; overscroll-behavior:contain; padding:9px; gap:7px`；`.panel.hidden{display:none}`；离场 `opacity:0; translateY(-6px) scale(.985)`（`control.css:24-27,47-52,64-75,99-188,263-282`）。

### 6.2 控制台（Bento 双栏）

- 容器 `padding:22px 26px 30px; min-height:100vh`；双径向顶部辉光：`radial-gradient(ellipse 78% 280px at 50% -70px, var(--c-hero-glow), transparent 72%)` + `radial-gradient(ellipse 45% 220px at 92% 8%, color-mix(accent 4.5%, transparent), transparent 70%)`（`control.css:805-814`）。
- `#root` `gap:16px; max-width:1320px; margin:0 auto`；顶栏 `padding:14px 20px; gap:12px`。
- `.panel` 变为 grid：`grid-template-columns:minmax(0,1.08fr) minmax(0,.92fr); gap:14px; align-items:start`。
- 落位（由 `.acc[data-key]` 决定）：左列依次 `service → projects → plugins → superagent`；右列 `settings` 从 row1 跨 4 行、`align-self:stretch`，窗口操作 footer `margin-top:auto`；`logs` 跨两列 row5。**两列必须落在同一基线上，日志横跨全宽**（`control.css:1148-1199`）。
- `@media (max-width:899px)` 退回单列并清除 grid 定位（`:1225-1238`）。
- 卡片内部：`.acc` `14px 16px 16px`；`.acc-head` `2px 2px 11px; margin-bottom:4px`；`.acc-body` 展开 `padding:10px 0 0; max-height:none`。
- 通用节奏：`.row gap:6px`、`.row+.row margin-top:7px`、`.btn padding:6px 12px; gap:5px`、`.project/.plugin padding:8px 10px`、`.settings-card padding:8px 10px` + 卡间 8px、`.toggle/.field padding:5px 2px; gap:10px`。
- 指标磁贴 3 等列 gap 8；启动盒 `padding:10px 12px; gap:8px; margin-bottom:10px`；四阶段 `gap:6px`；日志高 200px（控制台 260px）。

### 6.3 便携悬浮窗（bubble）

- 380×540、无边框、透明、`alwaysOnTop('floating')`、`skipTaskbar`、可 resize（min 300×280）；关闭=隐藏，主窗口始终保留（`main.js:922-974,997-1008`）。
- 结构：顶部控制条（拖动区 + 6 点手柄 + 状态胶囊 + 余额 + 5 个 24px 图标按钮）→ `.thread`（对话流）→ `.compose`（输入与附件）。
- `.head` `padding:7px 8px 7px 6px; gap:5px`，背景 `color-mix(surface 76%, item-bg)`，底部 0.5px hairline；按钮显式 `-webkit-app-region:no-drag`。
- `.thread` `flex:1; overflow-y:auto; padding:12px 12px 10px; gap:12px`，顶部 `--c-hero-glow` 径向渐变；只渲染末 30 轮（主进程封顶 40 轮）。
- `.compose` `padding:8px 10px 10px`，背景 `color-mix(surface 58%, item-bg)`；`.compose-box` 1px `--c-border` + 14px 圆角 + `--c-elevation-card`；`:focus-within` 变 accent 边 + 3px focus ring；`#input` `max-height:96px; line-height:1.52`。
- 发送限制：Enter 发送、Shift+Enter 换行；允许只发图；空输入且无图时只在**顶部状态行**短暂报错（2600ms 后恢复真实状态），不往对话里塞系统噪声。

### 6.4 框选层（capture）

- 全屏透明层，`alwaysOnTop('screen-saver')`，四块 `rgba(11,16,28,.48)` 遮罩按选区切边；十字线 `rgba(86,134,254,.48)`；选择框 `1.5px #5686FE` + 白色内描边 + 蓝色外发光；选区 ≥72×72 显示三分构图线；四角 9px 白心蓝环手柄。
- 尺寸读数是 `rgba(15,17,23,.88)` + `blur(18px) saturate(155%)` 的毛玻璃胶囊；居中提示胶囊 `rgba(15,17,23,.86)` + `blur(22px) saturate(160%)`，前缀 7px `#5686FE` 脉冲圆点；`hint-in .22s cubic-bezier(.2,.8,.3,1)` 入场，拖动后 `.gone` 淡出缩小。
- 取消：右键 / 双击 / Esc（主进程 `before-input-event` 兜底）；任一边 <6px 视为误触，退回等待态并恢复提示而不是直接取消（`capture.js:30-31,140-160`）。
- **抓屏发生在框选层弹出之前**，遮罩绝不会进入截图；2000px / 5MB / 40M 像素等合规约束由主进程静默处理（PNG→JPEG→缩小，`lib/screenshot.js:19-27,54-147`），界面上只显示一句操作提示。

---

## 7. 组件库

### 7.1 按钮家族

| 变体 | 默认 | hover（仅 `:not(:disabled)`） |
|---|---|---|
| `.btn` | `--c-btn` / `--c-hairline` / `--c-text`，12px/500，`6px 12px`，r8 | `--c-btn-hover` + strong 边 |
| `.btn.primary` | `--c-btn-primary-*`，`0 1px 3px` primary 24% | `--c-btn-primary-hover` 同时作边色 |
| `.btn.danger` | `--c-danger-btn-*` | `--c-danger-soft` + danger 边/字 |
| `.btn.ghost` | transparent / hairline / `--c-text-dim` | `--c-hover-soft`、`--c-text`、strong 边 |
| `.btn.tiny` | `padding:4px 10px; font-size:11px; r7`，可叠加上述变体 | 同基 |
| `.btn.soft-cta` | 100% 宽，`--c-accent-soft` + accent 32% 边 + `--c-accent-strong` | accent 18% 混入 |
| `.icon-btn` | 24×24（控制台 30×30），图标 13px（14px），r8（r9） | `--c-btn-hover`、strong 边；start/stop/accent 各有语义 hover |
| `#btnToggle.is-open` | 主按钮配色，双 SVG `ico-more`↔`ico-close` 切换 | 主按钮 hover |

`:disabled` → `.btn opacity:.38` / `.icon-btn .34` + `not-allowed`；`:active` → `scale(.955)`（`.acc-head .992`）；`:focus-visible` → `outline:2px solid var(--c-accent); offset:1px`（select 0、checkbox 2px）。通用过渡 `background-color/border-color/color .16s ease`、`transform .12s cubic-bezier(.34,1.4,.5,1)`（`control.css:386-462`）。

### 7.2 状态胶囊 / 圆点 / 徽标 / chip

- 胶囊 `inline-flex; gap:6px; r999; corner-shape:round`，7×7 圆点带 `0 0 0 3px` 语义光环；过渡 `.2s ease`（`control.css:99-168`）。
- `.badge`：`padding:1px 7px; 10.5px/600; tabular-nums; --c-accent-strong / --c-accent-soft；accent 26% 边；r999`。
- `.plugin .tag`：`10px/600; padding:2px 7px; r999; --c-tag-*`。
- `.chips` 容器 r999 + hairline，`.chip` `10.5px/500; 3px 9px`；active 为 accent-soft + accent-strong + 600，互斥 `.active` 由 `data-source` 管理。

### 7.3 折叠卡片 / 指标 / 启动进度

- `.acc` 发丝线卡片；`.acc-head` 全宽左对齐按钮，15×15 图标（展开变 accent），16px chevron（展开 `rotate(180deg)`，`.2s cubic-bezier(.22,1,.36,1)`）；控制台下 chevron 隐藏、图标变 26×26 accent-soft 底；`.acc-body` `max-height .26s cubic-bezier(.4,0,.2,1)` 展开。
- `.stat-tile`：`flex-column; gap:2px; padding:9px 11px; r11; --c-surface + hairline`；label 10.5px mute，value 13.5px/600 mono tabular，空值 `--`。
- 启动进度结构：`#startupBox[data-phase][data-state]` → dot / label / elapsed / pct → `#startupBar[role=progressbar][aria-valuenow]` → 四步 `data-step` → `#startupDetail[hidden]`。阶段到步骤索引 `prepare/probe=0, spawn/booting=1, mounting=2, loading-ui=3, ready/adopted=4`；错误时按 `floor(pct/26)` 钳位；步骤类 `is-done/is-active/is-error`；进度条 `width .28s cubic-bezier(.22,1,.36,1)`，active 时 1.6s shimmer；慢启动提示 `is-slow` 用 warning 色。

### 7.4 表单 / 日志 / 行

- `.toggle`：`flex-direction:row-reverse`（文字左、开关右），checkbox 34×19px r999，滑块 15×15px，`translateX(15px)` 过渡 `.2s cubic-bezier(.34,1.4,.5,1)`；hover 文字 `--c-accent-strong`。
- `.field`：label 与控件 `space-between; gap:10px`；`select` 11.5px、`max-width:210px`、`flex:1`、r8；输入框 11.5px、`1px --c-border`、r8、`6px 9px`，focus 用 3px `--c-focus-ring` 而非 outline。
- `.logs` 为 `<pre>`：等宽 11px/1.58、`white-space:pre-wrap`、`word-break:break-all`；行结构 `<span class="ts">…</span> <span class="src src-…">[…]</span> <span class="msg">…</span>`，全部 `escapeHtml`；来源着色 server=accent / client=text-dim / plugin=warning；缓冲上限 800 行，自动滚动仅在用户处于底部 60px 内。
- `.project` / `.plugin`：`flex gap:9px; padding:8px 10px; r10`；active 项 accent 55% 边 + `--c-active-item-bg`；名称 12/600（插件名 11.5 mono），路径/端口 10.5 mono；唯一项目时删除禁用。
- `.sa-box[data-state]`：7px 状态点同样语义光环；端口输入 96px 右对齐 tabular；`.sa-log` 10px mono、max-height 96px；header badge 的 running/failed 特殊着色。
- `.meta`（11px mono 灰底卡）、`.hint`（11px/1.45 mute，error 变 danger）、`.setting-hint`（10.5px）、`.settings-card-title`（10.5/700/.05em + 5px accent 圆点）、`.settings-footer`（右对齐、顶部发丝线、控制台下 `margin-top:auto`）。

### 7.5 悬浮窗专属组件

- 提问 `.ask`：右对齐、max-width 88%、`padding:8px 12px`、`r 14px 14px 4px 14px`、`--c-accent-soft` + accent 26% 边。
- 回答 `.reply`：左对齐、max-width 95%、`padding:9px 12px`、`r 14px 14px 14px 4px`、`--c-item-bg` + hairline + elevation-card、`line-height:1.6`。
- 流式 `.reply.streaming`：文字 `--c-text-dim`、边 accent 30%，末尾 6×12px accent 光标 `pulse-caret 1s`；失败 `.reply.failed`：danger-soft + danger 42% 边 + danger 字。
- 简答：拿到 `summary` 后正文折叠为一句；脚注 11px mute，左侧「简答」胶囊（running 时「正在回答…」+ 5px 脉冲点），右侧「查看完整回答」按钮带 11px 外链箭头。
- 空状态：40×40 渐变徽标 + 23px 鲸鱼 SVG、标题 14/600、说明 12px/1.65、max-width 276px、`rise .28s`。
- 待发截图 `.shot`：图 `max-width:108px / max-height:64px; r9`，尺寸 10px tabular；移除钮 18px 暗色毛玻璃圆钮（压在任意图片上的固定色例外）；已发图片留在对话里 `.ask-shot` max 164×104、r9。
- 工具按钮 28×28 r8，发送按钮 28×28 r9 + `--c-cta-bg`，未就绪 opacity .35、ready 为 1 并带投影。

### 7.6 图标系统

全部内联 SVG，`viewBox="0 0 16 16"`（拖动点用 12×16），`fill/stroke=currentColor`，stroke-width 1.5–1.9，`aria-hidden="true"`；动态图标统一由 `svgIcon()` 生成（`bubble.js:63-79`）。**不使用图标字体、PNG/SVG 资源文件或 emoji。**

---

## 8. 动效

| 效果 | 时长/曲线 |
|---|---|
| 通用控件 hover/active | `.16s ease` + `transform .12s cubic-bezier(.34,1.4,.5,1)` |
| 状态胶囊 / 圆点 / 余额 | `.22s ease` / `.2s ease` |
| 折叠卡背景/边框/阴影 | `.18s ease`；chev `.2s cubic-bezier(.22,1,.36,1)`；body `max-height .26s` |
| 面板显隐 | `opacity .18s ease, transform .22s cubic-bezier(.22,1,.36,1)`；离场 `translateY(-6px) scale(.985)`；JS 180ms 后 `display:none` |
| 形态切换入场 | `surface-in .24s cubic-bezier(.2,.8,.3,1)`，`translateY(-8px)→0`；JS 保留 class 260ms |
| 主题切换 | 仅切换瞬间给元素加 `.28–.3s` 颜色过渡，340ms（控制台）/ 280ms（悬浮窗）后移除 |
| 忙旋转 / 状态脉冲 | `spin 1s linear infinite`；`pulse-dot 1.3s ease-in-out infinite`（2px→5px） |
| 启动脉冲 / 进度 / shimmer | `pulse-startup-dot 1.25s`；`width .28s cubic-bezier(.22,1,.36,1)`；`startup-shimmer 1.6s` |
| 悬浮窗入场 / 流式光标 | `rise .24s`（6px 上移淡入）；`pulse-caret 1s` |
| 框选提示 | `hint-in .22s cubic-bezier(.2,.8,.3,1)`；`.gone` `.18s` 淡出缩 .96 |
| 降低动效 | `@media (prefers-reduced-motion: reduce)` 全部 animation/transition → `.001ms`，迭代 1 次 |

---

## 9. 交互与可访问性

- **data-\* 契约**：`data-surface` / `data-theme`（html+body）、`data-state`（bar/pill/startup/sa）、`data-phase`、`data-step`、`data-source`、`data-key`（决定 Bento 落位：service/projects/plugins/superagent/settings/logs）、`data-acc`、`data-act`、`data-i18n*`、`data-lang`/`data-signature`。
- **ARIA**：`#startupBox` 与 `.console-stats` `aria-live="polite"`；进度条 `role=progressbar` + 动态 `aria-valuenow`；`#btnToggle` 维护 `aria-expanded`；装饰 SVG 全部 `aria-hidden`；`hidden` 用于 detail / SA 日志等。
- **键盘**：Esc 收起展开的面板；项目编辑 Enter 保存 / Esc 取消（Stop 传播）；插件 spec Enter 安装；悬浮窗 Enter 发送 / Shift+Enter 换行；框选层 Esc / 右键 / 双击取消。
- **鼠标**：双击 bar 空白展开（忽略按钮与拖动把手）；双击拖动把手复位右上角；`setPointerCapture` + 屏幕坐标拖动。
- **禁用语义**：忙碌时 start/stop/restart 按 `busy` 与 `active` 计算；浏览器按钮仅 active 可用；SA 另有 `deployed` 条件；唯一项目删除禁用；悬浮窗忙碌时禁用发送/截图/重发。
- **i18n 通道**：静态 `data-i18n` / `data-i18n-title` / `data-i18n-placeholder`（`renderer/i18n.js:41-54`），动态 `t(key, params)` 用 `{name}` 占位；回退链 当前语言 → zh → key 本身；`setMessages()` 同步 `document.documentElement.lang`。脚本全部包在 IIFE 内避免顶层冲突。语言变化经状态推送检测后重取词典、重新 `applyStatic()` 与 `renderAll()`；主题/语言 select 用 `data-signature`/`data-lang` 避免重复重建。

---

## 10. 文案语气

- **中文**：短、陈述、不用感叹号；进行态用省略号 `…`；并列/提示用间隔号 `·`；口语化但克制，像产品在提示而不是日志在报错。
  - 例：`问点什么，回答会简短地显示在这里；完整回答在 DSH 界面里。` / `这次没答上来` / `先写一句问题，或者先截一张图` / `拖动选择区域 · 右键或 Esc 取消` / `运行中 · 接管`。
- **英文**：自然完整句，常用破折号；`Ask something — you get a short answer here, and the full one lives in the DSH UI.` / `DSH is not running — start the service first.` / `Drag to select an area · right-click or Esc to cancel.`
- **错误给下一步**，不裸抛错误码；技术细节通过 `{message}` / `{status}` / `{width}×{height}` 占位符插入。
- **提示分级**：控件 `title` 写动作（`框选截图（附到提问）`）；顶部状态行写瞬时反馈；对话区只放内容与失败，不放系统噪声。
- 命名空间：`app. console. startup. common. state. bar. section. service. superagent. plugins. tray. dialog. quick. shot. surface. settings.`（`lib/i18n.js`）。HTML 里的中文 title 只是回退值，运行时由词典覆盖。

---

## 11. 已知陷阱与反例

| 陷阱 | 正确做法 |
|---|---|
| `select:hover` 用半透明背景 → Windows Chromium 变纯白 | 用不透明 `--c-btn-hover` + strong 边 |
| 手改 `theme-tokens.css` → 下次生成被覆盖 | 改 `lib/themes.js` 后运行 `node tools/gen-theme-css.js` |
| 切回「原生」主题后旧 `!important` 变量仍在 → 界面不变 | applier 必须清除自己写入的全部变量并解除基底钉定（`README.zh.md:145-147`） |
| 第三方挂件硬编码颜色 → 不跟随主题 | 挂件只用 `--dsw-alias-*` 着色；`dsh-whale-widget@0.2.10` 是反例（`docs/widget-coupling-audit.md:76-84`） |
| 控制台面板被折叠成空页面 | 控制台形态下禁用展开切换，panel 常驻 |
| 日志行被裁剪时间戳与正文分离 | 追加整行 `.log-line` 节点再裁剪（`control.js:703-715`） |
| 状态推送覆盖正在编辑的项目 | 状态更新不得重建编辑中的 DOM |
| 拖动用 client 坐标 → 抖动 | 用 `screenX/screenY` + 指针捕获 |
| 截图里出现遮罩 | 先抓屏，再弹框选层 |
| 悬浮窗抢焦点/遮蔽主窗口 | `showInactive()`，主窗口保留，关闭=隐藏 |
| 对话里拼 `innerHTML` | 只用 `textContent` / `createTextNode` |

**唯一有意的硬编码色区**：`capture.css`（覆盖任意用户内容，暗色玻璃 + 品牌蓝必须在所有主题下可读）与截图缩略图移除钮（压在任意图片上的控件）。除此之外不要新增硬编码颜色。

---

## 12. 变更流程与自检

1. 先确认改动属于哪个表面（`bar` / `console` / `bubble` / `capture`）以及是否跨主题/语言；
2. 颜色变更 → 改 `lib/themes.js` → `node tools/gen-theme-css.js` → `node tools/gen-theme-css.js --check`；新主题还要同步 `THEME_IDS`、`main.js` 校验与 `lib/i18n.js` 词条；
3. 文案变更 → 同时补 `lib/i18n.js` 的 zh 与 en 词条，保持 `{name}` 占位符；
4. 动效/状态变更 → 检查 `prefers-reduced-motion`、`:disabled`、`aria-*` 与 §2 的契约；
5. 跑相关验证脚本（仓库 `tools/` 下）：`node tools/verify.js`、`verify-theme.js`、`verify-matrix.js`、`verify-i18n-live.js`、`verify-quick-ask.js`、`verify-screenshot.js`、`verify-superagent.js`、`verify-overlay-drag.js`，以及 `node tools/gen-theme-css.js --check`；
6. 人工核对：浅色/深色两主题、bar↔console↔bubble 三种形态、中文/英文两种语言、800px/1320px 两种窗口宽度、日志滚动与编辑态。

---

## 13. 出处（取证文件）

- `renderer/control.css`（1362 行）、`renderer/control.html`（359 行）、`renderer/control.js`（1059 行）：控制台与悬浮条。
- `renderer/bubble.css`、`renderer/bubble.html`、`renderer/bubble.js`：便携悬浮窗。
- `renderer/capture.css`、`renderer/capture.html`、`renderer/capture.js`、`lib/screenshot.js`：框选层。
- `renderer/theme-tokens.css`（生成物）、`renderer/theme-boot.js`、`lib/themes.js`、`tools/gen-theme-css.js`：主题与令牌。
- `renderer/i18n.js`、`lib/i18n.js`：双语文案。
- `main.js`、`lib/surface.js`、`plugins/dsh-theme-pack/`：窗口形态、主题/语言跨平面同步。
- `README.zh.md` §2.1–2.5、§3.1、§6 与 `docs/widget-coupling-audit.md`：产品行为与设计约束。
- Git 提交 `c96f15c feat(ui): rebuild every client surface on the DSH design language`：整套设计语言的来源提交。

> 本文是冻结规范。若将来必须调整视觉语言，请**先更新本文**，再改代码，并在提交说明中引用本文的对应章节。
