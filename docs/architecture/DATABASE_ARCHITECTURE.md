# 数据库架构（DATABASE ARCHITECTURE）

| 项目 | 内容 |
|---|---|
| 文档状态 | Active（架构事实基线） |
| 文档类型 | Architecture |
| 责任模块 | 桌面数据库 / 移动端本地数据库 |
| 维护角色 | 架构与数据治理负责人 |
| 最后更新 | 2026-12-01 |
| 最后源码核对 | 2026-12-01 |
| 核对基准 | 本轮核对实际 HEAD `main@44c6cc4`（桌面 v119/117）；历史复验基线 `main@17f3fd5`（116/116 隔离库测试所在提交，保留为历史记录）；当前工作区迁移事实为 v122/120（在 v120 收集暂存 V2、v121 迁移之上追加 v122 可视化跨工作空间），备份 216 条、移动端 v12；工作区存在其他未提交修改，本文只登记检查器读取到的源码现状；已集成基线、已发布版本本轮未单独核对 |
| 适用范围 | 桌面 `src-tauri/src/db/`、各模块 store、移动端 `apps/mobile/src/db/` |
| 上级 | [目标架构](TARGET_ARCHITECTURE.md) |
| 事实依据 | `src-tauri/src/db/mod.rs`、`src-tauri/src/commands/backup.rs`、`src-tauri/src/project_hub/service.rs`、`apps/mobile/src/db/schema.ts`、`apps/mobile/src/db/database.ts`；测试文件存在不等于本轮已执行 |
| 替代关系 | 无 |

---

## 1. 现状事实（2026-12-01 源码核对，基准 `main@44c6cc4`）

| 项 | 事实 |
|---|---|
| 主库位置 | Tauri `app_data_dir()` 下的 `task-dock.db`；应用标识 `com.taskdock.desktop`。`TASK_DOCK_DATA_DIR` 可覆盖数据目录（测试/便携模式同时隔离数据库、备份与缓存） |
| 连接模型 | 单写连接 `Mutex<Connection>` + 3 只读连接（`READ_POOL_SIZE = 3`）；WAL、`foreign_keys=ON`、`busy_timeout=5s`；只读连接 `query_only=true` |
| 迁移 | 已提交 HEAD `main@44c6cc4`：`MIGRATIONS` 共 **117 个顶层登记条目**，最新登记版本 **v119**（能力中心：Skill 领域模型、文件索引、确认令牌、默认 Profile、运行状态，`crate::capability::schema::MIGRATION_118`/`MIGRATION_119`）；当前工作区（并行 DB 拆分的 `src-tauri/src/db/migrations.rs`）为 **120 条**，在 117 条基础上追加 v120（`crate::navigation::MIGRATION_120`，`navigation_targets.browser_target_id`，纯追加列）、v121（收集与暂存 V2：分区外观、笔记分类/标签、来源关系、Shelf 弱引用、投递记录）与 v122（可视化跨工作空间：`collab_visual_assets.workspace_project_id` 回填、`collab_visual_links` 新表）。HEAD 编号 1–86、88、89、90–109、111–119，**缺口 v87、v110**，登记顺序中 **v89 在 v88 之前**（源码注释说明 v89 编号必须大于已落库最高版本 v88）。v118/v119 已进入 HEAD `src-tauri/src/db/mod.rs` 的注册列表；并行的 DB 拆分工作区 `src-tauri/src/db/migrations.rs` 也保留同样两条，合并时不得丢失。本文只登记源码现状，不修改迁移源码。混合内联 SQL 与 `crate::*::MIGRATION_N` 外部常量；`BEGIN IMMEDIATE` + `execute_batch` + `user_version` + `COMMIT`，失败 `ROLLBACK` |
| 事务 API | `with_transaction()`（`TransactionBehavior`）、`with_read()`（`try_lock` 跳过忙连接）、`with_conn()` |
| Repository 现状 | 各模块 store 层并存，覆盖不完整；具体类清单以当前源码为准，不在本文固化易漂移计数 |
| 备份 | 已提交 HEAD `main@44c6cc4` 的 `BACKUP_TABLES` 为 **210 条登记规则**；当前工作区为 **216 条**（新增 `note_categories`、`note_tags`、`note_capture_sources`、`note_shelf_links`、`capture_shelf_deliveries`、`collab_visual_links`，`src-tauri/src/commands/backup/schema.rs`）。计数方式为从 `BACKUP_TABLES` 数组到闭合 `];` 按顶层 `rule!` 计数，表名无重复 |
| 移动端 | `expo-sqlite` 唯一入口在 `apps/mobile/src/db/`；`MIGRATIONS` 为 **v1–v12 共 12 个条目**，最新版本 **v12**，`SCHEMA_VERSION` 取最后一项；Outbox 表 + 三态补丁 + 同事务。桌面 `user_version` 与移动端 `user_version` 相互独立，不能互相推断 |

