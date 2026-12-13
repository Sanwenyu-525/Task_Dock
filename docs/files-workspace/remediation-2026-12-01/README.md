# 文件工作区专项修复与性能治理（2026-12-01）

- 日期：2026-12-01（Asia/Shanghai）
- 范围：目录缓存并发、完整目录搜索与空态分页、缩略图版本缓存、大目录加载上限、
  导航缓存复用、文件操作任务单一事实源、必要的边界整理
- 状态：**方案与数据契约先行；代码、测试、原生验收按本文口径逐项记录**
- 唯一功能台账：[`docs/features/files-workspace.md`](../../features/files-workspace.md)
- 架构与数据契约：[`docs/architecture/files-workspace.md`](../../architecture/files-workspace.md)
- 测试矩阵与执行记录：[`docs/testing/files-workspace.md`](../../testing/files-workspace.md)
- 验收矩阵与结论：[`docs/acceptance/files-workspace.md`](../../acceptance/files-workspace.md)
- 总览路线图：[`docs/files-workspace/00-总览与开发路线图.md`](../00-总览与开发路线图.md)

> 本文是本次专项的**唯一修复记录**：只记录缺陷、根因、契约、取舍、证据与回滚，
> 不复制 Feature Registry，也不另建第二套测试/验收手册。功能状态仍以功能台账为准。

---

## 1. 当前真实架构（事实）

| 层 | 位置 | 本次相关职责 |
|---|---|---|
| 前端入口 | `src/components/files/FilesWorkspacePanel.tsx` | 多窗格布局、标签、传输/删除/批处理入口、操作队列条 |
| 窗格 | `src/components/files/FilePane.tsx` | 单目录加载/刷新/轮询、筛选与排序、空态、分页入口 |
| 列表/网格 | `src/components/files/FileList.tsx` | 虚拟滚动、行/卡片渲染、缩略图挂载 |
| 缩略图队列 | `src/components/files/preview/thumbnails.ts` | 客户端并发 ≤3、LRU 缓存、请求取消 |
| 目录缓存 | `src/lib/filesWorkspace/dirCache.ts` | 进程内单例（LRU 32 键），按 `hide:path` 分发 |
| 搜索实现 | `src/lib/filesWorkspace/workspaceSearch.ts` + `fileSearchSession.ts` | 基于 `fs_list_dir` 分页遍历，不建第二套搜索引擎 |
| 后端列目录 | `src-tauri/src/file_workspace/mod.rs`（`list_dir`） | `read_dir` + 逐项元数据，`offset/scanned/nextOffset/hasMore` |
| 后端缩略图 | `src-tauri/src/file_workspace/thumbnail.rs` | 进程级 LRU 256 条 / 48MB，键含路径+mtime+size |
| 后端任务 | `src-tauri/src/fsops/mod.rs` | `JobRegistry` + 固定 2 个 worker；pending/running/paused/cancelling… |
| 前端任务视图 | `src/lib/filesWorkspace/fileJobs.ts` | 后端任务快照的唯一前端投影（事件为主、轮询兜底） |

`src-tauri/components/files/` 是**旧源码副本**，不参与构建；当前唯一前端实现入口是
`src/components/files/`（见 §7.4）。

---

## 2. 已定位缺陷与根因

| 编号 | 缺陷 | 根因（代码级） |
|---|---|---|
| D1 | 旧请求清掉新请求的 loading/inflight | `loadDir` 的 `finally` 无条件 `inflight.delete` 与 `loading=false` |
| D2 | 分页请求没有同步加载态，旧分页可清掉新刷新状态 | `loadMore` 请求前不置 `loading`、不通知；`finally` 同样无条件清理 |
| D3 | 强制刷新失败把已有列表清空 | `loadDir(force=true)` 的 `catch` 直接把 `listing` 置 null |
| D4 | 空结果时分页入口消失 | `visibleEntries.length === 0` 走 `fw-body-empty`，`FileList` 不挂载，children 里的「加载更多」一起消失 |
| D5 | 窗格搜索只过滤已加载分页 | `visibleEntries` 只对 `dirState.listing` 做内存过滤，未覆盖未加载条目 |
| D6 | 缩略图缓存不随文件版本失效 | 前端缓存键只有 `maxPx|path`；同一路径覆盖后仍命中旧图 |
| D7 | 缩略图队列满载丢弃任务后卡片无终态 | `queue.shift()` 丢弃任务时不回调，可见卡片一直等不到结果 |
| D8 | 前端加载规模无明确上限 | 只有后端 `MAX_LIST_OFFSET=5,000,000` 的偏移防线，前端可无限追加 |
| D9 | 切回已访问标签强制回到第一页 | 挂载/切标签即 `loadDir`，不复用已有完整分页 |
| D10 | 同一操作同时进本地队列与后端任务 | `deleteDuplicatePaths` 同时 `startQueueOperation` 与 `registerFileJob` |
| D11 | 前端「并发槽」约束不到真实后台任务 | `withFileOperationSlot` 只包住 `*_job_start` IPC，任务本身由后端 worker 执行 |

