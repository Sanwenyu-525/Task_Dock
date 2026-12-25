# 前端架构（FRONTEND ARCHITECTURE）

| 项目 | 内容 |
|---|---|
| 文档状态 | 生效（Phase 1，待评审） |
| 最后更新 | 2026-12-25 |
| 适用范围 | 桌面前端 `src/`（含 workspace/workbench 窗口） |
| 上级 | [目标架构](TARGET_ARCHITECTURE.md) |
| 事实依据 | [当前架构审计](CURRENT_STATE_AUDIT.md) §2.1/§3.1/§4.1 |

---

## 1. 分层职责（前端）

| 层 | 职责 | 禁止 |
|---|---|---|
| Components | 展示与用户交互 | 不执行复杂业务流程、不直接写 SQL、不直连系统 API（窗口行为除外） |
| Hooks | React 生命周期、交互状态、UI 层逻辑 | 不承载跨页面业务编排（那是 service） |
| Services | 用例编排（复杂功能才有） | 不持有 UI 状态 |
| Store | 共享状态、缓存、状态订阅 | 不成为所有业务逻辑的集中地；不直接依赖其他业务 store（用 service 协调） |
| API/Bridge | 类型化 IPC 与通信 | 不散落在组件里直连 `invoke` |
| Domain/models | 纯业务规则与模型 | 不 import React、Tauri |
| Platform | 操作系统与 Tauri 能力适配 | 不被业务层直接 import 内部实现 |

## 2. 按需加载（强制规范，继承现有机制）

- 页面代码**只能**经 `src/lib/featureRegistry.ts` 登记（`load: () => import(...)` 静态字面量），由 `FeatureView` 首次可见时加载。导航/外壳不得静态 import 页面。
- **禁止** `React.lazy`：失败 Promise 会被永久缓存无法重试；用 `featureRuntime` 的 `loadFeature/retryFeature`。
- 页面隐藏必须停自己的轮询/订阅：`useFullViewVisible()`（工作台内认路由）/ `useWorkbenchPageActive()`。只判 `document.hidden` 不够。
- 策略：有草稿/编辑态 → `instance: "keep"`；只读工具页 → `"release"`（筛选会重置）。`preload: "idle"` 只允许 1 个（`page:tasks`），其余最多 `hover`。由 `registry.test.ts` 锁定。
- 量具：`node scripts/on-demand-audit.mjs dist`（modulepreload 闭包 + gzip）。
- 默认页 tasks 静态加载属既有例外，需在 `featureRegistry.ts` 注释中保持显式声明。

## 3. IPC 边界（前端侧）

工作台首页的今日重点、最近任务及历史任务提醒将任务 ID 交给工作台内的导航处理器。它与跨窗口请求共用同一套任务回读、草稿确认和详情定位逻辑。任务已删除时保留原页并提示，其他读取错误保留具体原因。未保存编辑阻止跳转时，入口等待用户决定后的最终结果。历史提醒按关联对象区分同名记录。

- 业务命令优先复用 `src/lib/bridge.ts` 或已有领域桥接。新增调用先按命令名核对[实际出口和收敛路线](IPC_ARCHITECTURE.md)，组件不自行包装原始 `invoke`。
- 前端直连 Tauri API 的**合理例外**（无需封装）：窗口生命周期/几何（`getCurrentWindow`/`cursorPosition`/`currentMonitor`/`PhysicalPosition`）、应用元信息（`getVersion`）、文件 URL（`convertFileSrc`）、拖放 webview（`getCurrentWebview`）。这些是 UI 窗口行为，不强行塞进巨大适配器。
- 统一契约目标：`invokeCommand<TCommand extends keyof CommandContracts>(command, args): Promise<result>`；`subscribeEvent<T>(event, handler): Promise<Unsubscribe>`。详见 [IPC_ARCHITECTURE.md](IPC_ARCHITECTURE.md)。

## 4. 状态管理规范

