# Task Dock 开发工作空间（D1）文档包

| 字段 | 值 |
|---|---|
| 文档状态 | Active（D1 九模块与研发生命周期） |
| 文档类型 | Workspace Domain Documentation |
| 责任模块 | Development Workspace（D1） |
| 最后更新 | 2026-12-19 |
| 最后源码核对 | 2026-12-19（12-14～12-16 研发链路断点与能力需求来源已合入；12-19 概览 Git 错误态修复） |
| 核对基准 | 2026-12-19 共享工作树 `main@b71277d`；开发空间自有目录无未提交改动；九模块历史基线 `main@0e83188` |
| 关联决策 | ADR-0013（沉浸式专业工作空间模式）、ADR-0027（公共项目管理模块） |

## 1. 文档目的

开发工作空间（Development Workspace / D1）是五类专业项目工作空间之一。从「研发管理 → 工作项」录入和分诊需求、查看方案与任务、跟进缺陷。在研发管理的「质量与验收」和「版本与发布」页登记结论与版本。仓库风险、Agent 接续、构建与交付物仍从原有模块进入。

本目录不替代统一项目工作空间、沉浸模式，也不替代旧的开发工作台（DevWorkbench）。

## 2. 必须区分的三个概念

| 概念 | 主要职责 | 权威文档 |
|---|---|---|
| 开发工作空间（D1） | 一个开发项目的九个导航模块和项目级数据组织；其中项目管理和可视化是五类 Profile 共用的公共模块 | 本目录 |
| 开发工作台（DevWorkbench） | 开发现场、交接包、人工验收等可跨项目复用的效率能力 | [`docs/developer-efficiency/`](../../developer-efficiency/) |
| 统一项目工作空间 | 五种 Profile 共用的项目身份、事项、任务关联和生命周期 | [`docs/WORKSPACE_PROJECTS.md`](../../WORKSPACE_PROJECTS.md) |

不要把 `dev_projects`、`workspace_projects` 和 DevWorkbench 混成同一个实体。

## 3. 文档地图

第三轮实际实现与未验证项见 [重复任务与统一详情验收记录](evidence/lifecycle-round3-20261208/README.md)；此前只读来源与验证边界见 [生命周期专项复核](evidence/LIFECYCLE-FOLLOWUP-20261207.md)。