---

## 3. 目录分页与缓存数据契约（D1–D3、D8、D9）

### 3.1 后端（不变）

`fs_list_dir(path, showHidden, offset)` 返回：

- `entries`：本次返回条目（隐藏过滤后）；
- `scanned`：从目录开头累计消费的磁盘位置；
- `nextOffset`：下一页绝对偏移，显式等于 `scanned`；`hasMore=true` 时必 `> offset`；
- `hasMore`：仅表示「因返回条数/扫描预算停止且目录尚有未读条目」。

前端不得用 `offset + scanned` 自行累加；本次不改变 `nextOffset` 契约。

### 3.2 前端 `DirState`（新增两个字段，语义只增不改）

| 字段 | 语义 |
|---|---|
| `loading` | 当前键**最新一次**请求是否在途；只允许最新 `reqSeq` 清除 |
| `requestSeq` | （内部 `reqSeq`）每键单调递增，响应与 `finally` 都按序号裁决 |
| `limitReached` | 已加载条目达到前端安全上限，停止自动翻页；与 `hasMore` 独立 |
| `fetchedAt` | 最近一次成功列表落地时间，用于导航复用 TTL |

### 3.3 状态裁决规则

1. 任何请求开始：同步 `loading=true`、`error=null`、`inflight.add(key)`、递增 `reqSeq`、`notify`。
2. 任何响应（成功/失败）与 `finally`：仅当 `reqSeq === 自己的 seq` 才允许写状态。
3. 旧请求失败不得写 `error`，不得清 `loading`/`inflight`。
4. `loadMore` 失败保留已加载条目；停滞保护（`hasMore` 但 `nextOffset` 未推进）继续生效。
5. `loadDir(force=true)` 失败：已有 `listing` 原样保留，只写 `error`；首次加载失败才进入整块错误态。
6. 连续强制刷新只由最新请求决定最终列表与加载态。

### 3.4 导航复用

`ensureDir(path, showHidden)`（新增，供窗格挂载/切标签调用）：

- 无缓存 → `loadDir`；
- 有缓存且 `now - fetchedAt < DIR_CACHE_TTL_MS`（30s）→ 直接复用，不发 IPC；
- 有缓存但过期 → 走 `reloadIfChanged`（签名变化才重拉），不覆盖已加载分页；
- 手动刷新仍走 `refreshDir`（强制取最新第一页）；文件操作后仍走 `invalidateDirs`（强制刷新）。

### 3.5 加载上限

- `DIR_LOAD_MAX_ENTRIES = 100_000`：普通目录连续加载的安全上限，超出时
  `limitReached=true`、保留已加载条目、顶部提示「已达到安全上限」并给出完整搜索入口；
- `SELECT_ALL_MAX_ENTRIES = 20_000`：Ctrl+A 的独立上限，**不与 100k 混用**；
- 后端 `MAX_LIST_OFFSET` 仅作偏移合法性防线，不代表前端可加载容量。

---

## 4. 文件搜索完整性语义（D4–D5）

### 4.1 三种「空」

| 状态 | 判定 | UI |
|---|---|---|
| 真实空目录 | 无搜索/筛选，`listing=[]`，`hasMore=false` | 空目录操作（新建/粘贴/刷新） |
| 已加载部分无匹配 | 有搜索/筛选，`hasMore=true`，全目录扫描未完成 | 「正在搜索完整目录…」+ 进度 + 取消 + 继续加载 |
| 确实无匹配 | 有搜索/筛选，完整目录扫描完成且 0 命中 | 「没有匹配项」+ 清空搜索/清除筛选 |

