# 笔记：分类与标签

> 文档状态：Proposed
> 文档类型：Feature / Data Model / API Contract
> 责任模块：Notes
> 维护角色：Notes Maintainer
> 最后更新：2026-12-02
> 最后源码核对：2026-12-02
> 核对基准：`b7b7fd0` + 当前未提交工作树
> 适用范围：Desktop（首期）
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`NotesPanel.tsx`、`NoteEditor.tsx`、`useNotesStore.ts`、`src-tauri/src/notes/store.rs`、`docs/notes/DATA_MODEL.md`、`NOTE_RELATIONSHIPS.md`
> 替代关系：无

## 1. 目标

笔记数量增长后，用户需要按主要用途分类，并通过多个标签跨分类检索。

分类与标签职责不同：
- 分类：一篇笔记的主要归属，单选。
- 标签：一篇笔记的多个主题标记，多选。
- 搜索：继续负责标题和正文全文检索。

不把分类做成无限层级文件夹，不把标签做成另一个分区系统。

## 2. 当前事实（2026-12-03 源码核对）

- `notes` 已有 nullable `category_id`（FK → `note_categories`，`ON DELETE SET NULL`）；
- `note_categories`、`note_tags` 已由 v121 建立，列表/详情已返回 `category_id` 与 `tags`；
- `notes_list` 已支持 `category_id` 与 `tag`（大小写不敏感精确匹配）过滤，总数来自后端 COUNT；
- 列表/详情标签由聚合子查询一次带出，没有逐条 IPC 的 N+1；
- 元数据写入（分类、标签、置顶/收藏、任务/工作现场关联）不递增正文 `revision`；
- 移动端仍只同步基础笔记字段；
- MCP 读取仍受 `notes.read` 和笔记所有权/授权约束；
- **全局标签重命名（跨笔记合并）本轮未实现**，UI 只支持单篇笔记内的标签增删与按标签筛选。

## 3. 数据模型（v121 实际 DDL）

### 3.1 分类表

```sql
CREATE TABLE note_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  color_token TEXT NOT NULL DEFAULT 'neutral',
  icon_key TEXT NOT NULL DEFAULT 'tag',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_note_categories_name
  ON note_categories(name COLLATE NOCASE);
```

`notes` 增加：
```sql
category_id TEXT REFERENCES note_categories(id) ON DELETE SET NULL
```

规则：
- 一篇笔记最多一个分类。
- `category_id IS NULL` 表示虚拟“未分类”。
- 不创建必须存在的“未分类”行。
- 删除分类时笔记归入未分类，不删除笔记。
- 分类无层级。
- 名称 1–40 字符（`MAX_CATEGORY_NAME = 40`），`COLLATE NOCASE` 全局唯一。
- `icon_key`、`color_token` 使用白名单，不接受任意 SVG 或 CSS。
- 分类排序使用 `sort_order`，重排由后端一次事务更新；前端乐观更新失败时恢复原本地顺序。

### 3.2 标签关系表

```sql
CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (note_id, tag)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag COLLATE NOCASE, note_id);
```

规则：
- 一篇笔记最多 20 个标签（`MAX_TAGS_PER_NOTE = 20`）。
- 单个标签 1–32 字符（`MAX_TAG_CHARS = 32`）。
- trim、拒绝控制字符；大小写不敏感去重，保留用户首次输入的大小写。
- 标签删除只删除关系，不删除笔记。
- 最近标签/标签浏览都由关系表聚合，不维护第二份可漂移的标签字典表。
- 全局标签重命名（目标已存在时合并关系）尚未实现；若后续实现必须在单事务内合并去重。

## 4. revision 语义

当前 `notes.revision` 服务于标题/正文的乐观并发。

建议：
- 分类变更不递增正文 revision。
- 标签增删/重命名不递增正文 revision。
- 分类/标签写入使用独立命令和事务。
- 元数据变更不伪装成正文编辑，不触发正文自动保存队列。
- 首期元数据变化不改变“最近编辑”排序；关系表记录自己的 created_at。

