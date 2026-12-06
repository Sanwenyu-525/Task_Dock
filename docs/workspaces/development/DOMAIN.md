# 开发工作空间（D1）领域说明

| 字段 | 值 |
|---|---|
| 文档状态 | Current（九模块与研发生命周期） |
| 文档类型 | Workspace Domain Specification |
| 工作空间类型 | `development` |
| 责任模块 | Development Workspace（D1） |
| 最后更新 | 2026-12-06 |
| 最后源码核对 | 2026-12-06（研发工作项、人工处置、证据与版本反馈） |
| 核对基准 | D1 基线 `main@0e83188`；L1 从 `main@885586c` 的共享工作树实施 |

## 1. 领域定位

开发工作空间服务于希望把软件项目开发过程托管在 Task Dock 中的用户。

核心任务：

1. 查看开发项目进度和下一步事项。
2. 了解一个或多个关联仓库的 Git / Worktree 事实和风险提示。
3. 追踪 Agent 交接包、执行轮次和人工验收记录。
4. 汇总现有构建台账、快照、日志和产物信息。
5. 将全局任务与开发项目、仓库、交接包、构建和验收证据建立关联。
6. 管理开发项目配置、仓库登记和公共项目资源。

开发工作空间不是 IDE、Git 客户端、CI/CD 执行器，也不是另一套 Agent 运行管理系统。它组织和追溯已有系统的事实，不复制这些系统的执行职责。

## 2. 领域边界

| 边界 | 归属 | 说明 |
|---|---|---|
| 项目身份、创建、归档、删除 | 公共项目中枢 | `workspace_projects` 是项目根 |
| 项目事项 | 公共项目工作空间 | `workspace_items`，D1 不另建事项表 |
| 全局任务本体 | 任务系统 | D1 不复制任务 |
| 项目 ↔ 全局任务通用关联 | 公共项目工作空间 | `workspace_task_links` |
| 开发仓库登记 | DevWorkbench 基础设施 | `dev_projects` |
| Agent 交接包和人工验收 | 既有 DevWorkbench | `dev_handoff_packs`、`dev_acceptance_records` |
| D1 证据关联 | 开发工作空间 | `dws_task_links` |
| Git 探测快照 | D1 后端 | `dws_workspace_probes`，本机瞬时事实 |
| 构建台账 | 既有集成流程 | 只读解析仓库 `tmp/integration` |
| 导航与沉浸模式 | 公共工作台 | D1 只提供 Profile 和模块 |

### 2.1 四张核心表不能互相替代

| 表 | 语义 | 边界 |
|---|---|---|
| `workspace_projects` | 五类 Profile 共用的项目根 | 项目身份、类型、状态、根目录和布局入口 |
| `workspace_items` | 项目事项 | 事项标题、阶段、状态、排序和元数据；不按 Profile 另建事项表 |
| `workspace_task_links` | 通用任务关联 | 项目与全局任务之间的弱引用；不复制任务本体 |
| `dws_task_links` | D1 开发证据关联 | 项目与仓库、任务、交接包、构建、验收记录之间的显式证据关联 |

`workspace_task_links` 和 `dws_task_links` 都含 `task_id`，但前者是项目级通用关联，后者是 D1 证据链；不能合并，也不能用其中一张表推导另一张表的存在。

## 3. 九个导航模块

D1 导航共九个入口。「研发管理」「设计画布」沿用五类 Profile 共用的项目管理和可视化模块，其余为 D1 专业或项目级页面。

| 顺序 | 模块 ID | 页面 | 归属 | 主要职责 | 主要数据 |
|---|---|---|---|---|---|
| 1 | `overview` | 概览 | D1 直接页面 | 汇总进度、事项、Git、Agent、构建和任务入口 | 项目上下文、事项、任务关联、探测/Agent 摘要 |
| 2 | `projectManagement` | 研发管理 | 公共模块 | 工作项、目标与计划、能力与资源、交付与验收 | Collab 需求与方案、规划功能、任务、`ProjectHubSnapshot` |
| 3 | `visuals` | 设计画布 | 公共模块 | 项目可视化工作台与画布入口 | 可视化文档、画布与产物 |
| 4 | `items` | 开发事项 | D1 直接页面 | 管理事项、阶段、状态、搜索与筛选 | `workspace_items` |
| 5 | `git` | 仓库与风险 | D1 专业模块 | 展示仓库、分支、HEAD、改动文件、Worktree 和风险提示 | `dev_projects`、Git 只读探测、`dws_workspace_probes` |
| 6 | `agents` | Agent 接续 | D1 专业模块 | 展示交接包、Agent 完成轮次和人工验收记录 | `dev_handoff_packs`、Agent 轮次、`dev_acceptance_records` |
| 7 | `builds` | 构建与验收 | D1 专业模块 | 只读展示构建台账、快照、日志、产物和人工验收 | `tmp/integration`、`dws_task_links`、`dev_acceptance_records` |
| 8 | `links` | 任务关联 | D1 直接页面 | 关联和解除关联全局任务 | `workspace_task_links`、任务系统 |
| 9 | `settings` | 设置 | D1 直接页面 | 编辑项目元数据、关联仓库、资源和能力说明，归档/删除项目 | `workspace_projects`、`dev_projects`、`workspace_resource_links` |