### 1.1 最小事实登记（供 `docs-check` 机器核对）

| 事实项 | 值 | 口径 |
|---|---|---|
| 桌面迁移最新版本 | v119 | 已提交 HEAD `main@44c6cc4` |
| 桌面迁移注册条目 | 117 | 已提交 HEAD |
| 桌面迁移编号缺口 | v87、v110 | 已提交 HEAD |
| 桌面迁移登记顺序异常 | v88 | 已提交 HEAD；v89 先于 v88 登记 |
| 桌面迁移在途最新版本 | v122 | 当前工作区；新增 v122（可视化跨工作空间：资产根列 + `collab_visual_links`，纯追加表/列） |
| 桌面迁移在途注册条目 | 120 | 当前工作区；在 HEAD 117 条基础上追加 v120、v121、v122 |
| 移动端迁移最新版本 | v12 | HEAD 与工作区一致 |
| 移动端迁移注册条目 | 12 | HEAD 与工作区一致 |
| 备份表登记规则 | 216 | 当前工作区；HEAD 仍 210，新增收集 V2 五表与可视化关联表 `collab_visual_links` 待提交 |

> 本表是 `docs-check` 的定向事实输入：标签与值格式必须保持稳定。“已提交 HEAD”由 `git show HEAD:<path>` 读取，“工作区在途”读取当前文件；提取失败时检查器报告 `database_fact_doc_error` / `database_fact_source_error`，不会回落为 0 或猜测值。若源码迁移或备份规则变化，必须同时更新本表并重跑检查。

> 本节区分四类状态：`main@44c6cc4` 已提交源码（桌面 v119 / 117 条，备份 210 条，移动端 v12）、当前工作区修改（桌面 v122 / 120 条，新增 v120 浏览器覆盖列、v121 收集暂存 V2 与 v122 可视化资产根/关联表；仍不能据此写成已集成或已发布）、已集成基线（本轮未单独核对）、已发布版本（本轮未单独核对）。历史复验基线 `main@17f3fd5` 的 116/116 是隔离副本的进程内库测试，不是当前 HEAD 的原生验证，也不替代本节源码事实。工作区状态只证明“当前代码这样写”，不证明已提交、已集成或已发布；本文件不修改任何迁移源码。备份/恢复和项目删除测试只登记为 `test_covered`，本轮未重跑，不能写成 `test_executed` 或 `PASS`。


游戏项目生命周期 v134 纯追加 `game_lifecycle_evidence` 和 `game_lifecycle_activity`。项目最新活动给出阶段、迭代和 revision，历史项目没有活动时按立项第 1 轮读取。写入在同一事务中检查 revision、登记证据和追加活动，审核保存当时的门禁快照。活动按项目强关联生命周期证据和反馈，构建、测试、设计版本、试玩观察、制作事项保留弱引用及原 ID。外部引用变更可令当前门禁失效，历史快照保留当时结论。全量和快速备份依序恢复证据及活动，旧备份可以缺少两张新表。

v135 给证据表增加可空的产物引用与 SHA-256。候选计划保存外部产物位置及摘要，收到渠道回执时核对摘要。v134 已存在的审批历史保留，仍在发行阶段且缺少摘要的旧候选需要重新登记和批准。旧版备份中缺少的字段按空值恢复。

v136 用 `game_cli_local_requests` 保存本机游戏 CLI 写入成功的原始回执，有效期 24 小时，随项目删除。业务修改与回执在同一事务提交。备份导出和恢复跳过本机回执，项目证据与评审历史仍按原顺序恢复。

