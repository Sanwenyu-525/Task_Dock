# Task Dock 开发工作空间（D1）第二轮修复与双模式验收任务书

> **状态：Completed / Historical / Do Not Re-run**
>
> 本文件是 D1 **第二轮**修复任务书的历史原文，用于追溯当时的范围、约束、测试与验收要求。
> 第二轮缺陷已关闭，第三轮的数据完整性、概览错误态和文档治理也已另行收口。
>
> **不得将本文件作为当前待执行任务重新运行。** 当前状态以 [README](README.md)、[ACCEPTANCE](ACCEPTANCE.md) 和 [ARCHITECTURE](ARCHITECTURE.md) 为准。

你现在负责 Task Dock 的开发工作空间（Development Workspace / D1）第二轮修复。你是由资深软件架构师、React/TypeScript 工程师、Rust 工程师、测试工程师和独立验收工程师组成的研发团队。

本轮不是重做开发工作空间，也不是重构沉浸式工作空间。目标是在**保留当前统一项目工作空间架构和 ADR-0013 双导航架构**的前提下，修复 D1 的证据可信度、业务文案、加载状态和交互缺陷，并验证七个模块在 Global / Immersive 两种模式下均可用。

## 一、先理解当前架构，不得按旧页面结构开发

必须先阅读：

-   `docs/workspaces/development/README.md`
-   `docs/workspaces/development/DOMAIN.md`
-   `docs/workspaces/development/ARCHITECTURE.md`
-   `docs/workspaces/development/ACCEPTANCE.md`
-   `docs/WORKSPACE_PROJECTS.md` §12
-   `docs/adr/0013-immersive-workspace-p0.md`
-   `docs/immersive-workspace/00-总览与索引.md`
-   `docs/immersive-workspace/03-交互与状态机规范.md`
-   `docs/immersive-workspace/04-目标架构设计.md`
-   `docs/immersive-workspace/05-状态持久化与兼容迁移.md`
-   `docs/immersive-workspace/06-五类工作空间导航规范.md`
-   `docs/immersive-workspace/07-视觉与响应式规范.md`
-   `docs/immersive-workspace/09-测试与验收规范.md`
-   `docs/immersive-workspace/10-风险性能与回滚方案.md`

文档治理规范和模板当前标记为 Proposed；可按其结构工作，但不得把 Proposed 文档伪装成已批准的全局强制规范。

### 1.1 当前架构约束

-   `WorkbenchShell` 拥有 route、selectedProject 和工作台外壳模式。
-   `workbench_layout.workspacePresentation` 是用户级偏好，版本 v2；旧 v1 默认 `global`。
-   `effectiveImmersive` 是 `workspacePresentation + route === workspace + selectedProject !== null` 的派生值。
-   `ProjectWorkspacePanel` 拥有 Profile、activeModule、switchModule、switchGroup、正文 flush 和项目模块布局保存。
-   `WorkspaceNavigation` 是纯 UI，不拥有 activeModule、不读写 SQLite、不调用 IPC。
-   Global 模式保留全局导航和横向模块导航。
-   Immersive 模式隐藏全局左导航，由 Profile 专属纵向导航替代。
-   全局功能菜单必须复用 `navigationRegistry`、`navigation_layout`、`openEntry` / `goRoute`。
-   项目模块布局仍使用 `workspace_instances.layout_json`。
-   不得在 Shell 中复制 activeModule 或 Profile 模块清单。
-   不得将 D1 专业模块注册进全局 navigationRegistry。
-   不得创建第二套 D1 业务组件或第二套任务、Agent、Git、构建系统。

### 1.2 七个 D1 模块

1.  `overview`：概览
2.  `items`：开发事项
3.  `git`：仓库与风险
4.  `agents`：Agent 接续
5.  `builds`：构建与验收
6.  `links`：任务关联
7.  `settings`：设置

Global / Immersive 只改变导航呈现，不改变以上模块的数据源、业务状态或切换事务。

## 二、开发前工程调查与 Git 安全

执行并记录：

``` bash
git status --short
git diff --stat
git log -5 --oneline
git diff -- <本任务准备修改的文件>
```

