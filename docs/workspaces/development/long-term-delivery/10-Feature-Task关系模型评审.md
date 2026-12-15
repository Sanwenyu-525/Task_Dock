# 10 · Feature-Task 关系模型评审（迁移归属与删除语义）

> 文档生命周期：Proposed
> 五维状态：A `Proposed`；B 非 ADR，不登记；C v124 后端 implemented；P2 前端 implemented；第三轮事务/导航整改 implemented；D 历史 test_covered/test_executed 见 §14，P2 Windows Dev 专项 PASS 见 12；不冒充当前执行；E `NOT_ASSESSED`（本规范不签署验收）。
> 文档类型：Contract / Architecture Review
> 责任模块：Planning / Project Workspace
> 维护角色：Architecture Governance Maintainer
> 最后更新：2026-12-05
> 最后源码核对：2026-12-05
> 核对基准：`main@02746a2` + 第一轮/第三轮工作区增量（开工基线 `main@ec779f3`；期间其他提交未改本专题代码）
> 适用范围：Desktop / Shared / Agent
> 事实依据：`db/migrations.rs`、`db/migrations/part_01.rs`、`db/migrations/part_02.rs`、`db/migrations/part_03.rs`、`project_hub/schema.rs`、`project_hub/service/projects.rs`、`commands/planning/features.rs`、`commands/project_workspace/items.rs`、`commands/tasks/*.rs`、`collab/visual_links.rs`、`collab/schema.rs`、`commands/backup/schema.rs`、`commands/backup/tests/part_04.rs`
> 替代关系：无；本文保存 [02-领域模型与数据关系.md](02-领域模型与数据关系.md) §5 方案评审与实现演进，不改变文档 `Proposed` 状态；该表的后端实现状态独立为 `implemented`
> 说明：本文保留早期方案评审、v124 已有实施和本轮整改三层。旧测试与当前证据不能互换。

---

- **初始评审（2026-12-03，`main@269c269`）**：仅调查和设计，无代码改动、无测试执行。
- **后端实施（`c997a26`）**：P1 后端已实现，历史测试见 §14；当时前端未接入。
- **首轮验收整改（2026-12-04）**：恢复顺序和最后项目任务来源保护；本轮测试与最终结论由独立报告登记。当时 P2 前端不在本轮。
- **P2 双向 UI 与第三轮整改（2026-12-05）**：P2 前端 implemented，Windows Dev 专项 PASS（12）；第三轮只修事务边界、导航回退与稳定错误码，见 §16。

## 1. 结论摘要（历史评审建议）

`planning_feature_task_links` 的方向成立：初始评审时尚无 Feature ↔ Task 正式关系，现有三张任务关联表都不能替代。建议按以下口径进入实施评审：

1. **归属 Planning**：表和读写服务由 Planning 域持有，理由是 Feature 是关系的一端，且 `feature_agent_links` 已由 Planning 迁移与命令维护；Project Hub 只提供项目根与计划容器的查询事实，不接管关系语义。
2. **迁移编号 v124**：新增迁移常量并注册到 `MIGRATIONS_PART_03`。核对时最大版本为 v123；如果并行任务先占用 v124，实施前必须重新取号，不能抢号或复用。
3. **三列外键全部 `ON DELETE CASCADE`**：`feature_id`、`task_id`、`workspace_project_id` 都建立真实外键，删除语义由数据库兜底，服务层仍要按 §6 的矩阵写测试。
4. **不复制任务到项目**：任务必须先通过 `workspace_task_links` 或 `task_plan_links` 属于该项目，才允许建立 Feature 关系；不允许“顺手建项目关联”的隐式副作用（若产品确认要一键完成，见 §11 决策 2）。
5. **归档必须显式拒绝**：`ensure_project_exists` 只校验存在性，不带归档门禁；新命令必须在事务内读 `workspace_projects.status`，`archived` 时拒绝写入。不能因为复用现有 helper 就默认“已禁止”。

## 2. 已核对事实（初始评审范围）

