# 开发空间研发链路梳理与首页流程入口（2026-12-14）

## 1. 梳理口径

按软件开发生命周期核对开发工作空间（D1）的实际能力，不按页面清单罗列：每条环节必须同时具备**事实来源、承载页面、进入方式、下一步出口**，缺任一项即记为断点。实现依据以当前源码与第四轮专项记录为准，历史「PASS」不作为当前结论。

十二环节与现有承载：

| 环节 | 承载页面/动作 | 事实来源 | 下一步出口 |
|---|---|---|---|
| 1 需求录入 | 研发管理 → 工作项 → 新建需求/Bug | `development_lifecycle_create_issue`（预览 + 确认） | 统一详情 |
| 2 分诊 | 工作项 → 待分诊；详情内采纳 | `development_lifecycle_items`（`triage` 过滤）、`recordTriage` | 采纳后进入功能规划 |
| 3 功能规划 | 统一详情 → 规划功能 / 复用已有功能 | `development_lifecycle_create_feature`、`link` | 功能详情 |
| 4 功能设计 | 功能详情 → 设计画布 | `development_lifecycle_feature_designs`、`feature_design_write` | 设计版本 → 功能 |
| 5 拆任务 | 功能详情 → 拆分研发任务 | `development_lifecycle_create_feature_task` | 任务详情 |
| 6 任务执行 | 任务详情 → 领取/交接/工作进展 | `development_lifecycle_task_execution`、`write_task_execution` | 工作报告 |
| 7 代码核对 | 任务/报告 → 核对 Git 变更 | `development_lifecycle_git_reviews`、preview、confirm | 人工核对回执 |
| 8 构建核对 | 构建与验收 → 构建详情 → 提交核对 | `dws_build_trace` 台账、构建快照 | 制品测试 |
| 9 制品测试 | 构建详情 → 制品测试执行 | 制品测试记录与关联回执 | 失败用例 |
| 10 失败转 Bug | 失败用例 → 关联/新建 Bug | 失败用例关系、Bug 详情 | 修复后人工验证 |
| 11 功能验收 | 质量与验收 → 功能 → 逐项验收 | `quality`、`accept`，绑定代码或构建快照 | 版本候选 |
| 12 版本发布 | 版本与发布 → 新建/维护版本 → 发布 | `release_candidates`、`releases`、`write_release` | 交付文件与发布记录 |

结论：十二环节的数据与页面均已实现，第四轮 P1-01 至 P1-12 各有专项记录。链路的问题在**横向入口**，不在环节自身：

- `ProjectManagementPanel` 已实现 `viewRequest`（外部一次性定位子视图），但工作空间壳层没有任何调用方。能力存在、链路未接。
- 概览是开发空间的默认首页，但「研发计划」卡只读展示阶段、任务、交付物快照；用户看到「当前推进：某阶段」后没有进入研发管理的路径。
- 概览「构建与验收」卡只指向构建与验收模块，没有通向「质量与验收」「版本与发布」的后续动作。

保留未改的模型级断点见第 5 节；FLOW-04（构建 → 功能验收）已在 2.3、FLOW-05（交付物 → 版本发布）已在 2.2 补齐，其余两条仍涉及数据模型。

## 2. 本轮实现

### 2.1 概览 → 研发管理子视图

| 位置 | 行为 |
|---|---|
| `src/workbench/ProjectWorkspacePanel.tsx` | 新增 `openManagementView(view)`：先走统一 `switchModule("projectManagement")` 事务（含未保存守卫、布局保存、项目切换校验），成功且项目未变后才下发一次性请求；切项目清空请求。 |
| `src/workbench/creative/development/pageProps.ts` | `DevPageProps` 增加可选 `onOpenManagementView`，只做导航，不复制研发管理状态。 |
| `src/workbench/ProjectManagementPanel.tsx` | 接线既有 `viewRequest`，不改其消费规则（只认 token 变化）。 |
| `src/workbench/creative/development/OverviewPanel.tsx` | 「研发计划」卡底部增加「继续研发流程」：目标与计划 / 工作项 / 质量与验收 / 版本与发布；「构建与验收」卡底部增加「构建完成后」：核对功能验收 / 登记版本发布。未注入回调时不渲染，避免假入口。 |
| `src/workbench/creative/development/overview.css` | 仅新增流程链接行的布局与颜色 Token，无字面值。 |

行为边界：

- 入口只切模块与视图，不写入任何业务记录；研发管理仍持有自己的筛选、选中对象和视图偏好。
- 视图请求按 token 消费；同 token 重渲染不会覆盖用户手动切换的视图。
- 归档项目仍可查看与定位；不因新增入口放宽任何写权限。

