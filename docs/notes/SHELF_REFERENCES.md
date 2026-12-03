# 笔记：关联文件暂存资料

> 文档状态：Proposed
> 文档类型：Feature / Data Model / API Contract
> 责任模块：Notes / Shelf
> 维护角色：Notes Maintainer（主）+ Shelf Maintainer
> 最后更新：2026-12-03
> 最后源码核对：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树
> 适用范围：Desktop
> 实现状态：partial（P1–P6 代码已落地；P7 运行态与集成验收未完成）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（定向自动化与静态检查；运行态未执行）
> 验收结论：NOT_ASSESSED（待 P7 真实运行态验收）
> 事实依据：`shelf_items.id`、`ShelfDetail`、`NoteEditor.tsx`、`notes` schema、`shelf_trash`
> 替代关系：无

## 1. 目标

笔记可以引用 Shelf 中的文件、图片、链接、文本或文件夹。

示例：
- “漫剧镜头设计”笔记关联多张参考图片；
- “Rust 学习记录”关联代码示例文件；
- “项目复盘”关联交付报告和暂存链接。

引用只建立关系，不复制内容和文件。

## 2. 数据模型（v121 实际 DDL）

```sql
CREATE TABLE note_shelf_links (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  shelf_item_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (note_id, shelf_item_id)
);

CREATE INDEX idx_note_shelf_links_shelf
  ON note_shelf_links(shelf_item_id);
```

关键设计：
- `note_id` 是强关系，删除笔记时删除关联。
- `shelf_item_id` 不设 FK，作为弱引用保留历史。
- 不保存 `original_path`、`managed_path`、磁盘路径或文件字节。
- 一个 shelf item 可以被多篇笔记引用。
- 同一笔记不能重复关联同一个 shelf item（复合主键）。
- 同一个 Shelf item 被移动分区或重定位后，ID 不变，引用继续有效。
- 显式顺序字段（草案的 `position`）未实现；引用按 `created_at` 展示。

## 3. 为什么是弱引用

Shelf 删除条目时会把条目行移入 `shelf_trash` 快照并从 `shelf_items` 删除。

如果 `note_shelf_links.shelf_item_id` 使用 `ON DELETE CASCADE`：
- 暂存条目进入回收站时，笔记引用会立刻消失；
- 用户撤销删除后，无法自然恢复原关系。

弱引用可以保留：
- Shelf 条目进入回收站：笔记显示“暂存资料暂不可用”；
- 撤销删除、原 ID 恢复：笔记引用重新解析；
- 回收站永久清理：笔记继续保留失效引用，可手动解除；
- 不会因为一个 Shelf item 被删除而删除笔记。

弱引用解析必须检查当前 `shelf_items` 是否存在。UUID ID 不应复用。

## 4. 实际 API

| 命令 | 用途 |
|---|---|
| `notes_shelf_links(note_id)` | 读取笔记引用及解析状态（存在性 + 安全显示名） |
| `notes_link_shelf(note_id, shelf_item_id)` | 添加引用，写入前验证两端存在 |
| `notes_unlink_shelf(note_id, shelf_item_id)` | 删除关系，即使目标 Shelf item 已失效也允许 |
| `notes_reorder_shelf_links` | **未实现**（显式排序待后续迭代） |

响应：
```ts
type NoteShelfLink = {
  shelf_item_id: string;
  exists: boolean;
  kind?: "file" | "folder" | "image" | "link" | "text";
  display_name?: string;
  group_name?: string | null;
  created_at: string;
};
```

不返回完整磁盘路径，UI 只显示 `display_name` 与分区名；`exists_state=missing` 时展示为失效引用。

## 5. UI

NoteEditor 增加“关联暂存资料”区域：
- 当前关联数量；
- “添加资料”按钮；
- 关联条目卡片；
- 按名称、类型和分区筛选；
- 移除关联；
- 按 ID 跳转 Shelf 并定位；
- 失效条目显示“暂存资料已删除/不可用”，保留“解除关联”。

选择器：
- 复用 Shelf 的搜索和类型过滤语义；
- 支持多选；
- `exists_state=missing` 的条目仍列出但禁用灰显并说明，不可作为有效引用选择；
- 文件夹可作为引用，但 UI 必须区分文件夹和文件；
- 不能把引用操作误显示为“上传附件”或“复制到笔记”。

## 6. 生命周期与删除

- 删除 Note：关系行级联删除。
- 删除 Shelf item：关系保留，UI 显示失效。
- Shelf item 恢复：相同 ID 重新解析。
- Shelf item 移动/重定位/更换分区：关系保持。
- Shelf 文件真实路径失效：沿用 Shelf `exists_state`，Note 引用显示“条目存在但原文件失效”与“条目本身已删除”两种状态。
- 手动解除关联不删除 Shelf item。
- 不提供从笔记一键删除真实文件的动作。

## 7. 跨端与 Agent

首期：
- 不同步 note_shelf_links 到移动端；
- 移动端笔记仍可编辑正文，但不显示本机 Shelf 引用；
- MCP 不自动返回 Shelf 引用和路径；
- Agent 不因读取笔记而获得 Shelf 文件访问权限；
- 若未来开放给 Agent，必须另行设计 `shelf.read` 授权、文件预览限制和审计。

## 8. 备份

- `note_shelf_links` 加入 `BACKUP_TABLES`。
- 恢复依赖顺序晚于 `notes` 和 `shelf_items`。
- `shelf_item_id` 是弱引用，目标缺失不应导致整个笔记恢复失败。
- 备份/恢复后逐条解析状态，不能把失效引用伪装成有效。
- 本表只备份 ID 和元数据，不备份文件字节。

## 9. 验收

- 一篇笔记可关联多个 Shelf item。
- 一个 Shelf item 可被多篇笔记引用。
- 同一对关系不能重复。
- 移动分区/重定位后引用仍有效。
- Shelf 软删除后显示失效，撤销后自动恢复。
- Shelf 永久清理后仍保留失效记录，用户可解除。
- 删除笔记只删关系，不删 Shelf item。
- 引用操作不复制文件、不修改 Shelf 分组。
- 失效状态可访问、可读屏，不只用灰色区分。
- 备份恢复后关系和失效状态正确。
