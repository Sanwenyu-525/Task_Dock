# 开发工作空间（D1）架构基线

| 字段 | 值 |
|---|---|
| 文档状态 | Current（九模块与研发生命周期） |
| 文档类型 | Architecture |
| 责任模块 | Development Workspace（D1）+ Workbench Integration |
| 最后更新 | 2026-12-19 |
| 最后源码核对 | 2026-12-19（12-14～12-16 链路断点与能力需求来源已合入；12-19 概览 Git 错误态修复） |
| 核对基准 | 2026-12-19 共享工作树 `main@b71277d`；D1、工作项 L1 与关系/质量/版本的历史基线依次为 `0e83188`、`885586c`、`439f941` |
| 关联决策 | ADR-0013（沉浸式专业工作空间模式）、ADR-0027（公共项目管理模块） |

## 1. 架构结论

采用：**统一业务宿主 + 双导航呈现 + Profile 驱动的开发领域模块 + 复用公共数据和 DevWorkbench 服务**。

开发工作空间不是一个新窗口，也不是独立项目管理系统。它是 `ProjectWorkspacePanel` 中由 `development` Profile 驱动的专业工作区。

沉浸模式只改变导航呈现，不改变 D1 的业务状态、数据源、模块切换事务或权限。

第三轮统一详情：正式项目归属的重复任务投影独立的「完成当前期次」操作，只走现有 Task 状态事务，不作为可拖到「已完成」的看板动作。归档来源调用同一 Task 上下文 IPC 的可选生命周期作用域：在单次 SQLite 读取中核验项目、计划、Task 归属，仅返回 Task 和本项目通过交接包或验收记录明确绑定的实际会话。无项目归属的全局会话链接不参与；仅有弱引用时允许读取已授权的 Task，但不返回 Agent 会话。原全局调用不传作用域，返回结构不变。

## 2. 当前组件结构

```text
WorkbenchShell
│
├── workbench_layout（用户级外壳偏好）
│   ├── route / projectId
│   ├── detailOpen / widths
│   └── workspacePresentation: global | immersive
│
├── Global Navigation
│   └── navigationRegistry + navigation_layout
│
├── Topbar
│   ├── ProjectSelector
│   ├── GlobalFeatureLauncher（沉浸态）
│   ├── PresentationToggle
│   └── GlobalSearch / QuickCreate / Window controls
│
└── RouteSlot(page:workspace)
    └── ProjectWorkspacePanel(project, immersiveMode)
        ├── resolveWorkspaceProfile(project.kind)
        ├── useWorkspaceProjectContext(projectId, profile)
        ├── resolveModuleOrder / resolveNavGroups
        ├── activeModule / switchModule / switchGroup
        ├── ProjectLayoutEditor
        ├── Global: horizontal SectionNavigation
        ├── Immersive: WorkspaceNavigation
        └── ExistingWorkspaceContent
            ├── 公共模块（BUILTIN_MODULES，壳层直接装配）
            │   ├── ProjectManagementPanel（key={project.id}）
            │   └── VisualWorkbenchPanel（key={project.id}）
            ├── D1 直接页面
            │   ├── OverviewPanel（key=dev-overview:{projectId}）
            │   ├── ItemsPanel（key=dev-items:{projectId}）
            │   ├── ProjectTaskLinksPanel
            │   └── ProjectSettingsPanel
            └── CreativeModuleHost
                └── DEV_CREATIVE_MODULES
                    ├── GitRiskPanel
                    ├── AgentsPanel
                    └── BuildTracePanel
```

九模块入口由 `workspaceProfiles.ts` 的 `DEV_MODULES` 声明：概览、研发管理、设计画布、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置。研发管理与设计画布分别沿用公共模块 ID `projectManagement` 和 `visuals`。`ProjectWorkspacePanel` 的 `BUILTIN_MODULES` 包含壳层直接渲染的入口（`overview`、`projectManagement`、`visuals`、`manuscript`、`items`、`links`、`settings`），`DEV_CREATIVE_MODULES` 注册 `git`、`agents`、`builds`。

### 研发工作项与追溯

统一详情、MCP、局部证据及下一阶段数据方案见[生命周期操作与验收](LIFECYCLE-OPERATIONS.md)。

任务交接的代码核对复用项目任务归属、交接与报告过滤、登记仓库清单和生命周期操作回执。桌面命令由 `task_execution::git_review` 提供，前端契约在 `src/lib/developmentGitReview.ts`。核对只允许主窗口和独立工作空间窗口，文件与 Git 读取在数据库写事务外执行。读回按项目、任务和可选的交接及报告过滤，归档后只可查看。

| 桌面命令 | 作用 |
|---|---|
| `development_lifecycle_git_reviews` | 返回仓库选择、候选、跳过与截断信息、读取失败原因和最近 20 条人工回执。多仓库未选择时不读候选。 |
| `development_lifecycle_preview_git_review` | 复核项目、任务、可选报告、仓库和集成任务。返回两端实际差异及 10 分钟有效的签名预览，未确认时不写入。 |
| `development_lifecycle_confirm_git_review` | 校验确认标识、操作 ID、签名和范围。重读台账与 Git，在写锁内复查任务、交接、报告及仓库归属，原子写入回执和项目事件。 |

兼容性为 Breaking Change: No。交接查询在任务及报告中新增可空的 `gitReviewCount`。未读到数量时不显示零。新增操作种类 `task_git_review`，在 `development_lifecycle_operations.result_json` 保留当次核对快照，`project_events` 只记录对象和范围标识。重放原请求返回原回执，重复事实或同一操作 ID 换参会冲突。没有新增表或迁移，不使用独立驾驶舱分支的专用关联表。

手动创建需求或 Bug 的两个桌面命令保留现有名称，限主窗口和独立工作空间窗口。新版在预览前生成 `input.clientRequestId`，调用 `development_lifecycle_preview_issue` 得到绑定窗口、作用域和候选版本的签名。明确确认后调用 `development_lifecycle_create_issue`，传入原输入及 `confirmation.previewToken`、`confirmation.confirmed`。旧版在预览时不传请求编号，创建时仍传顶层 `clientRequestId`、`previewId`、`confirmed`。两种形态不能混用。

