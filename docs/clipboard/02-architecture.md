# 02 · 架构与模块划分

> 代码位置：`src-tauri/src/clipboard/`、`src-tauri/src/commands/clipboard.rs`、
> `src/components/clipboard/`、`src/store/useClipboardStore.ts`
> 集成点：`src-tauri/src/lib.rs`（运行时装配）、`src/App.tsx`、`src/components/TitleBar.tsx`
>
> **文档状态：现行（2026-11-28 修订）** · 入口：[README.md](README.md)
> 本轮修订：加入版本化隐私授权（consent）与 4 维配置收敛；更正入口为
> 侧边栏页面 / 抽屉 / 胶囊三形态；补充预览缓存加密与删除生命周期；命令数更新为 73。

## 一、源码审计与技术选型

### 审计结论

| 候选 | 能力 | 结论 |
|---|---|---|
| Tauri `clipboard-manager` 插件 | 读写文本/图片；无剪贴板变更监听；不暴露 CF_HTML 头部、CF_DIB、CF_HDROP、序列号与系统敏感标记 | 不足以支撑本需求，未采用 |
| `clipboard-rs` | 文本/HTML/图片/文件 + Windows watcher | 可用，但对系统标记、序列号隔离、DIB 快照/恢复的控制不足，且仍需 Win32 补丁；引入额外依赖 |
| CopyQ | 独立剪贴板管理器 | 是第二个应用/进程，违背“集成进 Task Dock、单一状态”的约束，未采用 |
| 直接 Win32（`windows-sys`） | `AddClipboardFormatListener`、格式读写、序列号、`SendInput`、进程令牌 | 项目已依赖 `windows-sys`（导航系统），零新增二进制；可完整控制格式与隐私边界 |

最终选择：**Win32 直接实现**。PNG 编解码、SHA-256、base64 使用 `Cargo.lock`
中已存在的 `png` / `sha2` / `base64`，仅提升为直接依赖，未引入新的第三方运行时。

### 复用项

- SQLite 连接、迁移、设置：`db/mod.rs`（迁移 v7 新增剪贴板表，v9 新增快照关联表）。
- 窗口枚举/焦点控制：`navigation/window_manager.rs`（粘贴目标选择与激活）。
- 任务与 Agent 数据：`tasks` 表、Agent 注册表（`agents`）与现有 DTO 风格。
- 事件与前端桥接：Tauri `emit` + `src/lib/bridge.ts` 的类型化 `invoke`。
- 主题与组件：现有 CSS 变量、按钮/输入框/分段控件、毛玻璃材质、Toast。

## 二、分层

```
┌──────────────────────────── React 前端 ────────────────────────────┐
│ 主工作台侧边栏页面 ClipboardWorkspace（page）                       │
│ TitleBar → ClipboardDrawer（drawer，同一 Workspace 复用）           │
│ 胶囊 ClipboardLite（轻量入口：最近条目/暂停/未授权）                 │
│   ├─ 历史 / 分组 列表（分页 80）                                    │
│   ├─ 条目详情 / 分组详情（大图、HTML 源码、排序、拆分、合并）        │
│   ├─ PastePanel（目标窗口、进度、取消、继续）                       │
│   ├─ AgentExportPanel（本地导出） / TaskLinkBar / ProjectLinkBar /  │
│   │   WorkspaceLinkBar（快照关联）                                  │
│   ├─ ClipboardConsentDialog（首次/升级授权，范围分项勾选）           │
│   └─ useClipboardStore（筛选/分页/多选） + bridge.ts（73 个命令）    │
└───────────────────────────────┬────────────────────────────────────┘
                                │ invoke / emit（camelCase 参数、snake_case DTO）
┌───────────────────────────────▼────────────────────────────────────┐
│ commands/clipboard.rs：参数校验、DTO 压实、运行时取用                 │
├────────────────────────────────────────────────────────────────────┤
│ clipboard/                                                          │
│  engine.rs      纯逻辑：类型判定/哈希/预览/自动标题/敏感特征/HTML 净化（仅用于    │
│                  预览摘要与拼接文档，非安全边界）/ CF_HTML/整组富文本/分组决策  │
│  image.rs       PNG 编解码、缩略图、DIB ↔ RGBA（不接触剪贴板）         │
│  store.rs       SQLite 持久化、资产文件引用、去重、分组、清理、分页     │
│  platform.rs    唯一 Win32 层：监听、读取、快照、写入、SendInput、      │
│                  目标窗口/权限检查；非 Windows 编译桩                  │
│  paste.rs       逐项粘贴队列、焦点恢复、取消/继续、剪贴板保护           │
│  agent_bridge.rs 本地导出包（Markdown + 图片 + manifest），不上传      │
│  consent.rs     版本化授权记录（状态/范围/升级前偏好），fail-closed    │
│  secure.rs      CEK 信封（DPAPI）、字段/资产加解密、自检与恢复材料元数据│
│  secure_migration.rs 明文→密文迁移（备份/计数/往返/续跑/回滚）         │
│  backup_crypto.rs 备份口令 + 一次性恢复密钥（仅备份流程）              │
│  acl.rs         剪贴板目录 ACL 收紧                                    │
│  mod.rs         常量、DTO、ClipboardRuntime（监听/粘贴/维护的生命周期） │
└───────────────────────────────┬────────────────────────────────────┘
                                │
              SQLite（WAL）+ 应用数据目录 clipboard/{images,thumbs}
```

设计原则：**纯逻辑与平台副作用分离**。`engine`/`image` 不依赖数据库或窗口，
`store` 不触碰 Win32，`platform` 不实现业务规则；`paste` 只通过 `platform`
抽象读写剪贴板，因此分组与恢复决策可在无 GUI 环境下单元测试。

## 三、运行时与线程

`ClipboardRuntime`（`clipboard/mod.rs`）在应用启动时创建并 `manage`：

- `db: Arc<Db>`、`root: <app_data>/clipboard`、`app: AppHandle`。
- `self_write: Arc<AtomicU32>`：本进程最后一次写剪贴板后的序列号。
- `paste: PasteManager`：单活动任务队列。
- `monitor: Mutex<Option<ClipboardMonitor>>`：监听线程句柄。

线程模型（v0.5 整改后，采集链路拆分）：

| 线程 | 职责 | 结束方式 |
|---|---|---|
| 主线程（Tauri） | 命令处理、UI 事件 | 应用退出 |
| `clipboard-monitor` | 消息专用窗口 + `GetMessage` 循环；收到 `WM_CLIPBOARDUPDATE` 只把序列号与时间戳放入有界事件队列，不读剪贴板、不编码图片、不写库 | `WM_CLOSE` / `stop()` |
| `clipboard-capture` | 合并事件（只保留最新序列号）→ 在后台读取剪贴板、系统标记/来源/敏感过滤、图片 PNG 编码 → 放入有界内容队列 | 队列关闭 / 进程退出 |
| `clipboard-worker` | 从内容队列取内容 → `store::record_capture` 入库 → `emit clipboard-changed` | 队列关闭 / 进程退出 |
| `clipboard-maintenance` | 启动 8 秒后首次清理，此后每 300 秒：结束过期收集组、清理过期/超额条目与孤儿文件、标记中断的粘贴任务；同时每 30 秒检查一次监听健康状态，监听/采集/入库线程任一退出时自动重启监听（`monitor_restarts` 计数） | 暂停/停用（Condvar 立即唤醒）/进程退出 |
| `clipboard-paste` | 单次逐项粘贴任务（同一时刻最多一个） | 完成/取消/失败；**暂停不取消**，仅模块停用/退出取消 |

