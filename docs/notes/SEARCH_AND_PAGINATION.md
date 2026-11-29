# 笔记搜索与分页（Search & Pagination）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（50/页 + notes_count + loadMore + locateItem）｜
> 验证证据：`useNotesStore.test.ts`（分页/搜索总数/越页定位）、`NotesPanel.test.tsx`（加载更多/总数）、
> `src-tauri/src/notes/store.rs` 测试（`notes_count` 断言，当前被外部编译错误阻断）

## 1. 当前真实实现

### 1.1 后端

- 接口：`notes_list({ query?, pinnedOnly?, favoriteOnly?, taskId?, limit?, offset? })`。
- 默认 `limit=50`，clamp 1..200；没有 `total`、没有 `has_more`、没有 `notes_count`。
- 搜索：`title LIKE` OR `content LIKE`，`%`/`_`/`\` 按字面量转义；无 FTS/分词。
- 排序：`pinned DESC, updated_at DESC, id DESC`，前端不可改。
- 摘要只返回 `substr(content,1,240)` 的 preview，不传全文。

### 1.2 前端

- `NOTES_PAGE_SIZE=50`（`LIST_LIMIT` 保留为兼容别名）；`load()` 取首屏 50 条并并行 `notes_count`。
- 搜索 250ms 防抖；`listSeq` 丢弃旧响应。
- 总数显示 `total`；count 失败时 `total=null`，界面显示已加载数量，不冒充总数。
- 筛选 `all/pinned/favorite`；切换筛选复位 `offset=0` 并 `fetchList()`。
- 全局搜索定位：清空 query/filter → `fetchList()` → `ensureNote(id)`；
  若目标不在首屏，写入独立 `locateItem` 并高亮，不插入 `items`。

## 2. 为什么要改 100

`LIST_LIMIT=100` 不是后端能力上限（后端最大 200），也不是「全部」。它带来三个问题：

1. 超过 100 条后，旧笔记在列表不可见，用户误以为丢失；
2. 搜索只在返回的前 100 条内——实际是后端按排序取前 100 条匹配，超过仍看不到；
3. 总数、hasMore 都没有，UI 无法解释「还有没有」。

**决策**：分页大小改为 50（与后端默认一致），用 `limit/offset` 增量加载；
新增只读 `notes_count` 返回真实总数。不得把 `limit` 简单调到 200 或 1000 冒充解决。

## 3. 接口（已实现）

```text
notes_count({ query?, pinnedOnly?, favoriteOnly?, taskId? }) -> u32
```

- 与 `notes_list` 共用同一 WHERE 构造，避免两套过滤逻辑漂移。
- 只读，不改变 `notes_list` 返回结构，不新增迁移。
- 计数与列表瞬时不一致（并发增删）允许 UI 标「约」，下一次刷新校正。

## 4. 分页契约

| 项 | 规则 |
|---|---|
| page size | 50（常量 `NOTES_PAGE_SIZE=50`） |
| 首屏 | `offset=0`，同时取 `notes_count` |
| 加载更多 | `offset=items.length`，仅 `!loading && !loadingMore && items.length < total` |
| hasMore | `items.length < total`；若 count 不可用，按「本页恰好 50 条」保守显示可加载更多，下一页为空后自动转 false |
| 搜索/筛选变化 | `offset=0`、清空 `items`、`listSeq++`；不保留旧页 |
| 排序 | 后端固定；前端不二次排序 |
| 并发 | 同一 `listSeq` 只接受最新响应；`loadMore` 也带 seq |
| 失败 | 保留已加载项；底部显示「加载更多失败 + 重试」；不把列表清空 |
| 空态 | 真空 / 搜索无结果 / 筛选无结果 分开 |

### 4.1 状态字段（已实现）

```text
items: NoteSummary[]
total: number | null       // null = 总数接口失败/未返回，不伪造 0
loading: boolean           // 首屏/刷新
loadingMore: boolean
hasMore: boolean
listError: string | null
loadMoreError: string | null
```

## 5. 搜索契约

| 项 | 规则 |
|---|---|
| 字段 | 标题、正文 |
| 延迟 | 250ms 防抖；未单独处理输入法组合事件（登记未验证） |
| 空词 | trim 后为空 = 不过滤，不发 `query` |
| 转义 | `%`/`_`/`\` 字面量 |
| 大小写 | SQLite LIKE 行为；不承诺中文分词/拼音 |
| 范围 | 全库匹配，不是当前页内过滤 |
| 与筛选组合 | query + pinned/favorite 同时生效 |
| 清除 | 清关键词、恢复 `all` 或保留筛选？清除只清关键词，保留当前筛选 |
| 空结果 | 「没有匹配的笔记」+ 清除搜索 + 新建 |
| 错误 | 保留关键词，显示错误 + 重试 |

## 6. 新建笔记与筛选/搜索的一致性

### 6.1 当前问题

`create()` 只在 `filter==='all' && query===''` 时把新笔记插入 `items`；其他情况只 `select`。
因此搜索「项目」或切到「收藏」时点新建，会出现「编辑器有笔记、列表里找不到」。现有测试甚至
断言新笔记不进入筛选结果——这是对当前行为的固化，不是产品正确性。

### 6.2 规则（已实现）

**采用：新建前复位列表条件。**

```text
create():
  1. 若 query 非空或 filter != all：
       set({ query: "", filter: "all", locateItem: null })；重新加载第一页
  2. notes_create({input:{}})
  3. 将新笔记插入 items 头部（同 ID 去重），total + 1
  4. select(note.id)
