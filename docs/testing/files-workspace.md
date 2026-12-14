# 文件工作区测试矩阵

办公文件预览的回归覆盖检查器和空格打开的快速预览。用真实的 Word 97–2003 二进制文件与 OOXML 文档分别验证版式和正文回退，使用多工作表和多页演示验证内部导航。RTF 样本同时检查中文与段落。切换文件、关闭窗口、受密码保护、数据读取超限和文件损坏均应有独立断言。打包验证须检查 Worker 与 WASM 在离线状态下可加载。[格式与范围](../features/files-workspace.md#fw-preview-001-文件内容预览-p1--partial第一阶段已交付待正式构建原生验收)

本地菜单第一批使用[逐项验收清单](../files-workspace/windows-native-operations/07-本地文件菜单测试与验收清单.md)。公共树的碰撞、斜向悬停、portal、焦点与极窄菜单分别见 `DropdownMenu.cascade`、`DropdownMenu.geometry` 和 `menuPointerIntent` 测试。文件域以 `FilePane.menuSafety` 覆盖命名、来源失效和菜单动作，以 `useMenuTransfer` 覆盖选择器取消、目标导航及预演后的复核。Windows 文件落盘、Explorer 接收文件对象及终端实际 CWD 须独立取证。[本轮实测记录](../acceptance/files-workspace.md#本地文件菜单第一批2026-12-05)

> Windows Phase 1 当前复核（2026-12-04），基线 `main@ec779f3`：见 [独立验收报告](../files-workspace/windows-integration/02-Phase1修复与独立验收报告-20261204.md)。原 2026-12-03 文档并入、编译阻断及旧 Dev 结果为历史证据，不继承为当前结果；Dev 不替代 Release。

- 日期：2026-11-18
- 阶段：Phase 1 开发前基线（**本轮未执行测试**）
- 功能台账：[docs/features/files-workspace.md](../features/files-workspace.md)
- 验收矩阵：[docs/acceptance/files-workspace.md](../acceptance/files-workspace.md)
- 通用测试规范：[docs/TESTING.md](../TESTING.md)、[docs/ACCEPTANCE_ROUTING.md](../ACCEPTANCE_ROUTING.md)

> 本文件只定义「要测什么、怎么测、证据在哪」；测试结果写入
> `tmp/acceptance/files-workspace/<round>/` 并在验收矩阵中更新状态。不得在本文伪造结果。

---

## 1. 原则

1. **先局部后全量**：能单文件 Vitest / 单 crate `cargo check` 就不跑全量；全量构建必须走
   `npm run test` / `npm run build`（直接执行）。
2. **命令可复现**：每条结果必须带工作目录、命令、退出码、时间、日志路径。
3. **不伪造**：未执行写「未执行」；环境阻塞写 `ENVIRONMENT BLOCKED`；证据不足写「证据不足」。
4. **单测不能替代原生**：真实文件系统写入、回收站、拖拽、系统剪贴板、DPI/多显示器必须原生验收。
5. **不新增依赖**：测试优先使用现有 Vitest / jsdom / Rust 单测能力；需要新依赖先申请。

---

## 2. 2026-11-18 基线测试资产（历史盘点）

本节及其缺口只描述基线当日，后续已有预演与其他实现不受旧表限制；2026-12-06 目录大小、卷详情和 ZIP 的资产与结果归属 §37。

### 2.1 前端领域层（`src/lib/filesWorkspace/`）

| 文件 | 覆盖主题 |
|---|---|
| `model.test.ts` | 分割树、容量/深度、交换、预设、归一化 |
| `layoutTransfer.test.ts` | 布局增减时的标签分配、收纳、容量阻止 |
| `persist.test.ts` | 状态归一化、上限、损坏回退、RMW |
| `dirCache.test.ts` | 目录缓存、分页 `nextOffset`、停滞保护、失效 |
| `dirCache.watch.test.ts` | 同目录突发事件首次立即刷新、最后一次合并刷新，取消最后一个订阅时释放定时器 |
| `pathUtils.test.ts` | 路径规范化、父级、面包屑、子路径判断 |
| `interactions.test.ts` | 拖拽效果、落点、文件剪贴板、取消 |
| `transfer.test.ts` | 冲突探测、目标选择、移动后源清理 |
| `volumeCache.test.ts` | 卷键缓存与跨卷决策 |
| `operationQueue.test.ts` | 前端单并发槽、条目状态 |
| `fileJobs.test.ts` | 后端任务订阅、终态、报告聚合 |
| `opReport.test.ts` | 失败分类与原因映射 |
| `batchRename.test.ts` | 前缀/后缀/替换/序列/大小写、非法名、冲突 |
| `folderCompare.test.ts` | 双侧分页、`maxFiles` 预算、完整性 |
| `folderPicker.test.ts` | 选择器结果、路径校验 |
| `workspaceSearch.test.ts` | 递归搜索、上限、完整性、重复候选/哈希 |
| `fileSearchSession.test.ts` | 会话代际、取消/完成/不完整、旧代丢弃 |
| `searchSources.test.ts` | 搜索范围顺序、稳定 ID、大小写不敏感去重、空路径丢弃 |
| `operationProgress.test.ts` | 字节/速度/ETA、无总量回退、格式化 |
| `marqueeSelection.test.ts` | 矩形几何、命中、合并、自动滚动、键盘索引 |
| `operationPreview.test.ts` | 预演阈值、参数透传（本批新增） |

### 2.2 前端组件/Store

| 文件 | 覆盖主题 |
|---|---|
| `src/store/useFilesWorkspaceStore.test.ts` | 打开/导航/选择/关闭/标签 |
| `src/store/useFilesWorkspaceStore.layout.test.ts` | 布局转换、撤销/重做、收纳、持久化 |
| `FilePane.selection.test.tsx` | 焦点/选中、键盘、右键、框选后拖拽 |
| `FilePane.drag.test.tsx` | 标签/文件拖拽命中、编辑模式 |
| `FilePane.browse.test.tsx` | 系统选择器取消/打开 |
| `FilePane.pagingError.test.tsx` | 分页停滞错误 |
| `FilePane.cancel.test.tsx` | 取消路径 |
| `FileList.marquee.test.tsx` | 框选状态机、自动滚动、视觉契约 |
| `FileList.layout.test.tsx` | 列表/网格布局 |
| `FileList.scroll.test.tsx` | 滚动锚点、LRU、标签隔离、重启锚点恢复、节流回调 |
| `WorkspaceFoldersDialog.test.tsx` | 预填/登记/角色/可用性/移除 |
| `DetailsSummary.test.tsx` | 单选/多选摘要、空态、缺字段 |
| `OperationQueueBar.test.tsx` | 字节进度显示 |
| `WorkspaceSearchDialog.test.tsx` | 输入防抖、只保留最后一代 |
| `FilesWorkspacePanel.splitter.test.tsx` | 分割线/比例 |
| `FilesWorkspacePanel.drawer.test.tsx` | 抽屉/模板/收纳 |
| `FilesWorkspacePanel.dragLifecycle.test.tsx` | 外部拖入、取消与清理；富载荷延迟时保留松手目标，项目或窗格上下文失效时拒绝提交 |
| `QuickPreviewDialog.test.tsx` / `.lifecycle.test.tsx` | 预览类型、token 生命周期 |
| `DuplicateFinderDialog.test.tsx` | 扫描完整性、取消、删除门禁 |
| `FolderCompareDialog.test.tsx` | 对比、预算、禁用同步 |
| `WorkspaceSearchDialog.test.tsx` | 搜索会话、取消、旧结果丢弃 |
| `RecycleWorkspaceView.test.tsx` | 回收站分页/搜索/还原/清空 |
| `OperationPreviewDialog.test.tsx` | 预演统计/冲突/不完整提示/确认与取消（本批新增） |
| `FilesWorkspacePanel.dragLifecycle.test.tsx` | 新增 Alt+Left/Right/Up 导航用例 |

**明确缺口（组件级）**：`BatchRenameDialog`、`OperationQueueBar` 无组件测试；
文件工作区→暂存架、设备发送、收藏、筛选预设、标签、集合、自动化均无测试。

### 2.3 Rust

| 模块 | 覆盖主题 |
|---|---|
| `src-tauri/src/file_workspace` | 路径规范化/清洗、列目录分页、复制/移动/删除、冲突策略、重解析点、卷键、预览、缩略图 |
| `src-tauri/src/fsops` | 任务队列、状态机、取消、失败明细、回收站任务 |
| `src-tauri/src/recycle` | 索引扫描、查询、恢复/清空语义、残留元数据 |
| `src-tauri/src/mobile_sync/files.rs` | 文件 offer/下载/导入暂存架 |

**明确缺口**：操作预演（未实现）、撤销（未实现）、压缩（未实现）、自动化（未实现）、
文件活动事件（未实现）、项目多目录（未实现）。

---

## 3. 命令与证据规范

在仓库根执行：

```powershell
npm run typecheck                # tsc --noEmit
npm test                         # vitest run（全量前端用例；调度器与 sched* 已移除）
npm run test:raw                 # 兼容别名，等价 `npm test`，不再代表“绕过调度器”
npm run build                    # tsc --noEmit && vite build
```

> 2026-11-27 Phase 0 校准：以当前 `package.json` 为准——`test = vitest run`、`test:raw = vitest run`、
> `test:watch = vitest`、`typecheck = tsc --noEmit`、`docs:check = node scripts/docs-check.mjs`。
> 早期文档里的「调度器」描述已不成立，不得据此判断命令行为。

在 `src-tauri/` 内执行：

```powershell
cargo test
cargo test --lib
cargo fmt --check
cargo clippy --all-targets --all-features
```

- `cargo test` 需要先有 `dist/`；不得用 `cargo build --release` 代替 Tauri 发布验收。
- 每条证据记录：**命令 + 工作目录 + 退出码 + 开始/结束时间 + 日志路径**。
- 结果文件放 `tmp/acceptance/files-workspace/<round>/`；命名含日期/对象，例如
  `vitest-files-workspace-20261118.log`。
- 禁止把旧的通过日志复制到新轮次；禁止用 `[ignore]` 套件冒充通过。

---

## 4. 单元测试矩阵（按 Feature）

| Feature | 必测单元 | 目标文件（新增/扩展） |
|---|---|---|
| FW-LAYOUT-001 | 树操作、容量阻止、撤销合并、持久化归一化 | 现有 `model/layoutTransfer/persist` |
| FW-NAV-001 | 路径输入提交/取消、历史前进后退、无效路径 | `navigation.test.ts`（新） |
| FW-NAV-002 | canBack/canForward/canUp、每标签独立、关闭清理 | `navigation.test.ts` |
| FW-SELECT-001 | 单选/多选/Shift/Ctrl/全选/焦点 | `selection.test.ts`（新） |
| FW-SELECT-002 | 矩形规范化/命中/合并/自动滚动 | 现有 `marqueeSelection.test.ts` |
| FW-DRAG-001 | 效果判定、落点、取消、同卷/跨卷 | 现有 `interactions/volumeCache/transfer` |
| FW-DRAG-002 | 外部投递仲裁、恒复制、释放 | 现有 `dragLifecycle` |
| FW-FILE-001/002 | 剪贴板操作、剪切成功项移除、失败保留 | `clipboard.test.ts`（新） |
| FW-FILE-003 | canPaste、冲突策略、目标自引用拒绝 | `clipboard.test.ts` + `transfer.test.ts` |
| FW-FILE-004 | 与系统文本剪贴板隔离、过期清理 | `clipboard.test.ts` |
| FW-RENAME-001 | 预览/非法名/冲突/序列 | 现有 `batchRename.test.ts` |
| FW-OPS-001 | 入队/启动/取消/重试、队列上限 | `operations.test.ts`（新） |
| FW-OPS-002 | 字节/速度/ETA、终态停止、暂停/恢复 | `operations.test.ts` |
| FW-OPS-003 | 计划统计、冲突/无权限/重复、超限不完整 | `operationPreview.test.ts`（新） |
| FW-OPS-004 | 覆盖/跳过/重命名/保留两者/全部应用 | `operationPreview.test.ts` |
| FW-UNDO-001 | 可逆矩阵、撤销/重做、不可逆拒绝 | `operationHistory.test.ts`（新） |
| FW-SEARCH-001 | 多源去重、上限、取消 | 现有 `workspaceSearch.test.ts` |
| FW-SEARCH-002 | 大小/时间/扩展名/隐藏组合 | `search.test.ts`（新） |
| FW-SEARCH-003 | 连续输入只保留最后会话、晚到结果丢弃 | `search.test.ts` |
| FW-FILTER-001 | 组合筛选、与选择/排序一致 | `filters.test.ts`（新） |
| FW-FILTER-002 | 预设 CRUD/归一化/应用 | `filters.test.ts` |
| FW-INFO-001 | 单文件元数据、多选聚合、缺失字段 | `metadata.test.ts`（新） |
| FW-PREVIEW-001 | 类型判定、截断、token 释放 | 现有 `QuickPreviewDialog.*` |
| FW-SYS-001/002 | 命令参数、菜单禁用态 | `FilePane` 菜单测试（新） |
| FW-ARCHIVE-001 | zip-slip、大小上限、重解析点 | Rust `archive` 单测 |
| FW-WORKSPACE-001/002 | 目录状态、迁移、容量、恢复 | `workspace.test.ts`（新） |
| FW-WORKSPACE-003 | 联合结果去重、定位窗格、匹配原因 | `search.test.ts` |
| FW-FAV-001/002 | 收藏 CRUD/排序/分组/迁移、最近 LRU | `favorites.test.ts`（新） |
| FW-COLLECT-001/002 | 加入暂存架、计划构建、投递语义 | `collect.test.ts`（新） |
| FW-PROJECT-001/002 | 多目录绑定、角色枚举、旧项目兼容 | Rust + `projectWorkspace.test.ts`（新） |
| FW-TAG-001 | 路径键归一化、增删查、不写 NTFS | `tags.test.ts`（新） |
| FW-COLLECTION-001 | 多集合归属、删除不删文件 | `collections.test.ts`（新） |
| FW-RELATION-001 | 白名单解析器、未知不猜测 | `relations.test.ts`（新） |
| FW-AUTO-001 | 规则匹配、循环防护、预演、日志 | `automation.test.ts`（新） |
| FW-SMART-001 | 预算、取消、不完整标注 | `largeFiles.test.ts`（新） |
| FW-SMART-002 | 大小预筛、SHA-256、每组保留一项 | 现有 `workspaceSearch.test.ts` |
| FW-SMART-003 | 感知哈希、分组、性能上限 | `similarImages.test.ts`（新） |
| FW-HISTORY-001 | 事件写入/有界/来源标注 | `activity.test.ts`（新） |
| FW-DEVICE-001 | 设备列表、发送、状态、失败重试 | Rust + `deviceTransfer.test.ts`（新） |
| FW-RECYCLE-001 | 分页/搜索/还原/清空语义 | 现有 `RecycleWorkspaceView.test.tsx` + Rust |
| FW-COMPARE-001 | 双侧分页、预算、完整性 | 现有 `folderCompare.test.ts` |

---

## 5. 集成测试矩阵

| 链路 | 场景 | 通道 |
|---|---|---|
| 多目录复制 | A 窗格选 3 项 → 拖到 B 窗格 → 目标出现、源按效果保留/删除 | A + C |
| 剪切粘贴 | Ctrl+X → 目标 Ctrl+V → 成功项移除、失败项保留 | A + C |
| 冲突处理 | 同名文件 → 跳过/覆盖/保留两者 → 目标数量与内容正确 | A + C |
| 取消 | 大批量复制中取消 → 已处理项保留、未处理项不动、状态正确 | A + C |
| 撤销 | 移动/重命名后撤销 → 恢复原位；永久删除无可撤销 | A + C |
| 搜索 | 多窗格搜索 → 结果去重 → 定位原窗格并选中 | A + C |
| 筛选 | 组合筛选 → 虚列表仍正确 → 切换布局保持 | A + C |
| 暂存架 | A/B/C 选择 → 加入暂存架 → 发送到 D → 原文件不移动 | A + C |
| 项目目录 | 打开项目 → 恢复现场 → 多目录角色显示 | A + C |
| 设备传输 | 桌面选文件 → 发送手机 → 进度/取消/重试 | A + C + F |
| 回收站 | 删除 → 回收站找到 → 还原/清空 | A + C + E |
| 文件夹对比 | 两侧目录 → 差异 → 仅在不完整时禁用同步 | A + C |

---

## 6. 原生测试矩阵（Windows 真机）

必须真实执行并记录证据（窗口/文件系统/回收站/系统对话框）：

| 场景 | 观察点 | 通道 |
|---|---|---|
| 创建文件/目录 | 真实落盘、重名拒绝、非法名提示 | C/E |
| 复制文件/目录 | 目标内容、字节一致、源保留 | C/E |
| 移动/剪切 | 源消失、目标存在、跨卷可用 | C/E |
| 重命名/批量重命名 | F2 进入编辑、Enter 提交、Esc 取消、部分失败 | C |
| 删除到回收站 | 回收站真实可见、可还原 | C/E |
| 永久删除 | 独立确认、回收站无记录 | C/E |
| 粘贴 | Ctrl+V、右键、冲突对话 | C |
| 多选/框选 | Ctrl/Shift、矩形、自动滚动、Escape | C |
| 跨目录拖拽 | 真实落盘复制/移动、取消无写入 | C/F |
| 外部拖入/拖出 | 资源管理器 → TaskDock；TaskDock → 桌面 | F（需授权） |
| 冲突 | 跳过/覆盖/保留两者真实结果 | C/E |
| 取消/恢复 | 取消后文件状态、重启后任务不伪装运行 | C/E |
| 预览 | 图片/视频/音频/文本真实渲染、关闭释放 | C |
| 属性 | 与资源管理器对照（大小/时间/属性） | C/E |

> 原生验收必须在**独立数据目录**（`TASK_DOCK_DATA_DIR`）与隔离实例中进行；不得操作
> 用户真实文件或真实回收站，除非任务明确授权并使用专用测试文件。

---

## 7. 大目录与性能测试

至少三档：**1,000 / 5,000 / 25,000** 文件（含隐藏项、长文件名、深层子目录）。

| 维度 | 方法 | 通过条件（待基线测量后冻结数值） |
|---|---|---|
| 首屏 | 打开目录到可交互 | 不阻塞主线程；分页 `nextOffset` 正确 |
| 滚动 | 连续滚动到底部再回顶 | 无白屏/跳行；锚点稳定 |
| 框选 | 全选/局部矩形/自动滚动 | 只遍历可视范围；无每帧全量 setState |
| 多选 | Ctrl+A / Shift 范围 | 选择集合正确；操作前不产生 IPC |
| 搜索 | 名称/类型/时间条件 | 有界；取消后停止调度；`complete` 语义正确 |
| 筛选 | 组合条件切换 | 虚拟列表仍正确；切布局保持 |
| 排序 | 名称/时间/类型/大小 | 目录恒在前；切换无错位 |
| 多窗格 | 4 窗格同时浏览/操作 | 目录缓存复用；不重复全量刷新 |
| 内存/CPU | 30 分钟操作 + 进程采样 | 有平台期；无持续增长；证据含 RSS/句柄/线程 |

- 现有 r6 证据（25310 条目、4 页 8000/8000/8000/1010、30 分钟稳定性）只能作为历史参考，
  **不能**直接作为本轮新功能通过依据。
- 大目录测试数据的创建/清理必须使用任务专用临时目录，并在报告中记录路径与清理结果；
  不清理用户真实目录。

---

## 8. 执行记录

### 8.1 Phase 1（2026-11-18，基线）

| 项目 | 状态 |
|---|---|
| 单元测试 | **未执行** |
| 集成测试 | **未执行** |
| 原生测试 | **未执行** |
| 大目录测试 | **未执行** |
| 全量类型检查/构建 | **未执行** |
| 结论 | 仅完成测试矩阵设计，不代表任何功能通过 |

### 8.2 P0 批次 1（2026-11-18）

| 命令（工作目录） | 退出码 | 结果 |
|---|---|---|
| `npx vitest run src/lib/filesWorkspace/interactions.test.ts` | 0 | 19/19 通过 |
| `npx vitest run src/lib/filesWorkspace/operationPreview.test.ts src/components/files/OperationPreviewDialog.test.tsx src/components/files/FilesWorkspacePanel.dragLifecycle.test.tsx src/store/useFilesWorkspaceStore.test.ts` | 0 | 40/40 通过（含 Alt 导航、预演对话框、最近目录清理） |
| `npx vitest run src/lib/filesWorkspace/workspaceSearch.test.ts src/components/files/WorkspaceSearchDialog.test.tsx` | 0 | 20/20 通过（新增隐藏项/大小区间） |
| `npx vitest run src/lib/filesWorkspace/interactions.test.ts src/store/useFilesWorkspaceStore.test.ts src/components/files/FilePane.selection.test.tsx src/components/files/FilePane.browse.test.tsx` | 0 | 55/55 通过 |
| `npx vitest run src/lib/filesWorkspace src/components/files` | 0 | **36 文件 / 341 用例全部通过**（文件工作区全量前端回归） |
| `npm run typecheck` | 0（最终一次） | 通过；期间曾被其他任务在途文件阻塞，非本批错误 |
| `npm run cargo -- check` | 0 | 通过（`Finished dev profile`） |
| `npm run cargo -- test file_workspace::` | 101 | **阻塞**：其他任务在途测试代码 `capability/recipes.rs`（`json!` 未导入）与 `mcp/tests.rs`（类型推断）编译失败；本批 `file_workspace` 未报错 |
| Rust `cargo test` | 未执行 | 测试目标被上述其他任务测试代码阻塞；新增 Rust 预演/属性用例待执行 |
| 构建 / 原生 | 未执行 | — |

已编写但未执行的 Rust 用例：
`preview_transfer_counts_and_detects_conflicts`、`preview_transfer_rejects_move_into_own_subtree`、
`stat_reports_kind_and_children`（新增属性断言）、`attribute_names_maps_bits_without_duplicates`。

结论：前端定向回归通过；Rust 与原生验收受共享工作树其他任务阻塞，**不得**标记 PASS。

### 8.3 P0 批次 1 验收（r8，2026-11-18）

| 命令（工作目录 `d:\Develop\task_dock`） | 退出码 | 结果 |
|---|---|---|
| `npm run test -- src/lib/filesWorkspace src/components/files` | 0 | **36 文件 / 341 用例通过**；调度任务 `l-mwm6j5wa-888c00`；日志 `tmp/acceptance/files-workspace/round8/logs/A1-vitest.log` |
| `npm run typecheck` | 0 | 通过；日志 `tmp/acceptance/files-workspace/round8/logs/A2-typecheck.log` |
| `npm run cargo -- check` | 101 | **ENVIRONMENT BLOCKED**：rustc 崩溃 `STATUS_STACK_BUFFER_OVERRUN (0xc0000409)`，无编译诊断；调度 `m-mwm38sse-3abe33` |
| `npm run cargo -- build` | 101 | 同上；调度 `h-mwm3q70x-b5ecfd`；随后 `src-tauri/target/debug/task-dock.exe` 丢失 |
| `npm run cargo -- test file_workspace::` | 101 | 同上；调度 `m-mwm3893f-7974a5` |
| B 通道：`node scripts/make-preview.mjs` + `node scripts/serve-preview.mjs` + Playwright(Edge) | — | 工作台预览下验证：Alt+Up/Left/Right、最近目录、多选摘要、粘贴可用、右键三项入口；证据 `round8/logs/32-preview-wb.json`、`34-preview-paste.json`、`35-preview-prop.json` |
| C 通道：`task-dock.exe` + `TASK_DOCK_DATA_DIR` 隔离 + CDP 9223 | — | 启动、进入文件工作区、打开目录（27 项）、刷新成功；随后二进制丢失中断；证据 `round8/logs/12-open-result.json`、`13-refresh-toolbar.json` |

说明：

- 本轮 Rust 三次失败均为 rustc 进程自身崩溃（无源码诊断），属环境阻塞，不是本批代码错误；
  需在内存/工具链恢复后重跑，`cargo check`/`cargo test file_workspace::` 通过后才可计入 A 通道。
- 预览 harness 的 `fs_stat` 未提供 `accessedMs/attributes`，属性对话框会触发
  `Cannot read properties of undefined (reading 'length')` 并被 error boundary 捕获；
  该问题属夹具滞后（`P3`），修复夹具后再复验。
- 正式构建仍未执行：本批代码未进入集成快照，原生 C/E/F 通道无合格产物。

结论：A 通道（前端）通过；B 通道 mock 范围内通过；Rust 与正式构建 **ENVIRONMENT BLOCKED**；
本轮结论 **部分通过**，不得标记 PASS。

### 8.4 R9 缺陷修复（2026-11-19）

| 命令（工作目录 `D:\Develop\task_dock`） | 退出码 | 结果 |
|---|---|---|
| `npm run test -- src/lib/filesWorkspace/interactions.test.ts src/components/files/OperationPreviewDialog.test.tsx src/lib/filesWorkspace/operationPreview.test.ts` | 0 | 3 文件 / 29 用例通过；调度 `l-mwmayph8-d71ed1` |
| `npm run test -- src/components/files/FilePane.properties.test.tsx src/components/files/FilePane.systemActions.test.tsx` | 0 | 2 文件 / 11 用例通过（新增文件）；调度 `l-mwmb2sor-3a42ec` |
| `npm run test -- src/components/files/FilePane.selection.test.tsx src/components/files/FilesWorkspacePanel.dragLifecycle.test.tsx` | 0 | 2 文件 / 33 用例通过（含剪切状态 7 例 + 剪切链路 5 例）；调度 `l-mwmbcjgk-507b7b` |
| `npm run test -- src/lib/filesWorkspace src/components/files` | 0 | **38 文件 / 370 用例全部通过**（r8 基线 36/341 → +2 文件 / +29 用例）；调度 `l-mwmbct95-918c3a` |
| `npm run typecheck` | 0 | 通过 |
| `npm run cargo -- check` | 0 | 通过（1m02s；r8 的 `STATUS_STACK_BUFFER_OVERRUN` 未复现，环境阻塞解除）；调度 `m-mwmbgxrq-1d57c2` |
| `npm run cargo -- test file_workspace::` | 101 | **其他任务在途**：`tests/virtual_display_live.rs` 编译错误（E0061/E0308，他人改动），lib 本体无错误；调度 `m-mwmbih2h-b14339` |
| `npm run cargo -- test --lib file_workspace::` | 3221225785 | 测试 exe 启动 `STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139)`——`build.rs` 的 `rustc-link-arg-tests` 清单嵌入对 lib 测试二进制未生效；调度 `m-mwmbjs1x-fd98e5`。**2026-12-05 更正**：`build.rs` 已提供 `TASK_DOCK_TEST_MANIFEST=1` opt-in，设置后 `cargo test --lib` 直接可运行，不再需要 mt.exe 手工嵌入（见 §30.2） |
| 直调测试 exe（mt.exe 嵌 comctl6 清单后）：`task_dock_lib-*.exe file_workspace:: --test-threads=4` | 0 | **66 passed / 0 failed**（含 r9 新增 7 个预演完整性用例）；清单来源 `src-tauri/tests.manifest` 副本；脚本与日志见 `tmp/acceptance/files-workspace/round9/`；2026-12-05 起可由 `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib …` 直接取代（§30.2） |

说明：

- 集成测试目标 `virtual_display_live.rs` 属其他任务在途改动，本轮**不修复、不触碰**；
  `--lib` 过滤 + mt.exe 直调是既有的工装绕行配方（r2/r7 已验证），只作用于测试产物。
- r9 期间修复一处**测试夹具缺陷**：`FilesWorkspacePanel.dragLifecycle.test.tsx` 的
  `jobSnapshot` 夹具 `finishedMs: 2` 被 `fileJobs.pruneCache` 判为过期终态任务立即清出缓存，
  导致 `waitForFileJob` 永久挂起——已改为 `Date.now()` 量级并注明原因。
- B 通道预览走查、原生验收与正式构建在本轮后半段执行，结果见 `round9/report.md` 与
  验收矩阵 §3.3。

---

## 9. 结果模板

```text
日期：
任务/Feature：
构建 ID / commit：
工作目录：
命令：
退出码：
开始/结束时间：
用例数：通过 / 失败 / 跳过
证据路径：
结论：PASS / FAIL / PARTIAL / ENVIRONMENT BLOCKED / 证据不足
未覆盖边界：
```

## 10. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-18 | 建立 Phase 1 测试矩阵：现有资产、单元/集成/原生/大目录矩阵；未执行任何测试 |
| 2026-11-19 | 增补 §8.4 R9 执行记录：前端 38 文件/370 用例、typecheck、cargo check 通过；Rust 直调 66/66（含 mt.exe 清单配方）；测试夹具 finishedMs 缺陷修复 |
| 2026-11-19 | R10 测试方案登记（未执行）：三层会话模型的标签名称/持久化/分割/空窗格/UI 测试矩阵见 §11；命令与证据规范沿用 §3 |

## 11. R10 测试方案（2026-11-19，未执行）

> 本轮为方案登记，**尚未运行任何测试**。下列用例是实现 DoD 的必测清单；结果写入
> `tmp/acceptance/files-workspace/round10/logs/`，按 §3 记录命令/目录/退出码/时间/日志。

### 11.1 标签名称（`useFilesWorkspaceStore.test.ts` + `model.test.ts`）

| # | 用例 | 断言要点 |
|---|---|---|
| 1 | `makeTab()` 初始化 | `openedPath === path === normalizePath(input)` |
| 2 | 进入子目录 | `openInPane(replace)` 后 `path` 变、`openedPath` 不变 |
| 3 | 返回父目录 | `navigate("up"/"back")` 后 `openedPath` 不变 |
| 4 | `tabTitle()` | 进入多层子目录后仍等于 `basename(openedPath)` |
| 5 | Tooltip 完整路径 | 组件测试：标签 `title`/`data-tip` 含完整 openedPath，显示文本仅名称、超长省略 |
| 6 | 同名目录区分 | 两个同名 `正文` 不同 openedPath，Tooltip 不同 |
| 7 | Windows 大小写 | `samePath` 语义；映射/去重大小写不敏感 |
| 8 | 目录改名映射 | `remapTabPaths` 更新 openedPath/path/history |
| 9 | 相似前缀不误匹配 | `D:\Projects\A` 不影响 `D:\Projects\AB` |

### 11.2 持久化（`persist.test.ts` + `useFilesWorkspaceStore.test.ts` + `.layout.test.ts`）

| # | 用例 | 断言要点 |
|---|---|---|
| 1 | 新数据保存 openedPath | `snapshot()` 的 PersistedTab 含 openedPath 与会话字段 |
| 2 | hydrate 恢复 openedPath | 新格式 round-trip 后 openedPath 保持 |
| 3 | 旧数据缺 openedPath | 以 `path` 兜底，不猜层级 |
| 4 | 迁移后再保存稳定 | 旧数据 hydrate→snapshot→hydrate 幂等 |
| 5/6 | 多标签/多窗格恢复 | 数量、顺序、比例、激活标签不丢 |
| 7/8 | 模板保存/恢复 | applyTemplate 保留 openedPath 与会话字段，不重新 makeTab(path) |
| 9 | normalizePanes 不破坏 openedPath | 归一化后 openedPath 未被 path 覆盖 |
| 10 | 无效 tabId 不崩 | 不存在 tabId 成 active 时回落有效标签 |

### 11.3 分割（`useFilesWorkspaceStore.test.ts` + `.layout.test.ts`）

2026-12-06 补充当前分栏规则的覆盖要求；以下矩阵不表示本轮已执行，历史 R10 结果仍见 §12。

| # | 用例 | 断言要点 |
|---|---|---|
| 1/2 | 单/多标签分割 | 新窗格只含复制后的当前标签；原窗格标签全部保留 |
| 3/4 | 激活标签复制正确 + 新旧 tabId 不同 | 复制的是 active tab，id 唯一 |
| 5/6 | openedPath/path 相同 | 复制标签两路径与源一致 |
| 7 | 导航历史独立 | 深拷贝：新标签改 path 不影响源 history 数组 |
| 8/9/10 | 排序/筛选/搜索复制 | viewMode/sortField/filter/search/showHidden 一致 |
| 11 | 选择状态不复制 | selection 按 paneId，新窗格独立为空 |
| 12/13 | 两窗格独立导航 / 重复分割 | 互不干扰；多次分割树不损坏 |
| 14/15 | 横向/纵向分割 | 方向正确、比例 0.5、可拖动 |
| 16/17 | 关闭新窗格 / 撤销重做 | 标签可转移/收纳；undo 丢弃 createdTabId，redo 恢复 |
| 18 | 保存模板后恢复 | 分割结构 + 会话完整恢复 |
| 19 | 打开文件夹后四向分栏 | 新窗格的 `openedPath/path/history` 来自所选目录，方向和前后位置正确；不继承来源的历史、筛选或搜索 |
| 20 | 无标签来源选择目录后分栏 | `tabs=[]` 仍能创建所选目录会话；不带目录直接分割仍拒绝 |
| 21 | 取消/无效目录/布局容量阻止 | 不增加标签或窗格，不改源会话或布局撤销历史；达到上限时显示失败，弹窗和最近目录保持原状 |

### 11.4 窗格关闭与空窗格管理（`useFilesWorkspaceStore.test.ts` + 组件测试）

2026-12-06 将顶部专用关闭按钮的场景扩展到全部窗格状态；空窗格右键与批量关闭的边界不变。

| # | 用例 | 断言要点 |
|---|---|---|
| 1/2 | 三种窗格状态的专用关闭按钮 + 点击移除 | 无标签、空白标签、正常目录均在顶部右侧显示同一按钮；允许关闭时窗格数 -1 |
| 3 | 关闭影响范围 | 无标签关闭不改变其余标签；有标签关闭只按既有规则转移到目标窗格，不改会话内容 |
| 4 | 最后一个不可关闭 | Store 返回 blocked(lastPane)，UI 按钮禁用 + Tooltip |
| 5 | 空白标签不误判空窗格 | `tabs.length>0` 但 path 空时，右键无「关闭空窗格」，批量关闭不移除它；窗格按钮关闭容器，标签 x 只关标签 |
| 6 | 正常标签窗格不误关 | 有标签窗格不出现在批量关闭集合 |
| 7/8 | 关闭所有空窗格 / 全空至少留一个 | 一次性移除；全空保留 active 窗格 |
| 9 | 关闭空窗格零文件 IPC | 断言无 `fs_*` 调用 |
| 10 | 右键菜单入口 | 空窗格右键含打开文件夹/输入路径/关闭空窗格 |
| 11 | 有标签窗格关闭 | 走既有标签转移；容量不足显示原提示，收纳后可恢复，未确认前不丢标签 |

### 11.5 UI（`FilesWorkspacePanel.splitter.test.tsx` / `FilePane.*.test.tsx` / `FileList.layout.test.tsx`）

- 搜索框聚焦只有一层描边（容器 focus-within 生效，内层 input 无 box-shadow）。
- 表头与文件列共用列定义（窄栏/滚动同步不错位）。
- 筛选栏无异常大空白、列表高度利用合理。
- 横向/纵向窗格布局正常；三种状态的关闭和菜单控件独立于标签滚动区，窄窗格横向滚动标签后仍可达；Tooltip 不超出窗格可视区。
- 容器初始宽度为 0、实测宽度为 1600 时，保存的 20% 横向分割比例保持，挂载不增加撤销记录。
- 最大化非活动窗格时，活动窗格同步切换；关闭按钮聚焦后按 Enter 或 Space 不触发文件的打开或快速预览。

### 11.6 性能与安全

- 分割只复制一个标签（深拷贝目标标签，非全表深拷贝、非文件复制）。
- 批量关闭单次更新、单次持久化；无重复目录扫描或列表请求。
- 临时选择状态不落库；跨目录拖拽/复制移动无回归（复用既有测试）。

## 12. R10 执行记录（2026-11-19）

| 命令（工作目录 `D:\Develop\task_dock`） | 退出码 | 结果 |
|---|---|---|
| `npx tsc --noEmit` | 0 | 全项目类型检查通过（含 FilePane 两处 `duplicateTabInPane` 改名、locale 新 key） |
| `npx vitest run src/lib/filesWorkspace src/components/files src/store/useFilesWorkspaceStore.test.ts src/store/useFilesWorkspaceStore.layout.test.ts` | 0 | **45 文件 / 474 用例全部通过**（r9 基线 38/370 → +7 文件 / +104 用例） |
| `npm run cargo -- check` | 0 | 通过（`Finished dev profile`，109s；调度 `m-mwn10usc-5b5f4e`） |
| `npm run integrate:status` | 0 | 核对快照：R10 代码尚未进入任何快照（最近成功构建 b08-desktop-r1） |
| 集成快照 / 正式构建 / Windows 原生 | 未执行 | 见 round10 报告；不得标 PASS |

新增测试文件：`FilePane.emptyPane.test.tsx`、`FilePane.rename.test.tsx`、
`FilesWorkspacePanel.layoutMenu.test.tsx`、`FilePane.visual.test.tsx`、
`FileList.headerAlign.test.tsx`。扩展：`model.test.ts`、`persist.test.ts`、
`useFilesWorkspaceStore.test.ts`。

**重要口径**：新增组件测试 mock 了 `useLocale` 为 identity（`t(key)=key`），因此断言用 locale key；
产品文案由 zh/en locale 提供。jsdom 只证明 DOM/CSS 契约，不证明真实像素与焦点层叠，视觉仍需
B/C 通道真机验收。

**发现（P3，未修）**：`src/styles-flat.test.ts` 的「窄窗任务页回退」用例失败，断言
`tasks-workspace.css` 的 `@container (max-width:520px)`，属其他任务在途改动，与 R10 无关，未触碰。

## 13. R12 执行记录（2026-11-19）

### 13.1 命令与结果

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npx tsc --noEmit` | 0 | 全项目类型检查通过（含预览新组件、`fsReadBinary`、locale 新 key） |
| `npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=1` | 0 | **49 文件 / 520 用例全部通过**（166s；`--maxWorkers=1` 是本机内存约束，不是用例要求） |
| `cargo test --manifest-path src-tauri/Cargo.toml file_workspace::` | 见 §13.2 | Rust 文件工作区单测（含 `read_binary_preview` / 编码识别 / 字符边界截断） |

### 13.2 新增/扩展用例

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `src/components/files/preview/previewKind.test.ts` | 63 | 全格式矩阵、上限、语言标签、隐藏文件扩展名 |
| `src/lib/filesWorkspace/dirCache.refresh.test.ts` | 6 | 立即 loading、成功更新、失败保留旧列表、并发合并、隐藏态隔离、乱序裁决、刷新后可再刷新 |
| `src/components/files/FilePane.refresh.test.tsx` | 4 | 旋转/aria-busy/状态条、连续点击合并、右键同入口、双窗格独立 |
| `src/components/files/FilePane.contextMenuClose.test.tsx` | 8 | 外部点击 / 失焦 / Escape / 菜单项 / 重开 / 连续右键唯一实例 / 内部 pointerdown / 卸载清理 |
| `src/components/files/QuickPreviewDialog.preview.test.tsx` | 26 | 图片两条解码路径与释放、文本编码/截断/复制/失败、PDF 真实渲染链路/翻页取消/销毁/超限、视频音频、格式不支持、目录跳过、竞态、关闭取消、连续开关、选择恢复、输入控件守卫、50 次媒体切换 |
| `src/components/files/QuickPreviewDialog.lifecycle.test.tsx`（既有） | 16 | 媒体 token 生命周期（本轮仅修正错误态断言与 `encoding` 夹具） |
| `src/components/files/QuickPreviewDialog.test.tsx`（既有） | 3 | 关闭/切换/取消时的 token 释放 |

### 13.3 本轮未覆盖（不得标 PASS）

- 正式构建 `buildId` 与安装包：见验收矩阵 §13。
- Windows 原生窗口上的真实像素/交互走查（图片缩放、PDF 阅读宽度、音频控制条在 125% DPI 下的表现）。
- 超大真实 PDF（>20 MiB、含中日韩字体）与扫描件（JBIG2/JPX）的解码正确性。
- `src/styles-flat.test.ts` 的窄窗任务页用例失败属其他任务在途改动（R10 已登记 P3），本轮未触碰。

## 14. R14 预览系统与检查器测试记录（2026-11-23）

- 环境：Windows（win32）、Node + Vitest 3.2.7、jsdom；工作目录 `D:/Develop/task_dock`。
- 结论口径：本轮只有 **Dev 自动化验证**；`PASS` 仍需原生验收（见验收矩阵 §14），因此功能台账保持 `TESTING`。

### 14.1 执行命令与结果

| 序号 | 命令 | 退出码 | 结果 | 说明 |
|---|---|---|---|---|
| 1 | `npm run typecheck` | 0 | 通过 | `tsc --noEmit`，无输出 |
| 2 | `npm run test:raw -- src/components/files/QuickPreviewDialog.preview.test.tsx` | 0 | 26 passed | 保留既有图片/文本/PDF/媒体/竞态用例 |
| 3 | `npm run test:raw -- src/components/files/QuickPreviewDialog.lifecycle.test.tsx src/components/files/QuickPreviewDialog.test.tsx src/components/files/preview/previewKind.test.ts` | 0 | 82 passed | 生命周期/资源释放/类型判定回归 |
| 4 | `npm run test:raw -- src/components/files/preview/codeHighlight.test.ts src/components/files/preview/textSearch.test.ts src/components/files/preview/markdownParse.test.ts src/lib/filesWorkspace/previewSelection.test.ts src/lib/filesWorkspace/previewPanePersist.test.ts` | 0 | 66 passed | 高亮 20 / 搜索 12 / Markdown 20 / 选择 9 / 持久化 5 |
| 5 | `npm run test:raw -- src/components/files/FilePreviewPane.test.tsx` | 0 | 10 passed | 空态、挂起、单选、详细信息缓存、快捷操作、宽度键盘 |
| 6 | `npm run test:raw -- src/components/files/FilesWorkspacePanel.previewPane.test.tsx` | 0 | 7 passed | 开关三入口、选择联动、非活动窗格忽略、弹窗互斥 |
| 7 | `npm run test:raw -- src/components/files/preview/FileTextPreview.test.tsx` | 0 | 6 passed | Markdown 阅读/源码、链接白名单、搜索、换行/行号/字号 |
| 8 | `npm run test:raw -- src/components/files` | 1 → 隔离复跑 0 | 408/409 → 17/17 | 唯一失败为 `FilePane.selection` 的 25,000 项性能用例在整目录并发下超 5s；单文件复跑 550ms 通过（判定：环境负载抖动，非回归） |
| 9 | `npm run build` | 1 | **ENVIRONMENT BLOCKED** | `tsc` 通过、`vite` 完成 2296 模块转换后，在清空 `dist/` 时被环境安全删除守卫拦截（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`，249 个文件 / 阈值 50） |
| 10 | `npx vite build --emptyOutDir false` | 0 | 构建成功（23.72s） | 同一份源码的生产打包验证；`FilesWorkspacePanel-*.js` 198.96 kB / gzip 59.26 kB |

> 第 8 条的失败未重复执行到“变绿”为止：只做了一次隔离复跑并保留两条记录，避免把环境抖动当成代码通过。

### 14.2 新增/扩展用例清单

| 文件 | 用例数 | 覆盖点 |
|---|---|---|
| `preview/codeHighlight.test.ts` | 20 | 11 类语言的语义分类、块注释跨行、预算降级、token 拼回原文无损 |
| `preview/textSearch.test.ts` | 12 | 大小写、字面量、行号、循环导航、可见区间二分、上限截断、CRLF 规范化 |
| `preview/markdownParse.test.ts` | 20 | 标题/段落/强调/任务列表/引用/表格/围栏代码、HTML 不执行、链接白名单、解析预算 |
| `preview/FileTextPreview.test.tsx` | 6 | 阅读/源码切换不重读、搜索高亮与清空、换行/行号/字号、危险链接不生成入口 |
| `FilePreviewPane.test.tsx` | 10 | 空态/多选/挂起、`fs_stat` 仅按需一次、缓存命中、四个快捷操作、宽度键盘 |
| `FilesWorkspacePanel.previewPane.test.tsx` | 7 | 工具栏/Alt+P/关闭、单选自动预览、多选统计、非活动窗格竞态、弹窗挂起 |
| `lib/filesWorkspace/previewSelection.test.ts` | 9 | 单选/多选/文件夹/筛选隐藏/大小写路径/统计口径 |
| `lib/filesWorkspace/previewPanePersist.test.ts` | 5 | 宽度钳制、坏字段回退、旧数据无字段、归一化保留 |

### 14.3 本轮未覆盖（不得标 PASS）

- Windows 原生窗口/真实安装包：图片 HUD、PDF 页码输入、媒体控件在 125%/150% DPI 的表现；
  面板拖拽宽度与 `SetWindowRgn` 圆角裁剪的视觉一致性。
- 25,000 项目录下同时开启检查器的内存/滚动帧率（只有列表侧既有用例）。
- 真实大文件（>100 MB PDF、>512 KiB Markdown、5000 行以上表格）在原生 WebView2 的渲染表现。
- Markdown 阅读模式的字体度量与中文字形（jsdom 无排版）。
- 详情页的 Windows 属性值与原资源管理器逐项对照（沿用 `FW-INFO-001` 的既有缺口）。

### 14.4 收尾回归（文档统一后复跑，2026-11-23 20:55）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run test:raw -- FilesWorkspacePanel.previewPane / FilePreviewPane / FileTextPreview / QuickPreviewDialog.preview` | 0 | 4 files / 49 tests passed（40.43s） |

说明：文案 i18n 化与回收站提示统一后复跑，确认无回归；本条与 §14.1 的第 1/2/5/6 条同口径复验。

### 14.5 结构化视图增补（CSV/TSV 表格 + JSON 树，2026-11-23 21:20）

| # | 命令 | 退出码 | 结果 | 说明 |
|---|---|---|---|---|
| 1 | `npx tsc --noEmit` | 0 | 通过 | 新增 `preview/csvParse.ts`、`preview/jsonTree.ts`、`CsvTableView.tsx`、`JsonTreeView.tsx` 与 i18n 键后复验 |
| 2 | `npm run test:raw -- src/components/files/preview/csvParse.test.ts src/components/files/preview/jsonTree.test.ts src/components/files/preview/previewKind.test.ts src/components/files/preview/FileTextPreview.test.tsx` | 0 | 4 files / 104 passed（39.30s） | CSV 17 + JSON 11 + 类型口径 65 + 文本通道 11 |
| 3 | `npm run test:raw -- src/components/files` | 0 | 40 files / 444 passed（53.62s） | 上一轮 408/409 的性能用例（25,000 项并发抖动）本次并发下通过，未修改该用例代码 |
| 4 | `node scripts/acceptance-files-structured-preview.mjs` | 0 | 12 PASS / 0 FAIL | 原生 Dev 验收：复用已运行 Vite 1420 + 重建后的 `task-dock.exe` + CDP，隔离数据目录；含「0 工作台直达 files 路由」；证据 `tmp/acceptance/files-workspace/round14/run-20261123-220408/` |
| 5 | `npm run cargo -- test --lib project_workspace_window::` | 0 | 30 passed | 新增 `workbench_tabs_match_frontend_routes`：Rust `WORKBENCH_TABS` 必须与前端 `WORKBENCH_ROUTES` 逐项相等（本轮补 `files` / `life` / `vault` / `capability`） |
| 6 | `npm run cargo -- build` | 0 | 4m05s | 重建 debug 二进制，供原生验收直接请求 `target=files` 复验 |

**失败与修复记录（保留，不刷绿）**

| 现象 | 根因 | 修复 |
|---|---|---|
| 首跑 4 文件 103/104：`FileTextPreview` 的「文件内搜索」用例报找不到 `fw.preview.find` | 我把查找框整体限定在源码模式；Markdown 阅读模式原本支持查找（命中经 `MarkdownView` 高亮） | 改为 `showSearch = markdown || showSource`：Markdown 阅读与所有源码模式保留查找，仅表格/树不显示 |

**新增用例**

| 文件 | 用例数 | 覆盖点 |
|---|---|---|
| `preview/csvParse.test.ts` | 17 | 引号（`""` 还原、引号内分隔符/换行、未闭合不抛错）、分隔符嗅探（tsv 固定 Tab / 分号 / 竖线 / 无候选回退逗号）、表头启发式与手动关闭、参差行、行/列/单元格预算与「恰好等于上限不误报」 |
| `preview/jsonTree.test.ts` | 11 | 对象/数组/标量键与层级、字符串预览带引号、根标量、BOM、空容器、`empty`/`invalid`/`too-large` 错误码与位置、子项/层级/节点预算、`collectContainerPaths` |
| `preview/previewKind.test.ts`（追加） | 2 | `isDelimitedExt` / `isJsonExt` 互不重叠；`jsonc` 不进树形视图但仍可源码预览 |
| `preview/FileTextPreview.test.tsx`（追加） | 5 | CSV 默认表格（表头/行号列/查找框隐藏/只读一次）、表格↔源码切换不重读、表头开关；JSON 默认只展开根→全部展开→收起全部（3/6/1 行）、非法 JSON 回退并有原因、树形按钮禁用 |

**本轮仍未覆盖**：600 行 × 40 列的实际滚动帧率（原生 Dev 验收只记录「出表耗时」1460–1765ms，未做帧率采样）、
3000 节点 JSON 的折叠交互手感、150%/200% DPI 下表格字号与行高、真实超大 CSV（>512 KiB 读取上限前的边界）。
（黏性表头、行号列、600×40 渲染上限与「切源码」提示已在原生窗口用截图取证，见
`docs/acceptance/files-workspace.md §14.7`。）

### 14.6 R14.1 缺陷修复执行记录（2026-11-23）

| 命令 | 工作目录 | 结果 |
|---|---|---|
| `npm run typecheck` | 仓库根 | 首次（23:19）退出码 0。收尾复跑（23:30）全仓出现 2 个**并行任务**错误：`settings/pages/DataBackupSettingsPage.tsx:184`（`'settings' possibly null`，该文件有他人 +5 未提交改动）、`workbench/creative/comic/AssetsPanel.tsx:412`（`renderedPromptSnapshot` 缺失）。`tsc` 输出中 **0 条**命中 `components/files` / `lib/filesWorkspace` / `locales`，即 R14.1 改动本身无类型错误；全仓闸门需待并行任务修正后复跑 |
| `npx vitest run src/components/files/preview src/components/files/FilePreviewPane.test.tsx src/components/files/FilePane.previewSelection.test.tsx` | 仓库根 | 9 文件 **184 passed**（含 6000 行范围一致、大小写开关、inactive 释放、拖拽/pointercancel） |
| 定向复跑：`FilePreviewPane` / `QuickPreviewDialog.preview` / `FilesWorkspacePanel.previewPane` / `previewSelection` / `pathUtils` / `previewRevision` | 仓库根 | 6 文件 **75 passed**（`FilePreviewPane` 单文件后补竞态用例后为 19 passed） |
| `npx vitest run src/components/files` | 仓库根 | 最终 **42 文件 / 470 passed**（29.86s；首轮 469，新增旧请求晚到竞态用例） |
| `node scripts/acceptance-files-r14-1.mjs` | 仓库根 | 原生 WebView2 **8/8 PASS**（`run-20261123-232621`） |

新增/扩展用例（映射既有 Feature ID，不新增 ID）：

| 文件 | 数量 | 覆盖 |
|---|---|---|
| `src/lib/filesWorkspace/previewRevision.test.ts` | 5 | 版本构造、键归一、size / mtime / 路径变化判定 |
| `src/lib/filesWorkspace/pathUtils.test.ts` | +3（共 8） | `isSameOrChildPath` 兄弟目录 / 盘符根 / UNC 根 |
| `src/components/files/FilePane.previewSelection.test.tsx` | 7 | 真实 FilePane：单选/多选/文件夹/筛选/目录切换/mtime 变化/非活动窗格 |
| `src/components/files/FilePreviewPane.test.tsx` | +9（共 19） | inactive 释放与恢复、音频 token 释放、快速切换单播放器、stat 缓存按版本失效、旧请求晚到不覆盖新版本、ARIA、拖拽与 pointercancel |
| `src/components/files/preview/FileTextPreview.test.tsx` | +2（共 14） | 大小写敏感开关、6000 行搜索范围一致性（无假命中 + 范围提示） |
| `src/components/files/QuickPreviewDialog.preview.test.tsx` | +2（共 28） | `fs_open` 失败可读 toast、短时重复失败不重复提示、弹窗保持可用 |

未覆盖（不得据此标 PASS）：150%/200% DPI、多显示器、滚动帧率、干净 `npm run build`、
原生默认程序不可用场景、`FilePane` 页面重新激活强制重列的独立单测（当前由原生验收第 5 项证明）。

### 14.7 候选 Release 包复验（2026-11-24）

验收脚本新增 release 模式：设置 `FW_EXE` 即使用生产 `dist/`、跳过 Vite，可对候选包二进制或已安装副本取证。

| 命令 | 结果 | 证据 |
|---|---|---|
| `$env:FW_EXE='src-tauri\target-integration\release\task-dock.exe'; node scripts/acceptance-files-r14-1.mjs` | **9/9 PASS**；release 模式无 Vite，DPR 1.25；含等长改写 | `tmp/acceptance/files-workspace/round14-1/run-20261124-200607/` |
| `$env:FW_EXE='tmp\acceptance\clipboard-encryption\release-20261124-1958\install\task-dock.exe'; node scripts/acceptance-files-r14-1.mjs` | **9/9 PASS**；已安装副本（0.5.0） | `tmp/acceptance/files-workspace/round14-1/run-20261124-200629/` |

- 包哈希与 `BUILD_INFO.md` 一致；生产 `dist/` 命中 R14.1 文案，确认修复入包。
- 两轮 `summary.md` 均自动记录被测二进制 SHA256 与数据目录，便于复核。
- 未执行：安装/升级/卸载、签名校验；候选包非正式 `buildId`，该结果不替代集成验收。

## 15. R14.2 检查器嵌入目录窗格（2026-11-24）

### 15.1 命令与结果

| 命令 | 工作目录 | 退出码 | 结果 |
|---|---|---|---|
| `npm run typecheck` | 仓库根 | 0 | 无类型错误 |
| `npx vitest run src/components/files` | 仓库根 | 0 | 46 文件 **490 passed**（首轮曾在并行负载下出现 1 例 `FileTextPreview.test.tsx`「6000 行搜索范围」超时，单独复跑 14/14 passed；收尾复跑全绿） |
| `npx vitest run src/components/files/FilePane.inspector.test.tsx` | 仓库根 | 0 | 3 passed（新用例） |
| `npx vitest run src/components/files/FilesWorkspacePanel.previewPane.test.tsx` | 仓库根 | 0 | 9 passed（含 2 例新增） |

### 15.2 新增/扩展用例

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `FilePane.inspector.test.tsx`（新） | 3 | 插槽渲染在 `.fw-pane-body` 内且顺序为「内容列 → 检查器」、不再是 `.fw-pane` 同级节点；无插槽时主体只有内容列；主体宽度经 ResizeObserver 上报给插槽 |
| `FilesWorkspacePanel.previewPane.test.tsx` | +2 | 检查器只进入活动窗格（非活动窗格无 `#fw-preview-pane`）；`fitPreviewPaneWidth` / `previewPaneMaxWidth` 收敛（未实测 / 700px → 360 / 380px → 280 / 1200px → 720 硬天花板） |

### 15.3 静态 CSS 走查（非原生验收）

`tmp/acceptance/files-workspace/round14-2/harness.html` 只加载 `src/styles*.css` + `src/components/files/files.css`
并复刻新结构（窗格卡片 → 标签栏/工具栏 → `.fw-pane-body`（列表 + resizer + 检查器）→ 状态条），
用 Chrome `--headless=new --screenshot` 出图：
`tmp/acceptance/files-workspace/round14-2/harness-both.png`（宽 1200×720 内联 + 窄 760×520 浮层）。
确认：检查器不再有独立外框、分隔线只有一根、状态条横跨整卡、浮层抽屉只在窗格主体内覆盖且不挤压列表。
这是合成 DOM 的样式走查，**不等价**于 WebView2 真机效果。

### 15.4 本轮未覆盖（不得标 PASS）

- 原生 Dev 功能验收：1420 端口上已有非本轮的 dev 实例在运行（窗口标题 `TaskDock CrossTab Dev`），
  未抢占其窗口与数据，故未在真实 WebView2 中走查；DPR/材质/明暗四组合、拖拽手感仍待真机。
- 多窗格（左右/上下/四宫格）切换活动窗格时检查器随窗格搬家的视觉连续性（仅 jsdom 结构覆盖）。
- 干净 `npm run build` 未执行（构建守卫与并行构建占用）。

## 16. R14.2 媒体生命周期、Tab 无障碍与快速预览一致性测试记录（2026-11-24）

### 16.1 命令与真实结果

| 命令 | 工作目录 | 退出码 | 结果 |
|---|---|---|---|
| `npm run typecheck` | 仓库根 | 0 | 无输出、无类型错误（收尾时并行 `novel` 错误已修复） |
| `npx vitest run src/components/files/preview` | 仓库根 | 0 | **8 文件 / 165 passed** |
| `npx vitest run src/components/files/FilePreviewPane.test.tsx src/components/files/FilePane.previewSelection.test.tsx src/components/files/QuickPreviewDialog.preview.test.tsx` | 仓库根 | 0 | **3 文件 / 58 passed**（分别 22 / 7 / 29） |
| `npx vitest run src/components/files`（默认并发） | 仓库根 | 1 | 45/46 文件、489/490：唯一失败为既有 `FileTextPreview.test.tsx`「6000 行搜索范围」`Test timed out in 5000ms`；同文件单独复跑 **14/14 passed** |
| `npx vitest run src/components/files --maxWorkers=2` | 仓库根 | 0 | **46 文件 / 490 passed**（105.91s，消除并行负载抖动后全绿） |
| `node scripts/acceptance-files-r14-1.mjs` | 仓库根 | 0 | 原生 WebView2 **14/14 PASS**，`run-20261124-215806` |

原始输出保存在 `tmp/acceptance/files-workspace/round14-1/run-20261124-215806/`
（`vitest-preview-dir.log`、`vitest-targeted.log`、`vitest-files.log`、`vitest-files-limited.log`、
`typecheck.log`、`acceptance.log`、`summary.md`）。

### 16.2 新增/扩展用例

| 文件 | 数量 | 覆盖 |
|---|---|---|
| `src/components/files/preview/mediaLifecycle.test.tsx`（新） | 6 | 音频/视频卸载时 `pause` + 清 `src` + `load`，token 只释放一次；`play()` reject 清理；版本切换旧 token 释放且新 URL 取到；**50 次版本切换 51 个 token 全部唯一释放**；视频解码错误清理 |
| `src/components/files/FilePreviewPane.test.tsx` | 22 | 两个 tab 都有真实 `tabpanel`、`aria-selected`/`aria-controls`/`aria-labelledby` 双向、非活动 panel `hidden`；ArrowLeft/Right/Home/End/Enter/Space 与焦点一致；详情页激活卸载预览内容、切回只重建一个；页面切走显式 pause/清 src/load |
| `src/components/files/QuickPreviewDialog.preview.test.tsx` | 29 | 含新增：Harness + Escape 关闭弹窗后音频 `pause`/清 `src`/`load`/token 一次 |
| `src/components/files/QuickPreviewDialog.requestIndex.test.tsx`（新） | 3 | request A→B 首次渲染直接用 B 的 foundIndex，不读 A 目录同索引文件；两个目录顺序不同；旧请求晚到不覆盖新内容 |
| `src/components/files/QuickPreviewDialog.revision.test.tsx`（新） | 2 | 目录事件带来新版本仅显示 `fw.preview.staleHint`、不重建播放器；点击刷新后取新 token、旧 token 释放一次、仍只有一个 video、刷新失败保留旧内容 |

### 16.3 断言真实性

- 媒体停止不是「DOM 不存在」：用例 `vi.spyOn(HTMLMediaElement.prototype, "pause"/"load")`，
  验证 `pause` 被真正调用、`removeAttribute("src")`、有源时 `load()`，并断言旧 token 的 release 次数。
- 资源恰好一次：`createPreviewTokenTracker` 的 active/history 集合 + mock IPC 计数；50 次切换断言
  51 个 token 注册、51 次释放，无重复。React StrictMode 下 cleanup 走微任务且 `isConnected=false` 才执行。
- 原生 token 失效：脚本对同一 URL 加 `?probe=<ts>` 绕开媒体缓存，释放前 `loadedmetadata`、
  释放后 `media-error-4`（协议 404）；这是行为证据，不依赖不可写 `__TAURI_INTERNALS__.invoke` 的包装日志。

### 16.4 未覆盖（不得据此标 PASS）

- 150% / 200% DPI、多显示器、滚动帧率。
- 干净 `npm run build` 与 R14.2 新候选包（现有候选包不含本节代码）。
- 原生默认程序不可用 toast。
- 默认全量并发下的 `FileTextPreview` 6000 行超时是既有负载抖动，本轮不改该用例；
  结论采用「单独复跑通过 + `--maxWorkers=2` 全绿」，不把默认并发失败隐藏为通过。

## 17. R14.2 检查器头部与工具栏压缩测试记录（2026-11-24）

用户反馈嵌入后「检查器顶部占位太大、正文被推低」，本轮压 `.fw-preview-pane` 的头部 chrome。

| 项 | 证据 |
|---|---|
| 命令 | `npm run typecheck`（退 0）；`npx vitest run src/components/files/preview src/components/files/FilePreviewPane.test.tsx` → 9 文件 187 用例全绿（含 `FileTextPreview.test.tsx` 14 例、`FilePreviewPane.test.tsx` 22 例）。机器同时跑着 dev 实例，默认并发下曾出现 1 例超时，`--maxWorkers=1` 复跑 187/187 通过 |
| 静态样式走查 | Chrome `--headless=new` 渲染 `tmp/acceptance/files-workspace/round14-2/harness.html`（七组：1200×560 内嵌、404px、760×460 浮层抽屉、280px 下限、520px + 图片 HUD、520px 文本、720px 新上限），输出 `harness-dense.png`；文件信息头为「名称+类型徽标 / 大小·时间 + 截断路径」**两行**，不再出现孤立的「·」行；HUD 的「适应窗口 / 原始比例」在检查器里只剩图标，不再把中文拆成两行 |
| 布局数值 | 同一页面加 `?metrics=1` 用 `--dump-dom` 读 `getBoundingClientRect`：404px 检查器 `HEAD=58 TABS=29 TOOLBAR=39 META=23`，正文起点距顶部 **149px**；520px 与 720px 同为 149px（工具栏一行）；360px 工具栏两行、**180px**；280px 下限 181px |
| 紧凑模式生效边界 | 紧凑规则按宿主类 `.fw-preview-pane` 命中（不用容器查询：检查器宽度是动态的 280-720，`@container ... (max-width: 520px)` 在边界会失效，实测用户窗口下未生效）；快速预览弹窗是 `.fw-preview-dialog`，保持带文字的原样式 |
| 断言真实性 | 测试在 jsdom 里跑，CSS 不参与断言，`FileTextPreview.test.tsx` 既有断言（段按钮可见文字、复制按钮文案、`fw.preview.noMatch`）继续成立；`FilePreviewPane.test.tsx` 22 例未改仍全绿。本轮未新增布局数值断言 |

未覆盖：原生 WebView2 下 720px 上限时的实际观感（静态走查用的是同一份 CSS，但未在真机截图复核）、
150%/200% DPI 下的折行位置、`data-tip` 提示在窄检查器里的定位（`Popover` 适配器未改，风险低）。

## 18. R14.2.1 生命周期、请求身份与检查器多窗格测试记录（2026-11-26）

基线 HEAD `ffdfba6`（本轮收尾时已前移到并行 Agent 的提交，本轮改动全部未提交、未推送）。

### 18.1 命令与真实结果

| 命令 | 工作目录 | 退出码 | 结果 |
|---|---|---|---|
| `npm run typecheck` | 仓库根 | 0 | 无输出（新增 `FilesWorkspacePanel.inspectorPanes.test.tsx` 的 `ReactNode` 返回类型与 `setState` 字段先被此命令拦下并修正） |
| `npx vitest run src/components/files/preview/mediaLifecycle.test.tsx src/components/files/FilePreviewPane.test.tsx src/components/files/QuickPreviewDialog.requestIndex.test.tsx src/components/files/QuickPreviewDialog.revision.test.tsx` | 仓库根 | 0 | **4 文件 / 45 passed**（FilePreviewPane 23、mediaLifecycle 12、requestIndex 7、revision 3），Duration 31.23s |
| `npx vitest run src/components/files/FilesWorkspacePanel.inspectorPanes.test.tsx` | 仓库根 | 0 | **1 文件 / 5 passed**（992ms） |
| `npx vitest run src/components/files --maxWorkers=2` | 仓库根 | 0 | **47 文件 / 513 passed**（132.63s；上一轮同命令为 46/490，增量即本轮 1 个新文件 + 23 个用例） |

原始输出：`tmp/acceptance/files-workspace/round14-2-1/run-20261126-192446/`（`vitest-targeted.log`、
`vitest-files.log`）。默认全并发下 `FileTextPreview.test.tsx`「6000 行搜索范围」仍有 5s 超时的历史抖动，
本轮结论只采用定向复跑与 `--maxWorkers=2` 全绿，不把默认并发结果改写为通过。

### 18.2 新增/扩展用例

| 文件 | 数量 | 覆盖 |
|---|---|---|
| `src/components/files/preview/mediaLifecycle.test.tsx` | 12（+6） | 卸载 `pause`+清 `src`+`load` 且 token 一次；NotSupportedError / `error` 事件均释放当前 token 且之后卸载不重复释放；失败后重试「旧释放一次、新登记一次」；失败后快速关闭恰好一次；**50 次失败/重试每 token 只释放一次**；play pending 时用户暂停（AbortError 不报错）与切换文件（旧 Promise 不污染新实例）；版本切换与 50 次切换的唯一释放；视频解码失败释放 |
| `src/components/files/QuickPreviewDialog.requestIndex.test.tsx` | 7（重写，原 3） | A→C→关闭→重开 A 首帧即 A 指定文件；同文件连续打开两次各自从该文件开始且请求内左右切换可用；目录列表重排后仍落到目标；同名文件不同目录不串；目标版本变化按新 size/mtime 读取；快速切换请求首帧与终态只属 B；旧请求 IPC 晚到不覆盖 |
| `src/components/files/QuickPreviewDialog.revision.test.tsx` | 3（+1） | 新增「切换目录后同名文件」：上一目录 listing 不参与新目录 stale 判定；刷新失败保留旧内容且不产生第二个播放器 |
| `src/components/files/FilesWorkspacePanel.inspectorPanes.test.tsx`（新） | 5 | 真实 `FilesWorkspacePanel`+真实 `FilePreviewPane`+真实媒体组件（`./FilePane` 用桩件复刻「拿到 `renderInspector` 才渲染插槽 + 点击先 `setActivePane` 再上报选择」契约）：检查器只在活动窗格、切到右窗格后旧实例卸载且旧媒体 `pause`/token 释放、右侧显示自己的文件；切回左窗格播放器与检查器仍各 1；只切活动窗格不重选时插槽跟随并显示该窗格空选择；宽度仍来自 store 且切换后不变；拖拽中切换活动窗格不残留 `ui-resizer-dragging` |
| `QuickPreviewDialog.test.tsx` / `.lifecycle.test.tsx` / `.preview.test.tsx` | 不变（仅 helper） | 事件 detail 增加自增 `requestId`，与新的必填字段契约对齐 |

### 18.3 断言真实性

- **token 恰好一次**：`createPreviewTokenTracker` 的 active/history 集合 + mock IPC 计数；「失败后关闭」
  用例断言 release 调用 1 次（不是「元素消失即算释放」）。
- **play Promise 分类**：用 `new DOMException("...", "AbortError")` 模拟用户暂停产生的中断，断言不出现
  `PreviewError`；真实解码失败用 `NotSupportedError` 与 `error` 事件两条路径分别覆盖。
- **请求身份**：断言「首帧就渲染目标文件」，即不依赖 `useEffect` 到达后的第二轮渲染；旧请求晚到用
  受控 promise 延迟 resolve，断言不覆盖新内容。
- **多窗格**：桩件 `FilePane` 只有在收到 `renderInspector` 时才渲染 `#fw-preview-pane`，因此「检查器
  数量恒为 1」是插槽契约的真实结果，不是快照巧合；`getByRole("separator")` 会同时命中分栏分隔线，
  该用例改用 `document.querySelector(".fw-preview-resizer")` 精确定位。

### 18.4 未覆盖（不得据此标 PASS）

- 原生浮层的「点击外部关闭」行为、200%/150% DPI、多显示器跨屏拖动。
  （R14.2.2 已由 `round14-2-2/probe/probe-overlay.mjs` 取证：现状不实现「点击外部关闭」，
  外部点击会照常作用于下面的列表；见 `docs/features/files-workspace.md §11.2`。）
- 音频真实播放中断（设备被占用/系统媒体键）造成的 `AbortError`，单测用构造异常覆盖，未做真机拔设备。
- 全量默认并发（不加 `--maxWorkers=2`）的既有 `FileTextPreview` 抖动未修。

## 19. R14.2.2 音频错误分类与验收指纹测试记录（2026-11-26）

取证时 HEAD 为 `c91d3d5`（用户给出的基线 `081f46e` 已被并行 Agent 的提交超越）；工作区含其他 Agent
的 49 项在途改动，本轮所有改动**未提交、未推送**。源码快照指纹见
`tmp/acceptance/files-workspace/round14-2-2/run-20261126-211454/source-fingerprints.txt`
（例：`FileAudioPreview.tsx` SHA256 `8F261C53…8A1BE8`，`mediaLifecycle.test.tsx` `91AD3B8A…F2A6ED`）。

### 19.1 命令与真实结果（本轮实际执行，退出码取自进程）

| 命令 | 工作目录 | 退出码 | 结果 |
|---|---|---|---|
| `npm run typecheck` | 仓库根 | 0 | 无输出；日志 `run-20261126-211454/typecheck.log`（含 started/finished 与 exit=0） |
| `npx vitest run src/components/files/preview/mediaLifecycle.test.tsx` | 仓库根 | 0 | **1 文件 / 20 passed**，Duration 31.63s |
| `npx vitest run src/components/files/QuickPreviewDialog.requestIndex.test.tsx` | 仓库根 | 0 | **1 文件 / 7 passed**，Duration 5.85s |
| `npx vitest run src/components/files/QuickPreviewDialog.revision.test.tsx` | 仓库根 | 0 | **1 文件 / 3 passed**，Duration 4.68s |
| `npx vitest run src/components/files/FilesWorkspacePanel.inspectorPanes.test.tsx` | 仓库根 | 0 | **1 文件 / 5 passed**，Duration 8.71s |
| `npx vitest run src/components/files --maxWorkers=2` | 仓库根 | 0 | **47 文件 / 521 passed**，Duration 88.08s（R14.2.1 同命令为 47/513） |

原始输出：`tmp/acceptance/files-workspace/round14-2-2/run-20261126-211454/`（`vitest-*.log`、
`typecheck.log`、`source-fingerprints.txt`、`git-head.txt`、`git-status.txt`）。

**本轮修掉的两处「看起来是缺陷」的现象，都按实测归因，不改写结论**：

- `FileAudioPreview.tsx` 首版把映射表写成 `Record<AudioPlayFailure, string>`，`t()` 的 key 是字面量联合，
  `npm run typecheck` 报 `TS2345`（exit 2）。改为
  `as const satisfies Record<AudioPlayFailure, string>` 收窄后 exit 0。
- 该文件首次全量跑出 `2 failed | 18 passed`，失败两条均为 `Test timed out in 5000ms`；同机同时有
  另一条 `tsc --noEmit` 在跑。单独复跑该用例 229ms 通过，`--maxWorkers=2` 全量 521 passed 亦通过，
  因此判定为并发负载下的超时抖动，不是断言失败。两条 50 次串行循环用例现各自声明 `{ timeout: 20_000 }`
  （只放宽该用例自身的时限，断言与步骤未改），避免后续在负载下误报。

### 19.2 新增用例（`mediaLifecycle.test.tsx`，12 → 20）

| 用例 | 覆盖 |
|---|---|
| `NotAllowedError：显示播放被策略阻止的提示，并释放当前 token` | `NotAllowedError` → `fw.preview.playbackBlocked`，token 释放一次，`audio` 元素被移除 |
| `NotSupportedError：显示格式/解码错误提示（与权限阻止区分）` | 与 `blocked` 文案区分，走 `format` 档 |
| `EncodingError：同样归为格式/解码错误` | `EncodingError` → `format` |
| `普通 Error（无 name）：给通用播放失败反馈，不再静默吞掉` | 未识别异常 → `fw.preview.playbackError`（旧实现会静默） |
| `AbortError（元素仍挂载且未暂停）：不显示错误、不动 token` | 正常中断 → `null`，不 alert、不释放 |
| `已卸载元素的晚到 rejection：不报错、不重复释放` | 卸载后 reject → 无 alert，释放仍为 1 次 |
| `新媒体实例存在时旧 rejection（普通 Error）到达：不污染新实例` | 旧 Promise 不清新媒体，`src` 保持新 URL，只释放旧 token |
| `失败 → 重试 → 关闭：两个 token 各释放一次，无泄漏` | 失败/重试/关闭三段路径的释放集合精确等于两个 URL |

既有 12 例（卸载释放、`error` 事件、失败后重试/关闭、50 次失败重试、暂停/切文件的旧 Promise、
版本切换、视频解码失败）保持不变。

### 19.3 断言真实性

- 测试的 `useLocale` mock 让 `t(key)` 直接返回 key 字符串，所以断言是 `fw.preview.playbackBlocked`
  这类稳定 key，而不是中文文案；文案改动不会让断言变成「假通过」。
- 「释放恰好一次」用 bridge mock 的调用数组断言（`released` 精确等于 `["media://audio-t1","media://audio-t2"]`），
  不是「元素消失即算释放」。
- 「旧 Promise 不污染新实例」断言新 `src` 仍为 `media://audio-new2` 且只释放旧 token，不是只看有没有 alert。
- 覆盖优先级：`el.error` 有码时按码判，元素无 `MediaError` 才看 rejection 的 `name`；`AbortError`
  即使元素仍挂载也归 `null`。

### 19.4 未覆盖（不得据此标 PASS）

- **系统策略真实拒绝**未复现（系统音频输出被禁用/自动播放策略）；单测用构造 `DOMException` 覆盖分类，
  原生侧用注入 rejection 做端到端（见 §19.5），两者都不等于系统级拒绝。
- 视频侧仍用 `fw.preview.playbackFailed` 单一文案，本轮未做视频三档分类（保持既有行为）。
- 200%/150% DPI、多显示器下的浮层几何未走查（仅 1200×760 CSS px 视口）。
- 全量默认并发（不加 `--maxWorkers=2`）未作为通过依据。

### 19.5 风险处置阶段的补充验证（2026-11-26 晚）

三段风险处置都已跑出真实结果，不是「改完即认为成立」：

| 处置项 | 验证方式 | 真实结果 |
|---|---|---|
| `resizeWindow` 加固 | 先跑 D（`run-20261126-222938`）暴露缺陷，再加固后跑 E（`run-20261126-223246`） | D：窗口已到 1400×820，但窗格实测 973（=1200 宽时的旧布局）→ 18/19；加固后 E：19/19，第 15 项窗格 1173、检查器 720 |
| HEAD 起止监控 | E 的 `provenance.json` | `headAtStart=headAtEnd=6656f51`、`headChanged=false`、`headNote=运行期间 HEAD 未变化` |
| `NotAllowedError` 原生端到端 | 注入式探针 v3（`probe-play-blocked3.mjs`） | 3/3 通过：三档文案分别渲染、音频元素卸载、token `ok→media-error-4`、重试重新取得 token |

v3 之前的两条探针失败并保留为反例（v1 等音频播完后 `isActive` 仍为 true；v2 的事件被 `FilePane` 的
「目标已在 `selectedPaths` 里」条件丢弃）。**这些反例说明：不能把「探针没跑出来」直接记成被测代码有问题，
也不能反过来把注入式通过当成系统级通过。**

## 20. Phase 1A：12 个 P0 原生验收脚本测试记录（2026-11-27）

### 20.1 命令与真实结果

| 命令 | 退出码 | 真实输出摘要 | 证据 |
|---|---|---|---|
| `npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore*.ts --maxWorkers=2` | 0 | `Test Files 73 passed (73)` / `Tests 866 passed (866)` / 79.40s | `tmp/acceptance/files-workspace/phase1-baseline/vitest-files-baseline-2.log` |
| `npx vitest run src/lib/filesWorkspace/columnWidths.test.ts` | 0 | `Tests 11 passed (11)` | `phase1-baseline/vitest-columnWidths-fixed.log` |
| `$env:FW_ROUND="phase1a"; $env:FW_VITE_PORT="1420"; $env:FW_TYPECHECK="1"; node scripts/acceptance-files-phase1a.mjs` | 0 | `PASS 11 / FAIL 0`；原生 WebView2；HEAD `2f2c36a`；二进制 SHA `D6DC5404…` | `tmp/acceptance/files-workspace/phase1a/run-20261127-211803/` |
| 同脚本上一轮（未开 typecheck） | 0 | `PASS 11 / FAIL 0` | `phase1a/run-20261127-211617/` |

`typecheck`（脚本内 `FW_TYPECHECK=1` 触发 `npm run typecheck`）exit 2，唯一报错是并行任务的
`src/workbench/creative/game/GameContentDialog.test.tsx`（`itemExists` 可选性），与文件工作区无关；
本轮不修他人代码，日志原样保留。

### 20.2 新增脚本与用例

`scripts/acceptance-files-phase1a.mjs`（新建，约 1.9k 行）：复用 R14.2.2 的 CDP 附着、Vite 启停、隔离
`TASK_DOCK_DATA_DIR`、provenance（HEAD 起止 / 差异 SHA / 二进制 SHA / typecheck）；新增：

- 夹具：`many-1000` / `many-5000` / `many-25000`（幂等 marker，条目被搬走后重建）、每次运行重建的
  `paste-target` / `paste-target-2`、`07-tone.wav` / `08-long.txt` / `09-live.txt`。
- 11 个用例：布局恢复、导航、选择、框选、25k 首屏/虚拟化/加载更多提示、复制/剪切/粘贴、跨窗格拖拽、
  搜索条件、内嵌检查器、操作预演、剪切横幅与取消（映射见 `docs/acceptance/files-workspace.md §19.3`）。
- 断言全部落在真实 DOM 类名/文本与磁盘 `fs_stat`/`fs_list_dir`，未使用 mock；`fs_stat` 按真实契约传
  `paths: string[]` 并校验返回数组。

### 20.3 断言真实性

- 拖拽：拖拽中检查 `.fw-drop-center` 出现，松开后以磁盘状态判定“源消失 + 目标存在”，不只看 toast。
- 粘贴：复制与剪切分别落到两个空目录，避免“复制产生的同名文件”把剪切冲突混进结论。
- 检查器：必须等到正文出现「第 1 行」才算通过（444 KB 文本异步读取，面板先出现不算）。
- 25k：只声明首屏时间、DOM 行上限与分页提示，不声称逐页加载到 25000 项。

### 20.4 未覆盖（不得据此标 PASS）

- 25k 逐页 `加载更多` 到末尾、5k 数据集未单独断言。
- OLE 系统拖入、系统剪贴板互通、DPI 150%/200%、多显示器、真实滚动帧率。
- Release `buildId`、安装包、升级/卸载、签名；本轮只有 Dev 结论。

## 21. Phase 1B：原生验收脚本（2026-11-27）

### 21.1 脚本与前置

`scripts/acceptance-files-phase1b.mjs`（新建）：复用 Phase 1A 的 CDP、Vite 启停、隔离
`TASK_DOCK_DATA_DIR` / `WEBVIEW2_USER_DATA_FOLDER`、provenance 与截图输出；新增
`task-dock.exe` 进程守卫（已有实例直接 `ENVIRONMENT BLOCKED`，避免单实例转发到现有数据目录）。

计划 12 项：工作区就绪、常驻摘要单选/多选、属性/多选摘要入口、目录注册表
预填/登记/可用徽标/工作区打开/移除不删磁盘、`project_folders_list` 冒烟、输入即搜、运行期错误、全量 `tsc`。

### 21.2 真实结果

| 命令 | 退出码 | 真实输出摘要 | 证据 |
|---|---|---|---|
| `node --check scripts/acceptance-files-phase1b.mjs` | 0 | 语法检查通过 | — |
| 首次 `node scripts/acceptance-files-phase1b.mjs` | 2 | `PASS 0 / FAIL 1`；`ENVIRONMENT BLOCKED：已有 task-dock 实例`；未进入原生用例 | `tmp/acceptance/files-workspace/phase1b/run-20261127-233755/` |
| 关闭现有实例后 `node scripts/acceptance-files-phase1b.mjs` | 0 | **PASS 12 / FAIL 0**；原生 WebView2；视口 1200×760，DPR 1.25；HEAD `f2afe74`；二进制 SHA `D8404BD6…`；typecheck exit 0 | `tmp/acceptance/files-workspace/phase1b/run-20261128-081907/` |

第二轮两处脚本修正后通过：用例 1 先等待 `.fw-row` 渲染再取目录名；用例 4 改用 Ctrl+点击第二行形成多选，
避免 Shift+点击在真实 WebView2 中未形成范围选择。

**仍未覆盖**：字节进度 UI 的压力式复制（由 `operationProgress` / `OperationQueueBar` 单测覆盖）、
项目目录管理 UI、真实 Windows 属性页/系统打开弹窗、DPI/多显示器。`FW-INFO-001` / `FW-WORKSPACE-001` /
`FW-SEARCH-003` 仍不得写成 `PASS`。

### 21.3 Phase 1B W2 增量（2026-11-28）

本轮新增/修改：

| 类型 | 命令/文件 | 退出码 | 结果 |
|---|---|---|---|
| Rust 单测 | `target/debug/deps/task_dock_lib-bfcab5485cff9e31.exe fsops::tests`（11:02 构建） | 0 | 30/30；含新增暂停/恢复/取消唤醒/失败项提取用例 |
| Rust 编译 | 同工作树调试二进制与 lib 测试二进制 | 0 | 均于 11:02 前后构建成功，原生验收执行了 `fs_job_retry`/暂停恢复；独立 `cargo check --lib` 因共享 `target` 被并行 Agent 占用（`Blocking waiting for file lock`）未取得结果 |
| 前端单测 | `fileJobs.test.ts` | 0 | 11/11（暂停/继续/重试） |
| 前端单测 | `searchSources.test.ts` | 0 | 3/3 |
| 前端单测 | `persist.test.ts` / `useFilesWorkspaceStore.test.ts` / `FileList.scroll.test.tsx` | 0 | 20/46/11 |
| 前端单测 | `WorkspaceSearchDialog.test.tsx` / `OperationQueueBar.test.tsx` | 0 | 2/2 / 2/2（含重试 UI 用例） |
| 前端单测 | `FilePane.*.test.tsx` 6 文件 | 0 | 49/49 |
| 前端单测 | `FilesWorkspacePanel.*.test.tsx` 8 文件 | 0 | 72/72 |
| 类型检查 | `npx tsc -p tmp/tsconfig.files-workspace.json --noEmit` | 0 | 文件工作区定向检查通过 |
| 类型检查 | `npx tsc --noEmit` 全量 | 0 | 最终单独复跑通过；验收运行期间命中并行 `workbench/creative/development` 未使用变量（并行编辑窗口） |
| 脚本语法 | `node --check scripts/acceptance-files-phase1b.mjs` | 0 | 通过 |

原生尝试：`run-20261128-101031` 记录 `ENVIRONMENT BLOCKED：已有 task-dock 实例`（并行 Agent 的
`target-w5b-isolated` 实例正在运行），未进入新用例，不得据此标原生 PASS。

`run-20261128-103006` 在实例退出后复跑：业务用例 1–11 全通过（含第 11 项滚动持久化，reload 前后
`scrollTop=420`、首行 `scroll-0003.txt` 一致），运行期 `pageerror/console.error` 为 0；脚本整体
`PASS 12 / FAIL 1`，唯一失败为全量 `tsc` 命中并行任务错误。

`run-20261128-105953` 最终复跑 **PASS 15 / FAIL 0**（typecheck exit 0）：500 个 1 MiB 文件复制任务
暂停在 `paused/1`，700ms 后状态与计数不变，继续后 `completed`；含不存在路径的复制任务得到
`partial` 与失败项报告，`fs_job_retry` 生成新 `jobId` 的新任务。此前 `run-20261128-104539` /
`run-20261128-105053` 业务 1–13 也全通过，但全量 `tsc` 曾在运行窗口命中并行任务
`BuildTracePanel.tsx` / `AgentsPanel.tsx` 未使用变量；并行编辑停止后单独检查与最终运行均为 0。
HEAD `e7e9001`，二进制 SHA256
`0735A0F972C49BC9AF5A105A2D81F34D893056165BE707420326D8C34F2CA631`，视口 1200×760 DPR 1.25。

脚本已增加第 11 项滚动持久化（60 个 `scroll-*.txt` 夹具、滚动 420px、等待防抖落库后 reload），
第 12/13 项覆盖暂停门控与重试任务生成。

### 21.4 系统动作收口（2026-11-28）

- 开启 `FW_SYSTEM_ACTIONS=1` + `FW_ALLOW_PARALLEL_ISOLATED=1` 后，脚本第 14–17 项通过
  `win32-window-probe.ps1` 枚举真实 HWND、截图并关闭：属性页（`#32770`）、
  真实打开方式（`class="Open With"`、无标题、448×624）、资源管理器 `CabinetWClass`
  且 `/select` 选中目标、Windows Terminal `CASCADIA_HOSTING_WINDOW_CLASS`。
- 打开方式最终实现为官方 `SHOpenWithDialog`：`OPENASINFO` 使用 UTF-16 路径，
  `OAIF_ALLOW_REGISTRATION | OAIF_EXEC`；命令先返回 IPC，约 800ms 后经
  `run_on_main_thread` 进入系统模态循环，owner 优先取当前进程前台窗口。
  验收脚本为属性页安全截图、用例 14/15 间隔 2500ms、打开方式等待 20s。
- 探针修正：`list` 会显式补入前台 `class="Open With"` 窗口，验收仅在该 class 且尺寸
  ≥300×300、截图存在时判定通过；`Open With Dummy Window Class For Interim Dialog`
  （159×27、标题「选取应用」）不是通过证据。
- **此前 `run-20261128-140252` / `140502` 的打开方式 PASS 是假阳性**：截图仅 1447 字节、
  159×27 的 dummy 标题条，真实对话框未显示；这两次的系统动作结论除打开方式外仍有效，
  打开方式条目已作废。
- 当前有效证据：二进制 SHA256 `EA591D748116F8172894FCCDDC82A50EB9AB5ED7667F9439EC52EFFDED5ABC4E`
  上 `run-20261128-160742` **PASS 19 / FAIL 0**，含全量 `tsc --noEmit` exit 0；打开方式
  真实窗口 `hwnd=9111480`、448×624、截图 149212 字节，`closeSent=true/gone=true`。
  证据见该运行目录 `screenshots\14-*.png`–`17-*.png` 与 `summary.md`。
- 仍为 Dev 原生验收：没有 Release `buildId`，不证明安装包/升级/卸载，也不升 Registry `PASS`。

### 21.5 移除预览检查器浮层并修正工具栏响应式（2026-11-28）

- 反馈：13/24 寸常见窗口的双窗格各约 500–700px，检查器仍会变成浮层遮住文件列表；
  同一窗口下工具栏仍显示全部文字按钮，最右侧「预览面板」被窗口裁切。
- 修改一：彻底删除检查器 `overlay` / `is-overlay` / `previewPaneOverlay` 分支，
  `FilePreviewPane` 始终渲染拖拽条与内联宽度；`.fw-pane-body` 不再为浮层保留 `position:relative`。
- 修改二：工具栏容器查询 `fw-page` 的折叠阈值由 980px 提高到 1240px；`≤1240px` 隐藏按钮文字、
  模板/保存为模板入口，预览开关保留眼睛图标，动作由 `data-tip` / 更多菜单补足。
- 单测：`FilesWorkspacePanel.previewPane.test.tsx` 断言 320/400/527px 均返回内联列宽，
  `FilePreviewPane.test.tsx` 删除「抽屉不渲染拖拽条」；与 `inspectorPanes`、`FilePane.inspector`
  共 4 文件 **40 passed**（exit 0；原 41 例减去已删除的抽屉用例）。`npm run typecheck` exit 0。
- 原生 Dev 证据（13 寸 150% DPI 等价宽度）：CDP viewport **1222×827**、物理截图
  **1528×1034**、左右双窗格；活动窗格 **558px**、`fw-pane-body` **556px**、检查器 **280px**，
  `class="fw-preview-pane"`（无 `is-overlay`），8px 拖拽条存在。
- 工具栏实测：`fw-toolbar-actions` 的 `clientWidth=scrollWidth=419`，预览按钮右缘 **1174px**，
  工具栏右缘 **1221px**；按钮文字 `display:none`，未再裁切。
- 证据：`tmp/acceptance/files-workspace/inline-preview-20261128/after-1222.png`（1528×1034，
  物理 DPI 截图）与同目录 `summary.md`；另保留 606px 窗格回归图 `after-606.png`。
- 仍为 Dev 证据，无 Release `buildId`；极窄窗格（320/400px）没有独立原生回归，按内联最小 280px
  继续压缩相邻列表，不再浮起。

### 21.6 文件底栏合并计数与摘要（2026-11-28）

- 反馈：窗格底部「选择一个文件查看摘要」单独占一行，下面才是「107 项」，白耗一行高度。
- 修改：`FilePane` 把 `DetailsSummary` 与 `.fw-pane-status` 包进 `.fw-pane-footer`；计数在左、
  摘要紧随右侧，共用一条上边框；摘要区域 `flex:1 1 auto` 并保留截断，详细信息按钮仍靠右。
- 单测：`DetailsSummary.test.tsx` 3 例 + 预览/检查器相关 4 文件，共 **5 文件 / 44 passed**；
  `npm run typecheck` exit 0。
- 原生 Dev 测量（CDP viewport **1018×827**、DPR 1.25）：底栏高 **26px**（原两行约 46px），
  `.fw-pane-status` 起点 **x=96**、`.fw-details-summary` 起点 **x=138**，摘要位于「107 项」右侧；
  选中文件时计数区宽 82px、摘要区宽 806px，文件名/类型/大小/时间与「详细信息」按钮同一行。
- 证据：`tmp/acceptance/files-workspace/inline-preview-20261128/footer-after.png`（空态）、
  `footer-selected.png`（选中态）、`after-footer-1018.png`（整窗）。
- 仍为 Dev 证据；未单独验证双窗格 558px 下长文件名的截断效果。

### 21.7 顶栏垃圾桶拖放回收站与工具栏去重（2026-11-28）

- 需求：在文件工作区页面内增加垃圾桶，文件拖到垃圾桶后移入 Windows 回收站，不做永久删除；
  同时继续压缩工具栏占位。
- 修改：新增 `.fw-trash-drop`（顶栏 30×30 虚线按钮，点击打开回收站，拖拽悬停高亮）；
  `FwDropZone` 增加 `trash`，拖拽 ghost 显示「移入回收站 N 项」；落点由面板统一调用
  `fsDeleteJobStart(paths, false, op.id)`，完成后刷新父目录并给出「已移入回收站」结果。
  顶栏固定「保存为布局模板」按钮移除，保留「更多」菜单与布局抽屉入口；撤销/重做历史组也从固定
  工具栏收进「更多」菜单，「打开文件夹」「布局」在 `≤1240px` 只留图标（`aria-label`/`data-tip` 保留），
  页名在 `≤760px` 视觉隐藏但保留读屏文本。
- 单测：`interactions.test.ts`、`TrashDropTarget.test.tsx`、`FilesWorkspacePanel.dragLifecycle.test.tsx`
  与底栏/预览相关 5 文件，共 **8 文件 / 93 passed**；最终版全量 `src/components/files`
  **52 文件 / 539 passed**（`--maxWorkers=2`，19:30，日志 `vitest-files-all-final3.log`）。按本任务
  文件范围运行的 `tsc -p tmp/tsconfig-trash.json` 最终 exit 0（`typecheck-trash-final3.log`）。
  全量 `npm run typecheck` 被并行任务 `CaptureAttachmentStrip.tsx` 的 2 条 inbox 类型错误阻断，
  本任务文件无报错。
- 原生 Dev（CDP viewport **1200×760**、DPR 1.25、数据目录 `tmp/debug/trash-drop`）：
  工具栏动作组最终 **298.4px**，栏高 **48.8px**（原两行 84.8px，单行省 36px）；标题组 201.6px、
  文件/回收站切换 126.6px，页面名视觉宽度 1px 但文本仍是「文件工作区」。垃圾桶 30×30，
  位于 `x=814.4,y=65.8`，未越过动作组右缘 `879.2`，无裁切。
  拖动 `drag-me-2.txt` 到垃圾桶上方时 class 为 `is-armed is-over`，ghost 文案「移入回收站 1 项」；
  松手后列表从 2 项降为 1 项，Toast「已移入回收站 1 项」，文件夹内文件消失。单行布局后再次用
  `drag-me-3.txt` 复测：悬停仍为 `is-armed is-over` + 「移入回收站 1 项」，松手后仅剩 `keep-me.txt`。
- 回收站复核：`drag-me.txt`（20 B）、`drag-me-2.txt`（27 B）与 `drag-me-3.txt`（26 B）均出现在
  `D:\$RECYCLE.BIN\S-1-5-21-...`（第三项 `$RBP76AN.txt`），证明是 `permanent=false` 的回收站语义，
  而非永久删除。
- 首轮原生发现：悬停垃圾桶时 ghost 仍走目录 `targetDir` 校验，错误显示「无法投递」；
  已在 `FwDragGhost` 增加 `trash` 分支并补单测，第二轮截图与文案通过。
- 回归修正：`FilesWorkspacePanel.quickTemplates.test.tsx` 的 CSS 断言仍写旧 980px 阈值，与当前
  1240px 容器查询不一致；改为 1240px 后全量 files 测试转绿。
- 证据：`trash-toolbar-one-row.png`（单行工具栏 48.8px）、`trash-drag-over-2.png`（悬停高亮 + ghost）、
  `trash-empty.png`（空态顶栏）、`trash-after-drop.png`（投放后列表/Toast，拍摄于单行工具栏定稿前，
  行为一致，最终布局以 `trash-toolbar-one-row.png` 为准）；仍为 Dev 功能证据，无 Release `buildId`。
  最终全量日志 `vitest-files-all-final3.log`、`typecheck-trash-final3.log`。

### 21.8 网格三档、视图下拉与表头排序（2026-11-28）

- 范围：`FileList.tsx`、`FilePane.tsx`、`files.css`、`persist.ts`、`useFilesWorkspaceStore.ts`、
  `FileList.layout.test.tsx`、`FileList.marquee.test.tsx`、`FileList.scroll.test.tsx`、
  `FilePane.selection.test.tsx`、`persist.test.ts`、`useFilesWorkspaceStore.test.ts`。
- 定向单测（`npx vitest run <6 文件> --maxWorkers=2`）：**6 文件 / 121 passed**，exit 0
  （`vitest-viewgrid-targeted-final.log`）。覆盖：表头右侧箭头与回调、四档下拉、大网格 208×232、
  小/中/大卡片尺寸、网格框选按档位几何、默认网格行高 168+10、`gridSize` 合法透传与非法丢弃、
  新标签默认 medium、`large` 持久化/恢复 round-trip。
- 文件工作区全集（`src/components/files` + `src/lib/filesWorkspace` +
  `src/store/useFilesWorkspaceStore.test.ts`，`--maxWorkers=2`）：**81 文件 / 880 passed**，exit 0
  （`vitest-files-viewgrid-full-final2.log`）。stderr 只有 jsdom 的 `HTMLMediaElement.pause/load`
  “Not implemented”，与既有媒体用例一致，不是失败。
- 类型检查：`npx tsc --noEmit` exit 0（`typecheck-viewgrid-final2.log`）。
- 原生 Dev（`src-tauri/target/debug/task-dock.exe` + Vite 1421 + CDP 9334，数据目录
  `tmp/debug/viewgrid2`，viewport **1200×760**、DPR 1.25，检查器内联 280px 打开、文件内容区约 330px）：
  - 下拉菜单四项「列表 / 网格·小 / 网格·中 / 网格·大」；触发按钮 `.fw-view-trigger` 存在，
    `aria-label=视图模式`；菜单项带尺寸说明。证据 `final-1200-view-menu.png`。
  - 三档卡片实测 `104×116` / `144×160` / `208×232`，行槽同高；317px 网格 clientWidth 下列数分别为
    2 / 2 / 1（小档 104×2+8=216，中档 144×2+10=298，大档 208×1=208；均未横向溢出）。
    `gridStyle=null` 说明宽高由 `.fw-cell` 内联而不是整格硬编码。证据
    `final-1200-grid-small|medium|large.png`、`viewgrid-final-metrics.txt`。
  - 表头四列是 `.fw-head-sort` 按钮（DOM 4 个）；名称当前列 `aria-pressed=true` 且
    `class=...is-sorted`，非当前列箭头低透明度。点击「修改日期」后首行为最新
    `viewgrid-list-default.png / 2026-11-28 19:48`、箭头向下；再点同一列变升序，首行
    `trash-after-drop.png / 2026-11-28 18:50`，`aria-pressed` 仍为 true。证据
    `final-1200-sort-modified.png`、`final-1200-sort-modified-asc.png`。
  - ARIA 复核：`.fw-list-head` 的父级是 `.fw-body`（无 `role`），表头不是 listbox 子项；
    `[role=listbox]` 是 `display:contents` 的包装，位于表头之后。`viewgrid-list-aria.png`。
- 未覆盖/仍为 Dev：
  - 只测 1200×760 一个窗口宽度；320/400px 未单独跑（按本任务口径仅兜底）。
  - 跨 `gridSize` 的重启滚动锚点未验证像素级精确；三档缩略图内存/并发峰值未单独测量。
  - 未在双窗格 558px 下逐一截图三档；均为 Dev 证据，无 Release `buildId`。
- 日志/证据目录：`tmp/acceptance/files-workspace/inline-preview-20261128/`。

## 22. 文件工作区 P0 功能正确性整改测试（2026-11-28）

### 22.1 执行记录

- 工作目录：`D:\Develop\task_dock`；任务开始时 HEAD `ab923a5`，测试时 HEAD `5c53e81`，记录时 HEAD `e387f71`（共享工作树期间由其他任务连续提交推进），本任务改动仍未提交。
- `npm run typecheck`：exit 0；日志 `tmp/acceptance/files-workspace/p0-fix-20261128/typecheck.log`。
- 文件工作区前端全集
  `npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=2`：
  **82 文件 / 890 tests passed，0 failed**，exit 0；日志 `vitest-files-subset-final.log`。
- `FilesWorkspacePanel.dragLifecycle.test.tsx`：**33 passed**，覆盖删除三入口、Ctrl+A 多页/Ctrl+C/Delete、
  预演门禁、预演后源消失与目标新增冲突；日志 `vitest-panel-final.log`。
- `FilePane.deleteConfirm.test.tsx`：**3 passed**；日志 `vitest-fp-delete-retry.log`。
- Rust：`npm run cargo -- test --lib fsops` **67 passed / 0 failed / 3393 filtered**，exit 0；
  `npm run cargo -- test --lib file_workspace` **115 passed / 1 ignored / 0 failed / 3344 filtered**，exit 0；
  日志 `src-tauri/tmp/p0-fsops-lib-test.log`、`src-tauri/tmp/p0-file-workspace-test.log`。
- 完整前端 `npm test -- --maxWorkers=4`：**505 文件 / 7022 tests，493 文件 / 6995 tests passed，12 文件 / 27 tests failed**，exit 1；
  失败集中在导航显隐契约、通知 Token、帮助中心、PowerShell 脚本、全局样式/布局契约与小说发布面板，
  没有 `src/components/files` / `src/lib/filesWorkspace` 用例失败；日志 `vitest-full-final.log`。
  非本任务范围存在并行改动导致的失败，按实际日志单独登记，不计入本任务通过结论。

### 22.2 覆盖矩阵

| 缺陷 | 主要用例 |
|---|---|
| A 删除后选择 | 全部成功、部分失败、全部失败、报告缺失、报告条目为空、大小写/分隔符差异、Tap 取消、垃圾桶取消/部分完成 |
| B Ctrl+A | `C:\` 根目录、普通目录、UNC、多页去重、超过页数/条目上限、读取失败、取消加载、Ctrl+A→Ctrl+C→Delete 真实路径 |
| C 未知大小 | 全已知、单未知、多未知、文件/目录混合、空选择、1000 目录、底栏完整/不完整文案 |
| D 预演门禁 | 小文件、多普通文件、单超大目录、多目录、递归条目/深度超限、权限拒绝、源消失、目标新增冲突 |
| E 队列反馈 | 暂停/继续/取消成功、后端 false、IPC 异常、状态竞争、连点去重、超过 2 条展开 |
| F 窄窗格 | 320/400/527/619 上下布局、620/900/1200 并排、宽度未知不误判、检查器 class 断言 |

### 22.3 未覆盖

- Windows Dev 原生真实文件系统与 320/400/527/620/900/1200、左右双窗格截图未执行，原因见验收文档
  `ENVIRONMENT BLOCKED`；jsdom 的 class/几何断言不能证明 Win32/DWM 最终布局。
- 完整前端套件中非文件工作区失败项属于其他并行任务，不修改其断言，也不把其失败算作本任务回归。

## 23. 文件工作区 UI 精修测试（2026-11-29）

### 23.1 执行环境

- 工作目录：`D:\Develop\task_dock`；Windows / PowerShell 7.6.4；Dev 数据目录
  `tmp/debug/files-ui-refine`，CDP 端口 9335，隔离构建目录 `src-tauri/target-files-ui`。
- 验收期间共享工作树 HEAD 由其他任务连续推进：开始时 `743fde6`，记录时 `4b07bc5`（期间经历
  `ba80f1f` 等外部提交）。本任务早前的 UI 改动已被外部集成提交 `2bce687` 纳入（不是本 Agent 提交）；
  收尾时仍有本任务 **6 个代码/测试/文案文件和 4 个文档共 10 项**未提交。
  本任务未执行 `git add` / `git commit` / `git push`。
- 本任务没有 Rust 代码改动，未运行 Rust 测试；没有执行 Release/snapshot/build/accept。
- 11:35 与 12:13 的全量 typecheck 均通过；11:53 复核时其他并发任务曾使
  `src/store/useCaptureStore.ts` 报 5 个无关类型错误（exit 2），该错误已在 12:13 前由其所属任务修正，
  最终复跑 exit 0，详见 23.2。

### 23.2 自动化结果

| 检查 | 命令 | 结果 | 日志 |
|---|---|---|---|
| TypeScript（最终复跑） | `npm run typecheck` | 12:13 exit 0；11:53 的外部 `useCaptureStore.ts` 错误已修正 | `typecheck-15.log` |
| 定向 UI 测试 | `npx vitest run src/components/files/FilePane.selection.test.tsx src/components/files/FileList.scroll.test.tsx src/components/files/FileList.marquee.test.tsx src/components/files/FileList.layout.test.tsx src/components/files/FilePreviewPane.test.tsx src/components/files/FilesWorkspacePanel.previewPane.test.tsx src/components/files/preview/FileInfoHeader.test.tsx src/lib/filesWorkspace/previewLayout.test.ts --maxWorkers=2` | **8 文件 / 112 passed，0 failed**，exit 0 | `vitest-targeted-21.log`（12:13） |
| 文件工作区全集 | `npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2` | **84 文件 / 952 passed，0 failed**，exit 0 | `vitest-files-13.log`（12:15） |
| CSS Token 守卫（最终 CSS） | `npm run styles:guard -- --files src/components/files/files.css src/components/files/preview/preview.css --base HEAD` | 通过，未新增字面值（仅 files.css 有本次差异） | `styles-guard-files-20.log`（12:18） |
| 文档链接检查 | `npm run docs:check` | 463 个 Markdown、1266 条本地链接、0 broken、0 error；34 条历史归档失效链接不阻断 | `docs-check-01.log`（12:19） |

- 11:35 `typecheck-13.log`、11:53 外部错误 `typecheck-14.log`、11:53 `vitest-targeted-20.log`、
  11:54 `vitest-files-12.log`、11:37 `styles-guard-files-18.log` 保留为过程证据；以上过程记录不替代本表
  的最终复跑结果。

- 定向与全集测试都发生在 `FilePane` 最后一轮选择滚动/焦点清理改动（11:31）之后；`FilePane.selection`
  的 24 例包含新增的“单选滚回视口”和“清空选择退出 roving focus”断言。
- 11:53 复核的全集比 11:37 多 1 个文件 / 46 例，是其他并发任务在共享工作树新增的测试；本任务没有删除
  或改写这些用例。
- 全集中的 `FilePane.selection` 25,000 项剪切集合用例 328ms 通过；属于现有渲染回归检查，
  不等同于 React Profiler 结论。
- jsdom 的 `HTMLMediaElement.pause/load` “Not implemented” stderr 为既有媒体用例限制，不是失败。

### 23.3 覆盖点

- 操作条：0 项不渲染；单选 + 检查器开启仅保留数量/更多/取消；单选 + 检查器关闭保留完整动作；
  多选显示复制/剪切/删除/批量重命名/暂存架/更多，多窗格多选额外显示“移动到”；操作条是 pane 真实布局行，
  不覆盖 footer。
- 排序表头：仅当前列有升/降箭头；非当前列 hint 默认透明、hover/focus 低对比出现；点击热区与
  列宽手柄分离；排序字段/方向仍写 `FolderTab`。
- 网格：三档 `GRID_METRICS` 与行高、列数、滚动总高、框选命中、拖拽命中同源；普通文档不请求缩略图；
  图片/视频真实缩略图；文件名两行 clamp 与 `data-tip`。
- 检查器：三层文件头、类型/扩展名合并、路径独立省略；空态目录概览只读 `visibleEntries` 与
  `dirState.loadedCount`；`<=620px` 底部内嵌、不渲染横向 resizer。
- 选择视口：单选、检查器开合、网格列数跨档后滚回最近可视；框选跳过自动滚动；清空选择清焦点。

### 23.4 未覆盖

- 未运行 React Profiler，也没有改造前后渲染耗时基线；只有现有大目录/25k 用例回归和代码级审查。
- 未执行真实落盘拖放（会改变夹具）；原生已验证矩形框选、拖拽目标提示与取消路径，
  未释放到目标目录，跨窗格落盘仍由组件测试覆盖。
- 320/400/527 窗口低于 Task Dock 960 最小宽度，只能作为 CDP CSS 边界探针，不能当作正常窗口结论。
- 完整项目 Vitest 会受其他并行任务影响，本任务只对本任务相关的 83 文件全集负责。

## 24. 双剪贴板互通与视觉专项测试方案（2026-11-29，未执行）

> 对应 features §15 与架构 §2.5；本节登记测试计划，执行记录与证据在实现完成后追加到 §24.4，
> 未执行的项保持「未执行」，不得用历史结果冒充。

### 24.1 单元 / 组件测试（Vitest，定向）

| 文件 | 覆盖 |
|---|---|
| `interactions.test.ts` | `sysSeqAtSet` 记录、空路径清空、订阅通知（扩展既有用例） |
| `transfer.test.ts` | 系统来源路径的 `filterTransferablePaths`（源在目标内/自引用拒绝）、冲突探测复用断言 |
| `FilesWorkspacePanel.dragLifecycle.test.tsx` | ①内部 Ctrl+C→V；②内部 Ctrl+X→V；③智能剪贴板复制为文件→Ctrl+V；④右键空白粘贴系统文件；⑤右键文件夹「粘贴到此文件夹」；⑥选中单文件夹 Ctrl+V 以其为目标；⑦内部/系统连续切换（序列号相同→内部优先；序列号变化且系统为文件→系统优先）；⑧序列号变化但系统为文本/HTML→回落内部且不产生文件 IPC；⑨旧内部状态不覆盖新系统内容；⑩系统来源恒为复制（无 move IPC）；⑪剪切成功项清理仅对内部载荷；⑫无载荷时不 `preventDefault` |
| `FileList.scroll.test.tsx` | 列表→网格、网格→列表、small→medium→large、列数变化、修改日期/大小/类型/文件夹优先排序下恢复、锚点删除/移动后最近邻、搜索/筛选变化；原「切模式后从顶部开始」断言改为连续滚动预期 |
| `FileList.layout.test.tsx` | 宽窗格不渲染综合设置菜单、窄窗格渲染、网格模式密度/排序菜单存在、列表模式不显示多余排序入口、同一功能无重复常驻入口；**层叠断言不依赖 CSS 规则文本，以真实浏览器 `getComputedStyle` 为准（见 §24.3）**；网格左右对称内边距（2026-11-29 验收补充：`gridLayout` 单一来源，三档 × 七档宽度左右内缩差 ≤1px） |
| `TrashDropTarget.test.tsx` | 目标尺寸/命中区、文件拖入 armed/over 状态、标签拖动不命中、取消不删除、极窄窗格不溢出；点击不再导航（导航归 Tabs） |
| `FilePane.visual.test.tsx` | 卡片六态类名与几何一致性（`GRID_METRICS` 同源）、文件夹卡与文档卡区分、两行文件名 clamp |

### 24.2 回归命令

```bash
npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2
npm run typecheck
npm run styles:guard -- --files src/components/files/files.css
npm run docs:check
```

Rust 定向：`npm run cargo -- test --lib clipboard::platform`（`parse_hdrop`/`current_sequence` 既有用例不回归）。

### 24.3 原生验证（Windows Dev，必须）

1. **CF_HDROP 互通**：真实 `npm run tauri dev` 隔离实例（`TASK_DOCK_DATA_DIR=tmp/debug/fw-clipboard-20261129/`），
   在智能剪贴板对真实条目点「复制为文件」，到文件工作区 Ctrl+V 粘贴，核对文件出现、源不删除；
   再用资源管理器复制文件回到文件工作区粘贴（外部写入路径）。截图 + 步骤记录。
2. **粘贴到指定文件夹**：文件夹右键粘贴、选中单文件夹 Ctrl+V，核对落点目录正确。
3. **工具栏层叠**：serve-preview + 浏览器 `getComputedStyle(narrowViewTrigger).display`
   在宽/窄两档分别为 `none`/`inline-flex`，截图。
4. **滚动连续性**：列表滚动到中部文件→切网格→切回列表，截图核对同一文件保持在相近视口位置。
5. **网格视觉与垃圾桶**：亮/暗主题 × 三档密度截图；拖真实文件到垃圾桶进回收站（`fsDeleteJobStart
   (paths,false)`），回收站可见；取消拖拽不删除。
6. jsdom 通过不得当作原生通过；每项记录命令、工作目录、退出码、时间与截图路径。

### 24.4 执行记录

#### 阶段 A：文件域 P1+P2（2026-11-29 实现）

- **单元/组件（最终复跑）**：`npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2`
  → **84 文件 / 969 用例全部通过，exit 0**（2026-11-29 14:26）。
- `npm run typecheck` → exit 0。
- `npm run styles:guard -- --files src/components/files/files.css` → exit 0（与 HEAD 基线比对无新增字面量；
  全量 guard 以暂存区为待检对象，随提交前 `git add` 后执行，exit 0）。
- `npm run docs:check` → exit 0（仅历史归档 warn，不阻断）。
- 用例变更（对应 §24.1 计划行）：
  - `FileList.scroll.test.tsx` 11→16：「列表↔网格不跨模式恢复」改为**跨视图连续恢复**断言；新增网格三档密度
    连续、非名称排序（逆序数组）锚点映射、目录代际变化重锚定、持久化锚点不比对 viewMode、
    内容高度含 14px 结束留白（rows*rowH+BOTTOM_PAD）；偏移口径改为「不含表头」，滚动/恢复同步更新。
  - `FileList.layout.test.tsx` +5：网格六态类名（selected/active/cut/drop-target）、GRID_METRICS 同源、
    文件夹 folderThumb 分型与语义 Token 底色（无硬编码 hex）、**网格左右对称内边距（三档密度 × 320/400/527/620/
    900/1200/1440 七档宽度，左右内缩差 ≤1px、行内联 padding 左右恒等）**；窄窗格综合入口断言改为
    `.fw-icon-btn.fw-narrow-view-trigger` 复合选择器源码契约（jsdom 不作层叠断言）。
  - `TrashDropTarget.test.tsx` 3→5：44px 视觉边界命中（容差 ≤4px，5px 不命中）、armed/over 两级类名、
    **点击不再导航**（非 button、无 role/tabindex）。
  - `FilePane.browse.test.tsx` +6：空目录「新建文件夹/粘贴/刷新」、粘贴无载荷禁用、搜索无结果「清空搜索」、
    筛选无结果「清除筛选」、网格/列表模式视图入口渲染分支（jsdom 只测渲染分支与类名）。
  - `FileList.marquee.test.tsx`：网格框选坐标按新对称几何（gridPaddingX=BODY_PAD_X+rowPadX）更新，
    断言语义不变（命中同一列）。
  - `FilePane.emptyDirectoryContextMenu.test.tsx`：空态操作行与右键菜单存在同名入口，
    「新建文件夹」点击改为 `within(menu)` 作用域定位，断言语义不变。
- **原生验证（§24.3）：ENVIRONMENT BLOCKED（全部 6 项未执行）**。原因：开工时本机已有其他任务的
  `task-dock.exe` 实例（PID 94004，2026-11-29 tasklist 记录，只避让不终止）；共享工作树内第二 dev 实例
  需要独立 worktree/端口/数据目录，不满足 §5.4.3 隔离条件；CF_HDROP 互通、真实拖放与暗色截图还需操作
  资源管理器等第三方程序。工具栏层叠的 `getComputedStyle` 宽/窄两档断言同属此阻塞项——jsdom 侧只完成
  复合选择器源码契约与渲染分支验证，**不得当作层叠结果通过**。

#### 阶段 B：双剪贴板互通（FW-FILE-005）+ 尾部空白带 + 面包屑自适应（2026-11-29 实现）

- 门禁复核：阶段 A 提交后 clipboard 在途文件已转干净（`git status --porcelain` 空输出），
  按计划执行本阶段。
- **定向复跑**：`npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2`
  → **84 文件 / 1007 用例全部通过**（2026-11-29 15:38）；
  `npm run cargo -- test --lib clipboard::platform` → **44/44 通过，exit 0**；
  `npm run styles:guard` exit 0；`npm run docs:check` exit 0；
  `npm run typecheck` 唯一残留错误为并行任务已暂存的 `DiagnosticsCenterPanel.test.tsx:1256`
  （非本批文件；本批涉及文件 0 类型错误）。
- 用例变更：
  - `FilesWorkspacePanel.dragLifecycle.test.tsx`：新增双剪贴板 12 类用例（§24.1 计划行全覆盖：
    内部 C→V / X→V / 复制为文件 / 空白右键粘贴 / 文件夹粘贴目标 / 单文件夹 Ctrl+V 目标 /
    序列号同→内部优先·变→系统优先 / 系统非文件回落且不产生 IPC / 旧内部状态不覆盖系统内容 /
    系统恒复制 / 剪切清理仅内部载荷 / 无载荷不 preventDefault）；既有剪切链路 5 用例与
    Ctrl+A 两用例适配「Ctrl+C/X 先补记序列号再写剪贴板」的异步时序（waitFor，断言语义不变）。
  - `interactions.test.ts` +3：`sysSeqAtSet` 记录/缺省、清空与空路径不残留、订阅广播不受影响。
  - `transfer.test.ts` +2：系统来源 CF_HDROP 路径复用 `filterTransferablePaths` 的
    自引用/子树拒绝与放行断言。
  - 6 个面板测试与 15 个 FilePane 测试的 bridge mock 补 `clipboardSequenceNow/clipboardReadFilesForPaste`
    （面板/窗格新增只读调用所需）。
  - `FileList.layout.test.tsx` +2、`FilePane.emptyDirectoryContextMenu.test.tsx` +2、
    `marqueeSelection.test.ts` +2、`pathUtils.test.ts` +5：行尾空白带语义（右键=目录菜单、
    按下不选行、点击清空、按钮分区）、listTrailPad 命中收缩、文件夹右键「粘贴到此文件夹」
    派发目标目录事件、面包屑两档自适应（已知宽度入参模拟）。
- 原生验证（§24.3）仍 **ENVIRONMENT BLOCKED**：CF_HDROP 真实互通、层叠/滚动/暗色截图、
  尾部空白带真实右键落点与面包屑真实测量均未执行；jsdom 只覆盖渲染分支/纯函数几何/类名契约。
  本机其他任务 `task-dock.exe` 实例（PID 94004）未释放，第二 dev 实例不满足 §5.4.3 隔离条件。

#### 验收补充批次（2026-11-29 fix：顶部留白 / 队列配色与展开位置 / 悬停删除）

- 定向复跑：`npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2`
  → **84 文件 / 979 用例全部通过，exit 0**（2026-11-29 14:56）；
  `npm run typecheck` exit 0；`npm run styles:guard` exit 0（暂存区 vs HEAD 无新增字面量：
  28px 右带用 `--space-7`、6px 用 `--space-2`，无新 px 值）；`npm run docs:check` exit 0。
- 用例变更：
  - `FileList.scroll.test.tsx`：顶部留白换算全面更新（保存/恢复均扣除/加回 `TOP_PAD`；
    `firstVisibleListName` 断言助手同步），新增「内容高度 = TOP_PAD+rows*rowH+BOTTOM_PAD、
    scrollTop=0 首行起点=TOP_PAD」成对断言（从 `FileList` 导入常量，单一来源）。
  - `FileList.layout.test.tsx`：+4（悬停删除按钮存在性/pointerdown/双击不外泄/未提供回调不渲染/
    hover+focus-visible reveal 与行头同步 28px 右带契约）。
  - `OperationQueueBar.test.tsx`：+3（成功/失败/跳过/进行中/取消的语义类名映射与文字不变、
    切换按钮为队列第一条真实布局行且列表全部位于其后、收起行为保持）。
  - `FilePane.deleteConfirm.test.tsx`：+1（悬停删除按钮 → 确认框 → `fsDeleteJobStart([path],false)`
    回收站语义；pointerdown 不改变选区）。
  - `FilePane.visual.test.tsx`：+2（队列结果色只用三个语义 Token 且只作用 name/svg；
    队列区块不再有整行染红与未定义 `var(--danger)` 回退）。
- 原生项仍 **ENVIRONMENT BLOCKED**（同 §24.3 阻塞原因）；悬停删除的 hover 显示真实层叠、
  顶部留白真实像素、队列配色暗色可读性待原生复核，jsdom 只验证类名/结构/CSS 源码契约。

#### 行尾操作区视觉修正（2026-11-29，用户截图反馈）

- 变更：类型列默认宽 88→56；行尾预留带 28→44（改由单一变量 `--fw-trail-pad =
  calc(space-8 + space-3)` 给出，行与表头共用）；列表行删除按钮 `right: var(--space-5)`
  ——右带内 = 左隙 6 + 按钮 18 + 按钮右侧 20px 可右键空白（按钮不再贴行右缘，卡片不受影响）；
  `GRID_CHROME` 63→99（旧值只含左右各 8px，未计右带）。
- 定向复跑：`npx vitest run src/components/files/FileList.layout.test.tsx
  src/components/files/FileList.headerAlign.test.tsx src/lib/filesWorkspace/columnWidths.test.ts`
  → **3 文件 / 49 用例全部通过**（2026-11-29 23:02）。
- Dev 视检（`src-tauri/target/debug/task-dock.exe` + Vite 1420 + 独立
  `TASK_DOCK_DATA_DIR`/`WEBVIEW2_USER_DATA_FOLDER` + CDP，视口 1200×760，合成 hover）
  实测：`--fw-col-type` = 56px、`--fw-trail-pad` = `calc(32px + 12px)`、类型文字右缘→按钮左缘
  37px、按钮右缘→行右缘 20px、表头「类型」未截断（`scrollWidth ≤ clientWidth`）；
  行尾空白带右键仍弹目录空白菜单（新建文件夹/新建文件/粘贴/刷新/显示隐藏文件）。
  截图：`tmp/fw-trail-check/shots/{list-trail,trail-context-menu}.png`（本地临时证据，未入库）。
- 未覆盖：窄分栏（<560px，类型列隐藏）与暗色主题的实机观感；网格卡片删除按钮未改动。

#### 行尾操作区第二轮修正（2026-11-29，用户反馈：阴影随内容收缩 + 按钮距类型 10px）

- 变更：`.fw-row::before` 右缘改 `var(--fw-trail-ghost)`（16px）——hover/选中/焦点/落点
  背景只覆盖内容区与删除按钮，行右缘 16px 纯空白不染色；`.fw-row .fw-entry-delete`
  改 `right: var(--fw-trail-ghost)`（距类型列右缘 10px，右带 44 = 10 + 18 + 16）；
  新增 `--fw-trail-ghost: var(--space-4)` 作为该纯空白的单一来源。
- 用例更新：`FileList.layout.test.tsx`（新增 `--fw-trail-ghost`、`::before` inset、
  行按钮 `right` 断言）；`FileList.marquee.test.tsx`（行背景 inset 契约同步）。
- 复跑：`npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=2`
  → **83 文件 / 962 用例全部通过**（2026-11-29 23:21）。
- Dev 视检（同 §24 隔离方式，视口 1200×760，合成 hover）实测：
  `gapTrackToButton` = **10px**（按钮左缘 − 类型轨道右缘）、`gapButtonToRowRight` = **16px**、
  `::before` 右缩进 = **16px**（与按钮右缘重合，背景不越过该线）、`--fw-trail-ghost` = 16px、
  表头「类型」未截断。放大截图：`tmp/fw-trail-check/shots/list-trail-zoom.png`。
- 未覆盖：暗色主题下高亮与纯空白的对比、选中态与 hover 态同屏观感；网格卡片不受影响。

#### 表头空白区分隔线 + 操作队列 toast（2026-11-29，用户截图反馈）

- 变更：`.fw-list-head::after` 在类型列右缘画 1px 竖线（`right: var(--fw-trail-pad)`，
  上下内缩 4px、`--border-strong`、不可点击）；操作队列 `.fw-op-queue` 由 flex 布局行改为
  绝对定位 toast（`.fw-root` 为参照，右下 12px、圆角 + `--shadow-overlay` + 160ms 动画、
  `max-height: 45%` 内滚）；组件全部成功结束 **5s 自动收起**，悬停暂停计时，失败/跳过/部分
  完成常驻（保留重试与明细）。
- 用例：`OperationQueueBar.test.tsx` +4（5s 自动收起与失败常驻、收起后新任务重新展开、
  悬停暂停计时、浮层 CSS 契约）；`FileList.headerAlign.test.tsx` +1（表头结束线契约）。
- 复跑：`npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=2`
  → **83 文件 / 967 用例全部通过**（2026-11-29 23:32）；`npx tsc --noEmit` exit 0。
- Dev 视检（同 §24 隔离方式，视口 1200×760）：表头 `::after` 计算值 right=44px/width=1px，
  线 x=1136 与类型列右缘 1136 重合；注入一条已完成复制结果后 `.fw-op-queue` 为
  `position: absolute`、距面板底 12px、圆角 10px、有阴影，**出现前后 `.fw-body` 高度均为 511**（不占位），
  5.6s 后节点消失。截图：`tmp/fw-trail-check/shots/{queue-toast,queue-gone,list-trail-zoom}.png`。
- 未覆盖：暗色主题下 toast 阴影/边框对比、多任务展开后的浮层高度与滚动、窄窗格下 toast 覆盖范围。

#### 行尾留白线共线 + 可拖拽（2026-11-30）

- 变更：表头线 `right: var(--fw-trail-ghost)`（与删除按钮右缘共线）；拖它改
  `trailGhost`（4-120，默认 16），`trailPadFor(ghost)=max(44, ghost+28)` 决定行/表头
  `padding-right`；撤回 `type-trail` 列边界。
- 用例：`columnWidths.test.ts` +3（applyTrailDrag 方向/钳制、trailPadFor 外扩）；
  `FileList.layout.test.tsx`（手柄第 4 条改为「调整行尾留白宽度」、键盘 →/← 步进 8、
  双击回 16、CSS 负 margin 契约）；`FileList.headerAlign.test.tsx`（线位置改 ghost）。
- 复跑：`npx vitest run src/components/files src/lib/filesWorkspace
  src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2` → **84 文件 / 1019 用例通过**；
  `npx tsc --noEmit` exit 0。
- Dev 实测（1200×760，Playwright 真实鼠标拖拽）：
  默认 `ghost 16 / pad 44 / 线 x=1164 = 按钮右缘 1164`（对齐 true）；
  左拖 10px → `ghost 26 / pad 54 / 线 1154`（线跟鼠标，留白变宽）；
  右拖 20px → `ghost 6 / pad 44 / 线 1174`（留白变窄，左隙自动变宽）；
  双击 → `ghost 16` 复位。截图：`tmp/fw-trail-check/shots/list-trail-zoom.png`。

#### 结果提示统一到全局 toast（2026-11-29 修正上节方案）

- 背景：项目已有全局 toast 体系（`src/components/Toast.tsx` + `styles.css` 的
  `.toast`/`.toast-stack`，`useUiStore.showToast`：底部居中胶囊、info 4s / 交互 6s /
  错误警告 8s、悬停与聚焦暂停、可关闭）。上节自建的「5s 自动收起」属于重复实现，已删除。
- 当前全局 Toast 定位以[操作结果 Toast](../ui-themes/08-interaction-spec.md#13-操作结果-toast)为准。此节保留 2026-11-29 的验收记录。
- 变更：`OperationQueueBar` 在任务终态通过 `onNotice` → `showToast` 播报一次
  （`fw.queue.toastDone` / `fw.queue.toastCancelled`；`announcedRef` 按 id 去重，
  单次变更最多 3 条）；面板只保留进行中与失败/跳过/部分完成条目，全部成功时不渲染。
- 用例调整：`OperationQueueBar.test.tsx` 19 条（含「成功不渲染面板 + 播报一次」、
  「失败保留面板且不抢发成功播报」、「取消→warning 播报」、「同任务重复回传不重复播报」、
  「无 onNotice 时静默」、浮层 CSS 契约）；原「成功/取消仍列在面板」的两条断言按新契约改写。
- 复跑：`npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=2`
  → **83 文件 / 969 用例通过**；`src/locales/catalogs.test.ts` → 2 用例通过；`tsc --noEmit` exit 0。
- Dev 视检（1200×760）：注入进行中批次 → `.fw-op-queue` 显示「复制 0/3…」且无 `.toast`；
  `finishQueueOperation` 后 `.fw-op-queue` 消失、全局 `.toast` 文案「复制完成：3/3」、
  距视口底 18px、水平居中、4.6s 后自动消失；`.fw-body` 高度全程 511（不占位）。
  截图：`tmp/fw-trail-check/shots/{queue-running,queue-toast,queue-gone}.png`。
- 未覆盖：切页（文件工作区卸载）期间的任务结果播报——当前订阅挂在面板组件上；
  若需要全局可达，应把终态订阅提升到 App 层（本次未改 `App.tsx`）。

## 25. 文件工作区整改第二轮测试记录（2026-11-30）

> 缺陷与根因见 `docs/files-workspace/experience-remediation/01-现状审计与目标架构.md`，
> 交互口径见同目录 `02`，原生清单见 `04`。

### 25.1 目标用例（实际执行）

| 文件 | 覆盖 | 结果 |
|---|---|---:|
| `src/components/transfer/TransferPanel.test.tsx` | 剪贴板 Tab 不渲染工作篮 footer；计数读 `clipSelected`；加入工作篮只提交 `clipSelected`；打开完整剪贴板走 `openFullApp("clipboard")` | 8/8 通过 |
| `src/workbench/WorkbenchContextPane.test.tsx` | `actionsFeed(intervention, include_acked=false)` 固定参数；加载/空/错误+重试；当前任务五态；snapshot=null 不显示 0；snapshotError 保留旧快照并重试；detailSlot 优先 | 12/12 通过 |
| `src/components/files/WorkspaceFoldersDialog.test.tsx` | 打开加载；加载态；pickFolder 取消/无效；登记；编辑名称+角色走 update；更新失败保留编辑态；ConfirmDialog 取消不删；删除失败文案 | 9/9 通过 |
| `src/components/files/FilePane.emptyDirectoryContextMenu.test.tsx` | 空态与右键各 1 个入口且同一对话框；创建成功刷新；创建失败 toast、不刷新 | 10/10 通过 |
| `src/styles-dialog.test.ts` | `.ui-dialog.fw-preview-panel` 承载 width；旧 `.fw-preview-dialog .ui-dialog` 不存在 | 14/14 通过 |
| `src/components/files/QuickPreviewDialog.preview.test.tsx` | 面板类落在实际 `.ui-dialog`；遮罩仍为 `.ui-dialog-mask`；原媒体生命周期用例保持 | 30/30 通过 |

合计 **83 用例通过**（逐文件单跑，避免并发干扰）。

### 25.2 命令与结果

```powershell
npx vitest run src/components/transfer/TransferPanel.test.tsx           # 8/8
npx vitest run src/workbench/WorkbenchContextPane.test.tsx             # 12/12
npx vitest run src/components/files/WorkspaceFoldersDialog.test.tsx    # 9/9
npx vitest run src/components/files/FilePane.emptyDirectoryContextMenu.test.tsx  # 10/10
npx vitest run src/styles-dialog.test.ts                               # 14/14
npx vitest run src/components/files/QuickPreviewDialog.preview.test.tsx # 30/30
npm run typecheck      # exit 0
npm run styles:guard   # exit 0（默认 staged 模式）；另跑 --files files.css,preview.css → 未新增字面值，通过
npm run arch:guard     # exit 0（报告模式，仅既存告警）
npm run docs:check     # exit 0（report 模式；1 个既存 storybook 脚本错误）
```

### 25.3 全量与域内回归（如实记录）

- `npm test`（全量，540 文件）：**18 文件失败 / 522 通过**，98 errors，924s。
  失败集中在其他 Agent 在途改动（导航可见性、小说面板、收件箱、响应式布局、剪贴板面板）
  与 jsdom 并发超时；逐项清单见 `experience-remediation/04 §2.1`。
- 域内复跑：`FileTextPreview.test.tsx` 单独 14/14；`FileList.layout.test.tsx` 连续 3 次 29/29；
  `src/components/files src/lib/filesWorkspace` 单独 81/83 文件通过，剩余 2 文件为上述并发超时。
- **不得**把全量结果记为本轮通过；本轮结论只绑定目标用例与单文件复跑。

### 25.4 原生验收

- 状态：**已执行，部分项受锁屏环境阻塞**；逐项判定与截图见 `experience-remediation/04 §3`。
- 环境：Windows 本机会话处于锁屏；隔离 Dev 实例（PID 139988 → 重启后 142688，数据目录
  `tmp/debug/files-remediation-2`），2400×1020 物理窗、125% 缩放；UIAutomation + `PrintWindow` 取证。
- 已取得 PASS：A1 工作篮 Tab、A3 完整剪贴板导航、C1 浏览/取消、C2 编辑+重启持久化、C3 移除
  与磁盘目录保留、D1–D4 的 280/360/520/720 档 ARIA 与真实宽度、E2 窄窗、F1 两个入口+创建刷新、
  F2 只读目录错误反馈。
- E1 的图片/PDF/音频/视频均渲染且 Escape 关闭，但锁屏下焦点归还未验证，故整体记 PARTIAL。
- 未验证（`ENVIRONMENT BLOCKED`）：A2 剪贴板历史勾选与 A4 加入工作篮（锁屏会话下剪贴板监听
  显示「监听中」但写入不产生条目）；B1 加载态、B2 feed 失败、B3 任务失效、B4 snapshot=null
  （隔离实例未做故障注入，不能伪造状态）。
- 残留风险（第二轮记录，已在第三轮 §26 修复）：D1/D2 档搜索输入实测约 21/28 CSS px，
  虽不重叠、无横向滚动，但当时基本不可输入。
- **不得把 PARTIAL/未验证计为 PASS**；截图归档 `docs/screenshots/files-workspace-remediation-20261130/`。

## 26. 文件工作区第三轮定向整改测试记录（2026-11-30 起）

> 第三轮独立源码复验结论 **CONDITIONAL PASS**；D1/D2 原 PASS 作废并改记 FAIL。
> 本轮只测剩余缺陷，不重复开发已修复内容。

### 26.1 必测范围

| 范围 | 必测 |
|---|---|
| 上下文实时性 | 首查为空→事件产生自动更新；确认后旧条目消失；notification/history 切换不污染；连续刷新旧响应不覆盖；卸载后不更新 |
| 检查器 | 280/360 搜索独占行、输入 ≥120 CSS px；520/720 合并；阅读/源码/字号/复制/换行/行号保留；文件头去重 |
| 快速预览 | 阅读/工作/媒体/紧凑四类；阅读↔源码不跳窗；Dialog/焦点/媒体释放保持 |
| 上下文交互 | 未设置/失效入口；Agent 加载与旧快照过期；查看全部/真实跳转；作用域说明；无无效按钮 |
| 工作篮 | footer 收敛、更多菜单、主发送、目录验证、确认框、最近剪贴板文案、完整剪贴板入口、固定/抽屉 |
| 常用目录 | 登记目录文案、路径标签、状态互斥、无效目录/网络盘反馈、窄窗表单 |

### 26.2 历史失败核实

- `FileTextPreview.test.tsx` 与 `FileList.layout.test.tsx` 必须核实根因；
- 不得通过增加超时、删除断言、拆开执行掩盖不稳定；
- 结论区分：代码回归 / jsdom 并发不稳定 / 其他 Agent 在途改动。

### 26.3 执行结果

环境：Windows 本机；仓库 `D:\Develop\task_dock`；审计基线 `main @ da6d98e`，原生取证时工作树
`58dd49b`、重连后他人推进到 `e114ad1`（未触碰本任务文件）；代码提交 `a456948`；原生隔离实例
buildId `676fec`（Vite HMR 当时工作树）。

| 命令 | 范围 | 结果 |
|---|---|---|
| `npx vitest run src/components/files/preview/FileTextPreview.layout.test.tsx src/components/files/preview/FileTextPreview.test.tsx src/components/files/QuickPreviewDialog.preview.test.tsx src/components/files/preview/previewKind.test.ts src/components/transfer/TransferPanel.test.tsx src/components/files/WorkspaceFoldersDialog.test.tsx src/workbench/WorkbenchContextPane.test.tsx --maxWorkers=2` | 目标 7 文件 | **157/157 passed，exit 0**；日志 `round3-targeted-after-css.log`（Transfer 新增抽屉契约后单独复跑 10/10，日志 `round3-transfer-after-drawer.log`） |
| `npx vitest run src/components/files/preview/FileTextPreview.test.tsx src/components/files/FileList.layout.test.tsx --maxWorkers=2` | 历史失败两文件 | **43/43 passed，exit 0**；日志 `round3-file-domain-pair.log` |
| `npx vitest run src/components/files --maxWorkers=2` | 文件域全量 54 文件 | **651/652 passed，1 failed，exit 1**；日志 `round3-file-domain-all.log` |
| `npm run typecheck` | 全仓库 TS | **exit 0**（2026-11-30 21:05）；日志 `round3-typecheck-final.log` |
| `npm run styles:guard` | 10 个样式改动文件 | **exit 0**，“未新增字面值”；日志 `round3-styles-guard-staged.log` |
| `npm run docs:check` | 518 篇 Markdown / 1463 链接 | 报告模式 **exit 0**；2 个 error 属其他 Agent 的 `docs/ai-capability-center`，本轮文档 0 新增断链；日志 `round3-docs-check.log` |

全量回归补充：`npx vitest run --maxWorkers=2`（546 个测试文件）运行超过 30 分钟仍未收敛，
已主动停止；期间 `WorkbenchShell` 的部分 5s 契约用例出现超时，属全量并发/长套件负载，
不是本轮文件域定向失败。未修改超时、未删除断言、未拆开掩盖。该次全量不用于 PASS；
本轮门禁以目标 **157/157** 与文件域专项 **651/652** 为准，日志 `round3-full-suite-final.log`。

历史失败根因核实：

- `FileTextPreview.test.tsx` 与 `FileList.layout.test.tsx` 单独联合复跑 43/43；文件域全量时
  两者仍通过。未复现旧失败，未增加超时、未删除断言、未拆开掩盖。
- 文件域唯一失败 `FilePane.visual.test.tsx`：断言 `Popover.tsx` 使用旧
  `createPortal(content, findOverlayPortal(anchorRef.current) ?? document.body)`；
  其他 Agent 在途把 `Popover` 改为 `... ?? portalTarget ?? document.body`，字符串断言失配。
  属他人未提交改动与旧源码断言冲突，不是本轮文件域回归；未改该文件、未代交。
- 上下文新增 10 条实时/交互用例；检查器布局新增 3 条 CSS 契约；Transfer 增至 10 条（含抽屉
  `top/bottom/height:auto` 契约）；WorkspaceFolders 12 条。断言均保留，不依赖额外延时。

原生证据与测量见 `docs/acceptance/files-workspace.md §25`、04 §5.2/§5.3；截图目录
`docs/screenshots/files-workspace-remediation-20261130/round3/`。

## 27. 第四轮：跨窗口数据一致性与最终回归（2026-11-30 起）

### 27.1 根因与验证边界

- Tauri 每个 WebView 是独立 JS 运行时，Zustand Store 是 WebView 内单例；
  主窗口 Store 更新、Rust 写库都不会自动同步到工作台内存。
- 本轮必须同时证明：① 工作台窗口级真实事件订阅；② 行动数据失效广播；③ 两个独立
  Store 之间的跨窗口链路；④ 初始加载不重复查询。仅用
  `useActionsStore.setState({ lastLoadedAt })` 不能作为跨窗口证据。
- 组件/jsdom 测试只证明前端事件与状态契约；真实双 WebView 刷新、原生 ack/unack、
  隐藏/恢复必须另记原生证据。

### 27.2 定向测试清单

| 范围 | 命令/文件 | 结果 |
|---|---|---|
| 工作台实时事件 | `src/workbench/workbenchLiveSync.test.ts` | **PASS 7/7** |
| 上下文事件集成 | `src/workbench/WorkbenchContextPane.events.test.tsx` | **PASS 4/4** |
| 跨窗口双 Store | `src/store/crossWindowActions.test.ts` | **PASS 2/2** |
| 上下文基础契约 | `src/workbench/WorkbenchContextPane.test.tsx` | **PASS 21/21**（含初始查询次数） |
| 工作台外壳 | `src/workbench/WorkbenchShell.test.tsx` / `dragSort` / `selectGuard` | Shell **41/41**、dragSort **47/47**；selectGuard 8 例超时来自他人新增正文模块/面包屑，非本轮代码 |
| 行动 Store | `src/store/useActionsStore.test.ts` | **PASS 22/22** |
| Agent Store | `src/store/useAgentsStore.test.ts` | **PASS 8/8** |
| 第三轮回归 | `TransferPanel / WorkspaceFoldersDialog / FileTextPreview / FileTextPreview.layout / QuickPreviewDialog.preview / previewKind` | **PASS 138/138**（6 文件） |
| 事件契约 | `src/lib/actionDataEvents.test.ts` | **PASS 2/2** |
| App 失效订阅 | `src/App.test.tsx` | **PASS 16/16** |

核心 9 文件合并执行：`npx vitest run --maxWorkers=1 ...` → **123/123 passed，exit 0，103.4s**，
日志 `tmp/acceptance/files-workspace/round4-cross-window-20261130/logs/round4-core-tests.log`。
组件/第三轮 6 文件：**138/138 passed，exit 0，56.9s**。

### 27.3 门禁命令

依次执行并记录命令、退出码、耗时、日志：

1. `npm run typecheck`
2. `npm run styles:guard`
3. `npm run arch:guard`
4. `npm run docs:check`
5. 目标 Vitest（第四轮新增 + 第三轮目标）
6. 文件域 Vitest
7. 全量 Vitest

历史已知项：文件域 `FilePane.visual.test.tsx` 对他人在途 `Popover.tsx` 的源码断言失败，
由该文件 Owner 协调，不得覆盖；全量若超时须定位根因，不得改超时、删断言或拆开伪造通过。

### 27.4 原生证据要求

Windows 解锁会话下逐项记录主窗口→工作台 Agent/行动/Reminder/Notification、
ack/unack 消失与恢复、隐藏/恢复、请求次数、剪贴板真实加入、Escape/Tab/焦点归还、
明暗主题；每项只能 `PASS / FAIL / BLOCKED`。P1 未通过前文件工作区整体不得判 PASS。

### 27.5 门禁与回归结果（2026-12-01）

| 命令 | 退出码 | 耗时 | 结果 / 日志 |
|---|---:|---:|---|
| `npm run typecheck` | 0 | 155.1s（首跑；最终复跑 40s） | 无输出；`round4-final-typecheck.log`、`round4-final-typecheck-2.log` |
| `npm run styles:guard` | 0 | 1.1s | 3 个样式文件：未新增字面值，通过 |
| `npm run arch:guard` | 0 | 4.8s | 报告模式，仅既存 warning |
| `npm run docs:check` | 0 | 2s | report 模式；2 个既存 `docs/component-library/13-...` evidence 断链，非本轮文件 |
| 定向核心 9 文件 | 0 | 103.4s | **123/123 passed** |
| 组件/第三轮 6 文件 | 0 | 56.9s | **138/138 passed** |
| `WorkbenchShell.dragSort` | 0 | 52s | **47/47 passed** |
| 文件域 `src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2` | 1 | 298.1s | **84/85 文件、1049/1050 passed**；唯一失败 `FilePane.visual.test.tsx` 对他人未提交 `Popover.tsx` 源码契约，归该文件 Owner |
| 全量 `npx vitest run --maxWorkers=2` | 1 | 1876s（31m16s） | **553 文件 / 7658 用例：537 文件通过、16 文件失败；41 failed / 7617 passed**；日志 `round4-full-suite.log`。已收敛但未通过，不用于 PASS。 |
| 全量失败文件隔离复跑（15 文件，`--maxWorkers=1`） | 1 | 109.4s | **3 文件转为通过（并行负载抖动）；12 文件仍确定性失败、30 用例失败**；日志 `round4-full-fail-isolated.log` |

**全量失败归类**（均不在本轮跨窗口 P1 代码内）：

| 类别 | 文件 | 根因 |
|---|---|---|
| 共享源码/样式被其他 Agent 改动，旧断言未同步 | `FilePane.visual.test.tsx`（`Popover.tsx` portal 源码）、`styles-notifications.test.ts`（`gap` 改为 `var(--space-1-5)`） | 源码契约/样式 Token 变化，归对应 Owner |
| 其他模块自身变更，测试过期 | `InboxLite`（`quickCaptureList` 新增 cursor 参数）、`PlanningCenter`（日期选择器角色变化）、`NavigationVisibility*`（排序/可见入口模型变化）、`FullView.navigationContract`、`HelpCenterPanel`、`help/health` | 非本轮文件；未改断言、未删除用例 |
| 环境/脚本文件损坏 | `test/powershellScripts.test.ts`：`scripts/win32-window-probe.ps1` 中文注释损坏、缺 UTF-8 BOM | 其他任务在途脚本；未代修 |
| 动态加载/并行负载 | `WorkbenchShell.selectGuard`（8 例） | 真实 `WorkspacePanel` 在本机 jsdom 加载 >5s；他人新增面包屑 `findByText("第一卷")` 多匹配；非本轮 P1 代码 |
| 隔离后通过（全量负载抖动） | `mediaLifecycle` 等 3 文件 | 未改测试超时，不作为全量 PASS 依据 |

`selectGuard` 8 例超时已单独诊断：真实 `WorkspacePanel` 动态加载在本机 jsdom 下
超过 5s，且他人新增面包屑造成 `findByText("第一卷")` 多匹配；不是本轮跨窗口代码
回归，未修改其超时或断言来制造通过。

### 27.6 锁屏解除后的剪贴板原生补测（2026-12-01 08:26）

- 环境：Windows 已解锁（无 `LogonUI`），复用隔离数据目录
  `C:\Users\ASUS\AppData\Local\Temp\r4\native-data` 与 `webview2` 目录，debug `task-dock.exe`，
  WebView2 CDP `127.0.0.1:19332`；主窗口 `http://localhost:1420/`、工作台
  `http://localhost:1420/workspace.html` 均为真实 WebView2 页面。
- 采集：PowerShell `Set-Clipboard` 写入唯一文本后，`clipboard_status.monitor` 返回
  `observed_events=1`、`captured=1`、`recorded=1`、`max_capture_latency_ms=10`，
  `consent=granted`、`monitoring=true`、`paused=false`；`clipboard_view` 返回同一文本条目。
- 真实加入：在工作台“剪贴板”页用 CDP 指针点击 `.clip-check` 选中条目，再点击
  “加入工作篮”；页面 toast“已加入工作篮 1 项”，右侧工作篮页签从“待处理 1”变为
  “待处理 2”，列表出现该文本条目。未通过组件测试或内存 Store 替代。
- 证据：`docs/screenshots/files-workspace-remediation-20261130/round4/N-R4-H2-clipboard-added.png`、
  `N-R4-H2-clipboard-pass.json`。结论：N-R4-08 从锁屏时 `BLOCKED` 更新为当前 `PASS`。
- 边界：本轮只证明“真实系统剪贴板 → 剪贴板历史 → 工作篮”这条链路；不重新验证
  第三轮已通过的剪贴板 UI 细节，也不把该结果扩展到文件域其他失败项。

## 28. 文件工作区专项修复测试（2026-12-01）

> 修复记录与契约：[`docs/files-workspace/remediation-2026-12-01/README.md`](../files-workspace/remediation-2026-12-01/README.md)。
> 本节只记录 **本次专项** 的用例、命令与真实输出；未执行写「未执行」。

### 28.1 自动化矩阵

| # | 用例 | 测试文件 | 状态 |
|---|---|---|---|
| T1 | A 在途 → B 强制刷新，A 先回 loading 仍为 true、`loadMore` 不发冲突请求 | `src/lib/filesWorkspace/dirCache.test.ts` | 通过 |
| T2 | 旧 `loadMore` 晚于新刷新返回，不清新刷新状态 | `src/lib/filesWorkspace/dirCache.test.ts` | 通过 |
| T3 | 连续多次强制刷新只由最新请求决定 | `src/lib/filesWorkspace/dirCache.test.ts` | 通过 |
| T4 | `loadDir(force)` 失败保留已有列表 | `src/lib/filesWorkspace/dirCache.test.ts` | 通过 |
| T5 | `loadMore` 同步 loading、失败保留条目、停滞保护 | `src/lib/filesWorkspace/dirCache.test.ts` | 通过 |
| T6 | 一页以上目录切走再回来分页保留（`ensureDir`） | `src/lib/filesWorkspace/dirCache.test.ts`、`FilePane.pagingEmpty.test.tsx` | 通过 |
| T7 | 100k 上限：停止翻页、保留条目、明确错误码 | `src/lib/filesWorkspace/dirCache.test.ts`（注入小上限跨边界） | 通过 |
| T8 | 空结果 + `hasMore` 仍有继续加载入口；搜索/筛选/空目录三态区分 | `src/components/files/FilePane.pagingEmpty.test.tsx` | 通过 |
| T9 | 首屏无命中、后续页有命中时完整搜索补齐 | 同上 | 通过 |
| T10 | 搜索中切换目录/取消：旧结果不写入新视图 | 同上 + `src/lib/filesWorkspace/paneSearch.test.ts` | 通过 |
| T11 | 缩略图版本键、乱序、移动/删除、队列满回调 | `src/components/files/preview/thumbnails.test.ts` | 通过 |
| T12 | 同一任务只展示一条；本地队列兜底仍可见 | `src/components/files/OperationQueueBar.test.tsx` | 通过 |
| T13 | job-backed 删除不再写本地队列 | 静态检查：`startQueueOperation` 仅剩模块与单测引用，无业务调用方 | 通过（静态） |
| T14 | 前端假并发槽已移除 | 符号删除后 `tsc --noEmit` 通过 + `operationQueue.test.ts` 不再覆盖该行为 | 通过（编译期） |
| T15 | 100k 条在列表/网格大档 1 列下不超过浏览器滚动高度上限 | `src/components/files/FileList.layout.test.tsx` | 通过 |

### 28.2 命令

```powershell
npm run typecheck
npm run styles:guard
npm run arch:guard
npm run docs:check
npx vitest run src/lib/filesWorkspace src/components/files
cargo test --manifest-path src-tauri/Cargo.toml file_workspace
cargo test --manifest-path src-tauri/Cargo.toml fsops
```

### 28.3 执行记录（2026-12-01）

- `npm run typecheck`：**通过**（全仓 `tsc --noEmit` 零输出；随后其他任务新增的未跟踪
  `src/components/ui/NavIcons.test.tsx` 引入了一个未使用变量，导致当前时刻全仓检查变红，
  与本任务文件无关；本任务相关目录无 TS 错误）。
- `npm run styles:guard`：通过（无待检查样式改动）。
- `npm run arch:guard`：报告模式；本次新增文件未引入新规则违规。`DUP-001` 仍报告
  `src-tauri/components/` 平行源码树——这正是本次登记的**旧源码副本**，不参与构建。
- `npm run docs:check`：新增/修改的文件工作区文档无 `broken_link`；仓库级 `ERRORS`
  来自历史归档（`docs/V05_ROUND2_ACCEPTANCE.md`）与组件库证据日志（其他任务产物），
  不计入本专项。
- `npx vitest run src/lib/filesWorkspace/dirCache.test.ts src/lib/filesWorkspace/dirCache.refresh.test.ts`：
  27 passed。
- `npx vitest run src/components/files/preview/thumbnails.test.ts`：7 passed。
- `npx vitest run src/lib/filesWorkspace/paneSearch.test.ts`：7 passed。
- `npx vitest run src/components/files/FilePane.pagingEmpty.test.tsx`：6 passed。
- `npx vitest run src/components/files/OperationQueueBar.test.tsx src/lib/filesWorkspace/operationQueue.test.ts`：
  25 passed。
- 文件域全量：`npx vitest run src/lib/filesWorkspace src/components/files` →
  **1034 passed / 1 failed**。唯一失败为
  `FilePane.visual.test.tsx > Tooltip 不被窗格边界裁切`：断言读取
  `src/components/ui/Popover.tsx` 的源码正则，未包含已存在的 `portalTarget`
  参数；该文件与测试均非本次改动（HEAD 清洁），属**基线失败**，未在本次修复。
- Rust：见 §28.4（执行后回填）。

### 28.4 Rust 执行记录

- `task_dock_lib-*.exe file_workspace`（与工作树同源的 lib 测试二进制）：
  **115 passed / 0 failed / 2 ignored**。
- `task_dock_lib-*.exe fsops`：**67 passed / 0 failed**（含 `fsops::` 命名空间 49 项）。
- 100k 分页性能基线（`#[ignore]`，`--ignored --nocapture`）：**通过**
  - 造数（仅测试准备）：`create=39241ms`
  - 分页遍历：`pages=13 entries=100000 total=1760ms slowest_page=231ms`
  - 结论：100,000 条内「每页重新 read_dir + 跳过 offset」成本可接受
    （最慢单页 231ms，全量 1.76s），**不引入后端枚举会话/游标分页**；
    保持现有 `nextOffset` 契约不变。
- 备注：`cargo test --lib` 直接执行时，本次共享 `target` 目录中的新测试二进制
  出现 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`（并发构建产物/DLL 竞争）；
  改用同源、包含本次新增用例的既有测试二进制完成上述执行。
  `cargo test` 的编译阶段本身已通过（`Finished test profile`）。

---

## 29. Windows 系统能力测试计划（2026-12-03，Phase 1 部分执行）

> 本节定义 10 个新登记 Feature 的测试资产与用例。2026-12-03 Phase 1 已编写
> `FW-WIN-001/002` 的 Rust 定向单测并执行 `FW-WIN-003` 的前端单测；Rust 单测在最终
> `cargo test --lib` 时被并行任务的 3 个编译错误（`collab/style_tokens.rs`、
> `quick_capture/store.rs`、`shelf/tests/part_02.rs`）阻断，未进入测试执行；原生/Release 仍未执行。
> 设计依据：[`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md)；
> 状态以 [`docs/features/files-workspace.md`](../features/files-workspace.md) 为准。

### 29.1 测试分层

| 层级 | 目标 | 要求 |
|---|---|---|
| Rust 单元 | 路径、属性位、卷模型、ZIP 安全、报告结构 | 不依赖真实 UI；错误码稳定；逐项结果可判定 |
| 前端组件 | 菜单、禁用态、分组、列配置、错误反馈 | 使用现有测试工具；不把 jsdom 结果当原生证据 |
| IPC 契约 | bridge 与 Rust serde 字段一致 | 新增命令先完成契约审查 |
| 原生 Dev | Known Folders 重定向、卷枚举、属性修改、ZIP、CF_HDROP、网络盘、安全弹出 | 真实 WebView2 + Windows；截图/日志/退出码 |
| Release | 安装包、升级、卸载场景 | 必须绑定真实 `buildId`；无 buildId 不写 PASS |

### 29.2 分 Feature 用例

| Feature | 必测用例 | 自动化资产 | 原生场景（待执行） |
|---|---|---|---|
| FW-WIN-001 | 重定向桌面/文档/下载；OneDrive；中文路径；非英文用户名；缺失目录不自动创建；不可用状态可见且不可点击 | `file_workspace/known_folders.rs` Rust 单测（已编写）；`FilesWorkspacePanel.openFolder.test.tsx` 不可用目录禁用态（已执行） | 资源管理器对照真实路径；临时重命名 `Saved Games` 验证不可用行与 `fs_known_folders_list` 原始返回 |
| FW-WIN-002 | Volume GUID 身份；多盘符/挂载点；容量不可读为 null；网络卷超时隔离；刷新去重 | `file_workspace/volume_catalog.rs`、`resource_cleanup/volumes.rs` Rust 单测（已编写，`cargo test --lib` 被其他任务编译错误阻断） | U 盘、光驱无介质、映射网络盘、目录挂载点 |
| FW-WIN-003 | 卷标/类型/文件系统/容量/状态；缓存 stale；详情换行；刷新失败 | `placeDetail.test.ts`、`FilesWorkspacePanel.openFolder.test.tsx`（卷标/文件系统/类型/状态/容量，已执行） | 真实 Dev 对话框与 `fs_places` 原始 IPC；核对系统“此电脑” |
| FW-WIN-004 | 仅 readonly/hidden/archive；未知位保留；受保护目录拒绝；逐项报告 | `fileAttributes.test.ts`、Rust 单测 | 真实文件属性页对照，部分失败场景 |
| FW-WIN-005 | 预算、取消、reparse 跳过；已扫描/部分结果展示 | `FolderSizeSummary.test.tsx`、`resource_cleanup/analysis` 与 `analysis_tasks` 单测（本轮见 §37） | 大目录 + 取消 + 无权限子目录 |
| FW-VIEW-001 | 分组与排序分离；列顺序/宽度/可见性持久化；25k 虚拟化 | `fileGrouping.test.ts`、`FileList.columns.test.tsx` | 25k 目录滚动/分组切换 |
| FW-CLIP-002 | 真实 CF_HDROP；无剪切标记；内部 Ctrl+C/X 不变；Explorer 粘贴 | `systemClipboard.test.ts`、Rust 单测 | 复制后在 Explorer 粘贴，核对文件 |
| FW-NET-001 | UNC/盘符校验；凭据不落库；映射/断开状态；忙碌错误 | `networkDrives.test.ts`、Rust 单测 | 真实网络共享映射/断开；凭据提示 |
| FW-DEV-001 | 支持设备才显示动作；veto/busy；不结束进程；弹出后刷新 | `deviceActions.test.ts`、Rust 单测 | U 盘占用时弹出，核对 veto 与卷状态 |
| FW-SHELL-001 | 命令 ID 隔离；扩展崩溃隔离；不阻塞主窗口 | Spike 记录 | 仅在 Spike 立项后执行 |

### 29.3 证据与状态规则

- 证据目录沿用 `tmp/acceptance/files-workspace/<round>/`；本轮不创建空目录、不伪造日志。
- 自动化通过只登记 `test_executed`；原生通过才登记 `runtime_verified`；Release 通过必须关联 `buildId`。
- 任一层未执行时写“未执行”或 `NOT_RUN`，不得用历史 Dev 证据替代当前结论。
- 本轮（2026-12-03）已执行 `FW-WIN-003` 的前端定向单测；Rust 定向单测已编写，
  但最终 `cargo test --lib` 因并行任务 3 个编译错误未进入测试执行，因此
  `FW-WIN-001/002` 只登记为 `TESTING`（实现与测试资产就绪），不产生 `PASS`；
  原生与 Release 仍为 `NOT_RUN`。`FW-WIN-003` 只覆盖
  容量/状态基础展示，卷标/文件系统/类型与独立详情测试未执行。

### 29.4 Phase 1 执行记录（2026-12-03）

证据目录：`tmp/acceptance/files-workspace/20261203-phase1/`。

| 检查 | 结果 | 证据 |
|---|---|---|
| `npx vitest run src/lib/filesWorkspace/placeDetail.test.ts` | 1 文件 / 5 用例通过 | `vitest-placeDetail.log` |
| 文件面板 8 个定向测试文件 | 8 文件 / 98 用例通过 | `vitest-files-panel.log` |
| `cargo test --lib file_workspace::known_folders::tests` | **未执行**：lib test 编译被 3 个并行任务错误阻断（`collab/style_tokens.rs` 缺 `template_origin`、`quick_capture/store.rs` 错误类型、`shelf/tests/part_02.rs` 借用冲突），0 个测试运行 | `rust-cargo-test.log` |
| `npm run typecheck` | 退出码 2；仅 `ShelfGroupDeliveryDialog.test.tsx`、`NavIcons.test.tsx` 两个并行任务错误，本任务文件无报错 | `typecheck.log` |
| `npm run docs:check` | 20 errors / 63 warnings / 18 broken links，与改动前基线一致；本任务文档未新增 error | `docs-check.log` |
| `npm run styles:guard` | 通过 | `styles-guard.log` |
| `npm run arch:guard` | 退出码 0；报告模式，本任务文件未新增违规 | `arch-guard.log` |

结论：前端定向测试通过；Rust 代码此前 `cargo check --lib` 通过，最终 `cargo test --lib` 编译阶段本任务模块无错误，但全仓被 3 个并行任务错误阻断，Rust 单测未实际运行；原生/Release 未执行，不产生 `PASS`。

### 29.5 Phase 1 修复执行记录（2026-12-04）

证据目录：`tmp/acceptance/files-workspace/20261203-phase1/`。

| 检查 | 结果 | 证据 |
|---|---|---|
| `npx vitest run src/components/files/FilesWorkspacePanel.openFolder.test.tsx` | 1 文件 / 3 用例通过（不可用目录禁用态、卷详情、占位符转义） | `vitest-open-folder-fix.log` |
| `npx vitest run src/lib/filesWorkspace/placeDetail.test.ts` | 1 文件 / 5 用例通过 | `vitest-placeDetail-fix.log` |
| 既有文件面板 3 个测试文件 | 3 文件 / 16 用例通过 | `vitest-files-panel-fix.log` |
| `npm run typecheck` | 退出码 2；唯一报错为并行任务 `NavIcons.test.tsx` 未使用 `token`，本任务文件无报错 | `typecheck-fix.log` |
| 隔离 debug 构建 | `tauri build --debug --no-bundle` 成功；exe SHA256 `E28BEA129387C972FB131678E64C99D3923E739B61D5436FFBEE2D7E9741BCF3` | `task-dock-fix.exe`、`tauri-build-fix.log` |
| 原生对话框 | 占位符实际为 `例如 D:\Projects\MyGame`；C/D 卷显示 `OS/新加卷 · NTFS · 固定盘 · 正常 · 可用/总量` | `phase1-fix-open-folder-dialog.png`、`inspect-open-dialog.log` |
| 原生不可用目录 | 临时重命名 `Saved Games`（验证后已恢复）；对话框显示禁用行「保存的游戏 · 不可用 · 系统 API 读取失败」；`fs_known_folders_list` 原始返回 `available=false`、`errorCode=FS_KNOWN_FOLDER_API_FAILED` | `phase1-fix-unavailable-known-folder.png`、`verify-unavailable.log`、`ipc-unavailable-fix.log` |
| 原生桌面回归 | 从真实 Known Folder 打开桌面，底部显示 91 项 | `phase1-fix-open-desktop.png`、`verify-open-desktop.log` |
| 原始 IPC 卷字段 | `fs_places` 的 C/D 卷返回 `volumeLabel`、`volumeFileSystem`、`volumeStale` | `ipc-fix.log` |

构建边界：本轮 debug 构建在隔离源码副本完成，仅对并行任务的 `part_03.rs` 迁移元组和 Vite worker 输出格式做了临时修补；`part_03.rs` 在构建期间已由并行任务在主工作树修正。主工作树未重新执行完整 `cargo test --lib`，也未生成 Release 包。原生证据只证明 Dev 修复行为，不产生 Release `PASS`。

### 29.6 Phase 1 第二轮：库存完整性、Known Folders 和兼容调用

工作树基线、运行记录和退出码统一见[第二轮专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)，上面各节均保留为历史记录。

| 层 | 本轮复验重点 |
|---|---|
| Rust：Known Folders | 同飞行、短 TTL、局部超时、阻塞槽不提前释放、旧信息不能变成可用目录、非 Windows 真空结果 |
| Rust：卷库存与逐卷探测 | FindFirst/FindNext/GetLogicalDrives 故障注入、健康卷不丢、部分失败、第一次全失败与有历史全失败、盘符改绑不复用旧容量 |
| IPC 与旧调用 | get/refresh 同结构；`fs_places` 与资源清理复用同一观察源，区分空、部分和失败 |
| 组件 | 加载/空/失败/重试/部分/就绪/陈旧；八类名称本地化、未挂载卷、最长挂载点匹配、打开与收藏、窄宽和迟到响应 |
| 原生 Dev | 新的隔离 Tauri Debug 二进制及哈希，原样记录命令和退出码，核对真实 IPC 与无系统用户名泄露的摘要 |
| Release | 不执行；不以自动化、历史 Dev 或当前 Dev 替代 |

Windows Dev 实际复跑退出 0，24 条断言通过（真实 WebView2、同批与 TTL、卷 DTO、旧入口、系统目录所属卷、未挂载行、刷新、收藏/取消、打开与 760 px）。原生没有观测到库存读取失败、映射网络盘、USB、光驱和无盘符目录挂载卷；相关故障测试属于自动化，不写作本轮真机通过。Release 未运行。

当前主项目 Cargo 生成的 Windows 库单测可执行文件，经隔离原产物和固定副本 SHA-256 核对，直接执行 `file_workspace:: --test-threads=2` 退出 0、62 通过，`resource_cleanup::volumes --test-threads=2` 退出 0、5 通过；两组均无失败和忽略。隔离最小 crate 的 38 项检查仍单独记录。`cargo check --lib` 及排队中的 Cargo 包装命令，不凭这两条直接运行标通过。

## 30. Phase 1 最终收口测试记录（2026-12-05，HEAD b74d908）

证据目录：[`docs/files-workspace/windows-integration/evidence/final-20261205/`](../files-workspace/windows-integration/evidence/final-20261205/)。
源码范围指纹 `DC42091A6149D30615A19BAFF4A6AF2BBA45E7B56003C96CE2F421147E1CE0D4`（140 个文件），
Debug EXE SHA-256 `34A79CC3793A6F070DDCA6A4FB7924A02B70060DC51929BCF3AE9CB8A789FF91`。

### 30.1 前置：`cargo test --lib` 的清单前提（0xC0000139 的正解）

本轮开工时 `cargo test --lib …` **编译成功但测试二进制无法启动**，退出码 `0xC0000139`
（`STATUS_ENTRYPOINT_NOT_FOUND`）。逐层定位结论：

1. 14 个真实 DLL、505 个导入符号全部可解析（含 `comctl32`），**不是**环境缺 DLL；
2. 测试 exe 的导入表含 `comctl32!TaskDialogIndirect`（`rfd` 经 `tauri-plugin-dialog` 静态引用），
   该导出只存在于 Common-Controls **v6**；
3. 主程序 `task-dock.exe` 内嵌了 `Microsoft.Windows.Common-Controls 6.0.0.0` 清单，测试 exe **没有**；
   无清单时系统加载 `System32\comctl32.dll`(v5.82)，它不导出 `TaskDialogIndirect` → 加载期失败；
4. `build.rs` 已有 `TASK_DOCK_TEST_MANIFEST=1` opt-in（`tests.manifest` → `.res` → `rustc-link-arg`），
   它不默认开启，是为了不改变普通 `cargo build` 与发布二进制。

因此判定规则（本轮所有 Rust 步骤都按此记录）：

| 现象 | 归类 |
| --- | --- |
| `cargo test` 退出 0 且 `test result: ok.` | 测试二进制**实际执行**通过 |
| `cargo test` 退出 101 / 3221225785，无 `test result` 行 | 二进制未执行：**不得**记为通过，也不得记为代码失败 |
| 未设置 `TASK_DOCK_TEST_MANIFEST=1` 时的 `0xC0000139` | 构建前提缺失（可复现、可解除），不是测试失败 |

正确命令（Windows / Git Bash 与 PowerShell 都需要带变量）：

```bash
TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib file_workspace:: -- --test-threads=2
```

### 30.2 本轮执行结果（当前 HEAD）

| 命令 | 退出码 | 真实结果 | 日志 |
| --- | --- | --- | --- |
| `npm run typecheck` | 0 | 无诊断 | `typecheck.log` |
| `npm test -- --maxWorkers=2 src/components/files/FilesWorkspacePanel.openFolder.test.tsx src/components/files/folderLocationVolumes.test.ts` | 0 | 2 文件 / 17 用例通过 | `vitest-openfolder-volumes.log` |
| `npm test -- --maxWorkers=2 src/components/resource/ResourceManagementPanel.test.tsx` | 0 | 1 文件 / 48 用例通过 | `vitest-resource-management.log` |
| `npm test -- --maxWorkers=2 src/components/files` | 0 | **59 文件 / 697 用例通过** | `vitest-files-dir.log` |
| `npm run cargo -- check --lib` | 0 | 编译通过（87 条既有 warning） | `cargo-check-lib.log` |
| `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib file_workspace:: -- --test-threads=2` | 0 | **73 passed / 0 failed**（3718 filtered） | `cargo-file-workspace.log` |
| `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib resource_cleanup::volumes -- --test-threads=2` | 0 | **5 passed / 0 failed**（3786 filtered） | `cargo-resource-volumes.log` |
| `npm run docs:check` | 0（报告模式） | `Result: ERRORS`：18 条唯一错误，全部为历史归档（`db/migrations.rs` 解析、component-library 证据链接） | `docs-check.log`、`docs-baseline-comparison.txt` |
| `npm run docs:check:strict` | **1** | **FAIL**：同样 18 条唯一错误，与 2026-12-04 基线 `New 0 / Resolved 0` | `docs-check-strict.log` |
| `npm run arch:guard` | 0（报告模式） | 180 违规（有效 161 / 例外 19）；LAYER-001/002 与基线一致，UI-IMPORT-001 147→149 | `arch-guard.log`、`arch-baseline-comparison.txt` |
| `npm run styles:guard` | 0 | 无待检查样式改动（本轮未改 CSS） | `styles-guard.log` |

严格区分：

- `cargo check --lib` 退出 0 只代表**编译**通过，不代表单测通过；单测结论只取有 `test result: ok.` 的两条。
- `docs:check` 退出 0 是**报告模式**，`Result: ERRORS` 才是真实结论；`docs:check:strict` 退出 1 是真实门禁失败，
  且失败项与本轮文档改动无关（基线同集合）。
- `arch:guard` 退出 0 同样是报告模式（`stage=report`），不得写作 PASS。

### 30.3 Tooltip 静态断言改造（FilePane.visual.test.tsx）

原断言用一条正则匹配 `Popover.tsx` 里 `createPortal(...)` 的参数形态；Popover 增加
「预览宿主 `portalTarget`」回退后必然失配（本轮开工即 FAIL）。处理原则：**不删功能、不降标准**。

- 把落点解析抽成纯函数 `resolveOverlayPortal(anchor, fallback)`（`src/components/ui/overlay.ts`），
  Popover 改为调用它；行为完全等价（遮罩 → 预览宿主 → body）。
- 断言从「源码字符串」升级为「真实 DOM 行为」：分别把锚点放在 body、`.ui-dialog-mask`、
  以及 `OverlayPortalContext.Provider` 提供的预览宿主，断言浮层 `parentElement` 命中对应节点，
  并断言「两者同时存在时遮罩优先」——这是原正则无法表达、但产品真正依赖的优先级。
- 保留原约束：`TooltipLayer` 仍断言 `layer={null}`（不参与 Escape 栈）；浮层仍断言 `position: fixed`
  （真实渲染后读取 `style.position`，而不是匹配源码 `strategy: "fixed"`）。
- 仍保留一条**弱**静态断言（`popoverSrc` 出现 `resolveOverlayPortal` 调用点），只为防止纯函数变成
  没有调用方的死代码，不再约束参数形态。

结果：`vitest-tooltip-final.log` —— 1 文件 / 14 用例通过（修前 11 通过 1 失败）。

### 30.4 未执行 / 未通过（不得记 PASS）

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 全量 `npm test`（整仓） | 未执行 | 本机历史上 >1.5h 未跑完；本轮按目录定向 + 文件工作区全量（59 文件 / 697 用例）覆盖 |
| 全量 `cargo test --lib`（3791 项） | 未执行 | 只跑 `file_workspace::` 与 `resource_cleanup::volumes` 定向；`audio::` 原生用例在本机曾 `0xc0000005` |
| `docs:check:strict` | **FAIL** | 18 条历史错误（基线同集合，本轮新增 0） |
| `arch:guard` 严格通过 | 未达成 | report 模式，161 条有效诊断（历史基线持续存在） |
| Release 构建/安装包 | NOT_RUN | 本轮为 Dev 收口，正式包只来自集成快照 |
| 文件工作区页面原生走查（含窄窗口） | NOT_RUN | `files` 入口标记 `workbenchOnly`，主窗口 `FullView` 不渲染；页面只挂统一工作台宿主，主窗口 CDP 通道无法覆盖 |
| USB / 网络映射盘 / 光驱 / 无盘符挂载卷 | NOT_RUN | 验收机不具备该硬件 |

### 30.5 历史失败核实

- 「Rust 单测被 0xC0000139 阻塞」（§9 记录）：**已解除**——是清单 opt-in 缺失，不是代码缺陷；见 §30.1。
- 「测试二进制编译失败 `tests/virtual_display_live.rs`」：本轮未触发（只构建 lib 目标）。
- 「`docs:check:strict` FAIL」：**仍存在**，18 条历史错误全部来自归档文档与 `db/migrations.rs` 解析，
  与本轮 Phase 1 改动无关；不得因「不是我的改动」而忽略，也不得因此把本轮的文档改动判为失败。

## 31. Windows 原生操作 A1/A2 测试记录（2026-12-05）

专项文档见 [`docs/files-workspace/windows-native-operations/`](../files-workspace/windows-native-operations/README.md)；
证据目录 [`evidence/native-ops-20261205/native-ops-summary.md`](../files-workspace/windows-native-operations/evidence/native-ops-20261205/native-ops-summary.md)。

### 31.1 用例与结果

| 层 | 命令 | 退出码 | 真实结果 |
| --- | --- | --- | --- |
| 纯函数 | `npx vitest run src/lib/filesWorkspace/addressInput.test.ts` | 0 | **18 passed**（ADR-01~18：别名精确匹配、大小写、`.`/`..`、绝对/UNC/引号、任意程序拒绝、参数与元字符拒绝、建议前缀） |
| 组件 | `npx vitest run src/components/files/FilePane.addressBar.test.tsx` | 0 | **13 passed**（Ctrl+L 全选、鼠标进入不强选、cmd/pwsh/wt 分流、路径导航、`..` 上一级、非法输入行内错误、建议层方向键/Escape/点击、空白处终端） |
| 文件域回归 | `npm test -- --maxWorkers=2 src/components/files src/lib/filesWorkspace` | 0 | **93 文件 / 1096 passed** |
| Rust 单测 | `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib commands::file_workspace:: -- --test-threads=2` | 0 | **5 passed**（默认回退、显式不回退、参数独立、枚举白名单、文件父目录） |
| Rust 编译 | `npm run cargo -- check --lib` | 0 | 通过（87 条既有 warning） |
| 样式 | `npm run styles:guard -- --files src/components/files/files.css` | 0 | 未新增字面值 |
| 文档 | `npm run docs:check` | 0（报告） | 17 条 broken link / 18 条错误，与改前同集合 |

### 31.2 Windows Dev 原生（`scripts/acceptance-files-native-ops.mjs`）

`PASS 12 / FAIL 0 / NOT_RUN 2`：

- 通过：IPC 注入；**未知终端类型被拒绝**（`unknown variant bash, expected one of cmd/powershell/pwsh/wt`）；
  cmd / wt / 默认入口的 IPC 成功；**PowerShell 与 pwsh 真实子进程已观测**；受保护目录拒绝；
  不存在路径拒绝；文件目标可启动终端；工作台文件页可打开；控制台零错误。
- `NOT_RUN`：
  - **终端窗口与工作目录的原生证据**：Windows 11 默认终端把 conhost / Windows Terminal 交接给既有宿主，
    `cmd`/`wt` 无独立子进程、也不向内层进程暴露主窗口标题。`cwd` 由 Rust 单测
    （`terminal_working_dir` / `terminal_plan` 参数）覆盖，**不冒充原生证据**。
  - **地址栏交互（UI-01..05）**：工作台文件页初始无已打开目录，进入目录需要系统文件夹对话框
    （原生阻塞），本通道不点它；交互契约由 13 条组件用例覆盖。

### 31.3 未验证

Release 构建；多显示器与 125%/150%/200% DPI；极窄窗格（< 320px）下的建议层换行；
`wt` / `pwsh` 在「未安装」机器上的真实缺失场景（本机两者均已安装，只能验证成功分支）。
`FS_TERMINAL_NOT_INSTALLED` 分支由 Rust 单测 + 代码路径保证，未在真机触发。

> 2026-12-05 R2 校正：本节 12 条 `PASS` 只覆盖 IPC 契约与命令分流；终端真实工作目录与
> 地址栏真实交互均为 `NOT_RUN`，故 A1/A2 **不得**记完整 `DEV VERIFIED`。真实终端窗口与
> 工作目录证据改由 §33 的 R2 原生通道补采，不能用本节历史结论替代。

## 32. Windows 原生操作 B1 测试记录（2026-12-05）

`pathCopyText.test.ts` 验证 CRLF、多选、盘符/UNC 根、跨盘/共享、点段和长中文路径。实际 `FilePane` 组件测试覆盖剪贴板服务参数、整组禁用、分隔线键盘跳过和删除确认。详见 [本轮命令、退出码与证据](../files-workspace/windows-native-operations/evidence/b1-20261205/README.md)。组件测试不代表实机剪贴板。

## 33. Windows 原生操作 R2 测试记录（2026-12-05）

专项矩阵见 [`04-测试与验收矩阵.md` §13](../files-workspace/windows-native-operations/04-测试与验收矩阵.md#13-r2-定向验收矩阵2026-12-05)；
原生证据目录 [`evidence/native-ops-r2-20261205/`](../files-workspace/windows-native-operations/evidence/native-ops-r2-20261205/README.md)。
本节记录实际命令与退出码；未执行项必须写 `NOT_RUN`，环境阻塞写 `BLOCKED`。

### 33.1 计划执行的自动化命令

| 层 | 命令 | 覆盖 |
| --- | --- | --- |
| 纯函数 | `npx vitest run src/lib/filesWorkspace/addressInput.test.ts src/lib/filesWorkspace/folderPicker.test.ts` | ADR-R2 全部、`validateFolderPath` 六类结果 |
| 组件 | `npx vitest run src/components/files/FilePane.addressBar.test.tsx` | NAV-R2 事务、作用域、取消、重试、多选禁用 |
| 文件域回归 | `npm test -- --maxWorkers=2 src/components/files src/lib/filesWorkspace` | 不回归既有 1096 用例 |
| Rust 终端 | `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib commands::file_workspace:: -- --test-threads=2` | TERM-R2-01..10、13 |
| Rust 剪贴板 | `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib -- file_workspace::clipboard_export` | B2 定向 |
| 类型 | `npm run typecheck` | TS |
| Rust 编译 | `npm run cargo -- check --lib` | 后台命令注册 |
| 样式 | `npm run styles:guard -- --files src/components/files/files.css` | 无新增字面值 |
| 文档 | `npm run docs:check` | 报告与改前同集合 |

### 33.2 结果

| 层 | 命令 | 退出码 | 真实结果 / 日志 |
| --- | --- | --- | --- |
| 纯函数 | `npx vitest run src/lib/filesWorkspace/addressInput.test.ts src/lib/filesWorkspace/systemFileClipboard.test.ts` | 0 | **2 文件 / 43 passed**（盘符边界 `C:\`、`C:/` 允许；`C:`、`C:item`、`D:Windows` 拒绝；UNC/引号/白名单回归；平台能力 `Win32`/`Windows` 为真，`MacIntel`/`Linux`/`Darwin`/无 `navigator` 为假）；`vitest-b2.log` |
| 组件 | `npx vitest run src/components/files/FilePane.contextMenuClose.test.tsx` | 0 | **26 passed**（`written` 部分成功、`unavailablePath`、`changed`、`busy`、`timeout`、`unsupported`、`writeFailed` 文案与 kind；非 Windows 不渲染入口且不影响复制路径；旧 `unavailable` 走兜底） |
| 文件域回归 | `npm test -- --maxWorkers=2 src/components/files` | 1 | **60 文件 / 728 用例，725 passed / 3 failed**。失败全部来自其他 Agent 的在途改动：`FilePane.addressBar.test.tsx`（`fsProbeDirectory` 事务未在用例内完成）、`FilePane.browse.test.tsx`、`FilePane.systemActions.test.tsx`（`fsOpenTerminal` 新增 `terminalKind` 第二参数）；本任务未改这三个文件。日志 `vitest-filepane-dir.log` |
| Rust 编译 | `npm run cargo -- check --lib` | 0 | 通过（100 条既有 warning） |
| Rust 剪贴板 | `TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib -- file_workspace::clipboard_export` | 见 §34.2 | 见 §34.2 |
| 类型 | `npm run typecheck` | 1 | 3 条错误，全部在其他 Agent 文件：`WorkspaceFoldersDialog.tsx`（`pickReason.invalid` 不在 i18n key 联合）、`GitRiskPanel.tsx:566`（`branch`/`commits` 无交集）、`:755`（`ShieldCheck` 未导入）；本任务文件无 TS 错误。`typecheck.log` |
| 样式 | `npm run styles:guard -- --files src/components/files/files.css` | 0 | 未改样式文件，不新增字面值 |
| 文档 | `npm run docs:check` | 0（报告） | `Result: ERRORS (report mode exit 0)`，与改前同集合；`docs-check.log` |
| 文档严格 | `npm run docs:check:strict` | 1 | 22 条，基线 19；新增 3 条均指向缺失的 `evidence/native-ops-r2-20261205/README.md`（其他 Agent 的 R2 文档），本任务未新增 broken link；`docs-check-strict.log` |
| 架构 | `npm run arch:guard` | 0 | 报告模式，未阻断；`arch-guard.log` |

A1/A2 地址栏与终端 R2 原生结果见 §33.4；B1 原生文本复制仍未执行，见 §33.4 的 `BLOCKED` 说明。

### 33.3 B2 原生（Windows Dev）

`scripts/acceptance-files-b2-final.mjs`：`PASS 10 / FAIL 0 / NOT_RUN 3`。详见
[B2 证据 README](../files-workspace/windows-native-operations/evidence/b2-r2-20261205/README.md)。
`NOT_RUN` 为：并发占用→`writeFailed`（Win11 允许并发打开剪贴板，不可重复）、部分成功
（校验与写入同任务，外部删除无法稳定落窗）、非 Windows 隐藏入口（宿主限制）。

### 33.4 A1/A2 地址栏与终端（R2 原生，2026-12-05）

- 构建：HEAD `155ea46e370998c0451773aa6d13b1f8d00e0c52`；共享工作树存在他人在途的
  `favicon.rs` 未闭合与未跟踪 `novel_sources/`，无法直接编译，因此在隔离源码副本中恢复这两处
  到 HEAD、叠加本轮 `commands/file_workspace.rs` / `file_workspace/paths.rs` / `fs_probe_directory`
  注册后编译；二进制 `task-dock-r2b.exe`（SHA-256
  `A7B019A867DCBF53DC9AAF31FF8CFCB26C7BD08C5548B19AF8F4AFD8538C4273`）只用于本轮 Dev 验收，
  不替代正式 `task-dock.exe`。
- 原生脚本：`scripts/acceptance-files-native-ops-r2.mjs`，隔离 `TASK_DOCK_DATA_DIR` / WebView2；
  真实 UI 输入路径、Ctrl+L、真实 shell 进程 PEB `CurrentDirectory` 读数
  （`scripts/native-proc-cwd.ps1`），不以 IPC/进程存在/单测替代。证据目录
  [`evidence/native-ops-r2-20261205/`](../files-workspace/windows-native-operations/evidence/native-ops-r2-20261205/README.md)。
- 结果：`PASS 17 / FAIL 2 / NOT_RUN 1`（run `run-20261205-190055`）。
  - PASS：输入路径打开真实目录；Ctrl+L 全选（0..120）；不存在路径保留输入/目录/历史且回退禁用；
    含 `&`、`;`、反引号、`$(` 的合法路径导航；非法命令参数拒绝；cmd / powershell / pwsh 真实 CWD（中文、
    空格、特殊字符）；第二标签、切回第一标签、向右分割、第二窗格、第一窗格均读到各自目录；
    亮/暗主题截图；运行期 0 page/console error。
  - `FAIL` / `BLOCKED`：`wt` 显式启动在本机无新 shell 进程（`wt.exe` 返回 0，无窗口），
    空白处默认入口同因 WT 优先而无 CWD 证据。该两项是宿主 Windows Terminal 运行环境阻塞，
    不是终端参数或 CWD 传参失败；不得据此宣告 WT 通过。
  - `NOT_RUN`：窄窗格/高 DPI 原生截图（未改系统缩放与原生窗口尺寸；13/24 寸响应式仍由既有
    UI 验收与组件测试覆盖，不冒充原生）。
  - B1 原生文本复制：`BLOCKED`。验收时系统剪贴板被非文本内容占用，未获准覆盖；纯函数与组件
    测试不能替代真实系统剪贴板。
- 终端实现补充：`CreateProcessW` + `CREATE_NEW_CONSOLE` + 不设置 `STARTF_USESTDHANDLES`；
  `Command::spawn` 仅加创建标志仍继承 GUI 应用 stdout，cmd 提示符写入 app.log 并退出。
  Rust 定向 `file_workspace` 在加入控制台启动改写前为 98 passed；加入 `CreateProcessW` 后的完整
  重跑未取得退出码（构建锁被他人在途编译占用，记 `NOT_RUN`）；新增引号/控制台标志单测源码已加入，
  不以源码存在替代。

## 34. B2 单任务执行槽与截止时间测试记录（2026-12-05）

### 34.1 覆盖

| 用例 | 断言 |
|---|---|
| `exports_mixed_unicode_paths_in_order_without_duplicates` | 中文/空格路径、文件+文件夹、重复项去重、顺序保持、`copied == requested` |
| `invalid_selection_never_calls_the_writer` | 空选区、超上限、相对路径、失效路径、受保护目录、包含受保护目录的父目录：全部在写前拒绝，writer 不被调用 |
| `lost_paths_and_clipboard_conflicts_are_not_reported_as_complete` | 平台复验丢失路径 → `copied < requested`；`SequenceChanged` → `changed`；`Unverifiable`/无文件对象/错误 → `writeFailed` |
| `deadline_reports_timeout_and_keeps_the_slot_until_native_work_returns` | 50ms 截止对 150ms 工作 → `timeout`；立刻再请求 → `busy`（工作线程未结束）；返回后 → 新任务正常执行 |
| `blocked_path_probe_inside_export_times_out_without_spawning_a_duplicate` | 注入 150ms 慢探测模拟网络共享，经真实 `export_paths_with_probe` → `timeout`；随后 `busy`；结束后释放 |

### 34.2 执行结果

`TASK_DOCK_TEST_MANIFEST=1 npm run cargo -- test --lib -- file_workspace::clipboard_export`

- 退出码 **0**；`Finished test profile in 9m03s`；**5 passed / 0 failed**（过滤掉 3824 条既有用例）。
- 实测：`export_paths` 中文/空格路径与顺序去重、六类校验拒绝、部分成功与 `changed`/`writeFailed`
  映射、`50ms` 截止对 `150ms` 原生工作返回 `timeout` 且第二次请求 `busy`、慢探测模拟网络共享
  同样 `timeout` 并在工作返回后可再次执行。
- 日志：[`evidence/b2-r2-20261205/rust-clipboard-export-tests.log`](../files-workspace/windows-native-operations/evidence/b2-r2-20261205/rust-clipboard-export-tests.log)。
- 说明：首次尝试（16:52）被其他 Agent 当时的 `terminal_tests` 编译错误阻塞，该文件于 16:53
  更新后本轮重跑通过；阻塞期间的日志不作为结论。

## 35. 检查器 Tab 行合并文档工具、搜索与编码元信息并排测试记录（2026-12-05）

### 35.1 覆盖

| 用例 | 断言 |
|---|---|
| `FilesWorkspacePanel.previewPane.test.tsx` →「预览 Tab 行合并文档工具」 | 工具栏渲染在 `.fw-preview-pane-tabs-tools` 内、内容区不再出现 `.fw-preview-toolbar`；`.fw-preview-pane-tablist` 仍是唯一 `role="tablist"`，方向键仍只切换「预览 / 详细信息」；`.fw-preview-text-status` 同时含 `.fw-preview-search` 与 `.fw-preview-text-meta`（含编码标签） |
| `FileTextPreview.layout.test.tsx` | 检查器内工具栏无下边框、无内边距；状态行 `flex-wrap: wrap`；搜索输入区保底 120px；元信息 `white-space: nowrap`；规则不带 `!important` |
| `FileTextPreview.test.tsx` | 文本预览既有行为不回归（分段渲染、搜索定位、复制、字号与换行、图片/PDF 预览不受影响） |

### 35.2 执行结果

- `npx vitest run src/components/files/preview/FileTextPreview.test.tsx
  src/components/files/preview/FileTextPreview.layout.test.tsx
  src/components/files/FilesWorkspacePanel.previewPane.test.tsx`：退出码 **0**，
  3 个文件 **31 passed / 0 failed**。
- `npm run typecheck`：本任务文件 0 错误。同期并存的两处
  `src/components/files/FilesWorkspacePanel.previewPane.test.tsx`（`entryB.path` / `targetB` 未使用）
  与 `src/workbench/creative/development/GitRiskPanel.tsx`（TS2367 / TS2304）属其他在途改动，未在本轮处理。
- 静态走查（Chrome headless 加载真实 CSS 链路与检查器 DOM 克隆）：
  `node tmp/acceptance/files-workspace/inspector-chrome-20261205/probe.mjs`
  - 470 / 360 / 720px：`HEAD=58 TABS=33 TOOLBAR=28 STATUS=35 BODY_TOP=91`，正文起点 126px
    （同结构旧版：360px 180px、404-720px 149px）；
  - 280 / 320px：`TABS=61 STATUS=56 BODY_TOP=141`（页签行、状态行各两行），正文起点 197px；
  - 全部宽度 `OVERFLOW_X=false`；图片预览无工具栏时 `TABS=29`、`BODY_TOP=87`。
  - 截图证据（未入库，位于 `tmp/acceptance/files-workspace/inspector-chrome-20261205/`）：
    `wide-470.png`、`pane-470.png`、`pane-360.png`、`pane-720.png`、`pane-320.png`、`pane-280.png`、`pane-image.png`。

### 35.3 未执行

- Dev 原生 WebView2 观感与深色主题、高 DPI（125/150/200%）折行复核：1420 端口的 `task-dock`
  属其他隔离会话，未抢其窗口与数据，`PrintWindow` 对 WebView2 只得全黑图，release 构建亦未重建，
  本轮无原生证据（记「未执行 / ENVIRONMENT CONTENTION」），以静态走查与单测为准。

## 36. 快速预览双层导航与交接收尾（2026-12-05）

- 先核对已有 stage shell/navigation rail、requestId、会话布局、统一 PDF 页码入口及资源释放链，再修复缺口；没有复制预览系统或覆盖既有并行实现。
- 定向回归：`QuickPreviewDialog.*`、`FilesWorkspacePanel.previewPane`、`FilePane.previewSelection`、`previewSelection`、`previewKind`、`FilePdfPreview.navigation`、`keyboardOwnership`、`mediaLifecycle`、`FileImagePreview`、`FileTextPreview.layout`、`styles-dialog`，合计 **16 文件 / 275 用例通过**。精确命令与机器结果见 `tmp/acceptance/quick-preview-finish-20261205/final-tests.json` 和同目录 `report.md`。
- 新增重点边界：PDF 首页/末页/单页溢出、失焦立即翻页、IME Enter、快速连按、旧 getPage/renderTask 晚到、复合控件和上层弹层；完整来源快照保留、目标缺失诊断、普通关闭与主动交接、来源关闭/换目录/删除、旧异步交接、等待中冻结导航，以及最大活动媒体 token 数为 1。
- B 通道直接加载真实生产组件与 CSS，仅模拟 IPC，PDF/图片/合成音视频由浏览器解码。所需 14 类截图均已取证；另存单文件和缺目标截图。1920/1440/1366/1024/960 五档与 100/125/150% 的 CSS 视口/DPR 仿真矩阵 **15/15** 通过：头部 64–80px、轨道 40×40 或紧凑 32×32、轨道不侵入内容安全区、面板与底栏在视口内。
- 运行态补验：PDF 150% 不选中适应模式；翻页回顶；混合文件加载/失败切换不改变外壳；真实键盘输入不同时改文件与页码；上层 Dialog 阻止穿透，Escape 一次关闭一层。
- `styles:guard` 对明确受影响的 4 个 CSS/TSX 文件、以 HEAD 为基线通过；不使用空暂存区的默认结果充当样式验收。最终全局 typecheck 退出 2：同期 `GitRiskPanel.tsx` 的 TS2367/TS2304，以及 `threadIpc.test.ts:14` 的 TS2554 共三项错误；预览相关文件无类型错误。arch guard 处于报告模式，仍有已有层级/重复树/导入违规，退出 0 不等于违规清零。
- **未执行**：真实 Tauri/WebView2 输入、系统 DPI 125/150%、原生媒体凭证与实际删除交接、安装包及 Release。B 通道、DPR 仿真和 DOM 测试均不能替代这些证据。
- 本轮结论：**CONDITIONAL PASS（A/B 定向范围）**。证据目录 `tmp/acceptance/quick-preview-finish-20261205/`；没有正式 buildId，不升级整项文件预览为原生或 Release 通过。

### 36.1 PDF 拖拽与 200% 缩放复查（2026-12-05）

- 使用开启传统滚动条的 Chromium 和本地 PDF 夹具。修复前在 900 CSS px 高、1133–1151 CSS px 宽的 7 个采样点，200% 下横条反复显隐，画布在两组尺寸间往复切换。相同条件修复后，13 个采样宽度均收敛，渲染指示退出。
- 17 页样本中通过输入和上一页按钮到达第 3 页。验证了 `3 / 17` 紧凑排版、回车和失焦提交、5 CSS px 双向滚动条、325% 时拖动沿两轴移动、移出舞台松手、滚动条仍可拖动、恢复适应宽度后无横向溢出。
- 定向回归 6 文件、98 用例通过，覆盖 PDF 导航、滚动条出现时不重绘、真实视口变化只重绘一次、拖拽接线和预览回归。定向样式检查通过。全局 typecheck 仍受 `GitRiskPanel.tsx` 两处在途错误阻断。
- 浏览器证据在 `tmp/acceptance/pdf-pan-zoom-20261205/`。替换的只有本地样本数据，PDF 画布与手势均由生产组件执行。此轮未执行原生 WebView2 或系统 DPI 操作。

## 37. 磁盘、目录大小与 ZIP（2026-12-06）

归档产物定位回归：在窗格搜索 `zip` 并筛选「压缩包」，分别执行「解压到同名文件夹」和「解压到…」。
成功后目标目录中的实际产物行应可见且选中，按 Enter 进入后能看到文件内容。若任务期间修改搜索词或筛选，
完成时保留新现场。覆盖 `FilePane.archiveEntries.test.tsx` 与 `useFileArchiveActions.test.tsx`。

本轮复用统一卷目录、资源空间扫描和文件任务队列；以下是新增范围的检查要求，执行结果与未覆盖项见[验收记录](../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)。历史批次结果不计入本轮。

| 范围 | 自动化重点 | 原生 Dev 必验 |
|---|---|---|
| 目录大小 | 本地路径、预算和取消；权限错误、重解析点与不完整统计；保护树及其别名拒绝/排除且不泄漏内容；换目录/选区/项目后旧结果不回填；资源页继续使用同一扫描引擎 | 中文目录、目录项数和已扫描文件大小与夹具一致；取消后终态与界面一致 |
| 卷详情与系统动作 | 展示所有合法挂载点、容量未知不显示 0；不可用卷或非法挂载点不可执行动作、过期快照有说明；盘符根属性与挂载目录属性区分；刷新失败保留可解释状态 | 从正常打开文件夹入口展开卷详情；Explorer、驱动器属性指向所选卷；整卷容量与扫描文件合计分名 |
| 网络驱动器 | 映射成功/取消/失败与重复提交；断开确认保留盘符/UNC、取消不执行、后端身份复核和非强制策略；超时仍持槽；完成后刷新与卷键失效 | Windows 原生映射/凭据界面；真实映射与断开须另用授权夹具验证，本轮不操作用户实际映射盘 |
| ZIP 创建 | 中文及空格名、空目录、多选；保留原文件；无覆盖发布与重名保留两者；条目/深度/字节预算；取消和失败清理暂存 | 从右键和更多操作创建；确认到队列再到实际产物；ZIP 在系统工具中可读取 |
| ZIP 解压 | 穿越/绝对路径/ADS/设备名、大小写别名、文件目录冲突、加密及链接拒绝；sourceVersion/expectedVersion 绑定、源变更拒绝；预校验后独占创建最终目录；预算与取消；按创建身份倒序清理及外来内容保留 | 预览与落盘相符；连续重名仍保留旧内容；运行中目录可能可见但不记完成；失败/取消及未清理数量和首个错误如实报告 |
| 文件任务队列 | ZIP 使用既有权威任务与报告；排队、字节进度、取消/暂停及终态能力如实展示；上下文变化不改写新现场 | 完成/失败提示与报告、磁盘产物一致；不产生第二套队列或假取消 |

实际扫描只合计可读取文件的逻辑字节数，不把它写成整卷已用容量或实际分配空间。UNC、USB/光驱/无盘符设备、原生窗口和 Release 证据必须独立记录。

### 37.1 已执行的定向检查

| 命令 | 结果 | 证据范围 |
|---|---|---|
| 联合 Vitest（下列完整命令） | 退出 0，15 文件 / 187 项通过 | 2026-12-06 18:53:58，76.12 秒；stdout/stderr 为 `tmp/acceptance/files-windows-tools-20261206/ui-final.log` |

```powershell
node node_modules/vitest/vitest.mjs run --maxWorkers=1 FilePane.archiveEntries.test.tsx useFileArchiveActions.test.tsx OperationQueueBar.test.tsx FilePane.menuSafety.test.tsx FilePane.systemActions.test.tsx FolderSizeSummary.test.tsx DiskSpaceAnalyzer.test.tsx OpenFolderLocations.drives.test.tsx folderLocationVolumes.test.ts FilesWorkspacePanel.openFolder.test.tsx fileJobs.test.ts operationQueue.test.ts FilesWorkspacePanel.hydration.test.tsx src/lib/filesWorkspace/persist.test.ts FilesWorkspacePanel.scope.test.tsx
```

该轮包含 ZIP `sourceVersion/expectedVersion` 身份绑定、真实菜单入口与解压确认、上下文失效、
既有队列 completed/cancelled/failed/partial 和按需结果、扫描取消/保护排除、卷详情与网络入口。
早期分组运行不再用作最终数字；上述日志是联合回归证据。
该轮已包括产物回显修复、own settings echo、跨目录新选区、持久化和项目作用域。
对应修复的单独机器证据为 `tmp/acceptance/files-windows-tools-20261206/selection-regression.json`（3 文件 / 31 项，`success=true`），与联合回归重叠，不累加；原生最终结果见 §37.2。

该单独回归实际命令（退出 0）：

```powershell
npx vitest run src/components/files/FilePane.archiveEntries.test.tsx src/components/files/FilesWorkspacePanel.hydration.test.tsx src/lib/filesWorkspace/persist.test.ts --maxWorkers=1 --reporter=json --outputFile=tmp/acceptance/files-windows-tools-20261206/selection-regression.json
```

归档 CSS/Dialog/FilePane/QueueBar 明确文件范围的 `styles:guard` 命令输出通过；
`node scripts/styles-guard.mjs --files src/components/files/folder-size-summary.css,src/components/files/FolderSizeSummary.tsx,src/components/resource/DiskSpaceAnalyzer.tsx --base HEAD`
也通过。不把未执行的原生桌面或真实文件 I/O 算入上述结果。
卷详情的 `node scripts/styles-guard.mjs --files src/components/files/files-locations.css,src/components/files/VolumeDetails.tsx,src/components/files/OpenFolderLocations.tsx`
明确 3 文件范围检查通过。
该次日志为 `output/playwright/drive-details-20261206/styles-guard.log`。探索浏览器截图因夹具样式链不完整，不作为视觉通过证据；修正夹具后未复跑。

当前全仓类型检查仅被 `ComponentLibraryPanel.test.tsx:141` 的既有 TS2769 阻断，日志
`tmp/acceptance/files-windows-tools-20261206/typecheck-final.log`；本轮未修改该文件。

Rust 实际定向命令：

```powershell
node scripts/agent-build-command.mjs cargo test --locked --lib --jobs 1 -- file_workspace::archive:: fsops::archive:: commands::file_workspace_network:: resource_cleanup::analysis mapping_change_refresh --test-threads=1
```

结果为 `ENVIRONMENT BLOCKED`：`lib test` 编译失败，`novel_sources/tests/mod.rs:111` 缺少 `read_scan`，
`shelf/url_download/proxy_fetch.rs:335–336` 的 `Upgraded` 不满足 AsyncRead/AsyncWrite，共 5 处错误。
日志为 `tmp/acceptance/files-windows-tools-20261206/rust-tests.log`；本轮 Rust 单元未运行，不记通过。

### 37.2 原生 Dev 命令与证据边界

独立桌面驱动在当前 Dev EXE 上最终 12/12 通过；命令为：

```powershell
python scripts/acceptance/isolated_desktop.py -- node tmp/acceptance/files-windows-tools-20261206/driver.mjs --origin http://localhost:1422
```

驱动先校验 EXE 晚于相关 Rust 源码、Dev URL 与来源一致，并比对 Vite `?raw` 与当前磁盘源码；
不使用旧二进制作本轮证明。结果写入该目录的 `native-*/results.json`，截图仅证明隔离 WebView2 内容。
实际覆盖外部 Python ZIP、中文内容与空目录、连续同名四份、穿越和源替换拒绝、真实菜单/确认/队列/产物选中，
CRC 损坏内容的失败回收和已有文件保留，以及目录扫描与卷详情。
网络命令只验证非法根的早期拒绝，不操作真实映射。系统 Explorer/驱动器属性窗口、物理手感、
扫描取消竞态与权限/重解析点/预算原生边界、Release 均不由此驱动证明。

最终结果为 `tmp/acceptance/files-windows-tools-20261206/native-2026-12-06T11-35-40-694Z-8f042b/results.json`，
12/12，通过的 EXE SHA-256 为 `942a3a47ca2e15d68241e0a651082dda065a85e76915f7dfcc6aaa62a1fa59bc`。
运行前后均核对相关源码未漂移。早期 10/10 与后续同名改名/产物回显失败记录保留为历史；
当前按直接预占最终目录和选区修正后的最终轮次判定，范围见[验收记录](../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)。

## 38. 打开文件夹的目录语义检索（2026-12-14）

入口：文件工作区「打开文件夹」对话框，内容区顶部搜索框。即时结果来自对话框已有的
常用位置 / 最近目录 / 固定目录 / 项目根 / 磁盘卷（不额外发 IPC）；更深的叶子目录由
`scanFolders`（`useFolderDeepSearch` 内的非 React 入口）在「逐级浏览当前目录 + 最近/固定/项目根 + 常用位置」下受限扫描
（深度 3、≤180 个目录、≤60 条命中、6 秒时间预算、200ms 去抖，换词即取消调度）。

| 范围 | 自动化重点 | 原生 Dev 必验 |
|---|---|---|
| 中英文同义 | `桌面` 与 `desktop` 命中同一已知文件夹；`桌面` 命中英文 `Desktop` 目录；`d盘` 只命中 D: 盘 | 中文系统下「桌面 / 文档 / 下载」的真实路径与显示名 |
| 深度检索 | 最近目录下的叶子目录可被找到；命中行按当前落点模式打开；无关目录不进结果 | 真实磁盘上的中文深层路径、OneDrive 重定向目录与网络盘 |
| 状态与上限 | 扫描中 / 空结果 / 达上限 / 目录不可读四态文案；换词后旧代次结果不写回 | 关闭对话框或换词后不再有结果回填 |

### 38.1 已执行

| 命令 | 结果 | 证据范围 |
|---|---|---|
| `npx vitest run src/lib/filesWorkspace/folderSemantics.test.ts src/components/files/FolderSearch.test.tsx src/components/files/OpenFolderBrowser.test.tsx src/components/files/OpenFolderLocations.drives.test.tsx src/components/files/FilesWorkspacePanel.openFolder.test.tsx --maxWorkers=1` | 退出 0，5 文件 / 74 项通过 | 2026-12-14 20:01，29.22 秒；含 16 项语义匹配、8 项组件与时间预算用例 |
| `npx vite-node tmp/acceptance/folder-semantic-search-20261214/run.mts` | 退出 0，11/11 项通过 | 2026-12-14 20:01，真实磁盘；脚本直接 import 产品源码，只把 `fs_list_dir` 的 IPC 传输换成 Node fs（按 Rust `list_entries` 的分页契约回填），证据 `tmp/acceptance/folder-semantic-search-20261214/results.json` |

真实磁盘样本（脚本同一台机器、同一次运行）：输入 `桌面` 命中 `D:\one drive\OneDrive\桌面`（100 名称一致），
`desktop` 命中同一路径（86 同义概念），`d盘` 命中 `D:\`（94 盘符）；深度扫描在 180 目录 / 6 秒预算内
找到 `…\小说\群生纪`（100）、`…\小说`（100）、`…\凡几\第一卷：旧史无名`（87）、`D:\Develop\task_dock\src`（100），
全轮 `failedDirs=0`、单次耗时 1.6–2.9 秒，均如实标注 `truncated=true`（目录数先到上限）。

`node scripts/architecture/size-guard.mjs --changed-file …`（6 个手写文件）0 违规；
`node scripts/styles-guard.mjs --files src/components/files/css/folder-search.css src/components/files/files.css`
通过（未新增字面值）。

### 38.2 未覆盖

- 原生窗口与真实键盘路径未执行（脚本只替换了 IPC 传输层，没走窗口渲染与键盘事件），不得记为原生通过。
- 网络盘 / 权限受限目录下的时间预算行为未单独构造；本轮真实磁盘样本为 OneDrive 桌面 + 项目根。
- `node scripts/component-manifest.mjs --check` 在本轮改动前即报不同步（工作树其他任务未重新生成清单），
  与本功能无关；本功能未改动组件清单生成物。