## 2. 数据访问规范

1. **统一入口**：UI 不直接访问数据库；业务逻辑不直接依赖 SQL。SQLite 访问集中在 `db/`（桌面）与 `apps/mobile/src/db/`（移动）。
2. **Repository 边界**：Domain 定义 Repository trait，Infrastructure 实现。Command/Service 通过 trait 访问数据，SQL 封装在实现内。
3. **Unit of Work**：多表写入、跨实体更新、备份恢复必须有明确事务边界，失败回滚，避免嵌套事务造成死锁或状态不一致。
4. **参数化**：SQL 一律用 `?1`/`params` 绑定；`format!` 仅用于编译期常量列名（如列清单常量），不插值用户输入。动态过滤来源需复核。
5. **索引策略**：新查询配索引；万级数据性能以实测为准（全局搜索未引 FTS5，README 已标注）。
6. **完整性约束**：用 CHECK/FK 表达业务不变量（如 priority、status），与 Domain 规则互补。

## 3. 迁移规范（红线）

- 历史迁移**只追加**，不改已发布迁移内容。
- `MIGRATIONS` 版本号、顺序、`user_version` 语义、表结构完全不变。
- 迁移文件化（Phase 3）只改 SQL 文本来源：内联字符串 → `include_str!("migrations/vNN.sql")`，逐字节等价。
- 每次迁移变更必须：隔离测试库全版本回放 → 验证 `user_version` → 验证备份/恢复 → 不碰生产库。
- 迁移失败必须回滚且不推进 `user_version`（现有测试 `db/mod.rs` 中 `apply_migrations` 相关用例覆盖）。

## 4. Repository 迁移路线

```
Db（保留公开 API 作为 Facade）
  ↓ 提取
ConnectionManager（连接/读写池/WAL）
  ↓ 建立
Repository trait（Domain 定义）+ SqliteRepository 实现（Infrastructure）
  ↓ 命令改造
Application Service 用 Repository + Unit of Work 编排
  ↓ 命令层
Command 只做 DTO 转换与调用，SQL 归零
```

优先级：`commands/tasks.rs` → `commands/backup.rs` → `commands/data.rs` → `clipboard/store.rs`（已有雏形，完善）→ capability/shelf/navigation 等。

## 5. 缓存一致性

- 只读连接 `try_lock` 跳过被长快照占用者；全部繁忙时回退阻塞（现状已实现）。
- 前端缓存（dirCache/volumeCache/fileJobs 等模块级单例）必须与数据库变更失效联动；变更通知经事件系统（带版本/释放）。
- 剪贴板缩略图缓存随条目清理失效；OCR 结果缓存同理。

## 6. 备份与恢复

- `main@44c6cc4` 备份覆盖 **210 条业务表登记规则**，另含设置、图片、暂存文件、preferences header；旧备份缺字段保留本机值。该计数对应已提交源码；当前工作区其他未提交修改未改变该计数。已集成基线与已发布版本本轮未单独核对。
- 恢复有状态机，异常退出可续跑或回滚；恢复测试用隔离库。
- 备份表清单数据化后必须与旧备份兼容（新增表不影响旧备份恢复）。

## 7. 测试要求

- 迁移回放：从 v1 到 **v119**（HEAD 已提交基线）逐版本应用，断言最终 schema 与 `user_version`；v118/v119 已进入 HEAD 注册列表，但仍需在真实升级库上回放，本轮不把它写成已通过。当前工作区另追加 v120（`navigation_targets.browser_target_id`）、v121（收集 V2）与 v122（可视化资产根/关联表），回放口径扩展到 v122。
- Repository 契约测试：trait 的实现满足同一组行为。
- 并发测试：多读单写、忙超时、WAL 检查点。
- 备份恢复测试：全量/快速备份 → 恢复 → 数据一致性校验。现有 `bundle_roundtrip_restores_rows_and_integrity`、`backup_registry_covers_every_schema_table`、`novel_workspace_project_roundtrips_in_full_and_quick_backup`、`planning_tables_roundtrip_in_full_and_quick_backup` 等测试**存在**，本轮未执行。
- 故障注入：数据库 busy、磁盘满、权限不足时错误可恢复且不损坏数据。

