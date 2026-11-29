# 收集箱（Capture Inbox）

> 快速捕获窗口的落点与处理面板。窗口本身的唤起/草稿/语音见 [QUICK_CAPTURE](QUICK_CAPTURE.md)；
> 附件从生到灭见 [DATA_LIFECYCLE](DATA_LIFECYCLE.md)。
> 代码：`src/components/inbox/`、`src/store/useCaptureStore.ts`、`src-tauri/src/quick_capture/`。

## 1. 入口与位置

- 完整模式左侧导航第 5 项 `inbox`（label「收集箱」，图标 `Inbox`，`Ctrl+5`）；
  徽标为后端 `inbox_count`，未读到时不伪装成 0。
- 列表默认 `status='inbox'`；切「全部」显示所有状态，按 `created_at DESC`。
- 进入页面即拉取一页（50 条）；筛选切换由 store 重新 `load`，页面不自建第二条刷新路径。
- 持久状态只有 `inbox` / `handled` / `converted`。「转笔记 / 转暂存」不改变状态，
  原记录保留；不存在 `delivered_*` 状态。状态语义见 [CAPTURE_LIFECYCLE](CAPTURE_LIFECYCLE.md)。

## 1.1 事件刷新

唯一事件 `quick-capture-created`（载荷只有 `kind/id/task_id/status`，不含正文）。主窗
`App.tsx` 与工作台 `WorkbenchShell` 各自监听同一事件，并按本 WebView 的可见性调用
`refreshAfterCreated(inboxVisible)`（见
[CAPTURE_INTERACTIONS §6](CAPTURE_INTERACTIONS.md#6-事件刷新策略已实现)）：

| 页面状态 | 动作 |
|---|---|
| 收集箱完整页可见 | `load()`（列表 + 计数） |
| Lite 切片已打开（且完整页不可见） | `loadInboxLite()`（切片 + 计数） |
| 都没打开 | `refreshInboxCount()` |

不新增第二套事件机制；请求代数沿用 `loadSeq`/`liteSeq`。

## 2. 每一条能做什么

| 动作 | 适用状态 | 语义 | 副作用 |
|---|---|---|---|
| 复制 | 全部 | 链接复制 URL，其它复制正文 | 只写系统剪贴板 |
| 转为任务 | `inbox` | 走既有任务创建链路（NLP 时间/重复/提醒），记录变 `converted` 并回写 `task_id` | 任务列表刷新；原条目保留为已转化 |
| 转为笔记 | 全部 | 事务内按 `source_capture_id` 查重，重复点击返回同一条 | 不改收集箱状态 |
| 添加到暂存架 | `text` / `idea` / `link` | 文本 → 暂存文本条目；链接 → 链接条目 | 原条目**保留** |
| 标记已处理 | `inbox` | `handled`；默认视图移出当前列表 | 未处理计数 -1 |
| 删除 | 全部 | 行内二次确认（3s 自动收起）→ 删记录与附件文件 | 不可撤销（无回收站） |

- 所有行内按钮都有 `aria-label` 与 `data-tip`；不使用原生 `confirm`。
- 详情栏（宽屏右栏）复用同一批回调，只放大命中区，不引入第二套逻辑。
- 图片附件**不随**任何转换动作迁移；toast 会补一句「；N 张图片仍留在原收集箱记录」，
  详情栏也有常驻说明。
- 转换反馈（见 [CAPTURE_INTERACTIONS §7](CAPTURE_INTERACTIONS.md#7-转换反馈已实现)）：
  转任务 Toast 带「查看任务」；转笔记「查看」定位笔记并区分重复转换；转暂存「查看」定位暂存架；
  标记已处理带「查看全部」；删除不提供撤销（当前无回收站）。
- 原始捕获记录在转任务/转笔记/转暂存后都保留；不允许自动删除。重复转任务/转笔记幂等，
  重复转暂存会产生独立副本（不承诺去重）。

## 3. 计数与分页口径

| 数字 | 来源 | 说明 |
|---|---|---|
| 侧栏「未处理」 | `quick_capture_state.inbox_count` | 后端 `COUNT(*) WHERE status='inbox'`，准确 |
| 侧栏「全部」 | `quick_capture_state.total_count` | 后端全表计数；旧后端缺该字段时显示 `—`，不猜 |
| 「全部类型」计数 | `inbox_count`（未处理视图）/ `total_count`（全部视图） | 与当前状态筛选一致；不在未处理页展示含已处理/已转任务的全历史总数 |
| 各类型计数 | **已加载条目** | 只统计当前已加载的一页/多页；选中具体类型时其他类型显示 `—`，不伪造全库数字 |
| 顶部提示 | `已加载 N 条`（+「还有更多」） | 不把已加载条数写成「共 N 条」 |

分页：`CAPTURE_PAGE_SIZE = 50`；首屏/续拉请求 `51` 条探测 `hasMore`，只展示前 50 条，
`offset = 已加载条数`。续拉期间 `loadingMore` 防连点并检查 `loadSeq`：筛选切换、手动刷新会在
新 `load` 开始时复位 `loadingMore`/`hasMore`，旧响应迟到直接丢弃；删除、标记已处理、转任务会作废在途续页，
避免列表长度变化导致 offset 错位。失败后 `loadingMore` 复位，可再次重试。
**分页按钮只依赖 `hasMore`，不依赖当前可见条数**。续拉按 `id` 去重。

已实现：内容类型筛选由后端 SQL `kind` 过滤；搜索由后端 `content/url/note LIKE` 过滤
（250ms 防抖、`% _ \` 字面量）。搜索结果不提供精确总数，因此显示「已加载 N 条」；
全局搜索可按 id 定位，目标不在第一页时由 `quick_capture_get` 补 `locateItem`（见
[CAPTURE_SEARCH_AND_FILTER §4](CAPTURE_SEARCH_AND_FILTER.md#4-定位边界与修复已实现)）。

## 4. 图片附件

- 卡片内最多显示 4 个缩略图，其余折叠为 `+N`；详情栏显示全部。缩略图按附件 ID 从后端读
  （约 192px data URL，进程内 240 条上限的缓存 + 并发去重），**列表只请求前 4 张，详情才请求
  完整附件**；全局最多 4 个 IPC 并发。列表重渲染不重复 IPC。
- 点击缩略图打开大图对话框：左右切换、`Esc` 关一层（统一弹层栈）；原图按需读取，
  不用缩略图放大冒充；关闭后立即释放该 `data:` URL。
- **保存到暂存架（逐张）**：对话框底部按钮，调用
  `quick_capture_attachment_to_shelf` → `shelf::add_managed_png`：
  - 生成独立托管副本（配额、磁盘余量、原子写入、缩略图全部复用暂存架既有逻辑）；
  - 原收集箱条目与附件**保持不变**；
  - 同一附件在列表/详情同时出现时按附件 ID 共用一次在途请求；连点不产生重复保存；
  - 失败只提示，不改动本地状态；原附件文件被清理时返回「不存在」，不生成空图。
- 上行限制（后端硬闸门）：单条最多 8 张；单张容器 ≤12 MiB；单边 ≤4096；
  总像素 ≤1677 万；输入 PNG/JPEG/WebP，统一转成 PNG 落盘。

## 5. 状态与错误

- 首屏加载：`加载中…`；空态已实现五种（真正无记录 / 无未处理但有历史 / 当前类型无结果 /
  搜索无结果 / 计数未知或加载失败），空态内按场景提供「快速记录 / 查看全部 / 查看全部类型 / 清除搜索 / 重试」
  （见 [CAPTURE_INTERACTIONS §4](CAPTURE_INTERACTIONS.md#4-空态矩阵已实现)）。
  `inbox_count=0` 但 `total_count>0` 时不得写「收集箱是空的」。
- 加载失败：红色 `role="alert"` 行 + 「重试」按钮；重试沿用当前筛选。
- 操作失败：Toast 带真实错误文本（来自后端稳定错误码映射），不吞异常、不假装成功。
- 删除确认超时自动收起；确认态与普通态在同一行切换，不弹窗。

## 6. 数据与命令

- 表：`quick_capture_items`（v17）、`quick_capture_attachments`（v80）；命令清单见
  [README §4](README.md#4-ipc-入口收集层)。
- 列表接口 `quick_capture_list(status, kind, query, limit, offset)`：`status=all` 返回全部状态，
  `kind`/`query` 可选；返回数组本身不带总数，总数只从 `quick_capture_state` 取。
- 单条读取 `quick_capture_get(id)` 供全局搜索越页定位，不改变列表分页/总数。

## 7. 不在本页范围（当前）

- 批量操作（批量选择/标记/删除/投递）、回收站、按时间范围筛选；
- 富文本编辑、笔记正文编辑（转笔记后到笔记模块处理）；
- 附件在收集箱内的重命名/排序（附件顺序即 `position`，当前不提供 UI 调整）。
