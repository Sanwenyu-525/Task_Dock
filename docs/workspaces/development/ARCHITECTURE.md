# 开发工作空间（D1）架构基线

| 字段 | 值 |
|---|---|
| 文档状态 | Current（九模块与研发生命周期） |
| 文档类型 | Architecture |
| 责任模块 | Development Workspace（D1）+ Workbench Integration |
| 最后更新 | 2026-12-06 |
| 最后源码核对 | 2026-12-06（工作项、关系、排期、验收、版本与复盘） |
| 核对基准 | D1 基线 `main@0e83188`；工作项 L1 从 `main@885586c` 开始，关系、质量与版本部分从 `main@439f941` 的共享工作树继续实施 |
| 关联决策 | ADR-0013（沉浸式专业工作空间模式）、ADR-0027（公共项目管理模块） |

## 1. 架构结论

采用：**统一业务宿主 + 双导航呈现 + Profile 驱动的开发领域模块 + 复用公共数据和 DevWorkbench 服务**。

开发工作空间不是一个新窗口，也不是独立项目管理系统。它是 `ProjectWorkspacePanel` 中由 `development` Profile 驱动的专业工作区。

沉浸模式只改变导航呈现，不改变 D1 的业务状态、数据源、模块切换事务或权限。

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

研发管理使用两级页签。上层切换工作项、目标与计划、能力与资源、交付与验收；工作项内的视图导航与搜索、创建、导入分行。工作项列表在窄内容区把类型、计划等信息收进标题下方，保留状态和详情入口。计划、能力和交付以清单定位详情；关系图始终保留中心对象，路线图区分已排程与待排程。质量页优先呈现当前验收状态和证据，版本页优先呈现所选版本范围及原记录入口。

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

功能验收逐项保存标准、人工结论与当时的证据摘要，并绑定需求修订、关联范围及人工指定的代码或构建快照。代码对照使用最近一次仓库探测。干净仓库重复探测同一提交可复用记录；工作树存在改动时，即使文件名相同，新探测也要求复验。已知当前提交与登记快照不符时保留历史记录。版本发布前再次比对草稿中的对象和追溯快照，变更需要用户重新核对。复盘与新建改进或缺陷共用事务。设计取舍见 [ADR-0031](../../adr/0031-development-lifecycle-trace-and-release.md)。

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

人工验收查询的完整契约：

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