确认事务先核对同协议回执，跨协议复用同一请求编号时拒绝重复登记。旧回执来自 `project_events`，新版通过 `development_lifecycle_operations` 重放，双方均写入一次项目创建事件。预览不写业务记录或项目事件。采纳时两个分诊入口均检查已有的有效重复关系。

从已采纳需求进入功能规划时，工作台以真实分诊历史判断入口资格，用当前需求正文和验收要求初始化新功能草稿。`development_lifecycle_create_feature` 在同一事务内写入 `planning_features`、来源关系和操作回执。复用已有功能走 `development_lifecycle_link`，提交来源与目标修订号。界面根据返回的 `link.issue`、`link.target` 和实际 Feature ID 导航；反向来源由 `development_lifecycle_object` 读取既有关系。阶段与目标日期沿用规划编辑器。

`development_lifecycle_feature_designs` 按项目根、计划和 Feature 精确读取实际设计关系，也支持在同项目分页查询候选。`development_lifecycle_feature_design_write` 接受新建或关联两种操作，校验功能修订，关联已有文档时再校验其计划与修订。新建沿用 Visual Workbench 的固定版本模板，在同一事务内写入文档、初始版本、模板来源、功能关系、审计及操作回执。幂等记录仅保存真实标识；重放会读取当前文档并核对原关系 ID。两个桌面 IPC 均为新增，Breaking Change: No。

`development_lifecycle_create_feature_task` 接收开发项目、功能实际所属计划、功能 ID 与修订、任务内容、关系和操作标识。通过 `create_task_tx`、`workspace_task_link_add_tx` 和 `add_feature_task_link_inner` 在同一写事务创建全局任务、项目归属及功能关系，同步写项目事件与幂等回执。计划范围由功能关系投影，不创建阶段、里程碑或方案关系。重试须匹配原请求摘要、当前归属及原关系 ID。新增桌面 IPC，Breaking Change: No。沿用已有表及索引，无数据库迁移。

任务执行交接通过 `development_lifecycle_task_execution` 分页读取本项目及任务的交接与工作报告，独立于 DevWorkbench 的交接包、候选轮次与验收。桌面写入经 `development_lifecycle_write_task_execution` 调用 Agent Access 业务服务，在该服务的写事务中核对任务修订、交接修订、身份和归属，并写项目事件和操作回执。通用桌面入口 `agent_access_handoff_transition` 增加 `cancel`，允许有权协调者收回失联交接。以上 IPC 为兼容扩展。各入口对开发任务的写入条件变更见[交接协议](../../agent-workspace/handoff-protocol.md)第 8 节。

待分诊队列沿用 `development_lifecycle_items`，以 `typeFilter: "triage"` 在服务端限定 Collab Issue 来源。查询先按当前项目和计划取符合条件的待处理需求与 Bug，再做分页和计数。明确的同计划有效重复关系由队列和采纳守卫共用查验。

统一详情通过 `development_lifecycle_write_issue` 的 `recordTriage` 动作采纳。服务端验证项目、计划、归档、对象 revision 和人工审阅权限，在同一事务更新 `collab_issues` 状态、优先级及影响范围，并在既有 `collab_audit` 中保存采纳依据。对象详情可选返回 `triageHistory`，只读取本计划、本对象的实际处分审计，区分空结果、截断与读取失败。历史数据结构和旧动作的 IPC 契约兼容。

研发管理上层切换工作项、目标与计划、能力与资源、交付与验收、质量与验收、版本与发布。工作项内有列表、待分诊、看板、关系图和路线图五种视图。进入待分诊或路线图时清除旧对象详情。窄内容区把类型、计划等信息收进标题下方，保留状态和详情入口。质量页只提供计划范围选择，读取旧视图偏好时忽略不再可见的具体计划编号。版本页优先呈现所选版本范围及原记录入口。

阶段列表分别显示功能和任务的完成数。阶段状态沿用已有推算顺序，有功能时按功能计算，没有功能时按任务计算。功能已全部完成、任务仍有剩余时，阶段徽标显示「功能已完成」。

`development_lifecycle_items` 用工作空间根、计划范围和筛选限定 SQLite 读事务。列表按更新时间、类型和 ID 稳定排序，游标绑定查询范围。分域计数和列表共用读事务。任务从根级关联及已有计划关系投影，按任务 ID 去重。`development_lifecycle_object` 根据类型化引用校验归属，读取摘要和已有直接关系。

两条 IPC 均可在非 Bug 的需求对象上返回 `requirementTrace`（Breaking Change: No）。同一读事务按本页需求批量读取 `implemented_by` 功能，再读取通过 `affects` 指向这些功能的 Bug。两端核验项目根，关联对象可在本项目其他计划或当前列表筛选范围以外。影响摘要包含 `open`、`triaged`、`in_progress` 和等待人工验证的 `resolved`。每条需求最多返回 20 项功能，每项功能最多返回 20 条 Bug，超过任一上限标记 `truncated`。无实现关系返回空数组，读取不可用时省略该字段。沿用已有表及关系，历史记录无需迁移。

`development_lifecycle_create_issue`、`development_lifecycle_write_issue` 和 `development_lifecycle_write_plan` 是向后兼容的新增桌面 IPC。每次在同一写事务内验证开发项目、计划归属、归档和适用的版本条件，再调用 Collab Core。审核、回归验证和方案拆解采用专门动作。既有 IPC 及数据库表继续由对应领域维护。

需求处置使用专门 Collab Core 动作：普通需求可从 `open/triaged/in_progress` 记录处理结果到 `resolved`；正常关闭时 Bug 必须为 `verified`，普通需求必须为 `resolved`。分诊拒绝仅允许 `open/triaged`，保存具体理由后写入已有 `closed`，其处置说明与审计标记为拒绝，不代表完成或验收通过。`resolved/verified/closed` 可凭理由重新打开到 `open`，旧解决说明和证据保留。关闭、拒绝、重开和明确重复关系均由具备审阅权限的本机人工确认，核对 revision、项目与计划归属并拒绝归档写入。重复必须选择同一计划内实际存在的另一条需求/Bug，保存 `duplicate` 关系，不自动关闭、合并或删除对象。普通更新仍禁止直接设置 `verified/closed/archived`。这些动作仅扩展现有桌面动作联合类型，Breaking Change: No；复用 `status/resolution`、已有关系与审计表，无数据库迁移。