| 事实 | 核对结果 | 源码位置 |
|---|---|---|
| 最大迁移版本 | v123；`MIGRATIONS` 由 part_01/02/03 顺序拼接 | `db/migrations.rs`、`part_03.rs` |
| `planning_features` 主键/外键 | `project_id` 指向 `planning_projects.id`，不是项目根 | `part_01.rs` v19 段 |
| `planning_projects.workspace_project_id` | 普通 TEXT 列，**无外键**；项目根删除时由应用层先删计划容器 | `project_hub/schema.rs`、`project_hub/service/projects.rs` |
| 全局任务删除 | `DELETE FROM tasks WHERE id`；依赖 FK 级联 | `commands/tasks/mod.rs` |
| `workspace_task_links` | PK `(project_id, task_id)`，双向 FK 均 CASCADE；写入用 `INSERT OR IGNORE`，只校验项目存在与任务存在 | `part_02.rs`、`commands/project_workspace/items.rs` |
| `ensure_project_exists` | 只查 `workspace_projects` 是否存在，**不看 status** | `commands/project_workspace/validation.rs` |
| 归档门禁的既有写法 | `workspace_resources.rs` 对 `status='archived'` 且写入时返回校验错误 | `commands/workspace_resources.rs` |
| `dws_task_links.task_id` | 弱引用，无外键；删除任务后证据行保留 | `commands/development_workspace.rs` |
| Feature 级 Agent 关系 | `feature_agent_links` 已存在，FK 指向 `planning_features` 并 CASCADE，无项目作用域列 | `part_02.rs` |
| 跨项目校验的既有实现 | `collab_visual_links` 对 `planning_feature` 目标按 `planning_projects.workspace_project_id` 校验 | `collab/visual_links.rs` |
| 备份表登记 | 新增用户数据表必须在 `BACKUP_TABLES` 登记，`backup/tests/part_04.rs` 有强制断言 | `commands/backup/schema.rs` |
| 备份恢复顺序 | `planning_features` = 270，`planning_feature_steps` = 275，`planning_activity` = 280；`tasks` = 30 | `commands/backup/schema.rs` |

结论：文档包 02 §5.1 的缺口判断成立；02 §5.2 的 DDL 草案方向正确，但缺项目根外键、归档门禁、任务项目归属前置条件和备份登记，本文补齐。

## 3. 迁移归属方案对比

| 方案 | 表定义位置 | 服务/命令位置 | 优点 | 风险 |
|---|---|---|---|---|
| A（推荐） | 新增 `commands/planning/schema.rs` 导出 `MIGRATION_124`，注册进 `part_03.rs` | `commands/planning/feature_task_links.rs` | 与 `feature_agent_links` 同域；Feature 语义、删除语义集中；Planning 已拥有 Feature 生命周期 | `commands/planning` 目前没有 schema 子模块，需要新建文件 |
| B | `project_hub/schema.rs` 导出 `MIGRATION_124` | `project_hub/service/feature_task_links.rs` | 与项目根、`task_plan_links` 同域，项目作用域校验集中 | 把 Feature 关系语义塞进项目中枢，Planning 仍是 Feature 所有者，容易双层维护 |
| C | 直接写在 `db/migrations/part_03.rs` 的 SQL 块里 | 命令仍放 Planning | 改动最少，不新增文件 | 与当前“schema 常量归模块所有”的惯例不一致；后续迁移难以定位表归属 |

推荐 A。Project Hub 负责项目根、计划容器和项目级能力，Planning 负责 Feature 与 Feature 级关系；跨项目校验只是查询事实，不改变所有权。

## 4. 表结构评审（历史方案；当前 SQL 见 02 §5）

历史上基于 02 §5.2 初稿提出如下修订：

```sql
CREATE TABLE planning_feature_task_links (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  feature_id TEXT NOT NULL
    REFERENCES planning_features(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL
    REFERENCES tasks(id) ON DELETE CASCADE,
  relation TEXT NOT NULL
    CHECK (relation IN ('implements','tests','supports')),
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (feature_id, task_id, relation)
);
CREATE INDEX idx_pftl_project_feature
  ON planning_feature_task_links(workspace_project_id, feature_id);
CREATE INDEX idx_pftl_project_task
  ON planning_feature_task_links(workspace_project_id, task_id);
```

