# 文件工作区唯一功能登记表（Feature Registry）

- 日期：2026-11-24（Asia/Shanghai）
- 最近更新：2026-12-06（磁盘、目录大小与 ZIP；状态见各 Feature）
- 阶段：**R14.2 检查器嵌入目录窗格**（沿用 R14 预览系统：快速预览重做、Markdown 双模式、文件内搜索；
  R14.2 把检查器由「工作区右侧独立列」改为嵌进活动目录窗格；jsdom 全绿 + 静态样式走查，原生验收未执行）
- 模块：`workspace/files`
- 相关文档：[技术架构与数据模型](../architecture/files-workspace.md)、
  [测试矩阵](../testing/files-workspace.md)、[验收矩阵](../acceptance/files-workspace.md)
- 既有专项记录：[矩形框选与选择状态](../files-workspace-marquee-selection.md)、
  [ARCHITECTURE 文件工作区章节](../ARCHITECTURE.md)、[WORKSPACE_PROJECTS](../WORKSPACE_PROJECTS.md)、
  [shelf/README](../shelf/README.md)、[global-search/README](../global-search/README.md)

> 本文件是文件工作区**唯一**功能台账。功能、接口、数据结构变化时必须同步更新本文件；
> 其他文档只记录实现细节、测试结果与验收结论，不另建第二份功能清单。

---

## 1. 维护规则与事实优先级

1. **事实优先级**：代码与可复现输出 > 测试/真机证据（命令、时间、退出码、证据路径）> 文档。
   本文档与代码冲突时以代码为准，并在本文「变更记录」中更正。
2. **禁止重复登记**：同一能力只能有一个 Feature ID；发现重复实现时先登记「重复实现风险」，
   在架构文档确定唯一实现后再开发。
3. **状态只允许**：`PLANNED`、`DESIGNING`、`IMPLEMENTING`、`TESTING`、`PARTIAL`、`PASS`、
   `BLOCKED`、`DEPRECATED`。
4. **Dev 不替代 Release**：`main@ec779f3` 是第一轮历史基线，[第一轮独立验收报告](../files-workspace/windows-integration/02-Phase1修复与独立验收报告-20261204.md)不作当前结论。第二轮启动于 `main@02746a29171abef08c15fdfe4ff0184316e2537a` 的共享工作树；[第二轮专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)将实际隔离 Dev 二进制 SHA-256 `20afdb6568c9ac5dcdd6bf33edacbdce5c0282069b380e67fa35f44eafe2cc3a` 与[第二轮构建后源码指纹](../files-workspace/windows-integration/evidence/round2-20261204/source-scope-post-build.json)绑定。最终收口工作树以[本轮源码范围指纹](../files-workspace/windows-integration/evidence/final-20261204/source-scope.json)识别，不与第二轮二进制混用；见[最终收口报告](../files-workspace/windows-integration/04-Phase1最终收口与交付报告-20261204.md)。
5. **每个 Feature 的 DoD**（进入 `TESTING` 的最低条件）：
   产品方案、UI 入口、API/函数、数据模型、错误处理、自动化测试、实际交互测试、验收证据、
   本表状态更新，九项齐全。缺少任一项不得标 `PASS`。
6. **防遗漏流程**：代码完成 → 测试完成 → 本文状态更新 → 验收文档更新 → 记录 commit/snapshot。
   禁止「代码完成但文档没更新」「文档标 PASS 但无测试证据」「UI 完成就认为功能完成」。

### 1.1 状态判定口径

| 状态 | 判定 |
|---|---|
| `PLANNED` | 无实现；仅有产品或技术方案 |
| `DESIGNING` | 方案评审中；数据结构/接口未冻结 |
| `IMPLEMENTING` | 本轮正在写代码 |
| `TESTING` | 代码已实现，测试文件存在，但本轮回归/原生验收未完成 |
| `PARTIAL` | 只实现一部分能力或只覆盖部分边界；缺口在「现有/目标」中写明 |
| `PASS` | 本轮或指定构建版本上，自动化 + 必要原生验收均有可追溯证据 |
| `BLOCKED` | 外部依赖或环境阻塞，且不能在当前范围解决 |
| `DEPRECATED` | 被唯一新实现替代，保留登记与迁移说明 |

### 1.2 优先级口径

- **P0**：文件工作区作为可用文件管理器的基础闭环；缺失会导致核心流程不可用或数据风险。
- **P1**：TaskDock 差异化能力（多目录工作台、暂存、项目空间、设备互传、撤销、标签）。
- **P2**：高级/长期能力（自动化、智能分析、压缩、关系图），允许分阶段交付。

---

## 2. 总览

| 维度 | 数量 |
|---|---|
| Feature 总数 | **63** |
| P0 / P1 / P2 | **23 / 26 / 14** |
| 已有实现（TESTING + PARTIAL） | **51** |
| 待开发（PLANNED） | **12** |
| PASS（本轮） | **0** |
| BLOCKED / DEPRECATED | **0 / 0** |

校验：32 TESTING + 19 PARTIAL + 12 PLANNED = 63；23 + 26 + 14 = 63。

> 2026-11-30 修正：上一轮总览写 51 / 22 P0 / 23 TESTING / 12 PLANNED，源自 2026-11-29
> 新增 `FW-FILE-005` 后未同步总数。现按逐项标题真实统计统一为 52 / 23-19-10 / 24-17-11；
> 未新增任何 Feature ID。
>
> 历史（2026-12-03，仅文档并入）：正式登记 10 个新 ID（`FW-WIN-001` 至 `FW-WIN-005`、
> `FW-VIEW-001`、`FW-CLIP-002`、`FW-NET-001`、`FW-DEV-001`、`FW-SHELL-001`），全部为
> `PLANNED`，未新增实现或测试证据；总数更新为 62 / 23-25-14 / 24-17-21。
>
> 2026-12-03 Phase 1 实现：`FW-WIN-001`、`FW-WIN-002` 进入 `TESTING`；`FW-WIN-003`
> 已完成卷标、文件系统、类型、状态、缓存态与容量展示，2026-12-04 修复后一并转 `TESTING`。总数仍 62，
> 统计更新为 27 TESTING / 17 PARTIAL / 18 PLANNED；未执行 Release 构建。
>
> 2026-12-14 按逐项小节重算（63 个 `#### FW-` 小节，逐条读标题状态）：发现三处未同步——
> ① `FW-SEARCH-004` 目录语义检索已登记小节且为 `TESTING`，但汇总表 TESTING 列表漏列；
> ② `FW-UNDO-001`、`FW-VIEW-001` 小节均为 `PARTIAL`，汇总表却仍列在 `PLANNED`；
> ③ 总数与优先级仍是 62 / 23-25-14。现统一为 **63 / 23-26-14 / 32-19-12**，未新增或删除任何 Feature ID。
> 本表以逐项小节为事实源，汇总行只在改完小节后同步。

按状态：

| 状态 | 数量 | Feature |
|---|---|---|
| TESTING | 32 | FW-LAYOUT-001、FW-SELECT-001、FW-SELECT-002、FW-DRAG-001、FW-FILE-001、FW-FILE-002、FW-FILE-003、FW-FILE-004、FW-FILE-005、FW-NAV-002、FW-OPS-001、FW-OPS-002、FW-OPS-003、FW-SEARCH-001、FW-SEARCH-002、FW-SEARCH-004、FW-RENAME-001、FW-RECYCLE-001、FW-SMART-002、FW-COMPARE-001、FW-PREVIEW-002、FW-PREVIEW-003、FW-PREVIEW-004、FW-PREVIEW-005、FW-WORKSPACE-002、FW-WIN-001、FW-WIN-002、FW-WIN-003、FW-CLIP-002、FW-ARCHIVE-001、FW-WIN-005、FW-NET-001 |
| PARTIAL | 19 | FW-NAV-001、FW-OPS-004、FW-SEARCH-003、FW-INFO-001、FW-SYS-001、FW-SYS-002、FW-WORKSPACE-001、FW-WORKSPACE-003、FW-FAV-001、FW-FAV-002、FW-FILTER-001、FW-COLLECT-001、FW-COLLECT-002、FW-PROJECT-001、FW-DEVICE-001、FW-PREVIEW-001、FW-DRAG-002、FW-UNDO-001、FW-VIEW-001 |
| PLANNED | 12 | FW-FILTER-002、FW-TAG-001、FW-HISTORY-001、FW-AUTO-001、FW-SMART-001、FW-SMART-003、FW-PROJECT-002、FW-COLLECTION-001、FW-RELATION-001、FW-WIN-004、FW-DEV-001、FW-SHELL-001 |

> 说明：`FW-LAYOUT-001`、`FW-SELECT-001/002`、`FW-DRAG-001/002`、`FW-RENAME-001`、
> `FW-RECYCLE-001`、`FW-COMPARE-001`、`FW-PREVIEW-001` 是为覆盖现有能力而**补充登记**的 ID；
> 任务原文 P0 清单中的「矩形框选/多选/跨目录拖拽」因此有了永久标识，不再以自然语言散落。

---

## 2.5 产品方案

### 2.5.1 定位

> **Windows 文件系统之上的多目录生产力工作台**，不是「另一个资源管理器」。

差异化不在于「能复制/删除」，而在于：

1. **多目录同时在场**：一个窗口内多个目录并排/分栏，跨目录操作不需要来回切窗口。
2. **选择 → 暂存 → 预演 → 执行**：批量操作前先收集、先预演、再执行，降低误操作。
3. **项目文件空间**：项目绑定多个目录与角色，打开项目即恢复现场。
4. **与 TaskDock 其他能力联动**：暂存架、任务、项目、手机互传、回收站、活动历史。

### 2.5.2 核心工作流（目标）

```text
打开项目
  → 恢复上次文件工作区布局
  → 同时打开多个目录（代码 / 素材 / 构建 / 文档）
  → 搜索 / 筛选 / 框选 / 多选
  → 加入暂存架
  → 跨目录拖拽或构建投递计划
  → 操作预演（数量 / 字节 / 冲突 / 无权限）
  → 确认
  → 后台操作队列（进度 / 暂停 / 取消 / 重试）
  → 完成
  → 操作历史
  → 必要时撤销（仅可逆操作）
```

### 2.5.3 UI 信息架构

```text
顶部工具栏
├── 导航（前进 / 后退 / 上一级 / 地址栏）
├── 搜索（当前目录 / 所有打开目录 / 工作区 / 项目）
├── 筛选（类型 / 大小 / 时间 / 预设）
├── 排序
└── 更多（布局 / 模板 / 重复文件 / 文件夹对比 / 回收站）

主区域
├── 多目录窗格（标签 / 分栏 / 最大化）
├── 文件列表或网格（虚拟化 / 框选 / 多选）
└── 操作队列条（底部，运行中与最近任务）

右键菜单
├── 打开 / 打开方式 / 在资源管理器中显示 / 在终端中打开
├── 复制 / 剪切 / 粘贴 / 复制路径 / 复制文件名
├── 重命名 / 批量重命名 / 删除 / 永久删除
├── 收藏 / 加入暂存架 / 加入收藏集 / 标签
├── 压缩 / 解压（P2）
└── 属性

侧边面板（按需，不挤占主区域）
├── 详细信息
├── 操作队列
├── 收藏 / 最近访问
├── 暂存架
└── 活动历史
```

### 2.5.4 产品原则

1. **非破坏优先**：默认回收站；永久删除独立入口；外部拖入恒复制；标签/收藏/集合不移动文件。
2. **先预演后执行**：批量移动/复制/删除/解压/自动化默认先给预演；高风险操作不得绕过。
3. **可观察**：每个长任务有进度、终态、失败明细；不显示假取消、假成功。
4. **能力复用**：暂存架、设备传输、回收站、项目容器不重建；文件工作区只做入口与编排。
5. **渐进披露**：主界面保持干净，高级能力进「更多」/侧栏/对话框，不把所有按钮堆进文件行。
6. **大目录优先**：任何新功能都必须先证明不破坏虚拟化与 25k 文件的交互。

### 2.5.5 非目标

- 不实现完整的 Windows Shell 替代（不接管系统右键菜单、不替换默认文件关联）。
- 不实现云盘同步/版本控制（设备互传仅限已配对移动端）。
- 不基于 AI 猜测文件关系或自动移动用户文件。
- ZIP 按 `FW-ARCHIVE-001` 分阶段交付；自动化、相似图片等能力仍单独登记，未随 ZIP 扩展。

---

## 3. Feature Registry

### 3.1 窗格、布局与导航

#### FW-LAYOUT-001 多窗格布局与标签会话 `P0` · `TESTING`
- 目的/场景：一个窗口同时浏览多个目录；布局变化不丢已打开目录。
- 现有：是。`src/lib/filesWorkspace/model.ts:27-33`（窗格≤12/树深≤6/标签≤12/比例）、
  `model.ts:82-189`（分割/移除/交换/比例）；`src/store/useFilesWorkspaceStore.ts:167-278`
  （树、标签、最大化、收纳、布局撤销栈）；`src/lib/filesWorkspace/persist.ts:14-267`；
  `src/components/files/FilesWorkspacePanel.tsx:1754-1940`（工具栏/预设/模板）；
  `src/components/files/FilePane.tsx:1348-1616`（标签栏/分栏菜单）。
- 目标 UI：顶部工具栏布局菜单、模板抽屉、布局编辑模式；保持现入口，不新增第二套布局面板。
- 目标 API/函数：沿用 `splitPane/removePane/updateRatio/swapPanes/applyLayoutPresetPreservingTabs/
  applyTemplate/saveCurrentAsTemplate/undoLayout/redoLayout`；不新增替代 Store。
- 数据模型：`SplitNode`、`PaneState`、`FolderTab`、`FilesWorkspacePersisted`（设置键
  `file_workspace_layouts`，states≤8/模板≤20/≤256KB）。
- 依赖：无（其他能力的容器）。
- 测试/验收：`model.test.ts`、`persist.test.ts`、`layoutTransfer.test.ts`、
  `FilesWorkspacePanel.splitter.test.tsx`、`FilesWorkspacePanel.drawer.test.tsx`、
  `FileList.layout.test.tsx`、`FileList.scroll.test.tsx`；本轮未执行。
  验收：布局切换保留标签/导航/选择语义；强制重启恢复；容量阻止不静默丢标签。

  **R10 扩展（2026-11-19，方案已定，代码/测试未执行）**：本 Feature 是 R10「标签会话模型、
  分割窗格与空窗格管理重构」唯一承载 ID，不另建新 ID。扩展子能力（均为本 Feature 的实现细节，
  不单列 Feature）：
  - **标签起始目录身份**：`FolderTab` 新增 `openedPath`（用户最初添加的目录），与 `path`
    （当前浏览位置）分离；`openedPath` 是身份与显示来源，不是权限边界。
  - **标签名称稳定**：`tabTitle()` 由 `basename(tab.path)` 改为 `basename(tab.openedPath)`；
    面包屑继续用实时 `path`。悬停 Tooltip 显示「名称 + 完整起始路径」。
  - **标签完整会话复制**：新增纯函数 `duplicateTab(sourceTab)` 深拷贝全部可持久化浏览状态；
    `splitPane()` 改用它复制当前激活标签，不再只复制 path 后 `makeTab()` 重建。
  - **空窗格管理**：新增 `closeEmptyPane()` / `closeAllEmptyPanes()`，UI 空窗格保留统一窗格框架与
    关闭/更多入口；最后一个窗格受 Store 层保护。
  - **持久化兼容**：`PersistedTab` 追加 `openedPath` 及会话字段（可选），
    `hydrate()` 以 `openedPath ?? path` 迁移旧数据；模板/归一化同步扩展。
  - 三层职责：**标签=独立可恢复的目录浏览会话；窗格=承载标签的容器；布局=窗格的组织结构**。
  - 状态：本轮先 `DESIGNING` → 代码实现后转 `IMPLEMENTING` → 测试/原生证据齐全才可 `PASS`。

  **2026-12-06 分栏行为修正**（以下为当前规则，R10 历史验证不计入本轮）：
  - 「打开文件夹」选择目录后向左/右/上/下分栏，以所选目录新建独立标签会话；来源窗格没有标签时也可执行。
    直接分割仍复制活动标签的完整会话；取消、无效目录或布局容量阻止时不创建标签或窗格。
  - 无标签、空白标签和正常目录窗格的顶部右侧均提供同一专用关闭按钮；最后一个窗格禁用。
    有标签时复用现有转移、容量提示和收纳流程，标签自身的关闭按钮仍只关闭该标签。
  - 空窗格专属右键和「关闭所有空窗格」仍只处理 `tabs.length===0`，不把空白标签算为空窗格。
    顶部关闭及菜单控件独立于横向滚动的标签区，窄窗格下仍须可达。