| 文件 | 用途 | 当前状态 |
|---|---|---|
| [`DOMAIN.md`](DOMAIN.md) | 领域定位、九个导航模块职责、公共/D1 专业边界、实体与能力边界 | Current |
| [九模块界面复核](evidence/UI-POLISH-20261212.md) | 导航、弹窗、筛选、同名对象、窄窗和工程证据展示的回归范围 | 2026-12-12 |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | 当前调用链、双导航呈现、状态所有权、项目切换隔离、数据流和架构红线 | Current |
| [`ACCEPTANCE.md`](ACCEPTANCE.md) | 九模块验收矩阵、项目切换隔离专项矩阵、测试覆盖和证据要求 | Current |
| [长期研发需求管理与交付闭环](long-term-delivery/README.md) | 原始设计与阶段记录；当前关系、验收和版本交付见本目录架构与验收记录 | 方案与历史证据 |
| [需求录入前查重与重复确认](evidence/INTAKE-P1-01-20261208.md) | 第四轮 P1-01 的创建契约、边界和独立验收 | 专项记录 |
| [需求与 Bug 分诊](evidence/TRIAGE-P1-02-20261208.md) | 第四轮 P1-02 的队列、人工采纳与审计 | 专项记录 |
| [从已采纳需求规划功能](evidence/FEATURE-PLANNING-P1-03-20261209.md) | 第四轮 P1-03 的规划入口、来源关系与验收 | 专项记录 |
| [从规划功能开始设计](evidence/FEATURE-DESIGN-P1-04-20261209.md) | 第四轮 P1-04 的功能设计资料、画布编辑与验收 | 专项记录 |
| [从功能拆分研发任务](evidence/FEATURE-TASK-P1-05-20261212.md) | 第四轮 P1-05 的任务创建、归属、双向追溯与验收 | 专项记录 |
| [研发任务领取与 Agent 执行接续](evidence/TASK-EXECUTION-P1-06-20261212.md) | 第四轮 P1-06 的指派、领取、进展报告与取消重派 | 专项记录 |
| [任务与工作报告核对 Git 变更](evidence/GIT-REVIEW-P1-07-20261212.md) | 第四轮 P1-07 的提交范围、真实文件变化和人工核对回执 | 专项记录 |
| [从构建核对 Git 提交](evidence/BUILD-COMMIT-P1-08-20261212.md) | 第四轮 P1-08 的构建快照、仓库对象与提交反查 | 专项记录 |
| [从制品查看和关联测试执行](evidence/ARTIFACT-TEST-P1-09-20261212.md) | 第四轮 P1-09 的 Vitest 报告清单、制品核对与只读历史 | 专项记录 |
| [从失败用例追溯 Bug](evidence/FAILURE-BUG-P1-10-20261212.md) | 第四轮 P1-10 的已有 Bug 关联、查重创建、反查与人工验证证据 | 专项记录 |
| [功能修订与制品验收](evidence/FEATURE-ACCEPTANCE-P1-11-20261212.md) | 第四轮 P1-11 的逐条断言、已验收制品、过期原因和复验 | 专项记录 |
| [版本与交付制品](evidence/RELEASE-ARTIFACT-P1-12-20261212.md) | 第四轮 P1-12 的验收绑定、交付文件核对、人工发布登记与历史回查 | 专项记录 |
| [研发链路梳理与首页流程入口](evidence/LIFECYCLE-FLOW-20261214.md) | 软件开发流程十二环节的承载页面、入口/出口矩阵、当前断点；概览到研发管理、交付物到版本发布两处链路修复 | 2026-12-14 |
| [`IMPLEMENTATION_PROMPT.md`](IMPLEMENTATION_PROMPT.md) | 第二轮修复任务原文 | **Completed / Historical / Do Not Re-run** |

`IMPLEMENTATION_PROMPT.md` 是第二轮历史任务书，保留用于追溯当时的范围、约束和验收要求；它不再是当前待执行任务，不得按其中的旧状态重新开工。

## 4. 权威来源与边界

- 五类工作空间共用模型、Profile、事项、任务关联：`docs/WORKSPACE_PROJECTS.md`，重点 §12。
- 沉浸式工作空间模式：`docs/immersive-workspace/00-总览与索引.md`。
- 沉浸模式架构决策：`docs/adr/0013-immersive-workspace-p0.md`。
- 五类 Profile 导航清单：`docs/immersive-workspace/06-五类工作空间导航规范.md`。
- 文档治理规范：`docs/engineering/DOCUMENTATION_GOVERNANCE.md`（当前 Proposed）。
- 工作空间领域模板：`docs/templates/WORKSPACE_DOMAIN_TEMPLATE.md`（模板目录当前 Proposed）。

本目录只描述 D1 特有职责。全局导航、工作台布局协议、公共键盘导航契约、项目切换守卫和文档治理规则均引用权威来源，不在这里重新定义。

## 5. 当前源码核对范围

已核对以下入口及其相关源码/测试：