**暂停 vs 停用（v0.15，2026-11-06）**：

| 操作 | 监听线程 | 维护线程 | 进行中的粘贴 | 历史读写 |
|---|---|---|---|---|
| 未授权（consent 非 granted / 记录损坏） | 不启动；已启动则停止并回收 | 不启动/停止 | 保留，不打断 | 可用 |
| `clipboard_paused=true`（暂停） | 停止并回收 | 停止并回收 | 保留，不打断 | 可用 |
| `clipboard_enabled=false`（停用） | 停止并回收 | 停止并回收 | `paste.cancel_all()` | 可用 |

- 运行时实现：`stop_capture()` 只做「监听 + 维护」回收；`stop()` = 同步
  `stop_capture_sync()` + `paste.cancel_all()`，仅用于应用退出等必须等待收尾的路径；
  `apply_config(capture_allowed, enabled, paused)` 统一收敛（2026-11-28 起为 4 维），
  重复调用幂等。未授权只回收采集，不打断进行中的粘贴；停用才 `paste.cancel_all()`。
- 暂停**与停用**的采集回收都是异步两级：先 `begin_stop()` 同步关闭事件队列、摘除
  `EVENT_QUEUE` 并 `WM_CLOSE`（不 join，恢复可立即创建新实例），再由 `clipboard-stop`
  线程 `finish_stop()` join 三个线程并释放句柄。停用路径只调用 `paste.cancel_all()`
  （置取消位，不 join），因此同步设置命令不会因大图解码而阻塞 UI。
  `capture_draining` 计数归零前，暂停状态只能是 `pausing`、停用状态只能是 `stopping`。
  实例被丢弃时 `Drop` 同步兜底收尾，避免孤儿监听。
- `clipboard_status` 暴露 `monitoring` / `maintenance` / `draining`；生命周期探针在
  三个都为 false 时才报告 `paused`（启用但暂停）或 `stopped`（长期停用）。
- 队列关闭语义（`BoundedQueue::pop` 关闭即返回 None）：暂停时尚未开始处理的内容被丢弃，
  不会在恢复后回放；已经进入 `record_capture` 的一次写入允许完成。
- 启动时若 `clipboard_paused=true`，**不创建**监听/维护线程（`lib.rs`），而不是先启动再靠
  `capture_allowed` 拒绝采集；配置损坏时仍保持监听但不采集（fail-closed，便于界面显示并修复）。
- 维护线程等待条件升级为「停止位 **或** 世代变化」：暂停后立刻恢复时，旧线程会在代次
  变化时立即退出，不会与新线程并存 30 秒；`spawn_monitor` 存实例前复核世代，启动期间被
  暂停不会留下孤儿监听。
- 停用页不再有「改暂停字段就恢复监听」的假动作：`clipboard_enabled=false` 时模块按钮
  禁用并提示先在设置中启用；暂停按钮只在启用状态下可用。
- 恢复不补录暂停期间的复制：Windows 剪贴板不为新监听回放历史事件，下一次系统
  `WM_CLIPBOARDUPDATE` 才可能读取新内容；采集线程启动水位取当前 `self_write` 序列号。

有界队列与背压：

| 队列 | 容量 | 超限行为 |
|---|---|---|
| 事件队列 | 64 条 | 丢弃最旧事件并累加 `dropped_events`；采集线程合并后只处理最新序列号 |
| 内容队列 | 8 条，且未入库内容合计 ≤128 MB | 丢弃最旧内容并累加 `dropped_contents`；大图不会无限占用内存 |

Windows 剪贴板内容**不可重放**：事件被丢弃后无法补读当时的内容；这是有界内存换来的
明确取舍，通过计数暴露而不是伪装“零丢失”。队列与合并计数经 `clipboard_status.monitor`
返回（只含计数与延迟，不含正文）：`observed_events`、`merged_events`、`captured`、
`recorded`、`duplicates`、`skipped`、`read_failed`、`monitor_restarts`、`dropped_events`、
`dropped_contents`、`failed`、`peak_event_queue`、`peak_content_queue`、
`max_capture_latency_ms`、`max_process_latency_ms` 及三个容量常量。

**采集事件的处置与去重水位**（第四轮整改）：

`WM_CLIPBOARDUPDATE` 给出的序列号取自**消息处理时刻**，而采集线程真正读到的内容
属于**读取时刻**的剪贴板状态，两者可能对不上（例如两次复制之间还有其他程序写过）。
采集线程因此维护一个「已采集水位」`last`，并用纯函数
`classify_event(event_sequence, last_captured, self_write)` 把每个事件分成三类：

| 处置 | 判定 | 计数 |
|---|---|---|
| `Read` | 事件序列号晚于已采集水位，且不是本进程自写 | 继续读取 |
| `Superseded` | 事件序列号不晚于已采集水位（同一份剪贴板状态已记过） | `superseded_events` |
| `SelfWrite` | 事件序列号不晚于自写水位（本进程自己的写入/恢复） | `self_write_events` |

读取成功后水位推进到**读取时刻**的序列号（`ClipboardRead::Content { sequence, content }`
把两者一起返回），从而保证「同一份剪贴板状态只入库一次」：
既不会漏采，也不会把同一次复制重复抬成多条历史或抬高 `copy_count`。
自写判定排在覆盖判定之前，使「本进程自己写的」与「用户重复复制」在计数器里分开归因。

剪贴板当前为空或只有无法识别的格式时，事件计入 `empty_events` 并记日志，
不再像早期实现那样**既不计数也不留痕**——这条静默路径正是第四轮一次真实验收失败
（`observed=6` 而 `captured=4`）无法定位的直接原因。
现在 `observed_events` 的每一次去向都有归属：
`observed = captured + self_write_events + superseded_events + empty_events + dropped_events
+ skipped + read_failed + cleared_stale_events`。

其中 `skipped` 只统计策略性跳过（配置 fail-closed、敏感/超限过滤等），
`read_failed` 单独统计「已完成 10×12 ms 重试仍打不开剪贴板」；两者分开后，
诊断时不会再把“配置不让记”误读成“读取失败”。

**2026-11-05 补充（第四轮外部采集修复）**：Win32 写入方通常按
`EmptyClipboard → SetClipboardData` 两步提交，两步之间存在一个可被监听线程读到的空窗口。
实测外部 PowerShell 进程写注册 PNG 偶发 `observed=1 / captured=0 / empty_events=1`，
而 400 ms 后剪贴板中确有完整 PNG。现读空只做**一次**有界复核
（`MAX_EMPTY_RECHECK = 1`，`EMPTY_RECHECK_DELAY_MS = 120`），复核仍空才计入
`empty_events` 并记日志；该复核不放宽自写过滤、不引入无限重试，也不改变
「空剪贴板」的判定语义。


并发约定：

- SQLite 由现有 `Mutex<Connection>` 串行化；WAL + `busy_timeout`。
- 粘贴任务互斥：`PasteManager::begin` 在锁内检查活动任务，重复启动返回校验错误。
- 监听侧不信任事件时间：每次事件重新加载设置；暂停/停用立即生效。
- 剪贴板配置读取 fail-closed：`Settings::load_clipboard` 区分键缺失（沿用默认，兼容旧库）、
  单项 JSON 损坏、类型错误、数值越界与数据库读取失败；后四类返回
  `ClipboardConfigError { kind, keys }`，`capture_allowed=false`，采集线程与 worker
  直接跳过并限频记录日志（最多 60 秒一次），**不会**按默认值恢复自动记录。
  整个 `Settings::load` 会先剔除损坏的剪贴板字段，任务/Agent 等其他设置不受牵连。
