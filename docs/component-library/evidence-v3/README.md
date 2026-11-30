# V3 验收证据索引

本目录是 2026-11-30 V3 组件资产工作台的证据集合，不覆盖 V2 `evidence/` 与 `09-本轮验收报告.md` 的历史结果。

| 文件 | 说明 |
|---|---|
| `browse-grid-1440-light.png` | 1440 网格浏览（679 资产、真实卡片预览） |
| `browse-grid-1920-light.png` | 1920 网格浏览 |
| `browse-grid-1024-light.png` | 1024 网格浏览，目录 + 详情双栏 |
| `browse-list-1440-light.png` | 1440 列表浏览 |
| `browse-tree-1440-light.png` | 1440 树形目录 |
| `browse-narrow-760-light.png` | 760 窄窗目录，筛选折叠 |
| `focus-select-1440-light.png` / `focus-select-1440-dark.png` | 专注模式明/暗主题 |
| `focus-select-1920-light.png` | 1920 专注模式 |
| `focus-select-1280-light.png` / `focus-select-760-light.png` | 1280 / 760 专注模式 |
| `theme-isolation-1440-light-root-dark-preview.png` | 应用根保持明亮、预览实例暗色 |
| `theme-isolation.json` | 主题隔离计算样式断言（宿主/Trigger/Portal） |
| `full-preview-1440-light.png` / `full-preview-1440-dark.png` | 完整预览、Playground、焦点与 Escape |
| `full-preview-760-light.png` | 窄窗完整预览 |
| `business-filelist-1440-light.png` | 受控业务组件 FileList 真实预览 |
| `business-preview.json` | FileList 8 行渲染、点击选择、无副作用与无错误边界断言 |
| `panel-resized-1440-light.png` | 拖拽目录分隔线后的面板宽度 |
| `style-button-1440-light.png` | Button 样式资产真实 DOM/CSS 变体与尺寸 |
| `viewport-standard-1440-light.png` | 560×720 独立 iframe 视口预览 |
| `scenario-smoke.json` | V3 重新执行的 25 公共组件 109 场景回归（109/109） |
| `coverage.json` / `coverage.md` | 670 React 资产、9 样式资产、361 Token、模块矩阵与样本审计 |
| `performance.json` | 真实 679 资产与合成 3000 资产的目录性能 |

原始日志在仓库根 `.cl-*.log`；截图脚本为 `scripts/cl-preview-screenshots.mjs`、主题断言 `scripts/cl-v3-theme-check.mjs`、业务预览断言 `scripts/cl-v3-business-check.mjs`、性能 `scripts/cl-v3-performance.mjs`。
