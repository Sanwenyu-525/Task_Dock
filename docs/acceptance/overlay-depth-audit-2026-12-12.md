# 弹层层级抽查 · 2026-12-12

基线：`main@35bb1fe` 加当时工作区未提交文件。以下记录改造前的源码路径，不代表改造后实测。按入口、点击处理、父子打开条件、Portal 和焦点/遮罩宿主交叉核对；同文件有多个 Dialog 或名称带 Dialog 不等于同时打开。非全量清单，其他模块只记录、不改造。交互规则见[设计系统 §12.1](../ui-themes/14-enterprise-design-system.md)。

## 组件详情 → AI 提示词

以下路径相对 `src/components/component-library/`：

1. `ComponentLibraryPanel.tsx` → `CatalogWorkbench.tsx` → `useInspectorDrawer.ts`。以工作台**内容宽**为准：≤1080px、有选中资产、详情开启且非专注态时，详情侧栏成为带独立遮罩的 `aside[aria-modal]`，注册 drawer 和 Tab 守卫。宽屏停靠、专注态不是此模态抽屉。
2. `AssetInspector.tsx` → `FocusWorkbench.tsx`（React / 元数据两条入口）→ `AssetActions.tsx`。原实现点击 AI 提示词采样当前预览并生成两种模式 × 三级质量的快照，`preview` 非空时另挂公共 `Dialog`。窄窗出现抽屉与 Dialog 两套宿主；宽屏只有后者是模态，不能一概报成两层。
3. 两组单选切换 `mode` / `quality`，初始通用实现、生产可用。正文与 `copyText` 均读取对应组合；保留复制锁及过期回执隔离。**P1：** 用同一宿主内的详情 / 提示词视图替代新增弹层，返回保留滚动和预览，关闭恢复入口。

## 其他触发链

路径相对 `src/`。P1 表示两个主要任务可同时存在；P2 表示复杂操作或例外策略需评估。此处层数不计背景页面。

| 类型 | 触发链及同时成立的条件 | 结论与建议 |
|---|---|---|
| P1 · 两个大弹窗 | `components/component-library/DesignProposalWorkbench.tsx`：对比 Dialog → `card(version, true)` → 放大仅设置 `enlarged`，未清 `comparison`，两个 Dialog 条件独立。 | 对比中放大应在原框看图，返回保留候选和选定版本；从普通卡片直接放大不属于嵌套。 |
| P1 · 详情再开编辑 | `workbench/creative/development/FailureBugs.tsx`：失败用例关联 Dialog 常开 → 新建 Bug 设置 `creating` → `workbench/creative/development/lifecycle/LifecycleIssueDialog.tsx` 在无 `detail` 时另开。 | 新建与候选检查移至同一容器分步操作或独立编辑页，返回保留筛选；`!detail` 只隐藏新建层，不会关闭首层。 |
| P2 · 抽屉再开复杂操作 | `components/transfer/TransferDrawer.tsx` → `components/transfer/TransferPanel.tsx` 的 drawer 变体 → 发送到文件设置 `previewOpen` → `components/transfer/TransferConfirmDialog.tsx` 的 md Dialog，包含格式、选项、重新预览和确认。 | 抽屉仍在，第二层不是单步确认。宜在抽屉内切换预览或进入完整页面；dock 变体不计为抽屉嵌套。 |
| P2 · 需要区分确认语义 | `workbench/creative/development/TaskExecutionButton.tsx`：交接 Dialog → `setConfirm` → ConfirmDialog，领取、完成、取消均可进入，只有取消交接标为危险。 | 非危险动作优先内联；危险确认单独评估，不把所有二次弹窗都列为必要例外。 |
| 轻量危险确认候选 | `components/files/DuplicateFinderDialog.tsx`：选中重复文件 → `deleteChecked` → `confirmDelete` 非空才开危险 ConfirmDialog，取消只清该请求。 | 两层但第二层仅决策。优先就地确认；若保留须验证焦点在取消、遮罩不关、Escape 仅退确认、原选项仍在。 |
| 同一容器换内容 | `components/context/TaskContextDrawer.tsx`：捕获窗口 → `openCaptureDialog` 设置 `captureOpen`，条件替换原抽屉正文，Escape 先退捕获。 | 一层；可借鉴返回逻辑，不因函数名误报。 |
| 同一 Dialog 换步骤 | `workbench/creative/development/lifecycle/LifecycleIssueDialog.tsx`：`checked` 切换新建与相似项检查的标题、内容和页脚。 | 自身只有一层；注意从其他模态调用时还要算外层。 |
| 互斥宿主 | `components/global-search/GlobalSearchDialog.tsx`：有 `anchorRef` 直接返回 Popover 分支，否则 Portal 渲染全局搜索。 | 两处 dialog 角色不同时存在，不能按标签数判定重复遮罩。 |

## 验收边界

本清单只核对源码，不宣称键盘、滚动锁或视觉验收通过。`components/ui/Dialog.tsx`、`components/ui/overlay.ts` 和 `lib/overlayStack.ts` 是公共入口；自定义抽屉和 Portal 仍需核验实际顶层、可见焦点与背景滚动。复验应从真实资产入口进入，覆盖窄窗及停靠态、切换视图前后可见模态和遮罩数量、双向 Tab、Escape、关闭与返回、六种组合与复制失败重试。命令、退出码与截图另按本轮实测记录。
