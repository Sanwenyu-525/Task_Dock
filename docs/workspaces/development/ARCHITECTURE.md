# 开发工作空间（D1）架构基线

| 字段 | 值 |
|---|---|
| 文档状态 | Current（九模块导航与项目切换隔离后） |
| 文档类型 | Architecture |
| 责任模块 | Development Workspace（D1）+ Workbench Integration |
| 最后更新 | 2026-12-03 |
| 最后源码核对 | 2026-12-03 |
| 核对基准 | `main@0e83188`（本轮工作树基线；含其他并行任务未提交改动） |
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

九模块入口由 `workspaceProfiles.ts` 的 `DEV_MODULES` 声明：概览、项目管理、可视化、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置。`ProjectWorkspacePanel` 的 `BUILTIN_MODULES` 只包含壳层直接渲染的入口（`overview`、`projectManagement`、`visuals`、`manuscript`、`items`、`links`、`settings`）；`DEV_CREATIVE_MODULES` 只注册 `git`、`agents`、`builds` 三个 D1 专业模块。公共项目管理与可视化不得下放为 D1 专业模块。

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
