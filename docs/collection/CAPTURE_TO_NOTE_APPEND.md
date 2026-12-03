# 快速收集：追加到已有笔记

> 文档状态：Proposed
> 文档类型：Feature / Data Contract / Transaction Design
> 责任模块：Collection / Notes
> 维护角色：Notes Maintainer（主）+ Capture Maintainer
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`notes.source_capture_id`、`notes_convert_capture`、`useNotesStore.convertCapture`、`NoteEditor` 自动保存/revision、`quick_capture_items`
> 替代关系：无

## 1. 目标

用户在快速收集里发现一条有价值的信息时，可以选择新建笔记（现有能力）或追加到已有笔记（新增能力）。

追加不能只是前端读出正文、拼接字符串，再调用普通 `notes_update`。这样会丢失来源关系，也容易覆盖正在编辑的正文。

## 2. 当前限制

- `notes.source_capture_id` 是单个字段，且有部分唯一索引。
- 当前 `notes_convert_capture` 为一条捕获新建一篇笔记，重复调用返回同一笔记。
- 当前 `NoteEditor` 的正文自动保存使用 revision CAS。
- Capture 转笔记不会改变原捕获状态，不删除原记录。
- 捕获附件不会自动迁移到笔记。

单字段 `source_capture_id` 无法表达“一篇笔记追加多条捕获”。

## 3. 来源关系表（v121 实际 DDL）

```sql
CREATE TABLE note_capture_sources (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  capture_id TEXT NOT NULL,
  relation_kind TEXT NOT NULL
    CHECK (relation_kind IN ('converted_from', 'appended')),
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (note_id, capture_id)
);

CREATE UNIQUE INDEX idx_note_capture_sources_position
  ON note_capture_sources(note_id, position);
CREATE INDEX idx_note_capture_sources_capture
  ON note_capture_sources(capture_id);
```

设计：
- `note_id` 是强关系，删除笔记时删除来源关系。
- `capture_id` 是弱关系，不建立 FK；捕获被硬删除后仍保留来源历史，UI 显示“来源已删除”。
- 同一捕获可以追加到多篇笔记。
- 同一捕获不能重复追加到同一篇笔记，复合主键保证幂等。
- `relation_kind` 只有两个值：`converted_from`（由捕获转换创建）与 **`appended`**（追加来源）。草案里的 `appended_from` 是错误写法，已被实际 DDL 取代。
- `(note_id, position)` 唯一索引保证同一笔记内的来源位置不重复。
- 现有 `source_capture_id` 保留为兼容字段，继续服务旧 UI/旧调用方；新建转换时同时写入 `note_capture_sources`。
- 迁移时从现有 `notes.source_capture_id` 回填 `converted_from` 关系。
- 不把 `source_capture_id` 改成 JSON 数组。

## 4. 追加 API（实际签名）

```ts
notes_append_captures({
  id: string,                    // 目标笔记 id
  captureIds: string[],
  expectedRevision?: number,     // 有新增内容时必填；纯重复调用可省略
}) -> AppendCapturesResult
```

返回：
```ts
type AppendCapturesResult = {
  note: Note;
  appended: number;
  skipped: number;
};
```

约束：
- `captureIds` 先去重，最多 20 条（`MAX_APPEND_CAPTURES`）。
- **实际有新增内容时 `expectedRevision` 必须提供**，缺失返回 Validation；纯重复（无新增）保持幂等。
- 目标笔记必须存在。
- 全部捕获必须存在；若有缺失，整批拒绝并返回可识别错误。
- 同一来源关系（含历史 `source_capture_id`）已存在时视为 skipped，不重复追加正文。
- 仅对新来源生成正文块。
- 追加后的正文长度不得超过 `MAX_CONTENT=200_000`。
- 全部正文拼接、revision 更新、关系写入在一个事务内完成。
- 任何校验失败或 revision 冲突，整批不写入。

## 5. 事务流程

```text
BEGIN
  → 读取目标 Note
  → 检查 expectedRevision
  → 读取全部 Capture
  → 读取 note_capture_sources 已有关系
  → 去除 duplicate 来源
  → 生成确定顺序的 Markdown block
  → 检查 MAX_CONTENT
  → UPDATE notes
       SET content = newContent,
           revision = revision + 1,
           updated_at = now
       WHERE id = noteId AND revision = expectedRevision
  → INSERT note_capture_sources (relation_kind = 'appended')
COMMIT
```

正文与关系表不会一边成功一边失败。`UPDATE` 影响行数为 0 时返回 Conflict。不得在事务外先写来源关系。

## 6. Markdown 追加格式

建议每条捕获追加一个可读块：

```md
---

### 收集记录 · 2026-12-02 14:35

**类型：** 想法

这里是捕获正文，保留换行和 Markdown 原文。

**来源链接：** https://example.com
```

规则：
- 标题不自动改写。
- 正文不做 AI 总结，不自动改写用户原文。
- link 类型保留 URL。
- note/备注字段按固定格式保留。
- 附件不嵌入正文；追加块可提示“原捕获含 N 个附件，附件仍保留在收集箱”。
- 时间使用捕获记录的 created_at，按用户本地时区显示。
- 多条捕获按 `created_at ASC, id ASC` 追加，保证稳定顺序。

## 7. UI 流程

入口：
- Capture 单条详情：“追加到笔记…”；
- Capture 批量工具栏：“追加到已有笔记…”；
- Focus Mode：“追加到笔记”。

选择目标：
- 搜索笔记标题/摘要；
- 默认最近编辑排序；
- 展示目标笔记标题、最近更新时间、当前正文长度；
- 不自动创建新笔记。

追加预览：
- 显示目标笔记；
- 显示将追加的捕获条数、类型和摘要；
- 显示附件保留说明；
- 显示预计字符数和正文剩余空间；
- 允许取消；
- 确认后执行一次后端事务。

## 8. 与自动保存的并发协调

如果目标笔记当前正在 NoteEditor 中编辑：
1. 先调用 `flushSave()`；
2. 若保存失败或存在 revision conflict，禁止追加；
3. 读取最新 active revision；
4. 调用 `notes_append_captures(expectedRevision)`；
5. 成功后重新读取 Note，更新 active/draft/summary；
6. 清理或更新本地草稿缓存，不能让旧草稿稍后覆盖追加结果；
7. 若追加期间另一个窗口修改了笔记，后端返回 Conflict，保留用户草稿并要求重新加载/合并。

不得绕过 `useNotesStore` 的串行保存队列直接修改 active draft。

## 9. Capture 状态

追加到笔记不改变 Capture 的 `status`。追加成功不等于标记已处理。首期不提供“追加后自动标记已处理”，保持动作正交。

## 10. 备份与失效来源

- `note_capture_sources` 加入 `BACKUP_TABLES`。
- `note_id` 依赖 `notes` 恢复。
- `capture_id` 无 FK，恢复顺序仍建议晚于 `quick_capture_items`。
- 捕获被硬删除后，笔记和来源关系保留；详情显示“来源记录已删除”。
- 不把捕获附件文件打包进笔记。

## 11. 验收

- 新来源追加一次，正文与关系均成功。
- 同一来源重试不重复正文。
- 多条来源按稳定顺序追加。
- 任一来源缺失时整批无写入。
- revision 不匹配时正文和关系都不写入。
- 正文超限时整批无写入。
- 事务中途失败后无半成品。
- 追加后 Capture 状态不变。
- 捕获删除后来源显示失效，不导致笔记读取失败。
- 旧 `notes_convert_capture` 仍保持唯一转换幂等。
- 当前编辑器有未保存草稿时，不会被追加结果静默覆盖。
