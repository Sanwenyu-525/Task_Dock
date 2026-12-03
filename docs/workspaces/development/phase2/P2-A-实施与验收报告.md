# D1 第二阶段 P2-A 实施与验收报告

日期：2026-12-02

分支 / 最终 HEAD：`main` / `ca7c1ea`（任务开始时 `a7bb667`，实施期间其他任务推进到 `ca7c1ea`）

结论：**P2-A1～P2-A7 功能实现完成，原生 UI 七页走查完成；自动化门禁为 CONDITIONAL PASS。**
前端 D1、导航和交接组件测试通过；后端 Rust 单测已编写但未取得执行结果，当前共享工作树的全量 Rust 编译被其他任务错误阻断。本文不把未执行的后端用例记为通过。

---

## 1. 需求理解与本轮实际范围

本轮只做 P2-A：

1. 统一 D1 项目任务来源，覆盖 `task_plan_links`、`workspace_task_links`、`dws_task_links`，同一 `taskId` 只出现一次，保留来源和 active plan 阶段归属。
2. Overview 复用 `project_hub_get_project` / `ProjectHubSnapshot`，不在 D1 重建计划 DTO 或进度算法。
3. 完整工作项编辑：创建、更新、revision、父项、级联删除提示、`metadataJson` 未知字段保留。
4. Agent 页复用 DevWorkbench 的交接/验收组件，显式传入任务上下文，支持分页/懒加载和未保存草稿保护。
5. 风险按 code 输出明确 severity，禁止 `warn/info` 直接等同 high/low。
6. 七页面 UI 收口；Settings 中附加仓库/Worktree 明确标记 P2-B，不造假入口。
7. 统一 loading / ready-empty / ready-data / error / stale / partial / archived / path missing / git unavailable 状态，项目切换旧响应不得覆盖新项目。

**未做**：Git 写操作、构建执行器、任意 shell、第二套 CI、`development_items` 表、第二套 UI 系统。

---

## 2. 源码调查结论与真实调用链

实施前按合同核对当前源码、未提交改动和接口。与本任务直接相关的调用链如下：

- 概览：`ProjectWorkspacePanel` → development `OverviewPanel` → `projectHubGetProject(projectId)` → `ProjectHubSnapshot`；D1 自身的风险、构建、交接仍走 `dwsGitRiskProbe`、`dwsBuildTrace`、`dwsTaskHandoff`，各自独立 loading/error。
- 任务来源：`dwsDevelopmentSummary` → `dws_development_summary_impl` → `task_refs` 合并三类 link → 按 `tasks` 表取任务本体 → `DwsTaskRef { linkOrigin, linkOrigins, planPhaseId, planPhaseCurrent }`。
- 任务关联页：`ProjectWorkspacePanel` 读取 `summary.tasks` → `ProjectTaskLinksPanel` 统一表；同一 taskId 一行，来源合并为 `plan + workspace_link + manual` 标签。
- 工作项保存：`ItemsPanel` → `useWorkspaceProjectContext.saveItem/updateItem` → 既有 `workspace_item_save`；更新必须带 `expectedRevision`，父项必须属于当前项目，成功刷新事项，失败保留草稿。
- Agent 接续：`AgentsPanel` → `dwsTaskHandoff` 懒加载所选任务 → `DevHandoffSection` / `DevAcceptanceSection`；交接保存仍走 `dev_handoff_save` 追加版本，验收仍走 `dev_acceptance_record_create` 追加记录。
- 归档：`workspace_projects.status` 决定只读；UI 禁用入口，后端原有写校验仍是最终门禁。

调查时确认 `src-tauri/src/commands/development_workspace.rs` 正被其他 Agent 拆分为 `development_workspace/` 目录（工作树中旧单文件减少约 3577 行）。本任务只在拆分模块内增量实现，**没有整文件覆盖、回滚或删除该重构**；旧单文件的大幅 diff 不计入本任务改动。