```

理由：新笔记必然不匹配旧搜索/筛选；复位后保证「编辑器打开的笔记一定在列表可见」。
当前未额外弹「已清除搜索/筛选」Toast，只静默复位（登记为文案待办）。

- 若用户希望保留筛选，可先复制搜索词再新建；UI 不静默保留。
- 不采用「无视筛选插入」：会违反筛选语义，且列表与计数矛盾。

## 7. 全局搜索定位越页（已实现）

**问题**：全局搜索命中第 51 条以后的笔记；`select` 能打开，但 `items` 第一页没有该条，
列表无高亮，用户以为没定位。

**实现**：
1. 清空 query/filter，`fetchList()` 第一页。
2. 若目标不在 `items`：`notes_get(id)` 取完整笔记，生成 `NoteSummary` 写入独立 `locateItem`，
   **不插入 `items`、不改变 total/hasMore**。
3. 面板把 `locateItem` 合并到列表渲染并滚动/高亮；切换筛选/刷新时清除。
4. 若后续 `loadMore` 返回同一 ID，正常按 ID 去重。

## 8. 性能边界

- 首屏 50 条摘要；摘要只含 240 字符 preview，不传全文。
- 搜索 `LIKE` 全表扫描；当前数据量可接受。记录 >1 万条再评估 FTS5，需 ADR。
- 不并行发多个搜索请求；250ms 防抖 + 代数丢弃。
- 深分页 offset 增大；50 条/页在当前规模可接受；未来改键集分页需接口变更。
- 计数与列表分两次 IPC；可并行发出，但 UI 不因 count 慢而阻塞列表。

## 9. 测试点

| 编号 | 场景 | 期望 |
|---|---|---|
| NP-01 | 首屏 50 条 + total | 正确显示总数 |
| NP-02 | loadMore | offset=items.length，追加不重复 |
| NP-03 | 搜索变化 | offset 复位，旧响应丢弃 |
| NP-04 | 收藏/置顶分页 | 过滤条件下分页正确 |
| NP-05 | count 失败 | total=null，不显示 0，不阻塞列表 |
| NP-06 | loadMore 失败 | 保留已加载，显示重试 |
| NP-07 | 搜索无结果 | 专用空态 |
| NP-08 | 新建于搜索/筛选 | 复位后列表含新笔记 |
| NP-09 | 定位越页 | 目标插入并高亮，ID 去重 |
| NP-10 | 删除后分页 | 剩余列表与总数校正 |