- 维护线程在逐项粘贴进行中跳过自动清理（`interrupt_stale_paste_jobs` 与
  `store::cleanup` 都不执行）；手动 `clipboard_cleanup` 在粘贴进行中直接返回校验错误。
  清理会删除条目与资产，而粘贴队列按 id 逐项读取，删除会让后续条目凭空丢失。
- 采集线程只读取一次剪贴板；读取使用 10 次、每次 12 ms 的 `OpenClipboard` 重试，
  仍失败时计入 `read_failed`（原因“剪贴板被其他程序占用”），不记录、不崩溃。
- 单个内容处理被 `catch_unwind` 隔离：解析/入库 panic 只记 `failed`，不杀死采集线程。
- 所有日志只记录类型/大小/计数/原因，不记录正文、文件路径或完整图片。

### 剪贴板访问并发模型（P0 整改）

本进程所有剪贴板访问——采集读取、事件复核、快照、内容比较、写入、恢复——共用
进程级 `ACCESS_LOCK`（`platform.rs`），保证同一进程同一时刻只有一条
`OpenClipboard → 读/写 → CloseClipboard` 序列。

这不是保守设计，而是真机缺陷的直接修复：同进程两个线程各自开关剪贴板会互相打断
`GetClipboardData`（对方 `CloseClipboard` 后句柄失效）。不串行化时，粘贴线程刚写完
就在验证读取中读到 `None`，被误判为“用户接管”，甚至出现错误的空内容快照。

写入路径（`write_guarded_inner`）：

```
ACCESS_LOCK
  → OpenClipboard（10×12 ms 重试）
  → GetClipboardSequenceNumber
  → 守卫判定：
       Content    → 锁内读取文本/HTML/PNG/文件并与期望内容比较
       Sequence   → 比较调用方记录的序列号
       Unconditional → 直接允许（用户主动复制）
     不匹配 → CloseClipboard 返回 SequenceChanged（绝不调用 EmptyClipboard）
  → EmptyClipboard + SetClipboardData
       Text → CF_UNICODETEXT + 可选 CF_HTML
       Image → PNG + CF_DIB
       Files → CF_HDROP（仅存在且绝对路径）+ 路径纯文本
  → CloseClipboard
  → GetClipboardSequenceNumber（关闭后读取；Windows 会继续为合成格式递增）
  → 需要抑制自写时：仍在 ACCESS_LOCK 内 self_write.fetch_max(final_seq)
  → 释放 ACCESS_LOCK
```

- **以内容为准**：序列号在合成格式/延迟渲染下会继续增长，不能单独证明剪贴板归属；
  逐项粘贴的写前检查、写后确认和恢复都用锁内内容比较。序列号只作快速变化检测。
- 两类写入：
  - 用户主动复制（单条/整组富文本/整组文件）→ `write_payload`，即
    `WriteGuard::Unconditional`；这是明确用户意图，不加守卫，但仍串行化，
    并在命令层调用 `note_self_write`，监听侧不会把本次写入当成外部复制。
  - 逐项粘贴 → `write_guarded_notifying(payload, Content(上次写入或基线快照), self_write)`；
    写入成功后的最终序列号在 **同一把 ACCESS_LOCK 内**登记。
- 恢复 → `restore_if_own_content(snapshot, last_written)`：只有锁内确认当前内容仍等于
  本进程最后一次写入时才写回快照；否则返回 `KeepUserCopy`，**绝不覆盖用户后来复制的
  内容**。若无法打开剪贴板，也返回错误而不是猜测写入。
- 自写抑制原子化：采集线程的 `read_clipboard_for_event` 在同一把锁内复核
  `event_sequence <= self_write`，因此不会出现“采集线程抢在登记之前读取”从而重复
  记录本进程写入的问题；用户复制的序列号必然大于登记值，不会被误跳过。
- `snapshot()` 在同一次锁内读取序列号 + 内容，避免“序列号与内容不匹配”。
- `ACCESS_LOCK` **只覆盖剪贴板打开窗口**；等待目标窗口、焦点轮询、条目间间隔、
  `SendInput` 均在锁外，目标应用无响应不会阻塞用户复制，也不会持锁等待目标。
- 无法打开剪贴板时返回“剪贴板被其他程序占用，请稍后重试”，不进入半写入状态。

## 四、IPC 命令（73 个，2026-11-28 计数；含授权与加密状态 4 个）

注册位置：`src-tauri/src/lib.rs` 的 `invoke_handler`；前端封装：`src/lib/bridge.ts`。

| 分组 | 命令 |
|---|---|
| 查询 | `clipboard_view`、`clipboard_item`、`clipboard_group`、`clipboard_stats`、`clipboard_thumb`、`clipboard_image` |
| 复制 | `clipboard_copy_item`、`clipboard_copy_text`、`clipboard_copy_group_rich`、`clipboard_copy_group_files`、`clipboard_copy_items_rich`、`clipboard_copy_items_files` |
| 多类型专属操作（v0.7，2026-11-03） | `clipboard_save_image`（另存落盘 PNG；显式 `overwrite` 覆盖授权，无授权原子排他创建、授权时临时文件 + rename 安全替换，见「另存为写入安全」）、`clipboard_open_url`（复用导航 URL 校验仅 http/https，系统默认浏览器委托）、`clipboard_open_local_path`（导航本地路径校验 + 系统关联程序）、`clipboard_reveal_local_path`（explorer /select）、`clipboard_path_status`（批量文件存在性：ok/missing/inaccessible，≤200 条） |
| 本地 OCR（2026-11-04） | `clipboard_ocr`（只传条目 id 与前端请求 id，Rust 侧读取图片缓存并本地识别，返回结构化状态，见「九、本地 OCR」）、`clipboard_ocr_cancel`（按 requestId 精准取消） |
| 整理 | `clipboard_toggle_item`、`clipboard_toggle_group`、`clipboard_close_group`、`clipboard_delete_items`、`clipboard_delete_group`、`clipboard_create_group`、`clipboard_rename_group`、`clipboard_rename_item`、`clipboard_add_to_group`、`clipboard_remove_group_item`、`clipboard_move_group_item`、`clipboard_split_group`、`clipboard_merge_groups` |
| 任务关联 | `clipboard_link_task`、`clipboard_unlink_task`、`clipboard_task_links` |
| 快照关联（v0.5 并行模块） | `clipboard_link_snapshot`、`clipboard_unlink_snapshot`、`clipboard_snapshot_links` |
| 粘贴 | `clipboard_visible_targets`、`clipboard_foreground_target`、`clipboard_paste_precheck`、`clipboard_paste_group`、`clipboard_paste_items`、`clipboard_paste_cancel`、`clipboard_paste_resume`、`clipboard_paste_job`、`clipboard_paste_active` |
| 维护/诊断 | `clipboard_cleanup`、`clipboard_clear_history`、`clipboard_status`、`clipboard_probe` |
| Agent | `clipboard_agent_targets`、`clipboard_export_for_agent`、`clipboard_export_preview`、`clipboard_purge_agent_exports`（手动清理过期导出目录，默认保留 7 天；设置页可开启启动自动清理） |

约定：

- 前端调用参数使用 camelCase（如 `itemId`、`targetHwnd`、`alsoDeleteItems`），
  Rust 侧为 snake_case；DTO 字段统一 snake_case。