---

## 3. 修改文件清单（逐文件说明）

### 3.1 后端 D1

| 文件 | 原因 |
| --- | --- |
| `src-tauri/src/commands/development_workspace/types.rs` | `DwsTaskRef` 增加 `linkOrigins` / `planPhaseId` / `planPhaseCurrent`；`DwsRiskFlag` 增加 `severity`，统一由 `DwsRiskFlag::new` 按 code 生成。 |
| `src-tauri/src/commands/development_workspace/links.rs` | 三类任务来源合并去重；保留来源顺序；当前/旧计划阶段校验；任务缺失弱引用返回 `status="missing"`；项目作用域校验。 |
| `src-tauri/src/commands/development_workspace/risk.rs` | 风险 code → severity 稳定映射；数据不可用归 `unknown`，不冒充工程高危。 |
| `src-tauri/src/commands/development_workspace/tests/part_04.rs` | 新增两个回归：三来源去重/阶段归属/失效任务/作用域；14 个风险码 severity 映射。 |
| `src-tauri/src/commands/development_workspace/tests/mod.rs` | 引入 `part_04`。 |

### 3.2 前端 D1 与共享工作空间

| 文件 | 原因 |
| --- | --- |
| `src/workbench/creative/development/types.ts` | 前端任务来源、计划阶段、风险 severity 契约。 |
| `src/workbench/creative/development/OverviewPanel.tsx` | 接入 Project Hub 快照；无 active plan 空态；计划/风险/构建/交接独立错误；迟到响应按代际和 projectId 双重校验；风险按 severity 统计。 |
| `src/workbench/creative/development/ItemsPanel.tsx` | 工作项编辑表单、树形父子关系、子项入口、删除父项前级联数量确认、revision 冲突保留草稿并提示重新加载。 |
| `src/workbench/creative/development/AgentsPanel.tsx` | 任务分页读取（首批 20，按批加载）、来源 chip、交接详情懒加载、A4 交接/验收嵌入、归档只读提示；导入正确的 `devWorkbenchPanel.css`。 |
| `src/workbench/creative/development/GitRiskPanel.tsx` | severity 分档、筛选、颜色和统计；不再用 `level` 代替严重程度。 |
| `src/workbench/creative/development/pageProps.ts` | 向 Items 注入 `saveItem/updateItem/actionError` 等显式入参。 |
| `src/workbench/ProjectWorkspacePanel.tsx` | 增量接入 D1 links 三来源、保存/更新 wrapper、A4/A6 props、归档写入门禁；保留其他 Agent 的既有修改。 |
| `src/workbench/ProjectTaskLinksPanel.tsx` | 新增可选 `sourceTasks/sourceStatus/sourceError`；统一任务表、来源计数、计划阶段“当前/历史”、缺失任务状态；同一 taskId 只渲染一行。 |
| `src/workbench/ProjectTaskLinksPanel.css` | 三来源表栅格、来源 chip、900/700 容器宽度降级；新增间距改用 `var(--space-1)`。 |
| `src/workbench/ProjectSettingsPanel.tsx` | 增加 P2-B 附加仓库说明，添加仓库/管理 Worktree 保持禁用；不造假入口。 |
| `src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 补 `projectHubGetProject` 桥接 mock，避免 A2 新读取造成未处理 rejection。 |
| `src/workspace/useWorkspaceProjectContext.ts` | 增量补统一 `saveItem/updateItem`、revision、parentId、metadata 保留；写操作继续走 `runWrite`。 |
| `src/components/devwork/DevHandoffSection.tsx` | 显式 `taskId/projectId/devProjectId` 上下文；省略时保持 DevWorkbench 全局行为；D1 传 `projectId=null` 时不回退全局项目；`devProjectId` 仍可独立预填项目背景；任务切换按 taskId 缓存未保存草稿。 |
| `src/components/devwork/DevAcceptanceSection.tsx` | 显式 `taskId` 上下文；省略时保持原行为；D1 不读取全局当前任务。 |
| `src/components/roadmap/projectHubDomainFixtures.ts` | 夹具补新契约字段。 |
| `src/workbench/creative/development/development.test.tsx` | 风险 fixtures 补 severity。 |
| `src/components/devwork/DevHandoffSection.test.tsx` | 新增 D1 场景回归：`projectId=null` + 显式 `devProjectId` 仍预填项目背景。 |

### 3.3 文档与证据

- `docs/workspaces/development/phase2/`：6 份 Phase2 基线文档副本（未跟踪）。
- `docs/workspaces/development/phase2/evidence/2026-12-02/curated/`：23 张最终截图 + `SHA256SUMS.txt`。
- `docs/workspaces/development/phase2/evidence/2026-12-02/logs/`：本轮测试/检查日志 + `SHA256SUMS.txt`。
- 本报告：`docs/workspaces/development/phase2/P2-A-实施与验收报告.md`。

---

## 4. 数据模型 / API 变化

### 4.1 Rust DTO（增量，camelCase）

`DwsTaskRef` 新增：

- `linkOrigin: String`：兼容字段，首个来源，保持 `plan` / `workspace_link` / `manual`。
- `linkOrigins: Vec<String>`：全部来源，按 `plan → workspace_link → manual` 排序。
- `planPhaseId: Option<String>`：`task_plan_links.phase_id` 的首个非空值，不伪造。
- `planPhaseCurrent: bool`：阶段是否属于当前 active plan；旧计划阶段保留可见但为 `false`。

`DwsRiskFlag` 新增：

- `severity: String`：`blocker` / `high` / `medium` / `low` / `info` / `unknown`，由 code 映射。
- `level` 保留，兼容旧 UI；新 UI 优先读 `severity`。

### 4.2 前端契约

- `ProjectTaskLinksPanel` 新增可选 `sourceTasks`、`sourceStatus`、`sourceError`；不传时保持原有“已关联/可关联任务”视图。
- `useWorkspaceProjectContext` 新增 `saveItem`、`updateItem`；`addItem` 增加 `parentId`。
- `DevHandoffSection` / `DevAcceptanceSection` 新增显式上下文 props；不传时行为不变。

### 4.3 数据库

**无新增表、无 schema 迁移。** 继续使用 `tasks`、`task_plan_links`、`workspace_task_links`、`dws_task_links`、`workspace_items`、`workspace_projects` 及既有 Project Hub 表。`development_items` 未创建。

---

## 5. 兼容性与迁移说明

- `DwsTaskRef.linkOrigin` 与 `DwsRiskFlag.level` 保留，旧调用方不需要一次性迁移。
- 新字段为 serde 增量字段；旧前端忽略不会破坏读取。
- 旧计划阶段不映射成新计划阶段：只有 active plan 的 phase 才标记 `planPhaseCurrent=true`。
- 弱引用任务删除后保留 `taskId` 和 `status="missing"`，不伪造标题或状态。
- `DevWorkbench` 原入口不传显式上下文时，继续从 `useSettingsStore` 读取全局当前任务/项目；D1 传 `projectId=null`，刻意阻止回退到全局项目。
- `metadataJson` 更新未传新值时沿用原值，保留未知字段；未新增任何工作空间专属语义。
- 归档写操作仍由后端拒绝；前端只做入口禁用和只读说明。
- P2-B 的附加仓库/Worktree 仅展示规划说明，未接写入；不改变现有 Git 只读探测。

---

## 6. 实际测试命令、退出码与结果

### 6.1 前端

| 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- |
| `npx vitest run src/workbench/creative/development/development.test.tsx` | 0 | 1 file，**41/41 passed**（2026-12-02 13:34:23，34.13s） | `logs/phase2-d1-vitest-final2.log` |
| `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 0 | 1 file，**77/77 passed**（13:27:43，39.54s） | `logs/phase2-project-workspace-nav-final.log` |
| `npx vitest run src/components/devwork/DevHandoffSection.test.tsx` | 0 | 1 file，**28/28 passed**（13:33:29，28.67s） | `logs/phase2-devhandoff-final.log` |
| `npm run typecheck` | 2 | **27 errors**，集中在 `PublishOverviewPanel.test.tsx` 16、`ReviewPanel.test.tsx` 5、`SettingsGraphPanel.*` 4、`NavIcons.test.tsx` 1、`PublishOverviewPanel.tsx` 1；**D1 / ProjectWorkspace / DevWork 相关文件 0 条** | `logs/phase2-typecheck-final2.log` |

