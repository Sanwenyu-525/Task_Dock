# 开发工作空间（D1）领域说明

> 文档状态：Current（第二轮实现与运行证据已回填） 文档类型：Workspace Domain Specification 工作空间类型：`development` 责任模块：Development Workspace（D1） 最后更新：2026-11-25 最后源码核对：2026-11-25 核对基准：`main@17005ef` + 当前未提交工作区（dirty）

## 1. 领域定位

开发工作空间服务于希望把软件项目开发过程托管在 Task Dock 中的用户。

核心任务： 1. 查看开发项目进度和下一步事项。 2. 了解一个或多个关联仓库的 Git / Worktree 事实和风险提示。 3. 追踪 Agent 交接包、执行轮次和人工验收记录。 4. 汇总现有构建台账、快照、日志和产物信息。 5. 将全局任务与开发项目、仓库、交接包、构建和验收证据建立关联。 6. 管理开发项目配置、仓库登记和公共项目资源。

开发工作空间不是 IDE、Git 客户端、CI/CD 执行器，也不是另一套 Agent 运行管理系统。它组织和追溯已有系统的事实，不复制这些系统的执行职责。

## 2. 领域边界

  ----------------------------------------------------------------------------------------------------
  边界                         归属                    说明
  ---------------------------- ----------------------- -----------------------------------------------
  项目身份、创建、归档、删除   公共项目中枢            `workspace_projects` 是项目根

  项目事项                     公共项目工作空间        `workspace_items`，D1 不另建事项表

  全局任务本体                 任务系统                D1 不复制任务

  项目 ↔ 全局任务通用关联      公共项目工作空间        `workspace_task_links`

  开发仓库登记                 DevWorkbench 基础设施   `dev_projects`

  Agent 交接包和人工验收       既有 DevWorkbench       `dev_handoff_packs`、`dev_acceptance_records`

  D1 证据关联                  开发工作空间            `dws_task_links`

  Git 探测快照                 D1 后端                 `dws_workspace_probes`，本机瞬时事实

  构建台账                     既有集成流程            只读解析仓库 `tmp/integration`

  导航与沉浸模式               公共工作台              D1 只提供 Profile 和模块
  ----------------------------------------------------------------------------------------------------

## 3. 七个模块

  --------------------------------------------------------------------------------------------------------------------------------------------------------------------------
               顺序 模块 ID       页面          主要职责                                                  主要数据
  ----------------- ------------- ------------- --------------------------------------------------------- ------------------------------------------------------------------
                  1 `overview`    概览          汇总进度、事项、Git、Agent、构建和任务入口                项目上下文、事项、任务关联、探测/Agent 摘要

                  2 `items`       开发事项      管理事项、阶段、状态、搜索与筛选                          `workspace_items`

                  3 `git`         仓库与风险    展示仓库、分支、HEAD、改动文件、Worktree 和风险提示       `dev_projects`、Git 只读探测、`dws_workspace_probes`

                  4 `agents`      Agent 接续    展示交接包、Agent 完成轮次和人工验收记录                  `dev_handoff_packs`、Agent 轮次、`dev_acceptance_records`

                  5 `builds`      构建与验收    只读展示构建台账、快照、日志、产物和人工验收              `tmp/integration`、`dws_task_links`、`dev_acceptance_records`

                  6 `links`       任务关联      关联和解除关联全局任务                                    `workspace_task_links`、任务系统

                  7 `settings`    设置          编辑项目元数据、关联仓库、资源和能力说明，归档/删除项目   `workspace_projects`、`dev_projects`、`workspace_resource_links`
  --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

`DEV_CREATIVE_MODULES` 当前注册 `git`、`agents`、`builds` 三个专业模块；概览、事项、任务关联和设置由 `ProjectWorkspacePanel` 承载。

## 4. 关键业务规则

### 4.1 概览

-   只展示真实可读取的数据。
-   区分加载中、已加载为空、读取失败。
-   不把「未读取」显示为零。
-   不虚构构建成功率、最近活动或风险评分。

### 4.2 仓库与风险

-   Git / Worktree 探测只读。
-   目录失效、Git 不可用、非仓库、改动清单读取失败必须与「零改动」区分。
-   后端 level 是 `info` / `warn`，UI 不得擅自映射成没有依据的中/高风险分值。
-   不提供 reset、stash、clean、checkout、merge、push 等写操作。
-   探测快照不是验收历史。

### 4.3 Agent 接续

-   Agent `completed` 仅表示 Agent 自述完成。
-   只有 `dev_acceptance_records` 中真实存在的人工记录才能表示人工验收结论。
-   交接包、Agent 轮次和人工验收记录必须分开表达。
-   任务切换时清除旧数据并防止旧异步请求覆盖新任务。
-   读取失败必须可见，不能静默变成「暂无记录」。