`LifecycleWorkspace` 随当前根装配，读取请求在离开时失效。详情优先使用工作台公用宿主，宿主不可用时从中央工作区访问。关系图复用 GraphCanvas 展示所选工作项的局部邻接，导航沿用规划、任务与设计画布的原入口。路线图只读取已有排期和阶段依赖。

每个项目的筛选、筛选栏展开状态及列表和看板的滚动位置保存在当前设备，并按视图区分。第一次切换视图沿用当前筛选，质量视图限定为功能。沿详情中的关联对象往返使用当前项目内的类型化引用。重新读取列表时保留已加载页数。窄内容区常显搜索，可按需展开筛选。离开项目后丢弃对象选择和返回记录。

看板按项目和对象类型记住收起的列。折叠标题负责展开，标题下的独立放置区接收当前对象允许的状态操作。有效拖动打开与键盘按钮相同的领域表单，确认后才写入状态。

关系图默认展示一跳，可一次展开二跳或只展开指定分支。共享邻居仍有其他可见路径时会保留。Bug 的详情和验证动作都从同一计划与项目内读取证据，兼容历史的 `issue` 和 `bug` 两种主体标记。

列表通常使用单条联合查询。某个数据源异常时，在同一读事务中重新识别可用来源；保留可读对象，标明失败来源，并将受影响的计数标为不可用。数据源恢复后须刷新再翻页。单个对象的正文按所属领域读取，关系数据异常时在详情中单独提示。项目归属、访问权限和无效筛选仍按原契约拒绝。

桌面 IPC 使用 `development_lifecycle_` 前缀。关系与导入入口为 `link`、`unlink`、`links`、`create_feature`、`feature_task`、`graph`、`import_preview` 和 `import_commit`。功能与任务的关联沿用 Planning 表，核对两端修订；解绑还要核对原关系 ID。研发方案从 `create_plan` 创建，草稿修改和审阅经原 Collab 服务。排期和质量从 `roadmap`、`quality_queue`、`quality` 读取。人工逐项结论经 `accept` 写入。清单与复盘经 `releases` 和 `write_release` 访问；版本每页 20 条，支持通过原版本 ID 定位。Issue 详情可反查导入行和来源版本。Breaking Change: No。

v129 添加两张有类型的 Collab 关系表、操作回执和导入来源。v130 添加功能验收快照、版本清单、发布事件与复盘记录。两步均为独立事务，旧库升级后这些表为空。新增表在全量和快速备份中完整保留，旧备份按自身 registry 恢复。归档保留历史。删除实体时清除其直接关系，清单保留登记时的标题和依据。回退到旧版需要升级前的备份，单独移除新表会丢失这些历史。

Bug 回归、功能逐项验收和版本快照通过项目根、来源类型和稳定记录 ID 打开原记录。新增只读 IPC `development_lifecycle_evidence` 支持协作证据、任务交接、人工验收、功能验收历史及构建关联。桌面端核对归属后，从受管证据目录读取内容并校验入库摘要。文件缺失或校验失败会显示原因。版本的“打开原记录”读取对象当前状态，关闭后回到原版本和已展开的条目；快照继续保留保存时的内容。

新建、维护版本清单时，`development_lifecycle_release_candidates` 按项目和类型搜索交付物或构建，并返回有界分页结果。交付物按标题、路径、外部链接和证据检索；构建按构建号、仓库或备注检索，勾选项以构建关联 ID 区分同号构建。切换类型、搜索和翻页均保留已选范围。原版本读取接口仍提供最近候选。两项新 IPC 均为向后兼容的桌面接口（Breaking Change: No），无需迁移数据库。

功能验收逐项保存标准、人工结论与当时的证据摘要，并绑定需求修订、关联范围及人工指定的代码或构建快照。代码对照使用最近一次仓库探测。干净仓库重复探测同一提交可复用记录；工作树存在改动时，即使文件名相同，新探测也要求复验。已知当前提交与登记快照不符时保留历史记录。版本发布前再次比对草稿中的对象和追溯快照，变更需要用户重新核对。复盘与新建改进或缺陷共用事务。设计取舍见 ADR-0031。

**开发事项与需求/Bug 的关系（v166，2026-12-14）**：`workspace_items` 与 `collab_issues` 原本无关系字段，概览与事项页的统计无法回到具体需求。v166 新增 `collab_issue_item_links`，结构与 `collab_issue_feature_links`、`collab_issue_task_links` 对齐：`(id, workspace_project_id, issue_id, item_id, relation, created_by, created_at)`，两条索引按项目 + 事项、项目 + 需求。

- 关系由白名单决定，不由调用方声明：`links/guard.rs::relation` 对 `(_, "item")` 恒返回 `tracked_by`；需求与 Bug 共用同一关系，标签按 `kind` 区分「跟进需求/Bug」「跟进事项」。
- 写入沿用 `development_lifecycle_link` / `development_lifecycle_unlink`：校验项目根、归档拒写、两端项目归属，`expectedRevision` 对事项使用 `workspace_items.updated_at`（该表无 revision 列），幂等重放返回原关系 ID。
- 事项侧读取用窄只读命令 `development_lifecycle_item_links`（`ItemIssuesRequest{itemId, limit}`，默认 50、上限 200，多取一行判 `truncated`），直接返回 `linkId` / `issueId` / `issueKind` / `title` / `status` / `issueRevision` / `relation` / `createdAt`，前端不再自行拼两套数据。需求侧反查由 `development_lifecycle_object` 的既有关系清单承担，标题查询对 `item` 走 `workspace_items.title`。
- 口径边界：事项只是跟进容器。它不进入 `development_lifecycle_items` 的类型联合、不参与功能验收判定、不进追溯图（`detail.rs::project_item` 与 `work_items` 视图都不含事项），一个事项最多挂一条未结需求；能力、计划、版本的口径都不因该关系变化。

