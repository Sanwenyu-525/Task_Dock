# ADR-0014 · 游戏内容对象注册表与关系模型

- 状态：**Accepted**（2026-11-26 用户确认按本方案落地；v101 迁移、后端命令与前端 M0 已实现）
- 日期：2026-11-26
- 依据：`docs/game-workspace/13-游戏内容对象模型与层级体系.md`、`16-游戏内容对象上下文与关联关系规范.md`、`17-游戏专业编辑器渐进式建设规范.md`
- 关联：[ADR-0004 迁移红线](0004-migration-redline.md)

## 1. 背景

游戏工作空间当前只有四张领域表（`game_project_facts`、`game_assets`、`game_builds`、`game_tests`，v60）与通用 `workspace_items`。真实游戏制作围绕可复用的内容对象（系统、机制、关卡、场景、角色）展开，而现有底座只能表达"某人做什么事项"，无法承载对象身份、专属字段与语义关系。

文档 13 定义目标模型，并要求任何数据库落地前先完成 ADR、迁移方案与 `workspace_items` 兼容分析。本 ADR 承担这三件事。

## 2. 当前问题

1. `workspace_items` 无稳定类型身份：`stage` 为自由文本，分类仅存 `metadata_json.category`；改名不影响 id，但无法约束"关卡 / 系统 / 机制"的类型组合与专属字段。
2. `workspace_items` 无 `revision`、`slug`、`summary`、`lifecycle_status`；事项状态 `todo/doing/blocked/done/archived` 是生产状态，不能充当设计审核状态。
3. 关系只能写在描述里：无法反向查询"哪些关卡使用了闪避机制"。
4. 若直接给 `workspace_items` 加列，会同时改变 development / comic / novel / general 四类工作空间的事项语义，且属于已发布表结构变更，违反迁移红线 ADR-0004 的兼容约束。
5. Agent 目前只能读事项清单与资源/构建/测试台账，无法按对象身份装配有限上下文（文档 18 §2）。

## 3. 决策

### D1 采用「通用对象注册表 + 类型扩展表 + 语义关系表」

- `game_content_objects`：`id`、`project_id`、`object_type`、`name`、`slug`、`summary`、`parent_object_id`、`lifecycle_status`、`sort_order`、`revision`、`created_at`、`updated_at`、`updated_by`。
- 类型扩展表（首批）：`game_systems`、`game_mechanics`、`game_levels`，通过 `(object_id, project_id)` 关联注册表，专属字段结构化保存。
- `game_content_edges`：`id`、`project_id`、`source_object_id`、`target_object_id`、`relation_type`、`note`、`created_at`、`updated_at`。

### D2 身份与作用域

- `id` 为稳定标识，不由名称生成；改名不改 id。
- 唯一约束：`game_content_objects(id, project_id)`；扩展表以复合外键指向该唯一键，保证类型与项目归属一致。
- 注册表 `id` 主键 + `UNIQUE(id, project_id)`，供扩展表与关系表做复合外键。

### D3 包含与语义关系分离

- 包含关系只用 `parent_object_id`；不设 `contains` 关系类型。
- 关系白名单首批：`uses_mechanic`、`depends_on`、`uses_scene`、`appears_in`。
- 每种关系在 Rust 常量表中声明 source/target 允许类型、基数上限与是否允许自指。
- 自指与循环、跨项目引用、非法类型组合一律后端拒绝，不依赖前端。

### D4 生命周期、revision 与归档

- 通用 `lifecycle_status` 固定六值：`draft` / `active` / `review` / `approved` / `deprecated` / `archived`。
- 关卡生产状态等类型专属状态放扩展表，不混入通用生命周期。
- 所有写入携带 `expected_revision`，以 `revision` 乐观锁校验；冲突返回可解释错误并保留本地输入。
- 项目归档时内容对象只读；对象归档不等于删除。

### D5 迁移与备份

