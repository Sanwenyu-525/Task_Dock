# 05 · 开发 Agent 执行提示词

> 文档生命周期 A：Proposed；ADR 状态 B：不适用（尚未形成 Accepted ADR）。
> 实现状态 C：not_applicable（指本文新增方案，不覆盖已有模块的实现状态）。
> 验证证据 D：本轮源码静态核对；未执行项目测试或桌面运行，不登记 test_executed/runtime_verified/release_verified。
> 验收结论 E：NOT_ASSESSED。
> 日期：2026-12-05；源码观察基准：main@9d35b66 + 本轮读取时的共享未提交工作树。
> 文档类型：Engineering Handoff / Execution Prompt；责任模块：Development Workspace / Planning / Collab / Project Hub。
> 事实依据：本包 01–04 与 06；具体源码见 S01–S20；来源编号见《06-源码依据与验证边界》。
> 权限边界：本包交付设计与执行提示词，不修改仓库、业务数据、数据库迁移或正式授权配置。

## 使用说明

下面的执行任务供后续得到开发授权的 Agent 使用。本轮用户批准的是形成设计方案，本包本身不替代数据库迁移、重构、部署和破坏性操作授权。

主提示词默认实施 L0/L1；L2 的新关系、L3 质量聚合、L4 版本发布必须按各阶段边界启动。不能只因为收到整个文档包就一次开发所有阶段。

---

# 主 Agent 任务：Task Dock 可视化研发管理 L0/L1

## 一、业务目标

在开发工作空间内，通过现有 `projectManagement` 入口承载需求、Feature、Bug、Task 和方案的统一工作项视图。第一轮交付真实列表、分类型看板、共享对象详情和既有动作；不增加第二套业务数据库。

先读取本包 01–06，再核对当前工程。设计与源码冲突时明确记录差异；不得把 Proposed 设计冒充现有方法或直接覆盖已演进的实现。

## 二、开工前必须调查并报告

1. 读取 workspace 信息、当前 HEAD、git status 和目标路径的 staged/unstaged Diff。
2. 阅读当前 docs/WORKSPACE_PROJECTS.md、ADR-0027、DOCUMENTATION_GOVERNANCE、ACCEPTANCE_ROUTING；重新确认它们的状态与权限边界。
3. 从 ProjectWorkspacePanel→ProjectManagementPanel→PlanningWorkspace→FeatureTaskLinks→IPC→Rust 服务还原真实链路。
4. 核对 CollabPanel、collab::service::Core、issue.rs、plan.rs、actor.rs 的能力、项目 ID 语义和写事务。
5. 核对交付物维护服务，当前不能再按“只有只读”开发第二套服务。
6. 核对共享 GraphCanvas 与 pageDetail 宿主，禁止复制第三套画布或右栏。
7. 核对上一轮 P2 修复是否已经存在。存在则执行相关回归，不重复补丁；缺失则先记录前置阻塞和修复范围。

本次观察基线是 main@9d35b66 加未提交工作树，不保证你开工时 HEAD 相同。严禁 git reset/restore/clean、覆盖用户修改、git add . 或把别的任务纳入提交。

## 三、冻结界面归属

- development Profile 可将 projectManagement 文案改为「研发管理」，ID 不变。
- development Profile 可将 visuals 文案改为「设计画布」，不改变其它 Profile。
- ProjectManagementPanel 为开发项目增加 workItems 子视图，其余 plan/capability/delivery 保留。
- overview 继续摘要，不建设另一套需求 CRUD。
- items 继续轻量项目事项；不把 Issue、Feature 和 Task 全部迁进去。
- 公共入口装配由主 Agent 唯一负责，避免多人修改 ProjectManagementPanel/WorkbenchShell。

## 四、拟新增文件与方法（这是设计名称，不是现成 API）

### A. 只读服务端聚合

建议新增 `src-tauri/src/development_lifecycle/`，按实际项目分层规范拆为 scope、queries、projection、types、tests；命令适配放 `commands/development_lifecycle.rs`。

方法级责任：