**能力缺口的只读提示（FLOW-03 方案 D，2026-12-14）**：`development_lifecycle_capability_gaps` 只读 `project_capability_requirements` 中 `necessity='required' AND status='open'` 的行，返回 `gaps`（默认 5 条、上限 50）、`total`（不受 `limit` 影响）与 `truncated`。门禁为 `ensure_development_project(..., false)`，归档项目仍可读。提示本身不生成 Issue、不改能力状态、不参与分诊与验收判定：能力需求有自己的 `open/resolved/waived` 状态机，并入 Collab 会产生两套状态同步。质量页顶部只在有缺口时占位，读取失败显示「暂未读取」而不是零缺口。

**能力需求作为研发需求来源（v167）**：在保留只读提示和两套状态机的前提下，增加显式来源关系 `sourced_from`（表 `collab_issue_capability_links`，唯一约束 `issue_id + capability_requirement_id + relation`）。`links/guard.rs` 的 `target_kind` 增加 `capability`，校验两端同工作区与能力需求 revision；读取层把该类关系映射为 `target.kind='capability'`，`planning_project_id` 恒为空，能力侧由只读命令 `development_lifecycle_capability_links` 反查。能力需求侧只有 `status='open'` 可写：`development_lifecycle_capability_issue_preview` / `_create` 复用分诊 `Intake` + `binding` 查重，在单事务里创建需求并写来源关联（幂等重放不重复写，失败整体回滚）；也可通过通用 link 命令把已有非 Bug 需求关联为来源。只有 `capability`、`item`、`feature`、`task` 四种目标可挂到需求；Bug 不能作为来源需求。能力需求的 `status` 不因建立或解除关联而自动改写，关联也不进入功能验收判定；只读模式隐藏全部写入口，非开发项目不渲染来源区。

**开发事项纳入逐条验收（v168，2026-12-19，产品确认）**：开发事项在「质量与验收」拥有独立的逐条人工验收，不改变功能验收对象（仍是 `planning_features`）。

- 表 `development_item_reviews`（v168，备份规则 822）：`id / workspace_project_id / item_id / item_revision / criteria_version / scope_version / code_snapshot / results_json / actor / created_at`；只追加不可覆盖。`item_revision` 仍取 `workspace_items.updated_at`（展示时间兼容）；`scope_version` 是服务端不透明 SHA-256，包含版本化域标记、真实项目/事项身份、共享事项有效 revision 与完整事项内容（父项、名称、阶段、状态、排序、元数据及创建/修改时间）。详情与质量队列使用同一口径，旧版范围摘要历史只读保留并标为待复验，不迁移或删除；`criteria_version` 为验收条目文本数组的 SHA-256。
- 写入命令 `development_lifecycle_accept_item`：项目必须活跃、事项未归档；校验 `expectedRevision` 与 `expectedScopeVersion`；适用代码或构建快照必填；验收条目 1–100 条且不可重复；结论限 `pass/fail/blocked/waived`，非通过必须填写说明。幂等重放返回原记录；冲突不落库。
- 只读命令 `development_lifecycle_item_quality` 返回事项当前范围与最多 100 条历史（多取一行标 `truncated`）；`current` 仅在记录的范围与当前事项一致时为真，否则 `stale` 并带待复验原因。
- `development_lifecycle_quality_queue` 新增项目级 `items / itemsTotal / itemsTruncated`：排除 `status='archived'` 的事项，不随计划范围筛选变化；状态口径 `unrecorded / current / stale` 与功能验收一致。事项的 `native_status.namespace='item'`。
- 前端：质量页新增「开发事项验收」区；点击进入 `LifecycleItemQualityPanel`，可登记逐条验收（列出验收条目、逐条结论与说明）并查看历史。
- 版本与发布：`development_lifecycle_release_candidates` 与 `release_manifest` 支持 `item` 候选/清单项（排除已归档事项），追溯包含关联需求/Bug 与事项验收记录。发布对话框展示清单事项的验收状态提示，**只提示、不阻断发布**（产品确认：发布前保持提示，不强制核对）。
- 口径：事项验收不替代功能或制品的逐条验收，不进入功能追溯图（图节点模型不变）。

## 3. 状态所有权

| 状态 | 唯一所有者/事实源 | 不允许的副本 |
|---|---|---|
| `workspacePresentation` | `workbench_layout.workspacePresentation` | 项目 `layout_json`、另一个持久化 state |
| 当前 route | `WorkbenchShell` / 路由契约 | `WorkspaceNavigation` 自维护 route |
| 当前项目 | `WorkbenchShell` + 项目服务 | Panel 私有 projectId 事实源 |
| Profile | `resolveWorkspaceProfile(project.kind)` | Shell 手写五类模块清单 |
| `activeModule` | `ProjectWorkspacePanel` + 项目布局 | Shell 再保存 activeModule |
| 模块顺序/显隐 | `workspace_instances.layout_json` | 新建 immersive 专属布局表 |
| 全局导航排序/显隐 | `navigationRegistry` + `navigation_layout` | GlobalFeatureLauncher 自维护另一份配置 |
| 正文草稿 | 正文编辑器和既有 flush/save 链 | 导航组件缓存正文 |
| D1 项目上下文 | `useWorkspaceProjectContext`（items / links / instance / status / error） | 卡片自行发起第二套读取 |
| D1 概览本地快照 | `OverviewPanel`（按 `projectId` 重挂） | 跨项目复用同一实例或全局缓存 |
| D1 事项本地编辑态 | `ItemsPanel`（按 `projectId` 重挂） | 跨项目保留选中、筛选、编辑或创建草稿 |
| D1 业务事实 | D1 后端、DevWorkbench 服务、只读台账 | 前端生成假状态 |

