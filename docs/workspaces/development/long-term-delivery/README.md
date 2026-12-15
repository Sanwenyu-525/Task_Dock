# Task Dock 长期研发需求管理与交付闭环

> 文档生命周期：Proposed
> 文档类型：专题文档索引 / Product & Engineering Specification
> 责任模块：Project Workspace / Development Workspace / Project Hub / DevWorkbench / Collab Center
> 维护角色：Architecture Governance Maintainer
> 最后更新：2026-12-04
> 最后源码核对：2026-12-04
> 核对基准：`main@02746a2` + 本轮增量（开工基线 `main@ec779f3`；期间其他提交未改本专题代码）
> 适用范围：Desktop / Shared / Agent
> 事实依据：`workspaceProfiles.ts`、`ProjectManagementPanel.tsx`、`PlanningEditors.tsx`、`PlanningFeatureCard.tsx`、`project_hub/schema.rs`、`project_hub/service/snapshot.rs`、`project_workspace/types.rs`、`development_workspace.rs`、`development_workspace/links.rs`、`collab/schema.rs`、`collab/visual_links.rs`、ADR-0027、现有 D1 专题文档
> 替代关系：无；本专题是长期研发管理补充规范，不替代公共项目模型和现有领域 ADR

---

## 1. 本专题解决什么问题

本专题定义 Task Dock 如何长期管理软件研发需求，并把需求连接到设计、研发任务、Agent 执行、代码/构建事实、测试和人工验收。

目标不是再造一个项目管理器，而是让当前项目工作空间中的既有能力形成一条可查询、可追踪、可审计的研发闭环：

```text
需求输入
  → 需求分诊
  → 项目功能规划
  → 交互/视觉/技术设计
  → 研发任务拆解
  → Agent 或人工执行
  → Git / 构建 / 测试证据
  → UI/UX 与工程验收
  → 交付与复盘
```

每个阶段都必须保留真实数据来源；不允许通过前端拼接或状态推断伪造“已完成”。

## 2. 当前源码基线与重要结论

### 2.1 当前开发 Profile

`src/workspace/workspaceProfiles.ts` 中，development Profile 当前注册九个模块：

1. 概览 `overview`
2. 项目管理 `projectManagement`
3. 可视化 `visuals`
4. 开发事项 `items`
5. 仓库与风险 `git`
6. Agent 接续 `agents`
7. 构建与验收 `builds`
8. 任务关联 `links`
9. 设置 `settings`

其中项目管理、可视化、开发事项、任务关联、设置由公共工作空间承载；Git、Agent、构建由 development 专业模块注册表承载。

### 2.2 当前已有能力

| 能力 | 当前事实 | 本专题处理 |
|---|---|---|
| 项目根与生命周期 | `workspace_projects`；ADR-0027 规定工作空间是唯一项目生命周期入口 | 继续复用 |
| 项目目标与计划 | `ProjectManagementPanel` + `PlanningWorkspace` | 继续复用 |
| 功能需求 | `planning_features`，含描述、状态、优先级、阶段、验收标准、步骤、revision | 作为正式功能需求实体 |
| 原始需求/Bug/技术债务登记 | `collab_issues` 支持 feature/improvement/architecture/performance/security/tech_debt/bug/other | 作为输入与分诊来源；不复制为第二套 Feature |
| 全局研发任务 | `tasks` | 继续复用，不创建第二套任务表 |
| Feature ↔ Task 后端关系 | v124 的 Planning 表、四个 IPC 命令与同项目校验 | `implemented` |
| Feature ↔ Task 前端 | `lib/featureTaskLinks.ts`、`FeatureTaskLinks`、`TaskFeatureLinks`、`ProjectTaskLinksPanel` 阻塞恢复入口 | P2 双向 UI `implemented`；Windows Dev 专项 PASS（12） |
| 项目与任务关联 | `task_plan_links`、`workspace_task_links`、`dws_task_links`，语义不同 | 不合并 |
| 项目内部工作项 | `workspace_items`，支持父子关系和 metadata_json | 继续作为轻量 WBS / 项目内部事项 |
| 功能开发步骤 | `planning_feature_steps` | 继续作为简单 checklist，不替代全局任务 |
| 功能与可视化文档 | `collab_visual_links` 已支持 `planning_feature` 目标类型 | 继续复用 |
| 任务与 Agent / 构建 / 验收证据 | `dws_task_links`、DevWorkbench 交接包和人工验收记录 | 继续复用 |
| 构建台账 | `tmp/integration` 只读解析 | 不新增构建调度器 |

### 2.3 当前实现与剩余缺口

P1 后端已实现：`planning_feature_task_links` 支持 `implements`、`tests`、`supports`，可按 Feature 和 Task 双向查询。它不替代项目任务归属，也不改变 D1 `task_refs()` 的来源。首轮验收整改只处理完整/快速备份恢复、最后一个项目任务来源的解除保护，以及文档包一致性。

