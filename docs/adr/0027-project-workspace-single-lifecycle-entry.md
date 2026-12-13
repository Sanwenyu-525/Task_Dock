# ADR-0027：项目工作空间作为唯一项目生命周期操作入口

| 项目 | 内容 |
|---|---|
| 状态 | Accepted（2026-12-01，用户确认按该方向启动；实现状态另行验收） |
| 日期 | 2026-12-01 |
| 决策范围 | 项目工作空间、项目生命周期 UI、规划入口、项目创建、项目能力与资源、项目交付视图、roadmap 路由 |
| 替代关系 | **部分替代 [ADR-0010](0010-unified-project-context-and-lifecycle-workbench.md)**：仅替代其项目中枢独立 UI 定位、页面信息架构和 UI 职责分配；不替代全局项目上下文、Project ID / Plan ID 契约、跨页面导航、并发和数据所有权底层约束 |
| 关联决策 | [0008](0008-unified-project-identity-and-creation.md)（统一项目身份与创建服务）、[0010](0010-unified-project-context-and-lifecycle-workbench.md)（统一项目上下文与生命周期工作台）、[0011](0011-project-plan-dual-aggregate.md)（Project Root 与 Plan 双聚合）、[0013](0013-immersive-workspace-p0.md)（沉浸式工作空间） |
| 当前实现状态 | 生命周期入口已实现；2026-12-02 的迁移与定向检查见 §13，2026-12-04 的补齐范围、专项证据与收尾验收边界见 §14 |
| 事实基准 | 决策基线：2026-12-01 工作树；后续实测基线：§14 所链接的源码与产物指纹 |

---

## 1. 背景与问题

Task Dock 当前有两个用户可见的项目入口：

1. **项目中枢**：位于 `roadmap` 页面内部，承担项目概览、目标与规划、功能看板、能力需求、项目资源和执行摘要。
2. **项目工作空间**：位于 `workspace` 页面，承担项目概览、事项、任务关联、项目设置，以及小说、游戏、漫剧、开发、通用五类专业生产模块。

这两个入口都围绕同一个 `workspace_projects.id` 项目根运行。全局项目上下文已经由 WorkbenchShell / ProjectContext 统一，但用户仍然需要理解两个项目入口的职责差异，并在两个页面间寻找项目概览、规划、进度、任务和资源。

当前主要问题：

- 项目总览和专业摘要在两个入口分别组织，部分数据重复读取、重复展示。
- 项目中枢嵌入 `PlanningWorkspace`，规划中心又单独提供规划编辑入口，产生重复导航。
- 项目中枢的任务、功能和执行摘要与工作空间现有事项、任务关联、专业模块形成重叠视图。
- 项目创建入口分散：WorkbenchShell 已有统一 `project_create` 创建流程，项目中枢仍保留另一套创建弹层。
- 项目能力资源、工作空间资源、项目交付物的概念和数据模型不同，简单删除页面会造成能力丢失或错误合并。

本次不是删除项目生命周期管理，而是将其收敛到唯一项目工作入口。

## 2. 当前源码事实

### 2.1 项目中枢入口

`src/components/roadmap/PlanningCenterPanel.tsx` 当前包含四个互斥视图：

- `hub`：`ProjectHubPanel`
- `mine`：`PlanningWorkspace`
- `builtin`：`FeatureRoadmapPanel`
- `collab`：`CollabPanel`

其中 `hub` 和 `mine` 都属于当前用户项目的生命周期操作；`builtin` 是 Task Dock 自身的产品路线图；`collab` 是独立协作领域。四者不能作为一个整体一起删除。

`src/components/roadmap/ProjectHubPanel.tsx` 当前包含六个视图：

| 视图 | 当前内容 | 目标处理 |
|---|---|---|
| overview | 项目基本信息、进度、专业摘要、近期活动等 | 合并进工作空间概览；只保留一个统计与摘要来源 |
| planning | 项目目标、阶段、里程碑；可嵌入 `PlanningWorkspace` | 迁入工作空间的项目管理模块；复用原规划编辑器 |
| features | `planning_features` 的只读状态看板 | 作为规划模块的计划摘要；不再建立第二套功能编辑器 |
| capability | 项目能力需求、掌握程度、资源可用性摘要 | 迁入项目管理模块；保留原能力需求数据 |
| resources | 能力与知识库、Skill、MCP、Agent、工作流等资源的关联、解绑和可用性校验 | 迁入项目管理模块；继续使用原资源关联服务 |
| execution | 项目任务与项目交付物的只读摘要 | 任务摘要复用工作空间任务关联/任务中心；交付物保留独立展示 |

### 2.2 项目工作空间入口

关键实现：

- `src/workbench/WorkbenchShell.tsx`：工作台路由、全局项目选择、项目创建、项目切换事务。
- `src/workbench/ProjectWorkspacePanel.tsx`：项目工作空间内容壳、Profile 导航、模块切换、上下文隔离、离开守卫。
- `src/workspace/workspaceProfiles.ts`：development / game / ai_comic / general / novel 五类 Profile 模块清单。
- `src/workbench/ProjectOverviewCards.tsx`：项目概览卡片。
- `src/workbench/ProjectSettingsPanel.tsx`：项目设置、目录、开发项目关联、归档和删除。
- `src/workbench/ProjectTaskLinksPanel.tsx`：项目与现有任务的关联。
- `src/workspace/ProjectWorkspaceExtras.tsx`：工作空间进度、笔记、Agent 会话和外部产物关联。