- 列表/分组详情接口返回“压实” DTO：`text` = 预览，`html` 清空；完整正文/HTML
  只在 `clipboard_item` / `clipboard_group` 详情接口返回。
- 错误沿用 `AppError`：校验失败/未找到/IO/数据库，前端直接展示错误文本。
- 事件：`clipboard-changed`（采集/整理/清理/清空，payload 为 `kind`、`created`、`grouped`），
  `clipboard-paste`（任务进度与结束，camelCase：`jobId`、`status`、`sent`、`total`、
  `pending`、`message`、`restored`）。
- 复制命令（单项/整组/通用文本）**不广播 `clipboard-changed`**：复制只增加使用次数、
  不改变列表排序，前端就地更新该条目的 `copy_count`；整表刷新会缩水分页并让滚动位置跳变。

### 另存为写入安全（2026-11-03 修订）

图片另存为分两层职责，安全边界固定在 Rust 执行层：

- **前端只做决策与反馈，不落盘**（`ImageLightbox.tsx` → `bridge.clipboardSaveImage`）：
  系统保存对话框返回路径后先查 `clipboard_path_status`，按状态分派——`missing` 以
  `overwrite=false` 调用；`ok` 先弹应用内覆盖确认框（`AskConfirm` → `ConfirmDialog`），
  用户点「覆盖」才以 `overwrite=true` 调用，点取消/ESC 或拒绝则完全不写盘；
  `inaccessible`、未知值、空结果、IPC 异常一律拒绝写入并提示原因（fail-closed，绝不以
  覆盖兜底）。同步 in-flight 守卫使连点只触发一次。
- **后端是最终执行边界**（`clipboard_save_image` → `clipboard::export::save_png_bytes`）：
  先校验路径为绝对路径且扩展名为 `.png`（忽略大小写），再按授权分支写入：
  - `overwrite=false`：`OpenOptions::create_new(true)` 原子排他创建。目标已存在返回
    `Conflict`“目标文件已存在，未覆盖”，既有文件一个字节都不改动；写入中途失败只清理
    本次新建的那个文件对象——Windows 通过句柄 `SetFileInformationByHandle(FileDispositionInfo)`
    标记 delete-on-close，删除对象由句柄而非路径标识，句柄释放后路径被其他进程替换也不会
    误删；句柄级标记失败时保留文件不动，不回退成按路径 `remove_file`。绝不删除既有文件。
    非 Windows 分支（2026-11-04）：Unix 上先取本次创建文件的句柄身份（`dev + ino`），与路径
    当前 `symlink_metadata` 比对，一致才删除；身份不一致或无法确认时保留文件不动。这是
    尽力保护，检查与 unlink 之间仍有理论窗口，**不宣称严格原子**——原则是宁可留下半成品，
    也不删除其他进程后来放入同一路径的文件；其他无身份校验能力的平台一律保留文件。
  - `overwrite=true`：在同目录创建唯一临时文件 `.{filename}.{uuid}.tmp`，完整写入后
    `flush`+`sync_all` 并校验落盘长度，成功再 `std::fs::rename` 原子替换目标
    （Windows 即 `MoveFileExW(REPLACE_EXISTING)`）。替换失败（目标被占用、只读、无权限）
    时原文件保持完整、临时文件被清理，错误如实返回。临时文件句柄保持到 `rename` 结束
    （2026-11-04）：失败时仍按文件对象清理（Windows 句柄级、Unix 身份校验），不再“关闭后按
    路径删除”；清理失败只记日志，不覆盖原始保存错误。禁止 `fs::write` 截断原文件，也禁止
    `exists()` + `write()` 的检查-写入组合。
- **覆盖授权**：一次调用一次授权，绑定本次目标路径；后端不缓存、不复用授权，也不存在
  默认开启覆盖的调用点。授权由应用内确认框显式取得：系统保存对话框只负责选路径，返回
  成功并不构成可验证的覆盖授权——当前依赖链（`tauri-plugin-dialog` 2.8.3 → `rfd` 0.16.1
  的 `win_cid` 后端）创建 `IFileSaveDialog` 时不设置 `FOS_OVERWRITEPROMPT`，Windows 原生
  「替换已有文件」提示不保证出现（真机实测输入绝对路径保存时未出现）。因此不把原生提示
  当作安全边界：应用内确认是唯一可靠授权来源，若系统层某路径仍弹出替换提示，视为额外
  保护而非授权依据。不绕过、不模拟系统安全确认。
- **失败处理**：所有失败（冲突、目录不存在、权限、占用、长度校验失败）均返回可读错误，
  前端只提示、不重试覆盖；用户取消保存对话框不查状态、不写盘、不产生文件。
- **线程模型（2026-11-03 收尾）**：`clipboard_save_image` 与 `clipboard_path_status` 均为
  `async` 命令。资源定位/参数校验完成后，读缓存 PNG、写盘、逐路径 `metadata` 全部交给
  Tauri 的 `spawn_blocking` 线程池：主线程与异步运行时不等待磁盘 I/O，等待期间不持有 DB 锁。
  路径状态整批只占一个后台任务（不按路径开线程，仍保留 200 条上限）。保存命令带进程级并发
  闸门（上限 2），超出直接返回可重试的 `Overloaded`，不排队、不形成无界写盘队列；后台任务
  异常结束（panic/取消）以错误拒绝，不伪装成功。`clipboard_path_status` 成功时返回结构不变
  （`Vec<String>`），后台异常时 Promise 拒绝，前端按「未知」fail-closed。
  **2026-11-04 追加**：`clipboard_path_status` 增加请求级并发闸门（上限 3），与保存共用同一
  小型配额结构（`Quota`/`QuotaGuard`）；超出立即返回可重试的 `Overloaded`，不排队、不建
  等待队列，配额随后台任务成功/失败/panic 展开归还。前端把 `Overloaded` 归为「未知（后台
  繁忙）」而非 `missing`，且不做自动重试，只在重新进入详情时再查一次。
- **原始图片保真**：写入的是采集时落盘的原始 PNG 字节（`store::image_abs_path` 读取），
  不重新编码，像素与透明通道保持不变；返回值为写入字节数，成功后前端按“新建/覆盖”给出反馈。

## 五、关键流程

### 采集

```
WM_CLIPBOARDUPDATE（消息线程）
  → 只入队 {sequence, observed_at}（事件队列 64，满则丢最旧并计数）
capture 线程
  → 合并队列，只保留最新序列号（merged_events）
  → classify_event：Read / Superseded（superseded_events）/ SelfWrite（self_write_events）
  → 重新读取设置（enabled / paused）
  → 读取格式（文本 / HTML / PNG / DIB / HDROP），系统敏感标记检查
      PNG 优先于 DIB；但 Windows 会从 32bpp BI_RGB 的 DIB 合成 Alpha 全 0 的 PNG，
      若直接原样保存，历史里和粘贴出去的图片会变成完全透明。读取时统一走
      `image::normalize_clipboard_png`：仅当**所有**像素 Alpha 都为 0 时改写为不透明并重编码，
      部分透明的图标/贴纸保持原样；有可见像素的 PNG 不重编码（字节保持不变）。
  → 格式优先级判定（files > image > URL > html > text）
  → 大小与数量上限；图片 PNG 编码/缩略图
  → 放入内容队列（8 条 / 128 MB，满则丢最旧并计数）
  → 采集水位推进到**读取时刻**的序列号（同一份剪贴板状态只入库一次）
worker 线程
  → filter_capture 过滤（2026-11-02 起：排除名单 / 采集类型开关 / 敏感过滤；不再按
    「前台推断来源 == 本进程」跳过——该推断会误丢截图工具复制后前台切回 Task Dock
    的外部图片，自身写入已由上方 SelfWrite 水位完整识别）
  → store::record_capture
       → 归一化（只做长度截断，**不改写 HTML 原文**）+ SHA-256
       → 命中哈希：copy_count+1、last_seen_at、来源更新，结束（不覆盖已有标题）
       → 未命中：图片落盘 → engine::make_title 生成自动标题（≤30 字符，纯本地规则，
         不在 Win32 回调/UI 路径执行）→ 事务插入条目/资产 → 自动分组决策
  → emit clipboard-changed
```