- `src/workspace/workspaceProfiles.ts`
- `src/workbench/WorkbenchShell.tsx`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/ProjectManagementPanel.tsx`（公共项目管理模块，壳层直接装配）
- `src/components/visual-workbench/VisualWorkbenchPanel.tsx`（公共可视化模块，壳层直接装配）
- `src/workbench/WorkspaceNavigation.tsx`
- `src/lib/workbenchLayout.ts`
- `src/workbench/creative/development/`
- `src-tauri/src/commands/development_workspace.rs`
- `src-tauri/src/commands/dev_workbench.rs`
- `src-tauri/src/commands/backup.rs`

## 6. 当前验证声明

### 2026-12-20 深走查与 v167→v168 迁移/备份验证

- implemented：接续 12-19 未覆盖项，深走查版本与发布、归档排除、Git 脏工作区/目录缺失、构建台账追溯、关系图/路线图、导入清单、功能拆分任务与执行交接、设计画布编辑保存、项目归档只读、1024×768 窄屏。走查中修复：版本候选详情把开发事项状态与 `updated_at` 本地化展示（`lifecycleStatus.ts` 新增 `ITEM_STATUS_LABELS`、`formatItemReleaseDetail`，`LifecycleReleaseForms.tsx` 使用）；版本快照事项类型补「事项快照」标题、追溯记录补「事项人工验收」并本地化标题/明细 ISO 时间（`LifecycleReleasesView.tsx` 的 `KINDS`、`formatSnapshotRecordTitle`、`formatIsoTimestampsInText`），发布页与空态文案补「开发事项」；事项快照「打开原记录」新增只读当前详情弹窗（`LifecycleSnapshotSource.tsx` 的 `SnapshotItem`，读取 `workspace_item_list`，删除/跨项目与失败可重试）；概览仓库概览在仓库目录缺失时显示「仓库目录不存在或已失效，Git 状态暂未读取」+ 重试，HEAD 不再回退过期 `devProbe`（`OverviewPanel.tsx` `repoMissing`）。未改后端契约。
- test_executed：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2` → **47 文件 / 699 项全部通过**（新增 `lifecycleStatus.test.ts` 4 项与 `projectSwitchIsolation.test.tsx` 仓库目录缺失用例）；`npx tsc --noEmit` 退出码 0；`node scripts/docs-check.mjs` 退出码 0，仅剩 2 条预期的备份规则 HEAD/工作区差异（v168 未提交）。Rust `item_quality` 4 项集成测试 **未执行（ENVIRONMENT BLOCKED）**：本机物理内存 89% 高于 85% 准入线且 debug exe 被运行中 Dev 实例占用。
- runtime_verified（Dev 功能验收 + 迁移/备份，C 通道）：`tmp/acceptance/dev-deep-20261220/deep.mjs` 17/17 步通过、46 张截图、`errors=0`（两个事项版本登记发布与发布前提示不阻断、归档事项排除、Git 脏与目录失效/恢复、构建台账追溯、关系图/路线图、导入 2 项、拆分任务与执行交接空态、设计画布保存、项目归档只读、1024×768 无裁切）；`migrate-backup.mjs` 验证 v167 旧库启动自动升到 v168 且旧数据/表正常，事项验收写入后 `backup_now {full:true}` 备份 `counts.development_item_reviews=1`，空库 `import_data` 恢复后项目/5 事项/验收历史 1 条（pass、migrate-168）回读一致。证据：`tmp/acceptance/dev-deep-20261220/out/result.json`、`out/migrate-result.json`。
- 未覆盖：`item_quality.rs` Rust 集成测试 4 项（环境阻塞，待解除后补跑）；有可接手 Agent 时的执行交接指派/提交（当前为「暂无可接手的 Agent」空态）；版本撤回/复盘回流点击；400/320 窄屏与深色主题本轮复走；`dws_git_risk_probe` IPC 拒绝分支的真机复现（仅组件单测）。
- 证据位置：`tmp/acceptance/dev-deep-20261220/`（临时验收证据，未入库）。

### 2026-12-19 定向核对（概览 Git 错误态、事项逐条验收与发布提示）

