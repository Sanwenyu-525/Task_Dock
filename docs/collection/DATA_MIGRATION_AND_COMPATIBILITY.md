# 收集与暂存 V2：数据库迁移、备份与兼容性

> 文档状态：Proposed
> 文档类型：Data Contract / Migration / Compatibility
> 责任模块：Collection / Shelf / Notes / Backup
> 维护角色：Architecture Governance（协调）+ 各领域维护者
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Shared
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`src-tauri/src/db/migrations.rs`、`notes/schema.rs`、`commands/backup/schema.rs`、`mobile_sync/sync.rs`、`docs/architecture/DATABASE_ARCHITECTURE.md`
> 替代关系：无

## 1. 原则

- 只追加迁移，不修改已发布迁移历史。
- 新增表/列必须登记备份策略。
- 备份依赖顺序必须与外键和逻辑弱引用关系一致。
- 不因增加笔记 metadata 自动修改移动端协议。
- 不把弱引用强行改成 FK。
- 不把诊断 trace ID 当作业务幂等键。
- 迁移编号必须在实施时读取当前 migration tail 后确定；本方案不预占版本号。
- 当前工作树 dirty，实施前必须检查迁移文件和 backup schema 的最新 diff，不能按旧 HEAD 直接追加。

## 2. 实际数据库变化（v121 + v123）

> 以 `src-tauri/src/db/migrations.rs` 的实际 DDL 为准；本节此前写的「唯一名称索引」「shelf_item_id NOT NULL」等草案已被实现取代。

| 对象 | 实际变化 | 目的 | 版本 |
|---|---|---|---|
| `shelf_groups` | 增加 `icon_key TEXT NOT NULL DEFAULT 'folder'`、`color_token TEXT NOT NULL DEFAULT 'neutral'`；新增**非唯一**索引 `idx_shelf_groups_name(name COLLATE NOCASE)` | 分区外观；名称唯一性由应用层事务校验，历史重名库不被唯一索引阻断启动 | v121 |
| `notes` | 增加 nullable `category_id`，FK → `note_categories(id) ON DELETE SET NULL`；部分索引 `idx_notes_category(category_id, updated_at DESC) WHERE category_id IS NOT NULL` | 一篇笔记一个分类 | v121 |
| `note_categories` | `id` PK、`name TEXT COLLATE NOCASE`、`color_token`、`icon_key`、`sort_order`、`created_at`；唯一索引 `idx_note_categories_name(name COLLATE NOCASE)` | 分类元数据 | v121 |
| `note_tags` | `note_id` FK → notes `ON DELETE CASCADE`、`tag TEXT COLLATE NOCASE`、`created_at`，PK `(note_id, tag)`；索引 `(tag COLLATE NOCASE, note_id)` | 多对多标签 | v121 |
| `note_capture_sources` | `note_id` FK → notes CASCADE、`capture_id TEXT NOT NULL`（**无 FK**，弱引用）、`relation_kind CHECK IN ('converted_from','appended')`、`position INTEGER NOT NULL DEFAULT 0 CHECK(position>=0)`、`created_at`，PK `(note_id, capture_id)`；唯一索引 `(note_id, position)`；索引 `capture_id` | 一篇笔记多个捕获来源 | v121 |
| `note_shelf_links` | `note_id` FK → notes CASCADE、`shelf_item_id TEXT NOT NULL`（**无 FK**，弱引用）、`created_at`、`updated_at`，PK `(note_id, shelf_item_id)`；索引 `shelf_item_id` | 笔记引用暂存条目 | v121 |
| `capture_shelf_deliveries` | `capture_id` FK → quick_capture_items CASCADE、`group_id` FK → shelf_groups CASCADE、`shelf_item_id` **nullable** FK → shelf_items `ON DELETE SET NULL`、`created_at`、`updated_at`、`delivery_count INTEGER NOT NULL DEFAULT 1 CHECK(delivery_count>=1)`，PK `(capture_id, group_id)`；索引 `(group_id, updated_at DESC)` | Capture → Shelf 投递幂等映射与投递次数 | v121 |
| `quick_capture_items` | 增加 nullable `ingest_seq INTEGER`；回填 `ingest_seq = rowid`；唯一索引 `idx_quick_capture_ingest_seq(ingest_seq)`；新表 `capture_ingest_counter(id=1, next_seq>=1)`；AFTER INSERT 触发器 `trg_quick_capture_ingest_seq` | 专注会话使用不可复用的入库序号 | v123 |