### HTML 安全边界（2026-11-03 修订）

采集侧与渲染侧职责分开，不再共用「一次正则清洗」：

| 层 | 职责 | 实现 |
|---|---|---|
| 采集/存储 | 保真：只做长度截断（`MAX_HTML_BYTES`），原文入库 | `store::normalize` |
| 摘要/标题 | 只要可读文本：对原文取**净化副本**再提取，script/style 正文不参与命名 | `engine::sanitize_html` → `make_preview` / `make_title` |
| 去重键 | 对 HTML 取净化视图后哈希，保证升级前后同一条内容仍是同一个键 | `engine::hash_of` |
| 预览渲染 | **真正的安全边界**：白名单 React 渲染器，不渲染主动内容、不发起任何资源请求 | `HtmlReader.tsx` |
| 复制 | 单条复制原样还原用户当时复制到的 HTML；多选/整组拼接属于新建文档，仍走净化 | `paste::payload_for_item` / `manual_copy::copy_rich`（2026-11-29 起现行） |

正则清洗**不再**被当作 HTML 安全边界（它挡不住变形标签，且会删掉 Word/浏览器富文本
的 `<style>` 块，破坏「复制富文本」的保真度）。预览安全由渲染层白名单保证：
`DOMParser` 只解析成惰性文档（无浏览上下文，不触发资源加载），渲染器按白名单重建
React 元素，`<a>` 降级为带 `title` 的文本，因此剪贴板 HTML 中的图片、iframe、SVG
外部引用、CSS `url()`/`@import`、音视频、`<link>`、`<base>`、`meta refresh` 与事件
属性都不会产生加载面或可执行面。真机零请求证据见
`tmp/acceptance/clipboard-multitype/screenshots/*-html-network.json`。

多选命令（2026-11-02 新增）复用整组实现，不依赖永久分组：

- `clipboard_copy_items_rich` / `clipboard_copy_items_files`：与
  `clipboard_copy_group_rich` / `clipboard_copy_group_files` 共享同一拼接与写入实现，
  只是把“组内条目”换成“按传入顺序的任意条目列表”（`store::get_items_by_ids`）。
- `clipboard_paste_items`：与 `clipboard_paste_group` 共用 `PasteManager` 状态机，
  任务记录 `group_id` 存空串（仅审计，无外键），其余语义（互斥、守卫、取消、
  恢复、Unverified）完全一致。
- `clipboard_rename_item`：手动编辑标题；非空 → `title_source='manual'`（≤80 字符），
  空串 → 按现有内容重新生成 `auto`；自动规则与去重不覆盖 manual 标题。

### 分组复制与整组粘贴统一解析（2026-11-29 设计并同日实施，现行）

复制整组与整组自动粘贴的输入相同，但输出流程不同。实施前的旧实现
（`engine::group_rich_html` 6MB 预算、`payload_for_item` 两套逻辑、
`write_payload_notifying` 丢弃 `degraded`）已由以下现行架构替换：

**一个统一内容解析核心 + 两个输出适配器（现行）**：

```
resolve.rs（读取/解密/校验/预算/诊断；EMBED_MAX_* 预算与结构化 ResolveIssue）
  ├─ manual_copy.rs（HTML/CF_HTML/CF_UNICODETEXT；用户手动 Ctrl+V；消费 effective/degraded）
  └─ paste.rs（逐项 payload + 目标窗口/队列/Ctrl+V；保留 PasteManager）
```

`resolve.rs` 不激活窗口、不发按键、不决定最终剪贴板格式；自动粘贴的
`payload_for_item` 调用 resolver（`ResolvePolicy::PASTE_ITEM`），保留原有状态机、
取消、续跑、恢复；复制整组经 `manual_copy::copy_rich` 输出并生成含
`outcome/image_copied/image_failed/degraded_formats` 的 `CopyReport`。
完整设计、CF_HTML 偏移、预算、错误分类与测试矩阵见
[group-copy-paste-architecture.md](group-copy-paste-architecture.md)。

### 逐项粘贴

```
UI 选择目标窗口 → clipboard_paste_precheck（存在/非自身/UIPI）
  → PasteManager.start：互斥检查 → 创建/重置 job → snapshot() 原剪贴板
  → 后台线程：逐项状态机
      pending → preparing（读取内容）
        → 目标已关闭/读取失败 → failed/skipped，停止或继续
        → focus_window（3 轮 × 10×60 ms 轮询 + 150 ms 间隔，锁外）
        → 写前：剪贴板内容仍等于上次写入/基线快照（5 次退避重试区分“读不到”）
            内容被更换 → failed，不写、不按键、不恢复，停止
        → write_guarded(Content(上次写入/基线))（锁内比较+写入）
            守卫拒绝 → failed，不覆盖用户新内容
        → clipboard_written → 登记自写序列号
        → 写后：再次做锁内内容比较
            Same → SendInput Ctrl+V；Different/Unavailable → failed，不发送按键
        → input_sent → settling → unverified
        （没有可靠接收信号，永不标记 confirmed，也不自动重发）
        → 更新 job / emit 进度 → 按类型间隔等待（可取消）
        （2026-11-03：settling 观察窗口同样改为分段可取消，取消最坏 100ms 内生效；
          独立收尾等待保持不可取消，取消时压缩到 ≤300ms 以保护最后一张图片）
  → 收尾阶段：wrote_any 且用户未接管时，按最后类型再等待 → restore_if_own_content
      内容已变 → KeepUserCopy（保留用户内容）；剪贴板占用 → 报错不猜测
  → 写入最终状态与诚实文案，emit clipboard-paste
```

取消时保留未处理条目到 `remaining_items`；已写入但未确认的条目不会自动重发。
每条目状态为 `pending/preparing/clipboard_written/input_sent/settling/unverified/
failed/cancelled/confirmed`，其中 `confirmed` 仅在存在独立接收信号时使用（Windows
通用窗口没有该信号，正常路径止于 `unverified`）。

### 5.4 静态加密与检索（ADR-0012，批次 6）

- 开关 `clipboard_encrypt_history` 开启时，`text/html/preview/title/source_app/source_title/
  file_paths` 统一以 `tdcl1:<nonce>:<ct>` 落库，AAD 绑定条目 UUID 与字段名；CEK 由 DPAPI
  当前用户封装，进程内缓存。
- 读取侧（行映射、分页、分组封面、任务/快照关联标签、自动分组候选、来源聚合）统一调用
  `store::decrypt_item_field`，任一字段解不开即整体失败，不把密文当明文返回。
- 检索：SQL 只负责非敏感筛选与排序，`list_items/count_items/view/list_groups` 在需要搜索或
  来源筛选时转为 Rust 解密过滤，最多扫描 5000 条；`file_paths` 解密后才解析 JSON。
  全局搜索对剪贴板同样解密最近 5000 条页字段，不读大正文。
- 暂存架快照读取正文/路径时解密，图片改走 `image_png`（避免把 `TDCLB1` 容器密文当 PNG）。