## 8. 项目删除级联

项目根的唯一事实源是 `workspace_projects`。删除统一走 `src-tauri/src/project_hub/service.rs` 的 `delete_project_tx`，不在各业务模块自行拼删除 SQL：

1. 先删除该项目拥有的 `planning_projects`，级联阶段、功能、步骤、历史与协作数据。
2. 删除 `knowledge_links` 中指向该项目的幽灵关联；知识库本身通过 `project_id/workspace_id` 的 `SET NULL` 保留为“未归属”，不删除用户知识数据。
3. `capability_contexts` 不级联删除：归属该项目的上下文转为 `scope_kind='orphaned'` 并记录 `orphan_project_id`；v100 的删除前触发器提供同语义兜底。
4. 删除 `workspace_projects`，级联项目实例、事项、任务关联、资源关联、暂存关联及由项目域外键声明的表。
5. 清除 `application_settings.workspace_active_project` 中指向已删除项目的值。
6. 任务、知识库、Skill、MCP、共享能力与外部文件不删除，只解除项目关联；不得把“删除项目”实现成删除用户全局资产。

现有 `project_crud_keeps_external_paths_and_clears_active_on_delete`、`backend_continuation_project_delete_rolls_back_on_setting_failure` 等测试存在，本轮未执行。

## 9. 桌面与移动端迁移边界

- **桌面**：`src-tauri/src/db/mod.rs` 的 `MIGRATIONS` 是唯一注册点，HEAD 最新 v119；v118（能力中心 Skill 领域模型与统一授权）和 v119（运行状态 CHECK 重建）已进入 HEAD 注册列表。并行的 DB 拆分工作区 `src-tauri/src/db/migrations.rs` 也保留同样两条，合并时不得丢失。当前工作区追加 v120（浏览器单网址覆盖列）、v121（收集与暂存 V2 表/列）与 v122（可视化资产根列/关联表）。模块迁移常量在各自模块中定义，新版本只能追加到末尾。已发布迁移不原地修改。
- **移动端**：`apps/mobile/src/db/schema.ts` 的 `MIGRATIONS` 是独立序列，最新 v12；`SCHEMA_VERSION` 取最后一项。`apps/mobile/src/db/database.ts` 会校验序列连续性、拒绝 `user_version` 高于当前 `SCHEMA_VERSION` 的降级，并在同一事务内执行未完成迁移和写入 `PRAGMA user_version`。
- 两端数据库文件、表结构和 `user_version` 都不共享；不能从桌面 v119（HEAD）推断移动端版本，也不能把移动端迁移登记到桌面 `MIGRATIONS`。
- `apps/mobile/src/db/` 是移动端唯一允许出现 SQL 的目录；桌面 UI 不直接访问数据库。

## 10. 本轮核对范围与未验证项

已核对（2026-12-02）：`main@44c6cc4` 的 `src-tauri/src/db/mod.rs` 迁移末尾与连接参数（HEAD v119、117 条）、`src-tauri/src/commands/backup.rs` 的 `BACKUP_TABLES` 数量（HEAD 210 条）；另核对当前工作区迁移事实（v122、120 条，在 HEAD 117 条基础上新增 v120 浏览器覆盖列、v121 收集暂存 V2 与 v122 可视化资产根/关联表；备份规则 216 条）、`src-tauri/src/project_hub/service.rs` 的删除级联、`apps/mobile/src/db/schema.ts` 与 `apps/mobile/src/db/database.ts` 的版本和迁移语义、`src-tauri/tauri.conf.json` 的应用标识。

历史复验基线：`main@17f3fd5` 上执行过能力中心 116/116 隔离库测试；那是历史证据，不是当前 HEAD `main@44c6cc4` 的原生验证。当前 HEAD 只重新读取了上述源码事实，未重跑 116/116、迁移回放或备份/恢复测试。

未执行：Rust 迁移回放测试、备份/恢复测试、项目删除级联测试、移动端测试。未修改任何迁移源码、数据库文件或业务代码。若后续源码变化，必须重新核对本节日期、commit、最新版本和备份规则数量，不能沿用本基线。