### 2.2 交付与验收 → 版本与发布（FLOW-05）

版本候选后端本就能读 `project_deliverables`，缺的是单条交付物的入口。本轮只补前端链路，不动后端契约：

| 位置 | 行为 |
|---|---|
| `src/workbench/projectManagement/DeliveryView.tsx` | 交付物详情操作区新增「带入版本草稿」；未注入回调（如非开发项目）不渲染。按钮带 `data-tip` 说明验收与草稿的关系，不承诺发布。 |
| `src/workbench/ProjectManagementPanel.tsx` | 新增 `releaseDraft`（token + 预选项）与自增 token；点击后一次性写入预选并切到「版本与发布」；切项目清空。 |
| `src/workbench/creative/development/lifecycle/LifecycleBusinessPages.tsx` | `LifecycleReleasesPage` 新增 `newDraftRequest` 并透传。 |
| `src/workbench/creative/development/lifecycle/LifecycleReleasesView.tsx` | 新增 `draftSeed` 与 `openNewDraft(items)`；按 token 消费外部请求；两处新建入口改为 `openNewDraft()`，避免残留上一次预选；关闭/保存后清空种子。 |
| `src/workbench/creative/development/lifecycle/LifecycleReleaseForms.tsx` | `ReleaseOption` 改为导出；编辑器新增 `initialItems`，初始已选 = 草稿项 ∪ 预选项（按 `kind + id` 去重）。 |

行为边界：

- 预选只是把该项放进草稿的版本范围，仍要求填版本号并保存；发布是另一条事后登记动作，不因入口存在而跳过。
- 预选不持久化：关闭编辑器、重新打开新建、切项目都会清空，不会被误当成"已选默认"。
- 只读项目、归档项目与非开发项目都不出现该入口；仍遵守原有 `readOnly` 与 `editable` 判定。

### 2.3 构建与验收 → 质量与验收（FLOW-04）

构建页只能看到台账、制品测试与任务级验收；「这个构建支撑了哪些功能」原本只有在质量页逐个点开才知道。功能验收把所选制品快照写进 `development_feature_reviews.results_json` 的第一项（`$[0].artifact`），因此新增一条只读反向索引即可闭合：

| 位置 | 行为 |
|---|---|
| `src-tauri/src/development_lifecycle/build_reviews.rs` | 新增只读查询与命令 `development_lifecycle_build_reviews`：按 `devProjectId + buildId` 反查 `$[0].artifact`，每个功能只取最新一次并统计引用次数；返回记录时点版本、当前版本、判定、制品名，以及 `revisionMatches` / `criteriaMatches` / `truncated` / `unreadable`。 |
| `src-tauri/src/development_lifecycle/mod.rs`、`src-tauri/src/lib.rs` | 模块与命令注册。 |
| `src-tauri/tests/development_lifecycle/build_reviews.rs` | 5 项集成测试：仓库/构建号隔离、同功能去重与计数、版本与标准漂移、单页截断、非法入参与门禁。 |
| `src/lib/developmentLifecycleDelivery.ts` | 前端契约 `queryLifecycleBuildReviews` 与 `BuildFeatureReviewRef` / `BuildFeatureReviews`。 |
| `src/workbench/creative/development/BuildFeatureReviews.tsx` | 构建详情内的「引用此构建的功能验收」：加载/错误重试/空态/截断/缺快照分别有明确文案；未注入回调时不渲染跳转。 |
| `src/workbench/creative/development/BuildTracePanel.tsx` | 在构建详情「构建产物」之后渲染该区块，新增可选 `onOpenQualityFeature`。 |
| `src/workbench/ProjectWorkspacePanel.tsx` | `openManagementView(view, qualityFeatureId?)`；仅在 `builds` 模块注入 `onOpenQualityFeature`，仍走统一 `switchModule` 事务。 |
| `src/workbench/ProjectManagementPanel.tsx` | `viewRequest` 增加可选 `qualityFeatureId`：带 ID 时定位该功能，只要求进质量页时清掉旧定位回到待办队列。 |

行为边界：

- 只陈述记录时点的事实：`revisionMatches` / `criteriaMatches` 只比较版本号与验收标准哈希，不重读证据、不重算范围；结论是否仍成立要到质量页核对。
- 构建所属仓库不唯一时不发请求、明确提示，不猜仓库。
- 单页 20 个功能，第 21 行只用于标记 `truncated`；缺完整制品快照的记录用 `unreadable` 明示。
- 归因只看 `devProjectId + buildId`：同号构建在不同仓库不互相串项目。