### 5.5 Agent 导出确认门槛（ADR-0012，批次 7）

- `clipboard_export_preview` 只读统计条目/图片/字节/类型与是否含任务上下文，签发 120 秒、
  单次使用的 token；token 绑定目标类型/ID、任务 ID 与内容指纹，不包含正文。
- `clipboard_export_for_agent` 强制携带 token；命令层重新取快照、复算指纹并消费 token，
  再进入 `spawn_blocking` 写文件。目标/任务/内容变化、过期或重复使用均拒绝。
- 导出未暴露给 Agent API/MCP；门槛用于防误触和确认后内容漂移，不构成对已攻陷渲染进程的
  授权边界，也不改变导出包仍为明文的事实。

### 5.6 Agent 导出可选自动清理（ADR-0012，批次 8）

- 设置键 `clipboard_export_retention_days`（1–365，默认 7）与 `clipboard_export_auto_purge`
  （默认关闭）持久化在 `application_settings`，手动清理与自动清理共用同一保留窗口。
- 启动流程在设置加载完成后、剪贴板 runtime 启动前检查开关；开启则 `spawn_blocking` 调用
  `agent_bridge::purge_exports`，只删 `clipboard-exports/` 过期直接子目录，失败保留并计数。
- 手动审计 `trigger=manual`、启动审计 `trigger=startup`；明细仍只含保留天数与计数，不写路径、
  文件名或正文。自动清理默认关闭，升级不会静默删除用户导出。

### 5.7 数据目录显式 ACL（ADR-0012，批次 9）

- `clipboard/acl.rs` 在启动时、`Db::open` 之前执行；`--agentctl` 打开 DB 前同样执行。
  Windows 下取当前进程 token 的用户 SID，并解析 `S-1-5-32-544`（Administrators），
  构造仅含两条 `FILE_ALL_ACCESS` ACE 的显式 DACL；目录 ACE 带对象/容器继承标志，
  文件 ACE 不带，后续新建文件/子目录由父目录 DACL 继续约束。
- `SetNamedSecurityInfoW` 同时传 `DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION`，
  阻止 `%APPDATA%` 父目录继承 ACE 放宽权限。覆盖 `data_dir` 根、`clipboard/`、
  `clipboard-exports/`、`clipboard-backups/`、`backups/`、`restore/`、`shelf/`
  及 `task-dock.db(-wal/-shm/-journal)`；只递归已存在的选中路径，不扫描整个数据目录。
- 跳过 `FILE_ATTRIBUTE_REPARSE_POINT`（符号链接/junction），避免加固越界到其它目录。
  非 Windows 返回空报告；单个路径失败累计 `failed` 与首个错误码，启动只告警不阻塞，
  日志不含用户路径。

## 六、降级与边界

- 监听启动失败：`ClipboardRuntime::start` 记录警告，运行时继续工作；
  `clipboard_status.monitoring=false`，抽屉状态显示“监听未启动”。
- 配置损坏：监听线程保持运行（可被重新启用/继续接收事件），但 `capture_allowed=false`，
  不读取、不入库；`clipboard_status` 对外报告 `enabled=false`、`paused=true` 与
  `configError`，抽屉显示“配置异常，自动记录已暂停”，不会显示“监听中”。
  用户可在设置中“修复配置”（原始值备份到 `clipboard_config_corrupt_backup`，
  修复后保持暂停）或“修复并恢复记录”。数据库读取失败不能靠修复解决，UI 如实说明。
- 目标窗口复用：粘贴的聚焦与 `SendInput` 前都会用 PID 复核 HWND 归属，并再次确认
  目标仍在前台；窗口关闭或被系统复用则失败停止，不向其他窗口发送按键。
- 清理与粘贴争用：粘贴进行中不执行自动清理，手动清理被拒绝，避免删除正在发送的资产。
- 非 Windows：`platform` 编译桩返回空读/明确写入错误；不伪装监听可用。
- 图片文件缺失：复制/粘贴时返回“图片文件缺失”，不阻塞其他条目。
- 原文件被移动/删除：文件条目复制时只保留仍存在的路径；全部不存在则报错。
- HTML 采集关闭：若存在纯文本则降级为 text 记录，否则不记录。
- 敏感过滤开启：仅命中高置信模式才跳过；来源未知时额外启用保守凭据模式；
  不做“100% 识别”的承诺。
- 高频复制超出队列容量：显式丢弃并计数（`dropped_events` / `dropped_contents`）；
  Windows 剪贴板无法回放被丢弃的内容，界面对应诊断字段可查。

## 七、粘贴可靠性与目标身份（2026-11-04 补充）

- **目标身份**：UI 选中窗口时记录 `HWND + PID`；`clipboard_paste_precheck` /
  `clipboard_paste_group` / `clipboard_paste_items` / `clipboard_paste_resume` 均接受
  `expectedPid`。句柄失效或被复用时 PID 不匹配，直接拒绝并提示刷新重选。
- **执行前校验**：逐项执行仍由 `focus_target` 复用 `navigation::window_manager::focus_window`
  （最小化恢复、置前、PID/前台复核），失败原因（最小化、前台锁定、权限不一致、窗口消失、
  句柄复用）保留为具体错误；`send_paste` 在 `SendInput` 前再次确认 PID 与前台，未确认不发键。
- **状态语义**：`InputSent` 只在发送 API 真实返回成功后写入；「写入剪贴板」与「发送按键」是两个
  状态。API 成功不等于目标已接收，UI 只显示「未确认」；可能已被接收的内容不自动重发。
- **跳转**：`clipboard_focus_target` 只做身份校验 + 激活 + 前台核实，不写剪贴板、不发按键；
  与粘贴共用 `precheck_target` 与 `focus_window`。
- **启动竞态**：前端在启动命令返回后先登记 `jobId`，立刻拉取一次 `clipboard_paste_job`
  作为最终状态来源；实时事件仅在 jobId 与当前任务一致时生效，旧任务事件不得覆盖新任务。
  不使用高频轮询。

## 八、截图组自动命名（2026-11-04 补充）

- v30 迁移为 `clipboard_groups` 追加 `name_source`（`manual` / `auto_source` / `auto_time`，
  默认 `manual`）：历史分组一律视为用户命名，不会被自动命名覆盖；旧库升级无数据改写。
- 自动命名优先级：可靠来源标题（`source_title`）> 关联文本主题（组内首条文本的首行）>
  本地时间兜底（`截图 · MM-DD HH:mm`）；时间兜底组在关闭收集时补 `· N 张`。
- 用户手动改名即写 `name_source = 'manual'`，此后任何自动命名/补数量都不再生效。
  不引入 OCR / AI / 网络调用。

## 九、本地 OCR（2026-11-04 新增）

### 引擎与真机能力

- 使用系统自带 `Windows.Media.Ocr.OcrEngine`（WinRT），**不引入 PaddleOCR / Tesseract
  等模型依赖，不联网、不上传**；本机 Win11 10.0.26200 已安装 `zh-Hans-CN` 与 `en-US`，
  `MaxImageDimension = 10000`。
- 语言选择：优先中文引擎，结果不含 CJK 时用英文引擎重跑一次；两者都没有返回
  `unavailable`，不自动下载语言包。
- 已知识别特性：中文引擎输出的 `OcrLine.Text` 会**逐字插入空格**，后端做 CJK/数字/
  全角标点邻接合并与 ASCII 语境半角化；`2026 → 2926`、`- → 一` 一类误识属于引擎限制，
  不做猜测性替换。11px 左右极小字识别为乱码，放大 2×/3× 实测无改善，因此**不做放大**。