`WorkbenchShell` 只拥有工作台外壳与路由状态；`ProjectWorkspacePanel` 拥有 D1 业务状态和模块切换事务；`WorkspaceNavigation` 是纯 UI，不拥有 `activeModule`、不读写 SQLite、不调用 IPC。

## 4. Global / Immersive 有效状态

`workbench_layout` v2 增加用户级偏好：

```ts
type WorkbenchPresentation = "global" | "immersive";
```

有效沉浸态由纯函数派生：

```ts
effectiveImmersive =
  workspacePresentation === "immersive" &&
  route === "workspace" &&
  selectedProject !== null;
```

关键语义：

1. v1 用户配置升级后 `workspacePresentation` 默认 `global`。
2. 显式进入沉浸模式会持久化偏好。
3. 显式退出会持久化 `global`。
4. 临时离开 workspace 访问全局功能只让有效沉浸态变为 false，不清除用户偏好。
5. 返回 workspace 后按偏好恢复沉浸模式。
6. 无项目时不得显示有效沉浸态。
7. 模式切换不得改变项目、模块、模块顺序、隐藏模块或右栏宽度。

## 5. 导航数据流

### 5.1 Profile 导航派生

```text
project.kind
  -> resolveWorkspaceProfile()
  -> resolveModuleOrder(profile, project.layout)
  -> resolveNavGroups(profile, project.layout)
  -> activeModule validation
  -> Global horizontal nav OR Immersive WorkspaceNavigation
```

不得在 Shell 中复制 Profile 模块清单。新模块必须由 Profile 声明并由模块注册表提供实际组件。

### 5.2 模块点击

```text
SectionNavigation / WorkspaceNavigation
  -> callback
  -> ProjectWorkspacePanel.switchModule / switchGroup
  -> (if leaving manuscript) flush
  -> context.saveModule()
  -> project layout persistence
  -> activeModule render
```

所有导航呈现必须走同一事务。方向键只移动焦点，不自动切换模块。`WorkspaceNavigation` 不允许直接修改 `localModule`、`context.saveModule` 或调用 IPC。

### 5.3 全局功能召回

`GlobalFeatureLauncher` 应从 `navigationRegistry`、`navigation_layout`、`openEntry` / `goRoute` 派生菜单。

不得：

- 手写第二份全局功能 ID 列表。
- 把 D1 专业模块加入全局 `navigationRegistry`。
- 绕过现有 `TabLeaveGuard`。
- 临时访问全局功能时清除沉浸偏好。

当前 `ProjectWorkspacePanel` 已挂接 `WorkbenchPageDetail` 右侧上下文宿主。D1 在该宿主中主要展示项目类型、当前模块、布局等通用事实，不是完整的开发专业上下文；收藏、工作空间范围搜索和对象级导航仍按 P2 实际状态表达。

### 5.4 顶栏搜索与模式开关几何

第二轮已修复 `.wb-topbar-mode` 与绝对定位搜索框的命中区重叠：

- 搜索框左锚点改为 45%（1100–1399）与 55%（1400 及以上），标签文字在 1399 以下隐藏。
- 960 / 1100 / 1200 / 1280 / 1400 / 1440 实测无几何重叠。
- 该修复只针对共享呈现层，不改变导航或业务状态所有权。

### 5.5 研发管理子视图定位（2026-12-14）

概览等外围页面回到研发链路时，只提交一次「视图定位请求」，不复制研发管理的视图状态：

```text
OverviewPanel 的流程入口
  -> onOpenManagementView(view)
  -> ProjectWorkspacePanel.openManagementView
  -> switchModule("projectManagement")   // 未保存守卫、布局保存、项目仍为当前
  -> setManagementViewRequest({ token, view })
  -> ProjectManagementPanel 仅在 token 变化时切子视图
```

约束：

- 请求由壳层持有；切换项目立即清空，避免旧请求在重挂后重新定位。
- 只有 `switchModule` 返回成功且项目未变才下发，切换被守卫取消时不得残留错误视图。
- 同一 token 不重复消费：用户手动切回其它页签后，重渲染不得把视图拉回请求值。
- 视图集合以 `ProjectManagementView` 为唯一事实源；非开发项目忽略 `workItems` / `quality` / `releases`。
- 外围页面不得直接调用 `setView` 或写入研发管理筛选、对象选择；入口只承担导航。
- 概览入口在当前宿主未注入回调时不渲染，不使用「看起来可点」的假入口。

页面内的同类单向请求（交付物 → 版本草稿）：

```text
DeliveryView 交付物详情「带入版本草稿」
  -> ProjectManagementPanel.setReleaseDraft({ token, items })
  -> setView("releases")                      // 同一面板内切页签
  -> LifecycleReleasesView 按 token 消费一次  // draftSeed + openNewDraft
  -> LifecycleReleaseEditor(initialItems)      // 草稿已选 = 草稿项 ∪ 预选项
```

- 预选项只进入「新版本草稿」的版本范围，仍必须填版本号并保存；发布仍是独立的事后登记动作。
- 预选不持久化：关闭编辑器、重新点新建、切项目都清空，避免被误读成默认选中。
- 只有开发项目且 `readOnly` 为假时渲染入口；非开发项目不暴露版本发布能力。

另一条单向请求（构建 → 功能验收），由壳层转发、研发管理解析：

```text
BuildTracePanel 构建详情「引用此构建的功能验收」
  -> development_lifecycle_build_reviews(workspaceProjectId, devProjectId, buildId)   // 只读
  -> 每个功能只取最新一次引用 + reviewCount，附记录时点版本与当前版本
  -> 「在质量与验收中核对」-> 壳层 openManagementView("quality", featureId)
  -> ProjectManagementPanel.viewRequest 解析成 qualityTarget -> 质量页打开该功能
```

- 反向索引只读 `development_feature_reviews.results_json` 的 `$[0].artifact`，不重算范围、不重读证据；`revisionMatches` / `criteriaMatches` 只作「记录时点 vs 当前」的漂移提示，不下「仍有效」结论。
- 构建所属仓库不唯一（同一仓库根对应多个开发项目）时不发请求，明确提示无法反查，不猜仓库。
- 单页 20 个功能，超出用 `truncated` 明示范围不完整；`unreadable` 表示有记录缺完整制品快照。
- 未注入回调的宿主不渲染跳转按钮；入口只承担导航，写权限仍由质量页判定。