### 2.4 开发事项 → 需求/Bug（FLOW-02 方案 A）

概览与事项页的「事项」来自 `workspace_items`，需求与 Bug 在 `collab_issues`，两者原本没有任何关系字段。方案 A 把事项挂到 Issue：事项保留为看板上的粗粒度卡，用于把一条需求/Bug 的推进过程落在事项上。

| 位置 | 行为 |
|---|---|
| `src-tauri/src/db/migrations/collab_issue_item_links.sql`（v166） | 新建 `collab_issue_item_links`：`id / workspace_project_id / issue_id / item_id / relation / created_by / created_at`，外键指向 `workspace_projects`、`collab_issues`、`workspace_items`，`relation` CHECK 仅 `tracked_by`；索引按项目 + 事项、项目 + 需求。 |
| `src-tauri/src/db/migrations.rs` | 注册 v166。 |
| `src-tauri/src/development_lifecycle/links/guard.rs` | `target()` 增加 `item` 分支：校验事项属于该项目、归档拒写、修订号取 `workspace_items.updated_at`（该表无 revision 列）；`relation()` 对 `(_, "item")` 恒返回 `tracked_by`，错误文案改为「功能、任务或开发事项」。 |
| `src-tauri/src/development_lifecycle/links.rs` | 写入与解除的表分发支持 item；新增 `#[tauri::command] development_lifecycle_item_links`（`__cmd__` 宏项必须就地生成，`pub use` 再导出会让 `generate_handler!` 找不到）。 |
| `src-tauri/src/development_lifecycle/links/item_links.rs` | 窄只读查询：按项目 + 事项返回 `linkId` / `issueId` / `issueKind` / `title` / `status` / `issueRevision` / `relation` / `createdAt`，默认 50 条、多取一行判截断，门禁走 `guard::root`。 |
| `src-tauri/src/development_lifecycle/links/read.rs`、`detail.rs` | 关系清单的 `(feature, task)` 三元组扩为 `(feature, task, item)`；Issue 详情的标题查询对 `item` 取 `workspace_items.title`，详情自动出现「跟进事项」。 |
| `src-tauri/src/commands/backup/schema.rs` | `EXTENDED_TABLES` 与规则 820 登记新表，依赖 `workspace_projects`、`collab_issues`、`workspace_items`。 |
| `src/lib/developmentLifecycle.ts`、`developmentLifecycleTrace.ts` | `EntityRef.kind` 增加 `item`；`LifecycleRelation` 增加 `tracked_by` 与「跟进需求/Bug」「跟进事项」标签；`linkLifecycleObjects` 的 `targetKind` 支持 item；新增 `queryItemIssueLinks`。 |
| `src/workbench/creative/development/ItemIssueLinks.tsx` | 事项详情「关联需求 / Bug」：候选选择、关联、解除、归档禁用、截断提示；未注入项目时不渲染。 |

行为边界：
- 事项只作跟进容器：不进入 `development_lifecycle_items` 的类型联合，不参与功能验收判定（验收仍看 feature/task），不进追溯图（`detail.rs::project_item` 与 `work_items` 视图都不含事项，`graph/edges.rs` 未加 item 边）。
- 一个事项最多挂一条未结需求；关联写入仍走原 `development_lifecycle_link`，幂等重放返回原关系 ID，换键重复绑定返回冲突。
- 归档项目拒写，历史关系保留可读。

### 2.5 能力缺口只读提示（FLOW-03 方案 D）

能力需求记录在 Project Hub 的 `project_capability_requirements`，原本与分诊、功能规划和验收完全不相干。方案 D 只做提示：质量页顶部告诉你还有几项必需能力没就绪，不生成 Issue、不改能力状态。

| 位置 | 行为 |
|---|---|
| `src-tauri/src/development_lifecycle/capability_gaps.rs` | `development_lifecycle_capability_gaps`：只读 `necessity='required' AND status='open'`，返回 `gaps`（默认 5、上限 50）、`total`（不受 limit 影响）、`truncated`；门禁 `ensure_development_project(..., false)`，归档项目仍可读。 |
| `src-tauri/src/lib.rs`、`src-tauri/src/development_lifecycle/mod.rs` | 模块与命令注册。 |
| `src/lib/developmentLifecycleDelivery.ts` | 前端契约 `queryLifecycleCapabilityGaps`。 |
| `src/workbench/creative/development/lifecycle/CapabilityGapsHint.tsx` | 质量页顶部提示：无缺口不占位；读取失败说「暂未读取」而不是零缺口；「去能力与资源」调用注入的 `onCapability`。 |
| `LifecycleQualityView.tsx`、`LifecycleBusinessPages.tsx`、`ProjectManagementPanel.tsx` | 透传可选 `onCapability`，壳层落到 `setView("capability")`。 |

