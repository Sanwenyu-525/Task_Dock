# 数据库架构（DATABASE ARCHITECTURE）

| 项目 | 内容 |
|---|---|
| 文档状态 | Active（架构事实基线） |
| 文档类型 | Architecture |
| 责任模块 | 桌面数据库 / 移动端本地数据库 |
| 维护角色 | 架构与数据治理负责人 |
| 最后更新 | 2026-11-26 |
| 最后源码核对 | 2026-11-26 |
| 核对基准 | `main@e06183d`（HEAD 已提交事实）；另核对 2026-11-26 工作区未提交 DB 修改，未提交内容不属于已集成基线 |
| 适用范围 | 桌面 `src-tauri/src/db/`、各模块 store、移动端 `apps/mobile/src/db/` |
| 上级 | [目标架构](TARGET_ARCHITECTURE.md) |
| 事实依据 | `src-tauri/src/db/mod.rs`、`src-tauri/src/commands/backup.rs`、`src-tauri/src/project_hub/service.rs`、`apps/mobile/src/db/schema.ts`、`apps/mobile/src/db/database.ts`；测试文件存在不等于本轮已执行 |
| 替代关系 | 无 |

---

## 1. 现状事实（2026-11-26 源码核对）

| 项 | 事实 |
|---|---|
| 主库位置 | Tauri `app_data_dir()` 下的 `task-dock.db`；应用标识 `com.taskdock.desktop`。`TASK_DOCK_DATA_DIR` 可覆盖数据目录（测试/便携模式同时隔离数据库、备份与缓存） |
| 连接模型 | 单写连接 `Mutex<Connection>` + 3 只读连接（`READ_POOL_SIZE = 3`）；WAL、`foreign_keys=ON`、`busy_timeout=5s`；只读连接 `query_only=true` |
| 迁移 | HEAD `main@e06183d` 的最新登记版本为 **v101**（`crate::commands::game_content::MIGRATION_101`）；2026-11-26 工作区有一笔未提交修改追加 **v102**（`crate::commands::novel_story_planning::MIGRATION_102`），尚未提交、未合入集成基线，不能当作已生效架构事实。邻近链条含 v95 小说、v96 漫剧、v97 小说概览、v98 剪贴板项目关联、v99 漫剧 Skill、v100 数据作用域、v101 游戏内容对象。混合内联 SQL 与 `crate::*::MIGRATION_N` 外部常量；`BEGIN IMMEDIATE` + `execute_batch` + `user_version` + `COMMIT`，失败 `ROLLBACK` |
| 事务 API | `with_transaction()`（`TransactionBehavior`）、`with_read()`（`try_lock` 跳过忙连接）、`with_conn()` |
| Repository 现状 | 各模块 store 层并存，覆盖不完整；具体类清单以当前源码为准，不在本文固化易漂移计数 |
| 备份 | HEAD `main@e06183d` 的 `BACKUP_TABLES` 为 **168 条规则**；2026-11-26 工作区未提交修改新增 4 条小说故事企划规则（`novel_story_briefs`、`novel_outline_nodes`、`novel_plotlines`、`novel_outline_node_plotlines`）后为 **172 条**（`src-tauri/src/commands/backup.rs`，从 `BACKUP_TABLES` 数组到闭合 `];` 计数）。172 尚未提交/集成，不能当作已发布事实；两类版本均含设置、剪贴板图片、暂存文件、preferences header |
| 移动端 | `expo-sqlite` 唯一入口在 `apps/mobile/src/db/`；`MIGRATIONS` 为 **v1–v12**，`SCHEMA_VERSION` 取最后一项；Outbox 表 + 三态补丁 + 同事务。桌面 `user_version` 与移动端 `user_version` 相互独立，不能互相推断 |

> 本节区分两类事实：`main@e06183d` HEAD 的已提交基线，以及 2026-11-26 工作区未提交的 DB 修改。后者只证明“工作区当前代码这样写”，不证明已提交、已集成或已发布；本文件不修改任何迁移源码。备份/恢复和项目删除测试只登记为 `test_covered`，本轮未重跑，不能写成 `test_executed` 或 `PASS`。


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

- HEAD 备份覆盖 168 条业务表规则；工作区未提交版本为 172 条（新增 4 条小说故事企划表规则），另含设置、图片、暂存文件、preferences header；旧备份缺字段保留本机值。172 规则待提交/集成后再作为已发布基线。
- 恢复有状态机，异常退出可续跑或回滚；恢复测试用隔离库。
- 备份表清单数据化后必须与旧备份兼容（新增表不影响旧备份恢复）。

## 7. 测试要求

- 迁移回放：从 v1 到 **v101**（HEAD 已提交基线）逐版本应用，断言最终 schema 与 `user_version`；工作区 v102 需在该修改提交后另行回放，本轮不把它写成已通过。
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

- **桌面**：`src-tauri/src/db/mod.rs` 的 `MIGRATIONS` 是唯一注册点，HEAD 最新 v101；2026-11-26 工作区未提交修改追加 v102（小说故事企划），待提交/集成后才是新基线。模块迁移常量在各自模块中定义，新版本只能追加到末尾。已发布迁移不原地修改。
- **移动端**：`apps/mobile/src/db/schema.ts` 的 `MIGRATIONS` 是独立序列，最新 v12；`SCHEMA_VERSION` 取最后一项。`apps/mobile/src/db/database.ts` 会校验序列连续性、拒绝 `user_version` 高于当前 `SCHEMA_VERSION` 的降级，并在同一事务内执行未完成迁移和写入 `PRAGMA user_version`。
- 两端数据库文件、表结构和 `user_version` 都不共享；不能从桌面 v101（HEAD）或工作区未提交 v102 推断移动端版本，也不能把移动端迁移登记到桌面 `MIGRATIONS`。
- `apps/mobile/src/db/` 是移动端唯一允许出现 SQL 的目录；桌面 UI 不直接访问数据库。

## 10. 本轮核对范围与未验证项

已核对：`main@e06183d` 的 `src-tauri/src/db/mod.rs` 迁移末尾与连接参数（HEAD v101）、`src-tauri/src/commands/backup.rs` 的 `BACKUP_TABLES` 数量（HEAD 168）；另核对 2026-11-26 工作区未提交 DB 修改（v102、172 条规则，未提交）、`src-tauri/src/project_hub/service.rs` 的删除级联、`apps/mobile/src/db/schema.ts` 与 `apps/mobile/src/db/database.ts` 的版本和迁移语义、`src-tauri/tauri.conf.json` 的应用标识。

未执行：Rust 迁移回放测试、备份/恢复测试、项目删除级联测试、移动端测试。未修改任何迁移源码、数据库文件或业务代码。若后续源码变化，必须重新核对本节日期、commit、最新版本和备份规则数量，不能沿用本基线。
