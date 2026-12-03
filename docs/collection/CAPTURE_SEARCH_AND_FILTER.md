# 捕获搜索与筛选（Capture Search & Filter）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（收集箱类型筛选与搜索均走后端）｜
> 验证证据：`src/store/useCaptureStore.test.ts`（类型/搜索参数、请求代数）、
> `src/components/inbox/CaptureInboxPanel.test.tsx`（搜索空态、后端类型筛选）、
> `src-tauri/src/quick_capture/store.rs::list_filters_and_limits`（LIKE 字面量与组合过滤）

## 1. 当前真实能力（已实现）

### 1.1 收集箱

| 能力 | 现状 | 代码位置 |
|---|---|---|
| 状态筛选 | `filter='inbox'|'all'`；`inbox` 只查 `status='inbox'` | `useCaptureStore.setFilter` → `quick_capture_list` |
| 类型筛选 | `kindFilter='all'|'task'|'todo'|'idea'|'text'|'link'`，**传给后端 SQL**；选中具体类型时其他类型计数显示 `—` | `useCaptureStore.load` → `quick_capture_list(kind)` |
| 分页 | 展示 `limit=50`；请求多取 1 条（51）探测是否有下一页；`offset=已加载条数` | `useCaptureStore.load/loadMore` |
| 计数 | `inbox_count`/`total_count` 全表；类型计数为当前已加载统计 | `quick_capture_state` + 面板 |
| 搜索 | 后端 `content/url/note LIKE`，250ms 防抖，`% _ \` 按字面量 | `useCaptureStore.setQuery` → `quick_capture_list(query)` |
| 请求代数 | `loadSeq` 丢弃旧响应；`loadMore` 只在同代有效 | `useCaptureStore` |

结论：类型筛选和搜索都是全库过滤，不再依赖「当前页是否恰好有该类型」。

### 1.2 全局搜索（已实现，独立于收集箱）

- `global_search(query, categories?)` 支持 `capture` 分类；每类默认 6、上限 20，多取 1 判 `has_more`。
- capture 搜索字段：`content`、`url`、`note`、`kind`；排序：`status='inbox'` 优先，
  再 `created_at DESC, id DESC`。
- 结果 subtitle：状态中文（未处理/已处理/已转任务）+ 链接标记；snippet 取正文。
- 定位：`pendingLocate(category='capture')` → `CollectionPanel` 切到 inbox → 清筛选为 all →
  `load()` → `quickCaptureGet(id)` 补齐越页条目 → `locateElement` 滚动/闪烁。
- 边界：若目标记录不在第一页（50 条），`ensureItem(id)` 用 `quick_capture_get` 取单条，
  作为 `locateItem` 独立字段渲染，不插入 `items`、不改变分页 offset 与计数。

## 2. 收集箱搜索（已实现）

### 2.1 接口

`quick_capture_list` 增加两个可选参数（向后兼容，不改返回类型）：

| 参数 | 类型 | 语义 |
|---|---|---|
| `kind` | `String?` | `task/todo/idea/text/link`；null/缺省 = 全部 |
| `query` | `String?` | trim 后空 = 不过滤；≤200 字符；按字面量 LIKE |

状态仍由既有 `status` 参数控制；`status=all` 不加状态条件。

### 2.2 SQL

```sql
WHERE (?status IS NULL OR status = ?status)
  AND (?kind IS NULL OR kind = ?kind)
  AND (?q IS NULL OR (
       content LIKE ?q ESCAPE '\' OR
       url     LIKE ?q ESCAPE '\' OR
       note    LIKE ?q ESCAPE '\'
  ))