### 按需执行与并发

- 不常驻、不预加载、不在启动时创建 WinRT OCR 对象；只在用户点击「提取文字」时，
  在 Tauri 阻塞线程池中临时完成 `CoInitializeEx(MTA)` → 引擎 → 识别 → 释放。
- 双重上限：命令层 `MAX_CONCURRENT_OCR = 1` 配额（超限直接返回 `status: busy`，不排队、
  不新开线程），服务层再用 `AtomicBool` 闸门保护直接调用；重复点击由前端加载态禁用。
- 取消：每次请求带独立 `requestId`；`clipboard_ocr_cancel` 只取消匹配请求。切换条目或
  离开详情时前端立即取消，并丢弃迟到的旧结果（请求 id 闭包校验）。
- 超时 20s；识别过程中每 3ms 轮询一次 WinRT `AsyncStatus`，可响应取消。

### 图片输入与资源释放

- 只接受现有条目 id：Rust 侧经 `image_abs_path` 读取 PNG 缓存并解码为 RGBA，
  **不通过 IPC 传整张 PNG**。
- 像素上限 `OCR_MAX_PIXELS = 24M`（4K 原样保留）；超过时按面积/单边等比缩小（区域平均），
  单边不得超过 10000。禁止放大。
- 解码后的 RGBA 只在本次调用内存在：转交 `SoftwareBitmap` 后立即释放缓冲；结束、失败、
  取消都会关闭 `SoftwareBitmap` 并释放 `DataWriter` / WinRT 对象。

### 缓存

- 会话内 LRU，最多 16 条；键为「条目 id + `content_hash`」。内容变化不命中旧结果
  （hash 不同），条目删除后再次识别返回 `missing_image`。
- 只缓存 `OcrReport`（文字、状态、尺寸、耗时、建议标题），不缓存解码图。
- 只缓存 `ok` / `empty`；失败与取消不缓存，便于重试。

### 隐私与日志

- 全程本机离线，不上传图片或文字，不写系统日志正文。
- `tracing::debug!` 只记录状态、code、宽高、耗时、是否缓存，**不记录识别文本**；
  前端不把识别文本写入任何持久化设置（除非用户主动点「设为标题」）。

### 标题与前端

- 新增 `engine::title_from_ocr`：确定性规则（跳空行、去无意义短片段、选代表性行、
  限 30 字符、保留中英文数字），不调用 LLM。
- 入口只在**图片详情**的类型专属操作区；灯箱工具栏无余量，不加入口。
- 结果在同一详情内展示（固定 120px 高、可滚动、可全选），加载与结果共用同一高度区域；
  提供复制文字 / 用文字搜索历史（只把首行截断到 ≤24 字符填入现有搜索框）/
  设为标题（**必须用户主动点击**，绝不自动覆盖手动标题）。

### 配置与兼容性

- 设置键 `clipboard_ocr_auto`（默认 `false`），v32 迁移仅在既有剪贴板配置存在且键缺失时
  插入 `'false'`；旧库 fail-closed，新库不产生半套配置。第一阶段**只保存设置，不接入采集
  热路径**，UI 明确标注「待开发」。
- 命令签名新增两个（见 IPC 表），DTO 字段 camelCase；返回 `status` / `code` / `text` /
  `reason` / `durationMs` / `chars` / `lines` / `width` / `height` / `engine` /
  `suggestedTitle` / `cached`，不破坏既有命令。

## 十、2026-11-04 第二轮修复（COM 生命周期 / 解码前预算 / 缓存失效）

### COM 初始化生命周期

- `CoInitializeEx(MTA)` 按返回值分三类处置：
  - `S_OK`（本次初始化）与 `S_FALSE`（线程已初始化、本次调用**仍增加一次引用计数**）都属于
    「本次调用成功」，作用域结束必须配对一次 `CoUninitialize()`；把 `S_FALSE` 当失败会漏掉
    反初始化，线程退出时引用计数不归零。
  - `RPC_E_CHANGED_MODE`（线程已用不兼容套间模型初始化）→ 明确返回 `unavailable`，文案指出
    套间冲突；**本次调用未增加引用计数，绝不反初始化**。
  - 其他失败（`E_OUTOFMEMORY` / `E_FAIL` 等）→ 明确失败，不反初始化，也不继续识别。
- `ComGuard` 保持 RAII：声明在引擎/位图对象之前，作用域退出先释放 WinRT 对象、最后反初始化；
  初始化失败直接返回 `Err`，不进入识别流程。

### 解码前内存闸门

- 顺序为：读文件 → `image::png_dimensions`（只解析签名 + IHDR 宽高，24 字节内）→ 预算判定 →
  通过后才 `decode_png_rgba` → `scale_for_ocr` → 启动引擎。
- 双闸门：像素数 ≤ `OCR_MAX_DECODE_PIXELS = 24M` **且**估算字节 ≤
  `OCR_INPUT_BUDGET_BYTES = 448 MiB`。估算覆盖：解码 RGBA（4 字节/像素）、缩放输出、
  `DataWriter` 缓冲、`SoftwareBitmap` 副本（按缩放后像素 ×4×3）与引擎/双语言固定开销 64 MiB。
  依据是本机实测 3000×2000 峰值约 101 MB，按比例放大到 24M 像素约 400 MB，取 448 MiB 闸门；
  这是本机定值，不宣称适用于所有设备。
- 超限返回 `status = "too_large"` / `code = "image_too_large"`，**不启动引擎**，前端提示
  「图片过大…请截取需要的局部后再识别」，与「没有识别到文字」（`empty`）严格区分。
- 不能按文件字节判断：纯色/低熵 PNG 可以只有几十 KB 却解出数百 MB，只有 IHDR 才是真实尺寸。
- 超限在 `BusyLease` 作用域内提前返回，配额与进行中登记由 Drop 释放，不留半完成结果。

### 缓存与删除联动

- 保留 `item_id + content_hash` 键与 16 条 LRU 上限；控制面拆成「缓存校正」与「失效代数推进」
  两件事，避免互相绑定：
  - `invalidate_items(&[String])`：移除指定条目并推进 `epoch`（单条删除）；
  - `clear_cache()` / `Cache::clear()`：清空全部条目并推进 `epoch`（保留的兜底入口；
    清空历史自 2026-11-29 起改走 `retain_existing`，保留条目识别结果可复用）；
  - `retain_existing(&Db, deleted)`：整组删除 / 过期清理后的校正。`deleted` 为真时**先**推进
    `epoch`，再按「条目仍存在且内容哈希未变」淘汰快照内条目（≤16 条）；`deleted` 为假（没有
    实际删除）不推进代数，避免无谓失效。
- 接入真实删除路径：
  - `clipboard_delete_items` → 仅 `report.deleted > 0` 时 `invalidate_items(ids)`；
  - `clipboard_delete_group` → `retain_existing(&Db, report.deleted > 0)`；
  - `clipboard_clear_history` → `retain_existing(&Db, report.items > 0)`（2026-11-29 起
    清空豁免收藏/置顶条目，保留条目的识别结果可复用；实际删除时仍先推进代数）；
  - `clipboard_cleanup` 与维护线程 300s 自动过期清理 →
    `retain_existing(&Db, report.items_deleted > 0)`。
- 迟到任务不回写：识别**开始时（查条目之前）**记录 `epoch`，写回时 `put_if_epoch` 校验；期间
  发生删除/清空/清理导致代数变化，结果直接丢弃。即使缓存为空，真实删除也会推进代数，覆盖
  「缓存为空 + 识别在跑 + 删整组/过期清理」的窗口，已删条目不会在缓存中「复活」。