类型检查整体未通过，原因是其他任务在实施期间持续写入 novel 相关文件；不能记为全量通过，也不能把 0 条本任务错误说成命令成功。

### 6.2 Rust

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| 工作树 `cargo test commands::development_workspace::tests::part_04 --lib` | 101 | **未进入 D1 用例**；`src/file_workspace/recycle.rs`、`move_ops.rs` 等其他任务代码导致 **289 个编译错误**，错误清单无 D1 模块。 |
| 隔离 clone（HEAD `ed7affe`）复制 D1 拆分文件后编译 `part_04` | 101 | 依赖编译完成，`task-dock (lib test)` 的 rustc 在链接阶段 **`memory allocation ... failed` / `STATUS_STACK_BUFFER_OVERRUN`**；未执行到测试。当时系统仅约 0.9 GB 可用物理内存，且另有其他 Agent 的 rustc 进程。 |
| 隔离 target 重试 | 未执行 | 共享工作区清理已移除 `tmp/phase2-backend-target` 缓存；重新编译会从依赖开始且继续与其他人争抢内存，已停止，未伪造结果。 |

因此：
- `part_04.rs` 的 2 个用例和 14 个 severity 映射**代码已写、未取得运行结果**。
- `commands::project_workspace`、`project_hub` 后端测试**未执行**，原因同上：当前工作树全量 Rust 编译被其他任务阻断。
- 后端实现已由原生应用真实调用验证（概览、任务关联、Git 风险、构建、Agent 交接/验收界面），但这不能替代 Rust 单测结论。

