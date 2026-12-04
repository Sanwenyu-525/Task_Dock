# 项目中枢（Project Hub）

> 状态：**历史设计基线；项目中枢独立 UI 已退役（2026-12-01，ADR-0027）**
> 当前口径：项目生命周期入口已收敛到项目工作空间的「项目管理」模块；本目录仅保留历史设计、
> 领域服务参考与实施记录，不再代表现行页面结构。历史设计交付（现状审计、架构、功能矩阵、
> 数据模型、服务接口、验收标准、迭代计划与 `src/lib/projectHub/` 领域逻辑）仍按原文保留。
>
> **基线复检（2026-11-18）**：主工作树迁移头实际为 **v77**（v76 = Agent 共享工作空间，v77 =
> 协作中心，均未提交；HEAD 仍是 v67）。v77 协作中心以 `planning_projects` 为项目根并建真实外键，
> 与本设计「`workspace_projects` 为唯一项目根」冲突；**2026-11-18 用户已裁定采用 A 方案**，迁移号
> 全文更正为 **v78**，v77 协作中心需改挂 workspace 根。详见 `04-数据模型与迁移.md` §12。
>
> **状态更正（2026-11-20，第二轮架构审计）**：上文「数据库/服务/UI 未实施」已过时。v78 迁移
> （`src-tauri/src/project_hub/schema.rs` 的 `MIGRATION_78`，登记于 `db/mod.rs`）、三个
> `project_hub_*` IPC 命令（`lib.rs` 注册）与项目中枢最小 UI（`roadmap/ProjectHubPanel.tsx`
> 四视图 + 自然语言/模板/手动创建）已于 2026-11-18 落地并提交（`e68d1e7` 等）；隔离实例
> 真实 IPC/UI 验收结论为「部分通过」（证据 `tmp/acceptance/project-hub/`，详见
> `07-迭代计划.md` §9）。仍未完成：S5 既有命令切服务（写路径统一）、局部修订/版本回滚落库、
> 完整能力/资源视图、真实 v77→v78 旧库升级、备份往返、五模式逐一验收、正式安装包。
> 以 `07-迭代计划.md` 阶段表为最准确状态源。
>
> **状态更新（2026-11-21，第四轮：统一项目身份）**：新增 `project_hub::creation` 作为**唯一**项目创建
> 实现（UI 快速/高级、CLI、MCP、REST 共用）：幂等优先、项目根与初始计划同事务、目录三模式
> （`metadata_only` / `attach_existing` / `create_new`）与失败补偿、恢复日志（opId + 租约）。
> Agent 侧项目列表按项目根去重、计划独立成列表并可反解析项目；新增 `projects.create` /
> `projects.write`（v90）与授权表外键改挂项目根（v91）。方案见
> [`10-统一项目身份与创建服务.md`](10-统一项目身份与创建服务.md) 与
> `docs/adr/0008-unified-project-identity-and-creation.md`；测试见 `tmp/acceptance/project-identity-v2/`。
>
> **状态更新（2026-11-22，第五轮：统一项目上下文）**：前端 UI/Store/导航按 ADR-0010 收敛——
> WorkbenchShell 顶栏是**唯一**项目根选择器（`src/workbench/ProjectContext.tsx` 只读透传给路由页）；
> 项目中枢不再维护第二份项目选择状态；规划 Store 全面改用 Plan 语义（`plans`/`activePlanId`/
> `selectPlan`，见 `usePlanningStore.ts`），由全局项目根快照解析 activePlanId，不再跨项目切换计划；
> 深链/全局搜索/Agent 定位的 `projectId` 一律是项目根，`planId` 按根快照解析后加载。
> 三个领域职责边界（中枢=生命周期、规划=计划编辑、工作空间=生产现场）见
> `docs/adr/0010-unified-project-context-and-lifecycle-workbench.md`。

> **当前整改与证据（2026-12-04）**：见 [ADR-0027](../adr/0027-project-workspace-single-lifecycle-entry.md) §14 和 [最终整改与验收记录](11-ADR-0027最终整改与验收-2026-12-04.md)。上轮 Windows Dev 专项与收尾重跑状态独立记录；Release 不继承 Dev 结果。