#### FW-NAV-001 地址栏（面包屑 / 路径输入 / 复制路径） `P0` · `PARTIAL`
- 目的/场景：快速看清当前位置并跳转到任意绝对路径；Windows 用户习惯 Ctrl+L。
- 现有：是（部分，本批扩展）。`FilePane.tsx:1410-1484` 面包屑 + 可编辑路径输入（Enter 跳转、
  Escape 取消、blur 取消）；`FilesWorkspacePanel.tsx` Ctrl+L 聚焦路径输入；
  `FilePane.tsx` 复制路径；`useFilesWorkspaceStore.ts:73-88,207` 每标签导航历史；
  本批新增地址栏路径历史下拉（最近目录，可清除；`clearRecentDirs` + Store 测试）。
  2026-12-05（A1）：Ctrl+L 聚焦后**全选**路径；输入支持 `cmd` / `powershell` / `pwsh` / `wt`
  命令分流（`classifyAddressInput` 纯函数）、`.` 保持、`..` 上一级、非法输入行内拒绝；
  建议层只列白名单命令。`F5/F6` 迁移仍未做。
  2026-12-05（R2 整改）：路径提交改为事务——先 `validateFolderPath`（新增 `fs_probe_directory`
  只读探测，区分不存在 / 不是目录 / 权限拒绝 / 网络不可达 / 其他不可读），成功后才
  `openInPane`；失败保留输入、原目录、选择、历史与最近目录；探测期间单窗格防重复提交，
  请求绑定 paneId / tabId / 工作区作用域，切换标签、窗格、项目或取消编辑后旧结果丢弃。
  分类器改 `Map` 白名单，`constructor` / `toString` / `__proto__` 不再进入终端意图；
  合法绝对/UNC 路径中的 `&`、`;`、反引号、`$(` 不再被误拒；盘符根归一 `C:\`，
  设备命名空间与超长路径明确拒绝。**验收校正**：历史 A1 原生记录
  （`evidence/native-ops-20261205`）只验证 IPC 与命令分流，地址栏真实输入框交互
  为 `NOT_RUN`，不得记完整 `DEV VERIFIED`。2026-12-05 R2 原生已补证 cmd / powershell / pwsh
  真实 CWD、地址栏输入/全选、事务失败与特殊字符路径；`wt` 因宿主无窗口记 `BLOCKED`，
  空白默认入口同因 WT 阻塞。故仍不记完整 `DEV VERIFIED`，本项保持 `PARTIAL`。
- 路径栏支持直接输入和面包屑分段；「复制当前目录路径」在路径输入框右侧、「最近目录」左侧，复制已打开的目录，不复制尚未提交的输入。
- 目标 API/函数：新增 `getPanePath / setPanePathInput / commitPanePathInput /
  cancelPanePathInput / navigatePaneToPath / getPaneNavigationHistory /
  clearPaneNavigationHistory`；复用 `openInPane / navigate`。
- 数据模型：`FolderTab.history[] + historyIndex`（已有）；路径输入为 UI 会话态，不落库。
- 依赖：FW-WORKSPACE-002。
- 测试/验收：`FilePane.browse.test.tsx`、`useFilesWorkspaceStore.test.ts`；缺口：路径历史
  列表、历史清理 API、无效路径的显式校验反馈。验收：Ctrl+L→输入→Enter 跳转；Escape
  不改路径；复制路径与真实路径一致；历史前进/后退不串标签。

#### FW-NAV-002 前进 / 后退 / 上一级 `P0` · `TESTING`
- 目的/场景：像资源管理器一样按历史导航，每个窗格独立。
- 现有：是。`useFilesWorkspaceStore.ts:207` `navigate(paneId, "back"|"forward"|"up")`；
  `FilePane.tsx:1249-1251` 可用性判断、`1390-1404` 工具栏按钮；
  `FilesWorkspacePanel.tsx` 键盘处理新增 `Alt+Left / Alt+Right / Alt+Up`（活动窗格）。
- 目标 UI：工具栏前进/后退/上一级按钮 + 键盘快捷键。
- 目标 API/函数：`canNavigateBack / canNavigateForward / canNavigateUp / navigatePaneBack /
  navigatePaneForward / navigatePaneUp`（包既有 `navigate`）。
- 数据模型：每标签 `history/historyIndex`（已有）。
- 依赖：FW-NAV-001、FW-LAYOUT-001。
- 测试/验收：`useFilesWorkspaceStore.test.ts`、`FilesWorkspacePanel.dragLifecycle.test.tsx`
  新增 Alt 导航用例（本批已通过）；缺口：关闭标签后的历史清理断言。
  验收：每窗格历史独立；换布局不丢历史；关闭窗格无残留。

### 3.2 选择与拖拽

#### FW-SELECT-001 文件选择系统（单选/多选/Ctrl/Shift/键盘） `P0` · `TESTING`
- 目的/场景：所有高级文件操作的统一选择基础；不允许第二套 selection state。
- 现有：是。`useFilesWorkspaceStore.ts:168,275-276`（`selection: Record<paneId,{paths,anchor}>`、
  `setSelection/clearSelection/removePathsFromSelections`）；`FilePane.tsx:352`（focusedPath
  与选择分离）、`649-740`（点击/右键/键盘合并）；`FileList.tsx:389-437`（选中/焦点/落点 props）。
- 目标 UI：行/卡片选中、焦点环、Shift 范围、Ctrl 切换、Ctrl+A、方向键/Home/End、右键保留多选。
- 目标 API/函数：`getSelectedItems / setSelectedItems / addSelectedItems / removeSelectedItems /
  clearSelection / selectAll`（薄封装既有 Store action，不复制状态）。
- 数据模型：`PaneSelection { paths: string[]; anchor: string | null }`。
- 依赖：FW-LAYOUT-001。
- 测试/验收：`FilePane.selection.test.tsx`、`useFilesWorkspaceStore.test.ts`；
  本轮未执行。验收：焦点≠选中；右键已选项保留整组；过滤/刷新后选择与真实条目一致。

#### FW-SELECT-002 矩形框选 `P0` · `TESTING`
- 目的/场景：空白处拖拽快速选择区域；大目录下不遍历全部 DOM。
- 现有：是。`src/lib/filesWorkspace/marqueeSelection.ts` 全量（几何/合并/自动滚动/键盘索引）；
  `FileList.tsx:242-269,537-643`（虚拟可见范围、5px 阈值、rAF、Escape/PointerCancel）；
  `FilePane.tsx:702-740`（replace/add/toggle 合并）；专项说明
  `docs/files-workspace-marquee-selection.md`。
- 目标 UI：半透明矩形、自动滚动、Shift 并集、Ctrl 对称差、Escape 恢复基准。
- 目标 API/函数：`beginMarqueeSelection / updateMarqueeSelection / commitMarqueeSelection /
  cancelMarqueeSelection`（现有实现为组件内状态机 + 纯函数，计划提取薄 facade）。
- 数据模型：`MarqueeRect / MarqueeGeometry / MarqueeEntry`（内存态，不落库）。
- 依赖：FW-SELECT-001。
- 测试/验收：`marqueeSelection.test.ts`（含 25000 项候选）、`FileList.marquee.test.tsx`；
  本轮未执行。验收：贴边不命中；取消恢复基准；框选自身零文件 IPC。

#### FW-DRAG-001 应用内文件拖拽（同目录/跨窗格/跨目录） `P0` · `TESTING`
- 目的/场景：把文件拖到另一窗格/文件夹行，完成复制或移动。
- 现有：是。`src/lib/filesWorkspace/interactions.ts:22-275`（单例拖拽协调器、默认同卷移动/
  跨卷复制、Ctrl=复制/Shift=移动、释放前显示）；`FilePane.tsx:444-600`（命中与落点）；
  `src/lib/filesWorkspace/transfer.ts`（冲突探测/目标选择/成功源清理）；
  `volumeCache.ts`（真实卷键）。
- 目标 UI：拖拽 ghost、落点预览、文件夹行高亮、取消路径。
- 目标 API/函数：`startFwDrag / moveFwDrag / finishFwDrag / cancelFwDrag /
  validateFileDrop / resolveEffect`（已有）。
- 数据模型：`FwDragPayload / FwDropZone / FwDragState`。
- 依赖：FW-SELECT-001、FW-FILE-001/002、FW-OPS-004。
  2026-11-28 增补顶栏垃圾桶：文件拖到 `.fw-trash-drop` 后释放，走 `fsDeleteJobStart(paths,false,…)`
  移入 Windows 回收站（可恢复），不是永久删除；垃圾桶只在文件数据源显示，标签/外部载荷不命中。
  同时把宽窗重复的「保存为布局模板」从固定工具栏移除（仍保留在「更多」菜单与布局抽屉）。
- 测试/验收：`interactions.test.ts`、`FilePane.drag.test.tsx`、
  `FilesWorkspacePanel.dragLifecycle.test.tsx`、`TrashDropTarget.test.tsx`、`transfer.test.ts`；
  2026-11-28 垃圾桶落点已做 8 文件 93 passed 与原生 Dev 拖放取证。
  验收：取消/失焦/卸载零 IPC；跨目录落盘真实成功；同卷移动跨卷复制。

#### FW-DRAG-002 外部 OS 拖入 / 拖出 `P1` · `PARTIAL`
- 目的/场景：从资源管理器拖文件进 TaskDock；从 TaskDock 拖到桌面/微信等外部应用。
- 现有：是（部分）。`src/lib/fileDrop.ts:2-35`（单一消费者仲裁）；`FilesWorkspacePanel.tsx:1280-1330`
  （外部来源恒复制、释放后端会话）；`bridge.ts:6077` `fsDragOut`；Rust 复用暂存架 OLE 数据源。
  2026-11-24 起外部载荷不再只认本地路径：网页图片（`url.isImage` / `html.imageUrl`）下载一次
  写入窗格当前目录，图片字节 / 虚拟文件 / 混合载荷的文件分项走 `drag_payload_commit_folder`
  （复制 + 同名自动重命名，完成后只失效目标目录缓存）；普通链接与文本仍明确拒绝。
  2026-11-25 补齐两处：① 鼠标下的**目录行**（`[data-fw-path][data-fw-kind=dir]`）优先于
  窗格当前目录，悬停高亮该行、松手写进该子目录（本地文件 / 网页图片 / 网页文件同一套命中）；
  ② 明确文件链接（`url.isFile`，pdf/zip/docx…）走 `shelf_download_file_to_folder`
  下载后落盘（拒绝网页响应、128 MiB 上限），不再按“普通链接”拒绝。
  缺口：OLE 物理拖入/拖出的原生手感与第三方应用兼容未在本轮验证。
- 目标 UI：外部拖入落点提示、拖出 ghost、不允许时的明确反馈。
- 目标 API/函数：`registerFileDropConsumer / dropTargetAt / fsDragOut`（已有）。
- 数据模型：`DragPayloadView`（运行时身份，不落库）。
- 依赖：FW-DRAG-001。
- 测试/验收：`FilesWorkspacePanel.dragLifecycle.test.tsx`；原生 OLE 需通道 F 授权后验证。

### 3.3 文件剪贴板与文件操作

#### FW-FILE-001 文件复制 `P0` · `TESTING`
- 目的/场景：Ctrl+C / 右键复制选中项，再粘贴到目标目录或另一窗格。
- 现有：是。`interactions.ts:269-276` 文件剪贴板；`FilesWorkspacePanel.tsx:1430-1454` Ctrl+C；
  `FilePane.tsx:1145-1160` 右键复制；`fsCopyJobStart`（`bridge.ts:6060-6065`）后台任务；
  跨窗格复制 `requestCrossPane("copy")`。
- 目标 UI：右键/快捷键/跨窗格按钮；复制后源项不被删除。
- 目标 API/函数：`copySelectedFiles(paneId)` → `setFwClipboard({mode:"copy"})`；
  实际执行复用 `requestTransfer/applyFileDrop`。
- 数据模型：`FileClipboardPayload { operation, items, sourcePaneId, createdAt }`（目标；
  现有仅 `{mode, paths}` 内存态）。
- 依赖：FW-SELECT-001、FW-OPS-001。
- 测试/验收：`interactions.test.ts`、`transfer.test.ts`、`fileJobs.test.ts`；本轮未执行。
  验收：复制不删源；跨卷/同卷均可；失败项保留在剪贴板。

#### FW-FILE-002 文件剪切 `P0` · `TESTING`
- 目的/场景：Ctrl+X 后粘贴为移动；同卷原子重命名优先，跨卷复制+删除。
- 现有：是。`FilesWorkspacePanel.tsx:1434-1437` Ctrl+X；`FilePane.tsx:1153-1160`；
  粘贴完成后只移除报告明确成功的源项（`remainingSourcesAfterTransfer`）。
- 目标 UI：剪切态视觉（可选，现有仅 toast）；右键/快捷键。
- 目标 API/函数：`cutSelectedFiles(paneId)`；复用 `fsMoveJobStart`。
- 数据模型：同 FW-FILE-001。
- 依赖：FW-FILE-001。
- 测试/验收：`transfer.test.ts`、`fileJobs.test.ts`；缺口：剪切态跨刷新/重启的清理策略。
  验收：移动成功后源消失、目标存在；部分失败保留未完成源项。

#### FW-FILE-003 文件粘贴 `P0` · `TESTING`
- 目的/场景：Ctrl+V / 空白右键粘贴到当前目录；有冲突时先询问。2026-11-29 专项扩展：
  Ctrl+V 同时识别**系统文件剪贴板**（智能剪贴板「复制为文件」与其他程序写入的 CF_HDROP，
  见 FW-FILE-005）；文件夹右键新增「粘贴到此文件夹」；Ctrl+V 恰好选中一个文件夹时以该文件夹
  为目标，其余情况用当前标签目录，不从未知多选推测目标。
- 现有缺陷（2026-11-29 调查）：面板 `onTransferTo`（`FilesWorkspacePanel.tsx:1461-1483`）在
  `getFwClipboard()` 为空时直接 `return`——内部剪贴板为空、系统剪贴板有文件时无法粘贴；
  文件夹右键无粘贴入口；Ctrl+V 始终使用 `tab.path`。
- 现有：是。`FilesWorkspacePanel.tsx`（剪切收尾绑定本次请求）；
  `FilePane.tsx` 空白右键粘贴（事件交面板执行）；
  `transfer.ts` 冲突探测；`FilesWorkspacePanel.tsx` 整批冲突对话框
  （跳过/覆盖/保留两者）；`applyFileDrop` 默认 `rename`。
- 目标 UI：空白右键粘贴（当前目录）、文件夹右键「粘贴到此文件夹」、Ctrl+V（选中单文件夹优先）、
  禁用态、冲突对话框。
- 目标 API/函数：`canPasteFiles(targetPaneId) / pasteFiles(targetPaneId, targetDir?)`；
  粘贴执行统一走面板层（`requestTransfer → applyFileDrop → fsCopyJobStart/fsMoveJobStart`），
  FilePane 只派发目标目录事件，不新增第二套文件 IPC。
- 数据模型：`FileClipboardPayload`；冲突策略 `skip|rename|overwrite`。
- 依赖：FW-FILE-001/002、FW-FILE-005、FW-OPS-004。
- 测试/验收：`transfer.test.ts`、`fileJobs.test.ts`、`FilesWorkspacePanel.dragLifecycle.test.tsx`
  扩展双来源与目标文件夹用例（见 testing §24）；缺口：逐项冲突（当前整批单一策略）、
  目标目录自身/子目录自引用拒绝的显式断言。验收：同名冲突不静默覆盖；取消不产生 IPC；
  无有效文件载荷时不拦截默认行为（不无条件 `preventDefault`）。

#### FW-FILE-004 文件操作剪贴板状态 `P0` · `TESTING`
- 目的/场景：文件剪贴板与系统文本剪贴板严格分离；状态可查询、可清理。
- 现有：是。`interactions.ts` 新增 `FwClipboardPayload { mode, paths, sourcePaneId, createdAt }`、
  `clearFwClipboard / hasFwClipboardItems / getFwClipboardOperation`；空路径等同清空；
  复制/剪切调用点（FilePane 右键、面板 Ctrl+C/X）均带 `sourcePaneId`；剪切部分失败时保留
  未完成项与来源窗格。
- 目标 UI：粘贴可用性、剪切态提示、清理入口。
- 目标 API/函数：`getFileClipboard / setFileClipboard / clearFileClipboard / hasClipboardItems /
  getClipboardOperation`。
- 数据模型：`FwClipboardPayload`（内存态，不落库；不写系统剪贴板）。
- 依赖：无。
- 测试/验收：`interactions.test.ts` 新增来源/创建时间/清空/空路径用例（已通过）；
  缺口：与系统剪贴板隔离的原生断言、过期清理策略。
  验收：复制文件不覆盖用户文本剪贴板；粘贴后状态符合预期。
- 2026-11-18 r8 验收发现（B 通道，预览 harness）：复制后空白处右键「粘贴」为可用态；
  但**剪切项无任何视觉标记**（`fw-row` 仍为 `is-selected is-active`、opacity=1、无 cut 类），
  且 `clearFwClipboard` **没有 UI 入口**（仅单测调用）。目标 UI 的「剪切态提示、清理入口」
  仍未实现，故由 `TESTING` 下调为 `PARTIAL`。
- 2026-11-19 r9 修复（代码 + 单测完成，原生验收待做）：`interactions.ts` 新增
  `subscribeFwClipboard` + `useFwClipboard`（`useSyncExternalStore`，权威状态仍只有模块级
  一份）；`FileList` 新增 `cutPaths`（小写归一化 Set，O(1) 命中），列表 `.fw-row.is-cut` 与
  网格 `.fw-cell.is-cut` 按资源管理器习惯降透明度；面板新增「已剪切 N 项 + 取消剪切」横幅
  （`fw-cut-banner`）与空白菜单「取消剪切」入口；粘贴可用性随订阅实时变化；剪切收尾保留
  `sourcePaneId`。新增/扩展测试：`interactions.test.ts`（订阅 3 例）、`FilePane.selection.test.tsx`
  （剪切 7 例，含跨窗格/网格/25k 性能）、`FilesWorkspacePanel.dragLifecycle.test.tsx`
  （Ctrl+X/C/V 链路 5 例）。缺口不变：与系统剪贴板隔离的原生断言。
- 2026-11-29 专项（权威口径见 §15.1）：内部剪贴板仍是文件工作区复制/剪切的唯一事实源，
  不与系统剪贴板合并；`FwClipboardPayload` 增加可选 `sysSeqAtSet`（复制/剪切时刻的系统剪贴板
  序列号，仅内存态），用于粘贴时的最近写入来源判断；系统侧只有用户主动粘贴时读取。

#### FW-FILE-005 系统文件剪贴板互通 `P0` · `TESTING`
- 目的/场景：智能剪贴板「复制为文件」（`clipboardCopyItemsFiles → copy_files_impl →
  ClipboardPayload::Files → CF_HDROP`）与其他程序复制的文件，能在文件工作区 Ctrl+V /
  右键粘贴；反向不变——文件工作区内部复制仍**不写**系统剪贴板（§1.3 安全边界第 7 条）。
- 现状：未打通。面板粘贴执行器只读内部剪贴板；系统侧无用户主动读取命令。
- 目标 API/函数（全部复用现有平台能力，不重写 CF_HDROP 解析）：
  - Rust：`commands/clipboard.rs` 新增 `clipboard_sequence_now()`（只返回
    `platform::current_sequence()`）与 `clipboard_read_files_for_paste()`（复用
    `platform::read_clipboard` + `parse_hdrop`，仅当当前载荷为 Files 时返回
    `{ sequence, files }`；无文件返回 null）。两者只在用户主动操作时由前端调用，
    不注册事件、不轮询、诊断不记录路径。
  - 前端：`bridge.ts` 暴露 `clipboardSequenceNow / clipboardReadFilesForPaste`；
    `filesWorkspace/interactions.ts` 的 `setFwClipboard` 增加可选 `sysSeqAtSet`；
    面板新增 `resolvePasteSource(targetDir)` 统一来源决策。
- 来源优先级（最近写入判断，详见架构 §2.5）：
  1. 内部剪贴板为空：系统有文件 → 粘贴（复制语义）；否则无操作且不 `preventDefault`。
  2. 内部剪贴板非空且当前系统序列号 == `sysSeqAtSet`（内部复制后系统未变）→ 内部优先。
  3. 内部剪贴板非空且序列号已变化：系统当前为 CF_HDROP → 系统**新内容**优先；
     系统非文件载荷（文本/HTML/图片）→ 回落内部剪贴板，绝不把非文件载荷当文件。
  4. 系统来源恒为复制语义（首版不读 Preferred DropEffect，不解释为移动）；
     内部剪切语义只作用于内部载荷；智能剪贴板「复制为文件」永远是复制，不得误删源文件。
- 目标 UI：无新增常驻入口；粘贴可用性横幅/菜单随双来源状态更新。
- 数据模型：`ResolvedPaste { source: "internal" | "system", mode: "copy" | "cut", paths }`。
- 依赖：FW-FILE-003/004、剪贴板平台层（`platform.rs` 只读能力已存在）。
- 测试/验收：`FilesWorkspacePanel.dragLifecycle.test.tsx` 双来源切换用例 + Windows Dev
  原生验证（真实 CF_HDROP 写入后粘贴）；`clipboard_probe` 是能力探测不是粘贴接口，
  `shelf_paste_current` 业务目标是暂存架，二者均不复用。
- 2026-11-29 实现（阶段 B）：Rust 薄壳 `clipboard_sequence_now`/`clipboard_read_files_for_paste`
  （只读、无事件无轮询、诊断不记录路径，lib.rs 已注册）；`bridge.ts` 暴露对应函数；
  `setFwClipboard` 支持可选 `sysSeqAtSet`；面板 `resolvePasteSource(targetDir)` 按架构 §2.5.1
  做最近写入决策，系统来源恒复制语义；Ctrl+V 目标解析（恰好选中一个文件夹→该文件夹，
  用 fsStat 判定；否则标签目录；无内部载荷时不 `preventDefault`、可编辑目标不接管）；
  文件夹右键「粘贴到此文件夹」；右键菜单可用性按「内部非空 ∨ 系统探测未确认无文件」乐观判定
  （探测只在菜单打开瞬间一次，无轮询）。dragLifecycle 12 类用例 + interactions/transfer 扩展
  全部通过；原生 CF_HDROP 验证 ENVIRONMENT BLOCKED（见 testing §24.4）。

#### FW-RENAME-001 重命名与批量重命名 `P1` · `TESTING`
- 目的/场景：F2 重命名；多选批量前缀/后缀/替换/序列等。
- 现有：是。`FilePane.tsx:1377-1386` F2；`BatchRenameDialog.tsx`；
  `src/lib/filesWorkspace/batchRename.ts:6-152`（模式/校验/预览）；Rust `fs_rename`、
  `fs_batch_rename`、`fs_batch_rename_job_start`；`fsOpFeedback.ts`。
- 目标 UI：右键重命名/批量重命名、冲突预览、逐项报告。
- 目标 API/函数：`fsRename / fsBatchRename`（已有）+ 服务层 `renameSelected`。
- 数据模型：`BatchRenameOptions / BatchRenamePreviewItem`。
- 依赖：FW-SELECT-001、FW-OPS-001。
- 测试/验收：`batchRename.test.ts`；缺口：`BatchRenameDialog` 组件测试、原生逐项失败验收。
  验收：非法名/冲突预检；部分成功如实显示。

#### FW-OPS-001 文件操作任务队列 `P0` · `TESTING`
- 目的/场景：复制/移动/删除/重命名不再各写一套线程与进度，统一排队、可取消。
- 现有：是（Phase 1B W2-B 已补齐）。Rust `src-tauri/src/fsops/mod.rs`（事件
  `recycle:job-progress`、固定 2 worker、排队上限 32、历史 24、失败明细 200）；
  `commands/recycle.rs`（`fs_copy_job_start/fs_move_job_start/fs_delete_job_start/
  fs_job_status/fs_job_cancel/fs_job_pause/fs_job_resume/fs_job_retry/fs_job_report`）；
  前端 `fileJobs.ts`；`operationQueue.ts`（前端单并发槽、不可取消标记）。
  **暂停/继续**：`JobHandle` 协作式 pause gate，worker 在当前条目/批次边界等待；
  `paused` 状态、取消会唤醒暂停等待；UI 队列条提供暂停/继续。`pending` 不提供暂停。
  **重试**：复制/移动/删除终态任务的失败/部分完成项按原目标与冲突策略重建新任务；
  不重跑已成功项，旧任务保持原终态；删除任务补全逐项 `FsOpReport` 以支持重建。
  缺口：`compress/extract`；重命名/恢复/清空/重复删除不支持 retry（无法从报告可靠重建），
  UI 不显示按钮；任务不持久化（重启不恢复，符合约束）。
- 目标 UI：操作队列条（现有 `OperationQueueBar.tsx`），扩展暂停/继续/重试。
- 目标 API/函数：`enqueueFileOperation / startFileOperation / pauseFileOperation /
  resumeFileOperation / cancelFileOperation / retryFileOperation / getFileOperation /
  getFileOperations`。
- 数据模型：`JobSnapshot`（现有）+ 字节进度/速度/ETA/当前项。
- 依赖：FW-FILE-001/002/003、FW-OPS-002。
- 测试/验收：`fileJobs.test.ts` 11/11、`operationQueue.test.ts`；Rust `fsops` 30/30（直接运行 11:02
  构建的 lib 测试二进制，含四个新增暂停/重试用例）。
  已验：Rust `pause_only_running_cancelable_jobs`、`should_stop_blocks_while_paused_and_wakes_on_resume`、
  `cancelling_paused_job_wakes_worker_without_resume`、`retry_paths_only_include_failed_or_partial_and_dedupe`
  均通过；前端 `OperationQueueBar.test.tsx` 2/2。
  原生 `run-20261128-105953`：500 个 1 MiB 文件复制任务暂停后 `done` 保持不变、继续后 `completed`；
  含不存在路径的复制任务失败项重试生成新任务；整轮 PASS 15/0。
  未验：单文件大文件复制中的字节速度/ETA 视觉表现。
  验收：排队/运行/取消状态真实；不可取消时 UI 不显示假取消；暂停只在安全边界生效。

#### FW-OPS-002 文件操作进度 `P0` · `TESTING`
- 目的/场景：用户能看到当前任务、数量、字节、速度、剩余时间，并可暂停/继续/取消/重试。
- 现有：是（Phase 1B W2-B 已补齐）。`JobSnapshot` 提供
  `status/total/done/ok/failed/partial/skipped/phase/cancelable/cancelRequested/failures`；
  进度事件 100ms 节流；`OperationQueueBar.tsx` 显示数量、字节/速度/ETA 与暂停/继续/取消/重试。
  `paused` 状态；暂停期间速度/ETA 不显示（避免把暂停时间计入平均速度）。
  重试按钮只对复制/移动/删除终态任务、且存在失败/部分项时出现；调用失败有 toast，不伪造新任务。
  缺口：`retry` 不覆盖重命名/恢复/清空；无真实大文件复制暂停的原生压测。
- 目标 UI：队列条展开详情；每任务进度条与速度/ETA。
- 目标 API/函数：`getFileOperationProgress(operationId)`（事件 + 快照）。
- 数据模型：`FileOperationProgress`（目标结构见架构文档）。
- 依赖：FW-OPS-001。
- 测试/验收：`operationProgress.test.ts` 7/7、`OperationQueueBar.test.tsx` 2/2；
  暂停/恢复/重试由 `fileJobs.test.ts` 11/11、`fsops` 30/30 与原生 `run-20261128-105953` 覆盖。
  未验：单文件大文件复制中的速度/ETA 稳定性；原生未覆盖 UI 按钮点击路径（脚本走 IPC）。
  验收：事件不丢终态；完成后停止轮询；取消/暂停/重试后状态正确。

#### FW-OPS-003 文件操作预演（Operation Preview） `P0` · `TESTING`
- 目的/场景：移动/复制大量文件前先告诉用户：多少项、多少字节、多少冲突/无权限/重复，
  再确认执行。
- 现有：是（本批实现）。Rust `file_workspace::preview_transfer`（只读统计，条目上限
  50,000、深度 64、不跟随重解析点）；命令 `fs_preview_operation`；
  前端 `operationPreview.ts` + `OperationPreviewDialog.tsx`；`requestTransfer` 在
  复制≥20 项或移动≥10 项时先预演，确认后才进入冲突决策/执行。
- 目标 UI：确认对话框（即将移动 N 项 / 冲突 M / 无权限 K / 预计字节 / 不完整提示；取消/确认）。
- 目标 API/函数：`previewFileOperation / shouldPreviewTransfer`（已有）；后续可扩展
  `confirmFileOperation(previewId)` 以复用预演结果。
- 数据模型：`OperationPreview { effect, items, files, dirs, bytes, conflicts,
  inaccessible, duplicates, warnings, complete }`。
- 依赖：FW-OPS-001/004、FW-INFO-001。
- 测试/验收：`operationPreview.test.ts`、`OperationPreviewDialog.test.tsx`（已通过）；
  Rust `preview_transfer_counts_and_detects_conflicts` /
  `preview_transfer_rejects_move_into_own_subtree`（已编写，因共享工作树其他模块编译错误
  尚未执行）；原生大批量预演待验收。高风险操作不得绕过预演。
- 2026-11-19 r9 安全收口：Rust `measure_tree` 元数据读取失败不再当作零字节成功——进入
  `inaccessible` 并置 `complete=false`（深度/条目上限与目录读取失败此前已置不完整）；
  顶层 `validate_abs_path` 失败与源消失同样置 `complete=false`。`OperationPreviewDialog`
  新增完整性门禁：`complete=false` 时隐藏普通「确认」，须勾选「我理解本次只会处理能够
  成功访问的文件」后才能「继续处理可访问项」（勾选随每次新预演重置）；面板 `confirmPreview`
  确认前二次验证——目标目录仍存在、源条目仍存在（`transfer.checkSourcesExist`，IPC 失败
  即中止）、重新检测同名冲突（不沿用预演时刻的冲突清单）。Rust 新增 7 个完整性用例
  （源消失/目标缺失/目录冲突/深度上限/条目上限/元数据失败/自身子树），66/66 通过；
  前端对话框门禁 4 例通过。原生大批量预演仍待验收。

#### FW-OPS-004 文件操作冲突处理 `P0` · `PARTIAL`
- 目的/场景：同名文件冲突时统一选择覆盖/跳过/重命名/保留两者/全部应用。
- 现有：是（部分）。`FilesWorkspacePanel.tsx:2449-2531` 整批单一策略；
  Rust `parse_conflict`（`skip|rename|overwrite`）；`transfer.ts` 冲突探测。
  2026-12-04 已接入桌面复制/移动逐项决策和全部应用。普通文件替换需复核目标身份，目录与同批同名不能逐项覆盖，混合决策失败后重新确认。Rust 与真实 Windows 复验仍待执行；回收站恢复、Shell 拖出与其他业务未迁移，仍为 PARTIAL。 见[实现与验收](../files-workspace/FW-OPS-004逐项冲突处理-20261204.md)。
- 目标 UI：逐项冲突列表 + 全部应用；策略预览。
- 目标 API/函数：`resolveFileConflict(conflictId, resolution) /
  resolveAllFileConflicts(operationId, resolution)`。
- 数据模型：`FileConflict { source, target, kind, resolution }`。
- 依赖：FW-OPS-003。
- 测试/验收：`transfer.test.ts`；缺口：逐项决策测试、目录冲突、同名文件夹合并策略。
  验收：绝不静默覆盖；取消保持目标不变。

#### FW-UNDO-001 文件操作撤销 / 重做 `P1` · `PARTIAL`
- 目的/场景：误移动/误重命名后快速恢复；不能假设所有操作都可撤销。
- 现有：目录空白右键和活动窗格的 Ctrl+Z 支持撤销可核实的本次应用会话内回收站删除。
  仅按原删除任务追溯条目，恢复遇到同名时跳过。移动、重命名的逆操作与文件重做仍待实现。
- 目标 UI：操作完成后「撤销」入口；不可撤销时明确置灰与原因。
- 目标 API/函数：`canUndoFileOperation / getUndoableOperations / undoFileOperation /
  redoFileOperation`。
- 数据模型：`FileOperationHistory { id, operation, sourceItems, targetPath, timestamp,
  reversible, inverse? }`；永久删除、外部修改、已被覆盖、第三方移动 → `reversible:false`。
- 依赖：FW-OPS-001、FW-HISTORY-001。
- 测试/验收：单元（可逆矩阵）+ 原生（移动/重命名撤销，永久删除不可撤销）。
  不得把回收站还原冒充撤销。

### 3.3.1 删除与回收站索引一致性（2026-11-21）

普通文件删除只做一件事：把路径交给 Shell 回收站（`file_workspace::delete_paths`）。
回收站视图与资源面板读的是 **SQLite 派生索引**（`recycle_index`），索引不会因为 Shell
删了文件就自动变化，因此删除方必须显式失效：

```
fsops::start_delete（任务收尾，整批一次）
  → recycle::note_deleted_paths(app, service, paths)
      路径 → 卷标签（volume_label_of_path）→ 盘符根（drive_root_of）
      → bin_root_for_drive() → 按 bin_root 去重
      → recycle_index::mark_reconcile_required(state='stale', code='FS_DELETE')
      → RecycleService::start_sync(app, force=false)
