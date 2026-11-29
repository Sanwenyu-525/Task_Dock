# 收集数据模型（Capture Data Model）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（除标注 future 的项）｜
> 验证证据：`test_executed`（Rust `quick_capture::store` 专项；前端 57 例基线，见验收矩阵）
>
> 本文记录**真实存在**的表与契约。任何「建议新增」都单独标注，不能当成已存在结构。

## 1. 数据表总览

| 表 | 迁移 | 作用 | 备份 |
|---|---|---|---|
| `quick_capture_items` | v17 | 已提交的捕获记录（五类型） | `BACKUP_TABLES`，class=core，全量 |
| `quick_capture_draft` | v17 | 单行草稿 `id='active'` | 同上 |
| `quick_capture_attachments` | v80 | 图片附件元数据（草稿/条目） | 同上；**文件不打包** |
| `notes` | v25 | 长期笔记（详见 [NOTES DATA_MODEL](../notes/DATA_MODEL.md)） | 同上 |

迁移由 `src-tauri/src/db/mod.rs::MIGRATIONS` 追加；捕获附件 DDL 常量在
`quick_capture/attachments.rs::MIGRATION_80`，不在 `db/mod.rs` 内复制。

## 2. `quick_capture_items`

```sql
CREATE TABLE quick_capture_items (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task','idea','text','todo','link')),
  content TEXT NOT NULL,
  url TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'inbox'
         CHECK (status IN ('inbox','handled','converted')),
  task_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_quick_capture_client ON quick_capture_items(client_id);
CREATE INDEX idx_quick_capture_status_created
  ON quick_capture_items(status, created_at);
CREATE INDEX idx_quick_capture_task ON quick_capture_items(task_id);
```

### 2.1 字段语义

| 字段 | 语义 | 约束/边界 |
|---|---|---|
| `id` | 后端生成 UUID | 主键；前端不可指定 |
| `client_id` | 前端每次「一次提交意图」生成并复用的幂等键 | 唯一索引；重复提交返回已有记录 |
| `kind` | 意图类型：`task` 建任务并解析时间/重复；`todo` 建任务但只取标题；`idea/text/link` 只进收集箱 | DB CHECK 五值；后端校验 |
| `content` | 正文；task/todo 首行作为标题、其余描述 | 非空；标题 ≤200，描述超长截断 1000；日志不回显 |
| `url` | 链接 URL（link 类型） | 可选；前端/后端校验 |
| `note` | 链接备注或补充说明 | 可选 |
| `status` | 处理状态，**不是投递状态** | `inbox` 待处理；`handled` 已处理；`converted` 已转任务 |
| `task_id` | task/todo 提交时同事务生成的任务 ID | 软引用，无外键；任务删除后历史保留悬空引用 |
| `source` | 来源标记；快速窗口提交为 `capture` | 可选，不参与权限 |
| `created_at/updated_at` | UTC RFC3339 | 列表按 `created_at DESC, id DESC` |

### 2.2 状态语义（当前真实）

| 值 | 进入方式 | 离开方式 | 说明 |
|---|---|---|---|
| `inbox` | 非 task/todo 提交（idea/text/link） | 转为任务 / 标记已处理 | 收集箱默认筛选；task/todo 提交时已在同一事务建任务并变 `converted`，不会停留在 `inbox` |
| `handled` | `quick_capture_mark_handled` | 不能再转任务（已是已处理）；删除 | 已处理不自动删除 |
| `converted` | `quick_capture_convert_to_task` 成功；或提交时 task/todo 自动建任务 | 删除 | `converted` 调 `mark_handled` 保持 `converted`，不降级 |

**重要**：`converted` 只表示「已生成任务」，不表示「已转笔记/已投暂存」。转笔记/转暂存不改
`status`，原始记录保留。详见 [CAPTURE_LIFECYCLE](CAPTURE_LIFECYCLE.md)。

### 2.3 幂等与事务

- `quick_capture_submit` 单事务：查重 → 插入条目 → 建任务（task/todo）→ 转移附件 → 删草稿 → 提交。
- 唯一索引冲突：回查 `client_id` 返回已有记录，`duplicate=true`；不重复建任务、不重复插附件。
- 任一步失败整体回滚；草稿与草稿附件保留，可重试。
- `id` 与 `client_id` 都是后端/前端生成的稳定标识，前端不得伪造已有 `client_id` 来覆盖记录。

## 3. `quick_capture_draft`