### 4.2 搜索执行

- 搜索/筛选生效且 `hasMore=true` 时，复用 `FileSearchSessionController` +
  `searchWorkspace`，以当前目录为唯一来源、`maxDepth=0`，按 `fs_list_dir` 分页遍历；
- 条件映射：关键字 → `query`；类别筛选 → `category`；「大文件」→ `minSize=50MB`，仅满足大小条件的普通文件计入结果上限；
  「最近」→ `modifiedWithinDays=7`；隐藏态 → `includeHidden`；
- 结果上限 `PANE_SEARCH_MAX_RESULTS`（20,000）：达到上限必须显示「结果不完整」，
  禁止静默截断；`failedDirs > 0` 同样显示「搜索不完整」；
- 取消 / 切换目录 / 刷新目录：AbortSignal 立即失效，晚到结果不得回写；
- 已加载部分先按原逻辑即时过滤并显示，完整扫描完成后以并集替换（按名称去重）。

### 4.3 职责边界

- `dirCache`：目录分页缓存与刷新，不做搜索；
- `workspaceSearch`：目录遍历 + 条件匹配的唯一实现，窗格搜索与工作区搜索共用；
- `FilePane`：把 UI 筛选条件映射为搜索参数，并决定展示哪一份结果。

---

## 5. 缩略图缓存版本规则（D6–D7）

### 5.1 版本键（前后端一致的四要素）

```
前端：maxPx | modifiedMs | size | path
后端：path | mtime_ms | size（+ maxPx 参与解码尺寸）
```

- `modifiedMs` / `size` 缺失时按 `0` 处理，但同一路径的缺失态与真实 0 视为同版本；
- 文件被覆盖 → 列表刷新得到新 mtime/size → 键变化 → 自动新请求，旧图不再命中；
- 显式失效入口：`invalidateThumbnail(path)` / `invalidateThumbnailDir(dir)`，
  在手动刷新成功与文件操作完成后调用（覆盖 mtime+size 未变但内容变化的极端情况）。

### 5.2 乱序与队列

- 每个缓存键维护请求代次：只有最新代次允许写缓存/回调；旧代次结果直接丢弃；
- 队列达到 `QUEUE_MAX` 时丢弃最旧「未执行」任务：被丢弃任务回调一次 `null`
  （不写负缓存，重新挂载可重试），可见卡片不得永久停留在等待态；
- 组件 Effect 依赖 `path + maxPx + modifiedMs + size`；版本变化先清空旧 `thumb`
  再读新键缓存，禁止旧图继续冒充最新内容。

---

## 6. 文件操作任务单一事实源（D10–D11）

1. **权威状态**：后端 `fsops::JobRegistry`。`pending/running/paused/cancelling`
   与真实 `done/total`、逐项报告、取消/暂停/继续/重试全部来自 `FileJobSnapshot`。
2. **前端投影**：`fileJobs.ts` 是唯一前端任务列表；`OperationQueueBar` 按任务 ID 去重，
   同一 ID 只展示一次。
3. **本地队列**：`operationQueue.ts` 只保留给「确实没有后端 JobSnapshot 的遗留 IPC」；
   所有 `*_job_start` 操作必须移除本地登记。
4. **并发**：高 IO 并发由 Rust 固定 2 个 worker 控制；不得再用只包住 `job_start`
   的前端假并发槽。`withFileOperationSlot` 在本次移除。
5. **结果语义**：删除类入口统一走 `showDeleteJobOutcome`（成功判定、可选择清理、
   取消/部分失败文案一致）。

---

## 7. 架构边界整理（P3）

### 7.1 结果处理

- 复制/移动：`applyFileDrop` → `showFsOpOutcome` / `showFileJobOutcome`；
- 删除（右键/键盘/垃圾桶/重复文件）：`showDeleteJobOutcome`；
- 批处理：`BatchRenameDialog` 内部按报告逐项保留，不另造状态。

### 7.2 目录缓存 / 搜索 / 分页

见 §3.3、§4.3：缓存只负责列表与刷新；搜索只负责遍历与匹配；分页入口独立于结果列表。