```

- **不新建同步器**：`start_sync` 已有「存在 stale 卷则绕过节流」与「扫描进行中只置
  `follow_up`、收尾后补扫一次」的合并语义；N 个删除任务最多贡献 N 次扫描，同一时刻的并发
  请求合并为一次补扫，不会出现扫描风暴。
- **永久删除不标记**：`permanent=true` 不产生回收站条目。
- **一次任务只请求一次**：`start_delete` 在 `finish()` 之后聚合整批路径调用，不在每个
  分批 chunk 后调用。
- 资源面板不需要改代码：`recycle_plan_from_stats` 只接受 `ready|partial` 且 10 分钟内同步过
  的索引；卷被标 `stale` 后自动回退有界文件系统遍历（`resource_cleanup/user_junk.rs`）。
- 同步完成事件按结果分级展示（`RecycleWorkspaceView.syncDoneMessage`）：取消 / 全部失败 /
  部分失败（点名卷 + 错误码，最多 3 个）/ 全部成功，不再一律弹「同步完成」。

#### 重复文件删除的身份边界（D 组）

`fs_delete_verified_duplicates` 现在是标准 fsops 任务（`delete_duplicates`）：

| 阶段 | 做什么 | 失败语义 |
|---|---|---|
| 形状校验 | 组非空、哈希是 64 位 hex、路径绝对且不在受保护目录、保留项不在待删列表 | 整批拒绝（`AppError::Validation`） |
| 哈希 + 身份快照 | `hash_files_detailed`：先 `File::open`，同一句柄取身份 + 大小 + SHA-256；按文件/按字节进度 | 单文件记 `UNVERIFIABLE` |
| 内容复核 | 待删项哈希必须等于 `expected_hash`；保留项必须仍等于 `expected_hash` | 待删项 `CONTENT_CHANGED`；保留项变化 → 整组拒绝 |
| 提交前复核 | `identity::verify_path`：卷序列号 + 文件索引 + 大小 + 修改时间 + 句柄最终路径 | `IDENTITY_CHANGED` / `FILE_GONE` / `UNVERIFIABLE` → 只跳过并报告 |
| 删除 | `file_workspace::delete_paths(permanent=false)`，只进回收站 | 逐项 `failed` + 稳定错误码 |

- 进度与取消走统一任务通道：`bytesDone/bytesTotal`（哈希阶段）+ `done/total`（条目）；
  取消经 `fs_job_cancel` 传播，哈希每 4MB 与每个文件边界检查。
- 前端 `FilesWorkspacePanel.deleteDuplicatePaths`：`registerFileJob` → `finishFileJob`
  （事件为主、2.5s 轮询兜底、30 分钟上限）→ `fs_job_report` 取逐项结果；任务不可追踪时
  提示「状态不可追踪，请到回收站确认」并计为未处理，不当作成功。
- 契约变化：命令返回值从 `FsOpReport` 改为 `JobSnapshot`（逐项结果改由 `fs_job_report` 读取）。

### 3.3.2 目录变更监听与复制崩溃恢复（2026-11-21，P1）

#### 目录变更监听（`file_workspace::watch`）

`dir_signature` 只读**目录自身**的 mtime；外部程序原地改写文件内容时父目录时间戳不变，
4 秒轮询发现不了（C 组遗留缺陷的另一半）。补上 Windows `ReadDirectoryChangesW`：

- 生命周期**不归分栏管**：`fs_dir_signature`（可见分栏的轮询入口）每次调用顺带
  `watch::touch(path)` 续约；`IDLE_TTL_MS=90s` 内无人问，监听线程自行退出并释放句柄。
  页面隐藏/关闭 → 轮询停止 → 90 秒内自动释放，不需要前端成对调用退订。
- **去重与上限**：注册表按「小写+去尾分隔符」的路径键去重，同目录多分栏共用一个线程；
  `MAX_WATCHERS=48`，超出 `touch` 返回 false，前端退回轮询（不排队不阻塞）。
- **事件语义**：`fs-dir-changed` 只表示「这个目录可能变了」，payload 带原始路径；
  不做增量条目、不猜测具体文件。前端 `dirCache.ensureDirEventBridge()` 全局订阅一次，
  只重载**仍有订阅者**的同名目录（大小写不敏感比较），250ms 内合并抖动；
  事件通道不可用时自动降级为纯轮询。
- 失败即退化：目录打不开/API 失败 → 没有事件，轮询照常，`DIR_MISSING` 仍由签名判定。

#### 复制暂存账本与崩溃恢复（`file_workspace::stage`）

复制中间态原来只有文件名约定（`.taskdock-copy-<uuid>/data`），崩溃后没人认领、也没人敢删。
现在分三层：

1. 暂存目录内写 `.taskdock-copy.json` 标记（app 标识 + 版本 + 账本 id + 源/目标）；
2. 账本 `<data_dir>/copy-stages.json` 记录进行中的暂存（原子写：临时文件 + rename）；
   正常结束/失败/取消都由 `StageGuard::finish()` 注销；进程被杀时条目留下；
3. 启动恢复（`ResourceCleanupState::with_roots` → `stage::init_and_recover`）只清
   「可证明属于我们」的目录：**父目录等于目标父目录 + 目录名前缀正确 + 标记里的 id
   与账本一致**，且只删自己写的 `data`/标记文件，`rmdir` 非空即保留——未知内容
   （哪怕出现在我们的暂存目录里）绝不递归删除。账本损坏时不猜内容，不删任何东西。

目录复制没有暂存目录（逐项写进目标），**不自动清理**：复制前在账本记一条 `kind=dir`，
恢复时作为「上次复制未完成」报告（`RecoveryReport.partialDirs`），目标目录原样保留；
正常结束/失败/取消都会注销该条目，只有崩溃才会留下报告。

### 3.4 搜索、筛选、信息与预览

#### FW-SEARCH-001 多目录搜索 `P0` · `TESTING`
- 目的/场景：同时搜索所有已打开目录，结果带所在窗格与完整路径，双击定位。
- 现有：是（Phase 1B W2-A 已补齐来源）。`workspaceSearch.ts` 提供递归、深度/结果/目录上限、
  分页、`complete` 四态；`WorkspaceSearchDialog.tsx` 来源可勾选。
  `searchSources.ts` 统一构造：已打开窗格 + 项目根 + `project_folders` 绑定目录 +
  `file_workspace_folders` 注册目录 + 固定目录 + 最近目录；按路径大小写不敏感去重，
  已打开窗格标签优先。搜索对话框打开时拉取注册表与项目绑定。
  缺口：结果「匹配原因」；从结果直接拖到目标目录。
- 目标 UI：搜索对话框范围选择（当前目录/当前窗格/所有打开目录/项目/收藏）。
- 目标 API/函数：`searchFiles / searchPaneFiles / searchWorkspaceFiles /
  searchProjectFiles`（服务层封装 `searchWorkspace`）。
- 数据模型：`SearchSource / SearchHit / SearchOptions / SearchResult`（已有）。
- 依赖：FW-WORKSPACE-001、FW-PROJECT-001。
- 测试/验收：`searchSources.test.ts` 3/3（顺序、稳定 ID、去重、空路径丢弃）、
  `WorkspaceSearchDialog.test.tsx` 2/2；Phase 1B 原生 12/12 中用例 10 已验输入即搜。
  未验：项目绑定目录/注册目录在真实原生搜索中的来源选择（需补脚本）。
  验收：重叠根去重；取消后不再调度；大目录有界。

#### FW-SEARCH-002 搜索条件 `P0` · `TESTING`
- 目的/场景：按名称、扩展名、类型、大小、修改时间、隐藏项组合筛选。
- 现有：是（本批补齐）。`SearchOptions` 支持
  `query/extensions/category/modifiedWithinDays/minSize/maxSize/includeHidden/
  maxDepth/maxResults/maxDirs`；对话框新增最小/最大 MB 与「包含隐藏项」；
  `includeHidden` 透传后端 `fs_list_dir`，目录不参与大小过滤。
- 目标 UI：搜索对话框高级条件区。
- 目标 API/函数：`FileSearchQuery`（`types` 仍以 `category` 近似）。
- 数据模型：`SearchOptions`（已扩展，新字段可选，兼容旧调用）。
- 依赖：FW-SEARCH-001。
- 测试/验收：`workspaceSearch.test.ts` 新增隐藏项与大小区间用例（已通过）；
  缺口：时间区间（`modifiedAfter/Before` 仍以「最近 N 天」近似）。
  验收：条件组合正确；上限仍生效。

#### FW-SEARCH-003 搜索生命周期 `P0` · `PARTIAL`
- 目的/场景：连续输入不能启动多个完整磁盘扫描；可取消、可知道状态。
- 现有：是（部分，Phase 1B W1-A 已扩展）。`fileSearchSession.ts` 提供
  `start/cancel/status` 统一控制器：`generation` 单调递增、旧代结果/进度丢弃；
  `WorkspaceSearchDialog` 关键词/筛选变化后 350ms 自动搜索，连续输入只保留最后一代，
  手动停止仍可用。
  缺口：当前目录即时搜索（不打开弹窗直接在 tab 过滤）。
- 目标 UI：搜索中/停止/完成/不完整状态；停止按钮（已有）。
- 目标 API/函数：`startFileSearch / updateFileSearch / cancelFileSearch /
  getFileSearchStatus / getFileSearchResults`。
- 数据模型：`FileSearchSession { id, query, status, progress, result, startedAt }`。
- 依赖：FW-SEARCH-001/002。
- 测试/验收：`fileSearchSession.test.ts` 3/3、`WorkspaceSearchDialog.test.tsx` 2/2（含连续输入只保留最后一代）；
  Phase 1B 原生 12/12 中用例 10 已验输入即搜。
  验收：a→ab→abc 不产生并行扫描；取消不产生晚到写入。

#### FW-SEARCH-004 目录语义检索（打开文件夹对话框） `P1` · `TESTING`
- 目的/场景：在「打开文件夹」里写下印象中的目录名就能直接打开，不必逐级展开；
  中文与英文关键词等价（`桌面` ↔ `desktop`），深层叶子目录同样能找到。
- 现有：是（2026-12-14）。
  `src/lib/filesWorkspace/folderSemantics.ts` 提供术语概念表（桌面/文档/下载/图片/音乐/
  视频/链接/保存的游戏/项目/工作空间/开发/小说/归档/临时/工具/磁盘）与分层打分
  （名称一致 > 名称开头 > 名称包含 > 同义概念 > 路径段 > 近似），
  `buildFolderNameMatcher` 供深度扫描预筛，避免无关目录先占满结果上限。
  `src/components/files/useFolderDeepSearch.ts` 的 `scanFolders`（非 React 入口，对话框与验收脚本
  共用）复用 `searchWorkspace` 在「逐级浏览当前目录 + 最近/固定/项目根 + 常用位置」下递归找目录
  （深度 3、≤180 个目录、≤60 条命中、6 秒时间预算、200ms 去抖，换词即取消调度；到点收工保留已
  读到的命中）。`FolderSearch.tsx` 提供输入 + 命中列表
  （命中理由、方向键选择、回车打开、清除），即时结果来自对话框已有位置数据、不额外发 IPC。
  达上限、超预算或目录不可读时如实标注「结果可能不完整」，不静默截断。
- 目标 UI：对话框内容区顶部常驻搜索框；命中行按当前落点模式直接打开（与最近目录同一入口）。
- 目标 API/函数：`scoreFolder / rankFolderCandidates / buildFolderNameMatcher`；
  不新增 IPC，不新增后端命令。
- 数据模型：`FolderConcept / FolderCandidate / FolderMatch`（内存态，不落库）。
- 依赖：FW-SEARCH-001（复用遍历与上限）、FW-NAV-001。
- 测试/验收：`folderSemantics.test.ts` 16/16、`FolderSearch.test.tsx` 8/8（jsdom，含时间预算用例）；
  单字术语（`盘`、`卷`）只认精确输入，`第二卷` 不会被盘符概念抢走。
  真实磁盘脚本 11/11（`tmp/acceptance/folder-semantic-search-20261214`，只替换 IPC 传输层）：
  `桌面` / `desktop` 命中同一桌面目录，深层 `群生纪`、`正文` 上级目录在 180 目录 / 6 秒预算内被找到。
  原生窗口与真实键盘路径未执行。验收：输入 `桌面` 与 `desktop` 命中同一目录；命中直接按当前落点打开；
  无关目录不进结果；达上限与不可读目录有说明。

#### FW-FILTER-001 文件筛选 `P1` · `PARTIAL`
- 目的/场景：在目录内快速只看图片/视频/大文件/最近修改等。
- 现有：是（部分）。`FolderTab.filter`（`useFilesWorkspaceStore.ts:59-87`）；
  `FilePane.tsx:1620-1635` 固定筛选 chips；过滤在 `FilePane.tsx:444-483`。
  支持 all/folder/image/video/audio/doc/sheet/slide/code/archive/large/recent 与隐藏开关。
  缺口：大小区间、修改日期区间、自定义名称/扩展名；无统一 filter 模型。
- 目标 UI：筛选条 + 高级筛选面板。
- 目标 API/函数：`setPaneFileFilter / clearPaneFileFilter / getPaneFileFilter`。
- 数据模型：`FileFilter { kinds, extensions, minSize, maxSize, modifiedAfter,
  modifiedBefore, name, includeHidden, includeFolders }`（目标，兼容现有枚举）。
- 依赖：FW-LAYOUT-001。
- 测试/验收：`useFilesWorkspaceStore.test.ts`、`FileList.layout.test.tsx`；
  缺口：组合筛选、过滤后选择一致性。
  验收：筛选不改变磁盘数据；布局切换保留筛选。

#### FW-FILTER-002 筛选预设 `P1` · `PLANNED`
- 目的/场景：保存「图片 > 5MB > 最近 30 天」等常用条件并一键应用。
- 现有：否。
- 目标 UI：筛选面板保存/管理预设。
- 目标 API/函数：`saveFileFilterPreset / updateFileFilterPreset / deleteFileFilterPreset /
  applyFileFilterPreset`。
- 数据模型：`FileFilterPreset { id, name, filter, sort?, createdAt }`。
- 依赖：FW-FILTER-001。
- 测试/验收：单元 CRUD/归一化；原生应用后列表与选择。

#### FW-INFO-001 文件详细信息 `P0` · `PARTIAL`
- 目的/场景：查看单文件/多选的文件名、路径、类型、大小、创建/修改/访问时间、属性。
- 现有：是（部分，本批扩展）。Rust `fs_stat` 新增 `accessed_ms` 与 Windows `attributes`
  代码；`FsStat`（`bridge.ts`）同步类型；`FilePane.tsx` 属性对话框新增访问时间与属性；
  多选时选择条新增「选中项」摘要（数量/总大小/文件与文件夹数/类型分布）。
  Phase 1B W1-C 新增窗格底部常驻 `DetailsSummary`：单选名称/类型/大小/修改时间，
  多选数量/总大小，无选择空态；缺失字段显示「—」，不伪造。
  2026-11-28 起摘要与条目计数合并到同一底栏：计数在左、摘要紧随右侧，共用一条上边框，
  不再单独占一行；摘要区域按剩余宽度截断，详细信息按钮靠右。
  缺口：扩展名独立字段、与资源管理器逐项属性对照。
- 目标 UI：常驻详细信息 + 多选摘要（首版已落）。
- 目标 API/函数：`getFileMetadata(path) / getSelectionMetadata(paths)`（当前为组件内聚合）。
- 数据模型：`FileMetadata` / `SelectionMetadata`（目标；当前用 `FsStat` + 前端摘要）。
- 依赖：FW-SELECT-001。
- 测试/验收：`DetailsSummary.test.tsx` 3/3；`FilePane` 组件测试 104/104；
  Phase 1B 原生 12/12 中用例 2–5 已验摘要与属性对话框。
  缺口：访问时间 Windows 延迟更新语义（对话框已标「仅供参考」）、原生属性值对比资源管理器。
- 2026-11-19 r9 修复：属性对话框对 `attributes`/`accessedMs` 缺失字段按空值兜底
  （`propsData.attributes ?? []`），一个缺失字段不再把整个对话框崩进 error boundary；
  `make-preview.mjs` 的 `fs_stat` 夹具补齐 `accessedMs/attributes`（r8 P3 走查崩溃根因）。
  新增 `FilePane.properties.test.tsx` 6 例：完整字段/文件夹/缺失访问时间/旧夹具缺字段/
  读取失败/快速切换。缺口不变：侧边常驻详情面板、原生与资源管理器对照。

#### FW-PREVIEW-001 文件内容预览 `P1` · `PARTIAL`（第一阶段已交付，待正式构建原生验收）

在文件列表中选中一个文本文件或 DOCX，点选区操作条的「编辑」进入独立编辑窗口，Ctrl+S 保存。快速预览底部的「编辑」会打开正在预览的文件，沿用预览中的可编辑文件及顺序，保留底层列表选区。文本支持 UTF-8 及带 BOM 的 UTF-16，写回保留编码和原有换行。旧 DOC 的「用默认程序编辑」调用系统关联。详见 [ADR-0040](../adr/0040-local-file-editors.md)。

快速预览和编辑窗口都在标题栏右侧显示「文件 2 / 3」，在正文左右两侧各留一条切换文件的安全区。滚动内容时箭头留在窗口两侧，首尾禁用相应方向。只有一个文件时隐藏箭头，正文使用全部宽度。

快速预览底部的「删除」只针对正在预览的文件。确认后移入回收站，沿用文件窗格的刷新与撤销机制。删除成功后保持预览打开并显示下一项，末项删除后显示上一项，全部删完后显示空态。取消或失败时停留在当前预览。

连续编辑沿用打开时列表的筛选和排序，只在相邻的文本或 DOCX 之间切换。从列表打开文本后可以直接输入。在正文外用左右键切换文件时可以连续浏览，点击正文后左右键移动光标。有未保存的修改时，可以保存并切换、不保存并切换，或继续编辑当前文件。保存遇到冲突会留在当前文件并保留草稿。编辑窗口与工作台窗口四边保持统一固定留白（窄窗收紧）；点击遮罩可关闭窗口，无修改时直接关闭，有未保存修改时先进入保存确认，确认框点遮罩只取消确认并保留草稿。

标题中的路径被截断时，悬停或用 Tab 聚焦可查看完整路径。切换前的保存确认会显示当前文件和目标文件名。两个窗口的快捷键说明在窄窗仍以文字显示，编辑器只在已加载可写文件时提示 Ctrl+S。

文本编辑器提供可见的「查找」入口和 Ctrl+F。查找栏打开时，按一次 Esc 收起查找栏，再次按 Esc 才进入现有的编辑器关闭流程。文本状态栏提供字号控件，正文内也可按 Ctrl 并滚动鼠标滚轮。DOCX 底部显示页面缩放倍率，可放大、缩小并恢复适应宽度。两种缩放都只影响屏幕显示，保留原文件字号和未保存状态。
- 目的/场景：选中文件按空格，在工作区查看图片、文档、表格、演示、PDF、音视频或文本。预览内容为只读，可用「用默认程序打开」编辑内容。
- 第一阶段范围（2026-11-19 R12）：图片、文本/代码、PDF、视频、音频；Office 等二进制明确标记
  不支持并保留外部打开入口。
- 支持格式矩阵（唯一口径见 `src/components/files/preview/previewKind.ts`）：

| kind | 扩展名 | 数据来源 | 渲染 | 失败回退 |
|---|---|---|---|---|
| image | png jpg jpeg webp gif bmp svg avif ico tif tiff | `fs_read_binary`（≤32 MiB，SVG ≤8 MiB）→ Blob URL | `<img>` + 适应/缩放/1:1/双击 | 解码失败或 >24 MiB → `fs_preview_image`（Shell 解码 PNG）→ 仍失败则错误态 |
| text | txt md json csv log yaml yml toml xml html css js mjs cjs ts jsx tsx py rs sql ini cfg conf sh bat cmd ps1 c/h/cpp/hpp java go env gitignore | `fs_read_text`（前 512 KiB，后端拒绝二进制） | 等宽 + 行号 + 轻量高亮 + 复制 | 截断/乱码提示；读取失败显示错误 + 文件名 |
| pdf | pdf | `fs_read_binary`（≤64 MiB） | pdf.js 本地单页 canvas，翻页/适应宽度/适应页面/缩放 | 超限/损坏/加密 → 错误 + 外部打开 |
| video | mp4 webm mov m4v mkv avi | `fs_preview_media_url`（token + Range） | `<video controls>` | 编码不支持 → 错误态 |
| audio | mp3 wav flac m4a aac ogg oga | `fs_preview_media_url` | 自定义控制条（播放/进度/时长/音量） | 同上 |
| office | doc/docx、xls/xlsx、ppt/pptx，同系列模板和放映文件，odt/ods/odp 及其模板，rtf | 本地读取，最大 64 MiB | 文档按页阅读、工作簿切换工作表、演示逐张查看。RTF 显示正文 | 旧版 Office 版式无法还原时尝试正文预览；加密、损坏或超限时保留外部打开入口 |
| unsupported | zip、7z、exe、dll 等 | 不读取内容 | 「暂不支持内嵌预览」+ 外部打开 | 不把二进制丢给 `fs_read_text` |

- 文本预览也覆盖无后缀的 README、LICENSE、Makefile，以及 JSON5、Properties、Dart、Kotlin 脚本、Zsh 和 NFO。JSON5 使用源码视图。

- 实现：`QuickPreviewDialog.tsx`（唯一容器）+ `preview/` 下按类型拆分的渲染组件；
  `bridge.ts` 新增 `fsReadBinary`；Rust `fs_read_binary` / `FsBinaryPreview` /
  `FsTextPreview.encoding`；`pdfjs-dist@6.5.438` 本地打包（worker `?url`，
  CMap/字体/WASM 由 `scripts/pdfjs-assets.mjs` 同步到 `public/pdfjs/`，禁止 CDN/上传）。
- 资源生命周期：媒体 token 由 `createPreviewTokenTracker` 管理并恰好释放一次；
  图片 Blob URL 由 `createObjectUrlTracker` 吊销；PDF 切页取消渲染任务、关闭销毁文档与 worker；
  关闭预览不改变文件选择。
- 快捷键：Space 打开（对当前单选文件）、Escape 关闭、`←` / `→` 切换同目录可见文件；
  PDF 就绪时 `PageUp` / `PageDown` 翻页（有纵向溢出时先滚动、到边界再翻页）；
  `Ctrl/⌘ + 滚轮` 缩放。输入控件、媒体控件、下拉菜单与 IME 组合期间不抢键。
- 测试：`QuickPreviewDialog.test.tsx`（3）、`QuickPreviewDialog.lifecycle.test.tsx`（16）、
  `QuickPreviewDialog.preview.test.tsx`（26）、`preview/previewKind.test.ts`（63）；
  Rust `file_workspace::tests` 覆盖二进制读取上限/MIME/编码识别/二进制拒绝/字符边界截断。
- 未完成：Office 内嵌渲染、Markdown 富文本渲染、PDF 文本选择/搜索、连续预加载；
  正式构建上的原生截图验收（见验收矩阵 §13）。
- 验收：50 次切换注册/释放各一次且不重复；PDF 渲染链路经真实 `getDocument → getPage → render`
  路径断言；二进制不误当文本。
- 2026-11-23 R14 升级：弹窗改为「文件信息头部 + 类型工具栏 + 自适应内容区 + 底部导航」；
  窗口宽度 `min(1440px, 100vw - 48px)`、高度 `100dvh - 48px`，只有内容区滚动；
  文本工具栏新增查找/上下匹配/自动换行/行号/字号/复制选中；PDF 新增页码输入；
  语法高亮从单份关键字正则升级为单遍扫描的多语言 token（TS/JS/Python/Rust/JSON/YAML/CSS/HTML/SQL/Shell/PS1），
  超过 160k 字符仍降级纯文本；文件类型图标与标签按语义色区分；不支持类型仍给信息头部与外部打开入口。
  Markdown 不再走通用代码高亮，改由 FW-PREVIEW-003 承担。
- 2026-12-05 Ctrl/⌘ + 滚轮缩放（快速预览弹窗与右侧检查器共用同一套内容组件，因此同时生效）：
  文本 / Markdown 阅读 / 源码 / CSV / JSON 改字号（11–20px、1px 一档，指针下的内容保持不动）；
  图片按**当前实际显示比例** 25% 一档缩放（适应窗口时先换算，不会从 20% 直接跳到 125%），
  PDF 相对适应页面/宽度 25% 一档缩放。普通滚轮仍是原生滚动；Ctrl/⌘ 滚轮被拦截，不再触发
  WebView 整页缩放。实现统一走 `src/hooks/useCtrlWheelZoom.ts`（原生 non-passive 监听、
  100px 归一化步长、触摸板小步累计），各内容组件只接入自己的缩放/字号状态。
- 2026-12-05 快速预览灯箱化（用户可见口径）：
  - **布局**：弹窗 = 合并头部（图标 + 文件名 + 元数据 + `文件 N / 共 M` + 关闭）→
    内容工具条（仅当前类型渲染器提供）→ 预览舞台（左右灯箱箭头贴边）→ 底部动作栏
    （快捷键说明 + 在面板中预览 + 默认程序打开）。不再单独占一行显示「快速预览」，
    footer 不再有「上一个 / 序号 / 下一个」和重复的「关闭」按钮。
  - **文件切换**：只对当前来源窗格中**可见文件**的有序列表生效（排序、筛选、隐藏文件设置一致，
    文件夹不进入列表，不支持预览的文件保留在列表里）。首文件左箭头禁用、末文件右箭头禁用，
    默认不循环；只有一个文件时两侧箭头都不显示，也不留占位。箭头语义与 PDF 页码明确区分：
    箭头是「上一个/下一个文件」，页码是「上一页/下一页」。
    连续点击或按住方向键不丢步；切换后焦点留在原导航控件（除非该按钮因到边界而禁用）。
  - **文件序号**：`文件 62 / 84`，由当前索引与列表长度派生；文件名变化时序号与关闭按钮不跳动。
    本轮序号不可点击跳转。
  - **PDF 页码**：`页码 [‹] [15 / 66] [›]` 为一个控制组。当前页码与总页数相邻，当前页码仍可编辑（回车/失焦提交），
    非法输入恢复当前页，越界钳制到首/末页，重复提交当前页不重渲染；单页 PDF 保留页码信息、
    两个按钮禁用。上一页/下一页/输入/PageUp/PageDown 共用同一页码入口。
  - **PDF 翻页位置**：翻页或直达后从新页顶部开始；点击当前页、单纯缩放、窗口尺寸变化不重置阅读位置。
  - **PDF 平移**：页面超出视口时，按住 PDF 页面用鼠标左键拖动，可沿横向和纵向查看超出的部分。横、竖滚动条同为 5 CSS px，仍可分别拖动。
  - **PDF 缩放语义**：`适应页面 / 适应宽度` 只有 `zoom === 100` 才算选中；`150%` 属于自定义缩放，
    两个适应按钮都不再呈选中态，百分比旁有「相对于适应基准的倍率」的提示。
  - **快捷键**：`←` / `→` 切换文件、`Escape` 关闭；PDF `PageUp` / `PageDown` 翻页；
    `Ctrl/⌘ + 滚轮` 缩放。输入框、视频/音频控件、下拉菜单、IME 组合期间不劫持按键；
    其他弹层（确认框/菜单）打开时，底层预览不响应。底部提示按当前类型只列**已实现**的键，
    窄窗口收敛为图标 + Tooltip，不挤压右侧按钮。
  - **不支持预览**：统一占位 + 「用默认程序打开」，仍可切换上一个/下一个文件，弹窗不收缩成小提示框；
    不支持的文件不会被悄悄移出导航快照。
  - **面板交接**：`Escape`/`×` 属于普通关闭，右侧面板恢复**原选择 A**；
    点「在面板中预览」是主动交接，面板切到**当前文件 B**。来源窗格已关闭或目录已变化时
    给出提示并保留弹窗，不返回不相关文件。
  - **响应式**：弹窗受应用视口约束，头部与底部动作始终可达，只有内容区滚动；
    窄窗口收紧箭头（40 → 32px）、头部元数据与工具条间距，必要时工具条换行；
    极窄窗口仍保留文件切换能力，不靠隐藏溢出来「解决」布局。
  - **加载 / 错误 / 版本变化**：加载、失败、不支持只替换舞台内容，不改变弹窗外壳尺寸、
    不隐藏文件导航；外部修改仍只提示「文件已修改」，点刷新才换内容；切换文件先卸载旧实例，
    旧异步结果不回填。
  - **尺寸稳定性**：多文件会话从打开到关闭使用同一通用浏览外壳（1240px 宽、随视口定高），
    从 PDF 切到图片/视频/文本/不支持再切回 PDF 都不改变外壳策略；单文件预览仍按类型尺寸
    （阅读 980 / 工作 1360 / 媒体 1240 / 紧凑 560）。

#### FW-PREVIEW-002 目录内嵌文件检查器 `P0` · `TESTING`
- 目的/场景：不打开弹窗也能持续查看当前选中文件的预览与完整元数据；多选给统计，不擅自预览第一个文件。
- 现有（2026-11-23）：`FilePreviewPane.tsx`（预览 / 详细信息双视图、快捷操作、空态、挂起态）
  + `preview/FilePreviewContent.tsx`（与弹窗共用同一套类型组件）
  + `lib/filesWorkspace/previewSelection.ts`（纯函数：`resolvePreviewSelection` /
  `summarizePreviewSelection` / `buildPreviewSelection`）。
- R14.2 归属（2026-11-24）：检查器不再占用工作区右侧的独立列，改为嵌进**活动目录窗格**——
  `FilePane` 新增 `renderInspector(availableWidth)` 插槽，渲染在 `.fw-pane-body`（行）内的
  `.fw-pane-content`（列）右侧，与列表共用窗格标签栏/工具栏/状态条和外框卡片。
  `SplitRender` 只把插槽交给 `activePaneId` 对应窗格（非活动窗格拿到 `undefined`），
  「同一时刻只有一个检查器实例」的约束不变；空窗格（未打开目录）同样有插槽，
  避免开关状态与视觉不一致。
- 选择联动：`FilePane` 在**活动窗格**发布选择快照（签名去重，目录轮询不重复推送）；
  `FilesWorkspacePanel` 只接受 `paneId === activePaneId` 的上报，非活动窗格晚到回调被忽略；
  选择权威仍是 `useFilesWorkspaceStore.selection`，没有第二套 selectedPaths。
- 面板开关：工具栏眼睛按钮 / 更多菜单 / `Alt+P` 三个入口同一动作；回收站数据源明确提示不适用。
- 宽度：拖拽 8px `ui-resizer` 命中带（280-720），键盘 ←/→ ±16、Shift ±40、Home/End 到边界、
  Enter/双击复位 360；拖拽只改本地草稿，松开提交一次。**720 是硬天花板**，实际能拉多宽还要看窗格：
  `previewPaneMaxWidth(availableWidth) = max(280, min(720, availableWidth - 340))` 同时喂给渲染宽度
  （`fitPreviewPaneWidth`）、拖拽钳制和 `aria-valuemax`，所以不会出现「拖到 700 却只画出 520」的错位。
  R14.2 起宽度基准是**窗格主体实测宽度**
  （`FilePane` 内 ResizeObserver，4px 粒度、无检查器时不建观察者）：`fitPreviewPaneWidth`
  先按「列表至少 340px」收敛；检查器始终作为窗格右侧内嵌列，不再按窗格宽度切换浮层抽屉；
  `availableWidth = 0`（首帧 / jsdom）退回持久化宽度。
- 选中操作条（R14.2）：绝对定位基准从窗格改为 `.fw-pane-content`，只在列表底部悬浮，
  不再横跨检查器遮住它的底部操作。
- 头部密度（R14.2）：检查器宽度回到 280-720px 后，`FileTextPreview` 工具栏（段按钮 + 查找 + 大小写/上下翻 + 换行/行号 + A-/A+ + 复制）原本会折成 3-4 行、`FileInfoHeader` 的 panel 元信息会因「大小 / · / 日期 / 路径」四项独立成行而撑到约 150px。现在：
  段按钮/复制按钮/HUD 按钮的文字分别包进 `fw-preview-segment-label` / `fw-preview-copy-label` / `fw-preview-hud-label`，在**检查器**里隐藏文字只留图标（`aria-label` + `data-tip` 保留可访问名），查找框 `flex-basis` 140px、上限 `min(420px, 55%)`（跟着检查器宽度长，不留死白），工具栏 `gap`/`padding` 收紧 → 360/280px 两行、404px 起一行；
  元信息把「大小 · 修改时间」收进 `fw-file-head-facts` 单行，再与路径并排（路径按剩余宽度截断，悬停看全文、详细信息页有完整路径），孤立的「·」不再出现；页签/头部/底部操作的内边距同步收紧，页签高度仍保持 24px；
  无查询时不再渲染空的匹配计数。这些规则按**宿主类 `.fw-preview-pane`** 命中，不用容器查询（检查器宽度是动态的 280-720，阈值卡在边界会失效）。
  实测顶部固定 chrome（头信息 + 页签 + 工具栏 + 编码条）：360px 为 **180px**，404-720px 为 **149px**。快速预览弹窗（`.fw-preview-dialog`）与其中的图片/PDF 缩放条保持带文字的原样式。
- 检查器顶部密度（2026-12-05，取代上一条的**行数**事实，图标/文案收窄规则继续生效）：
  `FileTextPreview` 的文档工具（阅读/源码段、换行·行号、A-/A+、复制选中、复制内容）改由 portal
  挂到「预览 / 详细信息」页签行右端（`preview/previewToolbarSlot.ts` 提供宿主上下文，宿主为
  `.fw-preview-pane-tabs-tools`），内容区只留一行 `.fw-preview-text-status`：文件内搜索与
  「编码 / 大小 / 行数 / 结构统计」并排，搜索吃剩余宽度（输入区保底 120px），元信息整块
  `nowrap`、放不下时换到第二行而不被压缩。弹窗（`variant="dialog"`）没有宿主，工具栏与搜索
  仍留在内容区顶部，两套版式共用同一个组件。静态走查
  （`tmp/acceptance/files-workspace/inspector-chrome-20261205/harness.html?metrics=1`）：
  360/470/720px 头信息 58 + 页签行 33（含工具栏）+ 状态行 35 → **126px**；280/320px 页签行与
  状态行各两行 → **197px**（该宽度下头部元信息本就三行）；全部宽度无横向溢出。
- 预览内缩放条（R14.2）：`fw-preview-hud` / `fw-preview-pdf-zoom` 的按钮改 `white-space: nowrap` + `flex: 0 0 auto`，
  HUD 容器自己 `flex-wrap: wrap` —— 修掉此前「适应窗口」被拆成「适应窗 / 口」、「原始比例」折成两行、
  HUD 变高并盖住画面的问题；检查器里两个模式按钮只留图标（`aria-label` 保留全名）。
- 详细信息：先用 `FsEntry` 即时展示，仅在切到该页时按路径调用一次 `fs_stat`（模块级 LRU 32），
  失败给出错误与重试；不新增 SQLite 表。
- 持久化：`PersistedState.previewPane { open, width }`（旧数据缺失 → 关闭 + 360；
  宽度钳制 280-720（旧存档里的 520 及以下照常读取）；损坏字段逐项回退）。
- 快捷操作：打开（`fs_open`）、定位（`fs_reveal`）、复制路径、加入暂存架（文件）、
  固定目录（文件夹，`pinnedDirs`）。**文件收藏尚未实现，因此不渲染收藏按钮**。
- 弹窗互斥：快速预览打开期间检查器主体替换为挂起提示，卸载侧栏预览内容，避免两个播放器/两份 PDF。
- 与弹窗的交接（2026-12-05）：面板「在独立窗口中打开」只对当前单选文件出现；
  弹窗内切换文件后，普通关闭（`×`/Escape/遮罩）回到面板**原选择**，
  点「在面板中预览」才会把**当前预览文件**交回面板（选中并显示该文件）。
  交接由 `FilesWorkspacePanel` 统一处理，弹窗不直接写选择 Store；来源窗格不存在/目录已切换时
  给出可读提示，不静默改选其他文件。
- R14.1 生命周期（2026-11-23）：WorkbenchShell 的页面是 **keep 挂载**，切页只是 `hidden`，
  因此 `pageActive=false` 与弹窗挂起走**同一条 suspend 路径**——卸载内容组件（媒体暂停并释放 token、
  PDF 取消渲染并销毁文档、图片吊销 Blob URL），不用 `display:none` 假装停止；页面重新激活后按同一
  revision 重新挂载（代价：每次进入页面重读一次正文/重建一次 PDF，不额外轮询）。
- R14.1 版本与缓存：`PreviewRevision { path, size, modifiedMs }` 由 `FsEntry` 构造，
  `FilePane` 选择签名、`FilePreviewContent` 的组件 key、`useTextPreview` / 媒体 / PDF / 图片的
  effect 依赖都带版本；`statCache` 键 = 路径 + 版本，同路径改写后不会返回旧元数据。
- R14.1 联动验证：新增真实组件 `FilePane.previewSelection.test.tsx`（7 例：单选/多选/文件夹/
  筛选/目录切换/版本变化/非活动窗格），不再只用 mock FilePane 证明协调器。
- 无障碍：`aside#fw-preview-pane` 与工具栏按钮 `aria-controls` 真实对应（关闭时不声明）；
  `tablist/tab/tabpanel` 的 `aria-controls` 只在当前活动页声明并指向真实元素。