`ProjectWorkspacePanel` 已使用 `useWorkspaceProjectContext` 和 `scopeWorkspaceContext` 做项目作用域隔离，并通过模块守卫保护未保存内容。工作空间是成熟的生产环境，不应推倒重建。

### 2.3 项目创建已有统一服务

当前 `WorkbenchShell` 已调用 `projectCreate()`，对应 Rust 命令 `project_create`，并由 `project_hub::creation::create` 执行统一创建。

项目中枢的 `project_hub_create_project` 包装入口也最终调用同一创建内核，但其前端创建弹层与 WorkbenchShell 现有创建弹层是两套 UI。

决策：保留 WorkbenchShell 的唯一项目创建入口，把项目中枢的自然语言草案能力并入该入口，不再保留第二个项目创建弹层。

### 2.4 项目中枢后端不是页面私有代码

`src-tauri/src/project_hub/service.rs` 被 Agent Access、规划命令、项目创建、权限校验和项目上下文解析等模块使用。

以下服务职责必须保留：

- Project Root 解析与生命周期。
- Project ID / Plan ID 解析。
- Project Root revision 与乐观并发校验。
- 项目创建事务与幂等。
- 项目目标、能力需求、项目资源关联、项目交付物和事件的读取。
- 项目删除、计划归属与一致性维护。

`project_hub` 是领域服务模块，不是一个 React 页面模块。UI 退役不得导致 Rust 领域服务、数据库表或 Agent/MCP/REST 能力被删除。

## 3. 核心决策

### 3.1 唯一项目生命周期操作入口

**项目工作空间是用户管理单个项目生命周期的唯一入口。**

项目创建、项目概览、项目目标、项目计划、项目能力、项目资源、项目交付摘要、项目设置和专业生产模块，最终都应从当前项目工作空间进入。

不再保留一个与工作空间平级的 Project Hub 页面。

这不意味着把所有内容塞进一个超级页面。工作空间继续由公共项目管理能力与五种专业 Profile 组成，领域模块按需加载。

### 3.2 统一项目管理模块

在工作空间中新增一个所有项目类型都可访问的公共模块：**项目管理**（内部可采用 SectionTabs 或等价的局部导航）。

固定子视图：

1. **目标与计划**
   - 展示项目根目标、结构化项目目标摘要。
   - 展示当前 active plan。
   - 复用 `PlanningWorkspace` 完成计划、阶段、里程碑、功能、步骤和验收标准的编辑。
   - 允许从项目管理模块进入完整规划编辑器，但不得再出现第二个项目根选择器。
   - 项目目标与计划数据必须区分：`project_goals` 属于项目根；`planning_projects`、`planning_milestones`、`planning_features` 属于计划聚合。
2. **能力与资源**
   - 展示项目能力需求、必要性、掌握程度、影响和资源可用性。
   - 继续复用 `projectHubResourceCandidates`、`projectHubResourceLinks`、`projectHubResourceLink`、`projectHubResourceUnlink`、`projectHubResourceValidate` 对应的真实后端能力。
   - 资源绑定到能力的语义必须保留。
   - 共享资源只能解除关联，不得因项目解绑而删除知识库、Skill、MCP、Agent、工具或工作流本体。
3. **交付与验收**
   - 展示 `project_deliverables` 已有交付物数据及其状态、阶段关联、证据和时间信息（以当前 DTO 实际字段为准）。
   - 当前源码只确认了交付物读取和阶段解绑等服务路径，没有确认完整的交付物 CRUD / 验收写入 UI/API。
   - 本次迁移不得伪造新增、上传、验收、拒绝等按钮；没有真实写入调用链时保持诚实只读。
   - 若未来要补齐交付物写入能力，应作为独立功能任务设计服务、事务、权限和测试，不得夹带进页面删除工作。

公共项目管理模块在五种 Profile 中均可访问；其默认位置在概览之后、专业生产模块之前或由清晰的「项目管理」分组承载。不得为了迁移强行重排用户已经保存的模块布局。新模块必须遵守现有 `moduleOrder`、`hiddenModules`、Profile 能力声明和 Global / Immersive 双模式导航契约。

### 3.3 工作空间概览是唯一项目总览

工作空间的 `overview` 是项目级总览的唯一呈现位置。

- 项目基础信息和生命周期状态以项目根为准。
- 进度指标必须标明口径和数据来源。
- 项目事项进度、关联任务进度、计划阶段进度、专业生产进度分别呈现，不得混成一个含义不明的百分比。
- 专业摘要复用各专业工作空间已有统计和摘要能力。
- 最近活动如保留，使用同一项目事件来源，不建立第二套活动日志。
- 不再同时渲染 ProjectHub 的专业摘要和工作空间专业概览。
- 项目中枢的概览卡片、指标和专业摘要迁移前必须逐项对照，避免遗漏独有信息。

### 3.4 项目设置继续是项目根基础资料的权威编辑入口

`ProjectSettingsPanel` 继续承担项目名称、类型、根目录、开发项目弱引用、备注、归档、恢复和删除等设置。

需要补齐项目根资料的编辑覆盖：

- 项目描述。
- 项目目标（根级 goal 字段）。
- 目标日期。

现有 `planning_update_project_root` / `planningUpdateProjectRoot` 使用 `ProjectRootPatch` 和 `expectedProjectRevision`，可作为项目根字段编辑的既有契约。实现时必须携带正确的项目根 revision，不得把计划 revision 当作项目根 revision。

当前 `workspace_project_save` 只覆盖名称、类型、根目录、开发项目引用和备注；不能假设它已经支持描述、目标和目标日期。若需要合并保存，必须保证事务原子性；不得通过多个独立请求造成部分保存后再显示整体成功。

