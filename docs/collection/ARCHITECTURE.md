# 收集与笔记总体架构（Collection & Notes Architecture）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（收集与笔记本轮核心链路均已落地）｜
> 验证证据：`test_executed`（2026-11-29 基线 57 例前端通过；Rust 专项另行记录）
>
> 本文只回答「收集」与「笔记」如何共同工作；窗口细节见 [QUICK_CAPTURE](QUICK_CAPTURE.md)，
> 收集箱行为见 [CAPTURE_INBOX](CAPTURE_INBOX.md)，附件见 [DATA_LIFECYCLE](DATA_LIFECYCLE.md)。

## 1. 业务定位

| 模块 | 定位 | 不做什么 |
|---|---|---|
| 快速捕获窗口 | 全局、低成本的「先记下来」入口；提交前只有草稿 | 不做整理、不做任务编辑、不做富文本 |
| 收集箱（Inbox） | 未处理内容的临时落点；负责分页、筛选、详情、转任务/笔记/暂存 | 不做长期知识库，不自动删除原记录 |
| 笔记（Notes） | 全局长期知识载体；标题 + 正文 + 关联 + 搜索 | 不成为任务描述/项目文档的副本，不新建第二套存储 |

**关系**：快速捕获负责「收」，收集箱负责「分」，笔记负责「长期存」。三者是接力关系，
不是三套互相复制的数据。原始捕获记录在转换后默认保留；笔记是独立的长期记录。

## 2. 系统架构

```text
┌────────────────────────────── 前端（React / Zustand） ──────────────────────────────┐
│  capture 窗口（capture.html）              主窗 / 独立工作台（workspace）                │
│  src/capture/CaptureApp.tsx                 src/components/collection/CollectionPanel  │
│        │                                    ├─ inbox/CaptureInboxPanel                 │
│        │                                    └─ notes/NotesPanel + NoteEditor           │
│        ▼                                                 │                              │
│  src/store/useCaptureStore.ts                  src/store/useNotesStore.ts               │
│        │（bridge.ts）                                    │（当前直接 invokeCommand）        │
│        └────────────── src/lib/bridge.ts / errors.ts（IPC 封装）────────────────┘      │
└──────────────────────────────────────┬──────────────────────────────────────────────┘
                                       │ Tauri commands（camelCase 参数）
┌──────────────────────────────────────▼──────────────────────────────────────────────┐
│ Rust 命令层：quick_capture / commands::notes                                          │
│   quick_capture/store.rs（单事务提交/幂等/状态/分页）      notes/store.rs（revision/筛选/转换）│
│   quick_capture/attachments.rs（PNG 落盘/归属/清理）       notes/schema.rs（表定义常量）       │
└──────────────────────────────────────┬──────────────────────────────────────────────┘
                                       ▼
                         SQLite（唯一事实源）
                 quick_capture_items / quick_capture_draft / quick_capture_attachments
                 notes / tasks / workspace_snapshots
                 文件：capture-attachments/{images,thumbs}
```

### 2.1 职责边界

| 层 | 职责 | 禁止 |
|---|---|---|
| 页面组件 | 布局、交互、空态、错误提示、Toast 后续动作 | 直接 `invoke`、直接拼 SQL、复制业务过滤逻辑 |
| Zustand Store | 列表/分页/筛选/请求代数、草稿状态、保存队列 | 绕过 bridge；维护第二套缓存事实源 |
| `bridge.ts` | 类型化 IPC 封装，camelCase 参数 | 业务校验、隐式重试 |

**当前偏差（必须如实记录）**：`useCaptureStore` 已经通过 `src/lib/bridge.ts` 调用；
`useNotesStore` 仍直接 `invokeCommand`（`src/lib/errors.ts`），并在文件头注明「集成会话可按
integration.md 平移到 bridge」。这违反「IPC 统一经 bridge」的长期目标，但属于既有实现；
本任务不修改共享 `bridge.ts`，只把偏差登记为技术债，迁移需单独评审，不能顺手重构。
| Rust 命令层 | 参数归一、状态注入、调用 store | 把校验散落到多个命令 |
| Rust 领域 store | 事务、幂等、并发、SQL、文件生命周期 | 依赖 UI 状态、回显正文到日志 |
| SQLite | 持久化事实、约束、索引、备份 | 用内存缓存替代唯一事实 |