| 方法候选 | 输入/输出 | 必须做到 |
|---|---|---|
| resolve_lifecycle_scope | actor + workspaceProjectId + planScope → 授权计划集合 | 根存在/授权、计划归属、归档读取策略；不创建计划 |
| list_work_items | scope + filters + page → 类型化列表与 coverage | 分页、稳定排序、原生状态、Task 归属去重 |
| get_lifecycle_summary | scope + filters → 分域计数 | 与列表口径一致；缺数不当 0；不扫描磁盘 |
| get_work_item | scope + EntityRef → 摘要及动作 | 再次授权，缺失/归档/错误分开 |
| list_neighbors | scope + center + bounds → 节点边 | L1 只读可先实现已有关系；派生路径标注来源 |

L1 不新增数据库表。尽量复用 conn 级读取函数；缺少时添加集中查询函数，不在 Tauri 命令、React 和 MCP 中各写一遍 SQL。数据库内的一页和计数使用相同读事务，文件证据另外标记采样时点。

新接口按项目规范注册一次；所有入口使用统一错误模型。外部 Agent 接入应接同一服务并保留授权；本轮未接入的通道必须标记未实现，不因为 Tauri 注册了就写 MCP 已支持。

### B. 前端模型与 IPC

建议新增：
- `src/lib/developmentLifecycle.ts`
- `src/workbench/creative/development/lifecycle/types.ts`
- `src/workbench/creative/development/lifecycle/adapters.ts`
- `src/workbench/creative/development/lifecycle/useLifecycleQuery.ts`
- `src/workbench/creative/development/lifecycle/useLifecycleSelection.ts`

方法级责任：
- `queryLifecycleItems`：只做 invokeCommand 参数/DTO 映射。
- `toWorkItemProjection`：显式转换原生 DTO，保留状态和优先级命名空间；禁止丢 planId。
- `resolveObjectAction`：基于类型和服务端能力分派到现有命令；不是通用 setStatus。
- `useLifecycleQuery`：分页、请求代次、范围指纹、重试、同项目旧数据标记与跨项目立即隔离。
- `useLifecycleSelection`：选中对象、返回来源和滚动锚点；只保存 EntityRef，不复制业务对象成为权威缓存。

### C. 页面与详情

建议新增同目录 `LifecycleWorkspace.tsx`、`LifecycleToolbar.tsx`、`LifecycleList.tsx`、`LifecycleBoard.tsx`、`LifecycleObjectSummary.tsx`。

- `LifecycleWorkspace` 只装配视图、查询与选择；不塞所有表单、SQL 和状态机。
- `LifecycleList` 和 `LifecycleBoard` 使用同一查询结果与筛选。
- `LifecycleObjectSummary` 通过现有 WorkbenchPageDetail 投送内容；宿主为空时提供中央详情/统一抽屉入口。
- Issue、Bug、方案复杂表单优先从 CollabPanel 抽取可复用内核，不直接复制整个面板，不带入它自己的计划选择器。
- Feature 复用规划详情，Task 复用现有上下文/编辑入口，设计文档跳转现有 Visual Workbench。

## 五、状态与交互红线

1. Issue(kind=feature) 在 UI 标为功能需求；Planning Feature 标为功能，不混淆。
2. Task 首轮按真实 pending/completed 展示，不把 Agent run 状态写进 tasks.status。
3. 全部对象混合看板不允许跨类型拖动。
4. Bug 验证、方案批准、交付验收使用专门动作及权限，不可直接更新 status。
5. 拖拽结束后才提交，提交失败恢复原列；关键动作弹出原因/证据表单。
6. 错误恢复依据稳定错误码。更新 Rust 错误码时同步前端白名单、国际化、上下文传递和测试。
7. 没有真实读取能力的计数显示不可用，不填 0；不同来源采样不假装同一数据库快照。
8. 不通过 source_content 或 localStorage 保存业务关系。

## 六、L1 必须交付的用户路径

在隔离测试项目中：录入需求与 Bug→搜索筛选→打开对应详情→合法状态动作→查看已有方案/任务/功能关联→进入原编辑器→返回原选择。

切换到其他项目后不保留旧标题、选择器、弹窗、未保存操作目标。归档计划只读。失败、空态、重试、长标题、键盘和窄窗都必须可用。

## 七、测试与交付

按 04 的 LC-01 至 LC-24 中与 L1 相关的矩阵补测试。单纯新增快照断言不能代替用户操作测试。