`project_goals` 结构化目标目前主要由创建流程写入、快照读取，未确认独立 CRUD 命令。迁移时保持现有只读能力，不得虚构结构化目标编辑器。

### 3.5 项目创建统一到 WorkbenchShell

WorkbenchShell 的唯一创建入口保留以下能力：

- 手动创建。
- 模板创建。
- 自然语言意图解析与草案预览。
- 用户修改草案后再确认。
- 五种 Profile 类型预选与切换。
- 工作目录三种模式及既有路径校验。
- 创建请求幂等与失败重试。
- 创建成功后刷新全局项目列表并切换到新项目。
- 创建成功但项目切换失败时明确提示，不重复创建。

自然语言解析和草案构建优先复用 `src/lib/projectHub/` 已有纯函数，不另写一套业务规则。

统一创建必须继续使用 `projectCreate` / `project_create`。不能为合并 UI 新增第二套项目创建内核，也不能绕过 `creation::create`。

### 3.6 任务、事项和功能不合表、不重复实现

以下实体保持独立：

- `tasks`：全局任务事实；项目工作空间只建立项目关联，任务中心负责统一任务管理。
- `workspace_items`：项目工作空间内部事项树，负责专业生产推进。
- `planning_features`：计划内功能拆解，属于 Plan 聚合。
- 专业领域实体：小说章节、人物、世界观，漫剧剧集/分镜/素材，游戏内容对象，开发构建/Agent 接续等。

项目管理模块可以展示必要摘要和跳转，但不能复制任务正文、事项或专业对象，也不能再实现一套任务 CRUD。

### 3.7 两类资源关联必须保持分离

当前有两套语义不同的资源关系：

| 资源关系 | 现有来源 | 语义 | 迁移策略 |
|---|---|---|---|
| 能力资源关联 | `capability_resource_links` / `projectHubResource*` | 某个项目能力由哪些知识库、Skill、MCP、Agent、工具或工作流支撑 | 迁入「项目管理 → 能力与资源」 |
| 工作空间资源关联 | `workspace_resource_links` / `ProjectResourcesCard` | 项目工作现场关联的笔记、Agent 会话和外部产物 | 保留在工作空间现有项目资源卡/设置区 |

不得合并为一个 `resources` 数据源，不得把一个关系表迁移成另一个关系表，不得删除任一现有关系。

`project_deliverables` 又是第三种语义：项目正式交付物登记，不等同于 `workspace_resource_links` 中的 artifact 弱引用。

### 3.8 规划编辑器的唯一归属

`PlanningWorkspace` 保留，作为工作空间项目管理模块的计划编辑器。

- 全局 `projectId` 始终是 `workspace_projects.id`。
- 计划编辑器的 `planId` 始终是 `planning_projects.id`。
- `activePlanId` 由项目根的 `active_plan_id` 指向。
- 查看其他计划和激活计划是不同动作；浏览计划不能隐式激活。
- 不新增第二套项目上下文 Store。
- 不把 `planId` 当作全局 `projectId`。
- 未保存草稿必须继续接入统一项目切换离开守卫。
- 快速 A→B→C 切换、迟到响应、计划归属校验继续有效。

### 3.9 roadmap 路由保留，但不再承载用户项目中枢

`roadmap` 是已经存在的稳定路由身份，必须保留：

- `route === "roadmap"`。
- `RouteSlot` 的 `id="roadmap"`。
- 导航注册中心的 `roadmap` 入口 ID。
- Ctrl+9 现有快捷键语义。
- 用户保存的导航显隐与排序配置。
- 外部导航和深链兼容。

改造后 `PlanningCenterPanel` 只承载系统级、非当前用户项目专属的内容：

- Task Dock 内置路线图（`FeatureRoadmapPanel`）。
- 协作中心（`CollabPanel`）。

页面名称和说明应与新职责一致，例如「产品路线图与协作」，不能再默认显示「项目中枢」。

原来指向 `roadmap` 且带有 `projectId` / `planId` / 对象定位信息的旧深链，必须通过兼容适配跳转到当前项目工作空间的项目管理模块，并保留目标计划/功能定位；不能静默丢弃定位参数。

没有用户项目目标的普通 `roadmap` 导航继续打开内置路线图/协作页面。

## 4. 目标信息架构

```text
WorkbenchShell
├── 全局项目选择器（唯一 projectId）
├── 工作空间（唯一项目生命周期操作入口）
│   ├── 概览
│   │   ├── 项目基本信息与生命周期状态
│   │   ├── 真实进度指标（按来源分开）
│   │   ├── 专业工作摘要
│   │   └── 最近活动（若已有真实事件数据）
│   ├── 项目管理（公共模块，五种 Profile 均可访问）
│   │   ├── 目标与计划
│   │   │   ├── 项目根目标
│   │   │   ├── 结构化目标摘要
│   │   │   └── PlanningWorkspace
│   │   ├── 能力与资源
│   │   │   ├── 项目能力需求与缺口
│   │   │   └── 能力 ↔ 资源绑定/校验
│   │   └── 交付与验收
│   │       └── project_deliverables（当前只读能力如实呈现）
│   ├── Profile 专业模块
│   │   ├── 小说：正文、场景、版本、审校、故事规划、人物、世界观、出版等
│   │   ├── 游戏：内容对象、资源、构建与测试等
│   │   ├── 漫剧：剧集、剧本、分镜、角色场景、素材等
│   │   ├── 开发：仓库、Agent、构建、开发事项等
│   │   └── 通用：阶段、里程碑、资料、事项等
│   └── 项目设置
│       ├── 项目根资料
│       ├── 工作目录与开发项目关联
│       ├── Profile 能力与布局
│       ├── 项目资源（笔记/会话/外部产物）
│       └── 归档、恢复、删除
└── roadmap（系统级页面）
    ├── Task Dock 内置路线图
    └── 协作中心
```