### 2.2 唯一事实源

- 捕获记录、草稿、附件归属在 SQLite；附件字节在 `capture-attachments/`，数据库只存相对路径。
- 笔记正文只在 `notes` 表；前端 `draft` 是未提交的内存副本，`localStorage` 只作崩溃恢复，
  不是第二数据库。
- 收集箱的 `inbox_count`/`total_count` 来自后端 `quick_capture_state`；列表是分页窗口，
  不能把已加载条数当作全量。
- 笔记列表是分页窗口；`active` 是单条详情，不能把 `items.length` 冒充总笔记数。

## 3. 作用域：全局数据，不是项目数据

- `quick_capture_items` 没有 `project_id`；捕获是全局收集入口。
- `notes` 没有 `project_id`；笔记是全局知识载体。
- `notes.workspace_id` 指向 `workspace_snapshots`（**某次真实现场快照**），不是项目
  `workspace_projects`/`planning_projects` 的 ID；二者不能互换。
- 任务关联是 `notes.task_id → tasks.id ON DELETE SET NULL`；工作现场同理。删除目标只断关联，
  不删笔记。
- 项目/工作空间若需要引用笔记，应通过既有项目中枢的关联能力，不往 `notes` 加 `project_id`
  复制一套关系。当前真实 schema 没有该字段。

## 4. 关键数据流

### 4.1 捕获提交

```text
用户输入（五类型之一） + 可选图片附件 + client_id
  → CaptureApp.submit → bridge.quickCaptureSubmit(input)
  → Rust quick_capture_submit：单事务
      ① 按 client_id 查重（唯一索引）→ 命中则 duplicate=true 返回
      ② 校验 kind/content/url/note/附件 ID
      ③ task/todo：commands::tasks::create_task_tx 建任务；其余只进收集箱
      ④ 插入 quick_capture_items；task/todo 回写 task_id + status=converted
      ⑤ 附件 transfer_to_item（同一事务）
      ⑥ 删除 quick_capture_draft（仅成功后）
      ⑦ 提交事务
  → 发 quick-capture-created（仅 kind/id/task_id/status，不含正文）
  → 前端刷新策略（见 §5）
```

### 4.2 收集箱处理

```text
CaptureInboxPanel
  → useCaptureStore.load() → quick_capture_list(status, limit=50, offset=0)
  + quick_capture_state（inbox_count/total_count）
  → 渲染卡片 / 详情 / 附件
  → 转任务：quick_capture_convert_to_task → status=converted + task_id
  → 转笔记：notes_convert_capture → 独立 notes 行（source_capture_id 唯一）
  → 转暂存：shelf add_text/add_link（原条目不变）
  → 标记已处理：status=handled（converted 不降级）
  → 删除：单事务删条目 + 附件行；提交后删文件
```

### 4.3 笔记保存

```text
NoteEditor 输入
  → useNotesStore.updateDraft（内存 draft + localStorage 防抖副本）
  → 700ms 防抖 → saveQueue → notes_update(expected_revision, force=false)
  → 成功：revision+1，更新 active/items 摘要，清本地草稿
  → 冲突：保留 draft，saveState=failed/conflict，停止自动保存
  → 用户选择「覆盖保存」（force）或「放弃本地修改」（notes_get 重载）
```

### 4.4 收集箱 → 笔记

```text
CaptureInboxPanel.onConvertToNote
  → useNotesStore.convertCapture(captureId)
  → Rust notes_convert_capture：单事务内按 source_capture_id 查重
      命中 → 返回已有笔记 duplicate=true
      未命中 → 读取 capture 的 content/url/note，复制为独立 notes 行
  → 原 quick_capture_items 不修改、不删除、状态不变
  → 前端复位搜索/筛选 → 刷新笔记列表 → 选中新笔记
```