### 6.3 架构 / 样式 / 文档

| 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- |
| `npm run arch:boundary` | 0 | `features` 文件 0、违规 0 | `logs/phase2-arch-boundary-final.log` |
| `npm run arch:dupes` | 0 | `src-tauri/components vs src/components`、`src-tauri/boot vs src/boot` 均为“已跟踪，需人工比对”；只读，不删除 | `logs/phase2-arch-dupes-final.log` |
| `npm run styles:guard`（默认） | 0 | 仅检查暂存区，提示“没有待检查的样式改动”；**未覆盖工作树 CSS** | `logs/phase2-styles-guard.log` |
| `styles:guard:all` | 崩溃 | 退出码 `-529697949`，无输出 | 未作为通过证据 |
| 指定本任务 CSS 文件检查 | 0 | “未新增字面值，通过”；`ProjectTaskLinksPanel.css`、`d1.css` | `logs/phase2-styles-guard-targeted.log` |
| `npm run docs:check` | 0 | 报告模式；**22 个 [error]**，均为既有 `DATABASE_ARCHITECTURE` 备份事实、component-library 断链等；**Phase2 文档命中 0** | `logs/phase2-docs-check-final.log` |
| `npm run docs:check:strict` | 1 | 同一批 22 个既有错误，非 Phase2 引入 | `logs/phase2-docs-check-strict.log` |

样式门禁存在明确口径缺口：默认命令只审计暂存区，`styles:guard:all` 当前崩溃；本任务只能以指定文件检查证明新增 CSS 未引入字面值，不能声称全仓样式门禁通过。

---

## 7. 原生 UI 验收与尺寸矩阵

