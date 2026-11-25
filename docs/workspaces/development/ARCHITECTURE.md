# 开发工作空间（D1）架构基线

> 文档状态：Current（第二轮实现与运行证据已回填） 文档类型：Architecture 责任模块：Development Workspace（D1）+ Workbench Integration 最后更新：2026-11-25 最后源码核对：2026-11-25 核对基准：`main@17005ef` + 当前未提交工作区（dirty） 关联决策：ADR-0013（沉浸式专业工作空间模式）

## 1. 架构结论

采用：**统一业务宿主 + 双导航呈现 + Profile 驱动的开发领域模块 + 复用公共数据和 DevWorkbench 服务**。

开发工作空间不是一个新窗口，也不是独立项目管理系统。它是 `ProjectWorkspacePanel` 中由 `development` Profile 驱动的专业工作区。

沉浸模式只改变导航呈现，不改变 D1 的业务状态、数据源、模块切换事务或权限。

## 2. 当前组件结构

``` text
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
            ├── Overview / Items / Links / Settings
            └── CreativeModuleHost
                └── DEV_CREATIVE_MODULES
                    ├── GitRiskPanel
                    ├── AgentsPanel
                    └── BuildTracePanel
```

## 3. 状态所有权

  ---------------------------------------------------------------------------------------------------------------
  状态                      唯一所有者/事实源                            不允许的副本
  ------------------------- -------------------------------------------- ----------------------------------------
  `workspacePresentation`   `workbench_layout.workspacePresentation`     项目 `layout_json`、另一个持久化 state

  当前 route                `WorkbenchShell` / 路由契约                  WorkspaceNavigation 自维护 route

  当前项目                  `WorkbenchShell` + 项目服务                  Panel 私有 projectId 事实源

  Profile                   `resolveWorkspaceProfile(project.kind)`      Shell 手写五类模块清单

  `activeModule`            `ProjectWorkspacePanel` + 项目布局           Shell 再保存 activeModule

  模块顺序/显隐             `workspace_instances.layout_json`            新建 immersive 专属布局表

  全局导航排序/显隐         `navigationRegistry` + `navigation_layout`   GlobalFeatureLauncher 自维护另一份配置

  正文草稿                  正文编辑器和既有 flush/save 链               导航组件缓存正文

  D1 业务事实               D1 后端、DevWorkbench 服务、只读台账         前端生成假状态
  ---------------------------------------------------------------------------------------------------------------

## 4. Global / Immersive 有效状态

`workbench_layout` v2 增加用户级偏好：

``` ts
type WorkbenchPresentation = "global" | "immersive";
```

有效沉浸态由纯函数派生：

``` ts
effectiveImmersive =
  workspacePresentation === "immersive" &&
  route === "workspace" &&
  selectedProject !== null;
```

关键语义： 1. v1 用户配置升级后 `workspacePresentation` 默认 `global`。 2. 显式进入沉浸模式会持久化偏好。 3. 显式退出会持久化 `global`。 4. 临时离开 workspace 访问全局功能只让有效沉浸态变为 false，不清除用户偏好。 5. 返回 workspace 后按偏好恢复沉浸模式。 6. 无项目时不得显示有效沉浸态。 7. 模式切换不得改变项目、模块、模块顺序、隐藏模块或右栏宽度。

## 5. 导航数据流

### 5.1 Profile 导航派生

``` text
project.kind
  -> resolveWorkspaceProfile()
  -> resolveModuleOrder(profile, project.layout)
  -> resolveNavGroups(profile, project.layout)
  -> activeModule validation
  -> Global horizontal nav OR Immersive WorkspaceNavigation
```

不得在 Shell 中复制 Profile 模块清单。新模块必须由 Profile 声明并由模块注册表提供实际组件。

### 5.2 模块点击

``` text
SectionNavigation / WorkspaceNavigation
  -> callback
  -> ProjectWorkspacePanel.switchModule / switchGroup
  -> (if leaving manuscript) flush
  -> context.saveModule()
  -> project layout persistence
  -> activeModule render
```

所有导航呈现必须走同一事务。方向键只移动焦点，不自动切换模块。WorkspaceNavigation 不允许直接修改 `localModule`、`context.saveModule` 或调用 IPC。

### 5.3 全局功能召回

GlobalFeatureLauncher 应从 `navigationRegistry`、`navigation_layout`、`openEntry` / `goRoute` 派生菜单。

不得： - 手写第二份全局功能 ID 列表。 - 把 D1 专业模块加入全局 navigationRegistry。 - 绕过现有 TabLeaveGuard。 - 临时访问全局功能时清除沉浸偏好。

当前 Shell 源码还包含最近访问和 Profile 专属快速创建相关逻辑；`ProjectWorkspacePanel` 也已挂接 `WorkbenchPageDetail` 右侧上下文宿主。但当前 D1 右侧只显示项目类型、当前模块、模块布局等通用事实，不应描述为完整的 D1 专业上下文。收藏、工作空间范围搜索和快捷键等 P1 项也不能因部分代码存在而推定完成。上述项目属于沉浸体验扩展项，应与 `docs/immersive-workspace/08-分阶段实施计划.md` 的 P1 状态对齐，而不是被误认为 D1 新业务数据模型。