## 5. 多窗口一致性

- 捕获窗口与主窗/工作台是独立 WebView；它们各自有进程内 Store，SQLite 是共同事实源。
- `quick-capture-created` 是 Tauri 广播事件；当前只在主窗 `App.tsx` 注册监听：
  收到后 `scheduleTaskRefresh()` + `useCaptureStore.load()`。
- 工作台 `WorkbenchShell` 只在挂载时 `refreshInboxCount()`，没有订阅该事件；因此工作台打开时
  新捕获的列表/计数可能不会立即刷新。这是已知实现缺口，目标方案见
  [CAPTURE_INTERACTIONS §6](CAPTURE_INTERACTIONS.md#6-事件刷新策略当前与目标)。
- 笔记多窗口冲突由 `revision` + `expected_revision` 保护；UI 不做跨窗口广播合并，
  冲突必须由用户显式覆盖/放弃。
- 任何 Store 的请求代数只保护本 WebView 内的旧响应；跨窗口一致性依赖数据库版本/重新读取。

## 6. 依赖与集成边界

| 依赖 | 关系 | 文档 |
|---|---|---|
| 任务系统 | 捕获 task/todo 在提交事务内建任务；笔记弱关联任务 | [CAPTURE_INTEGRATION](CAPTURE_INTEGRATION.md) |
| 文件暂存架 | 收集箱文本/链接转存；图片逐张另存托管副本 | [CAPTURE_INTEGRATION](CAPTURE_INTEGRATION.md) |
| 剪贴板 | 不自动读取；复制是用户显式动作 | [CAPTURE_INTEGRATION](CAPTURE_INTEGRATION.md) |
| 全局搜索 | capture/notes 分类；定位到收集箱/笔记子页 | [CAPTURE_SEARCH_AND_FILTER](CAPTURE_SEARCH_AND_FILTER.md) |
| Agent | 笔记有 MCP 读写；捕获尚未开放 MCP | [docs/notes/NOTE_RELATIONSHIPS](../notes/NOTE_RELATIONSHIPS.md) |
| 移动端 | notes/capture 已纳入同步映射；字段与桌面不完全等价 | [CAPTURE_INTEGRATION](CAPTURE_INTEGRATION.md) |
| 备份 | 捕获三表 + notes 登记 `BACKUP_TABLES`；捕获图片文件不入包 | [CAPTURE_DATA_MODEL](CAPTURE_DATA_MODEL.md) |

## 7. 架构不变量

1. 捕获提交必须单事务、`client_id` 幂等；重复提交不重复建任务。
2. 转换不得自动删除原始捕获记录；附件不随任务/笔记转换迁移。
3. 笔记更新必须走 `revision` 乐观并发；不静默覆盖他人内容。
4. 收集箱列表/笔记列表都是分页窗口；计数不得用已加载条数冒充全量。
5. 笔记是全局数据；不得把 `workspace_id` 当项目 ID，也不得擅自新增 `project_id`。
6. 附件路径只由后端按 ID 拼接，前端不传路径。
7. 不新增第二套笔记存储、第二套任务系统或第二套捕获队列。

## 8. 术语

| 术语 | 含义 |
|---|---|
| Capture | 一条 `quick_capture_items` 记录，kind ∈ task/todo/idea/text/link |
| Draft | `quick_capture_draft` 单行 `active` 草稿；提交成功清除 |
| Inbox | `status='inbox'` 的捕获记录；不等于全部历史 |
| Converted | `status='converted'`，已生成任务；不是「已投递到笔记/暂存」 |
| Delivery | 转笔记/转暂存等外部副作用；当前不作为持久状态字段 |
| Notes | `notes` 表的长期记录；与 capture 是不同实体 |
| Workspace | `workspace_snapshots`（现场快照），不是项目工作空间 |
