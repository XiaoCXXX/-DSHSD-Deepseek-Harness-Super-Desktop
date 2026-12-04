# DSH 客户端仓库约定（模型自动读取）

## GUI 设计语言 — 强制

本客户端的控制台/悬浮条/便携悬浮窗/框选层的视觉设计由 Gemini 完成，原模型已不可访问。视觉规范已冻结在 **[docs/GUI_DESIGN_LANGUAGE.md](docs/GUI_DESIGN_LANGUAGE.md)**。

**任何涉及 UI / CSS / HTML / 主题 / 图标 / 文案 / 动效 / 组件布局的任务，必须先完整读取该文件，再动手写代码。** 只改逻辑且不碰界面的任务可略读。

最低限度必须遵守（详情与原因见文档）：

1. 颜色一律走 `--c-*` 令牌；`renderer/theme-tokens.css` 是生成物，禁止手改，改色请在 `lib/themes.js` 中修改后运行 `node tools/gen-theme-css.js`。
2. 保留全局 `corner-shape: superellipse(1.5)` + 圆形的 `corner-shape: round`、0.5px 发丝线、5px 细滚动条、12.5px/1.5 系统字体、`tabular-nums` 数字。
3. 控制台是 `1.08fr / .92fr` 双栏 Bento + 全宽日志；悬浮条面板宽 380px；悬浮窗 380×540；不要改这些尺寸或栅格。
4. 主题预涂链路（URL query → `theme-boot.js` → `:root`/`body` 双写 → 主进程窗口背景色）不可拆；原生 `<select>` 的 hover 必须是不透明 `--c-btn-hover`，否则 Windows Chromium 会变纯白。
5. 动效只用 `.12–.3s` + 既定 easing，尊重 `prefers-reduced-motion`；不得全局常驻 transition。
6. 文案必须同时补 `lib/i18n.js` 的 zh 与 en；中文短句陈述、省略号 `…`、间隔号 `·`，无感叹号；错误给下一步。
7. 图标只用内联 SVG + `currentColor`；用户内容只用文本节点渲染，禁止 `innerHTML` 拼接。
8. 改完跑 `node tools/gen-theme-css.js --check` 与 `tools/verify*.js` 相关验证，并检查浅色/深色、中/英、bar/console/bubble 三种形态。

参考来源：Git 提交 `c96f15c feat(ui): rebuild every client surface on the DSH design language`。