验收方式：隔离数据目录 `TASK_DOCK_DATA_DIR` 启动 12:13 构建的 `target\debug\task-dock.exe`，前端来自当前 Vite dev server；主数据为 `tmp\phase2-native-main\data\task-dock.db` 的只读副本，归档变体为 `tmp\phase2-native-archived\data\task-dock.db`（`ws_seed_dev.status='archived'`）。通过 Windows UIAutomation + `PrintWindow` 截取原生窗口，不使用纯浏览器仿真替代。

### 7.1 页面与状态证据

| 证据 | 页面/状态 | 关键事实 |
| --- | --- | --- |
| `curated/01-overview-1280x720-light.png` | 概览，1280×720，亮色 | 指标、风险、计划快照、最近事项同屏 |
| `curated/02-overview-1440x900-light.png` | 概览，1440×900，亮色 | 四指标单行，右侧信息完整 |
| `curated/03-overview-1920x1080-light.png` | 概览，1920×1080，亮色 | 完整卡片，无页面级横向溢出 |
| `curated/04-overview-980x900-single-column-light.png` | 概览，980×900，亮色 | 窄窗单列 |
| `curated/05-overview-980x900-single-column-dark.png` | 概览，980×900，深色 | 窄窗单列、深色 |
| `curated/06-overview-1920x1080-dark.png` | 概览，1920×1080，深色 | 深色完整布局 |
| `curated/07-agents-a4-handoff-acceptance.png` | Agent 接续 | 选中任务下方 7/5 栅格交接 + 验收；验收摘要必填，摘要为空时四个结论按钮禁用 |
| `curated/08-links-unified-task-sources.png` | 任务关联 | 统一来源总数 2（计划 0、工作空间 2、D1 证据 1）；同一 taskId 只一行 |
| `curated/09-items-edit.png` | 开发事项 | 工作项编辑表单：标题、阶段、状态、保存/取消 |
| `curated/10-settings-p2b-note.png` | 设置 | P2-B 附加仓库说明；添加仓库/管理 Worktree 按钮禁用 |
| `curated/11-overview-data-risk.png` | 概览数据态 | 3 个开发事项、1 进行中、0 完成、2 关联任务；风险 2 项（阻断 0、待处理 1）；仓库 50 项改动 |
| `curated/12-agents-overview.png` | Agent 接续初始态 | 运行中 Agent 0、待处理交接 0、人工验收 2；交接包清单可见 |
| `curated/13-items-archived-readonly-dark.png` | 归档项目事项页，深色 | “项目已归档：事项只读，状态切换、删除与新建入口保持禁用”；新建/添加入口禁用 |
| `curated/14-overview-archived-dark.png` | 归档项目概览，深色 | 顶部只读横幅；仍可读数据 |
| `curated/15-git-risk-severity.png` | 仓库与风险 | 高风险 0、中风险 1、提示 1；风险详情显示 `task_path_overlap` 与 `dirty_tree`，severity 不由 level 冒充 |
| `curated/16-builds-verification.png` | 构建与验收 | 构建次数 5、成功率 20%、检查通过率 80%、最新验收“无记录”；构建流水线与历史可见；重新构建按钮带不可用提示 |
| `curated/17-immersive-overview.png` | Immersive 概览 | 与 Global 共用同一 D1 组件；左栏为开发工作空间导航 |
| `curated/18-immersive-items.png` | Immersive 开发事项 | 同一数据/状态源 |
| `curated/19-immersive-git-risk.png` | Immersive 仓库与风险 | 同一 severity 分档 |
| `curated/20-immersive-agents.png` | Immersive Agent 接续 | 同一交接/验收组件 |
| `curated/21-immersive-builds.png` | Immersive 构建与验收 | 同一构建台账 |
| `curated/22-immersive-links.png` | Immersive 任务关联 | 三来源表、计数与状态一致 |
| `curated/23-immersive-settings.png` | Immersive 设置 | 同一项目设置、能力声明 |