装配边界以源码为准：

- `workspaceProfiles.ts` 的 `DEV_MODULES` 声明上述九个入口及顺序。
- `ProjectWorkspacePanel` 的 `BUILTIN_MODULES` 包含 `overview/projectManagement/visuals/manuscript/items/links/settings`；`manuscript` 属于小说 Profile，不在 D1 导航中。
- 公共 `ProjectManagementPanel` 与 `VisualWorkbenchPanel` 由 `ProjectWorkspacePanel` 直接渲染，并使用 `key={project.id}`；它们不属于 `DEV_CREATIVE_MODULES`。
- `DEV_CREATIVE_MODULES` 只注册 `git`、`agents`、`builds` 三个 D1 专业模块。

## 4. 关键业务规则

### 研发工作项

- 默认打开列表，查询本项目根下的非归档计划及根级任务。可切换当前计划、全部历史计划或指定计划。新建需求和 Bug 必须写入明确选择的计划。没有可写计划时从「目标与计划」建立或恢复计划。
- 列表支持跨类型多选，复制时保留项目、计划、对象类型与对象 ID，导出的 JSON 只包含勾选记录。看板只展示当前对象实际允许的状态操作；重新打开和正常关闭都需先填写理由，再确认提交。
- 需求与 Bug 共用 Collab Issue。功能需求和规划功能各自保留原身份，任务继续使用任务域状态。列表、看板和详情读取原生状态、优先级、已有跨域关系及查询覆盖范围。
- 归档对象可读。人工验证 Bug 须先记录修复，再选择同一 Bug 的证据。方案审阅和拆解沿用协作中心规则。功能和任务从详情进入原编辑器。
- 需求可关联多个功能，Bug 可关联受影响的功能及多个修复任务。技术债可直接关联处理任务并登记验证记录。创建功能并关联使用同一个事务，原始需求继续保留。
- 列表、看板和需求详情按实现功能展示名称与原生状态，在对应功能下列出仍待处理或待人工验证的关联 Bug。已记录修复的 Bug 显示“已修复 · 待验证”。用户可打开功能或 Bug 并返回来源需求。没有实现关系、关联读取失败和只读取到部分关系分别提示。
- 路线图按阶段起止、里程碑和功能目标日期、任务截止日期分组。质量视图按功能汇集交接、构建、人工验收和相关需求证据。验收者须给出适用代码快照，逐项选择结论，通过项需要可核对的证据。
- 软件版本有草稿、已登记发布、已撤回三种状态。清单收录功能、Bug、构建和交付物。人工登记记录目标、方式和凭据。发布后可将一次复盘转为带原版本引用的改进或 Bug。

### 4.1 概览

- 只展示真实可读取的数据。
- 明确区分四种状态：loading、ready 且为空、ready 且有数据、error。
- error 且没有历史数据时显示失败原因和重试入口，不显示「暂无事项」或「暂无关联任务」。
- error 但保留上次成功数据时，允许展示旧数据，但必须标记为「上次成功数据；本次刷新失败」。
- 重试复用 `WorkspaceProjectContext.reload()`，不建立第二套读取流程。
- 不把「未读取」显示为零。

### 4.2 仓库与风险

- Git / Worktree 探测只读。
- 目录失效、Git 不可用、非仓库、改动清单读取失败必须与「零改动」区分。
- 变更文件和风险条目在各自的卡片内滚动，标题与筛选留在滚动区外。变更文件可按状态和路径筛选，搜索范围为本次探测返回的文件；点选文件后在列表下方查看详情。
- 后端 level 是 `info` / `warn`，UI 不得擅自映射成没有依据的中/高风险分值。
- 不提供 reset、stash、clean、checkout、merge、push 等写操作。
- 探测快照不是验收历史。

### 4.3 Agent 接续

- Agent `completed` 仅表示 Agent 自述完成。
- 只有 `dev_acceptance_records` 中真实存在的人工记录才能表示人工验收结论。
- 交接包、Agent 轮次和人工验收记录必须分开表达。
- 任务切换时清除旧数据并防止旧异步请求覆盖新任务。
- 读取失败必须可见，不能静默变成「暂无记录」。

### 4.4 构建与验收

- `tmp/integration` 台账只读解析，不启动构建。
- 多仓库台账必须保留来源仓库信息。
- 构建状态必须联合状态字符串和退出码判断。
- 成功别名为 `succeeded` / `success`，失败别名为 `failed` / `failure`；成功 + 非零退出码、失败 + 零退出码、未知状态 + 零退出码均不得显示绿色成功。
- 未知状态、缺少退出码、状态与退出码冲突均不能显示绿色成功。
- 人工验收记录读取失败或被截断时必须明确告知用户。
- `dws_build_trace` 的验收查询必须保留两层上限：任务数上限 20；单任务读取上限 100 条、全局展示上限 100 条。
- 单任务读取超过 100 条或全局聚合超过 100 条，`acceptanceRecordsTruncated` 都必须为 true。
- `acceptanceTasksCovered` 表示成功读取的任务数；`acceptanceTasksTotal` 表示识别出的关联任务总数，二者不能因截断被伪造成相等。
- 单个任务读取失败不能丢掉其他任务的可读记录，错误按 taskId 通过 `acceptanceError` 返回。