- **状态与编排**：[全局搜索](../global-search/README.md)由 store 管理输入、作用域、请求代际和一次性定位。`src/services/globalSearchCommands.ts` 负责命令来源和执行，`globalSearchNavigation.ts` 复用 `setTab` 的草稿确认。服务仍依赖已有领域 store，不将它们的状态复制到搜索模块。
- **可见性**：`WorkbenchHome` 在首页激活时读取工作流和暂存统计，隐藏时停止整点计时和后续活动查询，丢弃迟到的统计。Agent 快照由宿主同步，首页仅在可见且缺快照时补读。首页的「今日重点详情」来自任务列表，与用户主动指定的「当前任务详情」分开。
- **待收敛**：文件、暂存、笔记、剪贴板按用例逐步提取编排。规划、行动、Agent 引导和快捷键的跨 store 调用优先利用已有事件和服务。
- **窗口与服务边界**。跨状态库的操作刷新、工作篮装配、微件双窗同步和文件定位放在 `src/services/`。
  基础库不反向导入这些服务。逻辑页签和专注数据归 `lib/contracts`，微件运行状态归 `lib/widgets/desktop.ts`，
  原 store 继续导出相同类型，组件无需跟随迁移。启动时的一次性设置订阅由 `boot/startupConsistencyChecks.ts` 持有。
- **切页事务**。`useUiStore.setTab` 用新请求替换待决请求时，给旧请求一次 `cancelled` 回执，
  防止等待确认的调用方一直挂起。保存中拒绝的新请求不替换旧请求。
  内嵌浏览器仅在切页成功的 `after` 中交付网址，取消或改去其他页面不会遗留待打开请求。
- **错误提示**。`lib/errorReport.ts` 通过 `lib/errorFeedback.ts` 报告可见错误，
  `useUiStore` 为当前窗口绑定唯一的 Toast 队列。主窗口在动态加载 App 前完成绑定。
  重试仍走原上报入口，静默错误和无提示宿主的小窗保留诊断记录。
- 组件卸载后异步任务必须处理；避免重复请求、重复订阅、过期响应覆盖新状态。

## 5. UI 与样式约束

- 复用 `src/components/ui/` 基元与语义 Token，不硬编码颜色/圆角/阴影，不新增平行组件。
  颜色事实源为 `styles-tokens.css` 的 Primitive → Semantic → Component 三层 Token，旧名作别名保留；
  新代码只用 `--color-*` 等语义 Token。实现细节见 [UI 工程规范](../ui-themes/README.md) 中 17–21。