### 7.2 尺寸与主题矩阵

| 场景 | 1280×720 | 1440×900 | 1920×1080 | 窄窗 980×900 | 深色 |
| --- | --- | --- | --- | --- | --- |
| 概览 | ✅ | ✅ | ✅ | ✅ 单列 | ✅ 980 / 1920 |
| Agent 接续 | ✅ | — | — | — | — |
| 任务关联 | ✅ | — | — | — | — |
| 开发事项编辑 | ✅ | — | — | — | — |
| 设置/P2-B | ✅ | — | — | — | — |
| 归档概览/事项 | — | — | — | — | ✅ 1280 / 980 |
| 仓库与风险 | ✅ | — | — | — | — |
| 构建与验收 | ✅ | — | — | — | — |
| Immersive 七页 | ✅ 1280×900 | — | — | — | — |

当前系统 DPI：`GetDpiForSystem()=96`（100%）。**125% DPI 未验证**，不声明通过。

### 7.3 原生走查发现

- 概览无 active plan 时显示 Project Hub 空计划态，不用开发事项/关联任务推算计划阶段。
- Agent 页出现真实错误态“关联规划功能查询失败：feature detail query failed”；这是既有规划查询真实失败，交接/验收表单本身仍渲染。未把该错误隐藏成成功。
- 任务关联页统一来源总数 2，明细显示“工作空间 + D1 证据”，同一 taskId 只一行；计划来源为 0，未伪造。
- 归档项目概览和事项页均显示只读提示，事项新建/添加入口禁用，数据仍可读取。
- Git 页风险明细与统计一致；构建页成功率、检查通过率来自台账，最新验收为“无记录”时不伪造通过。
- Immersive 与 Global 共用同一组件和状态源；切换导航后页面数据未重置为第二套 DTO。

---

## 8. 已实现 / 已测试 / 已验证 / 未验证

| 项 | 已实现 | 已测试（自动化） | 已验证（原生） | 未验证 / 边界 |
| --- | --- | --- | --- | --- |
| A1 任务来源统一 | 三来源、去重、来源标签、旧/当前阶段、缺失任务 | `part_04` 已写；**未执行**；前端 41/41 导航 77/77 覆盖读取链路 | 任务关联页 2 项、来源计数与同一 taskId 一行 | 后端单测执行结果；大量任务分页边界 |
| A2 Project Hub 快照 | 直接读取快照；无 active plan 空态；独立错误；迟到响应保护 | 无新增专项自动化 | 概览空计划态、快照读取、真实数据统计 | 有 active plan 且 phases/tasks/features/deliverables/events/risks 非空的原生状态未构造 |
| A3 完整工作项编辑 | 创建/更新、revision、父项、级联提示、metadata 保留 | 无专项自动化；类型检查本任务 0 错误 | 事项详情编辑表单、树形/子项入口 | revision 冲突、保存成功刷新、删除级联真实写入未做原生点击验证 |
| A4 Agent 接续复用 | 显式上下文、分页、懒加载、交接/验收嵌入、草稿缓存、归档只读 | `DevHandoffSection` 28/28；D1 41/41 | 交接/验收表单、摘要必填禁用、归档只读、真实错误态 | 真实保存交接版本、验收追加、任务切换草稿恢复的端到端原生操作未执行 |
| A5 风险 severity | 14 个 code 映射、前端分档/筛选/统计 | `part_04` 已写；**未执行** | Git 页 0 阻断、1 中、1 提示，明细一致 | 后端单测执行结果；`unknown` 状态原生造数 |
| A6 七页 UI 收口 | Overview/Items/Agents/Links/Git/Builds/Settings；P2-B 禁用入口 | D1 41/41、导航 77/77、交接 28/28 | Global 七页 + Immersive 七页；亮/暗；1280/1440/1920/980 | Long title/path 极值、超多任务滚动、右侧详情关闭、125% DPI |
| A7 统一状态 | loading/empty/data/error/archived/path/git 状态与项目切换保护 | 部分由 41/41、77/77 覆盖 | 空计划、错误、归档、无数据/无验收记录 | stale、partial/truncated、revision 冲突、归档恢复写入口、项目切换迟到响应未逐项原生验证 |