项目管理模块的 UI 不应成为另一个完整的 Project Hub 页面。它是工作空间中的一个公共业务模块，复用工作空间的导航、主题、滚动容器、布局持久化、错误反馈、加载状态和响应式规则。

## 5. 数据所有权与 UI 责任

| 数据/能力 | 唯一事实来源 | 服务层 | 最终 UI 入口 | 禁止事项 |
|---|---|---|---|---|
| 项目根身份、名称、类型、生命周期 | `workspace_projects` | Project Root / `project_hub::service` | 工作空间概览、项目设置 | 新增第二张项目根表 |
| 项目描述、根目标、目标日期 | `workspace_projects` | `ProjectRootPatch` / `planning_update_project_root` | 项目设置或目标与计划 | 用 Plan revision 更新 Project Root |
| 结构化项目目标 | `project_goals` | 当前项目创建/快照服务 | 项目管理目标摘要 | 未有写入命令时伪造 CRUD |
| 计划、阶段、里程碑、功能、步骤 | `planning_projects` 等 planning 表 | Planning 服务 | 项目管理 → 目标与计划 | 在 Hub 与 Workspace 各维护一份编辑器 |
| 项目任务关联 | `workspace_task_links` + `tasks` | Task / Workspace 服务 | 工作空间任务关联、任务中心 | 复制任务正文或新建第二套任务表 |
| 项目事项树 | `workspace_items` | Workspace 服务 | Profile 事项模块 | 与规划功能合表 |
| 专业生产数据 | 小说/游戏/漫剧/开发领域表 | 各专业领域服务 | 对应 Profile 模块 | 为项目概览复制专业数据 |
| 能力需求 | `project_capability_requirements` | Project Hub capability service | 项目管理 → 能力与资源 | 把资源安装状态等同于能力掌握度 |
| 能力资源关联 | `capability_resource_links` | `project_hub::resources` | 项目管理 → 能力与资源 | 删除共享资源本体 |
| 工作空间资源关联 | `workspace_resource_links` | Workspace Resource 服务 | 现有项目资源卡/设置 | 与能力资源关系合并 |
| 项目正式交付物 | `project_deliverables` | 当前快照读取服务 | 项目管理 → 交付与验收 | 暗示尚未实现的写入功能已经可用 |
| 项目事件 | `project_events` | Project creation / event service | 概览最近活动（若保留） | 新建重复事件日志 |
| 开发仓库登记 | `dev_projects` | Dev Workbench 服务 | 开发 Profile / 项目设置 | 把 `devProjectId` 写成全局 `projectId` |

## 6. 迁移阶段与退出条件

### Phase 0：源码与调用方盘点

- 重新读取 Git status 和目标文件 diff。
- 搜索 ProjectHubPanel、ProjectHubDomainSummary、projectHub bridge、Rust command 的全部引用。
- 对照 ProjectWorkspace 现有功能和五类 Profile。
- 形成逐项迁移矩阵，确认每项是迁移、复用、保留只读还是不再需要。

退出条件：没有任何未分类的 ProjectHub 功能、接口或调用方。

### Phase 1：统一项目创建

- 在 WorkbenchShell 现有创建弹层中增加自然语言输入、草案预览和修改能力。
- 复用 `src/lib/projectHub/` 的纯函数与类型。
- 使用现有 `projectCreate` / `project_create`。
- 保留目录模式、路径校验、离线目录确认、幂等 requestId、Profile 预选、创建后刷新与切换。
- 删除第二套创建弹层前，完成三种创建模式的测试。

退出条件：从工作空间唯一入口可以完成手动、模板、自然语言创建；无重复创建；失败重试和切换失败行为正确。

### Phase 2：统一项目概览

- 对照 `ProjectHubPanel` overview 与 `ProjectOverviewCards`。
- 将必要的项目根摘要、专业摘要和最近活动并入工作空间概览。
- 统计来源明确，避免同一专业统计被两个组件重复请求。
- `ProjectHubDomainSummary` 仅在无其他消费者且替代功能验收通过后才允许删除。

退出条件：五类 Profile 的项目概览信息完整；没有重复指标和旧项目数据串入。

### Phase 3：迁移目标与规划

- 在工作空间增加公共「项目管理」模块。
- 把项目根目标与 `project_goals` 摘要纳入目标视图。
- 在该模块内复用 `PlanningWorkspace`。
- `planning_features` 看板只作为规划模块的视图或摘要，不新建第二套功能存储。
- 处理旧 roadmap 深链和 Agent / 全局搜索对象定位。
- 保留项目根 ID 与计划 ID 的严格区分。

退出条件：五类项目均能从工作空间进入正确计划；对象定位、项目切换、草稿保护和归档只读行为正确。

### Phase 4：迁移能力与资源

- 将能力需求和缺口摘要迁入公共模块。
- 迁移真实资源绑定、解绑和可用性校验操作。
- 继续使用原有 Project Hub resources 后端服务。
- 保留工作空间笔记、Agent 会话和外部产物关联的独立 UI 与表。
- 验证跨项目资源作用域与权限隔离。

退出条件：原能力资源关系数据不丢失；共享资源只解绑不删除；工作空间资源关联不受影响。

### Phase 5：迁移交付与活动摘要