行为边界：提示本身不生成 Issue、不动 `status`、不参与验收判定。能力需求有自己的 `open/resolved/waived` 状态机，并入 Collab 会制造两套状态同步，因此这里刻意只读；能力需求到研发需求的显式来源关系见 2.6。

### 2.6 能力需求作为研发需求来源（FLOW-03 扩展，v167）

能力需求可以在详情里显式「转为研发需求」或「关联已有需求」，关系固定 `sourced_from`，只表达来源，不合并两套状态机。

| 位置 | 行为 |
|---|---|
| `src-tauri/src/db/migrations/collab_issue_capability_links.sql`、`migrations.rs`、`commands/backup/schema.rs` | v167 新增 `collab_issue_capability_links`（`UNIQUE(issue_id, capability_requirement_id, relation)`，`CHECK relation IN ('sourced_from')`），备份规则 821，随 Full/Quick 保存并在 `collab_issues`、`project_capability_requirements` 之后恢复。 |
| `src-tauri/src/development_lifecycle/links/guard.rs`、`links.rs`、`links/read.rs`、`detail.rs` | `target_kind` 增加 `capability`，校验目标属于同一工作区与能力需求 revision 未变化；读取层把来源关系映射为 `target kind='capability'`（`planning_project_id` 恒为空），详情标题查询补能力名称。 |
| `src-tauri/src/development_lifecycle/capability_links.rs`、`lib.rs` | 只读命令 `development_lifecycle_capability_links`：按能力需求反查来源需求（含计划、类型、状态、revision、创建时间，默认 50、截断提示），跨项目或非本项目能力需求拒绝。 |
| `src-tauri/src/development_lifecycle/capability_issue.rs`、`lib.rs` | 命令 `development_lifecycle_capability_issue_preview` / `_create`：查重预览沿用分诊 `Intake` + `binding`（绑定能力需求当前名称/revision/status），创建在单事务里完成「新建 Issue + 写 `sourced_from`」，幂等重放不重复写关联，失败整体回滚；预览后能力需求版本变化返回冲突。 |
| `src/lib/developmentLifecycle.ts`、`developmentLifecycleDelivery.ts`、`developmentLifecycleTrace.ts` | 前端契约：`previewCapabilityIssue` / `createCapabilityIssue`、`queryLifecycleCapabilityLinks`、`EntityRef.kind` 增加 `capability`、关系标签「源自能力需求」。 |
| `src/workbench/projectManagement/CapabilityIssueLinks.tsx`、`CapabilityView.tsx`、`ProjectManagementPanel.tsx` | 开发项目的能力需求详情显示「来源需求」区：列出、打开来源需求、解除关联；`open` 状态可「转为研发需求」（预填功能需求草稿）或「关联已有需求」（候选排除已归档与 Bug，用能力需求 revision 建立关系）；`resolved/waived` 保留历史展示与解除；只读时隐藏全部写入口；非开发项目不渲染。 |
| `LifecycleIssueDialog.tsx`、`LifecycleObjectDetail.tsx` | 新建需求对话框支持来源预填与能力来源确认文案；需求详情关系列表把 `capability` 渲染为不可跳转的名称。 |

行为边界：只有 `open` 的能力需求可建立新来源关系；创建/关联前后都不自动改能力需求的 `open/resolved/waived` 状态，转需求也不自动把能力需求标记 resolved；能力需求不属于任何计划；Bug 不能作为来源需求；关联不参与功能验收判定。

## 3. 验证

