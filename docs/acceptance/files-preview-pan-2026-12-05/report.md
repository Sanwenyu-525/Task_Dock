# 预览拖拽平移 · 实施与验收记录（2026-12-05）

- 范围：文件工作区预览（右侧检查器 + 快速预览弹窗共用同一渲染链）
- 结论：**图片拖拽平移已实现并通过 A 通道**；PDF 拖拽平移、PDF 放大后左侧可达的居中修复、
  抓手光标 CSS、需求台账/架构文档回写，均因共享文件正被并发任务改写而按计划**延后**（见 §5）。
- 基线：`main@155ea46`；图片改动为本次新增，未带入他人改动。
- 状态：图片 **A 通道通过**；C 通道（真实 WebView2）`ENVIRONMENT BLOCKED`；PDF/文档 `PENDING`。

## 1. 现象与根因

用户在检查器里把图片放大到 125% 后，横向滚动条已经出现，但按住图片左键拖动没有任何反应。

根因不是缩放或滚动失效，而是渲染器**根本没有指针拖拽手势**：

- `FileImagePreview.tsx` 的 `.fw-preview-image-viewport` 只有 `overflow: auto`，`<img>` 上只有
  `onError` / `onDoubleClick`，没有任何 pointer 处理；
- `FilePdfPreview.tsx` 的 `.fw-preview-pdf-scroll` 同样只有 `overflow: auto`。

因此「看到其他部分」只能拖滚动条，与用户的鼠标直觉不符。

## 2. 本次改动（已交付）

| 文件 | 内容 |
|---|---|
| `src/hooks/usePointerPanScroll.ts`（新增 132 行） | 通用「按住拖动 = 平移」手势：只认主键鼠标/笔（触摸交还系统）、起手先判溢出、4px 阈值内算点击、按增量写 `scrollLeft/scrollTop`、`pointerup/cancel/lostcapture` 收尾；不挂 window 监听、无 effect |
| `src/components/files/preview/FileImagePreview.tsx`（+18 / −2） | 五个手势属性挂到滚动容器；`onDoubleClick` 由 `img` 迁到容器并用 `movedRef` 守卫（指针捕获会把 click 的 target 重定向到捕获元素，仓库内已有真机回归记录） |
| `src/hooks/usePointerPanScroll.test.tsx`（新增 186 行） | 5 例：位移滚动与收尾、不溢出/右键/触摸/非主指针不接管、阈值与 `movedRef`、cancel/lostcapture、缩放回填后按增量继续 |
| `src/components/files/preview/FileImagePreview.test.tsx`（新增 131 行） | 3 例：放大后拖动改变滚动位置、未拖拽双击仍切回适应、拖拽后的双击不再切换 |

设计取舍：不做 transform 视口、不改缩放锚点、不动 Blob/PDF 生命周期、不改 `FilePreviewContent`
的 Props/key，因此检查器与弹窗同时生效且没有第二套预览系统。

## 3. 影响面复核

| 路径 | 结论 |
|---|---|
| 图片双击「适应窗口」 | 不拖拽时行为不变；拖拽后不再误触发（新增用例） |
| 文本 / Markdown / CSV / JSON | 未加手势，选区、复制、行号高亮不受影响 |
| Ctrl/⌘ + 滚轮缩放 | 未改 `useCtrlWheelZoom` 与锚点回填；平移用增量，可叠加外部滚动 |
| PDF 页码/翻页/渲染取消 | 未改；但 PDF 手势本轮未接线（见 §5） |
| 面板宽度拖拽 / 窗格分隔条 | 起手元素不同，互不共享状态 |
| 媒体 token / 页面挂起释放 | 无 window 监听、无 effect；卸载即无残留 |
| 触摸屏 / 右键 / 中键 | 分别交还系统滚动、忽略 |
| 组件库 / 漫剧 / 知识库 | 仅本组件行为变化，`preview.css` 本次未改 |

## 4. 验证

### A 通道（已通过）

- `src/hooks/usePointerPanScroll.test.tsx`：5 passed
- `src/components/files/preview/FileImagePreview.test.tsx`：3 passed
- 预览回归（`QuickPreviewDialog.preview` / `mediaLifecycle` / `FilesWorkspacePanel.previewPane` 等 5 文件）：80 passed，日志见
  `tmp/acceptance/files-workspace/preview-pan-20261205/vitest-pan.log`