### 4.4 构建与验收

-   `tmp/integration` 台账只读解析，不启动构建。
-   多仓库台账必须保留来源仓库信息。
-   构建状态必须联合状态字符串和退出码判断。
-   成功别名为 `succeeded` / `success`，失败别名为 `failed` / `failure`；成功 + 非零退出码、失败 + 零退出码、未知状态 + 零退出码均不得显示绿色成功。
-   未知状态、缺少退出码、状态与退出码冲突均不能显示绿色成功。
-   人工验收记录读取失败或被截断时必须明确告知用户。
-   `dws_build_trace` 返回覆盖任务数 / 可识别总任务数、100 条截断标志和分任务读取错误；单个任务读取失败不能丢掉其他任务的可读记录。

## 5. 数据所有权

  ------------------------------------------------------------------------------------------------------------------
  实体/数据         唯一事实来源                        作用域            边界
  ----------------- ----------------------------------- ----------------- ------------------------------------------
  项目根            `workspace_projects`                项目              五种 Profile 共用

  项目模块布局      `workspace_instances.layout_json`   单项目            activeModule、moduleOrder、hiddenModules

  开发事项          `workspace_items`                   项目              不另建事项表

  通用任务关联      `workspace_task_links`              项目 ↔ 任务       不复制任务本体

  仓库登记          `dev_projects`                      全局仓库登记      项目通过弱引用关联

  交接包            `dev_handoff_packs`                 开发任务          复用 DevWorkbench

  人工验收          `dev_acceptance_records`            开发任务          人工追加式结论

  证据关联          `dws_task_links`                    开发项目          仓库、任务、交接包、构建、验收记录

  Git 探测快照      `dws_workspace_probes`              本机 + 项目       瞬时观测，不是验收历史

  构建台账          仓库 `tmp/integration`              仓库              只读文件来源

  项目资源关联      `workspace_resource_links`          项目              只关联笔记、Agent 会话和产物
  ------------------------------------------------------------------------------------------------------------------

### 5.1 v63 关系边界

-   `dws_task_links.project_id` 外键指向 `workspace_projects`，项目删除时级联删除关联行。
-   `dws_task_links.dev_project_id` 外键指向 `dev_projects`，仓库登记删除时置空。
-   `task_id`、`handoff_pack_id`、`build_id`、`acceptance_record_id` 是弱引用，不通过外键删除目标数据。
-   `dws_workspace_probes` 保存 Git 探测时间、分支、HEAD、dirty 计数、改动文件和风险 JSON。
-   探测快照不能宣称为跨设备同步的完整历史或验收证据。

`workspace_task_links` 是通用项目任务关联；`dws_task_links` 是 D1 证据关联。两者目的不同，不能互相替代。

## 6. IPC 与后端

D1 IPC 唯一出口是 `src/workbench/creative/development/ipc.ts`，通过 `creativeInvoke` 进入 Tauri。

当前命令： - `dws_development_summary` - `dws_task_link_save` - `dws_task_link_list` - `dws_task_link_delete` - `dws_task_handoff` - `dws_build_trace` - `dws_git_risk_probe` - `fs_reveal`（复用既有文件系统能力）

不要在组件中直接导入 Tauri `invoke`，不要在 `src/lib/bridge.ts` 复制第二套 D1 命令包装，不要新建第二套 Agent 或构建执行服务。

## 7. 归档、删除和安全边界

-   归档项目可读取但禁止写入。前端必须禁用事项新增/状态/删除、任务关联新增/解除和项目信息编辑；后端门禁仍作为绕过 UI 的最后防线。归档/恢复生命周期入口保持可用。
-   删除项目只删除项目拥有的元数据和关联，不得删除仓库目录、外部文件、全局任务或外部 Agent 会话。
-   Git 探测只允许读取命令。
-   台账解析维持既有大小、数量和总预算上限。
-   Agent 轮次不能自动变更任务状态或写入人工验收结论。

## 8. 导航边界

D1 有 Global 与 Immersive 两种呈现，但只有一套业务状态： - Global：全局左侧导航 + 项目横向模块导航。 - Immersive：当前 Profile 的纵向专属导航替代全局左导航。 - 两种模式共用同一个 `ProjectWorkspacePanel` 和业务内容。 - `WorkspaceNavigation` 只呈现 Panel 已计算的导航视图模型。 - `WorkspaceNavigation` 不拥有 activeModule，不读写项目布局，不调用 IPC。 - 模块切换必须调用 Panel 的 `switchModule` / `switchGroup`。 - D1 不维护第二份全局导航清单，也不将专业模块注册到 `navigationRegistry`。

完整状态机与兼容规则见 `docs/immersive-workspace/`。