- 使用公共控件的窗口与组件库预览从 `src/windowControlStyles.ts` 引入主题、flat、Token 和控件结构。各窗口入口负责自己的骨架与专用样式。右键菜单和标签提示沿用轻量样式链。完整顺序由 [入口契约测试](../../src/styles-entry-contract.test.ts) 校验。
- `html[data-preset|data-theme|data-material]` 三正交维度；组件 CSS 只引用语义变量。材质用实际生效值 `materialInfo.resolved`。
- 新弹层接入 `src/lib/overlayStack.ts`，一次按键只关一层；图标按钮有 `aria-label`，提示用 `data-tip`。
- 自绘窗口的最小化、最大化或还原和关闭按钮共用 `.window-chrome-controls`。窗口级遮罩出现时，标题栏（工作台顶栏 `.wb-topbar`、主窗 `.dock-window > .titlebar`）与这组窗口控件一起隐藏，不再抬到遮罩上方；关闭遮罩后恢复显示。模态层的关闭由弹窗自身入口承担，Tab 循环由顶层对话框管理，Esc 优先关闭该对话框内部的弹层。工作台关闭仍交给原有的保存及退出流程。覆盖范围包括公共对话框、全局搜索的模态形态、图片灯箱、组件库全屏预览和覆盖整窗的抽屉。行内预览使用自己的 Portal 宿主。工作台的四边/四角缩放手柄在窗口级遮罩出现时保持在遮罩上方可命中（最大化时按设计隐藏），弹窗打开期间仍可拖拽窗口边框调整大小。
- 按 ADR-0033，当前业务入口为工作台。保留的 `TitleBar` 组件也遵循该标题栏隐藏约定，可用 [浏览器回归](../../src/components/ui/Dialog.windowControls.test.tsx) 验证。
- 同一操作栏内，保存、创建或提交表单的按钮排在取消、关闭或放弃本次编辑的按钮之前。按 JSX 顺序布局，让视觉与 Tab 顺序一致。使用 `ConfirmDialog` 确认保存或提交时传 `confirmFirst`，其余确认框沿用默认顺序。
- 不写原生 `<select>` 或裸 `z-index`，不绕过统一组件与弹层栈；控件提示不用 `title`。
- 覆盖深/浅主题、两套视觉预设、DPI、遮挡、焦点/键盘/Escape；长文本截断或换行
  （`-webkit-line-clamp` 必须与 `overflow:hidden` 同声明），尊重 `prefers-reduced-motion`。
  窗口宽度档位、断点边界与 DPI 矩阵按 [响应式规范 §7](../ui-responsive-layout.md#7-验证方式)，960 以下只作相关改动的可选抽查。
- 性能红线：轮询/订阅不重复，窗口隐藏不重复全量刷新，IPC 高频通信合并或节流。
  取消、异常、超时后释放资源并保持状态正确；页面与常驻服务的生命周期分别按 [按需加载规范](../ON_DEMAND_LOADING.md) 处理。
- 修改弹层定位前读 [定位规范](ui/global-popup-positioning-standard.md) 及 [分类审计](ui/global-popup-positioning-audit.md)，
  复用 `Popover` / `PointerMenu`，不在业务页自算边界或用固定偏移补洞；参数限制与必跑测试由定位规范维护。
- 样式改动提交前执行 `npm run styles:guard`，以 HEAD 为基线；新增字面间距/字号/圆角、裸 z-index、
  `.btn` 覆写或 TSX 内联 hex 会阻断，确需新增值先落 Token。

## 6. 大型 UI 组件拆分原则（Phase 4）

以 `ClipboardWorkspace.tsx`(2019)、`AgentPanel.tsx`(2839)、`WorkbenchShell.tsx`(2646) 为重点（`files/FilePane.tsx`、`files/FilesWorkspacePanel.tsx`、`files/files.css` 已完成拆分，见 §6.1）。拆分时每个新文件必须明确：

- 组件负责什么、Hook 负责什么、Service 负责什么、Store 负责什么；
- 数据从哪里来、状态由谁拥有、组件卸载时释放什么；
- 不得把业务逻辑简单搬进更多 Hook 形成新职责混乱（这是"换一种方式的混乱"，不是重构）。

### 6.1 文件工作区簇拆分结果（2026-12-13）

文件工作区是前端最大的一簇，三个巨型文件按职责拆开，行为与公开契约不变：

| 原文件 | 原行数 | 现主文件 | 新模块目录 | 模块数 |
|---|---:|---:|---|---:|
| `src/components/files/FilePane.tsx` | 4221 | 1326 | `files/pane/` | 37 |
| `src/components/files/FilesWorkspacePanel.tsx` | 3896 | 980 | `files/panel/` | 22 |
| `src/components/files/files.css` | 5396 | 27（仅 `@import`） | `files/css/` | 22 |

- **状态所有权**：目录读取、分页续读、选择、拖放、键盘焦点、剪贴板导出等状态仍由主组件的同一份 state 持有；抽出的 `usePane*` / `usePanel*` Hook 以 `deps` 对象整包接收，内部只解构实际使用的字段，不新建第二份事实源。
- **展示层**：`PaneContentBody` 串起「提示条 → 分页失败条 → 目录错误/加载/空态/FileList → 内嵌检查器」；`PaneDialogs`、`PanelDialogs`、`PanelOverlays` 只负责把主组件 state 映射到具体对话框/浮层，类型用 `React.ComponentProps<typeof Xxx>` 与主组件对齐，避免双份 props 声明漂移。
- **公开契约**：主文件继续 re-export 测试与外部依赖的具名导出——`SplitWithDivider`、`openFilesWorkspacePath`、`getFilesWorkspaceContext`、`FwCutBanner`、`FwDragGhost`、`drawerCenterOverride`、`resolveDrawerAnchor`、`watchAnchorResize`、`fitPreviewPaneWidth`、`previewPaneMaxWidth`；调用方无需改 import。
- **样式**：`files.css` 只做 `@import`，22 个域文件最大 472 行；读取该文件做断言的测试改走 `src/test/readCssSource.ts`（递归展开 `@import`）与 `src/test/filesCssSource.ts`。
| `ui/TooltipLayer.tsx` | 431 | 362 | `tooltipReading.ts`(92) |
| `history/HistoryPanel.tsx` | 729 | 667 | `historyRows.ts`(82) |

- **验证口径**：`tsc --noEmit` 通过；`FilePane` 22 套 277 例、`FilesWorkspacePanel` 11 套 214 例定向测试通过；`npx vite build` 通过；`npm run styles:guard:all` 无新增字面值；隔离桌面回归覆盖 960/1280/1600 × 明暗 6 组合与更多菜单、布局抽屉、来源切换，`consoleErrors` 为空。

### 6.2 文件工作区簇续治结果（2026-12-14）

同一簇继续按「一个文件一类职责」往下切，行为与公开契约不变：

| 原文件 | 原行数 | 现主文件 | 拆出模块 |
|---|---:|---:|---|
| `files/FileList.tsx` | 1619 | 366 | 首轮：`listMetrics.ts`(133)、`listScrollCache.ts`(121)、`listRows.tsx`(244)、`listFrame.ts`(13)、`listHeaderResize.ts`(280)；续拆：`listMarquee.ts`(376)、`listScrollRestore.ts`(205)、`listVirtualRows.tsx`(169)、`listGridColumns.ts`(47)、`savedDropReveal.ts`(70)；表头续拆：`ListHeader.tsx`(96) |
| `files/RecycleWorkspaceView.tsx` | 1410 | 505 | 首轮：`recycleMeta.ts`(100)、`RecycleFreeMenu`(64)、`RecycleStatsBar`(75)、`RecycleToolbar`(165)、`RecycleJobStatus`(75)、`RecycleListBody`(116)、`RecycleDetailPanel`(85)、`RecycleDialogs`(218)、`RecycleSyncSummaryBar`(33)；续拆：`recycleJob.ts`(223)、`recyclePages.ts`(222)、`recycleSelection.ts`(147)、`recycleCopy.ts`(104) |
| `files/preview/codeHighlight.ts` | 1062 | 75 | `codeHighlightTypes`(71)、`…Lang`(119)、`…Scan`(107)、`…Grammar`(167)、`…Code`(118)、`…Structured`(285)、`…KeyValue`(106)、`…Markdown`(96) |
| `files/preview/markdownParse.ts` | 761 | 109 | `markdownTypes.ts`(70)、`markdownLines.ts`(21)、`markdownInline.ts`(271)、`markdownBlocks.ts`(339) |
| `files/preview/FileTextPreview.tsx` | 645 | 365 | `TextPreviewToolbar`(211)、`TextPreviewSearchBlock`(82)、`TextPreviewMetaChips`(82)、`TextPreviewNotices`(52)、`TextPreviewBody`(96)、`useTextPreviewFontZoom`(63) |
| `files/FilePreviewPane.tsx` | 735 | 304 | `preview/previewStatCache.ts`(44)、`preview/previewAttributes.ts`(24)、`preview/usePreviewPaneWidth.ts`(99)、`preview/PreviewPaneBody.tsx`(260)、`preview/previewPaneIds.ts`(7)、`preview/PreviewPaneHeader.tsx`(111)、`preview/PreviewPaneActions.tsx`(73) |
| `files/FolderCompareDialog.tsx` | 600 | 362 | `folderCompareTypes.ts`(53)、`useFolderCompareScan.ts`(191)、`FolderCompareTargets`(59)、`FolderCompareTable`(72)、`FolderCompareSummary`(52)、`FolderCompareConfirm`(49) |
| `files/QuickPreviewDialog.tsx` | 595 | 392 | `quickPreviewEntries.ts`(60)、`quickPreviewRevision.ts`(136)、`preview/QuickPreviewHeader`(44)、`preview/QuickPreviewFooter`(92)、`preview/QuickPreviewStaleBar`(30) |
| `files/OperationQueueBar.tsx` | 516 | 296 | `operationQueueTones.ts`(47)、`OperationQueueJobList`(180)、`OperationQueueLocalList`(58) |
| `files/preview/FilePdfPreview.tsx` | 464 | 370 | `preview/PdfPreviewToolbar`(145) |
| `files/OpenFolderLocations.tsx` | 451 | 240 | `openFolderLocationText.ts`(69)、`useLocationQuery.ts`(47)、`DirRow`(68)、`LocationSection`(60) |
| `files/BatchRenameDialog.tsx` | 404 | 256 | `BatchRenameFields`(90)、`BatchRenameResult`(59)、`BatchRenamePreviewTable`(57) |
| `files/pane/PaneToolbar.tsx` | 422 | 278 | `PaneDensityMenu`(65)、`PaneSortMenu`(47)、`PaneNarrowMenu`(68)、`PaneMoreMenu`(82) |

- **状态所有权**：扫描序号、在途 `AbortController`、条目与统计集中在 `useFolderCompareScan`；面板宽度草稿与拖拽会话集中在 `usePreviewPaneWidth`；预览面板自身不再持第二份事实源。回收站进一步按状态边界分三层：`useRecycleJob` 独占作业生命周期（终态不可回退、已受理取消不可撤销、同 ID 进度不回退、NotFound 连续两次才判失去跟踪），`useRecyclePages` 独占分页缓存与查询（6 页窗口 + `visiblePageStart`），`useRecycleSelection` 独占选择集（`selectedIds` 唯一事实源、元数据快照、跨页 Shift 区间）；`deriveRecycleCopy` 只做状态到文案的纯映射。`BatchRenameFields` 的 `onChange` 只回补丁、`BatchRenameResult` 只按回执派生「未处理」、四个 `Pane*Menu` 各自读取 store 写 `patchTab`，父层不再透传菜单回调。
- **公开契约**：`CompareTarget` / `CompareRequest` 等对外类型仍从 `FolderCompareDialog` 再导出；`PreviewRequest` / `PreviewRequestDetail` 仍从 `QuickPreviewDialog` 再导出，`createPreviewTokenTracker` 仍具名导出；`DirRow` 仍从 `OpenFolderLocations` 再导出；`__resetPreviewStatCacheForTests`、`previewPaneMaxWidth`、`gridLayout`、`__scrollCacheForTest`、`syncDoneMessage`、`highlightSource`、`parseMarkdown`、`OperationQueueBarProps` 等具名导出全部保留，引用方 import 路径不变。
- **样式**：`files.css` 已分域；`preview.css`（1155 行）做过 8 域拆分并以 199 条规则、341 例证明等价，但 `styles:guard:all` 判其新增字面值（Token 表缺 1/2/3px，Token 化必然改像素），已回退，本簇样式暂不再切。
- **验证口径**：`tsc --noEmit` 通过；`src/components/files` + `src/lib/filesWorkspace` 全量 134 套 2035 例，除 1 例既存 `.fw-list-head` CSS 契约失败外全通过；每刀 `npm run size:guard:staged` 有效违规 0；隔离桌面回归（960/1280/1600 × 明暗 6 组合）`status=PASS`、`consoleErrors=0`。

### 6.3 功能目录数据层拆分（2026-12-14）

`src/lib/featureCatalog.ts`(2522) 的问题不是 UI 太胖，而是「类型声明 + 62 条功能登记数据 + 查询函数」挤在同一文件：改一个字段要跨过两千多行表才能确认口径。按数据分区切开，行为与导出名零变化。

| 文件 | 行数 | 职责 |
|---|---:|---|
| `lib/featureCatalog.ts` | 91 | 对外唯一入口：`export *` 转发元数据，按固定顺序拼装九个分区数组，保留三个查询函数 |
| `lib/featureCatalogMeta.ts` | 124 | 类型（`FeatureStatus` / `FeaturePriority` / `FeatureVerification` / `FeatureCategory` / `FeatureEntry`）+ `CATEGORY_META` / `CATEGORY_ORDER` / `STATUS_META` + `CORE_FEATURE_IDS` / `CORE_FEATURE_COUNT` |
| `lib/featureCatalogCore.ts` | 392 | 核心效率功能（P0） |
| `lib/featureCatalogWorkbench.ts` | 184 | 工作台本体：统一工作台、外壳、规划中心、能力中心 |
| `lib/featureCatalogProjects.ts` | 321 | 项目与专业创作：项目工作台、文件工作区、小说 / 游戏 / AI 漫剧 |
| `lib/featureCatalogWorkflow.ts` | 265 | `category="workflow"`：主题、导航定制、文件架、一键流程、通知汇总、专注、全局搜索 |
| `lib/featureCatalogAgent.ts` | 360 | Agent 扩展 |
| `lib/featureCatalogTask.ts` | 266 | 任务与交互增强 |
| `lib/featureCatalogEco.ts` | 120 | 长期生态 |
| `lib/featureCatalogDevice.ts` | 400 | 设备、系统与数据 |

- **只搬数据**：条目逐行原样迁移，`verify-111.mjs` 用 `git show HEAD:` 取旧数组体与新拼接结果逐行比对——2340 行数据零差异、62 个 id 顺序不变。
- **契约不变**：`FEATURE_CATALOG` 仍从 `lib/featureCatalog` 导入，`CATEGORY_META`、`CORE_FEATURE_IDS`、`featureCatalogSummary`、`getFeatureById`、`type FeatureStatus`、`type FeatureEntry` 等历史导出名靠 `export *` + 本地定义原样保留，9 处引用方无需改 import。
- **拆分顺序即语义**：主文件里九个 `...FEATURES_*` 的先后就是规划页展示顺序，改 import 顺序等于改页面顺序，注释已写明。
- **验证口径**：`tsc --noEmit` 全仓 0 错误；`featureCatalog` / `featureRoadmapContract` / `FeatureRoadmapPanel` / `help registry-contract` / `PlanningLite` 共 5 套 80 例通过；`size:guard:staged` 有效违规 0（11 个文件全部 ≤400 行）。顺带记录：`capsuleNavigationContract.test.tsx`「全部隐藏…不死锁」1 例在本次改动前即失败，该文件不引用目录数据（`PlanningLite` 已被 mock），实现侧 `CapsuleRail` / `DockFormToggle` / `useEdgeSnap` 均为 HEAD 干净状态，与本刀无关。

### 6.4 暂存架工作区拆分（进行中，2026-12-14）

`src/components/shelf/ShelfWorkspace.tsx`(4607) 是三张测试网最密的巨型文件（`ShelfWorkspace.test` / `.interaction` / `.drop` 共 4697 行），因此按「叶子先生后干」推进：先把与 React 无关的纯函数、常量、偏好、可独立挂载的组件切走，再动状态集中的逻辑簇。

| 模块 | 行数 | 职责 |
|---|---:|---|
| `shelfWorkspaceText.ts` | 107 | 来源标签、可移动/可复制判定、批量复制文案、失败码字典、受保护原因 |
| `shelfWorkspacePrefs.ts` | 77 | 视图模式 / 网格尺寸 / 文件排序 / 分区折叠的 localStorage 读写 |
| `shelfWorkspaceConstants.ts` | 9 | 未分组 board id、默认分组 id、路由快照上限 |
| `shelfItemMetrics.ts` | 25 | 分区 id 转 aria 片段、灯箱序列筛选、文件夹「N 项」计数 |
| `ShelfSectionHead.tsx` | 26 | 分区头（文件夹区与文件区共用） |
| `ShelfDropFeedback.tsx` | 154 | 拖放唯一目标徽标 + 保存回执的行高亮、滚动与过期追踪（只吃 props） |
| `CleanupPanel.tsx` | 137 | 空间占用与清理设置面板（自己读写设置，失败回滚） |
| `ShelfSelectionBar.tsx` | 205 | 多选操作栏：全选、批量关联/标签/查重、批量文件操作菜单、删除与取消选择 |
| `ShelfAddRows.tsx` | 132 | 链接行、文本行、剪贴板挑选器（全受控，不校验不写 store） |
| `ShelfListBoard.tsx` | 399 | 列表/网格看板：固定文件夹区、分区看板、文件区、三类空态、加载态、框选矩形（33 个显式 props，只展示 + 转发事件） |
| `shelfItemMenu.ts` | 200 | 条目「⋯」菜单的纯构造：按条目类型与能力决定入口 |
| `shelfSelection.ts` | 102 | 选择集纯计算：ID → 已加载条目、按能力切四类子集、右键作用域、Shift 连选区间 |
| `useShelfKeyboardNav.ts` | 213 | 键盘与焦点导航：焦点滚动、Shift 连选、全选可见、方向键/空格/回车/Delete/Esc/Ctrl+A/Ctrl+C |
**OS 拖入路由（2026-12-14，第六刀之后）**：原 ShelfWorkspace 第 852–1701 行（850 行）整块搬到 shelf/ 下的四个 hook，主文件按 31 项入参接入，拖入行为与对外契约完全不变（820 个非空行逐行核对、38 个顶层声明各一次）：

| 模块 | 行数 | 职责 |
| --- | --- | --- |
| `useShelfDropRouting.ts` | 353 | 镜像 ref（`copyOnAdd`/`targetsOpen`/`groups`/`filter`/`showGroupBoard`）、路由快照 Map、`dropSession`、`dropEnabled`/`dropCueTarget`、待回收预览 |
| `useShelfDropDelivery.ts` | 290 | 14 个投递动作：文件夹/目标卡片/暂存架三种去向 × 路径/操作/图片 URL/文件 URL 四种载荷 |
| `useShelfDropTargets.ts` | 286 | 目标卡片与分区悬停命中、垃圾桶矩形与命中、外部拖入落点解析与合法性判定 |
| `useShelfDropSession.ts` | 396 | `routeDropPayload`（拖入事件 → 语义动作）与全局拖入消费者的注册/注销 |
第十刀（2026-12-14 21:43）继续把「选中什么、能做什么、删到哪去」从主文件挪出：

| 模块 | 行数 | 职责 |
| --- | --- | --- |
| `useShelfSelectionActions.tsx` | 246 | 选区还原（含看板分区页）、四类子集（归组/投递/移动/复制）、删除确认（受保护条目显式放行）、条目右键与空白右键、添加菜单动作映射 |
| `useShelfRecycleActions.ts` | 127 | 点垃圾桶、执行进回收站、撤销软删除（恢复后同步失败挂「重试同步」）、复制灯箱图片文件 |
| `useShelfWorkspaceActions.tsx` | 341 | 右键动作清单（10 项，按已加载条目逐项判定可用性）、批量投递到最近目标（只投引用模式原文件，跳过数要说出来）、拖出后存在性复核、清理链 dry-run → 二次确认 → 真实清理 |
| `useShelfLocalState.ts` | 164 | 本地 UI 状态簇：排序偏好、框选预览、焦点与连选锚点、灯箱、待回收、垃圾桶悬停矩形、右键菜单，以及选择集/条目/拖入目标三个最新值镜像 ref；含偏好持久化、失效清理与清理面板作废 |

两模块只读父层状态、只调 store 动作；错误一律折成一条 toast。主文件 2507 → 2340 行。

拆分约束：四个模块均 ≤400 行，入参用显式接口（`ShelfDropRoutingDeps` 31 项、`ShelfDropSessionDeps` 33 项），返回值用 `ReturnType<typeof ...>` 导出类型，不用 `any`；8 个拖入态仍由主组件持有，作为入参传入，避免渲染漂移。

- 主文件 4607 → 3475 行（六段提交：`e864c6c`、`595f0d7`、`af8e739`、`5719837`、`928bcf5`、`4b1e9c7`）。
- **拆分口径（2026-12-14 起）**：只拆 **1000 行以上**的源文件；400–1000 行的文件不再作为拆分对象，`size:guard` 的 401–500 预警区因此只作为提示、不驱动改动。`src` 下满足该口径的文件共 54 个（`WorkbenchShell.tsx` 3987、`ShelfWorkspace.tsx` 3588、`useEdgeSnap.ts` 3247 领先）。
- **看板的边界**：`ShelfListBoard` 不持任何业务状态——条目渲染委托父层 `renderShelfCard`（卡片样式与 OLE 拖出仍归 `ShelfItemCard` / `useShelfDragOut`），框选指针、键盘导航、右键菜单都把原生事件回给工作区，拖放高亮只读 `internalDrag` / `externalGroupOverId`，写状态的是父层拖放消费者。
- **公开契约**：`canMoveItem` / `canCopyItem` / `copyActionLabel` 仍从 `ShelfWorkspace` 再导出（`ShelfFileOpEligibility.test` 导入路径不变）；`ShelfWorkspace` 默认导出与 `ShelfWorkspaceProps` 未动。
- **状态所有权**：视图/排序/折叠偏好仍由主组件持有一份，模块只提供读写函数；「能做什么」的判定（可移动、可复制、可投递、可归组）在主组件按当前加载的选区算好后，以计数形式交给 `ShelfSelectionBar`，菜单项的显隐不另立第二套判断；看板的分区形态（`ShelfBoardSection`）仍由主组件的 `groupSections` 算出，看板不重新分页。
- **验证口径**：`tsc --noEmit` 无新增错误（仅剩其他会话在途 `apps/browser` 改动引入的 1 条）；`src/components/shelf` 18 套 273 例全通过；每刀 `size:guard:staged` 有效违规 0。
- **未完成**：OS 拖入路由簇（846–1695，约 850 行）、选择语义与删除/回收站确认链（1961–2200 起，约 240 行以上）、条目菜单构造（1790–1960，约 170 行）仍在主文件。这三块共用 `selectedIdsRef`、`setPendingDelete`、`setContextMenu` 与拖放仲裁会话，抽取前需先明确「谁是选择集与在途手势的事实源」，否则只是把耦合搬到 hook 里。

## 7. 测试要求

- 组件测试用 `@testing-library/react`；service/domain 用纯 vitest。
- 按需加载回归：`registry.test.ts` + `on-demand-audit.mjs`。
- 视觉/真机（不替代）：`scripts/serve-preview.mjs` 走查；窗口/通知/剪贴板/DPI/贴边必须原生验收。
### 渲染树抽取预备清单（2026-12-14）

ShelfWorkspace.tsx 现 2097 行，eturn ( 之后是 605 行渲染树，是全文件最后一块大件。逐字扫描这段 JSX 后，**需要注入的组件级名字共 72 个**，按来源可归成 8 组；这决定了抽取顺序：

| 来源 | 名字 |
| --- | --- |
| 本地状态层（已抽） | `marquee` 之外的全部：`lightboxItem`/`navigateLightbox`/`imageItems`、`cleanupBusy`/`cleanupSeq`、`listRef` |
| 选择层（已抽） | `selectedIds`、`handleListKeyDown`、`selectVisibleItems`、`clearSelection` |
| 回收层（已抽） | `onTrashClick`、`confirmRecycle`、`undoTrash`、`copyLightboxImage` |
| 工作区动作层（已抽） | `groupSections` 之外的菜单与清理入口（`runLocate` 等由主组件保留） |
| 拖入路由（已抽） | `internalDrag`、`expandDropGroup`、`expireDropReceipt`、`notifyShelfMutation` |
| store 读值 | `items`/`groups`/`stats`/`filter`/`total`/`loading`/`error`/`mutationSyncError`/`trashItems`/`showGroupBoard`/`shelfStore` |
| store 动作 | `setFilter`/`setDetail`/`updateItem`/`retryShelfSync`/`load`/`loadMore`/`refreshMeta`/`loadDropTargets`/`createGroup`/`removeGroup`/`renameGroup`/`reorderGroups`/`toggleGroupCollapsed`/`updateGroupAppearance`/`pasteCurrentClipboard`/`pasteScreenshot`/`toggleSendTo`/`onSearchInput` |
| 仍在主组件的派生块 | `hasFilters`/`filterCount`/`filteredEmpty`/`clearFilters`/`copySelectedFiles`/`favoriteSelected`/`moveSelectedToGroup`/`renderShelfCard`/`closeFolderBrowser`/`relocateBrowsingFolder`/`stageFromFolder`/`loadMoreGroup`/`loadMoreNone`/`folderItems`/`fileItems`/`focusedItem`/`detailItem`/`detailHost`/`deletionBusy`/`capsuleMode`/`fullViewVisible` |

因此渲染树不能直接整段搬：**先抽「派生块」**（上表最后一行，约 200 行，含 `renderShelfCard` 与文件夹浏览器三个入口），把这 21 个名字收敛进一个 hook；之后视图组件的 props 才能压成「7 个 hook 返回值包 + 十余个原始值」的形态，而不是 72 个平铺 props。若跳过这一步直接搬 JSX，会得到一个 72 props 的巨型组件，等于把耦合从行数换成参数表。