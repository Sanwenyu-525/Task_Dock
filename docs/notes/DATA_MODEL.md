# 笔记数据模型（Notes Data Model）

> 文档生命周期：Proposed（2026-11-29）｜实现状态：implemented（标注 future 的除外）｜
> 验证证据：`test_executed`（Rust notes schema/store；前端 store 测试）

## 1. `notes` 表（迁移 v25）

定义常量：`src-tauri/src/notes/schema.rs::NOTES_SCHEMA`；注册于 `db/mod.rs` 的
`NOTES_SCHEMA` 版本 25。

```sql
CREATE TABLE notes (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES workspace_snapshots(id) ON DELETE SET NULL,
  source_capture_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_notes_pinned_updated ON notes(pinned DESC, updated_at DESC);
CREATE INDEX idx_notes_task ON notes(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX idx_notes_workspace ON notes(workspace_id) WHERE workspace_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notes_source_capture ON notes(source_capture_id)
  WHERE source_capture_id IS NOT NULL;
```

### 1.1 字段

| 字段 | 语义 | 边界 |
|---|---|---|
| `id` | UUID 主键 | 后端生成 |
| `title` | 标题，允许空串 | ≤200 字符；超出校验失败 |
| `content` | 正文，纯文本 Markdown 源码 | ≤200,000 字符；超出校验失败 |
| `pinned` | 置顶 | 0/1；排序优先 |
| `favorite` | 收藏 | 0/1；筛选 |
| `task_id` | 弱关联任务 | 无索引条件；任务删除 SET NULL |
| `workspace_id` | 弱关联**工作现场快照** | 指向 `workspace_snapshots`，不是项目 ID；删除 SET NULL |
| `source_capture_id` | 来源捕获 | 部分唯一；无外键；捕获删除后保留历史值 |
| `revision` | 乐观并发放本 | 成功更新 +1；不变内容不 +1 |
| `created_at/updated_at` | UTC RFC3339 | 列表按 updated_at 倒序 |

### 1.2 真实约束

- **没有** `project_id`、`tags`、`category`、`folder_id`、`attachment`、`note_links`。
- `workspace_id` 不是 `project_id`；`workspace_snapshots` 是某次现场快照。
- 标题可为空：新建 `notes_create({input:{}})` 写空标题/空正文，编辑器用 placeholder 提示。
- 删除是硬删除；无 `deleted_at`、无回收站。
- 来源捕获唯一索引是「转笔记幂等」的唯一数据库保证；并发冲突时后端回查返回已有笔记。

## 2. 列表与搜索查询

### 2.1 列表

```sql
SELECT id, title,
       substr(content, 1, 240) AS preview,
       pinned, favorite, task_id, workspace_id, source_capture_id,
       revision, created_at, updated_at,
       length(content) AS content_chars
FROM notes
WHERE (?query IS NULL OR title LIKE ?pattern ESCAPE '\' OR content LIKE ?pattern ESCAPE '\')
  AND (?pinned_only = 0 OR pinned = 1)
  AND (?favorite_only = 0 OR favorite = 1)
  AND (?task_id IS NULL OR task_id = ?task_id)
ORDER BY pinned DESC, updated_at DESC, id DESC
LIMIT ?limit OFFSET ?offset;
```

IPC 真实参数（`commands/notes.rs`）：`query?`、`pinnedOnly?`、`favoriteOnly?`、
`taskId?`、`limit?`、`offset?`。前端 `filter` 到 IPC 的映射：
`all → 都不传`，`pinned → pinnedOnly=true`，`favorite → favoriteOnly=true`。

- 默认 limit 50，clamp 1..200。
- `excerpt` 由 preview（前 240 字符）压平空白、截 120 字符；列表不传完整正文。
- 搜索用 `LIKE`，`%`/`_`/`\` 转义；大小写行为由 SQLite `LIKE` 决定（ASCII 不区分，
  非 ASCII 按字节）；当前不承诺中文分词。
- 排序不接受前端自定义；换排序需后端新参数与索引评估。

### 2.2 总数（目标）

当前没有总数接口；`items.length` 只是已加载窗口。目标新增只读：

```text
notes_count({ query, filter }) -> u32
```

与 `notes_list` 使用同一 WHERE 子句，单独 `COUNT(*)`；不改变列表返回结构。若并发增删导致
count 与列表瞬时不一致，UI 允许「约」并随下一次刷新校正，不伪造精确。

## 3. 索引与性能

| 索引 | 用途 |
|---|---|
| `idx_notes_pinned_updated` | 默认排序/分页 |
| `idx_notes_updated` | 最近更新查询 |
| `idx_notes_task` | 任务关联查询 |
| `idx_notes_workspace` | 现场关联查询 |
| `idx_notes_source_capture` | 转笔记幂等 |

- `LIKE '%x%'` 无法走普通索引；当前数据量可接受。记录超过约 1 万条再评估 FTS5/trigram，
  需单独 ADR，不在本轮新增。
- 列表只取 preview，不取全文；打开详情才 `notes_get`。
- 深分页 offset 随页增大；本轮分页 50，可接受。未来改键集分页需接口变更。

## 4. 备份与恢复

- 备份规则：`notes` 序号 340，class `core/all`，`extended=true`，
  依赖 `tasks`、`workspace_snapshots`。
- 导出完整 `notes` 表（含正文）；恢复按 manifest 顺序，先 tasks/workspace_snapshots。
- 恢复冲突：notes 以备份 ID 为准写入；既有同 ID 行如何处理由备份规则决定，不在此自定义。
- 本轮不修改 `MANIFEST_VERSION`、不新增备份字段、不改变恢复流程。

## 5. 兼容性

- v25 已发布；不得修改已发布迁移。
- 新增 `notes_count` 是只读接口，向后兼容；不改 `notes_list` 返回结构。
- 新增字段（标签/项目/附件）必须先迁移并更新本文件；本轮不实施。
- 删除 `task_id`/`workspace_id` 目标只置 NULL，历史笔记不级联删除。
- 来源捕获删除不影响笔记；当前点击来源只会提示定位失败，尚无独立「来源已删除」文案（待办）。

## 6. 明确未实施

| 结构 | 状态 | 说明 |
|---|---|---|
| `note_tags` / `tags` | future | 需要迁移、筛选、MCP 字段 |
| `project_id` | future，需先定义项目实体 | 不能拿 `workspace_id` 冒充 |
| `note_attachments` | future | 需要文件生命周期/备份 |
| `note_links` | future | 双向链接/图谱 |
| `deleted_at` | future | 回收站需清理策略 |
| FTS5 虚表 | future | 性能不足时再评估 |