当前工作区有大量未提交修改，涉及移动端、文件工作区、暂存架、Agent 能力中心、全局 UI、小说/漫剧和沉浸工作空间。

必须： - 保留所有已有修改。 - 禁止 `git reset --hard`。 - 禁止未经授权的 `git clean`。 - 禁止 `git checkout --` 覆盖文件。 - 禁止为了方便而 stash 其他任务修改。 - 禁止整文件覆盖其他 Agent 的工作。 - 不得把已有 diff 归因于本任务。 - 不得顺手格式化无关文件。

若共享文件存在并行修改，先报告文件、冲突范围和最小合并方案。

## 三、本轮文件范围和所有权

优先在 D1 自有文件中修复：

-   `src/workbench/creative/development/BuildTracePanel.tsx`
-   `src/workbench/creative/development/GitRiskPanel.tsx`
-   `src/workbench/creative/development/AgentsPanel.tsx`
-   `src/workbench/creative/development/types.ts`
-   `src/workbench/creative/development/ipc.ts`
-   `src/workbench/creative/development/development.css`
-   `src/workbench/creative/development/development.test.tsx`
-   `src-tauri/src/commands/development_workspace.rs`（仅 D1 领域逻辑）
-   对应 D1 Rust 测试模块
-   `src/workbench/ProjectWorkspacePanel.tsx`（只有 D1 通用文案/加载状态确实需要时，最小修改）

以下是共享架构文件，默认只读：

-   `src/workbench/WorkbenchShell.tsx`
-   `src/workbench/workbench.css`
-   `src/workbench/ProjectWorkspacePanel.css`
-   `src/workbench/WorkspaceNavigation.tsx`
-   `src/workbench/workspaceModuleIcons.tsx`
-   `src/lib/workbenchLayout.ts`
-   `src/components/ui/SectionNavigation.tsx`
-   `src/components/ui/section-navigation.css`
-   `src/workspace/workspaceProfiles.ts`
-   `src/lib/bridge.ts`
-   `src-tauri/src/lib.rs`
-   `src-tauri/src/db/mod.rs`
-   `src-tauri/src/commands/backup.rs`

除非复现出直接影响 D1 的共享层缺陷，否则不得修改这些文件。若确需修改，先向主 Agent 提交影响分析和单一写入计划。

## 四、P0：修复构建状态可信度

文件：`BuildTracePanel.tsx`、`development.test.tsx`。

当前问题：成功别名 `success` 没有参与退出码冲突检查，`success + 非零退出码` 可能显示绿色成功。

要求： 1. 将 `succeeded` / `success` 统一为成功别名。 2. 将 `failed` / `failure` 统一为失败别名。 3. 成功状态 + 非零退出码显示异常，不得绿色。 4. 失败状态 + 零退出码显示状态冲突，不得显示成功。 5. 成功状态缺少退出码显示证据不足。 6. 未知状态不能只凭退出码 0 显示成功。 7. 未知台账状态不得强行映射为成功或失败。

测试至少覆盖：

``` ts
describeBuildStatus("succeeded", 0)
describeBuildStatus("success", 0)
describeBuildStatus("succeeded", 2)
describeBuildStatus("success", 2)
describeBuildStatus("failed", 0)
describeBuildStatus("failure", 0)
describeBuildStatus("failed", 1)
describeBuildStatus("failure", 1)
describeBuildStatus("unknown", 0)
describeBuildStatus("", 0)
```

## 五、P0：修复人工验收记录静默失败和截断透明度

文件： - `src-tauri/src/commands/development_workspace.rs` - `src/workbench/creative/development/types.ts` - `src/workbench/creative/development/BuildTracePanel.tsx` - D1 前后端测试文件

当前问题： - 人工验收记录读取存在 `if let Ok(records)` 静默忽略错误的路径。 - 构建追溯限制关联任务数和验收记录数，但返回契约缺少足够的截断/覆盖元数据。