---

## 9. 剩余风险与未完成项

1. **后端 Rust 单测未取得结果**：当前共享工作树 289 个编译错误来自其他任务；隔离 clone 的 rustc 在内存压力下 OOM。`part_04`、`project_workspace`、`project_hub` 的自动化结论缺失。
2. **全量 typecheck 未通过**：最终 27 个错误全部在其他任务文件（novel / NavIcons），本任务相关 0；命令整体仍应视为失败。
3. **样式门禁不全**：默认 `styles:guard` 只看暂存区，`styles:guard:all` 崩溃；仅指定 CSS 文件检查通过。
4. **文档检查有既有错误**：22 个既有错误，Phase2 文档 0 命中；不能声称全仓文档门禁全绿。
5. **A2 有 active plan 的完整数据态未构造**：只验证空计划态、快照读取和真实数据统计。
6. **A3/A4 写操作缺少端到端原生点击证据**：编辑表单、必填禁用、归档只读已验证；实际保存、revision 冲突、交接版本追加、验收记录追加未逐项执行，避免在共享用户数据上写入。
7. **A7 边界状态未逐项验证**：stale、partial/truncated、归档恢复、项目切换旧响应、右侧详情关闭、长标题/长路径极值。
8. **125% DPI 未验证**：当前系统 96 DPI。
9. **Git 未提交**：HEAD `ca7c1ea`，工作树仍含其他任务/Agent 大量未提交修改与未跟踪文件；本报告不声称已提交。
10. **共享文件归属**：`development_workspace.rs` 拆分、`ProjectWorkspacePanel.tsx`、`useWorkspaceProjectContext.ts` 等仍有其他 Agent 修改；本任务做增量编辑，未做正式双方 diff 会签。

---

## 10. 下一阶段 P2-B / P2-C 建议

### P2-B

1. 先补 `part_04`、`project_workspace`、`project_hub` 的 Rust 单测执行环境，再允许进入 P2-B 写操作。
2. 附加仓库继续复用 `dws_task_links.dev_project_id`，先定幂等、删除和项目隔离语义，再补 UI；不新建重复仓库表。
3. Git 只读扩展（log/diff/upstream/worktree/branch）先做参数数组、超时、输出上限、路径越界保护；禁止 reset/stash/clean/checkout/merge/rebase/push。
4. Worktree 管理若接入，必须先解决共享工作树归属和并发写入，不得自动清理他人未跟踪文件。

### P2-C

1. 继续只读解析 `tmp/integration` 台账，保留大小/数量/预算/路径限制和 exitCode 冲突识别。
2. 不执行构建、不伪造覆盖率或测试通过数量。
3. 交付物继续复用 Project Hub；环境命令执行另立安全方案，不把任意 shell 放进设置页。
4. 为 A2 构造 active plan 非空、多阶段、多任务/交付物/事件的真实只读数据，补齐原生状态矩阵。

---

## 附录：证据路径

- 截图：`docs/workspaces/development/phase2/evidence/2026-12-02/curated/`
- 日志：`docs/workspaces/development/phase2/evidence/2026-12-02/logs/`
- 截图 SHA256：`curated/SHA256SUMS.txt`
- 日志 SHA256：`logs/SHA256SUMS.txt`
- 原始截图与中间截图：`docs/workspaces/development/phase2/evidence/2026-12-02/`
- 主验收数据副本：`tmp/phase2-native-main/data/task-dock.db`
- 归档验收数据副本：`tmp/phase2-native-archived/data/task-dock.db`