`relation_kind` 只有两个合法值：`converted_from`（从捕获转为新笔记）与 `appended`（追加到已有笔记），由 CHECK 约束保证。

专注处理会话的游标仍属于 UI 会话态；v123 只把「会话上界」落到不可复用的 `ingest_seq`，不新增会话表。

批量归组、分区级投递首期不增加新的分区实体表。

## 3. 建议关系

### 3.1 `note_categories`

先创建分类表，再给 `notes.category_id` 增加 nullable FK，删除分类 `ON DELETE SET NULL`。分类删除不得级联删除 notes。

### 3.2 `note_tags`

`note_id` FK → notes，`ON DELETE CASCADE`。标签名采用 trim 后的规范化字符串，数据库按 `COLLATE NOCASE` 去重。

### 3.3 `note_capture_sources`

- `note_id` FK → notes，`ON DELETE CASCADE`；
- `capture_id` 不设 FK；
- `relation_kind` 受 CHECK 约束；
- 复合主键 `(note_id, capture_id)`；
- 从现有 `notes.source_capture_id` 回填 `converted_from`；
- 新的转换创建和追加操作都写该关系表；
- 现有 `source_capture_id` 暂时保留，作为兼容字段。

### 3.4 `note_shelf_links`

- `note_id` FK → notes，`ON DELETE CASCADE`；
- `shelf_item_id` 不设 FK；
- 复合主键 `(note_id, shelf_item_id)`；
- 允许 Shelf 条目软删除/恢复时引用状态发生变化。

### 3.5 `capture_shelf_deliveries`

实际实现（与草案的差异已标注）：

```sql
CREATE TABLE capture_shelf_deliveries (
  capture_id TEXT NOT NULL REFERENCES quick_capture_items(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES shelf_groups(id) ON DELETE CASCADE,
  shelf_item_id TEXT REFERENCES shelf_items(id) ON DELETE SET NULL, -- 可空：目标被删后保留投递历史
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivery_count INTEGER NOT NULL DEFAULT 1 CHECK (delivery_count >= 1),
  PRIMARY KEY (capture_id, group_id)
);
```

`delivery_count` 记录同一捕获重复投递到同一分区的次数（幂等但不丢操作次数）。
`ON DELETE SET NULL` 与可空 `shelf_item_id` 取代了草案的 `NOT NULL`：暂存条目被永久清理后，
投递记录保留为历史，再次投递时重新创建条目并更新映射。

### 3.6 `quick_capture_items.ingest_seq`（v123）

- `rowid` 会在删除当前最大 rowid 行后被复用，不能作为专注会话的固定上界；
- 历史行按 `rowid` 回填，`capture_ingest_counter.next_seq = MAX(ingest_seq)+1`；
- 计数器只增不减，删除记录不导致序号复用；
- `trg_quick_capture_ingest_seq` 是 AFTER INSERT 触发器：在插入语句所在事务内把 `ingest_seq`
  设为 `next_seq` 并自增计数器，覆盖快速捕获提交、笔记转换夹具、移动端同步等全部写入路径；
- `ingest_seq` 唯一索引保证同一序号不会出现两次；
- 唯一已知前置条件：恢复备份时不得直接复用旧 `ingest_seq` 值批量 INSERT（由恢复流程重建行，
  触发器会分配新序号；恢复测试必须覆盖）。

## 4. 备份顺序