ORDER BY created_at DESC, id DESC
LIMIT ?limit OFFSET ?offset
```

- `%`/`_`/`\` 转义为字面量；不接受空串生成 `LIKE '%%'`。
- 不做 FTS；当前数据量下 `LIKE` 足够，且避免第二套索引。
- 上限 200 字符：超过直接返回 `Validation`，不静默截断（`quick_capture/store.rs`）。
- 返回数组仍为 `CaptureItem[]`；**不提供搜索结果总数**。面板显示「已加载 N 条」，
  不写「共 N 条」。全仓没有 `quick_capture_count`；它不是现有接口，也不是本轮目标，
  不新增该命令。

### 2.3 前端

- Store 增加 `query`、`kindFilter`，复用既有 `loadSeq`；每次筛选/关键词变化 `offset=0`、清 `locateItem`。
- 250ms 防抖；`Escape` 清空搜索词（保留当前类型筛选）。
- 清除搜索：`query=''` 后重新加载第一页；类型筛选保持不变，由「查看全部类型」单独复位。
- 类型计数：选中具体类型时其他类型显示 `—`（不做跨类型全库计数，避免伪造）。
- 搜索空态：`items.length=0 && query.trim()!=='' && !loading && !error`，提供「清除搜索」。
- 错误：保留关键词，显示后端错误 + 重试；重试沿用当前 `query/kind/status`。

### 2.4 分页

- 搜索/筛选变化必须 `offset=0`，清空旧列表；旧请求由 `loadSeq` 丢弃。
- `loadMore` 只有在 `hasMore && !loadingMore && !loading` 时可点。
- 首屏/续页请求 `CAPTURE_PAGE_SIZE + 1 = 51` 条，展示前 50 条；`hasMore = page.length > 50`。
  不靠「本页刚好 50 条」猜，也不把探测用的第 51 条放进列表或 offset。
- 搜索不提供总数时，UI 显示「已加载 N 条」，不得写「共 N 条」。

## 3. 实现对照

| 项 | 实现 |
|---|---|
| 搜索字段 | content/url/note |
| 类型筛选位置 | 后端 SQL（`kind = ?`） |
| 计数口径 | 全库 status 计数 + 已加载类型计数；选中类型时其他类型显示 `—` |
| 请求取消 | `loadSeq` 覆盖首屏/续拉，不新增第二套 |
| 全局搜索定位越页 | `quick_capture_get` 补 `locateItem`，不伪造列表条数 |

## 4. 定位边界与修复（已实现）

**问题**：全局搜索命中一条第 51 条以后的捕获；`CaptureInboxPanel` 只 `load()` 第一页，
`locateElement` 找不到 DOM，用户看到列表但目标不可见。

**实现**：
1. 定位意图到达时清空 `filter` 为 all、清空 `query/kindFilter`，调用 `resetFiltersAndLoad()`。
2. 若目标 ID 不在返回列表：`useCaptureStore.ensureItem(id)` → `quick_capture_get(id)` 取单条，
   写入 **`locateItem` 独立字段**（仅内存展示），不插入 `items`、不参与总数/offset。
3. 面板把 `locateItem` 与 `items` 合并渲染并 `locateElement`；2.4s 后清除高亮。
4. 切换筛选/刷新/搜索时清空 `locateItem`；不修改后端排序/分页。
5. **Token 规则（2026-12-01）**：`useGlobalSearchStore` 所有定位入口共享模块级
   `locateSeq`，每次 `requestLocate`/`openResult`/`requestShelfLocate`/
   `requestPlanningFeatureLocate` 都 `token = ++locateSeq`，不依赖
   `pendingLocate` 当前是否存在。目标页先 `consumeLocate()`，再在 load / `ensureItem`
   前后比较 Token；过期结果不得写 `locateItem`、选中、滚动或高亮，失败也不得覆盖
   新请求的成功状态。
6. **越页计数规则（2026-12-01）**：`markHandled`/`convertToTask`/`remove` 操作前
   按「`items` 优先、`locateItem` 兜底」查真实记录；只有 inbox 扣一次
   `inboxCount`，同 ID 同时在两处不重复扣；失败不扣；删除成功才减 `totalCount`，
   并清除同 ID `locateItem`。

## 5. 性能边界

- 列表响应目标：50 条 + 附件元数据一次批量查询；单次 IPC 不逐条查附件。
- 搜索延迟：输入 250ms 防抖 + 单次 SQL；不串行叠加多个请求。
- 深分页：offset 逐步增大；当前数据量可接受；未来记录 >1 万再评估键集分页。
- 不引入 `LIKE` 全表扫描的额外索引；若性能不足，再评估 FTS/trigram，需 ADR。

## 6. 测试点

已落地：CSF-01–CSF-09（Rust `list_filters_and_limits` + 前端 store/面板测试）。
CSF-10 改为 `Escape` 清空（当前实现）；输入法组合期间不发请求未单独自动化，登记为未验证。

| 编号 | 场景 | 期望 |
|---|---|---|
| CSF-01 | 搜索 content | 命中正文 |
| CSF-02 | 搜索 url/note | 分别命中 |
| CSF-03 | `%`/`_`/`\` | 按字面量，不误匹配 |
| CSF-04 | kind+status+query 组合 | 同时生效 |
| CSF-05 | 搜索变化 | offset 复位，旧响应丢弃 |
| CSF-06 | 搜索无结果 | 专用空态 |
| CSF-07 | 搜索分页 | 第二页正确，hasMore 准确 |
| CSF-08 | 全局搜索定位越页 | 目标可见并高亮，总数不伪造 |
| CSF-09 | 旧调用不传新参数 | 行为不变 |
| CSF-10 | Escape / 清空入口 | 清空关键词并重载第一页 |

## 7. 第三轮定位与计数验证（2026-12-01）

- **Token**：`useGlobalSearchStore.test.ts` 40 例通过；覆盖首次 Token、`consumeLocate()`
  后再次请求仍严格递增、不同/同一 capture ID 重复请求，以及只保留最新意图。
- **并发**：`CaptureInboxPanel.test.tsx` 40 例通过；A 已消费但在途、B 后发完成、
  A 迟到成功或失败均不得覆盖 B，也不得弹 A 的错误 Toast；测试全部经真实 Store
  `requestLocate`/`consumeLocate`，未手写 Token。
- **越页计数**：`useCaptureStore.test.ts` 26 例通过；`items` 与 `locateItem` 同 ID
  只扣一次；handled/converted 不扣；失败不扣；删除成功才减 `totalCount` 并清
  `locateItem`。
- 运行态：Windows 会话锁屏（LogonUI），UI 连续定位证据 **BLOCKED**；不以历史截图替代。
