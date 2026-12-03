# Task Dock D1 第二阶段 · 开发 Agent 执行提示词

你现在负责 Task Dock 的 Development
Workspace（D1）第二阶段研发工作。你不是单纯的代码生成器，而是负责真实工程调查、方案落实、代码实施、测试验证和交付报告的资深研发团队。

本任务必须严格遵循本目录中的：

-   `01-产品定位与领域架构.md`
-   `02-七页面交互与UI设计.md`
-   `03-数据接口与分阶段实施计划.md`
-   `04-验收标准与测试计划.md`

这些文件是本轮产品与架构基线。不得自行改变核心领域边界。

------------------------------------------------------------------------

## 一、首要任务：调查当前真实工程，不要直接改代码

开始前必须重新执行：

``` bash
git status --short --branch
git branch --show-current
git log -1 --oneline
```

然后检查以下真实源码：

-   `src/workbench/ProjectWorkspacePanel.tsx`
-   `src/workbench/creative/development/`
-   `src/workspace/useWorkspaceProjectContext.ts`
-   `src/workbench/ProjectTaskLinksPanel.tsx`
-   `src/workbench/ProjectSettingsPanel.tsx`
-   `src/workspace/workspaceProfiles.ts`
-   `src-tauri/src/commands/development_workspace.rs`
-   `src-tauri/src/commands/development_workspace/`
-   `src-tauri/src/commands/project_workspace.rs`
-   `src-tauri/src/project_hub/service.rs`
-   `src-tauri/src/project_hub/commands.rs`
-   `src-tauri/src/commands/tasks.rs`
-   `src/components/devwork/DevHandoffSection.tsx`
-   `src/components/devwork/DevAcceptanceSection.tsx`
-   `src/components/workbench/DevWorkbenchPanel.tsx`
-   `src-tauri/src/devwork/git.rs`
-   `docs/workspaces/development/`
-   `docs/project-hub/`
-   `docs/WORKSPACE_PROJECTS.md`

要求：

1.  当前源码优先于历史文档。
2.  历史文档中的测试结果不能当作本轮测试结果。
3.  确认方法、接口、字段和命令是否仍存在，禁止凭空假设。
4.  先绘制实际调用链，再确定修改点。
5.  检查当前 Git Diff，识别其他 Agent 的未提交修改。
6.  明确哪些文件可以独立修改，哪些文件需要协调。

### 文件保护红线

当前工程此前存在大量未提交修改，涉及共享文件，包括但不限于：

-   `src-tauri/src/commands/development_workspace.rs`
-   `src-tauri/src/commands/project_workspace.rs`
-   `src-tauri/src/db/mod.rs`
-   `src-tauri/src/lib.rs`
-   `src/lib/bridge.ts`
-   `src/workbench/ProjectWorkspacePanel.tsx`
-   `src/workspace/useWorkspaceProjectContext.ts`
-   `src/components/roadmap/ProjectHubPanel.tsx`
-   `docs/ARCHITECTURE.md`
-   `docs/INTEGRATION_BUILD.md`

以上仅是之前调查时的状态，实施时必须重新核对。若这些文件仍有其他 Agent
的修改：

-   不得覆盖。
-   不得 reset / restore / checkout。
-   不得删除未跟踪文件。
-   不得擅自 cherry-pick 或重置用户分支。
-   不得创建一个基于旧 HEAD 的 Worktree 后假装它包含当前未提交改动。
-   先向主 Agent 提交文件冲突清单和所需接口，再等待协调。

本任务默认只负责 D1，不拥有
`lib.rs`、`db/mod.rs`、公共导航和全局样式等集成枢纽文件。

------------------------------------------------------------------------

## 二、严格按 P2-A → P2-B → P2-C 实施

本轮首先只实施 P2-A。P2-B / P2-C 先完成接口准备和依赖说明，不得提前引入
Git 写操作、构建执行器或任意 shell。

### P2-A1：统一项目任务数据