### 4.5 项目切换隔离

- 概览和事项面板以项目 ID 作为组件身份；切项目立即销毁旧本地状态，不等待新请求返回后覆盖。
- 概览的 Git、构建、交接、计划各自管理 loading / error / data；旧项目请求不得覆盖新项目。
- 无关联任务时，概览必须清空交接记录、加载态和错误；不能显示上一任务的交接包。
- 查询失败必须显示失败原因，不能退化成「暂无」或沿用上一项目数据。
- 事项面板切项目必须清空选中、搜索、筛选、排序、详情抽屉、创建表单和编辑草稿。
- 不改变事项模型、revision、父子关系、保存/删除/归档服务，也不建立跨项目前端缓存。

## 5. 数据所有权

| 实体/数据 | 唯一事实来源 | 作用域 | 边界 |
|---|---|---|---|
| 项目根 | `workspace_projects` | 项目 | 五种 Profile 共用 |
| 项目模块布局 | `workspace_instances.layout_json` | 单项目 | activeModule、moduleOrder、hiddenModules |
| 开发事项 | `workspace_items` | 项目 | 不另建事项表 |
| 通用任务关联 | `workspace_task_links` | 项目 ↔ 任务 | 不复制任务本体 |
| 仓库登记 | `dev_projects` | 全局仓库登记 | 项目通过弱引用关联 |
| 交接包 | `dev_handoff_packs` | 开发任务 | 复用 DevWorkbench |
| 人工验收 | `dev_acceptance_records` | 开发任务 | 人工追加式结论 |
| 证据关联 | `dws_task_links` | 开发项目 | 仓库、任务、交接包、构建、验收记录 |
| Git 探测快照 | `dws_workspace_probes` | 本机 + 项目 | 瞬时观测，不是验收历史 |
| 构建台账 | 仓库 `tmp/integration` | 仓库 | 只读文件来源 |
| 项目资源关联 | `workspace_resource_links` | 项目 | 只关联笔记、Agent 会话和产物 |

### 5.1 v63 关系边界

- `dws_task_links.project_id` 外键指向 `workspace_projects`，项目删除时级联删除关联行。
- `dws_task_links.dev_project_id` 外键指向 `dev_projects`，仓库登记删除时置空。
- `task_id`、`handoff_pack_id`、`build_id`、`acceptance_record_id` 是弱引用，不通过外键删除目标数据。
- `dws_workspace_probes` 保存 Git 探测时间、分支、HEAD、dirty 计数、改动文件和风险 JSON。
- 探测快照不能宣称为跨设备同步的完整历史或验收证据。

## 6. IPC 与后端

D1 IPC 唯一出口是 `src/workbench/creative/development/ipc.ts`，通过 `creativeInvoke` 进入 Tauri。

当前命令：

- `dws_development_summary`
- `dws_task_link_save`
- `dws_task_link_list`
- `dws_task_link_delete`
- `dws_task_handoff`
- `dws_build_trace`
- `dws_git_risk_probe`
- `fs_reveal`（复用既有文件系统能力）

不要在组件中直接导入 Tauri `invoke`，不要在 `src/lib/bridge.ts` 复制第二套 D1 命令包装，不要新建第二套 Agent 或构建执行服务。

## 7. 归档、删除和安全边界

- 归档项目可读取但禁止写入。前端必须禁用事项新增/状态/删除、任务关联新增/解除和项目信息编辑；后端门禁仍作为绕过 UI 的最后防线。归档/恢复生命周期入口保持可用。
- 删除项目只删除项目拥有的元数据和关联，不得删除仓库目录、外部文件、全局任务或外部 Agent 会话。
- Git 探测只允许读取命令。
- 台账解析维持既有大小、数量和总预算上限。
- 验收记录读取维持任务数、单任务条数和全局展示条数的有界限制。
- Agent 轮次不能自动变更任务状态或写入人工验收结论。

## 8. 导航边界

D1 有 Global 与 Immersive 两种呈现，但只有一套业务状态：

- Global：全局左侧导航 + 项目横向模块导航。
- Immersive：当前 Profile 的纵向专属导航替代全局左导航。
- 两种模式共用同一个 `ProjectWorkspacePanel` 和业务内容。
- `WorkspaceNavigation` 只呈现 Panel 已计算的导航视图模型。
- `WorkspaceNavigation` 不拥有 activeModule，不读写项目布局，不调用 IPC。
- 模块切换必须调用 Panel 的 `switchModule` / `switchGroup`。
- D1 不维护第二份全局导航清单，也不将专业模块注册到 `navigationRegistry`。

完整状态机与兼容规则见 `docs/immersive-workspace/`。