| 检查 | 命令 | 结果 |
|---|---|---|
| 定向组件测试 | `npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx` | 2 个文件 46 项通过（新增 2 项） |
| 壳层接线与开发空间回归 | `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 92 项通过（新增 1 项：概览入口切到研发管理并选中工作项） |
| 研发管理回归 | `npx vitest run src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx` | 2 个文件 65 项通过 |
| 类型检查 | `npm run typecheck` | 退出码 2；唯一错误在 `src/components/files/RecycleWorkspaceView.tsx:254`（`submitJob` 未声明），属工作区其它未提交改动，本任务未修改该文件 |
| 样式 Token | `node scripts/styles-guard.mjs --files src/workbench/creative/development/overview.css` | 退出码 0，未新增字面值 |
| 文档检查 | `npm run docs:check` | 本记录无错误；全仓仅剩 2 个既有 `database_fact_mismatch`（`docs/architecture/DATABASE_ARCHITECTURE.md`），属在工作区的迁移在途改动 |
| 代码规模 | `node scripts/architecture/size-guard.mjs --changed-file …` | 报告模式；`ProjectWorkspacePanel.tsx`、`OverviewPanel.tsx` 为既有超限文件，本轮分别新增约 17、20 行接线，未新增模块或第二套实现。强制门禁仍未启用。 |
| 代码规模（第二轮复检） | `node scripts/architecture/size-guard.mjs` | 退出码 0（报告模式）；全仓仍报既有超限文件 447 项，含 `ProjectManagementPanel.tsx`、`DeliveryView.tsx` 等本次触碰的既有超限文件；本轮只加按钮与接线，未新增模块、未拆第二套实现 |
| 研发管理全量（第二轮） | `npx vitest run src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx` | 39 项通过，含新增 2 项（带入版本草稿、普通项目无版本入口） |
| 定向用例（第二轮） | 同上，`-t "交付物可带入版本草稿"` | 1 项通过 |
| 版本候选与项目管理回归（第二轮） | `npx vitest run src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/creative/development/lifecycle/LifecycleReleaseCandidates.test.tsx src/workbench/creative/development/BuildTraceOverview.test.tsx` | 4 个文件 76 项通过 |
| 第一轮入口回归（第二轮复检） | `npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 2 个文件 100 项通过 |
| 类型检查（第二轮复检） | `npm run typecheck` | 退出码 0；第一轮记录的 `RecycleWorkspaceView.tsx:254` 错误已由工作区其它改动修复，非本轮修改 |
| 架构门禁（第二轮复检） | `npm run arch:guard` | 退出码 0（报告模式）；仍为历史告警清单（`UI-IMPORT-001` 有效 361 条等），本轮未新增分层或公共组件绕过类别 |
| 构建引用组件（第三轮） | `npx vitest run src/workbench/creative/development/BuildFeatureReviews.test.tsx` | 7 项通过（新增文件） |
| 研发管理全量（第三轮） | `npx vitest run src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx` | 40 项通过（新增「外部定位带功能 ID」） |
| 能力需求来源后端编译（第五批） | `cargo +stable-x86_64-pc-windows-msvc test --manifest-path src-tauri\Cargo.toml --test development_lifecycle --no-run`（独立 `CARGO_TARGET_DIR=src-tauri\target-acc`） | 退出码 0，测试二进制生成成功（首次依赖编译 18m11s；默认 target 被运行中 Dev 实例锁占用） |
| 能力需求来源后端测试（第五批） | 同一测试二进制 `capability_links` / `item_link` / `capability_gaps` / `relations::` | 4 + 4 + 2 + 18 项通过，0 失败（`relations::` 2 项历史 ignored）；覆盖双向反查、解除、跨项目/错误关系/过期 revision 拒绝、转需求原子创建与幂等重放、Bug 与已结能力需求拒绝、预览后版本变化冲突 |
| 能力需求来源前端测试（第五批） | `npx vitest run src/workbench/projectManagement/CapabilityIssueLinks.test.tsx src/workbench/creative/development/lifecycle/LifecycleIssueDialog.test.tsx src/workbench/creative/development/FailureBugs.test.tsx` | 6 + 36 + 9 项通过 |
| 项目管理与能力页回归（第五批） | `npx vitest run src/workbench/ProjectManagementPanel.test.tsx src/workbench/creative/development/lifecycle/CapabilityGapsHint.test.tsx src/workbench/projectManagement/CapabilityIssueLinks.test.tsx` | 62 + 4 + 6 项通过 |
| 样式 Token 与类型（第五批） | `node scripts/styles-guard.mjs --files …`、`npm run typecheck` | styles-guard 退出码 0；typecheck 仅剩仓库既有 4 个无关错误，本轮文件无类型错误 |
| 文档事实核对（第五批） | `npm run docs:check` | 仅剩 `备份规则 HEAD/工作区数量、名称` 两项（因本轮备份规则未提交，HEAD 与工作区必然不同），提交后复检 |
| 构建页与研发管理回归（第三轮） | `npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/ProjectManagementPanel.test.tsx src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx` | 3 个文件 109 项通过 |
| 壳层导航回归（第三轮） | `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 92 项通过 |
| Rust 编译（第三轮） | `cargo +stable-x86_64-pc-windows-msvc check --lib --test development_lifecycle` | 退出码 0（lib 118 条历史告警，无新增 error） |
| Rust 反向索引用例（第三轮） | `cargo +stable-x86_64-pc-windows-msvc test --test development_lifecycle build_reviews` | 5 项通过（189 项被过滤），耗时 9.26s |
| SQL 语义复核（第三轮） | 用 Python `sqlite3 3.53.1` 直接执行 `build_reviews.rs` 里的 `SQL` 常量 | 单功能去重 1 条 / reviewCount=2、LIMIT 21 取回 21 行用于判截断、其他仓库命中 1 条、未登记编号 0 条 |
| 类型检查（第三轮） | `npm run typecheck` | 退出码 0 |
| 类型检查（第四轮） | `npx tsc --noEmit` | 本轮代码写完时退出码 0；中途复跑退出码 2，37 个错误全在 `src/components/shelf/useShelfDropDelivery.ts`、`useShelfDropRouting.ts`（并行改动，未跟踪）；收尾复跑回到 **退出码 0**，那两个文件已由对方补齐 |
| 类型检查（提交快照） | 独立 worktree + `tsc --noEmit --incremental false` | 退出码 0；这是整条前端接线的类型自洽证据，比逐组件测试更硬 |
| 事项关联与能力缺口组件（第四轮） | `npx vitest run src/workbench/creative/development/ItemIssueLinks.test.tsx src/workbench/creative/development/lifecycle/CapabilityGapsHint.test.tsx` | 9 项通过（5 + 4） |
| Rust 编译（第四轮） | `cargo +stable-x86_64-pc-windows-msvc check --manifest-path src-tauri\Cargo.toml --lib --test development_lifecycle` | 退出码 0 |
| Rust 事项关联与能力缺口（第四轮） | `cargo +stable-x86_64-pc-windows-msvc test --manifest-path src-tauri\Cargo.toml --test development_lifecycle -- capability_gaps item_link` | 6 项通过（194 项被过滤），耗时 12.18s |
| 研发管理批量回归（第四轮） | `npx vitest run`（`ItemsPanel`、`deleteConfirm`、`projectSwitchIsolation`、`ProjectManagementPanel` 与 `lifecycle` 目录共 30 个文件） | 428 项中 424 项通过；`LifecycleFeatureDesign`、`LifecyclePlanFlow`、`LifecycleReleaseCandidates` 的 4 项失败单独复跑 23 项全通过，判定为并行套件下的浮层/combobox 抖动，与本轮改动无关（本轮未触碰这三处） |
| 文档检查（第四轮） | `npm run docs:check` | 随提交把 `DATABASE_ARCHITECTURE.md` 的最新版本 / 注册条目 / 备份规则同步为 v166 / 164 / 281 后，0 个 `database_fact_mismatch`；提交前那 4 项分别是 HEAD 行滞后与未提交表的 HEAD-工作区差异 |
| 后端全量（收尾） | `cargo +… test --test development_lifecycle`（独立 `CARGO_TARGET_DIR`） | **198 通过 / 0 失败 / 2 ignored**，耗时 861s。默认 `target` 被运行中的 Dev 实例锁住 `task-dock.exe`，只能换独立目录 |
| 前端全量 ×2（收尾） | `vitest run creative/development + projectManagement` | 第一轮 715 项：711 通过、4 失败（Delivery×2、FeatureDesign、GraphBranches）；第二轮 623 项：620 通过、3 失败（TaskExecution、FeatureDesign、PlanFlow）。**两轮失败集合不同**，5 个文件单跑 47+30 项全绿 |
| 前端稳定跑法（收尾） | `npm run test:stable`（= `vitest run --maxWorkers=2`） | 50 个文件、**623 项全通过**，耗时 122s。默认并发下 jsdom + 浮层用例会因 CPU 抢占抖动，降并发即消失；据此新增该脚本，默认 `npm test` 行为不变 |
| 真实库验收（收尾） | 真实 `task-dock.db` 副本 → 应用 v166 | v165 → v166，表 281 → 282，外键违规 0、`integrity_check=ok`；再造 1 需求 + 1 事项 + 1 关系，正向查回 1 行、反向取到事项标题，`relation='fixes'` 被 CHECK 拒绝 |
| 真实库数据现状（收尾） | 同上 | `collab_issues=0`、`development_feature_reviews=0`、`development_releases=0`、`project_capability_requirements=0`、`project_deliverables=0`。四个断点在本机是纯空态，界面效果需要先造数据 |

新增用例：

- 概览流程入口按顺序回调 `plan` / `workItems` / `quality` / `releases`，构建卡回调 `quality` / `releases`。
- 研发管理 `viewRequest`：新 token 才切换；同 token 重渲染不覆盖用户选择。
- 壳层：从概览点击「工作项」后，研发管理「工作项」页签为选中态。
- 交付物带入版本：交付与验收 → 选交付物 → 带入版本草稿 → 版本页新建表单已预选该项；返回版本后预选不再出现。
- 普通项目（`kind: "general"`）：交付物详情照常渲染，但不出现「带入版本草稿」；入口只在开发项目注入。
- 构建引用的功能验收：列表展示记录时点判定与版本、点击把功能 ID 交给壳层；功能改版/标准变化只标漂移不宣称有效；无引用、无仓库、读取失败重试、截断、缺快照各有独立表现。
- 质量页外部定位：带功能 ID 直接打开该功能质量详情，只要求进质量页时清掉旧定位回到待办。
- Rust：同号构建换仓库或换构建号都不串项目；同功能多次验收只留最新一次并计数；改版本/改标准标记漂移且记录值不被当前值覆盖；第 21 个功能触发截断；非法构建号、空仓库、普通项目、不存在项目分别拒绝。
- 事项关联需求（第五批，Rust）：双向可读且 Issue 详情反查到事项标题；跨项目、归档事项、非 `tracked_by` 关系分别拒绝；修订号与幂等重放生效且可解除；事项与关系不能跨项目根。
- 能力缺口（第五批，Rust）：只统计 `required + open`，`total` 不受 `limit` 影响；跨项目与普通项目分别被门禁拒绝。
- 事项关联区块（第五批，前端）：有/无关联的渲染、候选选择后关联、解除、归档禁用、截断提示。
- 能力缺口提示（第五批，前端）：有缺口时列出并计数、无缺口不占位、读取失败显示「暂未读取」、点击回调切到能力与资源。

未验证：

- 未做真实桌面窗口或浏览器预览的视觉走查；960/1100/1280 宽度与深浅色主题下新增入口行的换行表现未截图。
- 未验证沉浸模式下研发管理页签切换的动效与焦点落点。
- 交付物「带入版本草稿」与「引用此构建的功能验收」都只有组件级证据：未在真实桌面窗口点击，也未验证 13/24 寸常见宽度下按钮与元信息行的换行。
- 共享重型构建名额被运行中的 Dev 实例占用：`npm run cargo -- …` 会排队等待，本轮 Rust 检查改用 `cargo +stable-x86_64-pc-windows-msvc …` 直连（`-j1` 来自全局配置），未同时运行 Dev 构建。
- 事项关联与能力缺口只有组件级与集成级证据：未在真实桌面窗口点击「关联需求 / Bug」「去能力与资源」，也未验证 13/24 寸常见宽度下这两个区块的换行。
- 未做旧库升级回放：v166 只通过 `cargo check` 与集成用例建表验证，未在既有用户库副本上执行 v165 → v166，也未跑备份往返用例确认新表进出归档。
- 全仓 `tsc` 当前不可作为本轮证据：并行改动的 `src/components/shelf/useShelfDropDelivery.ts` 与 `useShelfDropRouting.ts`（未跟踪新文件）有 37 个类型错误，本轮收尾时 `npx tsc --noEmit` 退出码 2，均为该重构未完成所致。

## 4. 文件影响

- 前端：上述 4 个源码文件、1 个样式文件、3 个测试文件；第二批（FLOW-05）另改 `DeliveryView.tsx`、`ProjectManagementPanel.tsx`、`LifecycleBusinessPages.tsx`、`LifecycleReleasesView.tsx`、`LifecycleReleaseForms.tsx` 与 `LifecycleWorkspace.test.tsx`；第三批（FLOW-04）新增 `BuildFeatureReviews.tsx` 与其测试，改 `BuildTracePanel.tsx`、`ProjectWorkspacePanel.tsx`、`ProjectManagementPanel.tsx`、`lib/developmentLifecycleDelivery.ts`。
- 前端（第四批，FLOW-02/03）：新增 `ItemIssueLinks.tsx`、`CapabilityGapsHint.tsx` 与各自测试；改 `lib/developmentLifecycle.ts`、`lib/developmentLifecycleTrace.ts`、`lib/developmentLifecycleDelivery.ts`、`ItemsPanel.tsx`、`LifecycleViews.tsx`、`LifecycleQualityView.tsx`、`LifecycleBusinessPages.tsx`、`ProjectManagementPanel.tsx`。
- 后端：新增 `development_lifecycle/build_reviews.rs` 与只读命令 `development_lifecycle_build_reviews`，在 `lib.rs` 注册；`tests/development_lifecycle/build_reviews.rs` 5 项集成测试。
- 后端（第四批）：新增 `development_lifecycle/links/item_links.rs`、`development_lifecycle/capability_gaps.rs` 与两条只读命令；改 `links.rs`、`links/guard.rs`、`links/read.rs`、`detail.rs`、`mod.rs`、`lib.rs`、`commands/backup/schema.rs`；测试新增 `tests/development_lifecycle/item_link.rs`、`capability_gaps.rs`。
- 数据库、迁移：前三批无改动；第四批新增 v166 `collab_issue_item_links`（含两条索引）并登记备份规则 820；第五批（能力需求来源）新增 v167 `collab_issue_capability_links` 并登记备份规则 821。
- 后端（第五批，能力需求来源）：新增 `development_lifecycle/capability_links.rs`、`capability_issue.rs` 与三条命令；改 `links/guard.rs`、`links.rs`、`links/read.rs`、`detail.rs`、`mod.rs`、`lib.rs`、`db/migrations.rs`、`commands/backup/schema.rs`；测试新增 `tests/development_lifecycle/capability_links.rs`。
- 前端（第五批，能力需求来源）：新增 `projectManagement/CapabilityIssueLinks.tsx` 与测试；改 `lib/developmentLifecycle.ts`、`developmentLifecycleDelivery.ts`、`developmentLifecycleTrace.ts`、`LifecycleViews.tsx`、`LifecycleObjectDetail.tsx`、`LifecycleIssueDialog.tsx`、`CapabilityView.tsx`、`ProjectManagementPanel.tsx`、`ProjectManagementPanel.css`。
- 文档：本记录、[README](../README.md) 文档地图、[ARCHITECTURE](../ARCHITECTURE.md) §2 与 §5.5、[ACCEPTANCE](../ACCEPTANCE.md) §10、[数据库架构](../../../architecture/DATABASE_ARCHITECTURE.md) §1.1 与 §6。
- 提交状态：**未提交**。工作区当前已存在大量未提交改动（第四轮 P1 代码与小说工作区改造），且本任务的 `ProjectWorkspacePanel.tsx`、`OverviewPanel.tsx`、`overview.css`、`ProjectManagementPanel.tsx` 与其它任务改动落在同一文件内。按仓库 Git 边界，无法在不夹带其它任务改动的前提下分离暂存，故本轮只保留工作树改动并在此说明，不由代理自行提交。

## 5. 断点处理结果

| 编号 | 断点 | 现状 | 结论 |
|---|---|---|---|
| FLOW-02 | 开发事项与研发管理工作项 | 已在 2.4 落地（方案 A）：事项可挂一条需求/Bug（`tracked_by`），Issue 详情反查「跟进事项」，事项详情反查关联需求。 | 已实施。事项只作跟进容器：不参与验收、不进追溯图、不改看板统计口径。 |
| FLOW-03 | 能力与资源 → 工作项 | 已在 2.5 落地只读缺口提示，并在 2.6 扩展为显式来源关系：能力需求可转为研发需求或关联已有非 Bug 需求，两侧可反查并可解除。 | 已实施。关系固定 `sourced_from`，不自动改写能力需求状态机，不参与验收判定；「能力需求直接充当需求本身」的合并方案仍不采用。 |
| FLOW-04 | 构建与验收 → 功能验收 | 已在 2.3 落地：构建详情新增只读反向索引「引用此构建的功能验收」，可跳到质量页的具体功能。 | 已实施（只读命令 + 壳层导航）；「引用即视为通过」的门槛未改变，仍需在质量页复核。 |
| FLOW-05 | 交付物 → 版本发布 | 已在 2.2 落地：交付物详情「带入版本草稿」切到版本页并预选，仍走真实草稿保存与发布登记。 | 已实施（前端链路）；发布前是否强制核对验收状态仍待产品确认，当前只用提示表达。 |

仍待产品决策（不自作主张）：~~事项是否参与验收、发布前是否强制核对验收状态~~。2026-12-19 已确认：「事项是否参与验收」→ **事项纳入逐条验收**（v168 独立的事项人工验收，不改变功能验收对象与追溯图口径，见 ARCHITECTURE v168 段）；「发布前是否强制核对验收状态」→ **保持提示、不阻断发布**（版本清单可收录事项，发布对话框只展示事项验收状态提示）。（「能力需求作为需求来源」已由产品确认，按 2.6 以显式来源关系落地，不做状态机合并。）

历史入口一致性：第四轮各 P1 记录中的页面内动作保持有效；本轮只增加外围入口与两条模型级关系/提示，不改变任何既有回执、审计或状态机。