### 7.3 `taskdock-fw-*` 类型契约

新增 `src/lib/filesWorkspace/events.ts`：事件名常量 + `CustomEvent` detail 类型，
派发方与监听方共用，禁止再写字面量字符串。

### 7.4 旧源码副本登记

- `src-tauri/components/files/`：旧实现副本，不参与构建、不再修改；
- `src/components/files/`：当前唯一前端实现入口；
- 任何“修复旧副本”的改动都不算完成。

### 7.5 平台差异

- Windows：`ReadDirectoryChangesW` 目录监听可用，事件即时重载；
- 其他平台 / 监听预算耗尽 / 线程创建失败：`watch::touch` 返回 false，
  由 `fs_dir_signature` 轮询与手动刷新兜底（能力降级，不阻塞功能）；
- 轮询只在页面可见时运行；页面重新激活时强制重列一次。

---

## 8. 大目录内存与滚动高度限制

| 项 | 结论 |
|---|---|
| 列表行高 | 26px；100,000 行 ≈ 2.6M px，低于 Chromium 常见滚动高度上限 |
| 网格 1 列 × 大尺寸 | 每行 ≈ 208+12px；100,000 条 ≈ 22M px，仍低于上限，但接近临界 |
| 虚拟化 | 只渲染可见行 ±4；DOM 节点数不随条目线性增长 |
| 上限策略 | 100,000 条停止自动加载，避免继续逼近滚动高度与内存上限 |
| 验收档位 | 40,000 与 100,000 条必须真机滚动检查；不得以“已虚拟化”代替 |

若后续调整 `GRID_METRICS` 行高，必须重新核算 `rowCount × rowH` 并同步本节。

---

## 9. 修改原因、替代方案与取舍

| 决策 | 原因 | 替代方案（未采用） | 取舍 |
|---|---|---|---|
| 序号裁决 + 同步加载态 | 旧请求清状态是竞态根因 | 全局“当前请求”单变量 | 每键序号更精确，改动局限在 dirCache |
| 100k 前端上限 | 内存/滚动高度可控 | 无限加载 / 后端枚举会话 | 无接口变更；先测量，未达标再引入会话 |
| 窗格搜索复用 `searchWorkspace` | 已有分页遍历与取消语义 | 新建 Rust 搜索引擎 / 只过滤已加载 | 零新接口；代价是进度为页级 |
| 缩略图四要素版本键 | 与后端缓存键一致 | 只按 mtime / 全局清空缓存 | 精准失效；键更长但无行为副作用 |
| 后端任务唯一权威 | 已存在真实状态与取消/暂停 | 前端队列镜像后端状态 | 去掉重复展示；本地队列仅遗留兜底 |

---

## 10. 接口变化与兼容性

- **无新增 IPC 命令**；`fs_list_dir` / `fs_thumbnail` / `fsops` 契约不变。
- 前端 `DirState` 新增 `limitReached`（只增字段）；`dirCache` 新增 `ensureDir` 导出。
- `thumbnails.ts` 的 `peekThumbnail` / `requestThumbnail` 增加版本参数（内部实现，
  调用方只有 `FileList`）。
- 移除 `withFileOperationSlot` 及其唯一测试；`operationQueue.ts` 保留遗留入口。
- 不改变持久化键、不新增 SQLite 迁移。

---

## 11. 风险与回滚

| 风险 | 影响 | 回滚 |
|---|---|---|
| 序号裁决写错 | 目录一直 loading 或永不更新 | 回滚 `dirCache.ts` 到本记录提交前版本；缓存为进程内状态，无数据迁移 |
| 完整目录搜索开销 | 超大目录搜索触发多次分页 IPC | 收紧 `PANE_SEARCH_MAX_RESULTS` 或仅在用户显式搜索时启用；不涉及后端 |
| 缩略图键变化 | 升级后首次进入目录缩略图重新解码 | 清空进程内缓存即可恢复；无磁盘副作用 |
| 移除前端并发槽 | 同时发起多个 job_start（任务本身仍受 2 worker 约束） | 恢复 `withFileOperationSlot` 调用即可 |

---

## 12. 测试与验收标准

### 12.1 自动化（必须执行）

