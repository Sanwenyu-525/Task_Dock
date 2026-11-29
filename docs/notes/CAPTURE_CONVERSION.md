# 收集箱转笔记（Capture Conversion）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented｜
> 验证证据：`test_executed`（`convert_capture_preserves_source_and_is_idempotent` 等）

## 1. 契约

```text
notes_convert_capture({ captureId }) -> { note: Note, duplicate: boolean }
```

- 输入：`captureId` 非空；不存在 → `NotFound`。
- 输出：完整 `Note`（含 revision）+ `duplicate`。
- 事务：单事务内查重、读取捕获、创建笔记、写来源；失败整体回滚。
- 原捕获：**不修改 status、不删除、不迁附件**。

## 2. 字段映射

| 捕获字段 | 笔记字段 | 规则 |
|---|---|---|
| `content` | `content` | 原文保留 |
| `url` | 追加正文 | 非空且正文未包含 → `\n\n<url>` |
| `note` | 追加正文 | 非空 → `\n\n备注：<note>` |
| `content` 首行 | `title` | 截取 ≤200 字符；为空则标题空串 |
| `id` | `source_capture_id` | 唯一索引；普通新建不写 |
| — | `pinned/favorite` | 默认 false |
| — | `task_id/workspace_id` | 默认 null |
| — | `revision` | 1 |

- 附件不进入笔记；不复制图片路径，不建笔记附件表。
- 不把 `kind` 写入笔记类型（笔记无类型字段）。
- 链接正文为空时，标题可能为空；编辑器 placeholder 兜底。

## 3. 幂等

```text
convert_capture_inner:
  find_by_source(capture_id)
    命中 → 返回已有 note, duplicate=true
  未命中 → 读捕获 → 组装正文 → validate → INSERT notes
    唯一索引冲突（并发）→ 回查 find_by_source
        命中 → duplicate=true
        未命中 → 原错误
```

- 同一 capture 最多一条笔记；删除笔记后唯一索引释放，再转可新建。
- 并发双击由唯一索引兜底，不重复创建。
- `duplicate=true` 不是失败；UI 提示「已存在对应笔记」并定位。

## 4. 前端流程

```text
CaptureInboxPanel 转笔记
  → useNotesStore.convertCapture(captureId)
  → invoke notes_convert_capture
  → set({ query:"", filter:"all" })   // 复位，保证新笔记列表可见
  → fetchList() 第一页
  → select(result.note.id)
  → Toast：已转为笔记 / 已存在对应笔记；「查看」
```

- 转换成功后切到「收集与暂存 → 笔记」子页；不自动删除捕获。
- 打开笔记后来源属性显示「来自收集箱」。
- 失败：保留捕获原状，Toast 显示真实错误，可重试（幂等保证不重复）。

## 5. 与「转任务/转暂存」的区别

| 动作 | 原捕获状态 | 目标数据 | 附件 | 幂等 |
|---|---|---|---|---|
| 转任务 | `converted` + `task_id` | tasks | 不迁移 | 是（converted 直接返回） |
| 转笔记 | 不变 | notes + `source_capture_id` | 不迁移 | 是（唯一索引） |
| 转暂存 | 不变 | shelf 独立条目 | 图片另存副本 | 否（重复生成） |

## 6. 删除与恢复边界

- 删除捕获：笔记保留，来源指针悬空；当前点击定位会提示失败，尚无独立「来源已删除」文案（待办）。
- 删除笔记：捕获保留在收集箱；可再次转笔记（唯一索引已释放）。
- 备份：notes 与 capture 分别备份；恢复顺序不保证来源存在，UI 必须容忍。
- 不做「转笔记后自动标记 handled」；是否已处理由用户决定。

## 7. 测试

| 编号 | 场景 | 期望 |
|---|---|---|
| NC-01 | 普通文本转笔记 | 标题/正文正确，来源写入 |
| NC-02 | 链接 + 备注 | URL/备注追加，原文不丢 |
| NC-03 | 重复转 | duplicate=true，同 note，无新行 |
| NC-04 | 并发转 | 唯一索引兜底，一条笔记 |
| NC-05 | 捕获不存在 | NotFound，不建笔记 |
| NC-06 | 正文超 200k | 校验失败，捕获不变 |
| NC-07 | 删除笔记后再转 | 新建成功 |
| NC-08 | 捕获删除后 | 笔记保留，来源 UI 容错 |
| NC-09 | 原捕获状态 | 转后仍 inbox/handled/converted 原值 |
| NC-10 | 附件 | 不迁移，捕获附件仍在 |