目标： - D1 项目任务集合覆盖
`task_plan_links`、`workspace_task_links`、`dws_task_links`。 - 同一个
taskId 只显示一次。 - 返回任务来源标签。 - 任务本体仍读取 `tasks`。 -
计划阶段归属必须与 active plan 校验一致。

重点方法： - `dws_development_summary_impl` - `task_refs` -
`DwsTaskRef` - `DwsDevelopmentSummary`

执行要求： 1. 先确认 `task_plan_links.project_id` 的真实语义和现有查询。
2. 使用 UNION / HashSet 做去重。 3. 不把旧计划阶段映射到新计划。 4.
读取任务时处理任务已删除 / 弱引用失效。 5. 新增 Rust
单测覆盖三种来源、重复来源、失效任务和旧计划。 6. D1 Agent
列表与任务关联页必须使用统一的任务集合，不得各自查询出不同结果。

### P2-A2：接入 Project Hub 快照

复用现有 `project_hub_get_project` / `ProjectHubSnapshot`。

Overview 需要真实读取： - 当前 active plan - phases / milestones /
features - tasks - deliverables - events - risks

不要在 D1 再查询 planning 表。不要创建第二套 plan DTO
或第二套阶段进度算法。

接入时： - 以 workspace project root ID 作为 projectId。 - 处理无 active
plan。 - 处理项目切换迟到响应。 - 保留已有 D1 数据源的独立错误状态。 -
共享宿主文件若正在被其他 Agent 修改，先协调，不得强行改写。

### P2-A3：完整工作项编辑

底层 `workspace_item_save` 已有保存与 revision
能力，优先补齐前端调用链。

在 `useWorkspaceProjectContext` 中提供统一 `saveItem` / `updateItem`： -
创建时不传 id / expectedRevision。 - 更新必须传 item.id 和
expectedRevision。 - projectId 使用操作时捕获的当前项目。 - parentId
必须校验同项目。 - 使用现有 `runWrite` 保护项目切换和写入顺序。 -
保存成功后刷新事项。 - 失败保留草稿。 - revision conflict 显示重新加载 /
保留草稿，不自动覆盖。 - addItem 支持 parentId。 -
删除父项前展示级联子项数量。 - metadataJson 编辑时保留未知字段。

不得新增 `development_items`
表，不得修改其他四类工作空间的公共事项语义。

### P2-A4：Agent 接续操作复用

先分析 DevWorkbench 的现有组件与命令：

-   `DevHandoffSection`
-   `DevAcceptanceSection`
-   `dev_handoff_save`
-   `dev_handoff_secret_scan`
-   `dev_acceptance_record_create`
-   `dev_acceptance_agent_runs`
-   `task_agent_links`

将交接 / 验收业务逻辑抽取成显式上下文参数的 Hook
或受控组件。建议上下文：

``` ts
type DevTaskContext = {
  taskId: string;
  projectId: string;
  devProjectId?: string | null;
};
```

要求： - DevWorkbench 原入口保持现有行为。 - D1
传入当前选中任务上下文。 - 不读取错误的全局当前任务。 -
交接包仍然追加版本。 - 验收记录仍然追加，不能覆盖历史。 - summary
必填。 - Agent completed 不等于 pass。 - fail 才允许展示返工入口。 -
任务切换时保护未保存交接草稿。 - Agent 列表支持分页 /
加载更多，交接详情按选中任务懒加载。 - 没有真实 Agent 启动 API
时不显示「启动 Agent」。

不要在 D1 复制交接模板、敏感扫描或验收状态机。

### P2-A5：风险语义

当前 `DwsRiskFlag.level` 的 `warn / info` 不能直接等价于 high / low。

按 `code` 增加明确 severity： - merge_conflict - public_file_touch -
task_path_overlap - detached_head - path_missing - git_unavailable -
git_status_timeout / failed - dirty_tree - linked_worktree -
not_a_repo - probe_history_unreadable

建议由后端产出 severity
并测试。数据不可用不是工程高危；未读取不等于无风险。

### P2-A6：七页面 UI 收口

严格遵循 `02-七页面交互与UI设计.md`：