- 新增迁移 **v101**（纯追加）：三张注册/关系表 + 三张首批扩展表 + 索引，不改任何既有列。
- 新表必须登记 `BACKUP_TABLES`，并纳入项目删除级联。
- **不回填**：现有 `workspace_items` 保持原样，不批量转成内容对象；对象目录从空开始，避免制造假身份。

### D6 Agent 与 UI 的边界

- 新增 operation（`game.content.object.*` / `game.content.relation.*`）独立注册，不复用 `game.asset` 授权；写操作要求 request_id 与 expected_revision。
- UI 先做 M0：内容目录 + 对象详情（结构化字段 + 关系列表），先从概览入口进入；不新增一级导航、不改六模块 Profile（文档 19 §3.1）。
- 未接入的编辑器能力（M2–M4）不显示假入口。

## 4. 备选方案

| 方案 | 优点 | 风险 | 结论 |
|---|---|---|---|
| A. 直接扩展 `workspace_items`（加 object_type/slug/revision 列） | 复用事项树和外键，改动看似最小 | 影响五类工作空间的事项语义；已发布表变更；事项与设计对象被迫同生命周期 | 否决 |
| B. 每类对象独立建表 | 类型约束最清晰 | 通用搜索、面包屑、Agent 解析、跨对象引用需重复实现 | 暂不作为首批 |
| C. 通用注册表 + 类型扩展 + 关系表 | 统一身份/搜索/关联，专属字段仍结构化 | 需类型校验与迁移治理 | **采纳（D1）** |
| D. 单表 JSON 万能对象 | 初期最快 | 查询、约束、并发、迁移维护性差 | 否决 |

## 5. 选择原因

- 身份与生产分离符合文档 13 的核心判断："内容对象不是任务"。
- 复合外键能在数据库层阻止扩展表挂错项目或错类型，减少 service 层遗漏。
- 首批只做 `system` / `mechanic` / `level`，用真实制作流程验证模型后再扩展，符合文档 17 §7 第一批 M0–M1。

## 6. 优点

- 对象改名后关系不失效；跨对象反查可 SQL 化。
- Agent 可按 objectId 取有限上下文，不读整项目。
- 新增类型只需扩表 + 注册枚举，不动公共事项表。

## 7. 缺点

- 多一层注册表，读详情需 join。
- 类型校验与关系白名单必须在后端维护，前端无法独撑。
- 首批若只有三个类型，短期内与事项树功能部分重叠，需要明确"设计对象 vs 制作事项"的用户教育。

## 8. 影响模块

| 模块 | 影响 |
|---|---|
| `src-tauri/src/db/mod.rs` | 追加 v101 迁移登记 |
| `src-tauri/src/commands/game_workspace.rs` 或新 `game_content.rs` | 领域实现 + 薄 command |
| `src-tauri/src/agent_access/domains/game.rs` + `schema.rs` | 新 operation 注册与能力白名单 |
| `src-tauri/src/commands/backup.rs` | 新表登记与删除顺序 |
| `src/workbench/creative/game/{types,ipc,modules}.tsx` | 类型与 IPC；M0 目录组件 |
| `src/workspace/workspaceProfiles.ts` | 新增能力状态（需集成负责人） |
| `src/lib/featureCatalog.ts` | 能力目录描述 |
| `docs/game-workspace/00,02,04,09` | 能力状态、数据字典、路线图同步 |

## 9. 迁移计划

1. 用户确认本 ADR 后，将状态改为 Accepted 并记录确认时间。
2. 追加 v101（纯新增表/索引），不改既有列；`game_content_objects`、`game_content_edges`、`game_systems`、`game_mechanics`、`game_levels`。
3. 登记 `BACKUP_TABLES`（表名 + 项目字段 + 删除顺序），验证全量/快速备份往返。
4. 后端先实现只读 list/get + create/update + relation create/remove，全部带项目校验与 revision。
5. 前端 M0：概览内"游戏内容"入口 → 目录 → 详情；不动六模块导航。
6. 文档回填能力状态与命令清单，测试证据进 `tmp/acceptance/game-content-m0/`。