- `npm run typecheck`：**未通过**，但 4 条错误全部位于并发任务正在改写的文件
  （`FilesWorkspacePanel.previewPane.test.tsx`、`GitRiskPanel.tsx`），无一条来自本次文件；
  日志 `typecheck.log`。错误集合随并发任务写入而变化，属外部阻断，不冒充通过。
- `npm run styles:guard:all`：存量字面值报告与本次无关（预览相关零命中）。
- `npm run size:guard`：本次文件均在 500 行内；`preview.css` 本次未改，无净增长。

### C 通道：`ENVIRONMENT BLOCKED`

共享工作区里另一任务正在运行 `tauri dev`（PID 77984，exe 构建于 18:47）并占用 Vite
`::1:1420`（PID 70660）；`src-tauri/target/debug/task-dock.exe` 被该实例锁定，且其 WebView 正被
对方验收驱动。按 AGENTS §3 不结束、不接管他人进程，因此**本轮未启动自己的真实 WebView2 实例**，
未用 Release 旧包替代。需要复验的步骤见 §5.3。

## 5. 延后项（共享文件被并发改写）

以下文件的未提交改动属于另一任务（改写到本轮实施期间），混提交会代交他人改动，
因此按计划只记录、不改动、不提交：

| 文件 | 18:40–19:00 的并发改动 | 本轮待合入内容 |
|---|---|---|
| `src/components/files/preview/preview.css` | 文本检查器工具栏 portal 到 Tab 行的整套重排 | 4 行抓手光标：`[data-fit="false"] { cursor: grab }`、`[data-panning="true"] { cursor: grabbing }`（PDF 两条同理） |
| `src/components/files/preview/FilePdfPreview.tsx` | 页码唯一入口、PageUp/PageDown、翻页回零、代际、工具条重构 | 引入 hook + 滚动容器 5 个手势属性 + `data-pannable` |
| `src/components/files/files.css` | 舞台/轨道/工具条/检查器大改（+322 行） | `.fw-preview-pdf-scroll` 改 `flex-start`、`.fw-preview-pdf-canvas` 加 `margin: 0 auto`（修「放大后左侧不可达」）、PDF 两条光标规则 |
| `docs/features/files-workspace.md`、`docs/architecture/files-workspace.md`、`docs/acceptance/files-workspace.md` | 同一任务的 §14.15 灯箱化文档与台账 | 拖拽平移行为条、§14.2 组件表新增 `usePointerPanScroll`、新 §14.16 手势归属；验收矩阵登记本轮 |

### 5.1 PDF 放大后左侧不可达（独立缺陷，未修）

`files.css` 中 `.fw-preview-pdf-scroll` 目前是 `display:flex; justify-content:center`。画布宽于容器时，
左溢出位于负坐标，`scrollLeft` 最小为 0，左侧内容永久不可达。修复方式在 §5 表格内已写明，
等该文件归还可一并落地；本轮不新增覆盖规则，避免同一选择器两处定义。

### 5.2 抓手光标

核心手势已可用；光标提示随 `preview.css` 一起延后（规则只有 4 行，不宜为它单开 CSS 文件：
样式治理禁止为单个小组件单开 CSS）。`data-panning` 属性已由 hook 写入并由单测断言，接 CSS 即生效。

### 5.3 后续（文件归零后一次做完）

1. 在 `FilePdfPreview` 接线并修 PDF 居中；2. 补 4 条光标规则；3. 回写台账/架构/验收矩阵；
4. Dev 原生复验（隔离数据目录、自建实例、不杀他人进程）：
   - 大图放大到 150% 后按住拖动 (−120, −80)，断言 `scrollLeft/scrollTop` 变化约 120/80；
   - 松手后双击切回适应，拖后双击不切换；
   - 多页 PDF 150% 拖动可平移；`scrollLeft=0` 时 `canvas.getBoundingClientRect().left >= scrollRect.left`（左侧可达）；
   - 回归：文本拖动仍是选区、CSV 横向滚动、HUD 按钮、Ctrl+滚轮锚点、面板拖宽、弹窗开关与面板挂起。

## 6. 回退

撤销 `FileImagePreview.tsx` 的 20 行改动、删除 `usePointerPanScroll.ts` 与两个新测试文件即可；
无数据、配置或 IPC 变更。

## 7. 证据

- 日志：`tmp/acceptance/files-workspace/preview-pan-20261205/vitest-pan.log`、`typecheck.log`
- 提交：随本记录同一提交（精确路径，未 `add .`）