> **状态更新（2026-12-01，ADR-0027：独立 UI 退役）**：项目中枢**不再是独立用户页面**。
> 项目生命周期操作已收敛到项目工作空间的公共「项目管理」模块（目标与计划 / 能力与资源 /
> 交付与验收），`roadmap` 页面只保留 Task Dock 内置路线图与协作中心。本目录文档转为
> **历史设计 + 领域服务参考**：`src-tauri/src/project_hub/`（service / resources / creation /
> schema）、`project_*` 数据表、`project_hub_*` 兼容命令与 Agent Access 调用链**全部保留**，
> 退役的只是 `src/components/roadmap/ProjectHubPanel.tsx` 及其专属样式/测试。
> 决策与边界见 [`docs/adr/0027-project-workspace-single-lifecycle-entry.md`](../adr/0027-project-workspace-single-lifecycle-entry.md)。

> **状态更新（2026-11-21，第三轮：一致性修复）**：资源关联项目化（迁移 v89）、计划删除弱引用清理、
> 多计划任务按 active 计划归属、项目中枢内嵌规划编辑、进度口径统一、Agent Access 迁出能力中心。
> 验收与证据见 `09-一致性修复验收-2026-11-21.md`；其中计划删除暂无 UI 入口，仅服务层验证。

> **状态更新（2026-11-20，第一阶段服务收敛）**：S5 已完成。所有项目创建入口（规划中心、
> 工作空间、项目中枢、MCP）统一经过 `ProjectService`；`workspace_projects` 是唯一项目根，
> `planning_projects` 只作为计划容器（`workspace_project_id` + 单 active 计划）。旧命令签名
> 保持不变：`planning_delete_project` 只删计划并保护最后一个计划，删除整个项目走工作空间 /
> 项目中枢；项目归档与计划状态互不覆盖。集成测试 `tests/project_lifecycle.rs` 18/18 通过
> （2026-11-20），证据 `tmp/acceptance/project-identity-convergence/`。

## 1. 一句话

> **现行口径（2026-12-01 起）**：本节描述的是 2026-11-18 的设计定位。项目中枢作为**独立页面**
> 的定位已由 ADR-0027 部分替代——用户入口改为项目工作空间的「项目管理」模块；下文「规划中心
> （`roadmap`）」一行仅作历史说明，`roadmap` 现已只承载内置路线图与协作中心。

TaskDock 的项目中枢是**目标驱动的项目执行体系**：用户说出想完成什么，系统生成可修改的规划，
分析能力缺口，组织任务与工作空间，承接产出与反馈，直到交付。

它把现有四个子系统收束到**一个项目根**：

| 现有模块 | 在项目中枢中的角色 |
|---|---|
| 规划中心（`roadmap`） | 成为项目中枢本体：总览 / 规划 / 能力 / 项目资源 / 执行 |
| 能力中心（`capability`） | 提供知识库 / Skill / MCP / 上下文 / 配方，作为「能力」的资源来源 |
| 工作空间（`workspace`） | 实际执行环境；关联项目并反馈交付物 |
| 任务中心（`tasks`） | 跨项目统一调度；与项目任务共用同一行数据 |

## 2. 文档索引

| 文档 | 内容 |
|---|---|
| [`01-现状审计.md`](01-现状审计.md) | A–K 审计：架构图、功能矩阵、重复清单、保留/迁移/新增、模型与 API 调整、IA、阶段计划、风险 |
| [`02-架构设计.md`](02-架构设计.md) | 产品定位、核心工作流、分层、统一模型、五模式、信息架构、AI/本地双模式、性能安全、兼容边界 |
| [`03-功能矩阵.md`](03-功能矩阵.md) | P/L/C/R/T/W/I/D/U 编号功能清单：现状、目标、优先级、存储、验收、本轮状态 |
| [`04-数据模型与迁移.md`](04-数据模型与迁移.md) | 目标表结构、v78 DDL 草案、回填、删除策略、事务、备份顺序、完整性校验 |
| [`05-服务与接口.md`](05-服务与接口.md) | 8 个服务的方法级契约、IPC 命令面、错误码、幂等/事务/性能、与既有命令关系 |
| [`06-验收标准.md`](06-验收标准.md) | 创建/规划/能力/任务/工作空间/一致性/五模式/UI/性能安全用例与证据要求 |
| [`07-迭代计划.md`](07-迭代计划.md) | S0–S10 阶段、文件所有权、实施清单、阻塞与后续迭代、整体完成判定 |
| [`10-统一项目身份与创建服务.md`](10-统一项目身份与创建服务.md) | 统一 Project / Plan 身份、四入口共用创建服务、目录三模式与补偿、权限与迁移（2026-11-21） |