修订说明：

1. `workspace_project_id` 补真实外键。它是冗余作用域列，但必须有 FK 兜底删除；写入值只能由服务层从 Feature 所属计划推导，不接受前端直接传值作为信任源。
2. 三个外键全部 CASCADE。Feature、Task、项目根任一删除都不应留下悬挂关系行。
3. 不引入 `updated_at` 和软删除状态。关系只有存在/不存在两态；`feature_agent_links` 的 `linked/unlinked` 是 Agent 会话生命周期需要，不适用于 Task 关系。
4. 不加 `sort_order`。关系列表按 `created_at, id` 稳定排序，避免引入第二个排序权威。
5. 若未来需要“任务被删除但保留关系痕迹”的审计语义，另立决策并扩展 `planning_activity` 的事件类型，不在这张表上做软删除。

## 5. 写入事务与校验顺序

`add` 必须在单一写事务内完成以下顺序，任一步失败都不得落行：

1. 校验 `workspace_project_id` 非空，读 `workspace_projects.status`；不存在返回 `NotFound`，`archived` 返回 `Validation("归档项目的需求关系为只读")`。
2. 解析 Feature 归属：`planning_features JOIN planning_projects` 取 `workspace_project_id`；Feature 不存在返回 `NotFound`，作用域不等于入参返回 `Forbidden`。
3. 校验 Task 存在；不存在返回 `NotFound`。
4. 校验 Task 已属于该项目：`EXISTS(workspace_task_links WHERE project_id=? AND task_id=?)` 或 `EXISTS(task_plan_links WHERE project_id=? AND task_id=?)`。两者都不满足时返回可读校验错误，提示先建立项目任务关联；默认不自动补建（见 §11 决策 2）。
5. `INSERT OR IGNORE`；受影响行数为 0 时按 `(feature_id, task_id, relation)` 查回既有行并原样返回，保持幂等。
6. 提交事务。

`remove` 同样要求项目作用域与归档门禁；按 `(feature_id, task_id, relation)` 或 `id` 删除一条，未命中返回 `NotFound`，不得静默成功。

读取接口（按 Feature、按 Task、计数）必须携带 `workspace_project_id`，并先校验 Feature/Task 作用域，再返回数据；不能只凭全局唯一 ID 暴露跨项目关系。

## 6. 删除语义矩阵

| 触发动作 | 关系行 | Feature | Task | 其他既有数据 | 验证要点 |
|---|---|---|---|---|---|
| 删除单条关系 | 删除 1 行 | 保留 | 保留 | 不变 | 未命中返回 `NotFound` |
| 删除 Feature | FK 级联删除 | 删除 | 保留 | 步骤、进度历史、`feature_agent_links` 同样级联 | 关系不残留；任务仍可在任务系统查询 |
| 删除 Task | FK 级联删除 | 保留 | 删除 | `task_plan_links`、`workspace_task_links` 级联；`dws_task_links` 弱引用保留 | 关系不残留；DWS 证据行的既有悬挂语义不得当作本表缺陷 |
| 删除 planning project | 随 Feature 级联删除 | 删除 | 保留 | 阶段、步骤、历史一并删除 | 计划删除路径已由现有 FK 覆盖 |
| 删除 workspace project | 随 Feature 级联删除 | 删除 | 保留（只解除关联） | `delete_project_tx` 先删计划容器再删项目根 | 不允许出现“项目已删、Feature 仍在”的孤儿 |
| 归档 workspace project | 不删除 | 保留 | 保留 | 不变 | 读写分离：读允许，写拒绝 |

明确不在本表修复：`dws_task_links` 的 `task_id` 是弱引用，删除任务后历史证据行会保留。这是既有设计（证据不因任务删除丢失），读取方必须显示“任务已不存在”，不能显示成空关系或 0。

## 7. 归档与权限门禁