主 Agent 负责独立执行定向 Vitest、typecheck、相关 Rust 测试、样式/架构/文档检查与真实 Dev。报告标明实际环境、命令、退出码、未验证事项；共享仓编译失败不能标 PASS，历史测试不能改成本轮。

L1 完成后停止扩展，交付当前功能与 L2 前置项。不要自动开始数据库关系迁移或软件版本系统。

---

# L2 专项任务：缺失关系与业务图谱（单独授权后执行）

## 目标

让用户直接管理需求→功能、Bug→影响功能、Bug→修复任务，并在关系图上看到真实端点与来源。

## 先做关系，不先画假连线

1. 重新全仓查验已有 Issue–Feature/Issue–Task 实现和 collab_plan_links.feature 的实际写路径。
2. 不存在等价完整能力时，按 03 评审新增最小领域关系表；迁移号动态分配。
3. 提供 `link_issue_feature` / `unlink_issue_feature` / `link_issue_task` / `unlink_issue_task` 及双向查询（候选命名）。
4. 校验 root/plan/实体归属、Actor、归档、关系类型、Bug 专用关系与 Issue.kind 的兼容。
5. 同步最后项目任务来源保护；关联存在时，不允许解绑留下无归属强关系。
6. 同步备份登记、实际恢复序列、非空往返和旧备份兼容测试。
7. 提供「创建功能并关联」原子编排，不删除来源需求、不自动关闭需求。

## 图谱方法级分工

- `projectTraceGraph`：从真实关系构建 typed nodes/edges，Bug 与 Issue 共用身份，不按标题去重。
- `expandTraceNeighborhood`：受深度/节点/边上限控制，派生路径带 via 和来源。
- `resolveEdgeActions`：只允许编辑真实直接关系；没有权限/服务就不提供写按钮。
- `requestLinkIntent`：拖线后生成候选动作、确认提交，失败回原图，不直接调用图文档保存。
- `openTraceObject`：复用既有项目导航与详情，显式传 workspaceProjectId/planningProjectId。

复用 GraphCanvas、useGraphViewport、screenToWorld。禁止复制 GraphEditor 的设计文档版本机制来存业务关系，也禁止通过 GraphPreview 的静态 img 假装可交互图谱。

## L2 验收

至少完成 04 的 LC-10 至 LC-16、LC-19、LC-24、LC-25。演示一个需求关联两个 Feature、一个 Feature 多 Task、一个 Bug 多修复 Task；删除一条关系不删除任何实体；派生边不可误改为直接边。

图谱需要与列表/看板共享筛选与选中，不能只做一张独立展示页。

---

# L3/L4 任务准入说明

L3 才做路线图与质量聚合，L4 才做结构化功能验收和软件版本发布清单。先复用 DWS/Collab Evidence/Project Hub Deliverables，再评审缺失模型。不要因看到 game_test_runs 或 game_release_refs 就直接把开发项目写进去。

每条验收结果必须标明适用的需求/代码版本；Agent completed、Task completed、Build success、Bug verified、Deliverable accepted、Release published 是不同事实。

远程部署、生产凭据、数据删除和破坏性迁移必须另行解释影响并获得授权。

---

# 独立验收 Agent 提示词

你负责验收，不负责替开发 Agent 证明其报告正确。先读真实 Diff、状态、服务、UI 和测试，再核对报告。

审查范围：
- 从用户入口到 SQLite/证据的完整链路。
- 查询作用域、身份/权限、分页和总数。
- 状态动作是否绕过领域服务。
- 图谱关系是否来自真实持久化记录。
- 旧响应、失效计划和错误恢复路径。
- 归档、并发、幂等、删除和备份恢复。
- 列表/看板/路线图/关系图是否用同一实体 ID 与选择上下文。
- 右栏不可用、长标题、空态、部分失败、深浅主题、键盘、拖拽和 DPI。
- AI/Agent 是否只能提出/执行允许动作，是否把自述完成误当人工验收。

报告先给 PASS / CONDITIONAL_PASS / FAIL / BLOCKED，再列具体文件、方法、复现步骤、根因、修复范围和验收标准。必须区分已实现、已有测试、本轮执行通过、未验证。

不因为历史 37 个前端用例或 16 个 Rust 用例通过，就宣布新增生命周期工作台通过；测试必须覆盖本轮新增行为和当前源码基线。