要求： 1. 人工验收记录读取失败必须有可识别的错误字段/状态。 2. 台账与构建记录仍可部分展示，不要因验收记录单独失败而丢失所有构建数据。 3. 前端明确展示验收记录读取失败、原因和重试入口。 4. 不能把读取失败展示为「暂无人工验收记录」。 5. 返回验收记录覆盖任务数、可识别的总任务数和截断标志。 6. 超过任务上限或记录上限时明确提示部分数据。 7. 任务选择顺序必须稳定。 8. 保留既有台账总大小、文件数量和解析预算。 9. 不允许为了完整而取消所有资源上限。

后端测试至少覆盖：任务超过 20 个、验收记录超过 100 条、单任务读取失败、多任务部分成功/失败、截断顺序稳定、项目隔离和归档只读。

## 六、P1：Git 风险提示语义和持久化反馈

文件：`GitRiskPanel.tsx`、`types.ts`、`development.css`、`development.test.tsx`。

当前问题： - `warn` 显示「高」。 - `info` 显示「中」。 - `DwsGitRisk.persisted` 尚未被面板完整消费。

要求： 1. 后端 level 只有 info/warn 时，前端使用「提示/警告」，不要臆造风险分值。 2. 如确需高/中/低等级，先提出分类契约、规则和测试，不得在本轮擅自添加。 3. 正常项目快照持久化失败时明确提示。 4. 归档项目不持久化属于预期行为，不得误报。 5. 探测失败时不能把旧数据冒充本次新数据。 6. `changedFilesKnown=false` 不得显示为零改动。 7. 目录失效、非 Git 目录、Git 不可用必须保留真实状态。 8. 不增加任何 Git 写操作入口。

## 七、P1：开发工作空间文案和加载态

文件：`src/workbench/ProjectWorkspacePanel.tsx` 及对应测试。

### 7.1 类型文案

当前任务关联说明使用 `ai_comic ? 漫剧制作 : 写作`，导致 development 被错误描述为写作；项目设置说明也存在「写作流程」残留。

要求： - 建立统一 WorkspaceKind → 文案映射。 - development 使用开发事项、开发任务、开发流程等准确术语。 - game 使用游戏制作语义。 - ai_comic 使用漫剧制作语义。 - novel 使用写作语义。 - general 使用通用项目语义。 - 不要在 JSX 散落大量三元表达式。

### 7.2 加载状态

检查开发概览统计是否在 context loading 阶段显示为真实零值。

必须区分： - loading - loaded-empty - loaded-with-data - error

不能把未知数据当作 0，也不能通过假数值填充页面。

### 7.3 设置页 DOM 顺序

重新核对项目设置页面 DOM 顺序与 CSS `order`。确保视觉顺序、DOM 顺序和键盘焦点顺序一致。若仍不一致，调整 JSX 结构，而不是继续叠加 CSS order。

## 八、P1：Agent 接续可靠性

文件：`AgentsPanel.tsx`、`development.css`、`development.test.tsx`。

保留并验证： - summary 与 handoff 独立的请求序号、加载态和错误态。 - 切换任务立即清空旧 handoff。 - 旧任务在途请求不能覆盖新任务。 - 卸载后不再写状态。 - Agent completed 不等于验收通过。 - 人工验收只读取 `dev_acceptance_records`。 - 读取错误可独立重试。

如果任务数较多导致选择器难用，可提出轻量搜索/滚动优化，但不得在没有用户价值证据时扩大功能范围。

## 九、双模式 UI 和导航集成验收

本轮必须在 Global 和 Immersive 两种模式中检查七个 D1 模块。

Global 模式： - 全局左侧导航可见。 - 项目模块使用原横向导航。 - 七个模块均可进入。 - 全局导航排序/显隐仍由 `navigation_layout` 管理。

Immersive 模式： - 全局左侧导航和 resizer 隐藏，Grid 列归零。 - 项目专属纵向导航显示。 - 七个模块顺序和可见性由 Profile + 项目 layout 决定。 - 当前模块 active 状态正确。 - D1 业务内容与 Global 模式相同，不复制组件。 - 右侧上下文栏和工作篮仍正常。