- 写入（新增、解除关系）要求 `workspace_projects.status='active'`。
- 读取允许归档项目，但 UI 必须进入只读态：隐藏新增/解除入口，同时后端仍拒绝绕过请求。
- `planning_projects.archived` 是计划自身标记，与项目根归档独立。建议计划 `archived=1` 时同样拒绝新增关系（见 §11 决策 3），读取不变。
- 不要复用 `ensure_project_exists` 作为唯一门禁；它不看 status。可在 Planning 内新增 `ensure_project_active(conn, project_id)`，把“存在 + active”一次查完，避免两次查询之间状态变化。

## 8. 幂等与错误语义

| 场景 | 返回 |
|---|---|
| 首次建立关系 | 关系 DTO（新 id） |
| 重复同一 `(feature, task, relation)` | 既有关系 DTO，不新增行 |
| 同 Feature/Task 但不同 relation | 允许，关系类型不同语义不同 |
| 跨项目 Feature 或 Task | `Forbidden`，不回显目标是否存在 |
| Feature/Task 不存在 | `NotFound` |
| Task 未关联项目 | `Validation`，文案说明需要先关联项目 |
| 归档项目写入 | `Validation`（或按现有归档文案统一） |

前端不得把 `Forbidden` 显示成空列表，也不得在失败后保留“已关联”的乐观状态。

## 9. 备份与恢复登记（历史提案，已由 §15 修正）

新增表必须登记到 `BACKUP_TABLES`，否则 `backup/tests/part_04.rs` 的“新增用户数据表必须声明备份策略”断言会失败。建议规则：

```rust
rule!(
    "planning_feature_task_links",
    "planning",
    "all",
    278,
    &["planning_features", "tasks"],
    true
),
```

- `class="planning"`：与 `planning_features`、`planning_feature_steps`、`planning_activity` 同族，快速备份全量。
- `restore_order=278`：在 `planning_feature_steps`(275) 之后、`planning_activity`(280) 之前；依赖 `planning_features` 与 `tasks` 均已恢复。
- `extended=true`：与同族规划表一致。
- 恢复验证必须包含：旧备份（无此表）可恢复；新备份恢复后关系行完整；关系行指向的 Feature/Task 均存在。

## 10. 迁移与回滚（历史建议；v124 已占用，不另行取号）

1. 迁移为纯追加建表，无回填、无数据改写；空库与历史库行为一致。
2. 迁移失败由现有 `apply` 的 `BEGIN IMMEDIATE` + `ROLLBACK` 回滚，`user_version` 不前进。
3. 不提供降级脚本；回退方式是恢复迁移前备份。迁移前必须单独备份并用副本验证恢复。
4. 并行任务可能占用 v124；实施前重新检查最大版本号，取下一个空闲号，不复用、不抢号。
5. 备份/恢复、schema 文档、测试必须在同一批交付中更新，不能只上迁移。

## 11. 待决策项

| 编号 | 决策点 | 建议 |
|---|---|---|
| D1 | 迁移与服务的域归属选 A 还是 B | A：Planning 持有表与服务 |
| D2 | Task 尚未关联项目时，是否在同一事务内自动建立 `workspace_task_links` | 默认拒绝，UI 提供“先关联到项目”动作；若产品要求一键完成，必须把两个写入放进同一事务并在返回中说明已建立项目关联 |
| D3 | `planning_projects.archived=1` 时是否也禁止新增关系 | 建议禁止写入、允许读取，与项目根归档口径一致 |
| D4 | 第一期是否同时提供 Feature 级执行/验收聚合 API | 建议不做；先落关系与双向查询，聚合放 P3，避免第一期把 DWS、构建、验收三条链一起改 |

2026-12-04 已确认：D1=A（Planning 持有），D2=拒绝隐式补建项目关联，D3=计划归档同样禁止写入，D4=第一期限关系与双向查询、不做聚合。

## 12. 测试矩阵

Rust（建议新建 `commands/planning/tests/feature_task_links.rs`）：