质量页顶部的能力缺口提示（FLOW-03 方案 D）是同一面板内的单向导航：`CapabilityGapsHint` 只读取 `development_lifecycle_capability_gaps`，点击「去能力与资源」调用注入的 `onCapability`，由壳层 `setView("capability")` 切页签。提示不携带对象选择、不写能力状态、不生成 Issue；宿主未注入回调时不渲染入口，读取失败时保留提示位但明确「暂未读取」。反向来源链路落在开发项目的能力需求详情（`CapabilityIssueLinks`，仅 `isDevelopment` 传入 `onOpenIssue` 时渲染）：展示「来源需求」列表、可打开来源需求详情或解除关联；`open` 状态提供「转为研发需求」（打开 `LifecycleIssueDialog`，预填功能需求草稿并声明来源）与「关联已有需求」（排除已归档与 Bug），`resolved/waived` 仅保留历史与解除；点击来源需求经壳层 `setFeedbackTarget` 切到 `workItems` 并定位详情。

## 6. 数据流

### 6.1 D1 领域命令

```text
GitRiskPanel / AgentsPanel / BuildTracePanel
  -> development/ipc.ts
  -> creativeInvoke()
  -> dws_* Tauri command
  -> development_workspace.rs
  -> SQLite / dev_workbench service / Git read-only / tmp integration ledger
```

### 6.2 任务关联

```text
ProjectWorkspacePanel links -> workspace_task_links -> existing tasks
D1 evidence association     -> dws_task_links       -> repo/task/handoff/build/acceptance
```

`workspace_task_links` 是通用项目任务关联；`dws_task_links` 是开发证据关联。不能因为两者都有 `taskId` 而合并。

### 6.3 构建追溯与人工验收

- 每个关联仓库可以提供自己的 `tmp/integration` 台账。
- 可显式指定 `ledgerDir`。
- 多来源解析时必须保留来源仓库信息。
- 台账只读，不触发构建。
- 解析维持文件大小、数量和总预算上限。
- `dws_build_trace` 的 DTO 以 camelCase 返回，包含 `acceptanceError`、`acceptanceRecordsTruncated`、`acceptanceTasksCovered`、`acceptanceTasksTotal`。

构建提交核对沿用项目登记仓库、集成台账和本机 Git。兼容性为 Breaking Change: No。没有新增数据表或迁移。

- `dws_build_trace` 的构建行新增可空的 `ledgerDigest`，覆盖仓库标识、登记路径及构建 JSON 内容。显式指定的无归属台账不签发摘要。读取列表时不逐行启动 Git。遇到构建目录和内部编号不符，跳过该项并报告来源异常。新旧任务数组分别按对象编号或字符串读取。
- `dws_build_commit(projectId, devProjectId, buildId, ledgerDigest)` 只接受主窗口和工作空间窗口的标识查询。服务端核对当前项目仓库归属，从原目录重读构建并比对摘要。随后按快照编号读同一台账的快照，以禁用替换对象和按需拉取的只读 Git 核对登记根与完整提交。文件和 Git 访问均在数据库事务外，返回前再次核对仓库归属。
- 返回原请求身份及 `verification`，包含判定和理由、构建声明、快照编号及提交、Git 对象的完整编号、标题、时间和核对时间。已变更的构建记录需要刷新列表。核对受限时原始构建状态仍独立可读。归档项目允许只读核对。
- `development_lifecycle_evidence` 按明确的构建关联行 ID 打开原记录，共用核对逻辑并可选返回 `buildCommitVerification`。历史关联未指定仓库时保留原有读取行为，但不能给出已核验结论。

#### 制品测试记录

沿用项目登记仓库、只读集成台账、原始快照和本地提交核对。前端经 `artifactTestApi.ts` 调用，后端在 `development_lifecycle::artifact_tests` 处理，限本机主窗口和工作空间窗口。兼容性为 Breaking Change: No。

| 桌面命令 | 行为 |
|---|---|
| `development_artifact_tests({ target })` | 目标由项目、登记仓库、构建号、台账摘要与制品名组成。读取当前文件、可选来源目录和最近 20 条已确认记录。当前文件不可核验时历史仍能查看。 |
| `development_artifact_test_preview({ selection })` | 在目标上加执行目录名。复核文件与报告，返回选中断言、结果口径、清单及报告原始字节摘要和 10 分钟有效的进程签名。无业务写入。 |
| `development_artifact_test_confirm({ request })` | 要求原选择、预览签名、操作 ID 和明确确认。提交前重读文件和测试证据，写事务内再次验证仓库归属与项目可写性，原子保存操作回执和项目事件。 |

回执沿用 `development_lifecycle_operations`，操作种类为 `artifact_test_import`。事件只保存标识、摘要与计数。相同请求重放返回已保存记录，同一构建与制品再次关联相同报告字节会被拒绝。完整日志和制品不复制进数据库，无新增迁移。报告签名用于防止确认过期或变更的预览，不能证明外部运行器实际调用了哪个制品。清单格式与证据限制见制品测试实施记录。

#### 失败用例关联 Bug

桌面窗口经 `failureBugApi.ts` 调用 `artifact_tests::failure_bugs`。兼容性为 Breaking Change: No。`development_artifact_tests` 增量返回 `failureBugCounts`，按可见执行、断言全名统计当前项目内仍存在的关联 Bug。桌面端不接收调用方声明的执行状态。