## 10. 测试要求

- 迁移：空库全量到 v101；v100 旧库升级到 v101；备份恢复包含新表；项目删除级联清理。
- 领域：CRUD、项目隔离、非法类型组合拒绝、自指/循环拒绝、跨项目关系拒绝、改名后关系保持、归档只读、revision 冲突不覆盖。
- Agent：新 operation 未授权拒绝、request_id 幂等、expected_revision 冲突、归档项目写入拒绝。
- 前端：目录空态/错误重试/归档只读/窄窗布局；详情字段保存状态与冲突提示。

## 11. 回滚条件

- v101 未发布到用户库前：直接删除迁移条目与相关代码即可。
- 已发布后：不执行破坏性回滚（遵守 ADR-0004）；改为停用 UI 入口与 Agent operation，保留表与数据，另立 ADR 说明。
- 数据损坏或备份不兼容：以发布前备份恢复，不手工改表。

## 12. 未决问题（已决策）

1. 首批类型：**`system` + `mechanic` + `level`**（用户 2026-11-26 确认）。
2. `slug` 唯一范围：现实现为**同项目同类型唯一**（`UNIQUE(project_id, object_type, slug)`）；同父级范围保留为后续评估。
3. M0 入口：**概览内嵌入口**，不改六模块 Profile。
4. Agent 写操作：**本轮不注册**，先只读上下文；写入延后到 M1 再评估 request_id 与授权模型。

## 13. 实施记录（2026-11-26）

- 迁移：`MIGRATION_101`（`src-tauri/src/commands/game_content.rs`）在 `db/mod.rs` MIGRATIONS 末尾登记，`user_version` 100 → 101。
- 表：`game_content_objects`、`game_content_edges`、`game_systems`、`game_mechanics`、`game_levels`；均在 `backup.rs` 的 `BACKUP_TABLES`（order 640–648）与恢复顺序清单登记。
- 命令 7 个：`game_content_list` / `get` / `save` / `set_lifecycle` / `relation_list` / `relation_create` / `relation_delete`；`save` 与 `relation_create` 以单 struct `input` 传参。
- 校验：类型/字段白名单、父级组合（仅 system 包含 mechanic）、父链深度 ≤64 与成环拒绝、关系 DFS 成环拒绝、跨项目引用拒绝、`expectedRevision` 乐观锁、归档对象只读、归档状态只能经 `set_lifecycle`。
- 测试：`cargo test --lib commands::game_content::tests` 6 passed；前端 `GameContentDialog.test.tsx` 9 passed。
- 前端：`GameContentDialog` + `game-content.css`，入口在 `ProjectHubDomainSummary` 的 `ph-game-content-entry`（仅 `projectKind === "game"` 渲染）。
- 真实桌面验收（隔离实例 + CDP）：建项目→建系统/机制→建 `uses_mechanic` 关系→归档→恢复→编辑保存全部走通，数据落盘；
  磁盘 v100→v101 自动升级与备份导出/恢复往返通过。验收中发现两处缺陷并修复（`c1bedbf`）：
  编辑保存误把详情返回的全字段回传导致后端类型白名单拒绝；动作错误提示只渲染在目录视图。
  保存改为按 `GAME_CONTENT_FIELD_GROUPS[objectType]` 过滤字段，错误提示提升到对话框正文顶部。
- 归档只读联动（2026-11-26 验收修复）：概览入口原先在项目归档后不刷新时仍可写，刷新才只读。
  `ProjectHubPanel` 现跟随全局 `selectedProject.status` 变化重取快照（保留旧快照避免总览重建），
  入口对话框即时显示「项目已归档，只读」；`ProjectHubPanel.test.tsx` 增补对应用例（21 passed）。