- 数据库边界：`retain_existing` 先在缓存锁内快照条目 id，出锁后逐条做 `store::content_hash`
  短查询，再进锁校正；**数据库读取失败时整体丢弃缓存并推进代数**（无法确认旧内容安全，
  不能假定旧缓存仍然有效）。删除/清空先由 store 完成，store 返回错误时不调用失效逻辑，
  不伪造删除成功。
- 锁与数据库：快照与校正之间不持有数据库锁，不引入跨请求的长生命周期 DB 锁；不改 OCR 对外
  命令接口，不新增轮询。
- 日志只记录失效动作与条目计数，不记录条目正文、已删图片的识别文本。
- 2026-11-04 更正：第二轮曾把 `Cache::retain_existing` 改成「校正时总是自增代数」；第三轮拆分后
  **校正本身不自增**，由删除路径传入的 `deleted` 标志负责推进。这样既能覆盖空缓存下的迟到
  写回，又不会在「没有实际删除、只是校正」时误伤在跑任务。

### 取消与保证边界

- 确定性取消：`OcrService::active_request()` 暴露当前已登记的 `requestId`（登记发生在读文件/
  解码/调用引擎之前），测试以它为同步点，命中后取消必然早于引擎完成；不靠 sleep 猜测节奏。
- 取消只匹配 `requestId`，错误 id 不影响其他任务；取消/超时/失败都会关闭 `SoftwareBitmap`、
  丢弃结果、释放配额与登记。
- **保证边界**：`IAsyncOperation::Cancel()` 只是请求取消，WinRT 内部识别计算不保证在调用返回时
  立刻停止；「前端丢弃迟到结果」不等于「后台计算已停止」。可保证的是：调用方不等待完整结果、
  不缓存不完整结果、配额已释放、可立即开始下一次。

### 自动 OCR 暂缓

- `clipboard_ocr_auto` 设置键与 v32 迁移保持原样（默认 `false`，历史值不删除、不改写）。
- 采集热路径**没有**自动识别调用：即使历史库里该键为 `true`，复制图片也只入库、不触发 OCR；
  识别只由用户在图片详情中手动触发。设置页开关本轮置为不可操作并显示
  「待开发，目前仅支持手动提取文字。」

## 十一、2026-11-28 隐私授权与缓存生命周期（专项治理）

### 授权与配置收敛

`clipboard/consent.rs` 定义 `ConsentRecord { version, state, scopes, decidedAt, source, prior }`，
持久化在 `application_settings["clipboard_consent"]`，当前 `version=1`。

| consent state | 含义 | 采集 |
|---|---|---|
| `pending_new` | 全新安装，尚未决定 | 否 |
| `pending_upgrade` | 旧版本升级，等待一次确认 | 否 |
| `granted` | 已授权（范围见 `scopes`） | 由 enabled/paused 再决定 |
| `declined` | 用户拒绝 | 否（历史保留） |
| `revoked` | 授权后撤回 | 否（历史保留） |

解析规则全部 fail-closed：缺失、非法 JSON、未知版本、`version>1`、`granted` 但 `text=false`
均视为不可采集；非 `granted` 记录若残留 scopes 会被清空后才使用。
`ClipboardConfig` 把 consent 与普通设置一起解析：

```
capture_allowed = config.error.is_none() && consent.state == granted && enabled && !paused
kind_allowed(kind) = capture_allowed && scopes 中对应种类允许（image→images, files→files,
                     html/rich_text→html, 其他→text）
```

- `db::seed()` 每次打开库都幂等补写 `pending_new`/`pending_upgrade`，**不覆盖已有记录**
  （含损坏记录），不改用户开关、不删历史。
- 全新安装写 `enabled=false, paused=false`；旧库（< v7 基线）仍写 `true,true` 并标
  `legacy_upgrade_paused`，由升级确认恢复原偏好。
- 修复配置（`repair_clipboard_tx`）遇到 `error.kind == Consent` 只返回 Ok、不写设置：
  修复不能代替知情同意。
- `apply_config(capture_allowed, enabled, paused)` 四维收敛：未授权只回收采集线程；
  暂停回收监听/维护但保留粘贴；停用才取消粘贴。
- `clipboard_status` 输出 `unauthorized`、`captureState`
  （`unauthorized|config_error|disabled|paused|active|not_running`）、
  `consent{state,version,requiredVersion,scopes,decidedAt,source,needsDecision,upgradeReview,prior}`。
  前端 `deriveMonitorStatus` 以未授权为最高优先级，不再把它折叠成「已暂停」。

### 授权写入边界

`clipboard_consent_decide(state, action, scopes?, enable?)` 在单个事务内写 consent 记录 +
`clipboard_capture_images/files/html` + `enabled/paused`，然后：
`apply_config` → `tracing::info`（只含状态/布尔）→ `security_audit::record` →
`emit_changed("consent")` → 返回最新 status。`grant` 必须含文本；`pending_upgrade`
沿用 `prior.enabled/prior.paused`；`decline/revoke` 关闭采集但**不删历史**。
设置命令侧再次校验：未授权时拒绝把图片/文件/HTML 范围置 true；首次开启加密要求自检通过
且已有恢复材料标记或风险确认。

### 预览缓存加密与删除

`store::preview_data_url(db, root, item_id, require_encryption)`：

- `require_encryption` 由当前 `clipboard_encrypt_history` 决定，命令层读取后传入；
- 命中缓存但要求加密而缓存不是 `TDCLv1` 容器 → 删除后重建；
- 写缓存加密失败/缺 CEK → **不落盘**，只返回内存预览，记
  `CLIPBOARD_PREVIEW_CACHE_PLAINTEXT_BLOCKED` 诊断事件；
- 加密关闭时仍允许明文缓存（与迁移前行为一致）。

删除路径不再依赖 5 分钟孤儿扫描：

| 路径 | 立即动作 |
|---|---|
| `delete_items` | 引用安全删文件 + `remove_preview_caches`（`cache_removed/cache_failed` 计数） |
| `delete_group` | 事务返回候选 id 与保留的共享条目；删自身预览，保留共享条目的缓存 |
| `cleanup`（保留期/配额） | 先删被删条目的预览，再跑孤儿扫描兜底 |
| `clear_history` | 清条目/资产 + 预览 + transient + 孤儿文件 |
| 删除 IO 失败 | 计入 `cache_failed` 并 `warn!`，前端可重试；不伪造成功 |

### 加密自检与恢复材料

`secure.rs` 新增：

- `self_check(db)`：确保信封存在 → 校验可用 → 字段加密/解密往返；任一步失败返回失败原因；
- `crypto_status(db)`：只读返回 `envelopeExists/envelopeUsable/roundtripOk/kek/version/createdAt/
  recoveryIssuedAt/recoveryRiskAckedAt/scope`，不创建信封；
- `mark_recovery_issued(db)`：备份成功写出且返回一次性恢复密钥后写时间戳（失败只 warn）；
- `mark_recovery_risk_ack(db)`：用户明确接受「无恢复材料、丢失不可恢复」；
- `require_encrypted_blob` 取代原 `maybe_encrypt_blob`，**删除明文降级入口**。

首次开启 `clipboard_encrypt_history` 的写前条件：自检通过 **且**
（`recoveryIssuedAt` 或 `recoveryRiskAckedAt` 至少一个）。加密写入失败一律返回错误，
绝不改写为明文。