| 桌面命令 | 约束与结果 |
|---|---|
| `development_failure_bugs({ failure })` | `failure` 由 `workspaceProjectId`、`runId`、`assertionName` 组成。按执行回执的操作 ID 和唯一断言全名查验失败，返回关联时间、Bug 当前状态、修复说明与有效的人工验证证据。 |
| `development_bug_failures({ workspaceProjectId, bugId })` | 按真实 Bug 归属反查执行、仓库、构建、提交、制品和外部报告摘要。已不可用的执行或仓库单独计数。双向最多各读最近 50 条，超出标记截断。 |
| `development_failure_bug_link({ request })` | 提交 `failure`、`planningProjectId`、`bugId`、`expectedRevision`、`operationId` 和 `confirmed: true`。事务内核对项目、仓库、计划、Bug 类型与版本。重复请求重放，换键重复绑定返回冲突。 |
| `development_failure_bug_preview({ failure, planningProjectId, input })` | 仅接受 Bug。复用手工录入的同计划查重、10 分钟签名与只读事务，摘要额外包含失败引用和原始执行快照。 |
| `development_failure_bug_create({ failure, planningProjectId, input, confirmation })` | 复验窗口、来源、原输入、计划和候选，`confirmation` 含预览签名和明确确认。新 Bug 与关联在同一写事务完成。原请求可按 `clientRequestId` 重放，普通录入与本入口的预览和回执不可互换。 |

关联保存在 `development_lifecycle_operations` 的 `artifact_failure_bug_link` 回执，另记项目事件与协作审计。执行仍由 `artifact_test_import` 回执持有，Bug 仍由 `collab_issues` 持有。复用既有表，无迁移。删除计划后不再把已删除 Bug 计入活动关联，历史事件保留。详见实施与验收。

#### 功能版本与制品人工验收

沿用桌面命令与 `development_feature_reviews`，不新增表、迁移或自动验收。Breaking Change: No（输入、返回结构增量扩展）。有构建关联时通过条件收紧，旧客户端仅提交手填快照和一般证据会收到校验错误，须更新后选择执行。历史 `results_json` 仍可读取。旧版范围摘要无法证明功能内容、步骤与仓库归属，首次按新版读取需重新核对。

| 命令 | 读取或写入约束 |
|---|---|
| `development_lifecycle_quality` | 功能所属计划和项目验证后返回 `requiresArtifact`、`artifactRuns`、`runsTruncated`。通过功能任务关系、同项目任务构建关联的显式仓库 ID 与构建号，查找操作者已保存的测试执行。按执行去重后最多提供最近 20 次，默认仓库回退不能成为验收依据。 |
| `development_lifecycle_accept` | 仍须带 `operationId`、`expectedRevision`、`criteriaVersion`、`scopeVersion`、`codeSnapshot` 与逐项 `results`。制品模式追加 `artifact { buildLinkId, runId, digest }`，快照必须等于完整提交。绑定断言时 `evidenceKind=artifact_test`、`evidenceId=runId`、`assertionName` 为原始全名。事务外核对台账、Git、制品字节和报告，写事务内重查修订、范围、归档和同一执行。验收和操作回执一同提交，相同请求重放返回原记录 ID。 |
| `development_lifecycle_quality_queue` | 返回功能修订、验收修订、制品名、失效原因。最新记录按相同规则判定，状态为未登记、当前、待复验或超出本页文件核验额度的 `unverified`。Agent 只读摘要同样复查，不能据此执行验收。 |

一个验收记录只绑定一次执行。为兼容既有结果数组，首项附带共用的 `artifact` 元数据快照，每项分别保存断言全名、实际状态和人工结论。历史详情与版本清单读取登记时的内容。功能范围摘要涵盖修订外可独立变化的字段与步骤次序，任务构建关联计入任务、仓库和构建 ID。核对文件只在单次读取中复用，一次读取按不同制品累计最多 1 GiB。超过额度的候选标为 `verificationPending`，提交时总是重新核验。详见操作与验收。

#### 版本与实际交付文件

沿用 ADR-0031 的清单快照与追加事件。Breaking Change: No（IPC 结构增量扩展）。有构建关联的登记校验收紧，旧客户端须更新后重新保存并确认草稿。历史版本仍能读取，缺少制品信息时不回填。无表结构变化或迁移。旧客户端编辑含绑定的草稿可能丢失新字段，应在当前版本维护。

| 命令 | 约束 |
|---|---|
| `development_lifecycle_releases` | 功能清单项按保存时的内容返回可选的 `requiresArtifact`、`review`。快照保留验收 ID、功能修订、验收人和时间、标准版本、逐条断言与说明，以及 P1-11 的完整 `artifact`。旧的追溯文字只供查阅。 |
| `development_lifecycle_write_release` | 仅本机主窗口和工作空间窗口。创建和编辑以 `items[].reviewId` 指定功能验收，后端从本项目重建快照。发布时对绑定清单追加 `approval { confirmed: true, files: [{ name, bytes, sha256 }] }`，文件三元组去重后必须与快照严格相等。撤回无须文件或发布授权。 |

交付副本由桌面 UI 选择并在确认提交前复读，原件、构建台账、提交、测试清单和报告由后端在写锁外核对。写事务复核项目、版本修订、功能范围、最新验收、逐项通过依据及相同清单。登记事件、版本状态、项目核对事件 `development_release_artifacts_confirmed` 和幂等回执同时提交。项目事件保存发布事件 ID、草稿修订、操作 ID 与文件三元组。相同请求重放返回已保存 ID，换内容复用操作 ID 会冲突。历史查看和撤回不依赖原件仍可用。详见版本制品操作与验收。

#### DevWorkbench 任务人工验收查询

| 层次 | 上限/行为 |
|---|---|
| 参与追溯的任务 | 最多 20 个；任务 ID 先去重再稳定排序 |
| 单个任务读取 | 最多读取 101 条，用于识别「超过 100 条」 |
| 全局展示 | 最多返回 100 条，按 `created_at DESC, id ASC` 排序 |
| 截断标志 | 单任务超过 100 条或全局超过 100 条，任一发生都为 true |
| 读取失败 | 单任务失败不影响其他任务；错误按 `taskId` 聚合到 `acceptanceError` |
| 覆盖语义 | `covered` 只统计成功读取的任务，`total` 保留识别出的关联任务总数 |

公共查询实现位于 `src-tauri/src/commands/dev_workbench.rs::dev_acceptance_record_list_impl`。SQL 排序为 `ORDER BY created_at DESC, id ASC`，确保同一时间戳下 LIMIT 边界稳定。D1 的 `dws_build_trace_impl` 复用该实现，不复制第二套验收 Repository。

