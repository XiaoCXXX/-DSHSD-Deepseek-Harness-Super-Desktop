# DSH 客户端 — 开发约定

客户端界面的视觉设计由 Gemini 完成，原模型已不可访问。风格已逆向整理并冻结在 [docs/GUI_DESIGN_LANGUAGE.md](../docs/GUI_DESIGN_LANGUAGE.md)。

在对本仓库做任何 UI / CSS / HTML / 主题 / 图标 / 文案 / 动效改动前，**先完整阅读该文档**。关键不可变规则：颜色只走 `--c-*` 令牌、不手改 `renderer/theme-tokens.css`、保留 `superellipse(1.5)` 与 0.5px 发丝线、保持 Bento 双栏与 380px 面板/380×540 悬浮窗、文案中英双语、图标内联 SVG、用户内容用文本节点。