- 测试：`FilePreviewPane.test.tsx`（19，含 inactive 释放、版本缓存失效、旧请求晚到不覆盖新版本、ARIA、拖拽/pointercancel）、
  `FilePane.inspector.test.tsx`（3，R14.2 插槽位置 / 无插槽不留空占位 / 主体宽度上报）、
  `FilesWorkspacePanel.previewPane.test.tsx`（9，含内嵌位置与 `fitPreviewPaneWidth` 收敛）、
  `previewSelection.test.ts`（9）、`previewPanePersist.test.ts`（5）、`FilePane.previewSelection.test.tsx`（7）。
- 未完成：真实 Windows 下的拖拽宽度手感和高 DPI；文件收藏/标签（依赖 FW-FAV-002/FW-TAG-001）。
  R14.2 的原生 WebView2 走查未执行（当时 1420 端口的 dev 实例属于另一个在途任务，
  未抢占其窗口与数据），仅有 jsdom + 静态 CSS 走查证据。
- 兼容：不新增设置键；旧备份/旧设置读取后保持「面板关闭」，不改变既有布局。

#### FW-PREVIEW-003 Markdown 阅读 / 源码双模式 `P1` · `TESTING`
- 目的/场景：`.md` 不再按普通代码渲染；阅读模式看结构，源码模式看原文与语法。
- 实现：`preview/markdownParse.ts`（零依赖、GFM 子集解析器，输出带偏移的安全 AST）+
  `preview/FileMarkdownView.tsx`（AST → React 元素）。支持标题 1-6、段落（保留软换行）、
  粗体/斜体/删除线、行内代码、围栏代码块（多语言着色）、无序/有序/任务列表、引用、
  分隔线、表格（对齐）、链接与自动链接。
- 安全：不使用 `dangerouslySetInnerHTML`；原始 HTML 只作源码块展示、绝不执行；
  链接仅 http/https/mailto（`sanitizeLinkHref`），相对链接与 `javascript:`/`data:` 降级为纯文本；
  图片不自动加载，只显示替代文本；外部链接经系统浏览器打开（`lib/externalLinks.ts`）。
- 预算：阅读模式最多解析 5000 行 / 20000 节点，超出标记「未完整解析」；模式切换只读内存，不重新读盘。
- 明确不支持（避免误判为完整引擎）：引用式链接、脚注、定义列表、公式、图片渲染、内嵌 HTML。
- 测试：`markdownParse.test.ts`（20）、`FileTextPreview.test.tsx`（6，含模式切换与搜索）。
- 待完成：语法扩展（脚注/数学）、PDF 内搜索。Office 支持范围见 FW-PREVIEW-001。

#### FW-PREVIEW-004 文件内搜索 `P1` · `TESTING`
- 目的/场景：在已打开文本/Markdown 中查找，不触发文件读取 IPC。
- 函数：`findTextMatches(content, query, options)`、`getNextMatch(matches, currentIndex, direction)`、
  `getVisibleMatchRange(matches, position)`（`preview/textSearch.ts`）。
- 能力：上一个/下一个循环、命中计数、当前命中高亮（`mark.is-active`）、清空查询清除高亮、
  500 条命中上限、2,000,000 字符扫描上限、查询串 200 字符上限。
- R14.1 大小写开关（2026-11-23）：工具栏 `CaseSensitive` 图标按钮（`aria-pressed` + `data-tip`，
  中英文案），切换后重算全部命中并回到首个命中；只改内存，不触发 `fs_read_text`。
- R14.1 范围一致性：搜索与渲染共用**同一份** `visibleContent`（最多 5000 行）。超过渲染上限时
  工具栏出现「搜索仅覆盖已渲染的前 5000 行」警示 chip，**不显示未渲染区域命中数**，
  也不会出现「计数有、DOM 无」的假定位。代价：未渲染部分需切源码或缩小文件后再查。
- 一致性：展示与搜索共用 `normalizeNewlines`（CRLF → LF）后的同一份文本，命中偏移与渲染行偏移一致；
  复制仍使用原始读取内容。
- 测试：`textSearch.test.ts`（12）、`FileTextPreview.test.tsx`（14，含大小写开关与 6000 行范围一致两例）。
- 未完成：正则/全词匹配、跨行匹配、搜索结果侧栏、5000 行之外的虚拟化搜索（本轮取方案二：受限 + 明示）。

#### FW-PREVIEW-005 CSV/TSV 表格视图与 JSON 树形视图 `P2` · `TESTING`
- 目的/场景：`.csv` / `.tsv` 不再只能看逗号原文，`.json` 不再只能看压成一行的源码；
  在同一预览通道里提供「表格 / 树形 ↔ 源码」双模式，解析失败一律回退源码，不伪造结构。
- 判定（唯一口径）：`previewKind.ts` 新增 `isDelimitedExt`（csv/tsv）与 `isJsonExt`（仅 `json`）。
  `jsonc` 允许注释、`JSON.parse` 必然失败，故意不进树形视图，保持源码。
- 纯函数：
  - `preview/csvParse.ts`：RFC 4180 口径（引号只在**字段起始**生效、`""` 还原成一个引号、
    引号内允许分隔符与换行）；分隔符嗅探（`.tsv` 固定 Tab，其余取引号外出现最多的候选，平手优先逗号）；
    表头启发式（首行全非空且不全为数字），UI 提供手动纠正；预算 2,000,000 字符 / 2000 行 /
    120 列 / 单格 400 字符，逐级标记 `charsTruncated / rowsTruncated / colsTruncated / cellTruncated`。
  - `preview/jsonTree.ts`：`JSON.parse` 一次 + 单遍建树；错误保留解析器消息与
    `position / line / column`，区分 `empty / invalid / too-large`；预算 2,000,000 字符 /
    3000 节点 / 单容器 200 子项 / 64 层，超限打 `truncated`，标量预览截断到 300 字符。
- 视图：`CsvTableView.tsx`（黏性表头、行号列、单元格截断省略号、自动换行开关；渲染再收敛到
  600 行 × 40 列并明确提示）、`JsonTreeView.tsx`（`role="tree"` 可折叠、默认只展开根、
  展开全部 / 收起全部、子项预算标记）。
- 唯一通道：两者都作为模式挂在 `FileTextPreview.tsx`（文本/Markdown 唯一渲染通道），不新建预览器；
  表格与树从**完整**已读文本解析（不喂 5000 行裁剪版，否则 JSON 会被截成非法、CSV 会静默漏行），
  `useTextPreview` 仍是唯一读取点，切换模式不重新读盘。
- 诚实边界：表格与树没有字符偏移，**不提供**文件内查找（切到源码视图再查）；JSON 解析失败时
  树形按钮 `disabled` 并给出原因，绝不显示半成品树；`TooLarge` 不尝试解析。
- 测试：`csvParse.test.ts`（17）、`jsonTree.test.ts`（11）、`previewKind.test.ts` 结构化口径 2 例、
  `FileTextPreview.test.tsx` 新增 CSV 3 例 + JSON 2 例。
- 原生 Dev 验收（2026-11-23 21:47，复用 1420 + 真实 WebView2，DPR 1.25）：11 项全通过——
  表格/表头开关/源码切换/JSON 树/非法 JSON 回退/TSV 分隔符/700×45 大表 600×40 上限提示/
  Markdown 查找回归/检查器挂起，`pageerror=0`。证据：
  `tmp/acceptance/files-workspace/round14/run-20261123-214707/`，脚本
  `scripts/acceptance-files-structured-preview.mjs`。状态仍为 `TESTING`：干净 `npm run build` 未通过
  （构建守卫拦 dist 清理），滚动帧率未测。
- R14.1 版本刷新：结构化视图吃到的仍是 `viewContent`（完整已读文本），但组件 key 与
  `useTextPreview` 依赖现在带 `revision`（size / modifiedMs）；文件被外部改写后由目录刷新/页面重新激活
  触发重读，表格与树随之重建，不会继续显示旧的 12 行/45 节点。
- 未完成：排序 / 列宽拖拽 / 冻结列、分隔符与编码的手动选择、JSONPath 查询、超宽表格虚拟滚动。
- 观察项已修复（P2，导航白名单漏项）：Rust `WORKBENCH_TABS` 此前漏登记 `files` / `life` / `vault` /
  `capability`，主窗口结构化导航到文件工作区会被拒（「未知的工作台导航目标: files」）；已按前端
  `WORKBENCH_ROUTES` 补齐并新增 `workbench_tabs_match_frontend_routes` 回归用例（Rust 30 passed），
  原生验收复跑 12/12 含「0 直达 files 路由」（`run-20261123-220408`）。

### 3.5 系统集成与压缩

#### FW-SYS-001 系统集成命令 `P0` · `PARTIAL`
- 目的/场景：用默认应用打开、在资源管理器中定位、在终端打开、查看原生属性。
- 现有：是（本批补齐主要入口）。`fs_open/fs_reveal` 保持；新增
  `fs_open_with`（官方 `SHOpenWithDialog`，`OPENASINFO` 用 UTF-16 路径，
  `OAIF_ALLOW_REGISTRATION | OAIF_EXEC`；命令先返回 IPC，约 800ms 后投递主线程，
  优先用当前进程的前台窗口作 owner，否则还原发起窗口；系统模态循环期间主线程阻塞到关闭）、
  `fs_show_properties`（常驻 STA 线程 `SHObjectProperties(SHOP_FILEPATH)` + 持续消息泵）、
  `fs_open_terminal`（优先 Windows Terminal，回退 cmd.exe，目录作为工作目录）；
  已注册到 `lib.rs` 并桥接 `fsOpenWith/fsShowProperties/fsOpenTerminal`；
  右键菜单新增「打开方式… / 在终端中打开 / Windows 属性…」。
  2026-12-05（A1/A2）：`fs_open_terminal` 增可选 `terminalKind`（`cmd` / `powershell` / `pwsh` / `wt`
  受限枚举）；默认仍 WT 优先 + CMD 回退，显式选择只启动该终端并以
  `FS_TERMINAL_NOT_INSTALLED` / `FS_TERMINAL_LAUNCH_FAILED` 报错；目录空白处新增
  「在此文件夹中打开终端」。参数逐项传递，无 Shell 字符串拼接。
  2026-12-05（R2 整改）：程序改受信解析（固定系统/store 位置 + 仅限受信根的受限 PATH），
  不再按裸程序名交给 CreateProcess 搜索；`terminal_working_dir` 用元数据判定，目标不存在 /
  无权限 / 不可读不再静默退化到父目录；UNC + CMD 明确拒绝
  （`FS_TERMINAL_UNC_UNSUPPORTED:cmd`），不 `pushd`、不映射网络驱动器；`fs_open_terminal`
  改异步并在阻塞线程探测/启动，慢速 UNC 不占 IPC 线程；前端不再重新包装 Error，
  失败只记一条诊断；条目终端入口多选时禁用。
  **验收校正**：历史 A1/A2 原生记录未证明真实终端工作目录，也未执行地址栏 UI 交互，
  不得记完整 `DEV VERIFIED`；本项保持 `PARTIAL`。2026-12-05 R2 原生已证明 cmd / powershell /
  pwsh 真实 CWD、多标签与多窗格不串目录；`wt` 与空白默认入口受宿主 Windows Terminal 无窗口阻塞，
  记 `BLOCKED`，不据此升级。
  缺口：`openWithApp(path, appId)` 指定应用直开（`appId` 语义未定）。
- 目标 UI：右键「打开方式 / 在资源管理器中显示 / 在终端中打开 / 属性」。
- 目标 API/函数：`openWithDefaultApp / openWithApp / openInWindowsExplorer /
  openTerminalAtPath / showNativeFileProperties`。
- 数据模型：无业务数据；应用标识为运行时参数。
- 依赖：无（复用现有 `bridge.ts` 与 Rust 系统命令；底层命令不依赖右键菜单 UI）。
- 测试/验收：原生 **Dev 已执行**——`run-20261128-160742` **PASS 19 / FAIL 0**
  （二进制 SHA256 `EA591D74…5ABC4E`，typecheck exit 0）。用例 14–17 在真实 WebView2 + Windows
  上分别拉起属性页（`#32770`）、打开方式（真实 `class="Open With"`、无标题、448×624 的
  `OpenWith` 对话框，截图非 dummy 标题条）、资源管理器（`CabinetWClass` 且选中目标项）、
  Windows Terminal，均完成截图与关闭；证据见
  `docs/acceptance/files-workspace.md §20.5`。
  **更正**：`run-20261128-140252/140502` 的「打开方式」PASS 是假阳性——截图只是离屏
  `Open With Dummy Window Class For Interim Dialog`（159×27），不能作为通过证据；以
  `run-20261128-160742` 为准。仍无 Release `buildId`，状态保持 `PARTIAL`；
  不得用内部属性对话框冒充 Windows 属性页。
- 2026-11-19 r9 修复：FilePane 右键的打开/定位/打开方式/终端/Windows 属性五个入口不再
  `.catch(() => {})` 吞异常——统一走 `runFileSystemAction`：失败转可读 toast
  （`fw.error.systemAction`）并记一条诊断（`invokeCommand` 已归属的错误不重复记录）；
  不放宽 Rust 侧路径/保护目录校验。新增 `FilePane.systemActions.test.tsx` 5 例
  （成功/失败/去重记录）。原生弹窗由 `run-20261128-160742` 补齐，见上条。
- 2026-12-03 三层口径校准（文档并入，未复跑）：①源码已接入 `fs_open`、`fs_reveal`、
  `fs_open_with`、`fs_show_properties`、`fs_open_terminal`，`openWithApp(appId)` 直开仍缺；
  ②历史 Dev 证据 `run-20261128-160742` **PASS 19 / FAIL 0** 只绑定当时二进制与构建时间；
  ③当前 Release 无 `buildId`，安装/升级/卸载仍 `NOT_VERIFIED`。状态保持 `PARTIAL`，
  不因历史 PASS 升级；详细分层见
  [`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md) §1.3。

#### FW-SYS-002 右键与系统操作菜单 `P1` · `PARTIAL`
- 目的/场景：把打开、定位、复制路径/文件名/相对路径等常用动作集中到右键。
- 现有：是（部分）。2026-12-03 按当前 `FilePane.tsx` 条目菜单（`menuItems`，约
  1622–1795 行，行号随代码变动、以符号为准）核对：进入/打开、在资源管理器中定位、
  打开方式…、在终端中打开、快速预览、复制到其他窗格…、移动到其他窗格…、
  复制完整路径、批量重命名…、与另一窗格比较…、复制（工作区内粘贴）、剪切、
  发送到暂存架、重命名、删除、永久删除、属性、系统属性…；空白处菜单含新建文件夹、
  新建文件、粘贴、取消剪切、刷新、显示/隐藏文件。
  2026-12-05（A2）：空白处菜单增加「在此文件夹中打开终端」（目标固定为当前窗格目录）；
  同日 B1：新增复制文件名、父目录和相对路径，按打开/定位、复制/剪贴板、管理、危险操作分组。
  2026-12-05（R2 收口）：B1 相对路径文案明确为「相对当前窗格目录」，避免与项目根混淆；
  条目「在终端中打开」多选时禁用，目录空白入口保持独立；「复制相对项目路径」只登记为
  未来需求，本轮不实现。窄窗格滚动、键盘导航、禁用态与危险操作隔离按 R2 矩阵复验。
  上述“打开方式/终端/Windows 原生属性”已由 `FW-SYS-001` 接入，**不再是本项缺口**；
  其验收按源码实现、历史 Dev 证据、当前 Release 证据三层分别登记（见 `FW-SYS-001`）。
- 缺口：B1 文本复制与禁用态已实现，真实 Windows 剪贴板及完整动作矩阵仍待逐项原生验收。
- 当前 UI：目录空白的查看、排序、新建和终端，条目的复制信息、目标传输和终端复用公共 `DropdownMenu` 子菜单。单窗格也可选择本地目标目录。内部复制、路径文本各有入口；向 Explorer 导出文件对象的入口随 B2 服务集成。删除与永久删除各自确认。[第一批设计约束](../files-workspace/windows-native-operations/06-本地文件操作与级联菜单规范.md)
- 调用链：`FilePane` → `pathCopyText`（纯文本格式化）→ 既有 `copyText`；新增动作无新 IPC。
- 数据模型：无。
- 依赖：FW-SYS-001、FW-SELECT-001。
- 测试/验收：组件菜单项/禁用态测试；原生动作验证。2026-12-03 只改描述，状态保持
  `PARTIAL`，不标 `PASS`；详细剩余动作清单见
  [`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md) §1.3。