- implemented：`OverviewPanel` 仓库概览刷新失败时保留上次 `dwsGitRiskProbe` 结果，在卡片内以警示条说明并给出重试；首次失败同样保留仓库字段骨架（显示「未读取」），不再整卡替换为空态；卡片标题栏新增「刷新仓库状态」。事项纳入逐条人工验收（v168 `development_item_reviews`、命令 `development_lifecycle_item_quality` / `development_lifecycle_accept_item`、质量队列 `items` 区块与质量页「开发事项验收」区）；版本候选/清单支持 `item`；发布对话框只展示事项验收提示，不阻断发布。其余数据源语义不变。
- test_executed：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2`：46 文件 / 691 项中 690 通过，1 项（`ProjectManagementPanel.test.tsx` 本机待处理记录写入失败用例）为并行抖动，单独复跑 62/62 通过；Dev 原生验收发现并修复质量页包装层过滤事项选中后，`LifecycleDelivery.test.tsx` 32 项、`projectSwitchIsolation.test.tsx` 17 项通过；`node scripts/styles-guard.mjs --files src/workbench/creative/development/overview.css` 通过。Rust 集成测试 4 项未执行：`cargo test` 重建 bin 时被运行中的 Dev 实例占用 `task-dock.exe` 拒绝访问，且当日本机物理内存使用率 94% 高于 85% 准入线；核心后端命令已由 Dev 原生验收实机走通。详见 ACCEPTANCE 2026-12-19 验证记录。
- runtime_verified（Dev 功能验收，C 通道）：`tmp/acceptance/dev-workspace-20261219/out/`（11 张截图 + `result.json`）。真实 WebView2 + 隔离 SQLite 走通质量页事项列表 → 事项验收面板 → 逐条登记（通过 + 快照）→ 回读持久化 → 事项更新后待复验。未覆盖：版本范围选择事项、发布对话框提示、只读/归档点击、概览 Git 刷新失败的真机点击。
- 证据位置：`tmp/acceptance/dev-workspace-20261219/`（临时验收证据，未入库）。

### 2026-12-19 全流程走查与 UI/交互修复

- implemented：按真实用户路径走查九模块与研发生命周期（新建需求 → 查重 → 采纳分诊 → 规划功能 → 功能详情 → 质量与验收；开发事项新建；经项目设置关联真实 Git 仓库并在概览刷新仓库状态）。走查中修复：开发空间一级模块导航在默认宽度挤出「设置」（`developmentShell.css` ≤40rem 收间距与内边距）；研发管理二级页签裁切「版本与发布」且快照刷新裸文字换行（`ProjectManagementPanel.css` 页签密度 + `ProjectManagementPanel.tsx` 开发空间改为与工作项一致的图标刷新按钮 `aria-label="刷新项目快照"`，其它 Profile 不变）；Agent 接续统计卡长标签折行（`d1.css` ≤46rem 改两列，≤20rem 单列）；开发事项统计缺「待办」（补齐 6 卡并加 `data-count="6"` 响应列数）；无筛选的空项目误提示「调整筛选条件」（列表/看板改为引导新建需求或 Bug）。
- test_executed：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2` → 46 文件 / 694 项全部通过（新增 `LifecycleWorkspace.test.tsx` 空项目提示用例、`ItemsPanel.test.tsx` 待办统计卡用例）；`npx tsc --noEmit` 0 错误；`styles-guard` 对 `developmentShell.css`、`d1.css`、`ProjectManagementPanel.css` 通过。Rust 本轮未改；上轮 4 项集成测试仍未执行（原因同下一节）。
- runtime_verified（Dev 功能验收，C 通道）：`tmp/acceptance/dev-flow-20261219/out-flow7/`（29 张截图 + `result.json`，21 步全部通过、无 console/page error）。度量证据：一级模块导航 `clientWidth 555 = scrollWidth 555` 无裁切；研发管理六个子页签单行 238–802px 且刷新图标同排；Agent 接续统计卡 303px、标签单行；开发事项统计 3×2 且 全部 5 = 待办 2 + 进行中 1 + 受阻 1 + 已完成 1 + 归档 0；仓库概览显示真实分支 main / HEAD 0d377d7 / 改动 0 / 风险 0，刷新正常。
- 未覆盖：设计画布新建/编辑、导入清单、关系图/路线图、任务执行、Git 未提交变更展示、存在 `tmp/integration` 台账时的构建追溯、窄屏窗口同流程复走。
- 证据位置：`tmp/acceptance/dev-flow-20261219/`（`flow.mjs` 驱动、`demo-repo` 临时 Git 仓库、`out-flow7/` 结果；均为临时验收证据，未入库）。

### 2026-12-03 项目切换隔离轮次（历史口径）