如果未来要支持跨端元数据并发，应新增独立 metadata revision，不复用正文 revision。

## 5. 实际 API（与草案的差异）

| 命令 | 用途 |
|---|---|
| `notes_categories` | 读取分类及计数 |
| `notes_category_create` | 新建分类 |
| `notes_category_update` | 名称 / 图标 / 颜色 |
| `notes_category_reorder` | 原子重排 |
| `notes_category_delete` | 删除分类，笔记变未分类 |
| `notes_set_category` | 设置/清除笔记分类 |
| `notes_tags` | 全量标签聚合（浏览/筛选/补全共用） |
| `notes_set_tags` | 覆盖单篇笔记标签 |
| `notes_tag_rename` | **未实现**（全局重命名待后续迭代） |

列表过滤扩展已经落地：
- `category_id?`
- `tag?`（`COLLATE NOCASE` 精确匹配）
- 原有 `query / pinned_only / favorite_only / task_id / workspace_id / limit / offset` 保持兼容。

返回类型：`NoteSummary` / `Note` 增加 `category_id`、`category_name`、`tags`。

## 6. UI 结构

沿用当前 NotesPanel 的“左侧列表 + 右侧编辑器”，不增加第三个固定栏。

左侧：
- 全部笔记；
- 最近编辑；
- 置顶；
- 收藏；
- 分类列表；
- 未分类；
- 标签入口/标签筛选。

右侧：
- 标题；
- 保存状态；
- 分类选择；
- 标签编辑；
- 正文编辑/预览；
- 现有任务、工作现场、来源捕获属性；
- 暂存资料关联区。

分类管理：
- 新建、重命名、选择图标/颜色、排序、删除。
- 删除前显示受影响笔记数量。
- 不允许删除分类时连带删除笔记。

标签交互：
- 输入后 Enter 创建/选择标签；
- 已有标签自动补全；
- Backspace 只在输入为空时移除最后一个 chip；
- 标签 chip 可移除；
- 首期标签筛选只支持单标签，避免隐式 AND/OR 组合。

## 7. 搜索与排序

- 全文搜索继续使用现有 notes 查询。
- 分类/标签作为附加 WHERE 条件。
- 默认排序保持置顶优先 + 最近编辑。
- 分类筛选、标签筛选、搜索可组合。
- 总数必须来自后端精确 COUNT，不用当前已加载条数冒充全量。
- 索引按实际查询计划验证，不为每个 UI 组合盲目增加索引。

## 8. 作用域与跨端

首期建议桌面端实现：
- 分类和标签保存在桌面 SQLite；
- 移动端同步协议不增加新字段；
- 移动端 patch 不应把桌面已有 category/tags 清空；
- 移动端暂不显示/编辑分类标签；
- 不通过 MCP 自动暴露标签、分类或用户私有元数据。

若未来需要跨设备显示，必须升级移动同步 DTO、冲突语义、备份恢复和双端测试，不能只在 JSON 中附加字段而不定义兼容版本。

## 9. Agent/MCP 权限

当前 MCP Notes 工具受 `notes.read`、`notes.write` 和 ownership/revision 保护。

首期：
- 不改变 MCP 工具 schema；
- 不把分类/标签当作额外权限；
- Agent 不因新增标签关系而获得用户笔记访问权；
- 如未来开放标签操作，需明确是随笔记写权限自动授权还是独立 scope。

## 10. 验收

- 分类 CRUD、重排、未分类语义正确。
- 删除分类不删除笔记。
- 一篇笔记最多一个分类。
- 标签多对多、去重、上限和重命名合并正确。
- category/tag filter 与全文搜索组合正确。
- 列表总数精确，分页稳定。
- 元数据操作不改变正文 revision。
- 自动保存、冲突恢复、MCP revision 不回归。
- 移动端 patch 不清空桌面 metadata。
- 备份恢复完整。