前端 `BuildTracePanel` 在 `acceptanceRecordsTruncated=true` 时必须显示「单任务/整体读取上限」说明；在 `acceptanceError` 存在且记录为空时，不得显示「暂无人工验收记录」。

### 6.4 Git 探测

- 使用既有只读 Git 探测能力。
- 只读取分支、HEAD、status、Worktree 等事实。
- 读取失败与零改动必须区分。
- 本机探测快照不能冒充人工验收历史。

## 7. 概览错误态

开发概览的业务数据来自 `useWorkspaceProjectContext`。状态语义固定为：

| 状态 | items/links | UI 行为 |
|---|---|---|
| `loading` | 尚未就绪 | 显示加载状态，不显示 0 或「暂无」 |
| `ready` | 空集合 | 显示真实空态 |
| `ready` | 有数据 | 正常显示 |
| `error` | 无历史数据 | 显示读取失败原因和重试 |
| `error` | 保留上次成功数据 | 显示旧数据，并标记「上次成功数据；本次刷新失败」 |

重试只允许调用 `context.reload()`；不得新增独立查询、缓存或错误恢复服务。

概览内由 `OverviewPanel` 独立读取的数据源（Git 风险探测、构建台账、计划快照）沿用同一语义：失败不清空上次成功结果，也不把旧数据伪装成当前值。Git 风险刷新失败时保留上次探测字段，在卡片内显示「Git 探测失败：…」警示条与重试，并提供「刷新仓库状态」主动刷新；只有从未成功读取时才显示全部「未读取」。构建台账与计划快照的失败态仍按各自卡片显示原因并支持重试。

加载口径：

- 只有关联了开发项目且 `devStatus === "ready"` 时才触发 `dws_git_risk_probe`；未关联或开发项目加载中不探测工作目录，避免把非仓库目录当仓库探测并造成「未关联」与「正在读取仓库状态」并存的矛盾。
- 风险探测使用 `--untracked-files=normal`（`probe_detailed_fast` / `probe_detailed_exact_fast`），未跟踪目录折叠为单个目录条目；台账任务路径重叠按目录前缀匹配，不再使用会在大仓库输出数十 MB 的 `-uall` 探测。
- 计划、构建台账、Agent 接续与仓库状态在首帧及数据未返回前都保持加载态，不用空态或「未读取/不完整」文案闪回；加载期间导航、卡片入口与最近事项表体占位仍可点击，不阻塞切换页面或新建事项。

## 8. 项目切换状态隔离

### 8.1 组件身份规则

项目切换时，跨项目业务状态必须随项目身份销毁，而不是等待下一次请求返回再覆盖：

- `OverviewPanel`：`key={`dev-overview:${devPageProps.projectId}`}`。
- `ItemsPanel`：`key={`dev-items:${devPageProps.projectId}`}`。
- 公共 `ProjectManagementPanel` / `VisualWorkbenchPanel`：`key={project.id}`。

key 只负责销毁组件实例和本地状态，不替代请求代次保护。`OverviewPanel` 的 `seqRef` 与 `mountedRef` 继续保留，用于拦截同一实例内的迟到响应；项目归属校验（`plan.project.id !== projectId`）继续作为第二道防线。

### 8.2 OverviewPanel 数据源状态

Git、构建、交接、项目计划等数据源各自持有 `loading / error / data`，不得共用一个 loading 或错误字符串。切项目后旧快照在新请求完成前必须为空，而不是继续展示。

无关联任务时，handoff 查询不再直接 `return`，而是清空 `handoff`、`loadingHandoff` 和 `errorHandoff`；从有任务切到无任务、或解除关联后，首帧不得显示旧交接包。失败状态必须保留错误原因；不得用空数组或上一项目数据伪装成「暂无」。

### 8.3 ItemsPanel 本地状态

`ItemsPanel` 的 `selectedId / query / stageFilter / statusFilter / sort / drawerClosed / composer / editing / editTitle / editStage / editStatus` 均为项目内 UI 状态。切项目必须清空，避免旧项目事项 ID 在新项目形成空白详情、旧创建表单进入新项目或跨项目写入。事项模型、revision、父子关系和保存服务不变。

## 9. 共享文件修改边界

D1 自有文件优先：

- `src/workbench/creative/development/`
- `src-tauri/src/commands/development_workspace.rs`
- 对应 D1 测试
- D1 专题文档

以下属于共享架构文件，修改前必须由集成负责人确认唯一写入者：

- `src/workbench/WorkbenchShell.tsx`
- `src/workbench/workbench.css`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/ProjectWorkspacePanel.css`
- `src/workbench/WorkspaceNavigation.tsx`
- `src/lib/workbenchLayout.ts`
- `src/components/ui/SectionNavigation.tsx`
- `src/components/ui/section-navigation.css`
- `src/workspace/workspaceProfiles.ts`
- `src/lib/bridge.ts`
- `src-tauri/src/lib.rs`
- `src-tauri/src/db/mod.rs`
- `src-tauri/src/commands/backup.rs`

除非本轮确认存在共享层缺陷，否则 D1 修复不应顺手重构这些文件。

## 10. 架构红线

1. 不创建五套工作空间外壳。
2. 不在 Shell 复制 `activeModule`。
3. 不创建第二份全局导航注册表。
4. 不把项目模块布局写进 `workbench_layout`。
5. 不把用户级呈现偏好写进 `workspace_instances.layout_json`。
6. 不绕过 `switchModule` / `switchGroup` / 正文 flush。
7. 不创建第二套任务、Agent、Git、构建或验收系统。
8. 不把 Agent completed 等同于人工验收通过。
9. 不把 Git 风险提示转成未经定义的风险评分。
10. 不将部分/失败数据伪装为完整、零值或「暂无数据」。
11. 不在项目切换后复用上一项目的概览快照、事项选择或编辑草稿。
12. 不新增跨项目共享的 D1 前端全局缓存。