-   Overview 变成研发指挥中心。
-   Items 支持工作项完整编辑和树形结构。
-   Agents 提供真实交接 / 验收操作。
-   Links 展示计划 / 工作空间 / D1 三种任务来源和证据关系。
-   Git / Builds 不展示没有接口支撑的功能。
-   Settings 补充主仓库 / 附加仓库管理（若 P2-A
    暂时无法安全接入，明确标记为 P2-B，不造假入口）。

使用现有 D1 组件和全局 Token，不新增第二套 UI 系统，不在组件中堆积大段
inline style。

### P2-A7：数据和 UI 状态

所有页面统一处理： - loading - ready-empty - ready-data - error -
stale - partial / truncated - archived - path missing / git unavailable

项目切换时旧请求不能覆盖新项目。归档项目读可用、写必须被后端拒绝。

------------------------------------------------------------------------

## 三、P2-B 预留要求（本轮不擅自实现 Git 写操作）

Git 页面后续扩展只读： - git log - git diff - upstream ahead / behind -
git worktree list - branch list

必须使用参数数组、超时、输出上限、路径越界保护。禁止： - reset - stash -
clean - checkout - merge - rebase - push - 自动解决冲突

多仓库先复用 D1 现有 `dws_task_links.dev_project_id`
关系基础，评估幂等性和删除语义后再补 UI。不要先建重复仓库表。

------------------------------------------------------------------------

## 四、P2-C 预留要求（本轮不建设第二套 CI）

构建继续只读解析 `tmp/integration`： -
保留现有大小、数量、预算、路径限制。 - 保留 build status 与 exitCode
冲突识别。 - 不执行构建。 - 不伪造覆盖率 / 测试通过数量。 - 交付物复用
Project Hub。 - 环境命令执行必须另立安全方案，不得把任意 shell
命令放进设置页。

------------------------------------------------------------------------

## 五、测试与验证

### 前端

``` bash
npx vitest run src/workbench/creative/development/development.test.tsx
npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx
npm run typecheck
```

### Rust

``` bash
npm run cargo -- test commands::development_workspace --lib
npm run cargo -- test commands::project_workspace --lib
npm run cargo -- test project_hub --lib
```

### 架构 / 样式 / 文档

``` bash
npm run arch:boundary
npm run arch:dupes
npm run styles:guard
npm run docs:check
```

若测试筛选路径与当前代码不一致，先通过 `cargo test -- --list` / Vitest
文件发现确认真实目标，再执行正确命令。不能因为命令不存在就跳过测试。

若当前工作树其他任务存在编译失败： - 记录失败文件和错误。 -
确认是否属于本任务。 - 不修改无关文件。 - 必要时标记 BLOCKED，并向主
Agent 提交证据。

### 原生 UI

至少验证： - Global / Immersive 七个页面。 - Dark / Light。 -
1280×720、1440×900、1920×1080。 - 窄窗口单列。 - 125% DPI。 -
项目切换、归档、无数据、错误、路径失效。 - 右侧详情打开 / 关闭。 -
长标题、长路径、超多任务。 - 没有横向页面溢出和被截断操作。

浏览器仿真不能替代原生窗口验收。

------------------------------------------------------------------------

## 六、交付报告

最终必须提供：

1.  需求理解与本轮实际范围。
2.  源码调查结论和真实调用链。
3.  修改文件清单（逐文件说明原因）。
4.  数据模型 / API 变化。
5.  兼容性和迁移说明。
6.  实际测试命令、退出码、通过 / 失败数量。
7.  原生 UI 截图和尺寸矩阵。
8.  已实现 / 已测试 / 已验证 / 未验证分栏。
9.  剩余风险与未完成项。
10. 下一阶段 P2-B / P2-C 建议。

不得把 Agent
自述完成当成验收通过；不得隐瞒失败；不得通过删除测试或跳过检查制造成功结果。

**本轮最终目标：D1 成为真正可用的研发控制台，同时不破坏 Project
Hub、全局任务系统、DevWorkbench、AgentHub 和其他四类工作空间。**