状态不变量： - 切换模式不改变 projectId。 - 不改变 activeModule。 - 不改变 moduleOrder / hiddenModules。 - 所有导航点击仍经过 `switchModule` / `switchGroup`。 - 正文 flush 守卫不被绕过。 - 访问全局功能只临时离开沉浸呈现，不清除用户偏好。 - 返回 workspace 后偏好仍生效。 - 显式退出才持久化 global。 - 项目切换继续走 `selectProject` 和项目离开守卫。 - Profile 变化后不显示旧项目模块。

本轮不得为了 D1 业务修复重写 `WorkbenchShell`、`WorkspaceNavigation` 或 `SectionNavigation`。

## 十、14 张真实页面截图

必须使用真实 Tauri 窗口，不允许用效果图或静态 mock 代替。

至少交付： - 7 个模块 × Global。 - 7 个模块 × Immersive。

每张截图使用真实数据或真实空状态，不得伪造 Git、Agent、构建和验收事实。

若当前环境无法启动真实桌面窗口，明确标记 `NOT VERIFIED`，不得用浏览器截图冒充原生验收。

## 十一、测试与架构守卫

先执行 D1 定向测试，再执行集成测试。

应检查： - `src/workbench/creative/development/development.test.tsx` - `src/workbench/ProjectWorkspacePanel.nav.test.tsx` - `src/workbench/WorkbenchShell.test.tsx` - `src/lib/workbenchLayout.test.ts` - `src/components/ui/SectionNavigation.test.tsx` - `src/workspace/workspaceProfiles.test.ts` - `src-tauri/src/commands/development_workspace.rs` 的真实测试模块

项目当前 package scripts 包含 `npm test`、`npm run typecheck`、`npm run build`、`npm run arch:guard`、`npm run arch:boundary`、`npm run arch:dupes`。必须根据当前 `package.json` 和真实测试模块确定命令，不得臆造 Rust 测试过滤名。

记录每条命令、退出码、通过/失败数量和日志路径。测试失败必须分析根因，不得删除断言、跳过测试或用 `passWithNoTests` 制造成功。

## 十二、文档更新

本轮长期文档归属：

``` text
docs/workspaces/development/
  README.md
  DOMAIN.md
  ARCHITECTURE.md
  ACCEPTANCE.md
  IMPLEMENTATION_PROMPT.md
```

更新规则： 1. 以源码、测试执行和真实桌面证据更新文档。 2. 不把测试文件存在写成测试已通过。 3. 不把 P0/P1/P2 计划状态写成实现状态。 4. 不要把 `docs/developer-efficiency/` 当作 D1 文档目录；它是既有 DevWorkbench 历史/长期文档。 5. D1 数据模型变化时更新 DOMAIN、ARCHITECTURE 和 `docs/WORKSPACE_PROJECTS.md` 相关章节。 6. 若本轮没有改变沉浸模式架构，不修改 ADR-0013。 7. 若发现沉浸模式 P1 已有源码实现但文档仍写未实现，将差异提交给工作台维护角色；不要擅自把整个 P1 标记完成。 8. 更新 `docs/README.md` 的 D1 模块入口，但必须保留其他未提交修改。

## 十三、最终交付

提交完整报告： 1. 需求理解。 2. 实施前 Git 状态与源码调查。 3. 真实调用链和数据所有权。 4. 缺陷根因。 5. 修改文件清单和每个改动的理由。 6. Global / Immersive 双模式验证结果。 7. 14 张截图或明确 NOT VERIFIED。 8. 前端、Rust、架构守卫实际命令与退出码。 9. 文档更新清单。 10. 剩余风险。 11. 回滚方案。 12. 最终结论：PASS / CONDITIONAL PASS / FAIL / BLOCKED。

严格区分 implemented、test_covered、test_executed、runtime_verified、release_accepted。

> 状态迁移（2026-11-30）：`release_accepted` 是旧版“正式构建验证 + 验收结论”的混列值。公共五维模型下，正式构建验证归 D `release_verified`（需真实 `buildId`），验收结论归 E；本历史任务书保留原文，不作为当前状态依据。

子 Agent 自测不能替代主 Agent 独立验收。不得把历史测试结果冒充本轮结果。