- 将现有 `project_deliverables` 只读列表迁入项目管理模块。
- 将项目事件摘要迁入工作空间概览（如果产品仍需要）。
- 不新增虚假写入口，不改变交付物表结构。
- 交付物阶段引用和计划删除/归档时的解绑规则保持一致。

退出条件：旧数据完整可见；没有伪造写入能力；项目与计划关系正确。

### Phase 6：退役 Project Hub UI

只有 Phase 1–5 全部通过后才允许：

- 从 `PlanningCenterPanel` 移除 `hub` 与 `mine` 两个用户项目视图。
- `PlanningCenterPanel` 仅保留系统级内置路线图和协作中心。
- 删除 `ProjectHubPanel` 与其专属样式/测试（前提是无剩余引用）。
- 删除重复的专业摘要组件（前提是无剩余引用）。
- 清理不再使用的前端 bridge 包装和类型（逐项验证消费者）。
- 更新导航文案、帮助文档、文档索引和 ADR 索引。

**不得在本阶段删除 Rust `project_hub` 模块、数据库表、Project Root 服务、Plan 服务、资源服务或 Agent Access 调用链。**

## 7. 影响文件清单

以下为预计影响范围，实施前必须重新核对引用与当前 Git Diff：

### 前端页面与工作空间

- `src/components/roadmap/PlanningCenterPanel.tsx`
- `src/components/roadmap/ProjectHubPanel.tsx`
- `src/components/roadmap/ProjectHubDomainSummary.tsx`
- `src/components/roadmap/project-hub.css`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/ProjectOverviewCards.tsx`
- `src/workbench/ProjectSettingsPanel.tsx`
- `src/workbench/ProjectTaskLinksPanel.tsx`
- `src/workspace/ProjectWorkspaceExtras.tsx`
- `src/workspace/workspaceProfiles.ts`
- `src/workbench/WorkbenchShell.tsx`
- `src/workbench/WorkspaceNavigation.tsx`（仅在公共模块导航确有需要时）
- `src/lib/bridge.ts`
- `src/lib/projectHub/`（优先复用，不做整目录删除）

### 后端与兼容层

- `src-tauri/src/project_hub/service.rs`
- `src-tauri/src/project_hub/commands.rs`
- `src-tauri/src/project_hub/resources.rs`
- `src-tauri/src/project_hub/creation.rs`
- `src-tauri/src/commands/planning.rs`
- `src-tauri/src/commands/project_workspace.rs`
- `src-tauri/src/lib.rs`（仅命令兼容确认后）
- Agent Access / MCP / REST 调用方（只读审查，不因 UI 合并擅自改协议）

### 测试

- `src/components/roadmap/ProjectHubPanel.test.tsx`
- `src/workbench/ProjectWorkspacePanel*.test.tsx`
- `src/workbench/ProjectSettingsPanel.test.tsx`
- `src/workbench/WorkbenchShell*.test.tsx`
- `src/workspace/workspaceProfiles.test.ts`
- `src/lib/projectHub/*.test.ts`
- Rust Project Root / Planning / resource / creation 相关测试

### 文档

- `docs/adr/0027-project-workspace-single-lifecycle-entry.md`
- `docs/adr/README.md`
- `docs/adr/0010-unified-project-context-and-lifecycle-workbench.md`（追加被部分替代说明，不删除历史决策）
- `docs/WORKSPACE_PROJECTS.md`
- `docs/project-hub/README.md`（改为历史/领域服务参考文档，明确 UI 已退役后状态）
- `docs/project-hub/01-现状审计.md` 至 `10-统一项目身份与创建服务.md`（历史状态与当前状态分离，不伪造已完成）
- `docs/roadmap/planning-center.md`
- `docs/ARCHITECTURE.md`
- `docs/README.md`

## 8. 兼容与安全约束

1. 不新增项目根表，不改变 `workspace_projects.id`。
2. 不改变 `planning_projects.id` 的 Plan 身份语义。
3. 不改变 `workspace_active_project` 的唯一项目上下文持久化语义。
4. 不改变 `workbench_current_project` 的 `dev_projects.id` 语义。
5. 不新增第二个可写的 ProjectContext Store。
6. 不删除或重建任何项目、计划、任务、事项、专业数据、能力关系或资源关系。
7. 不新增数据库迁移；如实施中发现必须迁移，先单独说明原因、数据回填、备份、回滚和兼容方案，停止相关变更等待授权。
8. 归档项目保持只读规则；删除项目继续走既有删除服务和影响分析。
9. 共享资源解绑只删除关系，不删除资源本体。
10. 所有异步项目快照、专业统计和资源候选请求都必须做项目 ID 归属与过期响应保护。
11. 页面隐藏不等于服务停用；继续遵循按需加载、离开处理和资源释放规则。
12. 不得覆盖当前工作树已有未提交修改；开始修改前必须读取目标文件 diff。

## 9. 验收标准

### 9.1 唯一入口

- 用户从唯一全局项目选择器选定项目后，只需要进入工作空间即可完成项目日常管理。
- 项目中枢不再作为独立项目页面出现。
- 工作空间五种 Profile 均可访问公共项目管理模块。
- 内置路线图与协作中心仍可从 `roadmap` 入口访问。

### 9.2 功能迁移

- 项目概览所需信息完整，无重复指标。
- 手动、模板、自然语言创建均从唯一创建弹层完成。
- 目标与计划模块可以读取当前项目、当前 active plan，并复用 `PlanningWorkspace`。
- 能力需求和能力资源绑定仍可用。
- 工作空间资源关联仍可用，且与能力资源关系分离。
- 交付物既有数据仍可见；没有真实写入服务的操作不显示为可用。
- 任务、事项、功能和专业对象仍使用各自权威数据源。

### 9.3 上下文与并发

- 全局上下文始终保存 Project ID，而不是 Plan ID。
- 计划对象始终使用 Plan ID，并校验所属项目。
- 快速 A→B→C 项目切换后只显示 C。
- A 的迟到请求不能覆盖 B/C。
- 未保存正文或表单受同一离开守卫保护。
- 归档项目的写入入口按既有规则禁用。
- 新建项目后只创建一次；切换失败不重复创建。

### 9.4 导航兼容

- `roadmap` 稳定路由 ID 不变。
- Ctrl+9 不变。
- 用户导航显隐、排序偏好不丢失。
- 旧项目中枢深链能跳到工作空间项目管理模块。
- 旧计划/功能定位能解析为正确 Project ID + Plan ID + object ID。
- 内置路线图与协作中心的内容、权限和交互无回归。

### 9.5 视觉与响应式

- 公共模块复用工作空间现有主题 Token、卡片、页头、滚动容器和状态组件。
- 不出现嵌套整页滚动条、内容被裁切、横向溢出或重复页头。
- Global / Immersive 两种模式均能访问公共模块。
- 五类 Profile 的导航顺序、隐藏/排序持久化和窄窗口布局正确。
- 不为迁移做无关的全局 UI 重构。

### 9.6 测试与质量门禁

实施 Agent 必须按改动范围实际执行并记录：

- `npm run typecheck`
- 相关 Vitest 定向测试（`npm test -- <test-file-or-pattern>`）
- `npm run arch:guard`
- `npm run arch:boundary`
- `npm run docs:check`（文档变更后）
- 任何 Rust 命令或服务有改动时，执行对应 `cargo test` 定向测试，并说明工作目录与过滤器。
- 有样式变更时执行相关 styles guard / UI 契约测试。
- 如需完整构建，使用项目既有 `npm run build`；不得把历史执行结果冒充本轮结果。

报告必须分别标明：已实现、已测试、已验证、未验证。测试失败不得通过跳过检查制造成功结果。

## 10. 回滚条件

出现以下任一情况，停止发布并回滚本轮 UI 接线：

- 项目目标、计划、能力资源或交付物数据不可见或归属错误。
- Project ID / Plan ID 混淆导致跨项目读取或写入。
- 创建流程出现重复创建、创建后无法切换或错误清空用户输入。
- 项目切换丢失未保存内容。
- 工作空间资源与能力资源关系被合并或错误删除。
- 内置路线图、协作中心、roadmap 深链或 Ctrl+9 回归。
- 五种 Profile 中任意一种无法访问公共项目管理模块。
- Global / Immersive 导航或项目布局持久化回归。

回滚只恢复 UI 接线和导航适配，不回滚数据库身份模型，不删除项目数据，不覆盖其他 Agent 的工作。

## 11. 明确不在本 ADR 范围内

- 不删除 `src-tauri/src/project_hub/`。
- 不删除 `project_goals`、`project_capability_requirements`、`capability_resource_links`、`project_deliverables`、`project_events` 等数据表。
- 不合并 `tasks`、`workspace_items`、`planning_features` 和专业领域表。
- 不合并 `workspace_resource_links` 与 `capability_resource_links`。
- 不在本次迁移中补齐完整的交付物 CRUD / 审核工作流。
- 不在本次迁移中实现结构化 `project_goals` 的全套 CRUD。
- 不重写 PlanningWorkspace。
- 不删除 Task Dock 内置路线图或协作中心。
- 不重构无关导航、主题、组件库和专业工作空间页面。

## 12. 最终决策摘要

**项目工作空间成为唯一项目生命周期操作入口；项目中枢独立 UI 在功能迁移和验收完成后退役。**

`project_hub` 保留为项目领域服务与数据模型。PlanningWorkspace 保留并迁入工作空间项目管理模块。roadmap 路由保留为系统级内置路线图与协作入口。项目身份、计划身份、任务、事项、专业数据和两类资源关联继续保持各自明确的数据所有权。

该决策的完成标志不是 `ProjectHubPanel.tsx` 被删除，而是用户在工作空间内可以完整完成原本需要项目中枢承担的、当前已经真实实现的项目管理操作，并且所有底层调用方和数据契约没有回归。

## 13. 实施记录（2026-12-02）

本节为历史记录，不作当前门禁结论。无活动计划的恢复入口、旧 roadmap 深链和 Global / Immersive 的证据缺口已由 §14 所列专项验证补齐；其余未覆盖项不能从该专项结果推定通过。

### 13.1 已实现

- 新增公共「项目管理」模块（`src/workbench/ProjectManagementPanel.tsx`）：目标与计划、能力与资源、交付与验收三个子视图；计划编辑复用按需加载的 `PlanningWorkspace`。
- 五类 Profile 均接入「项目管理」模块，并处理默认布局、已保存布局追加、导航分组与图标。
- 项目设置补齐项目根目标、描述、目标日期编辑；使用项目根 revision，与 `workspace_project_save` 保持两次独立事务。
- 项目创建保留 WorkbenchShell 唯一入口，新增「想法 → 草案」生成、阶段/功能/能力勾选与模板互斥。
- 工作空间概览仅对游戏/通用挂载 `ProjectHubDomainSummary`，小说/开发/漫剧使用各专业原生概览，避免重复请求与重复指标。
- 项目事件摘要（`project_events`）在「目标与计划」内按最近 6 条只读展示；交付物在「交付与验收」只读展示，不伪造写入入口。
- `PlanningCenterPanel` 仅保留内置路线图与协作中心；带 `projectId` 的旧 roadmap 深链适配到工作空间项目管理模块并保留 `objectId` 功能定位。
- `ProjectHubPanel.tsx`、其专属测试与 `project-hub.css` 已删除；`src-tauri/src/project_hub/`、`project_*` 数据表、bridge 类型与命令均保留。
- 验收中发现并修复：`projectCreate` bridge 将平铺的 `goals/phases/features/tasks/capabilities` 收口到命令要求的 `initialPlan`，避免草案阶段/功能被 serde 忽略；新增 `projectCreate.test.ts` 回归。
- 验收中完成导航改名：左栏、页头、hotkey 文案与 `featureRegistry` 统一为「路线图与协作」，不再显示退役的「项目中枢」。

### 13.2 定向验证（2026-12-02）

| 范围 | 结果 |
|---|---|
| `ProjectWorkspacePanel.nav` / `ProjectSettingsPanel` / `ProjectManagementPanel` / `workspaceProfiles` | 123 passed |
| `WorkbenchShell.test`（含 roadmap 深链用例） | 49 passed |
| `src/components/roadmap`（串行） | 93 passed |
| `src/lib/componentLibrary` + `PlanningCenterPanel` | 70 passed |
| `src/lib/projectHub` + `ProjectSettingsPanel` | 147 passed |
| 验收修复后回归：`projectCreate` / 项目管理 / WorkbenchShell / 项目导航 / 五类 Profile | 168 passed（5 files） |
| `styles:guard --files` | 通过（无新增字面值） |
| `arch:boundary` | 违规 0 |
| `docs:check` | 本次文档 0 错误（仓库既有断链为 report 模式噪声） |

### 13.3 未验证 / 环境阻塞

- `npm run typecheck` 仍被同工作树他人未跟踪的 `src/components/ui/NavIcons.test.tsx` 一条 `TS6133` 阻塞；本次涉及文件无类型错误。
- `npm run build` 因上述 typecheck 未执行。
- `cargo test` 未执行：本次 Rust 侧零改动。
- `WorkbenchShell.selectGuard.test.tsx` 的 8 例 5s 超时为 `docs/testing/files-workspace.md` §27.5 已记录的既有本机 jsdom 动态加载问题；未修改其超时或断言。
- 全量并行 Vitest 在本机会因负载出现成批 5s 超时，未作为结论；关键套件均以串行/单文件方式通过。

### 13.4 实施取舍

- `ProjectHubDomainSummary` 未删除：它仍是游戏/通用概览的唯一专业摘要来源；小说/开发/漫剧已有原生概览，因此只在 `profile.kind === "game" || "general"` 时挂载。
- 旧导航协议（`WorkbenchNavTarget`）只有 `projectId` / `objectId`，没有独立 `planId` / `milestoneId` 字段；深链按项目根的 active plan 解析计划，`objectId` 作为功能定位交给 `PlanningWorkspace` 消费。旧协议本身的这一限制未在本轮扩展。
- 交付物写入、结构化 `project_goals` CRUD、独立新建计划入口均未在本轮补齐，保持与 §3.2 / §3.4 / §11 的边界一致。

### 13.5 真实 Dev UI 验收（2026-12-02）

在隔离数据目录 `tmp/debug/adr-0027-cdp2` 启动 `target-dev-prio/debug/task-dock.exe`，通过 WebView2 CDP 操作真实窗口：

- 用「新建项目 → 填入想法 → 生成草案 → 确认」创建「ADR-0027 草案验收」；第一次暴露出草案未落库（预览 4 阶段/4 功能，界面与库均为 0）。修复 `projectCreate` 的 `initialPlan` 收口后重新创建，界面显示「阶段 4 · 里程碑 4 · 功能 4」，库中 `planning_milestones=8`、`planning_features=4`、`project_goals=1`。
- 工作空间导航包含「项目管理」；三视图可切换，目标与计划展示根目标/描述/目标日期、结构化目标、4 阶段、最近活动。
- 项目设置「编辑目标资料」保存目标与目标日期（`workspace_projects.target_date=2026-12-31`，项目根 revision 3），与项目信息保存分离。
- 能力与资源在无能力需求、无可用知识库的隔离库中显示真实空态与“不可关联”原因；交付与验收显示只读边界与空交付物，无写入按钮。
- 路线图页左栏与页头均为「路线图与协作」，仅「内置路线图 / 协作中心」两个 tab，已无「项目中枢」tab。
- 截图：`tmp/acceptance/adr-0027/pm-plan.png`、`pm-settings.png`、`pm-capability.png`、`pm-delivery.png`、`roadmap.png`。

本轮未覆盖：能力资源真实绑定/解绑/校验（隔离库无知识库资源）、交付物非空台账、旧 roadmap 深链的真实窗口触发（仅单测覆盖）、Global/Immersive 与窄窗口、构建包。原因与阻塞见 §13.3。

## 14. 最终整改记录（2026-12-04）

### 14.1 已补齐与上轮 Windows Dev 证据

- **计划恢复入口**：项目管理在无活动计划时允许恢复本项目已有计划；没有计划才提供明确的创建并激活操作。项目根 ID 与计划 ID 分离，根版本与计划版本独立；归档项目只读。
- **草案类型一致性**：带草案时锁定创建类型；显式清除只移除未编辑的草案预填值，保留手工输入。模板和自然语言草案互斥。
- **保存与刷新分离**：项目设置区分写入失败和写入成功但快照读取失败，再读失败不复写数据。切换项目后迟到结果不得覆盖当前项目。
- **旧 roadmap 深链**：保持系统路线图与协作入口不变，旧项目深链进入项目管理并精确展开目标功能。已用真实 WebView2 验证，不仅是路由或 mock 测试。
- **Global / Immersive**：已在隔离 Windows Debug 中完成专项来回切换验证，含 920px 布局。上轮不含低于 920px 的窗口和五种 Profile 的完整原生矩阵。

参见 [最终整改与验收报告](../project-hub/11-ADR-0027最终整改与验收-2026-12-04.md)、[上轮 WebView2 结构化结果](../project-hub/evidence/adr0027-20261204/native-1796360333050/results.json) 与 [源码和二进制指纹](../project-hub/evidence/adr0027-20261204/native-1796360333050/source-and-binary.json)。该批 9/9 专项证据属于上轮，不作为本轮重跑证据。

### 14.2 收尾契约与验收边界

- 计划创建以同一项目根中的稳定请求标识区分逻辑操作；重复和并发重投不能创建新副本，不确定结果先读权威项目根与计划列表，不盲目改用新请求。不能把首次 revision 检查规则误用到已完成请求的结果核对；没有确认前不显示新计划创建成功。
- 保留后端计划名称规则；UI 用稳定可读的计划序号、状态与时间区分同名计划。计划恢复限定当前非归档项目，恢复和显式激活的结果按权威状态展示。
- 草案冻结产生它的原始想法；要修改想法必须显式清除草案。手填名称与目标、类型约束、模板互斥与原项目创建幂等不变。
- 本轮完成度以实际执行证据为准：400/460/600/920 CSS px、五种 Profile、Global/Immersive 及计划单条、多条、归档、无活动项、不确定创建后恢复。没有当前源码与当前 Debug 对应的运行证据不得记为再次验证。Release 独立验收，既有 Dev 结果不能替代。
- 收尾专项在 2026-12-04 的 [最终 WebView2 执行](../project-hub/evidence/adr0027-closeout-20261204/native-1796383223251/results.json) 实测 16/16，五种 Profile 的项目管理路径共 40 个模式与 CSS 宽度组合；只覆盖该公共模块和列明的交互，不等于每种专业模块的完整验收。

### 14.3 计划创建回执的重启恢复补丁

- 仅在当前 WebView 配置的按项目键存储不透明 `clientRequestId`，不写计划内容、项目敏感资料或结果副本。写入计划前必须先持久化请求；本地存储失败时不提交。项目切换、刷新或应用重启不丢弃未确认请求。
- 装载项目时仅查询回执，不自动创建。`created` 确认后清除对应本地请求并刷新项目根及计划列表；`not_created` 保留原 ID，只允许用户明确确认后用同一 ID 重试；查询不可用或未知结果保留待处理记录，不尝试任何新写入。
- `created_but_deleted` 表示历史创建事务已提交、对应计划后来被删除。仅在用户明确放弃后删除本地记录，不删除或改写 `project_events`，也不删除现有计划。旧 ID 的重放依旧受服务层防重保护。
- 项目根和计划 revision、归档只读、原项目创建幂等不变。WebView2 真重启故障注入需使用隔离数据和本轮 Debug，不沿用 §14.2 历史证据。

本补丁的命令、退出码和故障注入取证见[计划创建请求恢复验收](../project-hub/12-ADR-0027计划创建请求恢复验收-20261204.md)。

## 15. 项目管理业务闭环（2026-12-04）

### 15.1 决策

「项目管理」三个子视图从**只读摘要 + 部分真实写入**升级为**完整业务闭环**：

- 目标与计划：结构化目标获得正式 CRUD（复用 `project_goals`）；
- 能力与资源：能力需求获得正式 CRUD（复用 `project_capability_requirements`）；
- 交付与验收：交付物获得生产写入 API 与验收状态机（复用 `project_deliverables`）。

本节**不改变** ADR-0027 已有决策，只补齐 §3.2「统一项目管理模块」中标注为「只读」的
两处边界（原「交付物没有写入服务」「结构化目标没有独立 CRUD」）。

### 15.2 不改变的既有决策

| 决策 | 状态 |
|---|---|
| §3.1 唯一项目生命周期操作入口 = 项目工作空间 | 不变 |
| §3.4 项目设置继续是项目根基础资料的权威编辑入口 | 不变（项目管理页不另开根编辑） |
| §3.7 两类资源关联必须保持分离（`workspace_resource_links` vs `capability_resource_links`） | 不变（且本轮明确交付物登记不写 `workspace_resource_links`） |
| §3.8 规划编辑器的唯一归属 = `PlanningWorkspace` | 不变（不重新实现） |
| 项目根 revision 与计划 revision 独立（v93） | 不变（新增的是**行级** revision，与两者都不同） |
| 归档项目只读（前端禁用 + 后端门禁同时存在） | 不变（本轮扩展到三个视图的全部写操作） |

### 15.3 新增边界

1. **能力定义与需求关系严格分离**：删除某项目的能力需求不得删除 `project_capabilities`
   中的共享能力定义；只清理该项目的**私有**资源关联，`scope='global'` 的共享关联保留。
2. **交付物只建引用**：删除交付物登记绝不删除操作系统中的原始文件。
3. **验收历史复用 `project_events`**：不新建历史表；新增按交付物查询的命令补足审计视图。
4. **行级乐观并发**：目标 / 能力需求 / 交付物各自带 `revision`（迁移 v126），
   与项目根 revision、计划 revision 三者互不替代。

完整规范、API 契约、迁移与测试标准见
[`docs/project-hub/13-项目管理业务闭环规范.md`](../project-hub/13-项目管理业务闭环规范.md)。