P2 已实现（2026-12-05）：TypeScript Bridge、Feature 详情、全局 Task 详情与项目任务关联的阻塞恢复入口。
Windows Dev 专项运行 **PASS**（P2 正常操作链，2026-12-05 窗口），命令、退出码与截图边界见仓库内
`12-P2双向追溯验收报告.md`（不随本包分发）。第三轮定点整改的代码与前端/Rust 定向命令见同文 §15；
该轮 Windows Dev 复跑因并行任务在途的 `navigation/favicon.rs` 编译错误记为 **ENVIRONMENT BLOCKED**（§15.7），
不继承旧窗口结论、不签第三轮 Dev 通过。
P3 尚未实施：Feature 级 Agent、Build、测试和人工验收证据聚合，状态 `planned`。DoR/DoD 仍为流程设计，不是已经生效的系统门禁。
全局研发闭环 `partial`；Release 未验证。

## 3. 文档地图

| 文件 | 内容 |
|---|---|
| [01-产品定位与生命周期.md](01-产品定位与生命周期.md) | 产品目标、角色、实体分层、需求生命周期和模块职责 |
| [02-领域模型与数据关系.md](02-领域模型与数据关系.md) | 当前数据模型、真实关系、缺口和目标 ER 图 |
| [03-需求分层与追溯契约.md](03-需求分层与追溯契约.md) | 需求分类、Ready/Done、追溯字段、状态语义和关系约束 |
| [04-交互与UIUX规范.md](04-交互与UIUX规范.md) | 页面职责、关键交互、视觉层级、响应式和异常状态 |
| [05-质量门禁与验收矩阵.md](05-质量门禁与验收矩阵.md) | 功能、交互、视觉、工程四维质量门禁和测试矩阵 |
| [06-分阶段实施计划.md](06-分阶段实施计划.md) | 实施阶段、文件范围、依赖、回滚和退出条件 |
| [07-Agent执行提示词.md](07-Agent执行提示词.md) | 主 Agent 总控提示词和分工明确的子 Agent 提示词 |
| [08-Windows需求清单接入示例.md](08-Windows需求清单接入示例.md) | 将 Windows 功能清单放入长期研发体系的实际示例 |
| [09-源码核对与文档治理清单.md](09-源码核对与文档治理清单.md) | 本轮事实基线、文档冲突、实施前检查和维护规则 |
| [10-Feature-Task关系模型评审.md](10-Feature-Task关系模型评审.md) | 迁移归属、表结构修订、删除语义、归档门禁、备份登记与测试矩阵；已列入本轮 `MANIFEST.json` |
| `11-第一轮验收修复报告.md`（仓库内，不随包分发） | v124 备份/恢复、最后一个项目任务来源保护与第一轮证据；不是 P2 运行验收 |
| `12-P2双向追溯验收报告.md`（仓库内，不随包分发） | P2 双向 UI 实现、Windows Dev 专项 PASS 证据、第三轮定点整改；不属本专题 ZIP 包清单 |

## 4. 与现有文档的关系

本专题不得覆盖或复制以下权威规则：

- `docs/WORKSPACE_PROJECTS.md`：项目根、项目作用域、项目事项、任务关联等公共契约。
- `docs/adr/0027-project-workspace-single-lifecycle-entry.md`：项目工作空间唯一生命周期入口。
- `docs/engineering/DOCUMENTATION_GOVERNANCE.md`：文档状态五维模型、追溯规则、多 Agent 文档协作。
- `docs/ACCEPTANCE_ROUTING.md`：验收通道与证据要求。
- `docs/INTEGRATION_BUILD.md`：构建、集成快照和正式交付规则。
- `docs/visual-workbench/README.md`：可视化工作台产品与安全边界。
- `docs/collab-center/README.md`：需求/Bug/方案/审批/证据协作域。
- `docs/workspaces/development/`：开发工作空间专业模块基线。

如发生冲突，先记录差异并确认是代码偏离还是文档过期；不得静默覆盖历史文档。

## 5. 包内容与五维状态

本专题保持 **A `Proposed`**；**B** ADR 决策不由本专题变更。**C** v124 后端为 `implemented`，P2 双向 UI 为 `implemented`，整体闭环 `partial`，P3 为 `planned`，Release 未验证。**D** Windows Dev 专项 `PASS`（证据见 12）；第一轮与第三轮执行证据分列，见 09、11、12；不从实现推导通过。**E** 本索引不赋予整体功能验收结论（`NOT_ASSESSED`）。取值见仓库内 `docs/engineering/DOCUMENTATION_GOVERNANCE.md` §4（不随本包分发）。

`Task-Dock-long-term-delivery.zip` 只包含本专题 README、01–10 与 MANIFEST，共 12 项。应从仓库根目录解压，归档条目保留 `docs/workspaces/development/long-term-delivery/` 目录前缀；指向其他仓库文档的链接仍需完整仓库才能访问。

## 6. 采用前必须完成的评审

1. 后端已采用 Planning 持有、任务先关联同一项目、幂等写入；不重复评审或建表。后续变更需按现有治理流程评审。
2. P2 已按冻结的 IPC 契约接入前端；Windows Dev 专项 PASS（见 12）。新增页面契约或改变命令业务语义需重新评审。
3. 确认现有 Collab Issue 到 Planning Feature 的转化/回链语义，避免同一需求双重维护。
4. 确认功能级验收记录是否复用任务级人工验收记录，还是未来需要独立的功能验收聚合（P3）。
5. 确认 D1、Project Management、Collab Center、Visual Workbench 的 UI 归属。
6. 用户批准后，才把 Proposed 规范提升为 Active，并按 ADR 规则记录重大数据模型决策。