#### FW-ARCHIVE-001 压缩与解压 `P2` · `TESTING`
- 目的/场景：右键压缩为 ZIP、预览压缩包、解压到目标目录；算法不进 UI 层。
- 现有：2026-12-06 接入 Rust `file_workspace/archive/`、`fsops/archive.rs` 和既有文件任务队列；菜单和底部更多操作提供「压缩为 ZIP」，单 ZIP 提供「解压到同名文件夹 / 解压到…」，先预览解压内容再确认。
- API：`fs_archive_preview`、`fs_compress_job_start`、`fs_extract_job_start`、`fs_archive_job_result`；失败详情复用 `fs_job_report`。Breaking Change: No；替代的是未发布的拟议接口，无数据库变化。
- 数据模型：`FsArchivePreview { entries, entryCount, totalBytes, sourceVersion }`、`FsArchiveResult { path, entryCount, totalBytes }`；确认解压必须回传 `expectedVersion`，源 ZIP 变更时拒绝并要求重新预览。任务 `kind=compress/extract`、`total=1`，暂不提供逐字节进度或 ZIP 重试。
- 边界：Rust `zip`，Store/Deflate；同父目录 1–500 项压缩，单 ZIP 解压到独立同名目录；重名保留两者。上限 20,000 条目、深度 64、单文件 2 GiB、总量 8 GiB；拒绝加密、链接、特殊文件、穿越及 Windows 非法名称。ZIP 文件独立暂存后按句柄无覆盖发布；解压预校验后独占创建最终目录，运行中可能可见，全部写入并校验成功才报告完成。失败/取消按创建身份倒序清理，保留外来内容并报告未清理数量及首个错误，决策见 [ADR-0043](../adr/0043-windows-archive-publication.md)。
- 依赖：FW-OPS-001/003/004；进度、暂停、取消和报告复用现有队列，结果只按后台实际 `path` 定位。用户离开源现场后不覆盖新标签或选区。
- 产物定位：源窗格、标签、选区和筛选仍与发起时相符时，成功后退出该标签的搜索与筛选，在实际产物所在目录选中它，直接按 Enter 可打开。操作期间改了搜索或筛选时，保留新现场并继续提示实际产物路径。
- 测试/验收：目录发布与产物回显修正后，本轮前端联合回归及 Dev 基础链通过，含外部 ZIP、连续重名、源替换/穿越拒绝和 CRC 损坏后的失败清理；见[测试 §37](../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06)和[验收记录](../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)。Rust 单元编译被其他模块阻断；原生取消/大包、外来内容注入及 Release 未覆盖，不标整项 `PASS`。
- 历史：2026-12-03 仅并入目标契约，未实现或执行测试；现行接口和安全边界见[Windows 集成规范 §3.6](../files-workspace/windows-integration/01-Windows能力集成规范.md#36-zip)。

### 3.6 工作区、项目与协作

#### FW-WORKSPACE-001 多目录工作区 `P0` · `PARTIAL`
- 目的/场景：把多个目录组织成一个命名工作区，而不只是当前打开的标签。
- 现有：是（部分，Phase 1B W1-D 已扩展）。多窗格/多标签/固定目录/最近目录/项目根绑定
  （`FilesWorkspacePanel.tsx:698-724,2168-2230`；`persist.ts:63-74` 上限）；新增迁移 111
  `file_workspace_folders`/`project_folders`、7 个目录命令、`useFilesWorkspaceStore` 目录状态、
  `WorkspaceFoldersDialog`（登记/角色/打开/移除/可用性徽标）。
  缺口：重命名/角色修改 UI、项目目录管理 UI（`project_folders` 完整 CRUD 归项目模块）。
- 目标 UI：工作区侧栏（目录列表、添加/移除、恢复现场）；首版为工具栏「工作区目录」弹窗。
- 目标 API/函数：`addWorkspaceFolder / removeWorkspaceFolder / getWorkspaceFolders /
  updateWorkspaceFolder`（Rust 命令已落，UI 未全部暴露）。
- 数据模型：`WorkspaceFolderState { id, path, label, role, viewMode, sort, filter,
  scrollPosition, selectedItems }`。
- 依赖：FW-LAYOUT-001。（**依赖方向已修正**：目录注册先于状态恢复，`FW-WORKSPACE-002` 才依赖本项，禁止反向）
- 测试/验收：`WorkspaceFoldersDialog.test.tsx` 3/3；Rust `file_workspace_folders` 4/4；
  Phase 1B 原生 12/12 中用例 6–8 已验预填/登记/打开/移除不删磁盘。
  注意：不得与 `workbench_layout`/`workspace_instances` 混写。

#### FW-WORKSPACE-002 目录状态保持 `P0` · `TESTING`
- 目的/场景：换布局、切项目、重启后目录的视图/排序/筛选/滚动/选择不丢。
- 现有：是（Phase 1B W2-D 已补齐）。`FolderTab` 含 path/history/viewMode/sortField/sortAsc/
  search/filter/showHidden/scroll（`useFilesWorkspaceStore.ts`），随 panes 持久化；
  `PersistedTab.scroll` 只存 `{anchorName, anchorOffset, viewMode}`，不存绝对 scrollTop；
  `FileList.tsx` 同会话缓存优先，其次持久化锚点；滚动 400ms 节流写 store，卸载前冲刷；
  切目录清空锚点；布局转换保留标签（`layoutTransfer.ts`），
  选择仍在 `selection`（会话态，按用户决策不落库）。
- 2026-11-29 专项缺陷（权威口径见 §15.3）：恢复侧要求 `saved.viewMode === viewMode`，
  列表↔网格、网格三档切换后一律回到顶部——与「滚动以文件条目为核心」的目标冲突；
  `findAnchorIndex` 按名称二分查找，假设数组按名称有序，在文件夹优先 + 修改日期/大小/类型
  排序下定位错误。目标行为：锚点跨视图/跨密度恢复同一文件（偏移按新行高归一化）、
  列数变化不跳文件、锚点被删/过滤时按当前排序落最近邻；`viewMode` 字段保留兼容但恢复不再比对。
- 目标 UI：无需新增入口；行为保证。
- 目标 API/函数：`getWorkspaceFolderState / updateWorkspaceFolderState`（沿用 Store）。
- 数据模型：`WorkspaceFolderState`（见架构 §3.2）。
- 依赖：FW-LAYOUT-001、FW-WORKSPACE-001。
- 测试/验收：`useFilesWorkspaceStore.test.ts`（46，含导航清空锚点、round-trip）、
  `persist.test.ts`（20，含锚点归一化）、`FileList.scroll.test.tsx`（11，含重启恢复与节流回调）。
  未验：真实重启后滚动恢复的原生验收。
  验收：布局变化不丢状态；关闭标签释放缓存；选择不写持久化。

#### FW-WORKSPACE-003 多目录联合搜索 `P1` · `PARTIAL`
- 目的/场景：在一个结果列表里看所有打开目录的命中，带窗格/目录/匹配原因。
- 现有：是（部分）。`searchSources` = 各窗格活动目录；结果含 `paneId/paneLabel/dirPath/path`；
  双击/定位会切到原窗格并选中文件。缺口：结果中「匹配原因」、从结果直接拖到目标目录、
  收藏目录范围。
- 目标 UI：联合搜索结果列表（分组/路径/原因/拖拽）。
- 目标 API/函数：`searchAcrossWorkspace(query)`（封装现有 `searchWorkspace`）。
- 数据模型：`SearchHit`（已有，补充 `matchReason`）。
- 依赖：FW-SEARCH-001、FW-WORKSPACE-001。
- 测试/验收：`workspaceSearch.test.ts`、`WorkspaceSearchDialog.test.tsx`；
  缺口：结果拖拽到窗格的原生验收。
  验收：同一文件不重复；定位到正确窗格。

#### FW-FAV-001 收藏夹 `P1` · `PARTIAL`
- 目的/场景：收藏常用文件夹/文件，支持排序、重命名、分组。
- 现有：是（部分）。仅固定目录 `pinnedDirs`（`useFilesWorkspaceStore.ts:172-174,267-268`；
  `FilePane.tsx:1301-1306,2168-2230`），无文件收藏、无重命名/拖拽排序/分组。
- 目标 UI：侧栏收藏区 + 管理菜单。
- 目标 API/函数：`getFavorites / isFavorite / addFavorite / removeFavorite /
  renameFavorite / reorderFavorites / createFavoriteGroup / deleteFavoriteGroup /
  moveFavoriteToGroup`。
- 数据模型：`FavoriteItem { id, path, kind, name, groupId, sortOrder }`、
  `FavoriteGroup { id, name, sortOrder }`；现有 `pinnedDirs` 迁移为 `kind=folder` 收藏，
  **不保留两套固定目录**。
- 依赖：FW-WORKSPACE-001。
- 测试/验收：单元 CRUD/排序/迁移；原生重启恢复。
  验收：删除收藏不动真实文件；路径失效有明确状态。

#### FW-FAV-002 最近访问 `P1` · `PARTIAL`
- 目的/场景：快速回到最近打开的目录/文件/项目目录。
- 现有：是（部分）。`recentDirs`（LRU≤8，`useFilesWorkspaceStore.ts:171-172,267`；
  `FilePane.tsx:1307-1315`；`FilesWorkspacePanel.tsx:2168-2184`）。
  缺口：最近文件、最近项目目录、按 kind 查询、单条删除/清空 API。
- 目标 UI：最近列表（目录/文件分组）。
- 目标 API/函数：`recordRecentPath / getRecentPaths / removeRecentPath / clearRecentPaths`。
- 数据模型：`RecentPath { path, kind:"dir"|"file"|"project", lastUsedAt }`，有界。
- 依赖：FW-WORKSPACE-001。
- 测试/验收：单元上限/LRU/去重；原生重启恢复。
  验收：历史不无限增长；失效路径可见。

#### FW-COLLECT-001 智能文件收集（暂存架） `P1` · `PARTIAL`
- 目的/场景：从多个目录挑选文件先放入暂存架，最后统一投递；不移动原文件。
- 现有：是（部分）。`FilePane.tsx:910-916` `shelfAddPaths(paths,"reference","manual",null)`；
  右键「加入暂存架」与选择条按钮；暂存架模块完整
  （`docs/shelf/README.md`、`src-tauri/src/shelf/`、`src/components/shelf/`）。
  缺口：文件工作区内的收集视图/批量选择计数、与暂存架的跨模块状态同步入口。
- 目标 UI：右键/按钮加入暂存架；暂存架侧栏（复用现有模块，不新建）。
- 目标 API/函数：`collectFile / collectFiles / removeCollectedFile /
  clearCollectedFiles / getCollectedFiles`（前端适配层，底层复用 `shelf_add_paths`）。
- 数据模型：复用 `shelf_items`/`shelf_groups`（v22），不新增第二套暂存表。
- 依赖：暂存架模块（其他会话所有权）、FW-SELECT-001。
- 测试/验收：`ShelfWorkspace.drop.test.tsx`、`ShelfFileOpPanel.test.tsx`；
  缺口：文件工作区→暂存架的组件测试。
  验收：引用模式不复制/不移动原文件；失效条目明确标注。

#### FW-COLLECT-002 多目录暂存 → 统一投递 `P1` · `PARTIAL`
- 目的/场景：A/B/C 目录各选一些 → 暂存架整理 → 选择 D → 预览 → 批量复制/移动。
- 现有：是（部分）。暂存架支持 `shelf_paste_current`、`shelf_move_items`、
  `shelf_copy_to`、`shelf_drop_to_directory`；文件工作区有接收侧
  `taskdock-fw-deliver`。缺口：统一 `FileTransferPlan`（构建/预演/执行/取消）与
  文件工作区 UI 的完整闭环。
- 目标 UI：暂存架「发送到…」+ 操作预演 + 队列。
- 目标 API/函数：`buildFileTransferPlan / previewFileTransferPlan /
  executeFileTransferPlan / cancelFileTransferPlan`。
- 数据模型：`FileTransferPlan { id, items, targetDir, effect, conflicts, previewId }`。
- 依赖：FW-COLLECT-001、FW-OPS-003/004。
- 测试/验收：暂存架现有测试 + 新增计划单测；原生多目录→目标目录落盘。
  验收：原文件语义正确（引用模式不移动）；冲突可预演。

#### FW-PROJECT-001 项目文件工作空间 `P1` · `PARTIAL`
- 目的/场景：项目绑定多个目录（代码/素材/构建/文档），打开项目恢复文件工作区现场。
- 现有：是（部分，Phase 1B 最小切片）。`workspace_projects.root_path` 单目录；
  `project_folders` 表（迁移 111）+ bind/unbind/list API（`file_workspace_folders.rs`）；
  `FilesWorkspacePanel.tsx` 按项目切换 `stateKey=project:<id>` 并打开根目录；
  搜索范围已读取项目绑定目录（`searchSources.ts`）。
  缺口：项目文件区 UI、目录角色分组/CRUD UI；完整项目目录管理归项目模块，Owner 尚未确认。
- 目标 UI：项目文件区（目录角色分组）。
- 目标 API/函数：`bindProjectFolder / unbindProjectFolder / getProjectFolders /
  getProjectFolderByRole`。
- 数据模型：新表 `project_folders (project_id, folder_id, path, role, sort_order,
  created_at)`；不把多目录塞进 `root_path` JSON。
- 依赖：FW-WORKSPACE-001、项目模块（其他会话所有权）。
- 测试/验收：Rust 迁移/CRUD 单测；前端项目切换测试；原生打开项目恢复现场。
  验收：不移动/不删除外部文件；旧项目（仅 root_path）兼容。

#### FW-PROJECT-002 项目目录角色 `P2` · `PLANNED`
- 目的/场景：用 Source/Assets/Build/Docs 等角色标识目录，用户不必记完整路径。
- 现有：是（部分）。`project_folders.role` 已落库，bind API 可写角色；
  缺口：角色徽标/按角色筛选/角色编辑 UI。
- 目标 UI：角色徽标、按角色筛选/打开。
- 目标 API/函数：`setProjectFolderRole / listProjectFolderRoles`（或并入
  `bindProjectFolder(projectId,path,role)`）。
- 数据模型：`role: source|assets|documents|build|export|reference|cache|custom`。
- 依赖：FW-PROJECT-001。
- 测试/验收：角色枚举校验、重复角色策略、自定义角色显示。

#### FW-TAG-001 文件颜色与标签 `P1` · `PLANNED`
- 目的/场景：给文件打 TaskDock 自己的标签（重要/待处理/已完成/素材/临时/发布），
  不改 Windows 文件系统属性。
- 现有：否（暂存架标签 `shelf_item_tags` 仅属于暂存条目，不是文件路径标签）。
- 目标 UI：右键标签、标签色点、按标签筛选。
- 目标 API/函数：`getFileTags / setFileTags / addFileTag / removeFileTag`。
- 数据模型：`file_tags { path_key, tag, color, created_at, updated_at }`（路径键需
  大小写/规范化规则）。
- 依赖：FW-WORKSPACE-001。
- 测试/验收：单元 CRUD/路径键归一化；原生重启保持；明确不写 NTFS 属性/替代数据流。

#### FW-COLLECTION-001 文件收藏集 `P2` · `PLANNED`
- 目的/场景：文件可属于多个虚拟收藏集，不移动真实文件（游戏素材/论文素材/本周待处理）。
- 现有：否。
- 目标 UI：收藏集列表、加入/移出、集合内文件操作。
- 目标 API/函数：`createFileCollection / deleteFileCollection / addToFileCollection /
  removeFromFileCollection / getFileCollection / getFileCollections`。
- 数据模型：`file_collections` + `file_collection_items`（唯一键 collection_id+path_key）。
- 依赖：FW-TAG-001、FW-WORKSPACE-001。
- 测试/验收：多集合归属、删除集合不删文件、失效路径状态。

#### FW-RELATION-001 文件关系与项目引用 `P2` · `PLANNED`
- 目的/场景：展示可可靠解析的文件依赖（如 prefab → texture → animation）；
  不能靠 AI 猜测当事实。
- 现有：否。
- 目标 UI：关系面板/引用列表；仅对有解析器的类型显示。
- 目标 API/函数：`analyzeFileRelations(path) / getFileDependents(path) /
  getFileDependencies(path)`。
- 数据模型：`file_relations { from_path, to_path, kind, parser, confidence, updated_at }`。
- 依赖：FW-INFO-001、项目目录角色。
- 测试/验收：解析器白名单、解析失败明确「未知」；性能上限（不递归扫描超大项目）。

### 3.7 智能、自动化、历史与设备

#### FW-AUTO-001 文件自动化 `P2` · `PLANNED`
- 目的/场景：Downloads 出现图片 → 自动归类到 Images/YYYY/MM；导出 zip → 移到 Release。
- 现有：否。
- 目标 UI：规则列表、启停、预演、日志、撤销入口。
- 目标 API/函数：`createFileAutomation / updateFileAutomation / deleteFileAutomation /
  enableFileAutomation / disableFileAutomation / previewFileAutomation /
  executeFileAutomation / getFileAutomationLogs`。
- 数据模型：`file_automations { id, name, enabled, trigger, conditions, actions,
  last_run_at }` + `file_automation_logs`。
- 依赖：FW-OPS-001/003/004、FW-UNDO-001、FW-HISTORY-001。
- 测试/验收：规则匹配/循环触发防护/高风险确认/暂停/日志；不得做简陋规则充数。
  验收：所有自动化可预演、可暂停、有日志；危险操作必须确认。

#### FW-SMART-001 大文件分析 `P2` · `PLANNED`
- 目的/场景：扫描范围内的大文件，辅助清理磁盘。
- 现有：否（资源管理模块有磁盘/应用占用，但不是文件工作区的大文件列表）。
- 目标 UI：扫描范围/阈值/结果列表/取消。
- 目标 API/函数：`scanLargeFiles(scope, options) / getLargeFileResults(scanId) /
  cancelLargeFileScan(scanId)`。
- 数据模型：`LargeFileScan { id, scope, threshold, status, results, cancelled }`。
- 依赖：FW-SEARCH-003。
- 测试/验收：大目录预算、取消、结果不完整标注；不得阻塞 UI。

#### FW-SMART-002 重复文件 `P2` · `TESTING`
- 目的/场景：按大小预筛 + SHA-256 确认重复文件，安全删除（保留每组至少一项）。
- 现有：是。`workspaceSearch.ts:226-260`（sizeGroups/hashDuplicateGroups）；
  `DuplicateFinderDialog.tsx`；`fsHashFiles`、`fsDeleteVerifiedDuplicates`
  （`bridge.ts:5794-5844`）；后端重新哈希后才进回收站。
- 目标 UI：重复查找对话框（已有）。
- 目标 API/函数：`findDuplicateFiles`（唯一实现，复用现有；不新建第二套）。
- 数据模型：`DuplicateGroup { size, files, hash }`。
- 依赖：FW-SEARCH-001/003。
- 测试/验收：`workspaceSearch.test.ts`、`DuplicateFinderDialog.test.tsx`；
  本轮未执行。验收：不完整扫描禁止删除；哈希确认；每组至少保留一项。

#### FW-SMART-003 相似图片 `P2` · `PLANNED`
- 目的/场景：按感知哈希分组相似图片；性能可控，不阻塞 UI。
- 现有：否。
- 目标 UI：相似图片分组、预览、选择删除/移动。
- 目标 API/函数：`findSimilarImages(scope) / groupSimilarImages(results)`。
- 数据模型：`SimilarImageGroup { hash, files, distance }`。
- 依赖：FW-SMART-002、FW-PREVIEW-001。
- 测试/验收：感知哈希误差/性能上限/取消；不得对几十万文件做全量解码。

#### FW-HISTORY-001 文件变更时间线 `P1` · `PLANNED`
- 目的/场景：展示 TaskDock 自己观测到的文件操作（移入/重命名/修改/发送到手机）。
- 现有：否（`layoutHistory` 只是布局；诊断中心有操作日志但不是用户文件时间线）。
- 目标 UI：侧栏活动历史/单文件时间线。
- 目标 API/函数：`getFileActivityTimeline(scope) / getFileActivity(path)`。
- 数据模型：`file_activity_events { id, path_key, kind, source:"taskdock",
  operation_id, at }`；**外部修改只能标注「未知/可能由外部程序」**。
- 依赖：FW-OPS-001、FW-DEVICE-001。
- 测试/验收：事件写入/有界清理/路径脱敏；明确区分「TaskDock 观察到」与「外部修改」。
  不得假装知道所有外部变化。

#### FW-DEVICE-001 跨设备文件传输 `P1` · `PARTIAL`
- 目的/场景：文件工作区选中文件 → 发送到已配对手机；手机文件也能回到电脑。
- 现有：是（部分）。`mobile_sync/files.rs:360` `create_offers`；
  `commands/mobile_sync.rs:62-134`（`mobile_file_list/offer/delete/reveal/import_shelf`）；
  `bridge.ts:4831-4850`；UI 仅在设置页 `MobileSyncSection.tsx`。
  缺口：文件工作区入口、配对设备选择、传输进度/暂停/继续/取消/重试 API。
- 目标 UI：右键「发送到手机」、传输队列、设置页复用。
- 目标 API/函数：`getPairedDevices / sendFilesToDevice / getFileTransferStatus /
  pauseDeviceTransfer / resumeDeviceTransfer / cancelDeviceTransfer /
  retryDeviceTransfer`。
- 数据模型：复用 `mobile_files`（v45）+ 新增传输任务视图；不新建第二套协议。
- 依赖：mobile_sync 模块（其他会话所有权）、FW-OPS-001。
- 测试/验收：现有 Rust `mobile_sync/files.rs` 单测；缺口：桌面→手机真实传输、断线重连、
  大文件进度。验收：TLS-only + SPKI 固定不变；失败可重试。

#### FW-RECYCLE-001 回收站索引视图 `P1` · `TESTING`
- 目的/场景：在文件工作区内查看/搜索/筛选/还原/清空回收站，不直接操作 `$Recycle.Bin`。
- 现有：是。`RecycleWorkspaceView.tsx`；`recycle_*` 命令
  （`commands/recycle.rs:27-58,185-220`）；`recycle/index.rs:20-70` 表
  `recycle_index/recycle_volume_state/recycle_restored_metadata`；`fsops` 任务。
- 目标 UI：文件工作区数据源切换（文件/回收站）。
- 目标 API/函数：`recycle_stats/list/sync/sync_status/sync_cancel/restore/purge/empty`。
- 数据模型：上述三表 + `mobile_files` 无关；备份策略需登记。
- 依赖：FW-OPS-001。
- 测试/验收：`RecycleWorkspaceView.test.tsx`、Rust recycle 单测；本轮未执行。
  验收：4 万条分页/搜索/还原；清空语义区分 `volumes=null` 与 `[]`。

#### FW-COMPARE-001 文件夹对比 `P2` · `TESTING`
- 目的/场景：对比两个已打开目录，找出仅左/仅右/不同项，支持复制差异。
- 现有：是。`folderCompare.ts`（双侧分页、`maxFiles` 预算、完整性四态）；
  `FolderCompareDialog.tsx`；`FilePane.tsx:1138-1144` 右键对比。
- 目标 UI：对比对话框（已有）。
- 目标 API/函数：`compareFolders / compareEntries`（已有）。
- 数据模型：`CompareItem / CompareFoldersResult`。
- 依赖：FW-SEARCH-003、FW-OPS-004。
- 测试/验收：`folderCompare.test.ts`、`FolderCompareDialog.test.tsx`；本轮未执行。
  验收：不完整对比禁用差异同步；预算生效；不把未读到当不存在。

### 3.8 Windows 系统能力（2026-12-03 登记；Phase 1 第二轮）

> 本节 10 项由 [Windows 文件系统与 Shell 能力集成规范](../files-workspace/windows-integration/README.md)
> 并入后正式登记。前三项已有实现与测试资产，另外七项仍在计划中；文档并入时的状态仅作历史记录。
> 第一轮与第二轮各自的命令、构建来源和覆盖范围见[专项报告目录](../files-workspace/windows-integration/README.md)，不得跨轮继承验证结论。
> 契约与验收细则见该规范 §3–§6；本节只登记台账所需的 ID、优先级、依赖和现有事实。

#### FW-WIN-001 Windows Known Folders `P1` · `TESTING`
- 目的/场景：用系统 Known Folder API 解析桌面、文档、下载、图片、音乐、视频等真实位置，正确处理重定向、OneDrive 和非默认路径。
- 现有：已实现 `file_workspace/known_folders.rs` 与 `fs_known_folders_list`；`fs_places` 改为消费系统 API，不再用 `%USERPROFILE%` 拼接；打开文件夹对话框额外消费 `fs_known_folders_list`，`available=false` 的目录以禁用行显示“不可用 · 原因”，不再静默消失。
- 实现边界：覆盖 8 类 Known Folder；每项独立返回 `available` / `errorCode` / `stale` / `capturedAt`。3 秒缓存、单在途批次、最多 4 个原生探测、每批等待 800 ms；超时不取消底层调用。API 失败不猜路径、不自动建目录；非 Windows 返回空列表。
- 目标 API/函数：`fs_known_folders_list`；类型 `FsKnownFolder`。
- 数据模型：无持久化；运行时快照。
- 依赖：现有导航。
- 测试/验收：Rust 单测已编写，覆盖目录、普通文件、缺失路径；2026-12-04 组件测试新增不可用目录禁用态与原因断言（3/3 通过）；真实 Dev 实例通过临时重命名 `Saved Games` 验证 `available=false` + `FS_KNOWN_FOLDER_API_FAILED` 并已恢复目录；该次 Rust 编译阻塞为历史记录；之后的定向复跑以及 OneDrive 重定向、中文路径 Dev 复审见[第一轮报告](../files-workspace/windows-integration/02-Phase1修复与独立验收报告-20261204.md)。第二轮已执行独立模块和对话框自动化，覆盖同飞行、TTL、网络目录阻塞、八类双语与不可用相互隔离；主项目执行和 Windows Dev 证据按[第二轮专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)逐项列明。Release 未执行。2026-12-05（`b74d908`）最终收口复验：原生 `fs_known_folders_list` 实测 8/8 可用（含 OneDrive 重定向路径）、控制台零错误；`cargo test --lib file_workspace::` 73 passed（须 `TASK_DOCK_TEST_MANIFEST=1`）；不可用目录的真实降级场景与 Release 仍未执行。[第三轮报告](../files-workspace/windows-integration/05-Phase1最终独立验收-20261205.md)。

#### FW-WIN-002 统一 Volume Catalog `P1` · `TESTING`
- 目的/场景：统一 `volume.rs` 的卷身份识别与 `resource_cleanup/volumes.rs` 的容量采样，提供只读卷目录。
- 现有：已实现 `file_workspace/volume_catalog.rs`；`fs_volume_catalog_get` / `fs_volume_catalog_refresh` 暴露快照；`resource_cleanup::volumes::collect` 改为通过适配器消费同一目录，回收站仍按盘符处理。
- 实现边界：Volume GUID 优先、多盘符/目录挂载点、网络盘优先以规范化 UNC 生成 ID；3 秒缓存与在途去重；本地 4 并发/800 ms、远端 2 并发/500 ms；容量不可读返回 `null`。超时仅停止等待，不终止 Win32 调用。
- 目标 API/函数：`fs_volume_catalog_get / refresh`；`fs_volume_keys` 继续服务路径→卷键。
- 数据模型：`VolumeCatalogResult`（`items` / `partial` / `errorCode` / `capturedAt`）包裹 `FsVolumeSnapshot` 内存快照；单卷 `stale` 与整批 `partial` 分别表达样本陈旧和本次读取不完整。
- 依赖：现有 `volume.rs`、`resource_cleanup/volumes.rs`。
- 测试/验收：Rust 单测已编写，覆盖盘符/挂载点解析、状态映射、排序、路径归属和无假 0；2026-12-03 原始验收的 `cargo test --lib` 被并行任务的三个编译错误阻断（历史）；第二轮另覆盖枚举分步失败、部分探测、首次/历史全失败与盘符重映射；隔离模块测试不替代主项目 Rust 测试和真实设备验收。相关证据见[第二轮专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)。2026-12-05（`b74d908`）最终收口：库存枚举由「无界等待」改为**有界端到端准入**（超时 → `FS_VOLUME_ENUMERATION_TIMEOUT` + 历史 stale，不重启枚举，见 architecture §25），新增 2 个单测覆盖「卡住 + 保留历史 + 不重复枚举」与「无历史必须失败」；原生实测 5 卷契约、TTL 命中、refresh、12 路并发（3 个采样代/8 ms）、`resource_snapshot` 盘符集合 ⊆ 卷目录。USB/网络映射盘/光驱/无盘符挂载卷仍 NOT_RUN，Release 未执行。

#### FW-WIN-003 卷详情与容量 UI `P1` · `TESTING`
- 目的/场景：展示卷标、类型、文件系统、总量、可用量、在线状态，区分缓存过期与刷新失败。
- 现有：打开文件夹对话框“磁盘卷”区展示卷标 · 文件系统 · 类型 · 状态 · 缓存态 · 可用/总量；详情在窄宽度下换行，避免卷标/文件系统被截断；系统目录行按最长有效挂载点匹配所属卷及可用容量，无匹配则不显示假容量；无挂载点的卷不是可打开按钮。
- 当前 UI：打开文件夹 → 磁盘卷 → 每行「详情与操作」原地展开；显示采集时间、全部合法挂载路径、整卷总容量和可用容量，提供打开挂载点、Explorer、Windows 驱动器属性、刷新及显式目录扫描。
- 系统动作边界：Explorer 只使用库存公布的挂载点；原生驱动器属性只使用库存中的真实盘符根，不把挂载目录属性冒充卷属性。无盘符、离线或不可用时按动作条件禁用；格式化、卷标修改与设备安全移除不由本项实现。
- 目标 API/函数：消费 `FW-WIN-002` 的 `FsVolumeSnapshot`；`Place` 新增 `volumeLabel` / `volumeFileSystem` / `volumeStale`。
- 数据模型：同 `FW-WIN-002`。
- 依赖：FW-WIN-002。
- 测试/验收：2026-12-04 组件测试覆盖卷标、文件系统、类型、状态与容量（历史 3/3 通过）；第一轮真实 Dev 实例显示 `OS · NTFS · 固定盘 · 正常 · 可用/总量`，`fs_places` 原始 IPC 已返回 `volumeLabel/volumeFileSystem/volumeStale`；第一轮另覆盖固定多卷、无挂载卷列表和窄宽。第二轮的组件和挂载逻辑定向用例共 22 个通过，合成 Edge 320 px 验证无横向裁切，不等于本轮 Windows Dev 或 Release；真实设备证据以[专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)为准。2026-12-05（`b74d908`）：`src/components/files` 59 文件 / 697 用例通过（含不可用目录禁用、卷详情、占位符转义、窄宽、迟到响应）；页面级原生走查与窄窗口因 `files` 入口 `workbenchOnly`（主窗口 `FullView` 不渲染）记 `NOT_RUN`，不由自动化替代原生结论。[第三轮报告](../files-workspace/windows-integration/05-Phase1最终独立验收-20261205.md)。

#### FW-WIN-004 安全文件属性修改 `P1` · `PLANNED`
- 目的/场景：批量修改 `readonly` / `hidden` / `archive`，逐项报告，保留未知属性位。
- 现有：否（`FsStat` 只读）。
- 目标 API/函数：`fs_set_attributes_batch`（拟议）；类型 `FsAttributePatch` / `FsBatchReport`。
- 数据模型：无新增业务数据。
- 依赖：现有 `FsStat`、路径校验、操作报告。
- 测试/验收：受保护目录拒绝；部分失败可见；不混淆属性与 ACL。

#### FW-WIN-005 文件夹大小分析 `P2` · `TESTING`
- 目的/场景：后台、有界、可取消地递归统计目录大小；不完整结果明确标记。
- 现有：2026-12-06 在目录详细信息和卷详情复用 `FolderSizeSummary`；显式点击计算，复用 `resource_cleanup/analysis.rs`，不另建递归器。原有目录 `FsStat.childCount` 仍只是直接子项数。
- API：扩展 `resource_disk_analyze(path, scanId?)`，增加 `resource_disk_cancel(scanId)`；不实现原拟议的 `fs_folder_size_start/status/cancel`。Breaking Change: No；原单参数调用兼容。
- 数据模型：沿用 `ResourceDiskScanReport`，追加 `cancelled`、`excludedProtected`（前端可选以兼容旧后端，Rust 始终返回）；无持久化。
- 边界：协作时间预算 8 秒、24 万条目、深度 40、最多 2 个扫描、每次扫描最多 64 个打开目录句柄；只支持本地盘符路径，拒绝 UNC、映射网络盘、设备路径和带重解析点祖先的扫描根，遍历不跟随 symlink/reparse point。取消和时间预算在检查点生效，不能打断单次系统 I/O，总耗时可能更长。扫描根和遍历过程均拒绝或排除实际保护树，不返回其名称、字节和文件数。
- UI：显示字节、文件/子目录数、访问失败、跳过链接与保护树排除说明；取消、预算截断或跳过内容均说明统计范围。关闭、隐藏或换路径取消旧扫描并丢弃迟到结果。整卷容量与可读文件逻辑大小分开，不将后者当实际分配空间。
- 测试/验收：自动化覆盖取消和生命周期，Dev 已核对目录详情的主动统计与真实 IPC 字节；原生取消竞态、权限/重解析点/预算边界和 Release 未验。范围见[测试 §37](../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06)，结论见[验收记录](../acceptance/files-workspace.md#磁盘目录大小与-zip2026-12-06)，不标整项 `PASS`。

#### FW-VIEW-001 分组与详细信息列增强 `P1` · `PARTIAL`
- 目的/场景：按类型、日期、大小分组；列选择、顺序、宽度、可见性持久化，保持虚拟化。
- 现有：列表和网格可按名称、修改日期、类型或大小分组。分组维度和方向随标签保存，
  支持折叠组以及独立的组内排序。完整列配置仍待实现。
- 目标 UI：`FileList` 分组与列配置。
- 目标 API/函数：复用布局持久化；不新建配置存储。
- 数据模型：扩展现有 `file_workspace_layouts`。
- 依赖：现有 `FileList`、布局持久化、虚拟化。
- 测试/验收：25k 条目虚拟化不回退；旧布局兼容。

#### FW-CLIP-002 文件工作区复制到系统剪贴板 `P1` · `TESTING`
- 目的/场景：把选中文件以真实 `CF_HDROP` 写入系统剪贴板，显式为复制。
- 现有：工作区条目右键提供独立导出，复用现有 Windows 文件剪贴板平台，保留原有内部剪切和系统读取。
- API：`fs_copy_paths_to_system_clipboard`。区分不可用选区、受保护路径、复制期间剪贴板变化及实际写入数量。
  2026-12-05（R2 独立验收）：核对真实 `CF_HDROP`、序列号守卫、受保护目录父目录拒绝、数量上限、
  去重与顺序、单选/多选/文件夹混合、部分失效反馈、内部 Ctrl+C/Ctrl+X 不变与系统读取方向回归；
  不重写 `clipboard_export.rs` 或 clipboard platform。Explorer 粘贴在获准的测试剪贴板状态下执行。
- 2026-12-05 收口（同一 ID，不新增）：进程内单任务执行槽 + 调用方截止 `6s`——超时返回 `timeout`
  但**不释放仍在工作的槽**，随后请求得到 `busy`，不启动第二个重复任务，原生工作返回后槽才释放。
  状态分档为 `written / empty / tooMany / invalidPath / unavailablePath / protectedPath / changed /
  busy / timeout / unsupported / writeFailed`；平台只写辅助文本不算成功。非 Windows 前端不展示
  入口，后端仍返回 `unsupported`。地址栏盘符边界回归：`C:\`、`C:/` 允许，`C:`、`C:item` 拒绝。
- 数据模型：无。
- 依赖：现有 clipboard platform / `CF_HDROP`。
- 测试/验收：不写剪切标记；不改变内部 `Ctrl+C` / `Ctrl+X`；与 Explorer 互通；详见规范 §5.1 的 ID 边界说明。

#### FW-NET-001 网络驱动器映射与断开 `P2` · `TESTING`
- 目的/场景：显式映射/断开/查询网络驱动器，不保存明文凭据。
- 现有：2026-12-06 在打开文件夹的磁盘卷区提供「映射网络驱动器…」，调用 Windows 原生映射对话框；身份明确的网络卷详情提供所选盘符的断开确认，展示盘符及 UNC 目标。
- API：`fs_map_network_drive()`、`fs_disconnect_network_drive(root, volumeId)`，返回 `completed/cancelled` 或结构化失败；状态查询沿用 Volume Catalog，不另建拟议 `fs_network_drive_status`。Breaking Change: No。
- 实现边界：映射的盘符、UNC、凭据和持久化选项由 Windows 收集，无用户名/密码 IPC。断开前重新查询当前映射并匹配库存稳定身份，只按所选盘符断开，`force=false`；设备忙或身份变化不记成功。单在途操作；断开等待 10 秒超时后不取消原生工作、不释放在途槽，结果需刷新确认。
- 数据模型：无凭据持久化；盘符映射及持久化状态由系统管理。完成后使用 `fs_volume_catalog_refresh(afterDriveChange=true)` 刷新并使路径卷键缓存失效，旧不传参调用兼容。
- 依赖：Volume Catalog、Windows 凭据 UI。
- 测试/验收：盘符和身份校验、取消/忙/超时、重复提交与刷新见[测试 §37](../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06)。本轮不操作用户真实映射盘补证，实际映射/断开及原生凭据窗口仍须独立验证。

#### FW-DEV-001 外接设备安全弹出 `P2` · `PLANNED`
- 目的/场景：设备级安全移除，处理系统 veto/busy，禁止强制拔出。
- 现有：否。
- 目标 API/函数：`fs_device_eject`（拟议）；`FsDeviceEjectResult`。
- 数据模型：无。
- 依赖：Volume Catalog、设备映射。
- 测试/验收：veto 不显示成功；不结束占用进程；弹出后刷新卷目录。注意：与 `FW-DEVICE-001`（跨设备传输）不是同一能力。

#### FW-SHELL-001 可选 Windows Shell 原生更多菜单 `P2` · `PLANNED`
- 目的/场景：评估 `IContextMenu` 原生更多菜单；仅在 Spike 证明收益大于复杂度后产品化。
- 现有：否（当前以 React 菜单为主）。
- 目标 API/函数：独立 Windows Shell adapter（拟议）。
- 数据模型：无。
- 依赖：COM STA、消息泵、Shell adapter。
- 测试/验收：命令 ID 与自有动作隔离；扩展崩溃不影响主窗口；不阻塞 Phase 1–4。
- 登记说明：草案原标 P3；台账只有 P0/P1/P2，登记为 P2 并明确“可选、不进入近期批次”，不临时造 P3 档。

---

## 4. 现有实现与重复实现检查

| 能力 | 唯一实现 | 明确禁止的第二实现 |
|---|---|---|
| 复制/移动/删除/重命名 | Rust `src-tauri/src/file_workspace/` + `fsops/` | UI 直接调用 Win32；新模块另写复制引擎 |
| 回收站浏览/恢复/清空 | `src-tauri/src/recycle/` + `RecycleWorkspaceView` | 直接操作 `$Recycle.Bin`；第二套回收站索引 |
| 重复文件 | `workspaceSearch.ts` + `DuplicateFinderDialog` + `fsDeleteVerifiedDuplicates` | 新增第二套 `findDuplicateFiles` |
| 目录搜索 | `workspaceSearch.ts` | 与 `global_search`（数据库内容搜索）合并或互替 |
| 选择/框选 | Store `selection` + `marqueeSelection.ts` | 组件内第二套 selection state |
| 文件剪贴板 | `interactions.ts` 的 `fwClipboard` | 复用系统文本剪贴板；第二套文件剪贴板 |
| 预览 | `QuickPreviewDialog` + `file_workspace::preview` | 为文件工作区另建预览器 |
| 暂存架 | `shelf` 模块 | 在文件工作区另建暂存库 |
| 项目根 | `workspace_projects.root_path` | 用 JSON 塞多目录；第二套项目表 |
| 设备传输 | `mobile_sync` + `mobile_files` | 新协议/新数据库 |
| 布局持久化 | 设置键 `file_workspace_layouts` | 写入 `workbench_layout`/`workspace_instances` |

**结论**：本轮不新增与上述唯一实现平行的第二套实现；扩展一律在既有模块内追加能力或加
薄 facade。

---

## 5. 开发前最终方案评审（§41 汇总）

```
Feature Registry 总数：47

P0：21
P1：17
P2：9

已存在：35（TESTING 11 + PARTIAL 24）
待开发：12（PLANNED）
需要重构：0（本轮不推翻既有架构）
需要复用：复制/移动/删除、回收站、重复文件、暂存架、设备传输、目录搜索、预览、
          布局持久化（均已在唯一实现中）
需要废弃：无（pinnedDirs 将以迁移方式并入收藏，不是并行保留）
```

核心数据结构：`SplitNode/PaneState/FolderTab`、`PaneSelection`、`FileClipboardPayload`、
`JobSnapshot`、`FileOperationPreview`、`FileOperationHistory`、`WorkspaceFolderState`、
`FavoriteItem/FavoriteGroup`、`FileSearchQuery/SearchSession`、`FileFilter/FilterPreset`、
`FileTag`、`FileCollection`、`ProjectFolder`、`FileAutomation/Log`、`FileActivityEvent`、
`DeviceFileTransfer`。

核心 Service：`FileWorkspaceService`（组合式 facade，不替代既有模块）。

核心 Store：`useFilesWorkspaceStore`（唯一文件工作区 Store；不新建第二个）。

核心 UI：`FilesWorkspacePanel`、`FilePane`、`FileList`、`OperationQueueBar`、
`BatchRenameDialog`、`QuickPreviewDialog`、`DuplicateFinderDialog`、`FolderCompareDialog`、
`WorkspaceSearchDialog`、`FileDetailsPanel`（待建）、`FileOperationPreviewDialog`（待建）。

核心测试：`src/lib/filesWorkspace/*.test.ts`、`src/components/files/*.test.tsx`、
`src/store/useFilesWorkspaceStore*.test.ts`、`src-tauri/src/file_workspace`/`fsops`/
`recycle` Rust 单测。

### 5.1 重复功能检查结论

- 重复文件：只有一套（见上表），本轮复用，不新建。
- 搜索：`global_search` 是数据库内容搜索，`workspaceSearch` 是文件系统搜索；两者
  数据源与交互不同，**不合并**，但在 UI 上要避免同一入口重复出现。
- 暂存：文件工作区只做「加入暂存架」与投递接收，**不新建暂存架**。
- 设备传输：只复用 `mobile_sync`，**不新建传输协议**。
- 固定目录与收藏：计划迁移为一个收藏模型，避免 `pinnedDirs` 与 `favorites` 双轨。

---

## 6. 本轮范围与下一步

- 本轮只完成：代码审查、现有功能盘点、Feature Registry、产品/技术方案、函数级清单、
  测试/验收矩阵。
- 未执行：任何业务代码修改、Vitest、Rust 测试、原生构建/验收。
- 下一步（需用户确认后）：
  1. 按 P0 顺序开发：FW-NAV-001/002 → FW-FILE-004 → FW-OPS-003/004 → FW-INFO-001 →
     FW-SYS-001 → FW-WORKSPACE-001/002（以及既有 P0 的回归）。
  2. 每完成一个 Feature：代码 → 测试 → 本表状态 → 验收记录 → 交付提交。

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-18 | 建立 Phase 1 基线：47 个 Feature、现状映射、重复实现检查、方案汇总；未执行测试 |
| 2026-11-18 | P0 批次 1（r8）：FW-NAV-001/002、FW-FILE-004、FW-INFO-001、FW-SYS-001、FW-OPS-003、FW-SEARCH-001/002 实现；FW-FILE-004 因剪切态视觉/清理入口缺失下调 PARTIAL |
| 2026-11-19 | R9 缺陷修复：FW-FILE-004 剪切态可见化（订阅/视觉/清理入口，回升 TESTING）；FW-INFO-001 属性空值兜底 + 夹具修复；FW-SYS-001 统一错误出口；FW-OPS-003 预演完整性 + 确认门禁 + 二次验证。新增测试 2 文件，前端 38 文件 / 370 用例、Rust file_workspace 66/66 通过；原生与正式构建待执行 |
| 2026-11-19 | R10 方案登记（未改代码）：FW-LAYOUT-001 扩展标签会话模型（openedPath/path 分离、tabTitle 取起始目录、duplicateTab 完整复制、空窗格关闭/批量清理、持久化兼容、三层职责边界）；三层数据模型与 UI 修复写入架构/测试/验收文档；本轮尚无实现或测试证据，不产生 PASS |
| 2026-11-21 | P1/P2 治理（A/C/D）：删除后回收站索引统一失效（`note_deleted_paths`）；重复文件删除改为「身份快照 + 提交前复核 + 跳过并报告」，调度迁入 fsops（`delete_duplicates`，返回值改 `JobSnapshot`）；同步完成事件按结果分级。测试与原生验收证据见 `docs/acceptance/` 对应记录 |
| 2026-11-21 | P1 治理（E/F）：目录变更监听（`ReadDirectoryChangesW`，TTL 续约 + 48 上限 + 事件合并），外部原地改写文件后界面秒级更新；复制暂存账本 + 启动崩溃恢复（标记+账本双证明，未知内容绝不删）；跨模块「在文件工作区打开」唯一入口（`filesWorkspace/reveal.ts`），资源磁盘分析接入 |
| 2026-11-24 | R14.2 收尾：音视频元素在切页、关弹窗、切换文件/版本、卸载时真正 `pause()` + 清 `src` + `load()`，token 与元素职责分离；检查器 Tabs 补全 `tablist/tab/tabpanel`、`aria-controls`/`labelledby`、roving `tabIndex` 与方向键/Home/End/Enter/Space；快速预览用 `requestKey` 绑定索引（**旧方案**，R14.2.1 已改为 `requestId`，见 §9.3 与 §10.2），版本变化只提示并提供显式刷新。详见 §9 与 `docs/testing/files-workspace.md §16` |
| 2026-11-28 | Phase 1B W2：搜索来源汇总、滚动位置持久化、任务暂停/继续/失败项重试、Windows 系统动作（属性页/打开方式/资源管理器定位/终端）落地；Dev 原生最终 `run-20261128-160742` **PASS 19 / FAIL 0**（含四项真实系统窗口截图、typecheck exit 0）。`run-20261128-140252/140502` 的打开方式截图是离屏 dummy 标题条，结论已更正并作废；状态仍按 Registry：无 Release `buildId` 不升 `PASS`，`FW-SYS-001` 保持 `PARTIAL` |
| 2026-11-29 | 专项整改方案登记（文档先行，代码未动）：新增 `FW-FILE-005` 系统文件剪贴板互通（双来源粘贴 + 序列号最近写入判断 + 粘贴到指定文件夹）；FW-FILE-003/004、FW-WORKSPACE-002 扩展口径；新增 §15（工具栏去重/滚动连续性/网格卡片/底部留白/垃圾桶/空态权威口径）。实现与测试随本轮交付另行登记 |
| 2026-11-29 | §15 阶段 A（文件域 P1+P2）实现：工具栏窄窗格入口层叠修复（`.fw-icon-btn.fw-narrow-view-trigger` 复合选择器）+ 渲染分支用例；垃圾桶改非导航拖放容器（44px、图标 22px、armed/over、容差 ≤4px、位置移至「文件/回收站」Tabs 旁）；滚动锚点跨视图连续（名称→索引 Map、偏移不含表头、restoredRef 按会话/视图/密度/目录代际/列数重置）；网格卡片分型与六态（`folderThumb`、语义 Token 底色、亮暗同源）；列表底部 14px 结束留白（rows*rowH+BOTTOM_PAD）；空态操作（新建文件夹/粘贴/刷新、清空搜索、清除筛选）；网格左右对称内边距（`gridLayout()` 单一来源，余数对半分，±1px，验收补充）。定向 84 文件 / 969 用例通过、typecheck/styles:guard/docs:check exit 0；原生验证 ENVIRONMENT BLOCKED（其他任务实例占用，见 testing §24.4 / acceptance §23）。阶段 B（FW-FILE-005 双剪贴板互通）待剪贴板任务交付门禁通过后另行登记 |
| 2026-11-29 | 验收补充批次（fix）：①列表/网格内容顶部 12px 起始留白（`TOP_PAD` 与 `BOTTOM_PAD` 成对计入虚拟化：总高/可见行/锚点恢复/框选 y 同源，首行不贴工具栏）；②任务队列条状态配色按结果语义（进行中=中性、成功=`--color-success`、失败=`--color-error`、跳过/部分=`--color-warning`，只染类型名与状态图标，移除未定义 `var(--danger,#e5484d)` 整行染红）；③「另有 N 个任务/收起任务列表」切换按钮移到队列条顶部第一真实布局行，任务列表紧随其下；④列表行（右带预留 28px=`--space-7`，头行同步保列对齐）与网格卡片（右上角）悬停删除按钮：hover-reveal + focus-visible 常显、pointerdown/双击 stopPropagation、走既有删除确认链路 `fsDeleteJobStart(paths,false)` 不绕过确认不永久删除。定向 84 文件 / 979 用例通过、typecheck/styles:guard/docs:check exit 0；原生项仍 ENVIRONMENT BLOCKED（见 testing §24.4） |
| 2026-11-29 | 验收补充批次 2（fix + FW-FILE-005 阶段 B）：①列表行尾空白带（右预留带 28px）pointer 语义等同目录空白处——右键开目录空白菜单（与内容区空白同一套菜单/事件路径）、按下不选行、点击清空选择、删除按钮为独立交互分区，框选命中右缘同步收缩（`listTrailPad`）；②面包屑按容器实测宽度自适应——装得下全部段落即渲染完整路径，放不下才折叠中段（`pickCrumbView`/`estimateCrumbsWidth`，宽度未知沿用旧按段数规则，data-tip/路径输入模式不变）；③FW-FILE-005 双剪贴板互通实现（见该条目登记），FW-FILE-005 PLANNED→TESTING。定向 84 文件 / 1007 用例通过、`cargo test --lib clipboard::platform` 44/44 通过；typecheck 唯一残留错误来自并行任务已暂存的 diagnostics 文件（与本批无关）；原生项 ENVIRONMENT BLOCKED。
| 2026-11-29 | 行尾操作区视觉修正（用户截图反馈「删除按钮与类型列距离远、按钮右侧空白窄」）：①类型列默认宽 88→56（只承载扩展名与「文件夹」，宽度回收给弹性名称列）；②行尾预留带 28→44，改由单一变量 `--fw-trail-pad = calc(space-8 + space-3)` 给出（行与表头共用），删除按钮不再贴行右缘——右带内 = 左隙 6 + 按钮 18 + 按钮右侧可右键空白 20；③`GRID_CHROME` 63→99（旧值只含左右各 8px 内边距，未计右带），名称保底钳制回到真实几何。定向 3 文件 / 49 用例通过；原生 Dev 实例实测（1200×760）：类型列 56px、表头「类型」未截断、类型文字→按钮 37px、按钮右侧 20px，空白带右键仍为目录空白菜单（截图为证） |
| 2026-11-29 | 行尾操作区第二轮修正（用户反馈「悬停阴影面积要跟着变、空白区不要阴影、删除按钮移到类型右边约 10px」）：①行 hover/选中/焦点/落点背景统一画在 `.fw-row::before`，右缘改为 `var(--fw-trail-ghost)`——高亮只覆盖内容区与删除按钮，行右缘 16px 纯空白不染色，与「可右键空白带」一眼可分；②列表行删除按钮 `right: var(--fw-trail-ghost)`，距类型列右缘 10px（右带 44 = 左隙 10 + 按钮 18 + 纯空白 16）；③新增局部变量 `--fw-trail-ghost: var(--space-4)` 作为「行右缘纯空白」唯一来源（行背景与按钮共用）。文件域 83 文件 / 962 用例通过；Dev 视检（1200×760）实测：按钮距类型列右缘 10px、按钮右缘距行右缘 16px、行背景右缩进 16px（与按钮右缘重合）、表头不截断 |
| 2026-11-29 | 表头空白区分隔线 + 操作队列 toast 化（用户截图反馈）：①`.fw-list-head::after` 在类型列右缘（`right: var(--fw-trail-pad)`）画 1px 竖线（上下内缩 4px、`--border-strong`、`pointer-events: none`），标出「列区结束 / 空白区开始」，绝对定位不进 grid 轨道；②操作队列条从 flex 布局行改为页内 toast：`.fw-root` 提供定位参照，`.fw-op-queue` 绝对定位到右下角（右/下 12px、圆角 `--radius-md`、`--shadow-overlay`、160ms 出现动画、`max-height: 45%` 内滚），不再占位；③队列组件全部成功结束 5s 后自动收起（悬停暂停计时、任务 id 变化重新展开），失败/跳过/部分完成常驻以保留重试与明细。文件域 83 文件 / 967 用例通过；Dev 视检：表头线 x 与类型列右缘重合（1136=1136）、toast 出现前后 `.fw-body` 高度不变（511）、5.6s 后自动消失 |
| 2026-11-29 | 操作结果提示统一到**全局 toast**（修正上条的页内浮层方案；全局已有 `src/components/Toast.tsx` + `.toast`/`.toast-stack` 样式 + `useUiStore.showToast`，底部居中胶囊、4s/8s 自动消失、悬停/聚焦暂停、可关闭）：①`OperationQueueBar` 在任务终态经 `onNotice` → `showToast` 播报一次（`fw.queue.toastDone` / `fw.queue.toastCancelled`，同一 id 用 ref 去重，单次变更最多 3 条防刷屏），不再自建结果条；②面板只保留「进行中」与「失败/跳过/部分完成」条目（含重试入口），全部成功时直接不渲染；③删除 `.fw-op-queue` 的 5s 自动收起 / 悬停暂停逻辑（全局 toast 已具备）。文件域 83 文件 / 969 用例 + 语言包一致性 2 用例通过；Dev 视检：进行中面板「复制 0/3…」（body 511）、完成后面板消失 + 全局 `.toast` 底部居中「复制完成：3/3」（距底 18px、水平居中）、4.6s 后自动消失、body 仍 511 |
| 2026-11-29 | 悬停删除按钮去掉白色圆底（用户反馈）：`.fw-row .fw-entry-delete` 默认 `background`/`border-color` 透明，图标直接压在行悬停背景上；`.fw-entry-delete:hover` 的红图标 + 红描边保持不变（不新增底色）。卡片视图（`.fw-cell`）仍保留浅底，避免在缩略图上不可辨。文件域 83 文件 / 969 用例通过；Dev 视检：行悬停时按钮 `background/border-color` 均为 `rgba(0,0,0,0)`、图标 `rgb(71,85,105)`；悬停按钮时 `color`/`border-color` 转 `rgb(185,28,28)`、背景仍透明 |
| 2026-11-30 | 行尾留白线改为「与删除按钮右缘共线 + 可拖拽」（用户反馈「按钮右边和竖线要对齐、拖拽逻辑反了、和前面竖线不一致」）：①表头线由 `right: var(--fw-trail-pad)`（类型列右缘）改为 `right: var(--fw-trail-ghost)`（按钮右缘），与按钮共线；②拖动这条线改的是**行尾纯空白宽度**（`trailGhost`，4-120，默认 16），不是列宽——线跟随鼠标（右拖变窄、左拖变宽），不再出现「线不动、类型列左缘在动」的反向观感；③`trailPadFor(ghost) = max(44, ghost+28)`：留白调大时预留带按「左隙 10 恒定」外扩，调小保持 44；④`trailGhost` 随 `file_workspace_layouts` 持久化（旧数据缺失→默认 16，等于默认不写键），框选命中与行尾空白命中都改用实际预留带；⑤撤回上一版的 `type-trail` 列边界（`ListBoundary` 恢复三条）。定向 84 文件 / 1019 用例通过；Dev 实测：默认 `lineX 1164 = 按钮右缘 1164`，左拖 10 → ghost 26 / pad 54 / 线 1154，右拖 20 → ghost 6 / 线 1174，双击复位 16 |
| 2026-11-30 | 行尾线向左拖改为「按列最小宽度级联压缩」、回拖按压缩前基线恢复（用户反馈「拖最右侧分隔条时左边表头整排被带过去」）：①新增 `applyTrailResize(headWidth,widths,ghost,delta,base)`，以 `.fw-list-head` 内容盒宽为基准（左侧 chrome 55px），按「类型→大小→修改日期→名称」从右往左逐列压到 `MIN_COL_WIDTHS`（40/48/72），一列到底后不再变窄、剩余位移转给左邻列；名称列 `minmax(0,1fr)` 只在三列都到底后吸收余量（保底 96）。列宽减少量=预留带增加量，名称列不再随线整排平移；②回拖按 `trailBaseWidths`（完整三列）恢复到压缩前自然宽度而非 `MAX_COL_WIDTHS`（否则压缩 100px 后右拖会把类型列涨到 140px），基线随 `file_workspace_layouts` 持久化、仅在 `trailGhost>16` 时有效，其他手柄改列宽（`setColWidths`）或回到默认留白时清空；③窄栏（≤560px，类型列被 CSS 隐藏）退回 `applyTrailDrag` 只调留白、不压不可见列；④双击行尾线=留白回 16 + 回滚它压缩过的列宽（无基线时只复位留白）；aria/data-tip 改「调整行尾留白与列宽」。定向 3 文件 / 76 用例通过；文件域回归 84 文件 / 1003 通过，唯一失败为既有基线 `FilePane.visual.test.tsx`（Popover 断言与 HEAD 不符，两文件本任务未改；**2026-12-05 已修**：改为 `resolveOverlayPortal` 行为验证，保留 `layer=null` 与 fixed 约束）。真实 WebView2 1200×760（独立数据目录）实测：左拖 8/20/40/100px → 类型 48/40/40/40、大小 76/72/52/48、日期 118/118/118/72，名称列左缘 227.6 全程不动；松手后新起手势右拖 100px → 三列回到 56/76/118、ghost 16、持久化基线清空；双击与键盘 ← 同样恢复。详见 `docs/files-workspace-list-columns.md` §2/§2.1 |

| 2026-11-30 | 文件工作区整改第二轮（A–F）：A 工作篮发送区移入 tray 分支，剪贴板页签独立 `clipSelected`、计数跟随页签、新增「打开完整剪贴板」真实导航且不提供删除；B 上下文栏「需要处理」改独立 `actionsFeed(intervention, include_acked=false)`（加载/错误/空/数据四态），当前任务五态（未设置/加载/失效/正常/错误，`NOT_FOUND` 才算失效），Agent 无快照显示「—」且 `snapshotError` 保留旧快照可重试；C 常用目录接入 `pickFolder`、新增 `updateWorkspaceFolder` 复用 `file_workspace_folder_update`、统一 `ConfirmDialog`（移除不删磁盘目录）、修复移除失败文案；D 检查器搜索框宿主复合选择器（280–720 边界不变，无 `!important`）；E 快速预览样式作用域改为 `.ui-dialog.fw-preview-panel`；F 新建文件夹仅补入口唯一性/成功刷新/失败反馈测试。详见 `docs/files-workspace/experience-remediation/`；执行结果与原生证据见 testing/acceptance 本轮记录 |
| 2026-11-30 | Feature Registry 统计口径修正：按逐项标题实测为 **52 项 / 23 P0 / 19 P1 / 10 P2 / 24 TESTING / 17 PARTIAL / 11 PLANNED**（`FW-FILE-005` 为第 52 项）；不再沿用 51 / 40 / 12 的旧总览数字，未新增 Feature ID |
| 2026-12-03 | Windows 集成规范文档并入（未改业务代码、未执行测试）：正式登记 10 个 PLANNED ID（`FW-WIN-001`–`005`、`FW-VIEW-001`、`FW-CLIP-002`、`FW-NET-001`、`FW-DEV-001`、`FW-SHELL-001`）；校准 `FW-SYS-002` 的过时缺口描述（打开方式/终端/原生属性已由 `FW-SYS-001` 接入，保留 PARTIAL）；`FW-SYS-001` 增加源码/历史 Dev/当前 Release 三层口径；`FW-ARCHIVE-001` 增加 ZIP 契约链接；总数 62 / 23-25-14 / 24-17-21。详见 `docs/files-workspace/windows-integration/` |
| 2026-12-03 | Windows Phase 1 实现：新增 `file_workspace/known_folders.rs`、`volume_catalog.rs`，注册 `fs_known_folders_list`、`fs_volume_catalog_get`、`fs_volume_catalog_refresh`；`fs_places` 改消费 Known Folders + 卷目录；`resource_cleanup::volumes::collect` 改为复用卷目录；打开文件夹对话框展示系统目录与卷容量/在线状态。`FW-WIN-001/002` 转 `TESTING`，`FW-WIN-003` 因仅完成基础展示转 `PARTIAL`；统计 26 TESTING / 18 PARTIAL / 18 PLANNED。Rust/前端定向测试见 testing/acceptance；原生重定向、OneDrive、网络卷、无盘符卷与 Release 未执行 |
| 2026-12-04 | Windows Phase 1 修复：打开文件夹对话框消费 `fs_known_folders_list`，`available=false` 的 Known Folder 以禁用行显示「不可用 · 原因」，不再被 `fs_places` 静默过滤；`Place`/`FsPlace` 新增 `volumeLabel`、`volumeFileSystem`、`volumeStale`，卷行展示卷标 · 文件系统 · 类型 · 状态 · 缓存态 · 容量并支持窄宽换行；`fw.dialog.folderPlaceholder` 修正双反斜杠转义。`FW-WIN-003` 转 `TESTING`，统计 27 / 17 / 18。新增 3 个组件/文案用例通过，既有文件面板 16 用例通过；真实 Dev 实例与原始 IPC 验证不可用目录、卷字段、占位符与桌面打开 91 项。隔离构建 SHA256 `E28BEA129387C972FB131678E64C99D3923E739B61D5436FFBEE2D7E9741BCF3`；Release 未执行 |
| 2026-12-05 | Windows Phase 1 最终收口（当前 HEAD `b74d908`，**不重复第一/二轮结论**）：①全局约束改为**有界端到端准入**——`catalog_within` 给卷目录代际加调用方截止（`CATALOG_WAIT=2500 ms`），超时返回 `FS_VOLUME_ENUMERATION_TIMEOUT` + 历史 stale 快照，且不释放代际、不重启枚举（详见 `architecture/files-workspace.md` §25）；②修复 `FilePane.visual.test.tsx` 的 Popover portal 断言（改行为验证 + 保留 `layer=null` 与 fixed 约束，14 用例通过）；③新增 `scripts/acceptance-files-phase1-final.mjs` 原生验收（14 项：PASS 12 / FAIL 0 / NOT_RUN 2）。当前 HEAD 自动化：前端定向 17 + 48 用例、`src/components/files` 59 文件 / 697 用例全部通过；Rust `file_workspace::` 73 passed、`resource_cleanup::volumes` 5 passed（须 `TASK_DOCK_TEST_MANIFEST=1`，否则测试 exe 缺清单 0xC0000139）；`docs:check:strict` 仍 FAIL（18 条历史错误，基线 New 0 / Resolved 0）。`FW-WIN-001/002/003` 维持 `TESTING`，统计不变（27 / 17 / 18）；Release、USB/网络映射盘/光驱/无盘符挂载卷与文件页原生走查（`workbenchOnly` 宿主）未执行 |
| 2026-12-05 | Windows 原生操作 A1/A2（地址栏命令入口 + 空白处终端）：新增纯函数 `classifyAddressInput`（navigate / open-terminal / navigate-up / noop / invalid）与 `terminalSuggestions`；`Ctrl+L` 进入编辑态后全选路径（鼠标进入不强选）；`fs_open_terminal` 增可选 `terminalKind` 受限枚举（`cmd` / `powershell` / `pwsh` / `wt`），默认保持 Windows Terminal 优先 + CMD 回退，显式选择不回退并以 `FS_TERMINAL_NOT_INSTALLED` / `FS_TERMINAL_LAUNCH_FAILED` 报错；目录空白处新增「在此文件夹中打开终端」；建议层 `role=listbox` + 方向键/Enter/Escape，点击建议不因 blur 卸载。纯函数 18 + 组件 13 + 文件域 93 文件 / 1096 用例 + Rust 终端 5 全通过；Dev 原生 PASS 12 / FAIL 0 / NOT_RUN 2（窗口/cwd 与地址栏 UI 未在原生层重放）。`FW-NAV-001` / `FW-SYS-001` / `FW-SYS-002` 仍 `PARTIAL`，未升级；Release 未执行 |
| 2026-12-05 | B2 系统剪贴板导出收口（不新增 Feature ID）：①进程内唯一 `ExportSlot`，非阻塞占用、原生工作真正返回（含 panic 展开）才释放，调用方截止 `6s`——超时返回 `timeout` 但不取消、不释放槽，随后请求 `busy`，不启动第二个重复任务；②状态分档 `written/empty/tooMany/invalidPath/unavailablePath/protectedPath/changed/busy/timeout/unsupported/writeFailed`，平台辅助文本不算成功，`copied<requested` 如实部分成功；③`platform::supports_file_export()` + 前端 `supportsExplorerFileExport()` 双层守卫，非 Windows 不展示入口、后端仍返回 `unsupported`；④地址栏盘符边界回归：`C:\`、`C:/` 允许，`C:`、`C:item` 拒绝（不再猜盘符根）。Rust 单测 5 项（槽/超时/慢探测/去重/部分成功映射）+ 纯函数 43 + 组件 26 通过；`cargo check --lib`、`docs:check`、`arch:guard` 退出 0；文件域回归 725/728（3 条为其他 Agent 在途改动）、`typecheck` 3 条同源错误；Dev 原生 `PASS 10 / FAIL 0 / NOT_RUN 3`（并发占用、部分成功窗口、非 Windows 宿主），Release 未执行；首轮剪贴板快照编码缺陷导致原文本不可恢复，已在证据中声明并修复恢复链路。`FW-CLIP-002` 保持 `TESTING` |
| 2026-12-05 | Windows 原生操作 R2 整改（不新增 Feature ID）：地址栏提交事务化（先 `fs_probe_directory` 分类校验、成功才 `openInPane`、失败保留输入与全部状态、请求绑定 paneId/tabId/作用域、防重复提交）；分类器改 `Map` 白名单并拆分路径/命令意图，合法 `&`、`;`、反引号、`$(` 路径可导航；终端改受信程序解析 + 元数据判定 + UNC/CMD 拒绝 + 异步阻塞线程 + 单条诊断 + 多选禁用；B1 相对基准文案收口并登记「复制相对项目路径」未来需求；B2 独立验收。**校正**历史 A1/A2 不得记完整 DEV VERIFIED（真实终端 cwd 与地址栏 UI 未验证）。状态枚举与 Feature ID 未变，`FW-NAV-001` / `FW-SYS-001` / `FW-SYS-002` / `FW-CLIP-002` 保持 `PARTIAL` / `TESTING`，Release 未执行 |
| 2026-12-04 | Windows Phase 1 第二轮收口：共享短缓存的有界 Known Folder 探测、卷库存显式完整度、旧入口错误语义、未挂载卷和系统目录所属挂载点展示。台账仍 27 TESTING / 17 PARTIAL / 18 PLANNED；当前证据见[第二轮报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)，Release 未执行 |

## 8. R10 产品规则（2026-11-19，权威口径）

> 以下规则由本轮任务给定，作为 `FW-LAYOUT-001` 扩展的权威产品口径；实现与文档冲突时，
> 以本节规则为准，代码为准绳，测试/原生证据齐全后才更新状态。分栏与关闭规则于 2026-12-06 更新。

1. **标签显示起始目录名，面包屑显示实时路径**：`tabTitle = basename(openedPath)`，
   两级（如 `正文/第一卷/第一章`）任意深入，标签恒显示「正文」，面包屑显示
   `D: / Projects / Novel / 正文 / 第一卷 / 第一章`。Tooltip 显示「名称 + 完整 openedPath」。
2. **标签 = 独立可恢复的目录浏览会话**：会话状态含 `openedPath / path / history /
   historyIndex / viewMode / sortField / sortAsc / search / filter / showHidden`（及后续新增的
   可持久化浏览状态）；不含选中文件、拖拽、临时焦点、未提交重命名、执行中的 IPC Promise。
3. **窗格 = 会话容器**：`PaneState { tabs, activeTabId }`，只负责承载/组织标签，不承载会话内容语义。
4. **布局 = 窗格组织结构**：`SplitNode` 分割树（方向/比例/窗格 ID），只负责窗格的横向/纵向组织。
5. **分割与打开目录**：直接分割经 `duplicateTab()` 复制活动标签完整会话，分割时指定目录则为该目录新建会话。
   两种方式都使用新 `tabId`，源窗格标签保留，新窗格独立导航和选择。
6. **移动 ≠ 复制**：`extractTabToPane()` 移动原标签、保留原 `tabId`、源窗格移除；
   `duplicateTab()` 复制会话、生成新 `tabId`、原标签保留。二者不合并。
7. **窗格关闭**：无标签、空白标签和正常目录三种状态均显示右上角的窗格关闭按钮。
   关闭时优先转移标签，容量不足时提示收纳或确认关闭；最后一个窗格受保护。
8. **空窗格专用关闭**：`pane.tabs.length === 0` 才进入批量关闭空窗格的范围，并在右键中提供「关闭空窗格」。
   标签上的关闭按钮仅关闭该标签。
9. **目录改名/移动同步**：TaskDock 内部重命名/移动目录时用统一 `remapTabPaths()` 精确映射
   所有受影响标签的 `openedPath/path/history`（分量边界，大小写不敏感，不误匹配相似前缀）；
   外部程序改动复用现有失效处理，定位不到新路径则显式标注失效，不猜层级。

### 第五阶段源码复核结论（2026-11-23，只读审计，不新增实现）

| 能力 | 源码事实 | 结论 |
|---|---|---|
| 文件操作暂停/恢复/重试 | `fsops/jobs.rs` 与任务快照无 `pause/resume/retry` 字段；`OperationQueueBar` 仅展示既有进度 | **不可在前端做假按钮**；需后端先支持 |
| 项目多目录绑定 | `dev_projects.root_path` 唯一索引（`db/mod.rs:1570`） | 当前仅一个根目录，多角色绑定未实现 |
| 文件标签 / 收藏 | Store 仅有 `pinnedDirs`（目录集合）；无 `fileTags` / `favorite` 持久化 | 文件级收藏、标签、分组均为 PLANNED |
| 筛选预设 | 源码无 `filterPreset` / `filter_preset` | PLANNED |
| 最近访问 | 仅 `recentDirs`（目录 LRU） | 最近文件/项目 PLANNED |
| CSV/TSV、JSON 结构化预览 | `preview/csvParse.ts` + `preview/jsonTree.ts`（纯函数）+ `CsvTableView` / `JsonTreeView`，挂在 `FileTextPreview` 模式内 | 已实现（FW-PREVIEW-005，TESTING）；排序 / 虚拟滚动仍缺 |
| ZIP 压缩/解压 | Rust 未引入 zip 依赖 | 未实现，新增依赖需先申请 |

## 9. R14.2 文件预览生命周期与快速预览版本语义（2026-11-24）

### 9.1 媒体元素与 token 的职责边界

- **媒体元素负责停止播放**：`preview/mediaLifecycle.ts` 的 `stopMediaElement(el)` 依次 `pause()` →
  `removeAttribute("src")` →（有源时）`load()`；`useStopMediaOnUnmount` 在 effect 建立时捕获元素，
  在元素真正离开文档后停止，URL 换 key 时旧元素不会漏停，StrictMode 的 effect 重放不会误停。
- **token tracker 负责后端凭证**：`useMediaPreviewUrl` 以 `revisionKey`/`reloadKey` 为依赖，卸载或换版本时
  释放上一轮 token；`releaseMediaToken` 只在仍活跃时发一次 IPC。两者不可互相替代。
- 覆盖触发点：页面 inactive、关闭快速预览、切换文件、切换 revision、播放失败、组件卸载。

### 9.2 检查器 Tabs 无障碍

- `FilePreviewPane` 使用标准 Tabs 模式：`role=tablist` + `role=tab` + `role=tabpanel`；两个 tab **都**声明
  `aria-controls`，两个 panel 都声明 `aria-labelledby` 回指；非活动 panel `hidden`（并显式 `display:none`）。
- `ArrowLeft/ArrowRight` 循环切换、`Home/End` 跳首尾、`Enter/Space` 激活焦点 tab，并同步 roving `tabIndex`、
  焦点与可见 panel。
- 保留 ARIA 容器不等于保留重内容：只有 `tab === "preview"` 才挂载 `FilePreviewContent`，详情页激活时
  媒体/PDF Worker 仍会被卸载。

### 9.3 快速预览的请求身份与版本一致性

- **当前实现（R14.2.1 起）**：请求身份是 `requestId`——每次打开快速预览生成一个唯一值
  （`fw-preview-<seq>-<timestamp>`），导航索引为 `{ requestId, index }`；只有 `nav.requestId === requestId`
  才沿用 `index`，请求变化时首帧直接使用新请求的目标索引，不再先挂旧文件再由 effect 修正。
- **历史旧方案（R14.2.1 之前，已废弃）**：`requestKey = paneId + dir + path + entries.length + 目标 size/modifiedMs`，
  且导航索引 `{ key, index }` 与它绑定。该方案把「内容身份」当成「请求身份」，关闭后同版本重开会算出同一个 key，
  因而错误沿用上次浏览位置；现已由 `requestId` 取代，此定义只保留用于解释该历史缺陷，不再作为现状描述。
- 弹窗打开期间**内容稳定**：订阅目录事件只更新 `live` 条目并比较 `revisionKey`；发现同路径版本变化时显示
  「文件已修改」提示与「刷新预览」，不自动替换播放器/PDF Worker。
- 用户显式刷新才 `fsStat` 取新 revision、释放旧 token、重建内容；刷新失败保留旧内容并提示，不静默展示旧版本。
- 仍不提供弹窗打开期间的自动热更新；该语义已由 `docs/testing/files-workspace.md §16` 覆盖。

## 10. R14.2.1 播放失败、快速预览身份与检查器多窗格（2026-11-26）

本轮只收口四类已发现缺陷 + 一处一致性，不新增功能、不改交互布局。

### 10.1 播放失败即释放凭证

- 音视频解码失败、`error` 事件、`NotSupportedError` 都进入**同一条错误路径**：停止元素 → 清空当前
  媒体 URL → 显示 `PreviewError` → **立即释放当前 token**。错误态不再「占着 token 不播」。
- 同一 token 只释放一次：错误路径释放后把「当前活跃引用」清空，之后组件卸载/关闭弹窗不会二次释放，
  React StrictMode 的 effect 重放也不会重复释放。
- 「重试」是重新申请：点重试后释放的旧 token 不再复用，重新 `fsStat` + 重新取 URL；旧 token 已失效
  （原生探针返回 404）。
- 请求进行中卸载同样成立：晚到的 token 一到手就立刻释放，不留在后端。

### 10.2 快速预览的请求身份

- 每次用户发起快速预览（双击行、右键「快速预览」、`taskdock-fw-preview` 事件）都会带**唯一
  `requestId`**；弹窗内「上次浏览到哪个文件」只在该 `requestId` 内有效。
- 因此：A 浏览到 C → 关闭 → 重新打开 A，从**用户指定的 A** 开始，不回到 C；同一文件连续打开两次
  各自独立；请求内部的左右切换仍保留当前 index（这是同一次请求内的浏览位置，不跨请求）。
- 目标索引在**首帧**就按新请求派生，不再「先渲染旧文件、再 `useEffect` 修正」；旧请求晚到的 IPC
  结果不覆盖新请求内容。
- 目录列表重排、同名文件在不同目录、目标文件 size/mtime 变化都按新请求重新定位与重读。

### 10.3 音频播放 Promise 不再「一律当解码失败」（R14.2.2 已细化为三档，见 §11.1）

- `play()` 被拒绝时先判断归因：本次播放尝试是否已过期（用户又点了播放/换了文件）、元素是否已换成
  另一个实例、URL 是否已不一致或元素已离开文档——以上命中即**静默**（用户主动暂停、切换文件、切页、
  关闭弹窗产生的中断不该报错）。
- 只有真正的解码失败（元素 `error` 非空，或 `NotSupportedError`/`EncodingError`）才显示可读错误并走
  10.1 的释放路径。
- 新媒体的播放不受旧 Promise 影响：旧 rejection 不会改新实例的 `playing`/`error` 状态。

### 10.4 检查器多窗格语义

- 内嵌检查器插槽**只交给活动窗格**：任意时刻全工作区只有一个 `#fw-preview-pane`、一个播放器、一组
  Tab 面板；切换活动窗格时旧检查器卸载（旧音频 `pause` + token 释放），新活动窗格显示自己的选择。
- 检查器宽度仍来自 store（`previewPane.width`），不随窗格切换重置；拖拽中切换活动窗格会结束拖拽会话，
  不残留 `ui-resizer-dragging`。
- 尺寸规则不变：检查器始终内联（上限 720，且至少给列表留 340px，下限仍 280）；不再有 `< X px`
  浮层分支，窗口极窄时也不会覆盖文件列表。

### 10.5 `live` 目录身份

- 「文件已修改」提示的判定基准随目录走：`live` 快照带目录身份，只有同一目录的 listing 参与过期判断。
- 因此切换目录后遇到同名文件不会误报「文件已修改」；跨目录一律替换为新目录的列表。

### 10.6 快速预览双层导航与面板交接（2026-12-05）

- 文件级前后导航属于弹窗舞台外壳；0/1 个文件不渲染轨道，首末禁用且不循环，提示与无障碍名称包含目标文件名。PDF 页码、缩放与图片 HUD 只属于各自渲染器。
- 标题栏显示预览标题、文件信息、文件序号和关闭按钮。切换时，读屏提示包含当前文件名与序号。底部按当前类型与文件数显示快捷键，空间不足时文字换行。
- 来源统一为发起时窗格可见条目的有序快照（沿用排序、过滤和隐藏设置），弹窗统一排除目录、保留不支持格式。面板放大入口使用同一份快照；定位失败保留请求路径、退化为单文件并提示，不改开其他文件。
- 同一 requestId 的多文件会话始终使用通用外壳；单文件按 previewPanelLayout 取初始布局。加载、失败、不支持与内容切换不改变会话尺寸策略。
- PDF 页码提交共用 goToPage/stepPage：无纵向溢出直接翻页，有溢出先滚到边界，下次按键才翻页；首页、末页及单页同样保留页内滚动。输入法组合确认不提交页码；翻页完成回页首，旧异步结果不得改变新页滚动。
- 普通关闭恢复面板原选择；「在面板中预览」交接点击时的当前目标。容器先校验文件存在和来源有效，等待后重验请求身份与来源；失败保留弹窗并提示。等待期间锁定文件导航并显示交接状态，Escape 仍可关闭；成功后保留完整来源列表，下一次放大仍可连续浏览。
- 继续复用公共 Dialog、FilePreviewContent 与既有 revisionKey、媒体 token、Blob URL、PDF 取消/销毁链路；没有新增 IPC、设置键或数据库迁移。Breaking Change: No。

## 11. R14.2.2 播放失败提示分档与历史浮层（2026-11-26）

本轮是 R14.2.1 的收尾：只把音频失败的提示分档、补文档口径与证据指纹，**不改布局、不改交互**。

### 11.1 三种播放失败提示（用户可见）

| 触发 | 用户看到 |
|---|---|
| 播放被阻止（`NotAllowedError`） | 「播放被系统或浏览器策略阻止；请再次点击播放，或检查系统声音输出与应用权限。」 |
| 格式/解码（`NotSupportedError`、`EncodingError`、元素 `MediaError` 3/4） | 「媒体格式不受支持或解码失败；可用默认程序打开。」 |
| 其余未识别异常 | 「媒体播放失败，请重试；如仍失败可用默认程序打开。」 |

- 用户主动暂停、切换文件、切页、关闭弹窗造成的中断（`AbortError`）仍然不报错；过期请求的 rejection
  也不会把当前新媒体实例变成错误态。
- 三档都走同一条错误路径：停止元素 → 显示错误 → **立即释放预览凭证**；「重试」重新申请，不复用旧凭证。
- 视频预览的错误提示仍沿用原有的单一「播放失败」文案，本轮未分档。
- 证据级别：三档分支在真实 WebView2 里各跑通一次（`NotAllowedError`/`EncodingError`/普通 `Error` 分别渲染
  对应文案、音频元素卸载、凭证释放、重试重新取得凭证），但拒绝由探针注入 `play()` 制造——本应用的
  WebView2 窗口创建即 `hasBeenActive=true`，系统级 `NotAllowedError` 无法稳定构造，故**不宣称系统级复现**。

### 11.2 窄窗格浮层（R14.2.2 历史记录：900px 阈值）

2026-11-28 已彻底移除检查器浮层，始终内联（见 §11.3）；以下保留 R14.2.2 当时的实测记录，
其中「900px 触发 / 抽屉」不再是当前行为。

- **触发**：窗格实测宽度 < 900（`PREVIEW_INLINE_MIN_WIDTH`）时，检查器从内联分栏改为浮层（`is-overlay`）。
- **覆盖范围**（1200×760 视口、ratio 0.2、左窗格实测 216×568）：浮层 `position:absolute`、贴右、
  上下贴满窗格，宽度 `min(380px, 86%)` 实测 184px（约窗格宽 85%），高度 425px（约窗格高 75%），
  `z-index:6`；左侧只剩约 31px 未被覆盖。
- **关闭入口**：浮层头部关闭按钮、工具栏「文件检查器」按钮、`Alt+P`——三者操作同一状态，
  工具栏 `aria-pressed` 同步；无「点击外部关闭」。
- **打开期间的操作**：浮层覆盖区吞掉点击（点行中心不改选择）；只有左侧未覆盖窄条能点中下方行并切换
  选择，浮层内容随之更新；点另一个窗格可切换活动窗格，浮层跟随活动窗格（任一时刻只有 1 个检查器）。
- **`Escape`**：不关闭浮层，只清空当前选择（检查器退回「未选择文件」空态）。
- **结论**：本轮仅记录行为，不改布局与交互。若后续要加「点击外部关闭」，必须先决定「外部点击是否仍改变
  选择」，两种语义会互相冲突（现状是「点外部 = 照常操作下面的列表」）。

### 11.3 移除检查器浮层，始终内联（2026-11-28）

- **用户反馈**：在 13/24 寸常见窗口宽度下，双窗格各约 500–700px，检查器却变成右侧浮层，遮住
  文件列表；要求去掉浮层，预览面板不再浮层。
- **现行规则**：`FilePreviewPane` 不再接收 `overlay`，组件内始终渲染 8px 纵向拖拽条与
  `width: effectiveWidth` 的 `<aside class="fw-preview-pane">`；`FilesWorkspacePanel` 删除
  `previewPaneOverlay` / `PREVIEW_INLINE_MIN_WIDTH`，不再按窗格宽度切换模式。
- **宽度**：继续按 `fitPreviewPaneWidth` 收敛，280px 下限、720px 上限，并优先给列表留 340px；
  窗格极窄时宁可压缩相邻列表，也不再浮起覆盖。`.fw-pane-body` 的 `position: relative`
  与 `.fw-preview-pane.is-overlay` 样式已一并删除。
- **验证**：`FilesWorkspacePanel.previewPane.test.tsx` 断言 320/400/527px 均返回内联列宽
  （320/400 为 280），不再存在浮层状态；`FilePreviewPane.test.tsx` 删除「抽屉不渲染拖拽条」，
  所有宽度都渲染拖拽条。原生 1222×827 窗口、558px 窗格下检查器 280px 内联，见测试文档 §21.5。

### 11.4 工具栏窄内容区收纳阈值（2026-11-28）

- **问题**：内容区约 1148px（viewport 1222×827，150% DPI 下常见 13 寸窗口）时，旧 `980px` 阈值仍显示
  全部文字按钮，标题组 + 工具条总宽超过内容区，最右侧「预览面板」被窗口裁切。
- **现行规则**：`@container fw-page (max-width: 1240px)` 隐藏按钮文字、模板/保存为模板按钮，把
  「加入工作篮」等收成图标；预览开关仍保留为眼睛图标，完整说明由 `data-tip` / 更多菜单补足。
  页面名 `.fw-toolbar-name` 在 `≤760px` 视觉收起（1px + `clip-path`，读屏文本保留），因为左侧导航
  选中项和窗口标题已重复表达当前位置；标题图标、项目/全局与文件/回收站切换仍可见。761–1240px 仍
  显示页名。1440px 以上再恢复完整文案。原生 1222px 窗口实测工具组 `scrollWidth=clientWidth=419`，
  预览按钮右缘 1174px，未越过内容区 1221px。
- **省空间结果**：在 1200×760 原生窗口、内容区 690px 下，工具栏由两行 **84.8px** 压到一行
  **48.8px**，直接多出 **36px** 文件列表高度；标题组 201.6px、文件/回收站切换 126.6px、
  动作组 298.4px。固定工具栏中的撤销/重做历史组已移除（保留在「更多」菜单，按 `undoCount/redoCount`
  置灰），「打开文件夹」「布局」在窄区只留图标但有 `aria-label`/`data-tip`。
- **验证**：原生 CDP 截图 `tmp/acceptance/files-workspace/inline-preview-20261128/trash-toolbar-one-row.png`；
  纯样式容器查询无 jsdom 布局断言，采用真实窗口 DOM 尺寸 + 截图。

### 11.5 网格三档尺寸、视图下拉与表头一键排序（2026-11-28）

- **问题**：视图只有列表/网格两态，网格固定 104×116 卡片过小，图片/封面目录难以辨认；视图切换是
  两个独立按钮，扩展第三态会继续撑宽工具栏；列表排序只能走工具栏的独立排序菜单。
- **视图档位**：`viewMode` 仍为列表/网格两态，新增正交可选字段 `gridSize: "small"|"medium"|"large"`。
  新标签默认 `medium`（144×160，缩略图 100/请求 136）；`large` 为 208×232（156/208）；
  `small` 保留历史 104×116 作为「同屏最多」档。旧持久化没有 `gridSize` 时回落 medium，
  不删除 small、不改 `viewMode` 枚举，旧布局模板与 `viewMode:"grid"` 数据继续可用。
- **视图下拉**：原双按钮改为四项 `DropdownMenu`（列表 / 网格·小 / 网格·中 / 网格·大），
  触发按钮是当前视图图标 + 小 `ChevronDown`，`aria-label=「视图模式」`；选网格项一次写
  `{viewMode:"grid", gridSize}`。列表模式隐藏原独立排序 chevron，网格模式保留。
- **表头排序**：列表四列表头整体是按钮，右侧固定 `ArrowUp`/`ArrowDown`；当前列高亮，
  点击同列切换升降序，换列按字段默认方向（名称/类型升序，修改日期/大小降序）。
  `aria-pressed` + `aria-label`/`data-tip` 给出「按某列排序，当前升/降序；再次点击切换」。
  列宽拖拽手柄仍优先响应，表头按钮不画背景。
- **ARIA**：表头按钮不能留在 `role="listbox"` 内；列表改为「表头 + `display:contents` listbox
  包装行」，加载更多按钮也移到包装外，滚动几何和虚拟化不变。
- **兼容边界**：滚动锚点仍不记录 `gridSize`，跨档位重启按文件名+像素偏移近似恢复；
  三档缩略图请求可能并存，仍受有界缓存约束。未验证大网格下缩略图内存峰值的独立指标。
- **验证**：`FileList.layout` / `FilePane.selection` / `FileList.marquee` / `FileList.scroll` /
  `persist.test` / `useFilesWorkspaceStore.test` 6 文件 121 passed；文件工作区全集
  81 文件 880 passed；`npx tsc --noEmit` exit 0。原生 1200×760、DPR 1.25 下三档卡片实测
  104×116 / 144×160 / 208×232，视图菜单四项、表头修改日期降序/升序均可用（详见测试文档 §21.8）。

---

## 12. 待评审补充项（未分配 Feature ID，2026-11-27 Phase 0）

以下能力在代码或专项规范里已经存在/有明确需求，但本台账当前 62 项里没有独立条目（本节写于 2026-11-27，当时为 51 项）。**本节不新增 ID、不改状态**，
只登记缺口，等架构负责人决定「并入既有项」还是「新分配 ID」。与之对应的是
[`docs/files-workspace/00-总览与开发路线图.md`](../files-workspace/00-总览与开发路线图.md) §9。

| 候选能力 | 现有证据 | 建议 |
|---|---|---|
| 新建文件/文件夹 | 目录空白菜单读取本机 Windows 新建项目并交由系统创建，Markdown 保留内置入口。系统入口不可用时保留文件夹、文本及 Markdown 的命名流程 | 归入 `FW-SYS-002`。[Windows 创建设计](../adr/0044-windows-new-menu.md) |
| 列表列配置与列宽持久化 | 专项规范 [`files-workspace-list-columns.md`](../files-workspace-list-columns.md)；`columnWidths.test.ts`、`FileList.headerAlign.test.tsx`；持久化走 `file_workspace_layouts` | 评估新分配 `FW-LIST-001`；补窄窗格、网格模式与跨重启持久化验收 |
| 排序 | `FolderTab` 已有 `sortField/sortAsc`，随布局持久化；台账无独立条目 | 优先并入 `FW-FILTER-001`，不单列 ID |
| 跨应用/外部内容来源矩阵 | `FW-DRAG-002` 覆盖本地路径、网页图片/文件等部分载荷；OLE 物理交互未原生验收 | 不新增 ID，补进 `FW-DRAG-002` 与 `FW-COLLECT-001/002` 的验收场景（资源管理器/浏览器/虚拟文件/混合载荷/手机） |
| 右键完整动作矩阵 | `FW-SYS-001/002` 部分覆盖（打开方式/终端/Windows 属性已实现；B1 文本复制及菜单分组已实现，仍缺整套原生动作验收） | 不新增 ID，补进 `FW-SYS-002` 的菜单动作、禁用态与失败反馈验收 |
| 文件工作区 ↔ 暂存架双向投递 | 已有 `taskdock-fw-deliver` 接收侧与 `shelf_*` 命令 | 并入 `FW-COLLECT-001/002`，补双向链路与失效引用反馈 |

**登记纪律**：上表任一项只有在唯一台账（本文件）正式分配 ID 后，才能出现在路线图 §3 的总表与验收矩阵中；
在此之前，路线图与验收矩阵不得引用这些候选名称作为 Feature ID。

**2026-12-03 补充**：Windows 系统能力（Known Folders、统一卷目录、卷详情、安全属性修改、文件夹大小、
分组与列增强、系统剪贴板导出、网络驱动器、设备安全弹出、可选 Shell 菜单）不属于本节候选——
它们已由 [Windows 集成规范](../files-workspace/windows-integration/README.md) 完成冲突核对，
在本文件 §3.8 正式登记为 10 个 `PLANNED` ID。

## 13. 文件工作区 P0 功能正确性整改（2026-11-28）

- **删除后选择**：右键删除、Delete/Shift+Delete、垃圾桶拖放都只移除逐项报告中明确成功且属于原请求的路径。
  失败、跳过、部分完成、取消、报告不可读或任务状态丢失时保留选择；永久删除与移入回收站语义保持独立。
- **Ctrl+A**：按“整个目录”选择，不再只选当前已加载页。缓存不完整时先加载全部页并显示进度、可取消；
  默认上限 20,000 项 / 64 页，超限明确提示且不改变选择。`C:\`、普通目录、UNC 目录都使用同一 `joinPath` 逻辑。
- **多选大小**：文件与目录分别计数；未知大小文件显示“N 项大小未知”，不冒充 0；目录不递归计入大小，
  底栏保持紧凑并明确说明总大小是否完整。
- **大目录预演**：复制/移动遇到目录时强制使用后端递归预演，单个大目录不能因顶层数量为 1 绕过；
  不完整预演须显式勾选确认；确认前重验源、目标与冲突，预演失败即中止。
- **队列控制**：暂停、继续、取消都有成功/拒绝/结束/异常反馈，重复点击被同步闸门拦截；
  超过 2 条任务可展开查看，任务不会永久不可见。
- **窄窗格检查器**：列表优先保留至少 340px；可用宽度低于 620px 时自动改为“列表在上、检查器底部内嵌”，
  隐藏横向 resizer，用户仍可在宽窗格恢复并排；不使用遮挡浮层。
- **验证口径**：文件工作区前端全集 82 文件 890 passed；`fsops` 67 passed / `file_workspace` 115 passed（Rust lib）；
  原生 Windows 验收因共享工作树已有其他 Agent 的单实例 Dev 进程未执行，明确记为 `ENVIRONMENT BLOCKED`，
  不以 jsdom/浏览器结果替代 Win32 原生证据。

## 14. 文件工作区 UI 精修（2026-11-29）

产品行为仍以 §8 R10 规则和 §13 P0 语义为准；本节只调整界面层级、密度与响应式，不改变搜索、权限、
文件操作、回收站或布局架构。

### 14.1 用户可见变化

| 场景 | 调整后行为 |
|---|---|
| 未选中 | 不显示选中操作条，底部只有目录计数与文件摘要 |
| 单选 + 检查器开启 | 检查器承担打开/预览/定位/复制路径/暂存架/文件信息；操作条只留数量、“更多”、取消选择 |
| 单选 + 检查器关闭 | 操作条直接提供打开、预览、定位、复制路径、暂存架与“更多” |
| 多选 | 操作条提供数量、复制、剪切、删除、批量重命名、暂存架；多窗格主区额外提供“移动到”，跨窗格目标沿用既有 transfer 流程；文件/目录数量、大小与未知项由底部摘要展示 |
| 列表排序 | 只有当前排序列显示升/降箭头；其他列默认只有字段名，悬停才出现淡提示 |
| 网格文档 | Markdown/TXT/JSON/CSV/XML/代码等只显示较小的类型图标，不再占一整块空缩略图 |
| 网格媒体 | 图片/视频保留真实缩略图主体；视频有缩略图时显示播放标识，不新增时长扫描 |
| 网格名称 | 最多两行，中文正常换行、英文优先按词换行，连续字符才断行；悬停 `data-tip` 显示全名 |
| 视图切换 | 工具栏列表/网格分段按钮直接切换；网格密度（小/中/大）与排序在独立菜单中 |
| 检查器空态 | 无选择时显示当前目录名、已加载数、可见文件/目录数、视图模式与加载/空目录/筛选无匹配状态 |
| 检查器文件头 | 文件名独占第一层；类型/扩展名合并，大小/时间第二层；路径第三层省略显示 |
| 状态栏 | 不再和操作条重叠；多选数量只出现一次，文件/目录拆分与大小继续保留；“系统属性”和“文件信息”分名；`<=380px` 隐藏大小/时间等次要元信息，只留条目名/计数与“详细信息”入口 |

### 14.2 交互与状态规则

- 操作条是 pane 的真实布局行，不覆盖最后一行文件；窄窗格横向滚动，低频操作在“更多”菜单。
- 状态栏在 `<=380px` 只保留条目名/计数和“详细信息”，避免大小/时间与名称挤成不可读残片。
- 双击/Enter 打开、方向键焦点、框选、拖拽、右键菜单、快捷键都不因操作条移位而改变。
- 列表点击表头仍按整列切换排序；拖动列宽只调整列宽，不触发排序；排序仍跨刷新和重启保持。
- 网格卡片、列表行统一使用全局 hover/selected/focus/cut/drop 语义色，不建立文件工作区独立色板。
- 检查器宽度继续可拖拽；宽窗格上限为可用宽度 45%，列表至少 340px；低于 620px 改为底部内嵌。
- 搜索框只在普通/宽窗格扩展，窄窗格保持最小可用宽度；地址栏优先占用剩余宽度。
- 单选项在点击、键盘切换、检查器开合或网格列数跨档后保持最近可视；框选过程不触发自动滚动，
  避免拖拽抖动。选择清空（含 Escape/取消选择）时同步退出键盘焦点轮廓。

### 14.3 明确不做

- 不为普通文档生成真实缩略图，不新增时长扫描或目录递归统计。
- 不新增第二套 Store、文件操作服务或视图切换菜单状态；`gridSize/sortField/sortAsc` 仍按标签保存。
- 不恢复遮挡式检查器或绝对定位操作条；不修改搜索匹配规则、权限规则和回收站业务。

## 15. 文件工作区 UI、交互与文件剪贴板专项（2026-11-29，权威口径）

本节是 2026-11-29 专项整改的行为口径；实现以本节为准，§8 R10 与 §13 P0 语义继续有效。
设计事实基于当日真实源码调查（调用链与缺陷证据见架构文档 §2.5）。

### 15.1 双剪贴板互通与粘贴目标（FW-FILE-003/004/005）

- `fwClipboard`（`interactions.ts` 模块级单例）仍是文件工作区内部复制/剪切的唯一事实源；
  禁止合并两套剪贴板、禁止新增第二个全局 Store、禁止让内部复制写系统剪贴板。
- 系统文件剪贴板只在**用户主动粘贴**时读取（Ctrl+V、右键粘贴），经新命令
  `clipboard_read_files_for_paste` 返回 `{ sequence, files }`；复制/剪切时刻经
  `clipboard_sequence_now` 只取序列号元数据，不读内容。
- 来源决策：内部非空且系统序列号未变 → 内部；系统序列号已变且当前为 CF_HDROP → 系统
  （复制语义）；系统非文件载荷 → 回落内部；内部为空且无系统文件 → 不拦截默认行为。
- 粘贴目标：空白右键=当前目录；文件夹右键「粘贴到此文件夹」=该文件夹完整路径；
  Ctrl+V=恰好选中一个文件夹时该文件夹，否则当前标签目录；不从未知多选推测目标。
- 全部来源收敛到 `requestTransfer/applyFileDrop/filterTransferablePaths/detectTransferConflicts/
  needsRecursivePreview/fsCopyJobStart/fsMoveJobStart/finishFileJob` 统一执行；
  冲突预检、同名处理、递归预演、进度、取消、部分失败、目录刷新、剪切成功清理、失败保留全部保留。

### 15.2 工具栏去重与垃圾桶（P1）

- 宽窗格：列表/网格分段切换 + 网格密度菜单 + 排序菜单；**不显示**综合视图设置菜单。
- 窄窗格（≤620px 断点，与 §11.4 收纳阈值一致）：保留分段切换，密度/排序等低频入口
  收进一个综合设置菜单；同一功能不得同时存在两套常驻入口。
- 根因与修法：`.fw-narrow-view-trigger`（`display:none`）与 `.fw-icon-btn`（`inline-flex`）
  同特异性且后者靠后覆盖；用更高特异性（`.fw-icon-btn.fw-narrow-view-trigger`）收敛，
  窄窗媒体查询恢复显示；层叠结果必须用真实浏览器 `getComputedStyle` 验证，
  不以 CSS 规则文本断言代替。
- 垃圾桶拖放目标重设计：外层约 44–48px、图标 20–24px、独立视觉容器（不与普通图标按钮同权重），
  位置靠近「文件/回收站」导航；armed（拖拽开始）强调、文件悬停进一步突出、离开恢复。
  点击导航职责归还「文件/回收站」Tabs，垃圾桶组件专注拖放删除；右键删除与键盘删除不变。
- 删除链路不变：`recycleDroppedFiles() → fsDeleteJobStart(paths, false, …)` 进回收站，
  拖拽取消不删除，部分失败保留失败项并如实反馈。

### 15.3 滚动连续性（FW-WORKSPACE-002）

- 滚动锚点以**文件条目**为核心，不以视图模式为核心：列表↔网格、网格小/中/大切换后
  同一文件保持在相近视口位置；偏移按新视图行高归一化（列表吸顶表头与网格无表头的
  偏移定义统一为「锚点行顶到视口顶、不含表头」）。
- 锚点定位不再假设名称有序：以「名称→索引」映射（O(1)）替代二分查找；锚点文件被删除/
  过滤时按**当前排序**取最近邻（保留候选索引钳制）；窗格宽度导致网格列数变化、检查器
  开合、窗口尺寸变化不无故跳文件。
- `restoredRef` 重置条件覆盖：会话键变化、viewMode/gridSize 变化、目录签名（entries 代际）变化；
  不得只在首挂载恢复一次。
- 持久化 `PersistedScrollAnchor` 字段不变（`viewMode` 保留只写不比对），版本仍为 1，旧数据可恢复。

### 15.4 网格卡片视觉体系（P1）

- `GRID_METRICS` 仍是唯一几何事实源：卡片宽高、缩略图、行高、间距、字号只在这里改；
  改动必须同步虚拟滚动总高、框选/拖拽命中、锚点换算，不允许视觉与交互几何不一致。
- 普通文档：紧凑类型图标（不占满缩略图区），卡片有明确边界与轻微层次底色，文件名最多两行，
  长名不影响相邻卡片。
- 文件夹：与普通文件明显区分——文件夹图形主体更突出、固定较大视觉区域、适度强调色背景；
  不是给普通文件图标换色。
- 图片/视频：真实缩略图为主体并保留较大展示面积；视频保留播放标识，不新增时长扫描。
- 音频：类型图标 + 独立类别视觉。
- 卡片六态统一：默认（边界清晰、低层次底）/ Hover / Selected / Keyboard Focus / Cut（降透明度，
  沿用 `is-cut` 语义）/ Drop Target（强调色描边）。不使用重阴影、过度装饰或大面积彩色底；
  亮暗主题都过；颜色一律语义 Token，不新增文件工作区独立色板。

### 15.5 列表底部留白与状态栏（P1）

- 列表/网格内容末尾在**虚拟化内容高度**中加入约 12–16px 结束留白
  （`rows * rowH + BOTTOM_PAD`），不用滚动容器 CSS padding 假装，避免虚拟化计算失真；
  不改变文件行高、不覆盖最后一行、footer 保持固定在窗格底部的真实布局行。
- 状态栏继续紧凑但可读：footer 文本截断、长文件名摘要、多选摘要、检查器开启、极窄窗格
  （`<=380px` 已有降级）与选中操作条出现时的高度变化都要过。

### 15.6 空态与一致性（P2）

- 空目录提供「新建文件夹/粘贴/刷新」等常用操作，不再是孤立一句话；搜索无结果提供
  「清空搜索」；筛选无结果提供「清除筛选」；加载中/加载失败/加载更多失败沿用既有状态域并补操作。
- 列表与网格行为一致：双击打开、右键菜单、单选/多选/框选、拖拽目标、剪切视觉、
  文件夹打开、预览/检查器，两套视图同一语义。
- 窗口验收按 [响应式规范 §7](../ui-responsive-layout.md#7-验证方式)；内容区另查窗格 320/400/527/620/900/1200/1440 七档 + 检查器开合 +
  单/双窗格；不得出现按钮重叠、路径栏零宽、footer 溢出、网格横向滚动、垃圾桶溢出。

## 16. 专项修复产品口径（2026-12-01）

> 缺陷、根因与证据见
> [`docs/files-workspace/remediation-2026-12-01/README.md`](../files-workspace/remediation-2026-12-01/README.md)。

### 16.1 空态与分页

- 分页入口独立于结果列表：`hasMore=true` 时，即使当前可见结果为 0，也必须提供
  「继续加载」；搜索无结果、筛选无结果、真实空目录、加载中、加载失败是五种状态，
  不得合并成一句话。
- 「已加载部分没有匹配」与「完整目录确实没有匹配」必须区分；前者在完整扫描期间
  显示进度与取消入口。

### 16.2 搜索完整性

- 窗格搜索覆盖**完整目录**，不只过滤已加载分页；完整扫描未完成、达到结果上限或
  存在读取失败目录时，必须显示「结果不完整」，不得静默截断。
- 搜索中切换目录、刷新目录或清空搜索：旧结果立即失效；清空后恢复原始列表。
- 工作区级搜索（`WorkspaceSearchDialog`）与窗格搜索共用同一遍历实现，不新增引擎。

### 16.3 大目录

- 普通目录连续加载上限 100,000 条：达到后停止自动加载、保留已加载内容、明确提示，
  并提供完整搜索入口；Ctrl+A 的 20,000 条上限与此独立。
- 缩略图随文件版本（mtime + size）更新；外部覆盖图片后刷新即可看到新图，
  队列满载时卡片回落类型图标而不是永久等待。

### 16.4 任务与结果

- 同一个文件任务在后端任务条中只出现一次；已由后端 `JobRegistry` 管理的操作
  不再写入前端本地队列。
- 删除类入口（右键、键盘、垃圾桶、重复文件）使用同一结果判定与文案语义。