1. 同项目合法新增，返回 1 行。
2. 重复新增，仍 1 行且返回既有关系。
3. 跨项目 Feature、跨项目 Task 分别拒绝，均不落行。
4. Feature/Task 不存在返回 `NotFound`。
5. Task 未关联项目时拒绝，不落行。
6. 归档项目新增/解除被拒绝；读取仍返回既有关系。
7. 删除关系后 Task、Feature 均保留。
8. 删除 Feature 后关系消失、Task 保留。
9. 删除 Task 后关系消失、Feature 保留。
10. 删除计划/项目根后关系消失，无孤儿。
11. 按 Feature、按 Task 查询结果一致且限定项目。
12. 备份导出/恢复后关系行与依赖完整。

Vitest（建议挂在现有 Feature 详情测试旁）：

1. 关系按 `implements/tests/supports` 分组展示。
2. 无关系、读取失败、保存失败、归档只读四种状态可区分。
3. 项目切换后不残留上一项目关系。
4. 新增/解除有真实 IPC 调用，不是本地乐观写入。

## 13. 不做什么

- 不新建第二套 Task 表或 Feature 表。
- 不把 `planning_feature_steps` 扩展成 Task。
- 不用 `task_plan_links`、`workspace_task_links`、`dws_task_links` 冒充本关系。
- 不在第一期引入 `blocks`、`depends_on` 或任务依赖图。
- 不自动由 Task 状态或 Agent 完成推导 Feature 状态。
- 不在备份恢复中跳过本表，也不以“表为空”为由不登记。

## 14. 历史实施记录（提交 `c997a26`）

| 项 | 落地内容 |
|---|---|
| 迁移 | `commands/planning/schema.rs` 导出 `MIGRATION_124`，注册进 `db/migrations/part_03.rs`；三列外键均 CASCADE |
| 服务 | `commands/planning/feature_task_links.rs`：项目作用域、项目/计划归档只读、任务须先属于项目、关系类型校验、幂等建立、按 Feature / 按 Task 双向查询 |
| 命令 | `planning_add_feature_task_link`、`planning_remove_feature_task_link`、`planning_list_feature_task_links`、`planning_list_task_feature_links`，已在 `lib.rs` 注册 |
| 备份 | `BACKUP_TABLES` 登记 `planning_feature_task_links`（planning 类、order 278、依赖 features + tasks）；`EXTENDED_TABLES` 当时也登记但位置错误；不能据此宣称恢复已经正确 |
| 测试 | `commands/planning/tests/feature_task_links.rs` 7 个用例：幂等、跨项目、未关联任务、项目/计划归档、解除、双向级联删除、按任务查询 |
| 验证 | `cargo check --lib` 通过（11m04s）；定向测试首次 6/7 通过，归档用例因“单计划归档需继任计划”的既有约束失败，已改为直接置 `archived` 标志，重跑因构建锁与 D 盘写满未完成 |
| 提交 | `c997a26`，同时接管工作树在途的规划模块拆分、v123 收集序号与 lib/backup 格式整理 |

以上验证属于历史提交，不能当作首轮验收整改的结果。

## 15. 第一轮验收整改（2026-12-04）

- 修复范围：v124 完整/快速备份恢复遵循真实父表拓扑；移动实际遍历顺序：扩展阶段先恢复 workspace_projects，随后恢复规划父表；planning_feature_task_links 紧随 workspace_task_links。基础 tasks 早于扩展阶段。策略顺序为 workspace_projects = 145、planning_feature_task_links = 452，关系声明 workspace_projects、planning_features、tasks 三项依赖。同步纠正关联影响的剪贴板项目关系和 MCP 授权依赖，确保全表顺序一致；不是只改元数据序号。恢复验证必须含非空关系数据、字段、数量与 SQLite 外键检查，以及无 v124 表的旧备份。专项测试在 commands/backup/tests/restore_order.rs，另以迁移后的 SQLite 外键元数据校验实际遍历、策略顺序与顺序值唯一性。
- 解除范围：同一事务检查最后一个有效项目任务来源；仍有关联则返回 `Validation`，不删除 Feature 关系；存在合法保留来源时允许解除。阶段、里程碑删除的任务保留与项目级联保持原义。
- 维度 C：第一轮时点 P1 后端 `implemented`，P2 前端 `planned`；2026-12-05 P2 已 `implemented`（见 §16）。维度 D/E：本规范不宣称本轮测试或正式验收通过，独立报告应附命令、退出码和未覆盖项。