### 5.4 顶栏搜索与模式开关几何（第二轮共享层修复）

真实 Tauri 窗口复现：`.wb-topbar-mode` 在横向流中占位，而 `.wb-search-field` 在 `min-width:1100px` 绝对定位并锚定 40%；旧公式只计算品牌与项目选择器，未计算 P0 新增模式开关，导致约 1200–1500 CSS px 宽时搜索框覆盖模式按钮命中区，沉浸开关不可点击。

最小修复在 `src/workbench/workbench.css`：

- 搜索框左锚点改为 45%（1100–1399）与 55%（1400 及以上），标签文字在 1399 以下隐藏。
- 960 / 1100 / 1200 / 1280 / 1400 / 1440 实测模式组、全局功能组与搜索框均无几何重叠；证据 `tmp/acceptance/development-workspace-round2/evidence/topbar-geometry.json`。

该修改只修复 D1 双模式验收的共享呈现阻塞，不改变导航或业务状态所有权。

## 6. 数据流

### 6.1 D1 领域命令

``` text
GitRiskPanel / AgentsPanel / BuildTracePanel
  -> development/ipc.ts
  -> creativeInvoke()
  -> dws_* Tauri command
  -> development_workspace.rs
  -> SQLite / dev_workbench service / Git read-only / tmp integration ledger
```

### 6.2 任务关联

``` text
ProjectWorkspacePanel links -> workspace_task_links -> existing tasks
D1 evidence association     -> dws_task_links       -> repo/task/handoff/build/acceptance
```

`workspace_task_links` 是通用项目任务关联；`dws_task_links` 是开发证据关联。不能因为两者都有 taskId 而合并。

### 6.3 构建追溯

-   每个关联仓库可以提供自己的 `tmp/integration` 台账。
-   可显式指定 ledgerDir。
-   多来源解析时必须保留来源仓库信息。
-   台账只读，不触发构建。
-   解析维持文件大小、数量和总预算上限。
-   `dws_build_trace` 的 DTO 继续以 camelCase 返回；第二轮新增 `acceptanceError`、`acceptanceRecordsTruncated`、`acceptanceTasksCovered`、`acceptanceTasksTotal`。任务上限 20、验收记录上限 100 不变；任务 ID 先去重再稳定排序，验收记录按 `created_at DESC, id ASC`。
-   单个任务的验收读取失败不丢弃其他任务可读记录，错误按 taskId 聚合返回；前端不得把空记录或读取失败解释为「暂无人工验收记录」。

### 6.4 Git 探测

-   使用既有只读 Git 探测能力。
-   只读取分支、HEAD、status、Worktree 等事实。
-   读取失败与零改动必须区分。
-   本机探测快照不能冒充人工验收历史。

## 7. 共享文件修改边界

D1 自有文件优先： - `src/workbench/creative/development/` - `src-tauri/src/commands/development_workspace.rs` - 对应 D1 测试 - D1 专题文档

以下属于共享架构文件，修改前必须由集成负责人确认唯一写入者： - `src/workbench/WorkbenchShell.tsx` - `src/workbench/workbench.css` - `src/workbench/ProjectWorkspacePanel.tsx` - `src/workbench/ProjectWorkspacePanel.css` - `src/workbench/WorkspaceNavigation.tsx` - `src/lib/workbenchLayout.ts` - `src/components/ui/SectionNavigation.tsx` - `src/components/ui/section-navigation.css` - `src/workspace/workspaceProfiles.ts` - `src/lib/bridge.ts` - `src-tauri/src/lib.rs` - `src-tauri/src/db/mod.rs` - `src-tauri/src/commands/backup.rs`

除非本轮确认存在共享层缺陷，否则 D1 修复不应顺手重构这些文件。

## 8. 架构红线

1.  不创建五套工作空间外壳。
2.  不在 Shell 复制 `activeModule`。
3.  不创建第二份全局导航注册表。
4.  不把项目模块布局写进 `workbench_layout`。
5.  不把用户级呈现偏好写进 `workspace_instances.layout_json`。
6.  不绕过 `switchModule` / `switchGroup` / 正文 flush。
7.  不创建第二套任务、Agent、Git、构建或验收系统。
8.  不把 Agent completed 等同于人工验收通过。
9.  不把 Git 风险提示转成未经定义的风险评分。
10. 不将部分/失败数据伪装为完整或零值。

## 9. 当前文档漂移

`docs/immersive-workspace/08-分阶段实施计划.md` 的 P1 清单包括 Profile 专属快速创建、右侧上下文、最近访问/收藏、工作空间范围搜索和快捷键接入。

当前源码已能确认其中至少部分项目存在实现（Profile 专属快速创建、最近访问、沉浸态右侧上下文）。这只是 `implemented` 证据，不代表 `test_executed` 或 `runtime_verified`。需要由工作台维护角色独立核对并更新沉浸模式文档。
