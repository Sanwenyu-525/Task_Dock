# 组件库验收证据（2026-11-30）

## 截图口径

截图由 `cl-preview.html` + `src/components/component-library/previewHarness.tsx` 在 Vite 浏览器渲染中生成，
视口尺寸分别设置为 1280×900、1440×900、1920×900；**不是 Tauri 原生窗口截图**。
使用同一份 `ComponentLibraryPanel`、生产组件模块、全局 CSS、Design Token 与主题切换，
仅把 Tauri 只读索引 IPC 桩为空数组，不启动或执行任何用户项目。

| 文件 | 内容 |
|---|---|
| `main-1280-light.png` / `main-1280-dark.png` | 1280 宽、Select 交互详情，明/暗主题 |
| `main-1440-light.png` / `main-1440-dark.png` | 1440 宽、Select 交互详情，明/暗主题 |
| `main-1920-light.png` / `main-1920-dark.png` | 1920 宽、Select 交互详情，明/暗主题 |
| `select-menu-1440-light.png` | Select 展开真实 Listbox 的状态 |
| `dialog-1440-light.png` | 真实 Dialog、遮罩与底部操作 |
| `popover-1280-light.png` | 1280 窄窗口下真实 Popover 定位与边界 |
| `full-preview-1440-light.png` / `full-preview-1440-dark.png` | 独立完整预览模式，明/暗主题 |
| `interaction-matrix.json` | 从实际页面采集的 25 组件、109 场景覆盖矩阵 |
| `scenario-smoke.json` | 109 个场景逐一渲染的浏览器烟测结果 |

原生 Tauri 窗口截图、Release 构建与真实第三方 Storybook 实例仍属于未验证项，详见验收报告。