## 16. P2 实现与第三轮定点整改（2026-12-05）

### 16.1 P2 已实现范围（事实）

- 前端 Bridge：`src/lib/featureTaskLinks.ts` 只封装四个既有 IPC，不新增命令、不本地缓存关系。
- Feature 详情：`PlanningFeatureCard` → `FeatureTaskLinks`，按 `implements` / `tests` / `supports` 分组；
  区分空态、读取失败、归档只读；写操作走真实 IPC。
- Task 抽屉：`TaskContextDrawer` → `TaskFeatureLinks`，按当前项目根反查关系，可跳 Feature 详情。
- 项目任务关联：`ProjectTaskLinksPanel` 解除最后一个项目来源被阻塞时，展示只读恢复入口。

### 16.2 事务边界（问题一）

- `commands/project_workspace/items.rs::workspace_task_link_add_impl` 由 `db.with_conn` 改为
  `db.with_transaction`：归档状态检查、任务存在检查和 `INSERT OR IGNORE` 在同一个
  `BEGIN IMMEDIATE` 写事务内完成。
- 保留 `workspace_task_link_add_tx`。桌面 IPC、Agent（`agent_access`）、MCP（`mcp/task_tools.rs`）、
  Collab（`collab/plan.rs`）都只在最外层开启一次事务，没有重复 BEGIN；`_tx` 供这些调用者复用。
- 幂等语义、`NotFound`、`Validation` 文案不变；归档拒绝仍是校验错误。
- 并发证据：独立 SQLite 连接先持写锁归档，新增拿到锁后读到 `archived` 并拒绝，不产生“归档后新增”的关系行。

### 16.3 导航失败隔离状态图（问题二）

```text
roadmapFocusRequest(B, planId=X)
  └─ 记录代际 seq → selectProject(B) → waitForProjectContext(B)
       ├─ X 在列表中且 workspace_project_id=B
       │    └─ selectPlan(X)（允许非激活计划；不写项目 active_plan_id）→ 定位对象
       └─ X 缺失/已删除/跨项目/列表读取失败
            ├─ 清理无法证明属于 B 的 activePlanId（只清 UI 选中态）
            ├─ 读 B 权威快照 projectHubGetProject(B).planId
            │    ├─ 有合法 active → selectPlan + 功能视图（警告：已回退）
            │    ├─ 无计划 → no-plan 空态（activePlanId=null）
            │    └─ 读取失败 → error 错误态（activePlanId=null）
            └─ 用户在等待期间再次切项目/发起新定位
                 └─ 代际不匹配：迟到快照与选择结果丢弃，并回收本次回退写入的选中计划
```

结论：失败路径不再以“activePlanId 是否为空”作为唯一回退条件，而是先判断归属；任何失败都不会保留
上一个项目的 Feature。

### 16.4 稳定业务错误码（问题三）

- 后端新增 `AppError::TaskLinkBlockedByFeature`，序列化 `code=TASK_LINK_BLOCKED_BY_FEATURE`、
  `category=validation`、`retryable=false`；中文文案保持“此任务仍关联本项目的功能…请先解除对应功能关联”。
- Agent/REST 通道仍映射 `VALIDATION`，不扩大外部契约；其他解除失败场景的 `code` 不变。
- 前端 `src/lib/errors.ts`、`src/i18n/errors.ts` 与两份 locale 登记该码；工作空间上下文新增
  `actionErrorCode`（仅写失败、仅 `errorScope=write` 暴露）；`ProjectTaskLinksPanel` 只按码展示
  「查看阻塞的关联功能」。
- 阻塞恢复入口不自动删除 Feature 关系，也不自动重试原始解除操作。

### 16.5 未解决

- P3 Feature 级 Agent / Build / 测试 / 人工验收聚合仍为 `planned`。
- 正式 Release 未验证；12 个备份基线缺项保持原记录，不在本轮重构备份系统。
- Collab Issue → Planning Feature 的转化/回链语义仍需按 §11 D4 后续评审。