```sql
CREATE TABLE quick_capture_draft (
  id TEXT PRIMARY KEY NOT NULL CHECK (id = 'active'),
  kind TEXT NOT NULL CHECK (kind IN ('task','idea','text','todo','link')),
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

- 全局单行；`quick_capture_save_draft` 防抖 upsert；空白内容视为清空草稿。
- 只粘图未输入正文：数据库可无草稿行，但 `quick_capture_state` 会合成空正文草稿并带附件，
  保证再次唤起能恢复。
- 提交成功在同一事务删除；应用退出前捕获窗口有最多 300ms 的 flush 握手。
- 草稿不记录 URL/note；这些字段当前只属于已提交条目。

## 4. `quick_capture_attachments`

```sql
CREATE TABLE quick_capture_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('draft','item')),
  owner_id TEXT,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  mime TEXT NOT NULL,
  path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL,
  CHECK (
    (owner_kind = 'draft' AND owner_id IS NULL) OR
    (owner_kind = 'item' AND owner_id IS NOT NULL)
  )
);
CREATE INDEX idx_quick_capture_attachments_owner
  ON quick_capture_attachments(owner_kind, owner_id, position);
```

- `path`/`thumb_path` 只存相对路径（`images/<uuid>.png`、`thumbs/<uuid>.png`）；
  后端按 ID + 根目录拼接，前端不能传路径。
- 文件根目录：`<应用数据目录>/capture-attachments/{images,thumbs}`。
- 硬闸门：单条 ≤8 张；单张 ≤12 MiB；单边 ≤4096；总像素 ≤16,777,216；输入 PNG/JPEG/WebP，
  统一转 PNG。
- 附件不随任务/笔记转换迁移；单张「保存到暂存架」生成独立托管副本。
- 备份只导出元数据行，不打包图片文件；恢复后缺文件显示占位。见 ADR 0024（Proposed）。

## 5. 索引与查询边界

| 查询 | SQL 形状 | 边界 |
|---|---|---|
| 状态列表 | `WHERE status=? ORDER BY created_at DESC, id DESC LIMIT/OFFSET` | 默认 50，上限 200；`all` 不加状态条件 |
| 未处理计数 | `COUNT(*) WHERE status='inbox'` | 全表准确，不受分页影响 |
| 全部计数 | `COUNT(*)` | 全表准确；旧后端缺字段时前端显示 `—` |
| 搜索（已实现） | `content/url/note LIKE`，可选 `kind`；`% _ \` 字面量 | 见 [CAPTURE_SEARCH_AND_FILTER](CAPTURE_SEARCH_AND_FILTER.md) |
| 附件 | 按 `owner_kind/owner_id/position` | 整页一次批量查，避免 N+1 |

搜索/类型筛选若新增 SQL 条件，不新增迁移；只改查询与 IPC 参数。不得把 `LIKE` 拼接成
未转义的原串；`%`/`_`/`\` 按字面量处理。

## 6. 备份与恢复

- 三张捕获表均登记 `BACKUP_TABLES`（core，all）：快速备份也全量。
- 恢复顺序：`quick_capture_items` 依赖 tasks；`draft` 独立；`attachments` 依赖 items。
- 附件文件不进入 bundle；恢复后 `quick_capture_attachment_thumb/preview` 返回 `null` 时 UI
  显示「图片不存在」，不伪造。
- 不修改 `MANIFEST_VERSION`、不升级备份格式、不实施附件打包；ADR 0024 仍为 Proposed。

## 7. 兼容性

- v17 与 v80 是已发布迁移；不得修改已发布 SQL。
- 旧数据库无 `quick_capture_attachments`：读取时附件空数组，行为与升级前一致。
- `quick_capture_list` 新增可选 `query/kind` 参数属于向后兼容：旧调用不传即保持原行为；
  不改变返回数组结构。若需要总数，新增独立 `quick_capture_count`，不要篡改列表返回类型。
- 删除语义：条目删除不可恢复（无回收站）；附件文件在事务提交后删除，删不掉留给孤立回收。

## 8. 明确未实施 / 未来扩展

| 建议 | 状态 | 原因 |
|---|---|---|
| `delivered_note_id` / `delivered_shelf_id` 列 | 不实施 | 转笔记已由 `notes.source_capture_id` 唯一追踪；暂存可多次投递，单列不能表达多重关系；新增列需要迁移且收益不足 |
| 独立投递记录表 | future | 若要审计「一条捕获投递到多个目标」，应建关系表；当前不实施 |
| 全文索引 / FTS | future | 当前数据量与 `LIKE` 足够；不引入第二套搜索索引 |
| 批量操作事务命令 | future | 当前逐条命令；批量需要新的部分失败语义，先保持简单 |
| 附件入备份包 | Proposed ADR 0024 | 未确认前不实施 |