实施时在 `src-tauri/src/commands/backup/schema.rs::BACKUP_TABLES` 检查现有顺序后追加/调整依赖。

建议逻辑顺序：
1. `note_categories`：先于 notes。
2. `notes`：现有规则依赖 tasks/workspace_snapshots，并增加 note_categories。
3. `note_tags`：晚于 notes。
4. `note_capture_sources`：晚于 notes；逻辑上也晚于 quick_capture_items，但 capture_id 为弱引用。
5. `note_shelf_links`：晚于 notes 和 shelf_items。
6. `capture_shelf_deliveries`：晚于 quick_capture_items 和 shelf_items。
7. `shelf_groups` 现有备份规则继续覆盖新增列，不额外新增表规则。

恢复时弱引用目标缺失不阻断主数据恢复；Note 与关系表按依赖顺序恢复；附件文件继续遵循现有“元数据入备份、附件文件不入 bundle”的边界。

## 5. Manifest 版本

新增扩展表是否需要提升 manifest version，必须根据当前 backup bundle schema compatibility 机制判断。

- 若扩展表机制允许旧 bundle 缺少该 section 并在恢复时跳过，优先沿用；
- 若字段/结构变化影响旧客户端解析，则必须提升版本并实现兼容；
- 以 backup 相关测试和恢复代码为依据，不凭记忆判断。

## 6. 移动端兼容

当前 `mobile_sync/sync.rs` 的笔记映射主要包括 title/body/pinned/favorited 和 revision/同步序列；task_id、workspace_id、source_capture_id 不完整下发/回写。

首期：
- 不将 category_id、tags、note_shelf_links、note_capture_sources 加入移动端 payload；
- 手机端 patch 不应把桌面本地 metadata 清空；
- 手机端创建笔记时 category_id 为 NULL；
- 手机端不会显示本机 Shelf 引用；
- 双端同步回归测试必须证明旧字段更新不会清空新增列/关系表。

未来跨端支持必须另立协议设计：payload version、metadata conflict resolution、删除/重命名同步、标签规范、弱引用失效 UI 和双端测试。

## 7. MCP 兼容

当前 MCP Notes 工具有独立的 notes.read / notes.write / ownership/revision 控制。

首期不扩展：
- Agent 不因读取 Note 获得 Shelf item 路径；
- Agent 不自动读取 note_shelf_links；
- Agent 不自动操作 note_categories/note_tags；
- 不新增捕获 MCP 工具；
- 不通过关系表绕过用户笔记授权。

若未来增加 MCP 工具，必须定义新的权限 scope、数据脱敏、审计和 CAS 行为。

## 8. 数据迁移前检查

- 查询 `shelf_groups` 是否存在重名（按目标 collation）。
- 查询 `shelf_items` 中 folder 条目的 group_id 分布。
- 查询 `notes.source_capture_id` 唯一索引和现有数据。
- 备份当前 DB，使用隔离测试数据库执行迁移。
- 迁移必须可重复启动且不重复插入 backfill。
- 新增表和索引必须有 schema migration tests。
- 备份和恢复必须测试旧 bundle（缺少新 section）与新 bundle（包含新 section）。

## 9. 回滚

- 迁移采用追加式 schema，应用回滚不自动 DROP 用户数据表。
- 代码回滚必须兼容新增列/表仍存在。
- 不提供自动“降级删除分类、标签、来源关系”的脚本。
- 不允许在失败时恢复用户真实数据库到旧快照覆盖新数据。

## 10. 验收

- migration tests 通过；
- 新旧备份 bundle 恢复兼容；
- 新关系表顺序正确；
- Shelf item 软删除/恢复后 note_shelf_links 状态正确；
- Capture 硬删除后 note_capture_sources 仍能显示失效来源；
- 移动端 patch 不清空 category/tags；
- MCP 权限边界未扩大；
- 所有新表在 BACKUP_TABLES 登记；
- `DATABASE_ARCHITECTURE.md` 与各专题数据模型同步。