任务级验收报告：`tmp/acceptance/project-hub/report.md`（不提交真实用户数据）。

## 3. 关键决定（速查）

1. **唯一项目根 = `workspace_projects`（A 方案，2026-11-18 用户确认）**；`planning_projects`
   收敛为计划容器（加 `workspace_project_id`，不重建表）。v77 协作中心需按 `04` §12.3 改挂
   workspace 根，具体改造由 v77 负责人执行或明确移交。
2. **阶段复用里程碑表**：`planning_milestones.kind = phase | milestone`，不新建 `project_phases`。
3. **能力 ≠ 资源**：`project_capabilities` 是能力库；知识库/Skill/MCP/Agent/工具/模板/工作流
   是资源；两者用 `capability_resource_links` 关联。
4. **四项进度分列**：任务 / 阶段 / 里程碑 / 整体（阶段等权），空分母返回 `null`，禁止不透明加权。
5. **能力准备度双指标**：掌握度与资源可用度分开；未评估显示「待评估」，不编造百分比。
6. **默认自然语言创建**，手动创建保留为高级操作；草案必须可修改、可跳过、可撤销。
7. **无 AI 可用**：本地规则解析与模板生成是默认实现；AI 只是可选端口，失败不丢输入。
8. **不改任务两态**：`pending/completed` 不变；延期由 `due_at` 派生，取消 = 删除 + 解除关联。
9. **导航兼容**：保留 `roadmap` 路由与 Ctrl+9，只改显示名「项目中枢」。
10. **删除保护**：共享能力/知识库/Skill/MCP 只解绑不删除；任务永不随项目删除。

## 4. 与其他文档的关系

- `docs/roadmap/planning-center.md`：规划中心既有实现说明；本模块是它的上层重构，
  实施完成后应在其顶部追加回链（当前该文件被其他任务修改中，未改动）。
- `docs/ai-capability-center/`：能力中心设计与功能矩阵；本模块只引用其资源能力，不重写。
- `docs/WORKSPACE_PROJECTS.md`：工作空间数据模型与五模式；本模块以其为执行层基础。
- `docs/ARCHITECTURE.md`：全局架构；实施完成后由集成负责人追加「项目中枢」章节。
- `docs/ROADMAP.md` / `src/lib/featureCatalog.ts`：TaskDock 自身功能目录；本模块完成后
  需登记 `workbench.project-hub` 条目（当前未改，避免与他人工作树冲突）。

## 5. 当前状态与下一步

| 项 | 状态 |
|---|---|
| 审计 / 设计 / 矩阵 / 接口 / 验收 / 计划 | 已完成（文档） |
| 领域逻辑（TS）+ 单元测试 | 已完成（9 文件，用例数以当前测试运行为准） |
| v78 迁移、最小读写服务、IPC、最小 UI | **已落地（2026-11-18，提交 `e68d1e7` 等）**：`MIGRATION_78`、3 个 `project_hub_*` 命令、`ProjectHubPanel` 四视图；schema 集成测试 4/4、服务 4/4；隔离实例真实 IPC/UI 验收「部分通过」（`07-迭代计划.md` §9） |
| 局部修订 / 版本回滚 / 能力缺口 / 交付物反馈（Rust 落库） | 未开始（S5–S8；仅 TS 领域纯函数） |
| 真实 v77→v78 旧库升级 / 备份往返 / 五模式验收 / 正式安装包 | 未开始 |

下一步（按顺序）：S3 迁移 → S4 服务 → S5 兼容 → S6 UI → S7 能力视图 → S8 智能创建 →
S9 五模式 → S10 构建验收。任何阶段不得跳过前序退出条件。