- `npm run typecheck`
- `npm run styles:guard`
- `npm run arch:guard`
- `npm run docs:check`
- 定向 Vitest：`dirCache*.test.ts`、`FilePane.*`、`FileList.*`、`thumbnails`、
  `operationQueue`、`OperationQueueBar`、`FilesWorkspacePanel`
- Rust：`cargo test file_workspace`、`cargo test fsops`

### 12.2 必须覆盖的用例

1. 请求进行期间的状态（不只最终列表）：A 在途 → B 强制刷新 → A 先回，`loading` 仍为 true、
   `inflight` 有效、`loadMore` 不发第三个请求；B 完成才更新。
2. 旧 `loadMore` 晚于新刷新返回，不得清掉新刷新的状态。
3. 连续多次强制刷新只由最新请求决定。
4. 第一页无命中、第二页有命中；第一页只有隐藏项、后续页有普通文件。
5. 搜索/筛选 0 结果但 `hasMore=true` 时有继续加载入口。
6. 搜索中切换目录 / 刷新目录 / 取消 / 失败，状态正确。
7. 缩略图：同路径不同 mtime、不同 size；新旧请求乱序；移动/删除；队列满。
8. 目录加载三页 → 切到 B → 回 A，分页保留；A 后台变化时能刷新。
9. 同一任务只展示一条；两个后台任务并发；pending 等待态；暂停/取消/失败/重试。

### 12.3 原生（Windows 真机）

40,000 / 100,000 条目浏览与上限提示、后续分页搜索、外部覆盖图片后缩略图更新、
多标签缓存复用、连续刷新竞态、两个文件任务并发、批量复制/移动/删除、
列表/网格切换、360/440/560/720px、明暗主题、预览检查器与工作篮。

结论状态只允许：**已实现 / 已测试 / 已验证 / 未验证**；证据不足不得写通过。

---

## 13. 实施结果（2026-12-01 回填）

### 13.1 自动化

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过（全仓 `tsc --noEmit`） |
| `npm run styles:guard` | 通过（无待检查样式改动） |
| `npm run arch:guard` | 报告模式；本次未新增规则违规；`DUP-001` 仍登记 `src-tauri/components/` 旧副本 |
| `npm run docs:check` | 本专项文档无 `broken_link`；仓库级错误来自历史归档与其他任务产物 |
| `npx vitest run src/lib/filesWorkspace src/components/files` | 1034 passed / 1 failed |
| 唯一失败 | `FilePane.visual.test.tsx` 的 `Popover.tsx` 源码正则断言：依赖文件与测试均为 HEAD 清洁内容，属基线失败，非本次改动 |

### 13.2 用例状态

| 编号 | 状态 |
|---|---|
| D1–D3 目录缓存竞态 | 已实现 + 已测试（`dirCache.test.ts` 新增 7 例，含请求进行期间状态） |
| D4 空态分页 | 已实现 + 已测试（`FilePane.pagingEmpty.test.tsx`） |
| D5 完整目录搜索 | 已实现 + 已测试（`paneSearch.test.ts` + `FilePane.pagingEmpty.test.tsx`） |
| D6–D7 缩略图版本/队列 | 已实现 + 已测试（`thumbnails.test.ts` 7 例） |
| D8 100k 上限 | 已实现 + 已测试（注入小上限跨边界 + 滚动高度静态核算） |
| D9 导航缓存复用 | 已实现 + 已测试（`ensureDir` 单测 + 标签切换组件测试） |
| D10–D11 任务单一事实源 | 已实现 + 已测试（去重 2 例；并发槽符号删除后编译期校验） |
| P3 边界整理 | 已实现（`events.ts` 类型契约、旧副本登记、平台降级记录） |

### 13.3 Rust 与原生

- Rust：`file_workspace` 115 passed / 0 failed / 2 ignored；`fsops` 67 passed /
  0 failed（含 49 项 `fsops::` 命名空间用例）。
- 100k 分页性能基线：`pages=13 total=1760ms slowest_page=231ms`
  （造数 39.2s 仅为测试准备）。结论：100k 内无需后端枚举会话，保持 `nextOffset` 契约。
- Windows 原生 10 项：**未执行**（共享工作区并发构建 + 抢前台需授权）；
  不得以浏览器/自动化替代。