> 状态口径：本节沿用历史分区标题（`implemented` / `test_executed` / `runtime_verified`），分别对应公共五维模型中的 C 实现状态与 D 验证证据；完整定义见 [DOCUMENTATION_GOVERNANCE §4](../../engineering/DOCUMENTATION_GOVERNANCE.md#4-五维状态模型)。旧值 `release_accepted` 不再新增：新登记拆为 D `release_verified`（关联真实 buildId）加 E 验收结论。

本轮是 D1 项目切换隔离定点修复与验收，不是 Release 验收。

### implemented

- `ProjectWorkspacePanel` 以项目 ID 为 `OverviewPanel` / `ItemsPanel` 的 React `key`，切项目即卸载旧实例。
- `OverviewPanel` 的 handoff 在无关联任务时清空 `handoff / loadingHandoff / errorHandoff`；有关联任务时先清旧交接再加载新任务。
- 原有 `seqRef` / `mountedRef` 与 `projectId` 归属校验保留，组件重挂不是唯一保护。
- 风险、Git、构建、交接、计划各自维护 loading / error / data，失败态不伪装空态，重试只重载当前项目。
- `ItemsPanel` 切项目清空选中、搜索、筛选、排序、抽屉、创建和编辑草稿；事项模型、revision、父子关系、保存/删除/归档服务不变。
- 新增 `src/workbench/creative/development/projectSwitchIsolation.test.tsx`，覆盖首帧、旧请求晚到、A→B→C、失败、无任务 handoff、事项搜索/编辑/创建草稿。
- D1 文档升级为九模块；公共项目管理与可视化不从属于 `DEV_CREATIVE_MODULES`。

### test_executed

| 命令 | 结果 | 退出码 |
|---|---|---|
| `npx vitest run src/workbench/creative/development/development.test.tsx` | 1 文件 / 41 用例通过 | 0 |
| `npx vitest run src/workbench/creative/development/projectSwitchIsolation.test.tsx` | 1 文件 / 7 用例通过 | 0 |
| `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 1 文件 / 79 用例通过 | 0 |
| `npx vitest run src/workbench/ProjectManagementPanel.test.tsx` | 1 文件 / 14 用例通过 | 0 |
| `npx vitest run src/components/visual-workbench/VisualWorkbenchPanel.test.tsx` | 1 文件 / 12 用例通过 | 0 |
| `npm run typecheck` | 2 个其他模块错误：`src/components/shelf/ShelfGroupDeliveryDialog.test.tsx(112,15) TS2322`、`src/components/ui/NavIcons.test.tsx(49,46) TS6133`；D1 文件无错误 | 2 |
| `npm run cargo -- test commands::development_workspace --lib` | exit 101；首次编译明确报非 D1 文件 `src/collab/visual_resources/style_tokens.rs:164` 缺少 `template_origin`；末次重跑 rustc 以 `0xc0000409`（STATUS_STACK_BUFFER_OVERRUN）崩溃；均未执行到 D1 测试 | 101 |
| `npm run arch:boundary` | features 文件 0 / 违规 0（报告模式） | 0 |
| `npm run arch:dupes` | 2 组既有平行目录只读报告 | 0 |
| `npm run docs:check` | report mode；20 条既有错误均在其他文档/迁移文件，D1 五份文档无新增错误 | 0 |

日志：`evidence/2026-12-03-project-isolation/`。Vitest 计数在 `vitest-exit-codes.json`；类型检查、Rust、架构和文档分别见 `typecheck.log`、`cargo-development-workspace-test.log`、`cargo-development-workspace-test-final.log`、`arch-boundary.log`、`arch-dupes.log`、`docs-check-final.log`，均以日志末行 `EXITCODE=` 为准。

### runtime_verified

- 真实 Tauri 窗口，系统 DPI 120（125%）；正常窗口物理 `1800×1000`、页面 CSS `1440×800`。
- 九模块 × Global 亮色 + Immersive 深色各 9 张：`01`–`18`；另采 Global 深色 `19` 做模式×主题交叉。Immersive 亮色首采为空白窗口，已剔除，不作为证据。
- 项目切换：A 搜索/编辑态 `21`；B 空概览 `22`；B 空事项 `23`；C 首条事项 `24`；归档 D 概览/事项 `25`–`26`。
- 窄窗物理 `1200×750`、页面 CSS `960×600`；Global 亮色九页 `27`–`35`、Immersive 深色九页 `36`–`44`。
- 36 个模块页状态均 `overflowX=false`（`docScrollWidth == bodyScrollWidth == innerWidth`）。
- B 首帧不显示 A 的 HEAD、风险与构建/交接数据；B 事项页搜索为空、无编辑/保存表单；C 默认选中首条事项；归档 D 新建/添加/编辑/删除全部禁用。
- 公共「项目管理」「可视化」在 D1 中可正常进入并渲染；截图为 `02/03/11/12/28/29/37/38` 等。

### 未覆盖

- 100% / 150% 系统 DPI：**NOT VERIFIED**；当前设备 125%。
- 窄窗 Global 横向导航在 960 CSS 宽下只显示首屏入口，其余入口位于导航横向滚动区；文档级无横向溢出，但 9 个入口的鼠标可达性只做了程序化切换验证，未做逐项触屏/滚轮走查。
- 多仓库、Worktree 清点、真实构建执行：仍为 P2-B/P2-C 后续阶段，未标记可用。
- `npm run typecheck` 与 Rust 全量门禁被其他并行模块阻断，不能据此宣称仓库整体通过。

### 证据位置

- 本轮测试日志与状态 JSON：`docs/workspaces/development/evidence/2026-12-03-project-isolation/`。
- 本轮原生截图：同目录 `curated/`，共 43 张有效截图；另 2 张空白/重复诊断图已移出证据目录，不作为交付证据。
- 历史证据保持原样：`docs/workspaces/development/phase2/evidence/2026-12-02/`。

### 2026-11-26 第三轮历史记录

以下为 2026-11-26 第三轮收口记录，保留用于追溯，不代表 2026-12-03 当前结论。

- `implemented`：人工验收按单任务 101 条哨兵读取，单任务溢出与全局超过 100 条任一发生都置 `acceptanceRecordsTruncated=true`；公共验收查询按 `created_at DESC, id ASC` 稳定排序；开发概览区分 loading / ready 空 / ready 有数据 / error 无历史 / error 保留旧数据。
- `test_executed`：`development.test.tsx` + `ProjectWorkspacePanel.nav.test.tsx` 2 文件 / 83 项通过；`development_workspace` Rust 19 项通过；`npm run typecheck` exit 0；`cargo check --lib` 与 `cargo check --bins --tests` exit 0；`arch:guard` / `arch:boundary` / `arch:dupes` exit 0。
- `runtime_verified`：第二轮 7 模块 × Global / Immersive、归档只读、960×640、Dark、最小窗口 1200×750、最大化/还原、工作篮、无项目空态、最小窗口七模块溢出扫描。第三轮错误态未重新截图，标记 **NOT VERIFIED**。
- `未覆盖`：100% / 150% DPI、第三轮错误态真机截图、`release_accepted`。
- `证据位置`：`tmp/acceptance/development-workspace-round2/evidence/`、`tmp/acceptance/development-workspace-round3/evidence/`。

## 7. 文档安装与入口

本目录已安装到 `docs/workspaces/development/`，并在 `docs/README.md` 的模块入口登记。公共项目模型仍以 [WORKSPACE_PROJECTS](../../WORKSPACE_PROJECTS.md) 为准；本轮只更新 D1 文档，不改动该文件中其他任务的在途修改。

## 8. 当前文档口径

沉浸模式文档现已按真实状态修订：

- P0/P1 已完成，P2 部分完成。
- D1 右侧上下文目前只投送项目类型、当前模块、布局等通用事实，不能描述为完整的开发专业上下文。
- 收藏、工作空间范围搜索、对象级导航等能力仍按 P2 的实际完成范围表达，不因部分源码存在而整体标记完成。
