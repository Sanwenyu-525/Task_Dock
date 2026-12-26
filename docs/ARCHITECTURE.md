# Task Dock 架构说明

## 阅读导航

不要默认整篇加载。先 `rg -n '^#{1,3} ' docs/ARCHITECTURE.md`，再读目标模块和相关安全/数据章节。
职责见「二」、数据/备份兼容见「三」、安全见「四」；工作台、文件操作、移动端等专题在后部独立标题下。
模块专题入口见 [文档索引](README.md)，重要取舍见 [ADR](adr/README.md)。日期/版本段落含演进记录，
当前实现须核对代码；历史测试数字不能证明当前通过。修改时更新归属规则，不继续把验收流水追加进总览。

## 开发边界

修改相关模块前必须核对以下约束及对应模块章节；这里记录变更规则，不代表本轮已验证实现。

1. **分层与入口**：UI 不直接访问数据库，React 不直接调用 Win32；业务 IPC 经 `src/lib/bridge.ts`，
   导航经 `src/lib/navigation.ts`。参数 camelCase，新增命令同步前端类型与 Rust 签名。
2. **数据库与兼容**：只在 [MIGRATIONS](../src-tauri/src/db/migrations.rs) 末尾追加，不改已发布迁移；
   新设置项同步 `db::Settings` / `ALLOWED_KEYS`，新表登记 [BACKUP_TABLES](../src-tauri/src/commands/backup/schema.rs)。
   DB schema、备份 manifest 版本、命令签名与设置键是公开契约；变更说明兼容范围、迁移及旧数据/旧备份处理结果。
3. **Agent 管线**：事件进入 `agents/pipeline.rs` 有界管线；waiting/failed/completed 不得合并或静默丢弃，
   过载返回可重试错误；`origin` 由服务端判定。禁止无界队列、同步阻塞写库及事务内广播。
4. **剪贴板**：Win32 访问只在 `clipboard/platform.rs`；三线程 + 有界队列，丢弃必须计数。
   `ACCESS_LOCK` 串行化、锁内比较后才写入，绝不覆盖用户新复制；配置 fail-closed。
   日志与事件不记录正文、完整图片、文件路径或密钥；完整边界见「四、安全设计」及 [剪贴板索引](clipboard/README.md)。
5. **窗口**：保留贴边吸附、位置恢复、DPI 换算与多显示器收敛；保存矩形前验证可见性。
   HWND/PID 只作运行时身份，绝不落库。
6. **异步生命周期**：后台任务、轮询、订阅、定时器必须可取消、有超时、有上限、可回收；
   不留重复监听器或永不停止的轮询。
7. **前端**：UI/Token/弹层规则见 [前端架构 §5](architecture/FRONTEND_ARCHITECTURE.md#5-ui-与样式约束)。
   页面经 `featureRegistry` 登记、`FeatureView` 首次可见加载，禁止导航/外壳静态 import 页面组件。
   新增功能按 [按需加载 §9](ON_DEMAND_LOADING.md#9-新增功能检查清单强制) 核对代码/数据/服务初始化、离开处理、资源释放与预加载；隐藏入口不等于停止常驻服务。

## 一、总体架构

```
┌──────────────────────────────────────────────────────────────┐
│  React 前端（src/）                                            │
│  TitleBar · MinimalView · CompactView · FullView              │
│  Zustand stores ── 类型化桥接层 lib/bridge.ts                   │
│     · 任务 Store    · Agent Store    · 设置 Store               │
│     · 贴边吸附 hook · 窗口持久化 hook                            │
└──────────────────────────┬───────────────────────────────────┘
                           │ invoke / emit（Tauri IPC）
┌──────────────────────────▼───────────────────────────────────┐
│  Rust 后端（src-tauri/src/）                                   │
│                                                               │
│  commands/        前端命令层（tasks / agents / settings / data / system /    │
│                   actions / workspace / context / clipboard）——输入校验     │
│        │                                                      │
│  db/               SQLite（rusqlite bundled）                  │
│    · 连接管理 · 版本迁移（PRAGMA user_version，见 MIGRATIONS）· 设置存储   │
│                                                               │
│  scheduler.rs      提醒调度引擎（1s 粒度，不依赖前端窗口）        │
│    · 到期触发 · 休眠唤醒补偿 · 重复任务推进 · 去重                │
│                                                               │
│  agents/           AI Agent 状态接入层（只观测，不导航）           │
│    · AgentHub     统一事件总线：校验→状态机→持久化→通知→广播     │
│    · Adapter      mock / file_drop / http_ingest（可扩展）      │
│    · codex.rs     Codex 生命周期钩子安装器                      │
│                                                               │
│  navigation/       统一导航系统（v0.4）                          │
│    · router       L1 启动→L2 唤醒→L3 打开→L4 会话恢复，         │
│                   按偏好降级并如实标注验证级别                    │
│    · app_discovery 软件发现（开始菜单/注册表/UWP/常用路径）      │
│    · window_manager 顶层窗口枚举 + 焦点控制（EnumWindows 等）    │
│    · target_resolver 目标持久化 + 任务关联 + 导航日志            │
│    · agent_navigation Agent 跳转能力（证据化）                  │
│                                                               │
│  clipboard/       智能剪贴板（v0.5，详见 docs/clipboard/）        │
│    · platform     Win32 监听/读写/快照/SendInput（唯一平台层）    │
│                   三线程 + 有界队列 + 锁内序列号校验               │
│    · engine       类型判定/哈希/敏感过滤/HTML 清洗/分组决策       │
│    · store        SQLite 持久化、资产文件、去重、清理             │
│    · paste        逐项状态机、分类型间隔、收尾、取消/继续、保护    │
│    · agent_bridge 本地 Agent 导入包（不上传、不自动发送）         │
│                                                               │
│  actions/         行动中心读模型（v0.5）                          │
│    · 只读 agent_events/runs/tasks/关联表，600 条扫描窗口          │
│    · 合并高频事件、分类/优先级、覆盖度；授权为关键词推断并标注     │
│                                                               │
│  workspace/       工作现场快照与恢复（v0.5）                     │
│    · 只存窗口标题/类名/exe、文件路径、URL；不存 HWND/PID          │
│    · 顺序恢复（默认 350ms 间隔，可取消），逐项验证级别             │
│                                                               │
│  quick_capture/   全局快速捕获（v0.7）                        │
│    · 常驻 capture 窗口、热键 toggle、定位与焦点恢复           │
│    · 单事务幂等提交、草稿、收集箱读写（SQLite v17）           │
│                                                               │
│  nlp.rs / recurrence.rs   中文自然语言解析 · 重复规则计算         │
│  lib.rs            窗口/托盘/热键/自启动装配                    │
└──────────────────────────────────────────────────────────────┘
```

设计原则：**UI、业务逻辑、存储、Agent Adapter 四层分离**。前端不直接访问数据库，
Agent 逻辑不写入 UI，Adapter 只产生事件、不感知存储。

## 二、模块职责

### 1. 数据层（db/）
- `Db`：单写连接 `Mutex<Connection>` + 3 个只读连接（WAL `query_only=ON`，round-robin）。
  读路径走 `with_read`，不占写锁；锁中毒时自动恢复。
- 迁移机制：`MIGRATIONS` 数组按 `PRAGMA user_version` 顺序应用，新增版本只追加不修改。
  - 2026-11-12 v47：修复历史库 `shelf_file_ops.op` 的单值 `CHECK (op IN ('move'))`。这类库由
    早期构建写入，`user_version` 已是 46，现行源码虽已改成 `('move','copy')`，但历史迁移不会
    重放，复制投递写日志必然触发 CHECK 失败。v47 在单事务内重建表、逐列复制未完成日志并恢复
    `idx_shelf_file_ops_created`；无法解释的 op/phase 会让迁移整体回滚（`user_version` 不变、
    不丢行）。新库同样重建一次，结果等价。诊断事件与错误码见
    [DIAGNOSTICS.md §21](DIAGNOSTICS.md#21-文件投递业务失败记录与旧库兼容2026-11-12)。
  - 2026-11-14 v52 / v53：v52 增加 `shelf_tags` 与 `shelf_items.content_hash/image_hash`
    （标签与去重提示，不做自动合并）；v53 增加 `shelf_trash`（删除撤销的 JSON 快照，
    整行 + 标签 + 项目/任务关联）。软删除只从 `shelf_items` 删行，托管副本与缩略图在
    7 天保留期内不删除；`shelf_trash` 属于本机瞬时状态，备份写入空 section。
    详见 [shelf/README.md §13](shelf/README.md#13-选择拖拽与删除撤销2026-11-14)。
- 设置存储：`application_settings` 键值表 + `Settings` 强类型视图（`#[serde(default)]` 兜底）。
  - 2026-11-04：反序列化失败改为逐键定位（`salvage_invalid_settings`），仅类型损坏的字段
    各自回退默认，其他合法设置与数据库原始值不变；剪贴板安全配置继续 fail-closed；诊断只记录
    键名不记录值；读取不写库、无迁移。详见 `tmp/acceptance/navigation-blank-screen/reverify-report-20261104.md`。
- WAL 模式 + `busy_timeout`，外键约束开启；v0.5 补充事件/通知/轮次/会话查询索引。
- 读延迟诊断：调用数、平均耗时、≥100ms 慢查询计数（`read_stats()`）。
- 事件保留：仅清理 `running`/`idle`，先归档 JSONL 再分块删除；受保护状态永不自动删除。
  详见 [PERFORMANCE_ARCHITECTURE.md](PERFORMANCE_ARCHITECTURE.md#5-sqlite-读写与保留)。

### 2. 提醒调度（scheduler.rs）
- 独立 tokio 任务，**每秒按挂钟时间**比对 `task_reminders`，与前端窗口是否打开无关。
- 休眠/唤醒：不做定时器累加，每次 tick 重新查询「到期且未触发」，唤醒后自然补触发。
- 过期补偿：超过 `overdue_grace_hours`（默认 24h）的提醒只记历史不发通知，避免远古提醒轰炸。
- 去重：`UNIQUE(task_id, occurrence)` + `fired` 标志 + 通知历史唯一约束，三重保障。
- 重复推进：仅「截止」类提醒触发推进，删除旧未触发提醒并生成下一轮；**不改变任务完成状态**。
- **通知限频（v0.5）**：一个 tick 内到期的提醒**不再逐条弹系统通知**——本轮全部到期项先收集起来，
  一次性交给 `AgentHub::notify_reminder_popups`，与 Agent 事件共用**同一个** `NotifyGate`
  窗口预算（跨批次生效）；多条提醒合并为一条「任务提醒汇总」，
  等待/失败类通知优先占用额度；UI 广播也合并为一条 `reminder-fired`（携带 `task_ids`）。
  `notify_reminder` / `notify_muted` 开关对提醒与 Agent 通知分别生效。
- **通知可靠性修订（2026-11-02）**：
  - `NotifyGate` 改为**双额度限流**：等待/失败/断连等关键通知与完成/提醒等普通通知各持
    一份独立的 `burst_max` 窗口额度。普通通知（跨批次）刷满自己的额度后，关键通知仍能弹出，
    不再被挤进摘要；两类额度均有上界（每窗口最多 2×burst_max 条弹窗）。
  - **业务状态与弹窗权限分离**：`fire_reminder_core` 只要领取成功且任务存活即返回
    （`FiredNotify.popup=false` 表示只记历史不弹系统通知）。静音/关闭提醒时
    `reminder-fired` 广播照常发出（前端任务状态及时刷新）、重复任务照常推进、
    通知历史照常入库——静音只影响打扰行为。
  - 停靠胶囊的 Agent 异常提示音受三层开关约束：`agent_alert_sound`、`notify_muted`、
    `notify_agent` 任一关闭即不发声（胶囊声音不绕过通知总开关）。
    **更正（2026-11-04）**：v0.13 起提示音与 TTS 改由统一音频服务调度，开关为
    `audio_sound_enabled` / `tts_enabled`，只服从 `notify_muted`，**不再受**系统通知显示开关
    `notify_agent` / `notify_reminder` 影响；单事件开关与缓存策略见
    [docs/audio/audio-notifications.md](audio/audio-notifications.md)。旧
    `agent_alert_sound` 仅作为兼容键读取，`false` 映射为关闭 waiting/failed 提示音。
    **补充（2026-11-04 第二轮）**：`audio-event` 一律 `emit_to("main", ...)`，只由主窗口的
    唯一音频服务消费，停靠胶囊/通知窗/微件窗不订阅、不重复播；提醒过期策略与弹窗分离——
    超出 `overdue_grace_hours` 的提醒仍入库并推进重复任务，但不再发声（`FiredNotify.audio=false`），
    `notify_reminder=false` 只关弹窗、不关声音。
  - OS 通知发送失败从 `debug` 升为 `warn` 日志（含错误原文），结果可通过
    `notification_stats()`（attempted/succeeded/failed）复核；失败不影响通知历史提交，不重试。

### 智能日程提醒 2.0（2026-11-03）

- **快速提醒**：任务页快捷入口（5/10/15/30 分钟、1 小时、自定义时/分，校验 1..=1440 分钟），
  复用 `tasks` + `task_reminders` 持久化；只存绝对 `remind_at`，**不把剩余秒数写库**。
  2026-11-12：入口收进任务页工具行「更多操作」菜单（`QuickReminder` 支持受控 `open/onClose`），
  不再常驻占一行；创建与校验逻辑未变。
- **进行中的提醒**：任务页默认折叠为单行摘要（标题 + 条数 + 最近一条倒计时），展开后才渲染
  条目；切到专注/统计视图时组件**隐藏但不卸载**（`hidden` prop），保留已取回的 items 与展开
  状态，避免返回列表时列表高度二次变化（滚动位置因此能精确恢复）。
- **倒计时**：前端页面级共享时钟（`useSyncExternalStore` + 模块级订阅集合，首个订阅启动 1s
  interval、最后一个退订释放），只用绝对时间换算；>1h 显示「时:分」，≤1h 显示「分:秒」。
- **撤销任务完成（2026-11-18）**：任务列表、胶囊和开发工作台调用 `undo_task_completion({ id, updatedAt })`，携带完成命令返回的版本。事务只重开该版本的已完成任务，并同步完成记录与提醒。任务已修改或已重开时返回 Conflict。完成时会用完成时间标记当时仍待触发的提醒。撤销同一版本时原地恢复这批提醒，保留延后时间与已经触发的历史；显式重开已编辑任务时按当前计划重建。新增 IPC，Breaking Change: No。旧客户端仍可调用原有 `toggle_task`；新版撤销入口需要配套后端。数据库无需迁移。
- **延后**：`snooze_reminder_inner` 在单事务内先读「未触发行」再条件更新，保留 `kind` 与
  `occurrence`；与调度器 `UPDATE ... WHERE fired=0` 领取串行化。已完成/已取消任务显式拒绝
  （不补建幽灵提醒）；无未触发提醒时补一条 `custom`，并返回 `inserted_id` 供撤销。
- **撤销**：`undo_snooze_inner` 以 `(id, snoozed_to, fired=0)` 版本约束恢复原时间；再次延后、
  编辑或触发后旧撤销自动失效；`inserted_id` 只在本次补建且仍未触发时删除。
- **通知联动**：任务提醒通知带 `ref_id`（任务 id），卡片提供「查看任务 / 稍后提醒（10 分钟）/
  完成任务」，全部走真实命令；系统通知无按钮时由应用内通知窗口降级。触发时若
  `remind_at != occurrence`，body 标注「（已延后）」。
- **重复规则**：新增 `by_setpos`（1..=5 第 N 个，-1 最后一个）。工作日 = `weekly` +
  `by_weekday=[1..5]`（自然周，不接节假日 API）；「每月最后一个工作日」= `monthly` +
  `[1..5]` + `by_setpos=-1`。monthly 以锚点月为相位按 `k*interval` 步进，修复「每两个月」退化为每月。
- **旧数据兼容**：`by_setpos` 可空，旧规则读回为 null 且行为不变，不静默改写旧设置。

### 工具面板后端复用与 list_tasks limit（2026-11-04）

- 停靠坞四个工具面板与收集箱 Lite 全部复用既有命令与 Store（`list_tasks`/
  `create_task`/`toggle_task`、`agent_snapshot`、`nav_list_targets`/`nav_navigate`、
  `quick_capture_list`/`quick_capture_state`、`clipboard_view`/`clipboard_status`），
  未新增第二套持久化、Agent 监控器或导航引擎。
- 例外（v35，收集箱「文件投递」）：新增 7 个 `shelf_drop_target_*` /
  `shelf_drop_to_directory` 命令与 `shelf_drop_targets` 表，用于「把拖入的文件直接
  落到用户配置的真实目录」。它复用 `shelf/fsops.rs` 的复制/移动/冲突/校验实现，不建
  第二套文件管理系统，也不向暂存架写记录；Webview 拖放事件由 `src/lib/fileDrop.ts`
  单一订阅并仲裁所有权，避免暂存架与胶囊互抢事件。详见 `docs/shelf/README.md` §12。
- `list_tasks` 的 `TaskFilter` 新增可选 `limit`（u32，1..=200，越界收敛；缺省行为
  完全不变），在 filter+sort 之后应用 SQL LIMIT；胶囊任务 Lite 传 `limit: 12`，
  完整页不传保持全量。
- `list_tasks` 的 `view` 新增 `due_today`（本地今天 0 点 ≤ due_at < 本地明天 0 点）
  与 `scheduled`（due_at IS NOT NULL），`sort` 新增 `completed`（completed_at DESC，
  NULL 殿后）。既有 view/sort 分支行为不变。胶囊任务 Lite 的分段因此各自按真实条件
  查询：全部 = status=all + sort=created、待办 = status=pending + sort=due、
  今日 = view=due_today + status=pending、日程 = view=scheduled + status=pending、
  已完成 = status=completed + sort=completed；后端先过滤/排序再 LIMIT 12，
  修掉「20 条逾期占满前 12 条、今天到期项被截断」的误判。
  （2026-11-04 补充：`sort` 再新增 `scheduled`（未逾期/未来在前、逾期在后，组内仍按
  due 升序）；胶囊「日程」改用该排序，成员定义不变——逾期仍属日程，只调整顺序，
  避免逾期积压把今天与未来计划挤出 LIMIT 12。）
- 胶囊分类栏小 Agent 入口由「收集箱」取代：`RAIL_CATEGORIES =
  ["tasks","inbox","clipboard","apps","roadmap"]`，顶部状态球仍打开 Agent 面板
  （`CapsuleCategory = RailCategory | "agents"`）；收集箱 Lite 复用
  `quick_capture_list("inbox",8,0)` + `quick_capture_state`，事件刷新共用
  App 层既有的单条 `quick-capture-created` 监听。
  （2026-11-07 新增 `roadmap`「规划中心」Lite 面板：复用一个 `usePlanningStore`，
  展示当前项目功能 / 步骤勾选，重型编辑仍进完整规划中心；为容纳第 5 个分类，
  轨道外框 400→446，容器垂直 404×446 / 水平 446×504，三端同步见
  `docs/ui-themes/13-capsule-redesign.md` §十八。）

### 3. Agent 接入层（agents/）
- 统一接入管线（`pipeline.rs`）：HTTP / 文件投递 / Hook CLI / 插件桥接 / Mock 的事件
  先进入有界队列。队列容量、批大小、合并窗口可配置；队列满时关键状态返回可重试错误
  （`Overloaded`），`running` 按轮次键合并或显式采样；单消费者一个事务一批写入 SQLite。
- `ingest_core` 是事务内状态机（可在内存库测试），事务内完成：
  1. 校验（来源已注册且启用、ID 字符集、长度上限、时间格式）；
  2. 会话 upsert（`agent_sessions`，按 source+external_id 唯一）；
  3. 轮次状态机（`agent_runs`：running/waiting → completed/failed/disconnected，记 ended_at）；
  4. 事件流水（`agent_events`，仅元数据）；
  5. 状态跃迁通知（waiting/completed/failed，按 run+state+序号去重）。
- **历史补录（2026-11-07）**：事件时间比受理时间早超过 5 分钟（`BACKFILL_MAX_AGE_MINUTES`）
  视为离线积压重放（Hook 文件兜底 / spool 重放的旧事件）：仍写事件流水与轮次历史，
  活跃状态（running/waiting）按失联语义落为 `disconnected`，但**不产生桌面通知/语音**，
  也不写通知收件箱，因此不会在启动后把几小时前的积压逐条弹成新通知、再被 stale 清理
  补一遍「连接中断」。5 分钟窗口内的延迟事件保持原有实时语义。
  积压停止 3 秒后（`BACKFILL_DIGEST_QUIET`）只弹**一张**「离开期间补录」摘要卡
  （复用 `digest` 摘要模板：会话数 / 完成 / 失败 / 等待 / 事件数，动作只到通知中心），
  并写一条通知历史；关闭 Agent 通知或静音时整批丢弃，不消耗弹窗额度。
  真实终态（completed/failed）之后的积压活跃事件仍落独立轮次，保留多轮历史。
- 提交后副作用每批只执行一次：一次前端广播、一次托盘刷新、聚合桌面通知
  （≤3 条弹窗 + 摘要），绝不放进事务。
- **桌面通知展示（2026-11-03）**：放行的弹窗优先送入独立常驻通知窗口
  （`notification_window.rs`，label `notification`：透明、无焦点 `WS_EX_NOACTIVATE`、
  光标所在显示器工作区右下角、前端六状态液态玻璃模板渲染、`fit` 回传收放高度、
  空栈自动隐藏）；窗口不存在或发送失败才回退 WinRT toast（两路互斥，不重复展示，
  历史入库与展示成败无关）。执行中（`agent_running`，running 首跳，occurrence 幂等）
  /等待/完成/失败/断连/提醒共用同一骨架模板；等待卡支持「稍后提醒」（内存暂存、
  调度器每秒到期重放）；用户点击「查看详情/通知中心」才激活主窗口并跳转标签页。
  多窗口能力清单见 `src-tauri/capabilities/`（通知窗口需 `core:event:default`）。
  **轮次协议与展开同步（2026-11-04）**：`notification-show` 载荷为
  `{ round, cards }`，每批通知分配唯一轮次；前端 `fit_notification_window`
  原样回传 `round + seq`，后端只接受当前轮次且序号单调递增的请求，迟到/乱序的
  上一轮尺寸请求直接丢弃；`hide_notification_window` 同样携带 `round`，若在途
  期间已有新批次则忽略隐藏，避免丢通知。fit 返回工作区/最大高度钳制后的
  `applied` 高度，前端据此判定 WebView 视口就绪并把超出内容交给栈内滚动。
  展开详情不会先于窗口长高而可见：详情先以零高度影子节点参与测量，窗口达到
  目标高度且视口同步后再进入正常布局并播放入场动画（400ms 超时安全退化）。
- 过期清理：超过 `stale_run_minutes`（默认 15min）无更新的活跃轮次 → `disconnected`，**不推断任务成败**。
- 事件保留（`retention.rs`）：启动 20s 后运行一次、此后每 6 小时；默认保留 30 天或
  最多 20 万行，仅 `running`/`idle` 可清理，归档失败则中止删除。
- Adapter trait：`spawn(Box<Self>, Arc<AgentHub>)`，新增 Agent 只需新增一个 Adapter。
- **v0.5 最终可靠性补强（2026-10-30）**：
  - **来源可信分类（origin）**：`EventOrigin{Real,Selftest,Benchmark,Mock,Manual}` 由**服务端**判定，
    只依据三个客户端无法伪造的输入——来源注册表的 `category`、摄取入口判定的 `Transport`、
    以及保留的自测会话前缀。事件载荷里**没有** `origin` 字段，客户端声明的 `transport` 会被忽略；
    `agent_events / agent_sessions / agent_runs / agent_instances / notification_history`
    都落 origin 列（迁移 v12），压测来源 `bench` 由服务端注册为隐藏来源。
    只有 `Real` 能改真实状态、进入行动中心、产生系统通知；非 real 轮次不参与失联判定。
  - 事件顺序：`submit` 在入口、任何等待之前分配全局 `ingest_seq`；消费者把主队列与合并缓冲
    稳定排序后统一落库；waiting/failed/completed 等关键状态形成合并屏障；数据库层用
    `last_ingest_seq` 与 `last_event_at` 阻止终态被迟到 running 回退。
  - 退出：`QUIESCING → DRAINING → STOPPED`；排空队列、合并缓冲与在途事务。超时把未落库事件
    原子写入 spool（`.tmp` + fsync + rename），重启幂等重放，并在报告中区分
    `spooled_events` 与 `unsaved_events`，不伪报持久化。
  - 文件投递：目录上限 5,000 文件 / 256MiB、单文件 8MiB、单轮读取 16MiB / 1,000 事件；
    关键状态预留 250 文件 / 16MiB；失败隔离到 `failed/`，不删除他人文件。
- **历史分页（2026-11-05，P1-02）**：实时快照 `snapshot_query` 仍只取最近 200 个会话 /
  300 个轮次，用于监控树与状态聚合；历史数据不再由快照承载。`agents/history.rs` 提供
  keyset 分页（会话 `last_seen_at DESC, id DESC`；轮次 `updated_at DESC, id DESC`）
  与独立 `COUNT(*)`：命令 `agent_history_sessions`（来源/实例/状态/关键词筛选、
  按会话 ID 定位）、`agent_history_runs`（会话内轮次，默认排除实时轮次）、
  `agent_history_session`（精确定位）。迁移 v36 只追加复合索引，不改表与数据；
  游标由后端签发，非法游标返回校验错误。前端历史分区/搜索结果/轮次展开均按需调用，
  与实时快照刷新分离；通知定位在快照未命中时改用 `agent_history_session` 按会话 ID
  定位，再展开真实来源/实例分区（未知实例不伪造）。
- **历史入口与实时口径（2026-11-05，Round 3）**：
  - `agent_history_groups({ sourceId })` 用一条分组 `COUNT` 返回来源下每个真实实例
    （含快照中已消失、历史仍存在的实例）与「未关联实例」的历史会话数，供监控树补出
    历史入口；只含实例标识与计数，不加载历史明细；`truncated` 表示超过分组上限
    （确定序返回：计数降序 + 实例键/实例行 ID，2026-11-06 Round 4；截断时界面提供
    「搜索历史记录」入口，关键词搜索与按 ID 定位不依赖分组，可访问被截掉分组的
    全部历史；展开的历史分区另有「有新的历史记录 · 更新」轻量提示，事件合并去抖后
    仅做 `limit=1` 头部探测，不轮询、不自动刷新）。
  - `agent_history_sessions` 默认 `include_live=false`，在 SQL 中按轮次语义排除实时
    会话（存在 `origin='real'` 且 `running`/`waiting`，或 1 小时内
    `failed`/`disconnected` 的轮次），与前端 `liveState` 同一口径；`agent_history_session`
    定位使用 `include_live=true`。`COUNT(*)` 与分页在同一读事务内执行，保证总数与页
    内容一致；隐藏来源（`hidden=1`）不进入历史查询/分组/关键词搜索。
  - `agent_history_sessions` / `agent_history_runs` / `agent_history_session` /
    `agent_history_groups` 均为 async 命令，数据库工作经 `spawn_blocking` 执行，
    不阻塞 Tauri 主线程；前端分组查询 150ms 去抖，历史查询不轮询。

- 性能设计与边界见 [PERFORMANCE_ARCHITECTURE.md](PERFORMANCE_ARCHITECTURE.md)。

### 4. Adapter 清单
| Adapter | 机制 | 状态 |
|---|---|---|
| MockAdapter | 内置模拟会话（UI 明确标注「模拟」） | 已实现，默认开启 |
| FileDropAdapter | 轮询 `%APPDATA%/com.taskdock.desktop/agent-inbox/*.json`（大小/数量/重试上限） | 已实现，常开 |
| HttpIngestAdapter | 127.0.0.1 HTTP + Bearer + 并发/超时/64KB 上限 + 429/503 重试提示 | 已实现，可配置 |
| Codex 钩子 | 原生 Hook CLI（`task-dock --agent-hook`）+ HTTP 优先、文件兜底 | 已实现，已用真实 Codex 会话验证（自动事件落库） |
| DSH 插件 | 宿主 **profile bundle**：`package.json` 声明 `dsh.bundle.patch` + 安装到 `<profile>/node_modules/` + 登记进 `dependencies` 与 `dsh.profile.bundles` | 已实现，已用真实 DSH 会话验证（`[task-dock-bridge] loaded`） |
| OpenCode 插件 | 宿主插件桥接：有界队列、2.5s 超时、running 合并、指数退避 | 已实现，已用真实 OpenCode 会话验证（自动事件落库） |
| Qoder / WorkBuddy | 官方接口未核实 → stub 来源，通过通用接入上报 | 未验证（见 AGENT_ADAPTERS.md） |

> **DSH 安装形态的坑（2026-10-30 验收发现并修复）**：`~/.dsh/plugins/` 只是**客户端**插件位，
> 把包放进去宿主不会加载。DSH 的宿主插件必须以 **profile bundle** 形式安装：
> `package.json` 声明 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`，包放进
> `<DSH_HOME>/profiles/<profile>/node_modules/`，并在 profile 的 `package.json` 里登记
> `dependencies["task-dock-bridge"]` 与 `dsh.profile.bundles`。
> `src-tauri/src/agents/dsh.rs` 只改这两处，保留第三方 dependency/bundle 与其它顶层字段；
> `DSH_HOME` 可整体改写，使安装/卸载与验收可在隔离目录完成。

### 5. 统一导航系统（navigation/，v0.4）
与 Agent 观测层完全解耦：agents/ 只产生事件，navigation/ 只负责「把用户送到正确的窗口/页面/会话」。

- `router.rs`：`navigate(db, app, target_id, options)` 唯一入口。按目标类型分发 L1~L4 动作；
  每次执行从数据库重读目标配置并**重新校验**（安装路径可能已失效）；结果携带
  `verification_level`（window-confirmed / process-spawned / launch-requested / delegated /
  requested-unverified）与 `fallback_used`，不允许把「进程已启动」报告成「窗口已确认」。
- `window_manager.rs`：EnumWindows 枚举可见顶层窗口（排除工具窗口与 UWP cloaked），
  `QueryFullProcessImageNameW` 关联进程身份；**进程身份优先、标题仅作同款多窗口二次过滤**
  （`windows_for_identity`：exe 路径直接命中 + Toolhelp 进程树覆盖微信/QQ/酷狗等
  多进程宿主；跨应用同名标题不会进入候选集，HWND 失效/路径变化不会唤醒旧软件）。
  **启动器身份兜底（2026-11-11）**：配置指向版本化安装的 `... Launcher.exe` 时，启动器
  拉起主程序后自身退出，窗口与常驻进程只属于主程序（如 `Qoder CN Launcher.exe` →
  `Qoder CN.exe`）；身份匹配在 exe 路径与进程树之外增加「Launcher/ScLauncher 词尾 →
  主程序家族名」兜底（`QQScLauncher.exe` → `qq`），运行态、窗口定位与退出/结束动作共用
  同一套判定，家族名只做完整文件名干比较，不做子串匹配。
  **UWP 身份（2026-11-11）**：WindowsApps 安装目录名含版本与架构
  （`<Name>_<Version>_<Arch>__<PublisherId>`），族名子串永远不命中；窗口匹配改为解析标准
  包目录得到 `Name_PublisherId`，并对窗口进程查询 `GetApplicationUserModelId` 取得
  `Family!App` 权威身份补判。系统组件窗口（如设置）拿不到 AUMID 时保持不猜测。
  若后续发现其他启动器/更新器命名形态，按同样方式补词尾规则并补真机回归。
  焦点控制「IsWindow 核验 → SW_RESTORE → SetForegroundWindow →（被拒时把**调用线程与目标
  窗口线程**都 AttachThreadInput 到当前前台线程 + BringWindowToTop 后重试，不注入 ALT 按键）→
  前台句柄轮询核实」。桌面没有前台窗口（锁屏/无输入会话）时系统无法授予前台资格，此时如实返回
  `foreground-denied`，不把 API 调用成功当作已置前。HWND/PID 只作运行时身份，绝不落库。
  枚举带 1.2s TTL 缓存；进程树查询只在直接命中不到窗口时发生。
- `app_discovery.rs`：开始菜单 .lnk（优先 Windows Shell `IShellLinkW` 解析
  LinkTargetIDList，避免 LinkInfo 中过期路径导致漏检；失败回退 lnk crate，
  catch_unwind 隔离畸形文件）+ 卸载注册表（winreg，`DisplayIcon` 只接受 .exe，
  过滤卸载器/更新补丁）+ App Paths 注册表（HKCU/HKLM 32/64 位视图）+
  UWP（Get-StartApps 单次调用、8s 超时）+ 常用软件路径探测。
  **候选分层（2026-11-04）**：各来源统一走 `candidate_tier` —— `normal` 默认展示、
  `advanced`（更新器 / 崩溃报告 / 后台服务 / 维护工具等）默认折叠、可由用户
  「显示高级项」展开、`invalid`（卸载/安装例程）不进入扫描结果。判定只认独立文件名
  语义与完整短语，不做任意子串删除，避免误伤开发工具/终端/软件管理器；过滤只作用于
  **新扫描候选**，绝不修改、隐藏或删除用户已保存的快捷应用。
  扫描改为**用户意图触发**：进入应用中心/胶囊应用面板/添加子页都不自动扫描，
  仅 `AppPicker` 搜索与胶囊/完整应用中心「搜索无已配置匹配」兜底区会自动发起首扫
  （未扫描先 `loadApps()`，已有结果仍无匹配时防抖补扫；失败/取消不自动重试；见 25 号规范 §6·5），
  会话内结果可直接展示并标注上次扫描时间，失败保留旧结果并可重扫；
  `AppScanResult.diagnostics` 如实标记开始菜单预算/深度截断、UWP 失败或条目上限，
  不把「没有匹配」说成「扫描完整」。
  只扫明确位置，绝不全盘搜索；浏览器渲染进程等子进程不构成独立应用
  （窗口层只枚举顶层窗口，天然排除）。自动发现覆盖不到的类型（绿色版/便携软件、
  无开始菜单入口的自定义程序）通过「手动添加」登记 EXE / 网址 / 文件夹。
  **渐进扫描（2026-11-05）**：`nav_scan_apps` 仍是用户主动触发的单一请求，但后端按来源
  （startmenu → known → app_paths → registry → uwp）通过 Tauri 事件
  `nav-scan-batch` 推送新增批次，缓存命中即时返回、不推送批次；
  最终 `invoke` 返回的 `AppScanResult` 仍是权威结果。
  事件负载 `{ scan_id, source, apps, discovered, sources_done, sources_total }`：
  `scan_id` 由前端请求生成、后端原样回传，前端按代际丢弃过期批次；每批只含新增且
  `app_key` 唯一的条目，累计数与最终结果一致。渐进阶段只登记本批图标身份
  （`register_discovered_batch` 不清空旧登记），扫描完成后 `register_discovered` 整体收敛；
  不引入轮询、无界队列或百分比估算，进度只显示「已发现 N 个 / 已扫描来源 x/y」。
  **扫描取消与细粒度分批（2026-11-06）**：扫描期间可用 `nav_cancel_scan(scan_id)` 置取消标志，
  后端在来源边界、快捷方式/注册表条目、PowerShell 轮询点检查并提前退出（PowerShell 子进程
  `kill` 后 `wait` 回收，不放任其跑到超时）；取消先于 `nav_scan_apps` 到达时按 `scan_id`
  记为待取消（上限 64 条），扫描注册后立即生效，不丢取消信号。取消结果 `cancelled = true`
  + `diagnostics.scan_cancelled`，`apps` 只含取消前已发现的部分结果，**不写入扫描缓存**
  （下一次扫描必须重新执行），图标身份只追加不整体收敛。前端状态机新增 `cancelled` 态
  （与 `complete` / `partial` / `failed` 区分），已有一份完整结果时回退到它并提示「显示上次结果」。
  扫描结果订阅者通过 `useNavigationStore.attachScanViewer()` 引用计数登记，**最后一个查看者
  离开才取消**，关闭单个面板不会误取消其他入口仍在使用的共享扫描；前端不得用隐藏 Loading
  代替取消，必须以后端返回的 `cancelled` 为准。
  批次改为「来源内每 60 条一片」：同来源中间批次 `sources_done` 不前进，只有最后一片
  （或空来源的完成片）才推进；**来源被取消时不发送完成片**（已发现的真实条目照常补发，
  因此取消不会丢数据，也不会虚增完成来源数），最终结果按「名称（忽略大小写）+ app_key」稳定排序。
  诊断分两类：影响完整性的 `startmenu_dir_unreadable` / `startmenu_truncated` /
  `startmenu_lnk_unreadable`（仅诊断）/ `registry_unreadable` / `app_paths_unreadable` /
  `uwp_scan_timeout` / `uwp_scan_failed` / `uwp_truncated` 参与 `partial` 判定；
  **可选来源正常不存在（NotFound）不计诊断**（如 HKCU 没有对应注册表项、精简系统没有公共
  开始菜单目录），权限拒绝、I/O 错误、枚举中途失败才计入，不能把「读不到」伪装成「没有应用」；
  仅影响进度展示的 `batch_event_failed` **不参与**，完整权威结果成功返回时扫描仍为 `complete`，
  界面只给低干扰说明「部分扫描进度未能实时更新，以最终结果为准」——不对结果完整性作绝对承诺，
  与「应用发现可能不完整」横幅可同时出现。
  **取消按钮状态（2026-11-06 第三轮）**：`idle`（取消扫描，可点击）→ `requesting`
  （正在请求取消…，禁用）→ `accepted`（正在取消…，保持禁用直到后端返回真实结果）；
  请求失败恢复 `idle` 允许重试，扫描自然结束静默退出，新一轮扫描复位；同一 `scan_id`
  已接受取消后 store 不再重复发送取消 IPC（多个面板共享同一次扫描），**首个 IPC 在途期间的
  并发调用复用同一个 Promise**（2026-11-07 第四轮），失败后释放占位并可重试。
  应用身份与去重：`app_key` 仍是 exe 绝对路径（小写）或 AUMID；同一 exe 的多个快捷方式
  只保留先到的一条（含其启动参数），不同 exe 即使同名也各自保留；同身份下先到 `advanced`
  随后发现 `normal` 时由普通项顶替（避免「卸载 Foo」遮蔽主入口）。不修改数据库唯一约束。
- `app_icons.rs`：真实应用图标提取（`SHGetFileInfoW`/`ExtractIconExW`/UWP
  `IShellItemImageFactory` → HICON → RGBA PNG data URL）。扫描与图标提取解耦，
  前端按需调用 `nav_app_icon`；HICON/HBITMAP/DC 全部释放，`spawn_blocking` +
  全局并发上限 2，内存缓存按「应用身份 + 文件更新时间/大小」失效。
  只接受已保存目标 id 或本次扫描登记过的 app_key，绝不把前端任意路径当文件目标。
  **对比度提示（2026-11-05）**：`nav_app_icon` 返回 `{ url, light }`；`light` 由后端在编码前
  用原始 RGBA 统计可见像素平均亮度（≥200）得到，零额外解码。前端只对 `light` 图标加
  主题语义色轻底衬与低透明度深色描边，彩色/深色图标保持原始形状与比例；PNG 保留
  RGBA 透明通道（有真实图标单测校验），白色 logo 不因提取被铺白底。
- 控制台工具（`tasklist`/`reg`/`where`/`powershell`/opencode 探测）统一经
  `winproc::hidden()` 启动并设置 `CREATE_NO_WINDOW`：Release 为 `windows` 子系统，
  不隐藏控制台会在每次 Agent/应用扫描时闪出终端窗口。
- `target_resolver.rs`：`navigation_targets`（用户确认过的可信启动配置）、
  `task_navigation_targets`（任务关联：display_order /
  is_default / launch_behavior，UNIQUE(task_id, target_id)）、`navigation_log`（执行流水）。
  与既有 `task_agent_links` 并存互补，旧表与历史数据不动。
  **快捷方式类型（v33 迁移，2026-11-04）**：`shortcut_kind` 区分 `app`（普通应用，
  按 app_key+target_type 去重）与 `window`（指定窗口，同程序可多条，按稳定窗口身份去重）；
  `bound_window_identity` 保存类名+标题+EXE 的稳定身份，**绝不保存 HWND**。旧行迁移为
  `app` + 空绑定，行为与升级前一致；任务窗口记忆解析优先任务记忆 → 绑定身份 → 目标记忆。
  **配置保护（2026-11-03）**：再次扫描/重复关联同一 app_key 只复用现有目标，
  `save_target` 默认不覆盖 launch_args / working_dir / window_title_hint / icon / category；
  只有 `overwrite_config=true`（用户确认）或 `update_target` 显式补丁（新增
  launch_args/working_dir）才能改配置。
- `agent_navigation.rs`：每个 Agent 的启动/唤醒/工作区/会话恢复能力全部**证据化**
  （exe-found / cli-help-probed / baseline-verified / unsupported-interface / not-installed）；
  无官方接口的 Agent 诚实降级为启动/唤醒并标注 fallback，不臆造 Deep Link。
  Codex/OpenCode 属交互式 CLI：必须在 `CREATE_NEW_CONSOLE` 的**新控制台窗口**中启动，
  并用新进程树的窗口核实；没有可交互窗口的后台子进程不计为成功。OpenCode 仅按
  `--help` 实测支持时使用 `opencode --session <id>`（官方文档核验），不再依赖未验证的
  `resume <id>`；CLI 帮助探测 5s 超时、并发消费 stdout/stderr、1h 缓存。

### 5.1 内嵌浏览器（embedded_browser/，2026-12-17）

- 工作台大窗口（label `workspace`）左侧导航新增一级模块「浏览器」；与 `docs/apps/browser/`
  的「网址管理与外部浏览器启动器」是两套能力。ADR 见 0046，
  模块文档见 [features/embedded-browser](features/embedded-browser/README.md)。
- 后端 `embedded_browser/`：`manager.rs` 为每个标签用 `Window::add_child` 在 `workspace` 窗口内挂一个
  WebView2 子 WebView（label `browser-tab-<tabId>`），同一时刻只显示活动标签；空白新标签不建 WebView，
  首次导航才创建。原生前进/后退/停止经 `with_webview` + `webview2-com` 调用；标题/加载由
  `on_document_title_changed` / `on_page_load` 推送 `browser://tab-updated`；`on_new_window` 一律
  `Deny` 并发 `browser://new-tab-requested` 转应用内新标签；`on_download` 接管落盘（系统「下载」目录，
  重名去重）并维护内存下载记录（上限 100）。
- 挂起（v14）：非活动标签 `hide()` 后登记 1.2s 去抖延迟挂起（`TabMeta.suspend_token` + `visible_tab`，窗口期内切回则作废），
  到点经 WebView2 `ICoreWebView2_3::TrySuspend` 挂起、重新显示前 `Resume`；
  `browser_hide_all(suspend)` 在离开模块/窗口不可见/回到空白起始页时连活动标签一并登记延迟挂起，仅弹层遮挡时只隐藏；
  裁剪异步分批完成，实测数据见 [features/embedded-browser §4.3](features/embedded-browser/README.md)。
- 安全：`capabilities/workspace.json` 只按 `webviews: ["workspace"]` 授予主 WebView 能力；Tauri 的
  `windows` 字段会覆盖该窗口所有子 WebView，禁止改回。`browser-tab-*` 不匹配任何 capability，IPC 全拒绝。
  地址栏与 `on_navigation` 只放行 `http/https/about:blank`；输入归一化/Google 搜索拼装见 `url.rs`。
- 会话：SQLite 设置键 `browser_session`（JSON，上限 20 条，只存 http/https）；进入模块时才重建标签页，
  不在应用启动时预建 WebView。前端 `src/components/browser/` 经 `featureRegistry` 的 `page:browser`
  按需加载（`keep` / `hover`），离开模块或 `overlayStack` 有弹层时调用 `browser_hide_all`。

### 6. 前端（src/）
- 三种显示模式对应三套视图；完整模式六标签页（任务/Agent/行动/剪贴板/历史/设置）。
- **开发工作台（2026-11）**：完整模式新增「工作台」入口（`Tab: workbench`，默认可见、
  位于侧栏最前，**不占 Ctrl+数字**；`TAB_ORDER` 不变）。页面按任务优先布局四区域：
  当前开发任务 / Agent 运行 / 需要处理 / 快速继续（`components/workbench/DevWorkbenchPanel.tsx`）。
  数据全部复用既有读模型：任务↔Agent 会话（`task_agent_links`）、任务↔现场
  （`workspace_snapshots.task_id`）、任务↔场景（`task_reminder_links`）经既有
  `task_context` 聚合命令读取；Agent 状态复用 `agent_snapshot` + `liveSummary`
  （只统计真实上报事件，已安装/已接入状态仍由 Agent 页的接入管理负责，不在工作台推断）；
  待处理事项复用行动中心 intervention 分区 + 当前任务的未读重要提醒
  （notification 分区，`hasActionsFeedConsumer` 已纳入工作台，计数刷新与徽标同口径）。
  「当前开发任务」是**显式设置键** `workbench_current_task`
  （`application_settings`，空 = 未设置，随备份迁移；不自动推断、不按标题相似度绑定）。
  Agent 完成一轮不改变任务状态：完成只经 `toggle_task` 由用户确认（两段式确认 + 可撤销）。
  现场恢复复用 `workspace_restore` 单飞与逐项回执事件，成功/失败/已在恢复中就地反馈；
  「继续工作」的真实优先级为最新现场 → 最近关联 Agent 会话（外部会话 ID，失败如实回执）
  → 打开任务上下文；页头「快速记录」直接唤起既有快速捕获窗口（`quick_capture_show`）。
- UI 基元层（v0.6）：`components/ui/` 提供 Select / Combobox / DropdownMenu / Popover /
  DateTimePicker / Dialog / Checkbox / Switch / NumberInput / Tooltip，
  项目内**不再有原生 `<select>`**；浮层定位统一交给 `@floating-ui/react`（只做定位，
  不引入整套 UI 框架），Escape 由 `lib/overlayStack.ts` 全局栈统一分发，
  优先级 确认框 > 子弹层 > 菜单 > 抽屉 > 主窗口，一次按键只关一层。
  规范与 API 见 [ui-themes/08-interaction-spec.md](ui-themes/08-interaction-spec.md)、
  [ui-themes/09-component-api.md](ui-themes/09-component-api.md)。
- 刷新调度（v0.5）：`useAgentsStore` 单飞 + 节流（critical 100ms / normal 400ms）+
  脏标记追赶；窗口隐藏只置脏，恢复可见补一次；100 条事件不再触发 100 次全量快照。
- 应用内反馈（2026-11-02 修订）：
  - Toast 改为**有界队列**（`useUiStore.toasts`，容量 3）：连续消息排队展示不再相互覆盖，
    相同消息 2s 内去重，错误/警告优先保留并停留更久（8s）；四态 info/success/warning/error；
    关闭走带 `aria-label` 的按钮（点击正文不关闭），hover/聚焦暂停自动消失计时器；
    Toast 只是瞬时操作反馈，业务通知历史以 `notification_history` 为准。
  - 设置面板危险操作（清理测试/压测数据、恢复备份）由原生 `confirm` 统一改为
    `components/ui/Dialog.tsx` 的 `ConfirmDialog`（危险标识、执行中禁用重复提交、
    Escape/焦点管理走既有 overlay 栈）；原生文件选择器保留。
- 统一错误模型（2026-11-04）：
  - 后端 `src-tauri/src/error.rs` 的 `AppError` 序列化为结构化 payload：
    `{ code, category, severity, retryable, message, detail? }`。`code` 是稳定机器码
    （见下表），`message` 为可直接展示的安全文案，`detail` 仅放可核验技术信息
    （sqlite 错误码、OS 错误类型），**不含 SQL、堆栈、剪贴板正文与账户名**。
  - 前端 `src/lib/errors.ts` 的 `invokeCommand` 是所有窗口的 IPC 统一入口：
    把结构化 payload / 旧字符串 / `Error` 归一化为 `AppError`（`toString()` 返回可读
    文案，兼容既有 `String(e)`）；`legacy` 标记表示分类来自旧文案兜底，仅用于展示。
  - 用户反馈唯一入口 `src/lib/errorReport.ts`：`reportError` 负责「操作名 + 原因 +
    下一步建议 + 可选重试」，复用现有 Toast 队列（合并当前或等待中的同类型、同文案、
    同错误码、同详情的无操作提示，悬停显示错误码与详情）；`recordBackgroundError` 只归一化不弹窗，后台失败写入
    对应模块的内联错误状态。后台轮询失败禁止逐次 Toast。
  - 模块约定：读取失败 ≠ 空数据（任务/应用/Agent/工作流/设置页均显示真实错误 +
    重试，并保留旧数据标记「可能不是最新」）；写入成功但刷新失败必须分两阶段说明；
    正常取消、用户暂停、明确不支持的可选效果不算错误。
  - 刷新结果契约（2026-11-06 第二轮）：`RefreshOutcome` 的 `ok / stale / cancelled / error`
    分别对应「本次完成 / 被更新请求取代或已有在途任务 / 被主动取消 / 失败」。
    多请求聚合（设置页「重新扫描」并行刷新目标与扫描）只有**两项都 `ok`** 才能提示整体成功；
    `stale` / `cancelled` 只陈述事实（哪一项由其他入口处理或被取消），不得折算成成功；
    重试只重跑失败的那一项，不重复发起已成功的请求。
  - 渲染异常由 `src/components/ErrorBoundary.tsx` 兜底（不白屏、用户点击才重试）；
    未处理 Promise rejection 由 `src/lib/globalErrors.ts` 兜底，同一根因 30s 内只提示一次。
  - 内容区独立边界（2026-11-05 第四轮）：完整面板在 `.tab-content` 内再包一层
    `ErrorBoundary variant="compact" resetKey={tab}`。单个页面渲染异常只替换内容区，
    标题栏与左侧导航保持可用，切页（resetKey 变化）或点重试即恢复，不需要重载窗口；
    根边界仍是最后一道防线，不按页面复制第二套错误边界。设置写入类失败（如语音开关
    保存失败）走结构化 Toast（含原因并说明原值保持不变），不进入渲染异常通道。
  - 设置写入并发契约（2026-11-05 第五轮，取代第四轮「全局写入序号」）：
    1) **串行 + 合并**：`useSettingsStore` 内任意时刻最多一个 `update_settings` 在途，
       期间到达的补丁合并为一笔待发（同键后值覆盖、不同键累加）。不同字段不会互相
       吞掉；同字段按用户操作顺序**落库**（最后操作优先），而不只是界面看起来正确；
       突发变更最多 1 在途 + 1 待发，不会形成无界队列；我方响应因此不可能乱序。
    2) **字段级裁决**：快照缺失/`undefined` 的键保留现值；请求发起后被外部事件
       （`apply_mode` / 托盘 / 右键菜单）改写过的字段保留外部值——**即使本次补丁包含
       该字段**（外部事件更晚）。
    3) **有界终态核对**：发生裁决丢弃时，在队列尾部重读数据库，仅对被压制过的字段
       重新下发界面值（`mode` 走 `apply_mode`，同时修正窗口尺寸），保证 UI / 数据库 /
       原生窗口一致；每次冲突最多一次，不循环。
    4) **失败隔离**：失败只影响该批次，已成功批次不回滚；随后按数据库真值对齐一次
       （覆盖极端部分写入），错误照常回传给调用方提示。
  - 用户提示与内部诊断分层（2026-11-04 第二轮）：界面只使用后端白名单 `message`/`detail`
    经前端再脱敏后的文本；SQL 行、堆栈、凭证（`token`/`bearer`/`password`）、
    Windows/macOS/Linux 用户目录在前后端各脱敏一次，`detail` 仅进 Toast 的 `data-tip`
    与 `console`，不进入提示正文。未知 `code`/未知对象稳定回退通用文案，绝不展示未审查原文。
  - 独立悬浮窗口（快速捕获/通知/右键菜单）使用 `ErrorBoundary variant="compact"` 与
    `installGlobalErrorHandlers({ toast:false })`：按窗口尺寸内联轻量兜底，不安装主窗口
    完整错误页，异常只进诊断日志，不把提示发到用户看不见的窗口，也不改变业务数据。

  错误码与分类对照（`category` 用于展示策略，不用于文案匹配）：

  | code | category | severity | retryable | 典型场景 |
  |---|---|---|---|---|
  | VALIDATION_ERROR | validation | warning | true | 输入/参数校验失败 |
  | NOT_FOUND | not_found / io | warning | false | 任务、文件、窗口不存在 |
  | PERMISSION_DENIED | permission | error | false | 文件/目录权限不足 |
  | PERMISSION_REQUIRED | permission | warning | true | 需用户先在系统设置开启的隐私/权限开关（如在线语音识别） |
  | IO_ERROR | io | error | true | 磁盘、文件占用、写入失败 |
  | DATABASE_ERROR | database | error | false | SQLite 读写失败 |
  | DATABASE_BUSY | database | warning | true | 数据库被占用/锁等待 |
  | IPC_ERROR | ipc | error | true | 窗口/Tauri 调用失败 |
  | SERVICE_UNAVAILABLE / SERVICE_OVERLOADED | service | error/warning | true | 依赖服务未启动 / 队列满 |
  | AGENT_ERROR | agent | error | true | Agent 接入、扫描、适配器异常 |
  | CONFLICT | conflict | warning | false | 已有运行中的同类长任务 |
  | TIMEOUT | timeout | warning | true | 操作超时 |
  | UNSUPPORTED | unsupported | warning | false | 系统不支持的可选效果 |
  | DATA_INTEGRITY_ERROR | integrity | critical | false | 数据损坏/格式异常 |
  | UNKNOWN_ERROR | unknown | error | false | 未归类（含旧格式兜底） |
- 历史面板：默认加载 100 条，`list_agent_events(before=...)` keyset 分页加载更早事件，
  刷新增量合并；新通知/事件 500ms 防抖刷新。
- 规划中心（v0.7；2026-12-01 按 ADR-0027 收敛）：roadmap Tab 保留 Tab 身份/快捷键，
  但只承载**系统级**内容（`components/roadmap/PlanningCenterPanel.tsx`）：
  - 用户项目的生命周期操作统一在**项目工作空间**的公共 `projectManagement` 模块
    （`src/workbench/ProjectManagementPanel.tsx`）：目标与计划（复用 `PlanningWorkspace`）、
    能力与资源（`capability_resource_links`）、交付与验收（`project_deliverables` 只读）。
  - `roadmap` 只保留「内置路线图」与「协作中心」；旧带 `projectId`/`objectId` 的深链
    在工作台导航层适配到 workspace 的该模块，不丢定位参数。
  - 「我的项目」：用户自建多项目（SQLite `planning_*` 五表，见数据模型），
    `store/usePlanningStore.ts` 统一管理（每类列表带请求代际防乱序，变更命令返回
    后端权威实体就地替换，无轮询）；视图层 `ProjectsView`（项目切换/概览统计/
    里程碑分组卡片）+ `PlanningFeatureCard`（步骤清单/状态修改/进度历史）+
    `PlanningEditors`（项目/功能/里程碑表单，页面内编辑态：在主内容区切换、不铺遮罩，
    与工作流/任务编辑同一交互语言；删除等破坏性操作仍走 `ConfirmDialog`）。
  - 进度口径：功能进度 = 已完成步骤/总步骤（无步骤显示「未拆分步骤」，不产出
    百分比）；项目进度 = 已完成功能/总功能（无功能显示空态，不显示 0%）；功能状态
    与进度相互独立，不由完成率推断。功能状态变化与步骤勾选在后端同一事务写入
    `planning_activity`（status_change / step_done / note 三类显式区分）。
  - 「内置路线图」：Task Dock 自身功能规划 / 展示分区（`lib/featureCatalog.ts` 静态目录）
    经 `FeatureRoadmapPanel` 原样只读展示，不入库、不被用户项目编辑覆盖。
  - `src-tauri/src/project_hub/` 仍是项目领域服务（Project Root / Plan 解析、创建事务、
    能力需求、资源关联、交付物、事件）。UI 退役不删除该模块、数据表或 Agent Access 调用链。
  - 外部 Agent（MCP Server 入站）权限边界（ADR-0028）：`readonly` 只限制写，读取项目私有
    项目/任务/知识/Skill/上下文同样要求项目 Grant；`context.read`、`tasks.read`、
    `knowledge.read`、`skills.read` 不得互相替代。`disabled`/`revoked` 的
    `tools/list`/`resources/list`/`prompts/list` 返回空集，读取与业务工具统一 `-32002`；
    无 `workspace.read` 的 manifest 剔除本机路径。权限编辑唯一入口是设置页
    「Agent → MCP 访问管理」，Agent 页与能力中心只读展示/跳转。
- 任务编辑交互（2026-11-04，模态清理第二批）：原 `TaskEditor.tsx`（`modal-mask` + Dialog）
  删除，改为 `src/components/tasks/TaskEditorView.tsx` 的**页面内编辑态**；`TasksPanel.tsx`
  在主内容区做列表 ↔ 编辑切换，与工作流/规划中心共用同一交互语言：
  - 不新开窗口、不铺全局遮罩、无固定底栏；操作区随内容流式排布。2026-11-09 起列表页改为
    页头固定 + 列表独立滚动（`.page-fill` / `.page-scroll`），编辑态改由 `.task-editor-page`
    自身滚动（不再依赖 `.tab-content` 整页滚动）。
  - 返回列表恢复列表滚动位置（列表可见时记录 `.task-list` 的 `scrollTop`，退出编辑后
    `requestAnimationFrame` 回写）；筛选状态本就在 `useTasksStore.filter`，切换不丢失。
  - 有未保存修改时返回先出页内确认条（继续编辑 / 放弃修改）；保存失败保留表单内容并就地
    显示错误；同步防重入保证连点保存只提交一次；组件卸载后丢弃迟到响应，不再回调。
  - 打开入口统一经 `useUiStore.openEditor`（会切到任务页），微件等页面因此有编辑态宿主。
  - 任务数据结构、SQLite、提醒调度与 Rust 命令不变；关联目标选择器 `AppPicker` 保持既有
    模态行为。未保存草稿不跨主 Tab 持久化（切换 Tab 卸载面板，与工作流页面内编辑一致）。
- 贴边吸附（v0.6 重写为 Smart Dock Capsule）：判定在 `lib/edgeSnap.ts`（纯函数），
  副作用在 `hooks/useEdgeSnap.ts`。五相状态机 free/candidate/docked-visible/docked-hidden/
  docked-revealed；磁吸滞回（进入 28px / 退出 42px）；隐藏时留 32 CSS px 状态胶囊
  （物理宽 = round(32×DPI)，与隐藏坐标严格一致），展示待办数与 Agent 运行状态。
  防抖全部为时间积分：唤出驻留 180ms、展开保护期 500ms、连续离开确认 450ms、
  程序移动后 150ms 坐标静默期；隐藏相位的几何使用 hide 时记录的停靠显示器
  （修复 currentMonitor 在多屏下按重叠最大取错屏的问题）；松手确认 = 移动静默 +
  （光标出窗 ∨ DOM 指针事件恢复）。状态与窗口矩形持久化（程序移动/屏外矩形不写入）。
- 吸附胶囊真实显示修复（v0.6 · 2026-10-31 第二轮）：区域裁剪改为**提交协议**——
  隐藏 = 移动 → waitForPosition 有界轮询（50ms×≤600ms，等坐标落定）→ 裁剪
  （await + 返回值检查）→ 才提交 docked-hidden 与持久化，任一步失败回滚到原
  可见位；展开 = 移动 → 落定 → 清裁剪（一次重试）→ 提交 revealed，清除失败回滚
  隐藏位。区域操作带序号，过期响应作废并按最新期望重同步。后端
  `apply_window_capsule` 在 SetWindowRgn 后用 GetWindowRgn 回读验证包围盒
  （±1px），返回值代表真实生效；自愈判定加 500ms 宽限窗（`capsule_heal_allowed`），
  防止"移动未落定时单次位置读取撤销胶囊"（真机长条残留根因）。胶囊区域矩形为
  显式 `CapsuleRegionRect{x,y,width,height,radius}`：left/right 纵向 32×120、
  top/bottom 横向 120×32，窗口尺寸不足时钳制；真实 HWND 测试覆盖四边回读。
- 吸附系统性修复（v0.6 · 2026-10-31）：①**胶囊区域裁剪**——隐藏时经
  `apply_window_capsule` 把主窗口 Win32 区域收窄为停靠边上的短胶囊
  （区域外不绘制、不接收鼠标；hwnd 绑定不影响右键菜单弹窗；窗口大部分可见时后端自愈清除），
  消除整窗切片在胶囊外露出内容/残留命中区的结构性问题；②**多屏接缝安全降级**——
  停靠边外侧紧贴邻屏（内部接缝）时允许停靠但禁止自动隐藏（`findAdjacentMonitorAcrossEdge`），
  邻屏断连 3s 重检恢复，隐藏中接缝形成由健康检查（每 20 tick）立即安全展开；
  ③**唤回**——托盘/快捷键经 `show_and_focus` 检测窗口"可见但大部分在屏外"时下发
  `snap-recall`，引擎安全展开；④持久化写串行（promise 链）+ 恢复兜底（restore 失效按
  停靠显示器记忆齐平位展开）；⑤IPC 收敛——free 相位 0 次轮询 IPC，停靠/隐藏相位用
  停靠显示器记忆替代每 tick currentMonitor；⑥唤出命中以**胶囊区段**为准（居中 120 CSS px
  ±24px），不再把整条屏幕边缘当唤出区。隐藏实现策略取舍见
  `tmp/acceptance/edge-snap-system-remediation/architecture-decision.md`。
- 停靠态极简 + 拖拽解除（v0.6 · 2026-10-31）：删除标题栏磁铁按钮与拖拽时的
  「松开吸附」提示胶囊，吸附反馈只保留一条**整窗描边细线**——`inset:0` +
  `border-radius: var(--radius-window)` 使描边沿窗口圆角弯曲，四边各自向窗口内侧
  18px 渐隐（candidate 相位 opacity 0.95 = hot，停靠相位 0.5；`styles.css`
  `.snap-dock-line`）。解除吸附不再有按钮路径：停靠可见/唤出相位的 tick 检测
  窗口偏离 `clampDockedPosition` 齐平位 > `SNAP_UNDOCK_DRAG_PX`(24 CSS px) 且
  `snapMoveGuard` 判定非程序移动时，走 `undockCore` 清停靠/持久化并记录当前位置
  （不做 48px 内推）；≤24px 仍由 `realignDocked` 拉回齐平（`moveWindow` 的
  force 参数跳过目标缓存，修复实测偏离被缓存短路、拉回不生效的问题）。
  隐藏态解除仍走「胶囊唤出 → 拖离」，`undock` store 字段随按钮一并删除。
- 解除几何恢复脱离引擎互斥区（2026-11-06，capsule-redock 根因修复）：`undockCore` 的
  busy 互斥只保护「区域 off + 相位提交」；尺寸恢复（等拖拽循环退出 ≥220ms + 稳定回读
  400–600ms）改为带世代令牌（`restoreGen`）的后台事务，期间 `restoreInFlight` 延迟
  candidate 确认/超时，避免恢复与停靠两路几何写入交错。此前恢复占住 busy 时所有
  onMoved 评估被丢弃、`lastSeenRect` 冻结在解除触发位，用户立即反向拖动的新手势起点
  被污染，`hasDockIntentAlongTrail` 净位移不足 → 永远进不了 candidate（「拖离后无法
  重新吸附」根因）。配套：①停靠→free 提交时重置手势起点/轨迹/按压起点（解除后的
  首次再吸附与普通自由窗口同一口径）；②free 相位把 `snapMoveGuard` 命中的程序性移动
  排除出手势轨迹与意图评估（恢复事务搬运窗口不得凭空进候选）；③解除后用户按下过
  窗口（`undockUserInteracted`）则跳过「锚定未应用」的兜底重定位；④`cursorPosition`
  失败（受限会话 GetCursorPos 被拒）不再中止 candidate/docked-visible 拍内后续判定——
  确认退化为「静默 + DOM 指针哨兵」口径。真机（125% DPI 隔离实例）：拖离 → 150ms 内
  重抓反向拖回 → 重新吸附为胶囊，区域/尺寸/持久化正确。
  （原 2026-10-31 记录中「48px 内推」「realignDocked」为旧实现描述，以本条为准。）
- 停靠形态切换的快速尺寸恢复（2026-11-07）：胶囊「完整面板」按钮/右键菜单的
  本次会话切换（`applyDockForm` → `dockFull(fastSizeRestore=true)`）跳过
  `restoreModeSize` 的 600ms 稳定二次回读。该窗口防的是解除/再吸附场景的原生
  拖拽循环把窗口恢复成拖拽起始尺寸、松手再回弹（v0.7 真机复现）；按钮切换无
  拖拽循环参与、事务全程持有引擎互斥且提交后相位为 docked-full（无尺寸收敛），
  回弹源不存在，等待纯属固定延迟（真机感知为点击后数秒才变完整面板）。首读
  仍是容器尺寸时仍走 300/600/900ms 重试梯子；`dockTo`（重启恢复/拖拽后再吸附）、
  `undockCore`、`restoreUserSize` 维持原加固行为不变。集成测试：A8（切换在
  <600ms 虚拟时间内完成）、A9（首次 applyMode 尺寸被吞仍经重试成功）。
- 候选边判定的越出轴遮蔽修复（2026-11-08，capsule-redock 复核）：`detectCandidateEdge`
  （前端）与 `magnetic.rs::nearest_edge`（原生拖拽磁吸，同口径）的「四边距离 argmin +
  总出口守卫」存在结构缺陷——恢复矩形底部越出工作区时（停靠位靠下 + 用户自由矩形
  较高，拖离恢复后常态），越出轴的负距离（< −EXIT）在 argmin 中恒占优、随后被总守卫
  整体判 null，用户真正逼近的边（左/右）被遮蔽、永远进不了候选。修复：明显越出
  （前端 `d < -SNAP_CANDIDATE_EXIT_DIST`、原生 `d < -ATTRACT_RANGE_CSS`）的轴在选边时
  直接跳过，滞回带内（−EXIT..0）的轻微越出语义不变；`nearestDockEdge`（标题栏
  「吸附为…」按钮入口）维持「明显越出 → null 不猜边」契约。同轮修复：candidate
  相位的换边更新（拖过角落）补 `!programmaticMove` 守卫——解除恢复/工作区钳制的
  程序性搬运不得翻转用户已选定的候选边。回归：edgeSnap.test.ts「越出轴不遮蔽可达边」、
  集成 D11/D12、`magnetic::nearest_edge_ignores_far_poked_axis`。
- 完整面板双击标题栏收缩为胶囊（2026-11-07）：`TitleBar` 拦截拖拽面上的
  `mousedown detail≥2`（仅 `docked-full` 相位）→ `formSwitch("capsule")` 并
  `stopPropagation`，替代 Tauri drag-region 脚本对双击的默认
  `internal_toggle_maximize`——该默认是程序化最大化（`SW_MAXIMIZE`），不受停靠期
  清除的 `WS_MAXIMIZEBOX` 限制，停靠窗口被最大化后引擎按法向偏离判定拖离、
  自动解除停靠（双击 = 被顶出停靠的混乱体验）。自由窗口双击最大化不受影响；
  单击拖拽路径不变；菜单/窗口按钮等交互子元素按 drag-region bare 语义不误触。
  元素级 React 监听先于 Tauri 挂在 document 的脚本监听，`stopPropagation` 在
  React 根容器处终止原生冒泡即可挡住后者。
- 主窗圆角与滚动条（2026-10-31）：液态玻璃预设 `--radius-window: 20px` 与
  `PRESET_WINDOW_RADIUS` / Win32 区域半径（逻辑像素，按 DPI 换算）对齐，消除
  dream/glass 18px 时 CSS 填充到不了区域边缘留下的圆角缝隙带；主窗滚动容器改用
  透明轨道 + 6px thumb（`styles.css` `.dock-window ::-webkit-scrollbar`，与右键
  菜单同款），窄窗导航轨间距在 ≤384px 断点收紧，消除 340px 高时只滚 2px 的幽灵
  滚动条。
- glass 圆角暗楔修复（2026-10-31 晚）：Win11 + 区域裁剪时原生 Mica/Acrylic 与
  legacy `ACCENT_ENABLE_BLURBEHIND` 都会按整窗矩形绘制，`SetWindowRgn` 裁不到，
  圆角外留下暗/亮楔（真机：blur 角部 [1,11,1]、acrylic [84,84,84]。默认后端改为
  **css**——不挂任何原生材质，玻璃由 CSS 半透明 `--window-fill` 承担；圆角外
  直接透出桌面（真机复测角点与背景逐像素一致，暗楔消失）。liquid 的 tint 本就
  76–86% 不透明，停用原生模糊的视觉损失有限。显式 `TASK_DOCK_GLASS_BACKEND=
  mica|acrylic|blur|css|none` 仍保留供矩阵对照。
- 主题：CSS 变量 + `data-theme`，跟随系统时监听 `prefers-color-scheme`。
- 导航（v0.4）：`lib/navigation.ts` 类型化桥接 + `useNavigationStore`（扫描缓存/任务关联映射，
  运行状态按需刷新不轮询）；任务卡最多直列 3 个目标图标，其余折叠进快捷菜单（键盘可操作）；
  `AppPicker` 应用选择器（搜索/分类/当前窗口/手动登记）；`WorkspaceLauncher` 工作区
  顺序批量启动（可取消、部分成功明确）；设置页新增「应用与快捷方式」管理区。
  v0.5（2026-11-04）起 `AppPicker` 支持两种独立模式：**任务关联模式**（保存目标 + 关联任务）
  与**独立配置模式**（`standalone`，只保存目标、不要求任务 ID、不写任务关联，保存后刷新
  `useNavigationStore` 目标清单），两模式共用同一 `navSaveTarget` 后端接口；
  工具面板「应用」页的添加/管理入口经 `useUiStore` 的一次性 `appConfig` 意图进入完整窗口
  设置页（胶囊的 Win32 区域裁剪内不挂载大型弹层），意图消费后清除。
  系统级窗口控制全部在 Rust 后端，React 不触碰 Win32。
- 导航自定义（2026-11-04）：新增 `lib/navigationRegistry.ts` 作为入口元数据唯一来源
  （稳定 ID、名称、图标、默认顺序/可见性、支持的界面、覆盖的 Tab、快捷键、系统锁定标记），
  `RAIL_ENTRIES` / 胶囊轨道均由 registry 派生，页面组件保持 `React.lazy` + `DeferredView`
  首次激活挂载，不因导航动态渲染退回静态导入。用户偏好收敛为 SQLite 设置
  `navigation_layout`（`lib/navVisibility.ts` 归一化：未知/重复/缺失 ID 丢弃计数、新入口按默认
  合并、损坏回退默认、版本不符按 ID 迁移而不清空偏好）；完整面板与停靠胶囊各自独立的
  可见性与排序。`lib/navigationLayout.ts` 串行化写入并做一次旧
  `localStorage["taskdock.nav.visibility.v1"]` 迁移：新配置有效前不删旧键，失败保留旧键重试，
  胶囊不继承左侧旧隐藏项。「设置」为 `locked` 系统入口：不可隐藏/排序，归一化时补回底部。
  完整面板隐藏入口收进底部「更多」：仅在存在隐藏项时出现，当前页被隐藏时**不插回侧栏**，
  选中态由「更多」按钮（`aria-current="page"`）承担，菜单项以单选勾选显示当前页；菜单复用
  `Popover`/`DropdownMenu` 的视口翻转与外部关闭，不自算坐标；底部「自定义导航」经
  `settingsSections.requestSettingsSectionReveal` 展开并滚动到设置页「导航自定义」分区。
  （2026-11-04 补充）胶囊入口扩展原则：Lite 面板型（高频、轻量、复用现有后端）才进胶囊；
  完整配置页 / 复杂编辑 / 大量历史等重型界面走快捷跳转进完整工作区。轨道固定几何决定
  当前只支持「状态球 + 4 个分类」，新增第 5 类需同步改 `styles.css`、`capsuleLayout.ts` 与
  `window_shape.rs`；两类入口判定、改动清单与可见性边界见
  [docs/ui-themes/13-capsule-redesign.md](ui-themes/13-capsule-redesign.md)。
- 导航显隐与资源生命周期（2026-11-05）：三层语义严格分离——
  ①**导航可见性**（`navigation_layout`，只影响入口渲染）；②**页面活跃状态**
  （`hooks/useMainUiVisible.ts`：`useMainUiVisible()` = 未停靠胶囊期；`useFullViewVisible()`
  = mode=full 且未停靠；均从既有 store 派生，无第二状态源、无定时器）；③**后台业务启用**
  （各模块既有设置开关）。隐藏导航入口 ≠ 停用后台能力：任务提醒调度、Agent 关键事件、
  剪贴板采集、工作流执行、桌面微件不受任何门控影响。
  DeferredView 保活的隐藏页面按「消费者」门控可选刷新：行动中心聚合以
  `useActionsStore.hasActionsFeedConsumer()` 判定（入口可见 / tab=actions 且主界面可见），
  启动加载与事件 countsOnly 刷新经 `shouldRefreshActions()` 门控，恢复消费者时由
  FullView 徽标 effect 与 `ActionCenterPanel` 补刷新；剪贴板页/抽屉的加载、实时订阅
  （`setFullLive`）、监听状态读取与弹层注册以 `uiActive = active && 主界面可见` 门控
  （组件保持挂载，恢复可见自动补一次加载；停靠期 liveFullRefs 归零 → 无胶囊消费者时
  全局监听整体拆除——只停 UI 刷新，不停采集）；历史页事件合并刷新与恢复可见补刷、
  任务倒计时（`ActiveReminders`）的共享时钟订阅同样按 `useFullViewVisible()` 挂起，
  隐藏期最后一个时钟消费者退出即释放定时器。核心事件驱动刷新（Agent 快照调度、
  任务/导航合并刷新、采集计数）不参与门控。测试：`useMainUiVisible.test.tsx`、
  `useActionsStore.test.ts`（门控矩阵）、`ActiveReminders.test.tsx`（停靠停钟）、
  `ClipboardWorkspace.suspend.test.tsx`（页面挂起/恢复）。
  （2026-11-06 补充）专注工作台 `FocusWorkspace` 也纳入同一门控：`useSharedClock(visible)`
  在页面不可见时退订共享时钟，`acquireFocusEvents()` 只在可见期持有；恢复可见时重新
  拉取快照并补订阅。隐藏页面仍保持挂载，编辑草稿与子视图状态不丢。
- **功能生命周期契约（v0.15，2026-11-06）**：在「导航显隐 / 页面活跃 / 后台启用」三层
  之上，补齐「模块能否独立暂停、暂停是否真的释放资源」的统一语义。
  ①**单一事实源**：用户意图只写既有 SQLite 设置键（`clipboard_enabled` / `clipboard_paused` /
  `shelf_auto_cleanup_enabled` / `reminders_paused` / `actions_enabled` / `actions_paused` /
  `tts_enabled`），不新增独立暂停 API；实际运行状态由 `src-tauri/src/lifecycle.rs` 的只读探针
  批量返回（`lifecycle_status`）。前端 `store/useLifecycleStore.ts` 只缓存快照与串行操作队列：
  模块按钮的暂停意图**永远从设置派生**，不读取可能过期的快照 `intent`；设置 Store 中相关键
  变化时推进 revision 并标记快照 `stale`，响应返回时复核 revision，旧结果不覆盖新设置。
  写库成功但状态查询失败时返回 `unconfirmed`，UI 只提示「配置已更新、运行状态未确认」。
  ②**状态机**：`running / pausing / stopping / paused / stopped / idle / error / unsupported`。
  `paused`/`stopped` 只在线程确实退出后成立；已接受暂停/停用但监听、维护或异步回收线程仍在
  收尾时分别返回 `pausing`/`stopping`，禁止用设置值冒充资源已释放。停用（`stopped`）优先于
  暂停；`error` 表示意图为运行但探针发现线程未运行（不降级成 running）。
  ③**模块分类**：resident（clipboard / shelf_cleanup / reminders / voice，可独立暂停）、
  task（actions / workflows / focus / backup / workspace，暂停属于具体任务或前端聚合）、
  shared（agents / diagnostics / hotkeys / tasks，停止会丢其他业务数据，不提供模块级暂停）、
  ondemand（ocr / apps / history / planning / widgets / collection，无常驻后台，不造无效按钮）。
  ④**剪贴板线程解耦**：`ClipboardRuntime::stop_capture()` 只回收监听线程 + 维护线程；
  `stop()` = 同步 `stop_capture_sync()` + `paste.cancel_all()`，仅用于长期停用/退出。暂停
  不清空粘贴队列、不打断用户已发起的逐项粘贴。暂停的采集回收是**异步**的：先同步
  `begin_stop()`（关闭事件队列、摘除全局事件槽、通知消息循环退出，不 join），再交给
  `clipboard-stop` 线程 `finish_stop()` join；`capture_draining()` 计数与
  `maintenance_running()` 计数共同保证「paused 只在线程真正退出后成立」。恢复重建监听
  （`start_monitor` 幂等；`begin_stop` 已同步摘槽，因此暂停后立刻恢复不会因旧实例占用
  槽位而启动失败；世代检查防止启动期间被暂停留下孤儿线程），维护等待用「停止位 + 世代」
  双条件唤醒，旧线程不会睡满 30 秒。采集实例被丢弃（例如回收线程创建失败）时
  `ClipboardMonitor::Drop` 同步兜底收尾，不留下已摘槽却仍在监听的线程。暂停期间新复制
  不补录：恢复后监听只在下一次系统剪贴板事件上读取，Windows 不为新监听回放暂停期事件；
  已经越过队列边界、正在 `record_capture` 的一次入库允许完成（数据完整性），但暂停后
  队列中的未处理内容随队列关闭丢弃，不会在恢复后回放。
  ⑤**暂存架自动清理**：`ShelfState::apply_auto_cleanup(enabled)` 真正创建/停止
  `shelf-auto-cleanup` 线程（Condvar 可立即唤醒），关闭时不再每小时醒来空转；
  停止不 join（清理可能正在写文件/SQL），期间状态为 `pausing`。手动清理、已暂存文件
  与文件操作闸不受影响。
  ⑥**提醒暂停**：共享 1 秒调度循环**不停止**（Agent 过期清理、通知摘要、稍后提醒、
  专注/久坐继续）；只在 `tick` 的提醒分支前检查 `reminders_paused`：暂停期间到期提醒
  保持 `fired=0`、不写通知历史、不推进重复任务；恢复后按既有过期补偿补触发
  （>60s 标注「补触发」；超过 `overdue_grace_hours` 仍入库历史但不弹窗/出声）。
  ⑦**UI**：模块页标题栏/工具区提供 Pause/Play 图标按钮（`components/lifecycle/ModuleRunControl.tsx`，
  loading / disabled / aria-pressed / `data-tip` 说明暂停范围）；资源管理新增
  「功能运行」分区（`components/resource/RuntimeModulesSection.tsx`），按 resident/task/
  shared/ondemand 分组展示实际状态、后台活动标记、暂停范围与真实错误。隐藏导航入口后
  模块仍出现在该分区并可独立暂停；恢复运行不改变导航显隐，反之亦然。分区活跃 = 当前分区
  可见 **且** 完整面板可见（`useFullViewVisible`）；分区首次访问后保持挂载，但隐藏期不因设置
  变化发查询，重新显示时补一次。长期停用模块（`clipboard_enabled=false` /
  `actions_enabled=false`）的按钮禁用并明确提示「先在设置中启用」，不存在只改暂停字段的
  假恢复。
  ⑧**兼容**：`reminders_paused` / `actions_paused` 为带默认值的新键（旧库/旧备份缺键 =
  false），设置备份仍走 `application_settings` 全量规则；未改动迁移历史与命令签名；
  `clipboard_paused` 的持久化语义不变，但重启时不再「先启动再拒绝采集」——
  暂停状态启动直接不创建监听与维护线程。
  ⑨**行动中心暂停与停用分离（2026-11-07 复查）**：`actions_enabled` 保持长期停用语义
  （后端 `actions::feed` 返回空 Feed、徽标归零）；新增 `actions_paused` 只停前端自动聚合
  刷新与徽标更新。暂停时 feed 查询仍可用，页面手动刷新/历史/通知照常读取，Agent 原始事件
  继续入库；`shouldRefreshActions()` 同时检查停用与暂停，`useActionsStore.load()` 不门控
  （手动查看）。目标模块控制键登记为 `actions_paused`，不再复用 `actions_enabled`。
  ⑩**真实探针（2026-11-07 复查）**：生命周期不再对已有运行时事实的模块固定报 `idle`——
  OCR 用 `OcrService::is_busy()`（执行中为 `running` + `ocr-task`）；工作流读引擎全局活动槽
  （`active_run()`，运行/暂停/取消），专注读后端权威快照（无会话 idle，会话暂停为 paused）；
  应用扫描读取消注册表活跃数；微件统计真实存在的 `widget-<kind>` WebView 窗口；Agent 同时
  检查 Hub 与接入管线消费者线程（`IngestPipeline::is_running()`），仅 Hub 存在不足以报
  running。探针只读内存/既有快照，不新增进程扫描或轮询；无法可靠读取时返回 `error` 而不是
  `idle`。状态与 `background` 字段保持一致（有活动标记才可能 running）。
- 导航排序与固定入口（2026-11-05）：排序与可见性彻底分离，排序只改顺序、不改成员。
  入口分两类：**普通入口**（可隐藏、可排序）与**固定入口**——`locked`（设置，完整面板）
  与胶囊面 `kind="agent-status"`（Agent 状态球）。判定唯一入口为
  `navigationRegistry.isEntrySortable(entry, surface)` / `lockedEntryIds(surface)`，UI 不自行猜测：
  固定入口不渲染上下移动按钮（此前 Agent 状态球有按钮但排序无效），设置入口显示「固定位置」
  徽标。不变量：①`moveEntryInList(ids, id, delta, isFixed)` 对固定项本身或固定目标一律拒绝
  交换，普通项不能借交换「跨过」固定项；②`normalizeNavigationLayout` 把 `locked` 项收敛到
  可见数组末尾（旧配置自愈）；③隐藏项不参与排序，恢复可见时按默认顺序插回；④排序沿用
  `navigationLayout` 的串行写入链，连续点击不产生乱序写入；⑤写入失败保留 UI 原顺序并报错，
  不做乐观假成功。完整面板侧栏三区域：顶部新建、中部可排序入口（`.rail-items`，独立滚动）、
  底部固定区（`.rail-foot`：存在隐藏项时的「更多」+ 设置），固定区不随中部列表滚动且有分隔线。
  （2026-11-06 更正）固定区不再只有设置：新增常驻一级入口「资源管理」（`resource`，
  `locked: true`，默认顺序 10.8，位于设置 11 之前）。两个锁定入口按注册中心默认顺序
  收敛到可见数组末尾（资源管理 → 设置），仍不可隐藏/排序；底部固定区因此渲染两个入口，
  中部 `.rail-items` 依旧是唯一滚动区域，340px 最小高度下溢出入口靠滚动可达。
  同时修正隐藏当前入口后的落点：`safeTabForHiddenEntry` 只在**可排序**入口中选择，
  避免把系统页（资源管理）当作默认首页；只剩锁定入口时仍回退设置。
  （2026-11-07 更正）「资源管理」取消 `locked`，回归**默认可见的普通入口**（默认顺序 10.8
  不变）：可隐藏/排序，底部固定区恢复为「更多 + 设置」；隐藏后仍可从「更多」与设置页
  「数据与资源 → 资源管理」入口卡片进入，不存在导航自锁风险。`safeTabForHiddenEntry`
  因此把它视为正常落点（但仍只在可排序入口中选择，设置保持兜底）。
  停靠胶囊仍可隐藏 Agent 状态球，隐藏只影响入口渲染，不影响 Agent 事件监控与徽标计数。
  原生几何契约：停靠形态完全由 `SetWindowRgn` 决定，`docked-full` 对应
  `set_capsule(hwnd, None)`（整窗圆角区域，`GetWindowRgn` 包围盒等于窗口矩形，**不是**
  「无区域」）；四向吸附后窗口保持用户模式尺寸并沿停靠边齐平，沿边位置由持久化
  `centerRatio` 决定；点击命中与区域一致（`WindowFromPoint` 面板内命中主窗、面板外不命中）。
  四向真机证据见 `tmp/acceptance/navigation-layout-fix/native-summary.json`。
  （2026-11-06 更正）排序算法从「相邻交换、固定项不可跨越」改为**可排序子序列内相邻交换**：
  `moveEntryInList` 的 `isFixed` 谓词只决定谁不可移动，固定入口不再是普通入口之间的障碍——
  普通入口可以跨过固定项排序（固定项原地不动）。此前「固定项不可跨越」会让夹在普通分类之间的
  Agent 状态球挡住一侧全部排序操作，与 UI 禁用逻辑叠加成「点了没反应」。配套变化：
  ①`moveNavigationEntry` 的固定谓词与 UI 共用 `isEntrySortable`（此前只认 `locked`，胶囊
  Agent 状态球可被底层 API 交换）；②`normalizeNavigationLayout` 把胶囊 `agent-status` 收敛到
  可见数组**端头**（与 locked 收敛到末尾并列），旧配置（Agent 夹中间/末尾）读取即自愈，
  普通分类相对顺序保留，隐藏的 Agent 不被重新显示；③设置页上/下按钮的可用性按
  「可排序子序列内是否还有前/后邻居」判定，与底层语义一致。复验证据：
  `tmp/acceptance/navigation-layout-fix/repro-final-summary.json`、`native2-summary.json`
  （2026-11-06，EXE sha256 `DA61A842…`）。
- 导航路由恢复、写入串行与启动加载门（2026-11-06，导航/页面生命周期专项）：
  ①**隐藏当前入口后的安全恢复只有一个实现点**——`FullView` 以「导航配置变更」驱动：
  记录当前页所属入口的 `{id, hidden}`，仅在**可见 → 隐藏**这一次迁移上调用一次
  `safeTabForHiddenEntry` + `setTab`。因此「从更多/快捷键/通知/深链主动打开本来就隐藏的页面」
  没有该迁移，不会被强制重定向（隐藏 ≠ 禁止访问）；也不存在「持续检查 tab 是否可见并纠正」
  的 Effect（那会让隐藏功能无法通过「更多」进入）。旧实现只写在设置页的局部操作路径里，
  且用写入前的旧快照计算安全页，连续操作时可能选到刚被隐藏的页面，已删除。
  安全页优先级：仍可见的任务页 → 左侧第一个可见入口覆盖的页面（合并入口按
  `collectionSub` 落在 inbox/shelf，`notes` 子页在切页成功后恢复）→ 设置页。
  ②**草稿门禁不因恢复而绕过**：`setTab` 的 `switched/pending/blocked` 语义原样生效——
  未保存草稿只记录 `pendingTab`（用户确认才切、取消则留在原页继续编辑），保存中直接
  `blocked` 并就地提示；恢复不会强制切页、不会丢弃编辑内容，入口已隐藏的页面仍可保存/退出。
  ③**写入串行 + 进行中状态**：`navigation_layout` 的读-改-写在 `navigationLayout` 串行链内完成
  （每次都读最新已落库配置，不基于渲染快照），设置页在写库期间把**全部**开关/排序/恢复按钮
  一致禁用、列表 `aria-busy`、显示「正在保存…」——「可点击」与「会被执行」严格等价，
  不再出现旧实现「其它行仍可点但处理函数直接 return」的静默丢弃；在途点击不排队
  （不产生无界请求），失败就地显示真实错误且保留上次配置。
  ④**消费者门控补全**：`useActionsStore.hasActionsFeedConsumer()` 改用
  `hooks/useMainUiVisible.isFullViewVisible()`（mode=full 且未停靠）——极简/紧凑模式下侧栏与
  行动页都不渲染，不再被误判成有消费者；`scheduleActionsRefresh` 的去抖回调**执行前重新验证**
  消费者（窗口内切走即放弃本次聚合，恢复时由 FullView/ActionCenterPanel 的恢复路径补刷新）。
  历史页的两个事件监听是页面独占资源：`useFullViewVisible()` 为 false 时不注册、恢复可见时
  重新注册并补一次 merge 刷新（异步 `listen()` 迟到兑现由 `subscriptions` 作用域立即反订阅），
  隐藏期间的筛选变化也不再发三条历史查询。
  ⑤**启动加载门**：`mode` 与 `navigation_layout` 都来自设置，设置未就绪时外壳只渲染中性占位
  （`ShellBootState`，`.shell-boot`），不按默认值渲染完整面板与默认导航（消除启动闪烁）；
  占位**不计入一次视图激活**（`DeferredView.active` 仍要求 `settingsReady`），真实模式是
  极简/紧凑时不会把 `FullView` 白挂载进隐藏槽。读取失败由 `useSettingsStore.loadError`
  驱动占位显示原因 + 重试（重试成功自动进入正常界面），不会变成永久空白。
  测试：`NavigationVisibility.integration.test.tsx`（安全恢复/草稿 pending/cancel/blocked/合并子页/
  主动打开隐藏页不重定向）、`NavigationVisibilitySection.test.tsx`（在途全禁用 + 后续操作生效 +
  失败恢复）、`useActionsStore.test.ts`（mode 门控 + 调度前复验）、`HistoryPanel.test.tsx`
  （隐藏不注册/恢复重注册/20 次往返净监听不增长）、`App.shell.test.tsx`（加载门/失败重试/
  紧凑模式不误挂载）、`navVisibility.test.ts`（安全页子页语义）。
- 导航排序交互升级（2026-11-13）：状态仍只有 `navigation_layout` 一份真源，新增四种输入方式
  共用同一套顺序实现（`navVisibility.moveEntryInList` / `moveEntryToIndex`）：
  ①**拖拽**（`hooks/useNavDragSort.ts` + `lib/navReorder.ts`）：手柄或行内非交互区起拖，
  拖拽期间**不改顺序数组**，只按「拖拽开始时测量一次的行矩形」计算落点并用 transform 让位，
  松手才提交一次；靠近列表上下边缘时按距离线性加速自动滚动（只滚列表自身），Esc 取消；
  固定入口（`locked` 设置 / 胶囊 Agent 状态球）不参与让位、落点被钳制在可排序段内；
  ②**长按连续移动**（`hooks/useNavStepRepeat.ts`）：按下立即移动一格，400ms 后每 140ms 重复，
  会话锁定稳定入口 ID + 指针捕获，行移动后按钮节点不变、目标不丢失；到边界/松开/指针离开
  区块/窗口失焦/页面隐藏/组件卸载都会清理计时器与监听；
  ③**固定调整条**：任一入口进入调整态后列表下方出现位置固定的上/下按钮与「第 x / y 位」，
  连续微调时鼠标不必追随移动的箭头；不覆盖列表内容，不随每次移动滚动页面；
  ④**键盘与无障碍**：行内 Alt+↑ / Alt+↓ 调整，排序后按稳定 ID 把焦点还原到同一逻辑按钮，
  `aria-live` 只播报最终位置（长按过程不逐格朗读）；
  ⑤**写入合并**：`hooks/useNavOrderDraft.ts` 维护「草稿顺序」，最后一次移动后 320ms 落库、
  连续操作最长 1000ms 强制落一次；切界面/改显隐/恢复默认/卸载前先 `flush()`，避免用旧顺序
  覆盖显隐写入；写库失败丢弃草稿回到后端真实顺序并就地提示。排序列表自身是滚动容器
  （`max-height: clamp(200px, 42vh, 360px)`），滚轮/自动滚动都不滚动设置页本身。
  数据契约不变：仍是 `navigation_layout` version 1，无新设置键、无迁移。
- 导航排序二轮修复（2026-11-14）：**跨界面即时同步 + 明确的保存失败语义**。上一轮验收发现：
  设置列表已变化但侧边栏/胶囊仍读已提交配置（合并窗口 + 写库期间不一致）、`flush()` 吞掉
  写入失败导致显隐/恢复默认继续执行、键盘路径绕过写入忙状态。
  ①**乐观意图层**（新增 `lib/navOrderIntent.ts`）：拖动/长按只把「尚未落库的顺序」发布到
  模块级共享层（每界面一份、单调递增 `seq`），`useNavigationLayout()` 把它叠在已提交配置上
  并订阅版本号 —— 设置列表、`FullView` 侧边栏、`CapsuleRail`、帮助入口在**同一次 React 更新**
  里看到同一顺序；意图不持久化、只表达顺序（应用时按已提交集合过滤，隐藏项不会复活）、
  写入成功即清除、失败即回滚，SQLite 仍是唯一事实源。新增 `useCommittedNavigationLayout()`
  作为草稿基准与回滚目标，避免「从上一份草稿再推一次」。
  ②**序号裁决过期写入**：收尾只处理「仍然是当前序号」的意图 —— A 的响应晚到不会把界面回退到
  A，B 失败也不会清掉更新的 C；`persistNavigationLayout` 的读-改-写基准改为「已提交 + 未落库
  意图」，因此任何导航写入都不会用旧顺序覆盖刚做的调整。
  ③**失败语义**：`useNavOrderDraft.flush()` 成功 resolve、失败 reject（错误同时就地展示）；
  显隐切换在 `flush()` 失败时**不执行**（不静默丢排序）；恢复默认是整份覆盖，改为 `discard()`
  丢弃待保存意图后直接写默认值（不再为一份即将被覆盖的顺序制造可能失败的写入）；卸载时仍用
  快照落库，失败写 `console.warn` 留痕（不再空 catch）。
  ④**忙状态分层**：排他写入（显隐/恢复默认）继续置 `busy` 并阻止新的排序、长按、拖拽与
  `Alt+↑/↓`（`step` 与键盘路径共用同一判定，不再只依赖按钮 disabled）；排序草稿的合并写入
  **不**设 busy，连续拖动/长按不会被中断。
  ⑤**调整条滚动**：新增 `lib/revealInScroller.ts` 取代 `scrollIntoView` —— 只找最近的可滚动
  祖先、只做纵向、只在越界时补最小差额（不居中、不滚动无关容器）；窄窗（≤400px）调整条省略
  重复的长名称并保留位置数字，手柄命中区从 14×20 提到 16×22；保存失败提示移到列表上方。
  测试：`lib/navOrderIntent.test.ts`、`lib/revealInScroller.test.ts`、
  `NavigationVisibility.sync.test.tsx`（即时同步 / 10 次连续移动 / 过期写入 / 失败回滚 /
  键盘忙状态 / 界面隔离 / 卸载落库）。
- 导航排序三轮收口（2026-11-14）：**写入结果协议 + flush 收敛 + 切换事务**。二轮之后仍有三条
  退出路径没有明确语义：
  ①**写入结果协议**：排序写入从「返回错误字符串」改为显式结果
  `{ status: "success" | "superseded" | "failed" }`（`NavWriteResult`）。`flush()` 现在同时
  检查**已经在途**的写入结果 —— 旧实现只 `await`，失败信息留在返回值里没人看，显隐切换会在
  排序其实没保存时继续执行。当前意图失败 → `flush()` reject（调用方中止依赖操作；意图已按序号
  回滚并就地提示）；过期意图失败 → 只代表那一笔没落库，不算本次成功也不终止流程，`flush()`
  继续保存仍然有效的意图，不会误回滚更新的意图。
  ②**flush 收敛语义**：删除「最多 4 轮就当完成」的上限，改为「目标界面没有待保存意图且没有在途
  写入」才 resolve；轮次上限（8）只作异常保护，命中时显式失败（`导航排序仍在持续变化…`），绝不
  静默留下未保存排序。调用方在 `flush()` 前用 busy / 切换事务锁封住新的排序输入，正常 1–2 轮
  收敛。
  ③**界面切换事务**：`onSurfaceChange` 先停长按与拖拽、同步置 busy 封住全部排序入口，再
  `flush()` 旧界面，**成功后才**切到目标界面；失败则留在原界面 + 真实错误（顺序已回滚），可
  直接重试。`switchTaskRef` 保证同一时刻只有一个事务（连点不会产生第二份快照），事务期间两个
  界面按钮禁用，结束后若焦点掉到 body 就按稳定界面标识还给对应按钮。
  ④**卸载 / 恢复默认**：卸载先等在途写入收尾，再决定是否补写（同一份意图不重复提交），在途
  失败写 `console.warn` 留痕；`mountedRef` 阻止已卸载组件再写状态；恢复默认仍走 `discard()`，
  在途旧写入被串行链排在默认值之前，不会覆盖默认顺序。
  测试：`hooks/useNavOrderDraft.test.tsx`（在途失败 / 过期失败 / >4 轮持续输入 / 卸载去重 /
  卸载失败留痕 / 卸载落库）；`NavigationVisibility.sync.test.tsx` 增补在途失败中止显隐、在途
  恢复默认、切换事务成功 / 失败 / 重试与输入封锁。
- 导航分组归属与行内操作列（2026-11-15）：跨组拖拽后不再按入口静态 `group` 重新分桶，
  侧栏标题和真实顺序共用同一份归属。
  ①**数据契约**：`NavLayoutConfig` 新增可选 `leftGroups: Record<entryId, NavGroup>`，仍写入
  `navigation_layout` 同一份 version 1 配置，不新增设置键、Store、localStorage 或迁移；
  缺省字段按注册中心 `group` 回退，隐藏入口的归属也保留。
  ②**收敛边界（2026-11-16 更正）**：`reconcileLeftGroups(order, groups, movedId)` 只按落点
  前后邻居给**被拖入口**归组；其他入口（含隐藏入口）的原归属保持不动，旧配置已有的重复
  标题段不在数据层批量合并。`normalizeNavigationLayout` 只补齐分组映射，不再清洗重复段；
  重复标题由 `WorkbenchShell.navSections` 在渲染层抑制（同一可见分组标题最多出现一次），
  `left` 顺序与 `leftGroups` 归属仍按用户保存值呈现。
  ③**写入链路**：`useNavOrderDraft` 的乐观草稿和写入同时携带顺序与 `leftGroups`；
  `navOrderIntent` 与设置页排序共用这份归属，因此侧栏和设置页不会各自推导出不同标题。
  ④**视觉与交互结构（2026-11-16 全行拖拽整改）**：普通行固定五列
  `28px 20px minmax(0,1fr) auto 24px`，行首 `GripVertical` 17px 手柄只作视觉提示
  （`span`、`pointer-events:none`、默认低对比灰、悬停强调色、拖拽轻背景），行尾 24×24
  的 ×（默认 opacity 0，行 hover/focus-within 显示）；固定首页/设置/更多保留空轨道。
  **可排序行的整行都是拖拽面**：行容器承接 `pointerdown`，从手柄、功能图标、名称、徽标
  和行内空白都能起拖；纵向移动达到 6px 且纵向大于横向才进入排序，横向移动不触发垂直排序。
  页面切换仍是独立 `button`（`data-nav-page` 占功能图标/名称/徽标三列），× 仍是独立
  `button` 并阻止事件冒泡；行内点击（含手柄与空白）打开页面，× 只隐藏、不切页，× 区域
  不成为拖拽起点。外层是普通布局容器，不再出现 `role=button` 容器内嵌 button；排序后的
  焦点恢复到页面按钮。拖拽结束后的补发 click 由「一次性 pending 标记 + 350ms 时间窗」
  双重抑制，页面按钮/行的真实 pointerdown 或 Enter/Space 会先清掉标记，因此正常点击/键盘
  激活不受影响（2026-11-16 修复并行测试下时间窗竞态）。
  **不再有 `@media (max-width:760px)` 导航降级**：导航宽度只由用户设置的实际宽度和根节点
  `--wb-nav-width` 决定，窄窗口优先收起右侧上下文栏/压缩中央内容，不再把导航强制压成
  56px，也不会因窗口变窄隐藏名称、手柄或 ×。
  ⑤**导航宽度临界点与名称 tooltip（2026-11-16）**：临界点设在最小可拖拽宽度之下，
  `WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH = 180`（`WORKBENCH_NAV_WIDTH_MIN = 180`）。
  导航实际宽度按整像素取整后 **<180px** 时根节点 `data-nav-compact="true"`，CSS 隐藏
  `.wb-nav-label`；动态行容器/页面按钮与首页/设置/更多只在该状态挂 `data-tip`。
  **180px 是最小拖拽宽度，仍能放下名称，因此 180px 起显示名称、不挂名称 `data-tip`**，
  不留下图标态的无信息空白轨道；181px、200px、240px、280px、320px 同样显示名称。页面按钮
  因有可见文字也不会触发 TooltipLayer 的 `aria-label` 回退；拖拽手柄与 × 在宽态用
  `data-tip-skip` 抑制自身回退提示。实际宽度由 `ResizeObserver` 校正，**不再依赖窗口宽度
  媒体查询**；取整是为了避免名义 180px 实测 180.4px 时因亚像素误差误折叠（180.4→180 保持
  名称，179.4→179 进入图标态）。窗口 700px + 导航 320px 也必须显示名称。
  **⑥导航宽态下限改为实测名称宽度 + 96px 图标轨（2026-11-17，更正 ⑤ 的固定 180px）**：
  `WORKBENCH_NAV_WIDTH_RAIL = 96` 成为最小可拖拽宽度（导航内边距 16 + 手柄 24 + 图标 32 + × 24），
  折叠判据 `shouldCompactWorkbenchNavLabels(width, labelFitWidth)` 改为按“名称完整显示所需宽度”
  整像素比较；`resolveWorkbenchNavWidth` 把宽度吸附到两个稳态之一：图标轨，或 ≥ 名称所需宽度。
  WorkbenchShell 在挂载/名称或语言变化后给根节点临时加 `data-nav-measuring="true"`，用行网格
  固定轨道（28/20/24 + 4 段 4px 列间距 + 行内边距 6）加名称 `scrollWidth`、徽标宽度实测所需
  宽度，同步量完立即撤销（浏览器不绘制中间态）；jsdom/首帧量不到时回退 180px 兜底阈值。
  拖拽过程中宽度连续跟手，低于名称所需宽度即按 `data-nav-compact` 隐藏名称；松手（或键盘
  调整）后低于名称所需宽度一律落回 96px 图标轨并落库；旧配置停在 180px 这类“名称被遮住”
  的宽度时，只在量到名称宽度后吸附一次。图标轨同时隐藏 `.wb-nav-label` 与 `.wb-nav-badge`，
  行网格收为 `24px 32px 24px`：图标居中、悬停不跳动，手柄与 × 保留 24px 轨道与命中区、
  悬停/键盘聚焦才显现，徽标计数并入名称 tooltip；分节标题压成一条分隔线。
  **⑦图标轨收紧到 72px / 行高 40px（2026-11-20，更正 ⑥ 的 96px 与三轨网格）**：
  原图标轨为 24px 手柄轨道 + 20px 图标 + 24px × 轨道，实际渲染宽度 96px、行高 36px，
  收起态显得稀疏。现改为：`WORKBENCH_NAV_WIDTH_RAIL = 72`，行高 40px，动态行页面按钮
  收成 36×36 居中命中块；手柄（18px）与 ×（20px）不再占固定网格轨道，改为行内左右浮层，
  `pointer-events`、24px 以上命中区与悬停显隐规则不变；分节标题仍压成 1px 分隔线
  （此前 `display:none` 会让分隔线规则失效，已移除）。后端 `settings` 的 `navWidth`
  校验下限同步从 96 调到 72，旧配置 96 仍按合法宽度加载，不强制迁移。
  Agent 统一图标 `AgentIcon` 为自绘「六边形 + 四角星芒」（`data-agent-icon="core"`）：
  六边形跟随 `currentColor`，星芒使用主题 Token `--icon-accent`，默认 18px / stroke 1.75，
  全项目 Agent 入口/胶囊/工作面板同步生效。左侧导航七枚核心图标（工作台首页/工作台/应用/
  组件库/Agent/微件/工作流）由 `components/ui/NavIcons.tsx`（六枚）+ `AgentIcon` 提供，
  入口映射统一由 `navigationRegistry` 持有；2026-12-01 按图标提案重设计，并完成 14–24px
  尺寸与浅色/深色主题验收。
  测试：`WorkbenchShell.dragSort.test.tsx`（含整行拖拽面、纵向 6px 主导阈值、横向/触屏
  不误触、× 独立、跨组标题、尺寸/网格/DOM 语义、隐藏、180/200/280/320px 宽态与窗口
  700px + 320px 导航）、`AgentIcon.test.tsx`（六边形 + 四角星芒与强调色 Token）、
  `NavIcons.test.tsx`（六枚图标统一契约与 `--icon-accent`）、
  `navVisibility.test.ts`（38 项，含重复段不批量改写与 movedId 边界）、
  `useNavOrderDraft.test.tsx`（6 项）、`navOrderIntent.test.ts`（11 项）。
- 导航拖拽视觉重构（2026-12-05，规范见
  [22 可排序导航拖拽视觉与状态规范](ui-themes/22-navigation-drag-visual-spec.md)）：
  旧实现把插入线画成「全宽 `left/right: 8px` + `--z-sticky`」的横线，被拖行按指针 1:1 跟手，
  必然停在行间隙上，于是线压在手柄与文字上，`box-shadow: 0 0 0 2px` 再把 2px 扩成 6px 光带。
  本轮按「职责与空间分离」重写，**不改排序与持久化链路**：
  ①**几何单源**：行网格五列与内边距抽成 `.wb-nav` 上的 `--wb-nav-handle-track` /
  `--wb-nav-actions-track` / `--wb-nav-col-gap` / `--wb-nav-pad-inline-start|-end`，行与插入
  指示器共用；指示线水平边界只由 `--wb-nav-indicator-inset-start/-end` 决定（宽态 = 手柄列
  之后 32px / 行尾操作列之前 30px，图标轨 20/20），不再用相对整条侧栏的固定坐标。
  ②**独立指示器**：`.wb-nav-drop-indicator` 是列表内绝对定位层（`top` 用内容坐标含
  `scrollTop`，`pointer-events: none`，`--z-content`），2px 强调线 + `--radius-pill`，
  `translateY(-2px)` 让下边缘正好贴住目标槽位顶边；不再用导航项边框，也不再带光晕。
  ③**固定手柄轨道 + 槽位吸附预览**：手柄宽度取 `--wb-nav-handle-track`，行宽/文字位不随
  hover 或拖拽变化；被拖行改为吸附目标槽位（`useNavDragSort` 新增 `positioning: "snap"`，
  `offsetY` = 目标槽位 top − 源槽位 top）并以 `--z-sticky` 浮起（抬升面 + 26% 强调描边 +
  `--elev-2`），`pointer-events: none` 不参与命中；预览与指示线几何上不重叠，因此不靠继续
  抬 z-index。占位仍是「被拖行保留布局槽位 + 邻居按行距让位」，不叠加第二套 ghost/spacer。
  ④**无效落点**：指针横向离开列表即无效（`requireInsideX`）——隐藏指示线、预览回自有槽位、
  描边与阴影降级（`data-nav-drop-valid="false"`）；拖拽期抑制 `:hover` 背景并全程 `grabbing`。
  ⑤**语义**：`lib/navReorder.ts` 新增 `resolveNavDropTarget` / `navDropRelation`（before/after +
  锚点）；指示器与 `onDrop` 共用同一个 `finalIndex`（`moveEntryToIndex`），不再出现「线在 A、
  实际插入 B」。
  ⑥**未改**：`navigation_layout` v1、`useNavOrderDraft` 合并写、意图层、跨组归属、点击/× /
  键盘路径；设置页排序列表仍用跟手定位，差异登记为技术债（规范 §10）。
  测试：`navReorder.test.ts`（before/after、首末位）、`WorkbenchShell.dragSort.test.tsx`
  （指示器契约、吸附位移、横向无效、取消清理、CSS 契约）。
- 设置页信息架构（2026-11-06，一级分类 + 查找定位）：设置页从「十几个分组纵向堆叠」
  改为**六个一级分类**（通用与外观 / 功能与应用 / 通知与语音 / 数据与资源 / 接入与诊断 /
  帮助与教程），同一时刻只渲染当前分类的分组。
  ①**注册表唯一事实源**：`lib/settingsCategories.ts` 的 `SETTINGS_SECTION_META` 声明每个稳定
  分组的标题 Key、所属分类与搜索别名，`SETTINGS_CATEGORIES` 声明分类标题/说明/图标/顺序；
  设置页与「查找设置」都从这里派生，**不再维护第二份手写索引**——历史缺陷（新增
  `diagnostics-logs` 时漏加跳转索引）由 `settingsCategories.test.ts` 的完整性断言拦住：
  分组漏归类、重复归属、分类为空、标题 Key 在中英词典缺失、`diagnostics-logs` 不可定位
  都会直接失败。分类身份一律用稳定英文 ID，不按中文标题匹配。
  ②**分类导航**：`SettingsCategoryNav` 是紧凑 tablist（`role=tablist/tab/tabpanel`、
  `aria-selected` + `aria-labelledby/controls`、漫游 tabindex、方向键/Home/End 移动并激活）；
  默认 3 列 × 2 行，窗口收窄按 `@media` 降为 2 列 / 1 列（标签换行不截断），
  选中态只用边框 + `--accent-soft` + 文字对比度表达，不加阴影。
  ③**状态与持久化分离**：分组展开偏好仍存 `taskdock.settings.sections.v1`（结构未变，
  旧偏好继续有效）；分类选中态单独存 `taskdock.settings.category.v1`（版本化、未知/损坏
  回退首个分类），互不影响，也不进业务配置/备份/IPC。
  ④**跨模块定位**：`requestSettingsSectionReveal(id)` 语义扩展为「切分类 → 展开分组 → 两帧后
  滚动定位」，覆盖设置页尚未挂载（sessionStorage 意图）与已挂载（window 事件）两条路径；
  「更多 → 自定义导航」、工具面板 → 应用管理、剪贴板页「剪贴板设置」均复用该入口，
  不再只切到设置页而不定位。分类切换回调保持引用稳定，避免跨模块监听被反复注册。
  ⑤**按需加载**：设置页挂载时不再并发读取备份列表与剪贴板统计/状态；`loadPanelData` 拆成
  `backups` / `clipboard` 两个切片，只在对应分组首次展开时读取（成功后标记，失败解除标记
  以便重试），分类切换本身不产生查询。
  ⑥**状态保护**：切换分类会先提交「输入后需失焦才提交」的剪贴板排除名单草稿（失败仍走原有
  Toast），避免卸载输入框丢草稿；危险操作确认框与添加应用子页面是面板级状态，切分类不丢。
  测试：`lib/settingsCategories.test.ts`（完整性/持久化/匹配）、`SettingsPanel.test.tsx`
  （分类切换只渲染目标内容、跨分类展开保持、查找定位、按需加载与重试、键盘与 aria 关联、
  草稿提交）。
- 智能剪贴板（v0.6 起进入侧边栏）：完整模式为**第 4 个导航入口**（任务 / Agent /
  行动 / 剪贴板 / 历史 / 设置），**完整模式标题栏不再保留剪贴板入口按钮**；
  任务关联场景仍以
  次级抽屉呈现（`openClipboard({ linkTask })`），紧凑/最小模式因没有侧栏，
  标题栏保留临时抽屉入口（`TitleBar.test.tsx` 锁定该行为）。
  业务内容抽到 `ClipboardWorkspace`，页面与抽屉共用同一份加载 / 订阅 / 操作逻辑，
  `useClipboardStore` 用全局引用计数保证**整个应用只有一条 `clipboard-changed` 监听**；
  列表 DTO 只含预览，完整正文/大图按需读取；所有粘贴与 Agent 导出均为显式操作。
  模块与边界见 [clipboard/02-architecture.md](clipboard/02-architecture.md)，
  导航迁移说明见 [ui-themes/10-clipboard-navigation.md](ui-themes/10-clipboard-navigation.md)。
- 行动中心（v0.5）：`useActionsStore` 去抖单飞刷新（1200ms），事件批量到达只唤醒一次；
  `ActionCenterPanel` 提供 kind/来源/任务/优先级筛选、覆盖度披露、ack/unack、
  跳转 Agent 会话或任务上下文。
- 任务上下文抽屉（v0.5）：`TaskContextDrawer` 复用次级抽屉视觉，按需加载
  `task_context`；现场恢复进度订阅 `workspace-restore-progress`，与剪贴板抽屉互斥。
- 应用中心（v0.10）：左侧「应用」入口位于 Agent 与行动之间（`RAIL_ORDER` 视觉顺序；
  **不占 Ctrl+数字**，快捷键仍严格按 `TAB_ORDER`）。`AppsPanel` 与胶囊应用面板、设置
  应用管理三端共用 `useNavigationStore` + `navigation_targets`：添加复用
  `AppPicker standalone`、编辑复用共享 `TargetEditForm`、启动/聚焦复用 `navNavigate`。
  运行态来自 `nav_target_running_states`（复用 `app_discovery::running_states` 的真实
  窗口枚举 + 进程快照），只在打开页面 / 启动成功后按需查询一次，**不轮询**；
  `has_window/process_only` 才算运行中，`unavailable` 表示配置失效，不作推断；保存的 exe
  路径随版本升级失效但同类进程仍在运行时，按实际运行态显示，只有确实未运行才报
  `unavailable`（2026-11-11）。
- 应用搜索与图标（v0.11）：`lib/appSearch.ts` 统一搜索（中文连续子串、英文大小写不敏感、
  身份绑定别名、完全匹配 → 前缀 → 包含 → 别名排序）；选择器搜索「已发现集合」，
  应用中心/胶囊搜索「已配置集合」。`components/ui/AppIcon.tsx` 按需异步取真实 Windows 图标
  （扫描先出文字、图标补充，失败统一回退字母，不阻塞选择）。`AppPicker` 新增
  `variant="page"`：工具面板/应用管理/设置页的「添加应用」改为内容区子页面（返回、搜索、
  分类横向滚动、多选批量添加、手动添加、当前窗口选择均在同一页面内切换），任务关联场景仍用
  模态选择器。
  **搜索未命中受控补扫（2026-11-06）**：添加页搜索先从当前索引（`searchApps`）取结果；
  关键词无匹配时防抖 500ms、冷却 60s 后强制触发一次扫描（`loadApps(true)` 绕过 5 分钟 TTL，
  用于发现扫描后新安装的应用）。扫描在途不叠加请求，分类筛选不是「全部」时不补扫
  （分类是本地过滤，补扫不改变命中）；首次扫描失败交给显式重试。补扫完成后仍无匹配时
  提示「已重新扫描，仍未找到」，与「正在继续扫描，暂未发现」明确区分；代际由 `scan_id`
  隔离，旧批次不污染新请求。图标缓存采用「容量上限 + 淘汰最旧一批」（前端 512/64，
  后端 512/64），不再整体清空，避免在视图标整批重新走 IPC。
- 应用添加入口与快捷方式类型（2026-11-04，v33）：胶囊「+」与应用中心「添加应用」写入一次性
  `useUiStore.appsAddRequest` 后展开完整窗口并切到「应用」页，由已挂载的 `AppsPanel` 消费一次
  并打开 `AppPicker` 添加子页面；保存/批量完成后回到应用中心并立即刷新，**不再绕经设置页**，
  设置页内发起的添加仍停留在设置上下文。同一程序可同时存在一条普通应用快捷方式（程序身份、
  启动或聚焦）与多条指定窗口快捷方式（稳定窗口身份、优先聚焦该窗口）；窗口选择页改为
  「单选窗口 → 选快捷方式类型 → 确认添加」，添加动作本身不切换用户当前窗口，激活时窗口不存在
  按既有策略降级并如实反馈，不宣称恢复原窗口。
- 应用内快捷键：Ctrl+1…9 与 Ctrl+0 切换标签（顺序取自 `useUiStore` 的 `TAB_ORDER`，
  与视觉顺序 `RAIL_ORDER` 分离；「应用」不分配快捷键，既有 Ctrl+语义不漂移）、
  Ctrl+K 快速添加、Ctrl+Shift+C 剪贴板
  （完整模式切到剪贴板页，紧凑/最小模式开关临时抽屉）；
  输入框内不拦截，窗口聚焦时生效。实现见 `src/hooks/useGlobalShortcuts.ts`。
- 导航显示配置与低频页懒加载（2026-11-04，轻量化专项）：左侧导航支持按入口显示/隐藏
  （`src/lib/navVisibility.ts` + `useNavVisibilityStore` + 设置页「导航显示」区块，
  持久化在 localStorage `taskdock.nav.visibility.v1`，不进备份与 SQLite）。隐藏只影响
  侧栏渲染：页面仍按 tab 渲染，Ctrl+数字语义不变，「设置」始终可见，隐藏项可从导航底部
  「更多」菜单重新打开；隐藏当前入口时自动切到安全页；配置损坏/版本不兼容回退为全部可见。
  完整模式低频页（应用/微件/工作流/历史/规划中心/设置）改为 `React.lazy` 按需加载，
  任务/Agent/行动/剪贴板/收集仍同步加载；新增面板若为低频页应加入 `FullView.tsx` 的
  lazy 列表，并在测试里使用 `findBy*` 等待异步渲染。
- 视觉系统（v0.6）：三个正交维度——视觉预设 `visual_preset`
  （dream-gradient / liquid-glass）、明暗 `theme`、材质 `material`；
  统一在 `useSettingsStore` 一条管道里落到 `html[data-preset|data-theme|data-material]`，
  老组件只认 `--surface-*` 等语义变量，因此两套皮肤共用一套组件代码。
  界面材质跟随**实际生效值**（`materialInfo.resolved`），原生 Mica/Acrylic 失败时自动回退 solid；
  每次重算都重新探测原生材质，系统「减少透明效果」关闭后能真正恢复。
  完整模式改为**左侧垂直导航**（62px，窄窗收敛为 46px 图标轨）。
  **2026-11-01 晚更正（主窗不再用圆角区域）**：真机像素证明 DWM 的圆角裁剪（约 8 DIP）
  与 `SetWindowRgn` 的圆角区域（CSS 物理半径 − 2px）在同一窗口矩形上相交，二者之间露出
  一条透明月牙；区域硬边还会切进 WebView 的抗锯齿弧线，形成「外圈平滑 + 内圈阶梯」。
  现在**完整主窗**改为：`SetWindowRgn` 只设整窗矩形 + `DWMWCP_DONOTROUND`，可见轮廓完全
  由 WebView2 CSS 的 18/20px 抗锯齿弧定义（渐变覆盖到边缘，无月牙、无 GDI 硬边）。
  透明角由 `WM_NCHITTEST` 子类化按 CSS 圆角判定（`point_in_rounded_rect`）；WebView2 的
  真实鼠标命中走子窗口，实际行为与原生 Win11 圆角窗口一致（见验收报告「遗留问题」）。
  区域仍按 hwnd/尺寸/DPI/缓存并用 `GetWindowRgn` 回读校验；胶囊与右键菜单弹窗继续使用
  圆角区域（各自独立的几何）。
  **2026-11-01 深夜二轮更正（恢复原生圆角区域）**：整窗矩形方案在非激活态被真机推翻——
  灰底 200 下窗口矩形四角为纯白 255，CSS 圆角外出现矩形三角（WebView2 失焦回填默认底色，
  矩形区域不裁它）。主窗改为**逐行像素支撑区域** `main_region_rgn()`（`css_support_left`
  按行取 CSS 圆角触及的首个像素，合并为矩形并集）+ `DWMWCP_DONOTROUND`：区域恰好覆盖
  CSS 抗锯齿支撑形状、不覆盖透明像素，定义真实原生圆角，CSS 只负责抗锯齿边缘；删除
  `WM_NCHITTEST` 子类化（圆角区域即命中区）。DWM 原生圆角固定 8 DIP，无法满足 18/20px
  设计半径，故不使用。证据见 `tmp/acceptance/window-corner-unification/report.md` 二轮章节。
  **2026-11-03 更正（四角缩放 + 角热区光标）**：真机反馈四条边可缩放、四角不可拖。根因是
  圆角像素支撑区域把 tauri-runtime-wry `TAURI_DRAG_RESIZE_BORDERS` 的角方块（物理 4×4px）
  裁在区域外，Windows 按区域路由命中，角点消息根本不派发（tao 的四角 HT 分支本身完整）。
  修复：前端 `WindowResizeGrips` 在**区域内的最靠角像素**上接住缩放意图并调用
  `startResizeDragging(NorthWest/NorthEast/SouthWest/SouthEast)`（12 CSS px，跨端契约见下），
  停靠胶囊期不渲染；不给窗口加命中区域、不改几何/吸附/裁剪。
  **2026-11-08 更正（停靠期系统白边）**：深色系统主题下 Windows 11 会沿带边框窗口绘制
  1px 近白系统边框；胶囊翼片尖端半透明，边框会从尖端透出成「锯齿白边」。
  `DWMWA_BORDER_COLOR = NONE` 在本机 23H2 上是 no-op（改色后真机像素不变），因此在
  `window_shape::apply` 的停靠形态清除 `WS_CAPTION | WS_THICKFRAME`，解除停靠后精确还原；
  窗口矩形与客户区尺寸不变，完整窗的原生缩放保留。
  同一处的后续真机反馈（松手后光标回退成普通箭头）根因在**光标层**：系统模态缩放循环退出后
  Windows 重设默认光标，指针静止时不再派发 `WM_SETCURSOR`，WebView2 的 CSS `cursor` 没有机会重新
  生效。修复：`window_cursor.rs` 在 `WM_EXITSIZEMOVE` 后延后一拍（`PostMessageW`）按
  `GetDpiForWindow` 折算的 12 CSS px 热区补 `SetCursor(IDC_SIZENWSE/IDC_SIZENESW)`，并在
  `WM_SETCURSOR` 的 `lParam` LOWORD 为命中测试值（HTCLIENT=客户区），`wParam` 才是窗口句柄；
  命中角热区前用 `WindowFromPoint` 校验像素归属（圆角区域外的角点属于下层窗口，不越权改写）。
  热区边长 12 CSS px 是前端 `.resize-grip` 与 `window_cursor::GRIP_CSS` 的跨端契约，两端单测锁定。
  证据见 `tmp/acceptance/window-corner-resize/report.md`。
  **2026-12-23 补充（四边缩放）**：工作台窗口的 WebView2 内容铺满到窗口边缘后，四条边的原生热区同样
  收不到命中；`WindowResizeGrips` 增加四条 8px 边手柄（`window_cursor::EDGE_GRIP_CSS`），角手柄 12px
  压在边手柄之上；`window_cursor::restore_at_corner` 更名为 `restore_at_grip`，按边/角补
  `IDC_SIZEWE` / `IDC_SIZENS` / `IDC_SIZENWSE` / `IDC_SIZENESW`。

  **CSS 光标与 Windows 原生窗口拖拽光标的技术边界（2026-11-06）：**
  - CSS `cursor: grab/grabbing` 仅在 WebView2 控制鼠标时生效（悬停、非拖动态、应用网格 HTML5 拖放、
    Edge Tab 手动指针拖动）；Tauri `data-tauri-drag-region` 触发的原生 `startDragging` 进入 Win32
    模态移动/缩放循环期间，系统光标由 OS 拥有，CSS 不会反映到系统鼠标。
  - `magnetic.rs` 子类化 WndProc 在 `WM_SETCURSOR`（命中测试值在 `lParam` 的 LOWORD，`wParam` 为
    窗口句柄）按 `WindowFromPoint` 归属校验后补 `SetCursor`，仅用于缩放角热区光标恢复；原生拖动
    期间不强制握拳，接受 OS 默认光标。不新增 `.cur` 资源、全局 Hook、轮询。
  - Edge Tab（极简吸附标签）的光标**完全交还 WebView2**：`grab` / `grabbing` 由 CSS 表达，
    `EdgeTab` 摘掉 `.is-dragging` 后 Blink 重算并 `SetCursor`，鼠标静止也能立即恢复。
    原 `refresh_edge_tab_cursor`（`WM_CURSOR_EDGE_TAB` → `SetCursor(IDC_HAND/ARROW)`）已移除：
    Win32 没有与 `grab/grabbing` 等价的系统光标，强制写入只会在松手后留下手形/箭头，
    并覆盖 CSS 结果。
  - **2026-11-16 拖拽会话身份（token）**：原先前端收到 `window-drag` 的 `start` 后，需要
    在系统模态循环期间调用 `drag_loop_active` IPC 查询来确认「这条 start 属于当前会话」。
    主线程在模态循环内的 IPC 受理时机不可依赖，查询晚于 `end` 返回时会话就永远绑不上代次，
    松手后 `is-dragging` 收不掉，表现为「拳头要等鼠标再动一下才变回手」。
    现在前端在 `pointerdown`（`startDragging` 之前、主线程仍受理 IPC）调用
    `arm_drag_session(token)`；窗口过程在 `WM_ENTERSIZEMOVE` 按 hwnd 取走 token，原样附在
    `window-drag { phase, generation, token }` 的 start/end 上。前端按 token 精确绑定/收尾，
    迟到旧事件带旧 token，天然不误伤新会话；`drag_loop_active` 仅保留为**无 token 载荷**的兜底。
    token 限长 64、字符集 `[A-Za-z0-9_-]`，3 秒未消费即作废。
  - 多入口共享打包 CSS（`cssCodeSplit: false`）时，**弹窗入口不得写无作用域的
    `html / body / #root` 布局规则**：它们会同时作用到主窗（历史故障：tab-hint 页的
    `#root{display:flex}` 把主窗压成 0 宽）。页面级规则一律挂各入口的页面根 class；
    由 `src/styles-entry-scope.test.ts` 与 `scripts/check-entry-css.mjs` 双层守卫。
    逗号分组选择器**逐项判定**（`html, body, #root`、`:is(html, body)` 都算裸根，
    不因同组另有已限定作用域的选择器而放行）。
  - 跨窗口浮层（`tab-hint` 悬停提示）的显示是**可取消的三段式会话**（show → 测量 → fit → 真显），
    以单调代次管理：hide/新 show 使在途 fit 失效，过期 fit 不得重新显示窗口。
  - tab-hint 的**就绪握手**：前端先建立 `tab-hint-show` 订阅、成功后才调用 `tab_hint_ready`；
    未就绪期间的 show 只在后端排队，ready 时补发一次（Tauri 事件无缓冲，提前 emit 会丢）。
    订阅失败/组件卸载不报 ready；窗口销毁复位为未就绪。后端可区分「窗口不存在 /
    监听未就绪 / 已就绪」三态，不用固定延迟或轮询掩盖时序。
  - tab-hint 四个命令（show/hide/fit/ready）必须保持**同步命令**：它们只更新状态并投递
    窗口 API（不创建 WebView、不在命令内阻塞等待消息循环）。Tauri 在 WebView2 消息线程
    （Windows 主线程）内联执行同步命令，show/hide/fit 与 `Destroyed` 事件严格串行，
    reveal 的提交门不会与 hide 交错；改成 `async fn` 会转到 async runtime 线程池，
    必须另行引入提交序号/主线程封送。**窗口创建**命令（如 `show_widget_window`）仍必须
    async（`build()` 依赖消息循环继续运转，见微件章节），两者不矛盾。
  - 悬停提示随真实 Agent 状态更新：只在「提示已显示 + 鼠标仍在标签上 + 文案真正变化」时
    原地推进代次（不 hide、不闪烁），并按单飞/合并限制 IPC 频率；拖动、右键菜单、
    形态过渡、离开标签期间一律不显示。
  - 前端 `useWindowDragCursor/useRailDragCursor/useWidgetDragCursor` 的 120ms 起始守卫只抑制启动扰动
    导致的 DOM 类闪烁，不试图控制 OS 光标；`pointerup/pointercancel/visibilitychange` 为可靠结束信号。
  详见 [ui-themes/](ui-themes/) 目录。

### 7. 智能剪贴板（clipboard/，v0.5）
- `platform.rs` 是唯一的 Win32 层：`AddClipboardFormatListener` 消息窗口监听，
  读取 CF_UNICODETEXT / HTML Format / PNG / DIB / CF_HDROP，快照与恢复、
  `SendInput` Ctrl+V、系统敏感标记检查；非 Windows 为明确降级桩。
  32bpp BI_RGB DIB 合成出的“全透明 PNG”经 `image::normalize_clipboard_png`
  归一化为不透明（仅当所有像素 Alpha=0），避免历史与粘贴结果不可见。
- 剪贴板设置读取 fail-closed：键缺失可用默认值；JSON/类型/范围/数据库读取失败时
  停止自动采集并在抽屉显示“配置异常，自动记录已暂停”，修复需用户显式操作并备份原值。
- 采集分三个线程：`clipboard-monitor` 只把序列号入队（64 条，丢最旧），
  `clipboard-capture` 合并最新序列号/读取/过滤/图片编码，`clipboard-worker` 入库；
  内容队列 8 条 / 128 MB，丢弃计数经 `clipboard_status.monitor` 暴露。
  Windows 剪贴板不可回放，丢弃即丢失，不宣称零丢失。
- 写入统一走进程级 `ACCESS_LOCK` + 内容守卫：本进程所有 `OpenClipboard → 读/写 →
  CloseClipboard` 串行化，修复同进程线程互踩句柄；锁内比较内容后再
  `EmptyClipboard`，不匹配绝不覆盖；恢复仅在内容仍等于本任务最后写入时进行，
  否则保留用户新内容。
- `engine.rs` 纯逻辑：类型优先级（files > image > URL > html > text）、SHA-256 去重、
  预览、高置信敏感特征、来源未知时的保守凭据模式、HTML 消毒、CF_HTML、
  整组富文本、自动分组/恢复决策。
- `store.rs` 持久化：文字入库、图片/缩略图落文件（相对路径），引用安全删除、
  收藏/置顶保护、保留期/条数/容量清理、分页搜索。
- `paste.rs` 逐项粘贴：单活动任务互斥、目标窗口预检（UIPI）、焦点重试、
  条目状态机（`pending → … → settling → unverified`，`confirmed` 无可靠信号不启用）、
  分类型间隔与独立收尾、取消保留未处理项、写入后不盲目重发；只报告“按键已发送”，
  不冒充目标已接收。
- `agent_bridge.rs` 只生成本地导出包（Markdown + 图片 + manifest），无网络上传；
  能力矩阵区分直接发送（不支持）/文件导入（未验证）/桌面粘贴（需窗口、手动）/
  本地导出（可用）。
- 详细设计、测试与限制见 [docs/clipboard/](clipboard/01-requirements.md)，
  整改分类证据见 [clipboard/10-remediation-acceptance.md](clipboard/10-remediation-acceptance.md)。

#### 2026-11-04 采集可靠性加固（工具面板联检轮）

- **读取占用有界重排**：`open_clipboard` 120ms 重试仍被独占（Office 延迟渲染、剪贴板
  管理器等场景）时，事件不再永久丢弃——重排回事件队列（上限 3 次，总等待约 480ms），
  超限才 `read_failed++`；不引入无限重试或无界队列。
- **清空→复制竞态修复**：`clipboard_clear_history` 先记 `clear_seq` 再推进
  `capture_epoch`，两步之间到达的复制旧实现被旧代数误杀；改由
  `cleared_stale_gate`（旧代数**且**序列号不晚于清空水位才丢）判定，序列号为内容
  先后权威证据；事件层与内容层（`QueuedCapture.sequence`）统一。
- **监听盲区计数**：启动/看门狗重启间隙到达的 `WM_CLIPBOARDUPDATE` 此前静默消失，
  现计入 `clipboard_status.monitor.unobserved_events`（新增诊断字段，向后兼容）。
- **IPC 契约归一化（bridge 层）**：Rust `ClipboardFilter.favorite` 为非可选 `bool`
  （无 serde default），bridge `clipboard_view` 在 IPC 边界统一补齐全部字段默认值；
  修复轻量列表只传 `limit` 时被 serde 以「missing field favorite」拒绝的问题
  （此前表现为停靠坞剪贴板面板「读取失败/暂无记录」而完整页正常）。

### 8. 行动中心（actions/，v0.5）
`actions::feed` 是**只读读模型**，与写路径完全分离：确认操作只写 `action_acks` 与通知已读位，
**绝不修改 `agent_runs` / `agent_sessions`**，更晚的事件可以让同一条目重新出现。

- **模块组织（2026-11-29）**：`actions/mod.rs` 保留公共数据契约与 `feed` 编排，并通过原路径
  导出 `ack` / `unack` / `open_session_target`；私有 `query.rs` 负责共享 SQL 判定、筛选和条目映射，
  `pagination.rs` 负责游标，`runs.rs` / `notifications.rs` 分别负责轮次与通知查询，
  `summary.rs` 负责全局计数和来源覆盖度，`acknowledgements.rs` 负责确认、撤销与目标查询。
  数据库连接与事务仍由原调用链持有；拆分不改变 SQL、IPC 或数据库结构。
  `tests/` 按状态语义、分页和启停/覆盖度组织，共用内存数据库造数工具。
- **三个互不影响的类别**（前端分区展示，各自独立分页与计数）：
  - `intervention`（需介入）：`agent_runs.status IN ('waiting','failed')` 且 `origin='real'`；
    状态**只读轮次当前值**，采用「最新事件胜出」，不从事件窗口推断。
  - `notification`（未确认通知）：`notification_history` 中 `is_read=0` 且 `agent_origin='real'`
    的提醒类通知，以及**尚未被行动中心覆盖**的失败通知（同一轮次已是 failed 时不重复占位）。
  - `history`（历史事件）：近 30 天内更新过的真实轮次；完成/断连**只进历史、不进徽标**。
- **来源可信隔离**：所有查询都带 `origin='real'` 条件；自测（`taskdock-selftest-*`）、
  压测（`bench` 来源 / `http-perf-*`）与模拟来源不进入行动中心，也不改变真实状态、不弹系统通知。
- **分类与优先级**：failed=P0、waiting=P1（命中授权关键词时标记 `authorization` 且
  `authorization_inferred=true`，UI 必须标注「推断」）、disconnected/running=P2、completed=P3。
- **覆盖度**：`enabled && transport_verified` 才算「监控中」，并给出 `live/stale/no-events/
  disabled/not-configured` 与一句话解释；不支持的状态不伪造。
- **确认**：`ack(ids)` 幂等持久化到 `action_acks`（ID 形如 `run:<轮次行 ID>` / `notification:<通知 ID>`），
  提醒类同时标记已读；可撤销；历史条目被确认后仍保留在历史里。
- **计数与分页口径分离**：`counts` 走**显式 SQL 聚合**，与筛选条件、分页游标无关（全局总数）；
  列表用 **keyset 复合游标**（只接受服务端下发的 `next_cursor`），单页默认 40 条、上限 200，
  `filtered_total` 为全局筛选总数、`loaded` 为本次加载条数——三者含义不同，前端分别展示，
  新事件到达时不会丢条目、重复或重排。
- 配套：`commands/audit.rs` 提供**测试/压测数据审计**（先 dry-run 预览 → 二次确认 → 自动快照 →
  事务化删除 → 外键校验），只删除「可证明」的测试数据，无法证明归属的数据只报数不删除。

### 9. 工作现场与统一上下文（workspace/、commands/context.rs，v0.5）
- 捕获：任务已关联目标一键成快照（`source=task`），或枚举当前可见窗口勾选
  （`source=manual`）。只记录窗口标题/类名/exe 路径、文件路径、URL；**不读取窗口文本、
  不截图、不存 HWND/PID**。
- 恢复：按项顺序执行，项间默认 350ms；每项独立 try/catch，可取消；
  先尝试复用现有窗口，再按目标类型启动/打开；验证级别如实标注
  （window-confirmed/window-visible/process-spawned/launch-requested/delegated/none）。
- 上限：单快照 30 项、全局 100 个快照；删除任务只把快照降级为手动（`ON DELETE SET NULL`）。
- 统一上下文：`task_context(task_id)` 聚合任务、快照、Agent 会话、关联目标、
  剪贴板素材与待处理动作，前端以单一抽屉呈现；各模块可独立启停。
- 剪贴板素材绑定现场：`clipboard_snapshot_links` 只存关联，不复制内容。

### 10. 分类胶囊（v0.7）

停靠期主窗口**不移动、不缩放**，只切换 Win32 区域（轨道 / 轨道 ∪ 面板），
这是"鼠标在吸附条与悬浮窗口之间来回跳动"的结构性修复。细节见
[docs/ui-themes/13-capsule-redesign.md](ui-themes/13-capsule-redesign.md)。

自 ADR-0033 起，停靠期保留胶囊轨道、分类内容和极简标签。以下历史演进中的「完整面板」已退役。展开完整业务或脱离停靠时打开大型工作台。

- 几何唯一来源：`src/lib/capsuleLayout.ts`（前端布局与命中判定）与
  `src-tauri/src/window_shape.rs::capsule_regions`（区域裁剪），两端单测锁定同一组常量
  （轨道 56×446、面板默认 340×440、间隙 8）。
- 面板宽度可拖拽（2026-11-09）：设置键 `capsule_panel_width`（280–480，默认 340）由面板
  内侧边拖拽调整并持久化；窗口在停靠时按**最大宽度**预留容器（垂直 544×446 / 水平
  480×504），拖拽只改 Win32 区域与 CSS 变量，不触发原生 resize。旧库缺键按默认 340
  兼容；六类面板统一按自身宽度做容器查询，应用网格 1–5 列自适应。
- 区域：折叠 = 轨道圆角矩形；展开 = `CombineRgn(RGN_OR)` 合并两块圆角矩形，
  应用后 `GetWindowRgn` 回读验证（包围盒 + 中心点 + 间隙点）。胶囊仍由区域定义可见外形
  （区域外的容器部分不绘制、不接收鼠标）；区域半径比 CSS 圆角小 2 物理像素
  （`REGION_AA_INSET`）。主窗也使用同一内收口径（2026-11-01 深夜二轮更正，
  见 §6）。
- 几何事务：停靠时窗口**归一**为容器尺寸（大于容器也收拢，覆盖 Aero Snap 的半屏
  尺寸）；尺寸/移动/区域任一步失败都回滚到进入停靠前的用户矩形，并抑制
  `window_rect` 持久化 2.5s。区域写入失败时先校准回当前相位形态；仍失败则保持
  相位、置 `regionUnsynced` 并有界退避重试，绝不把「off 请求已发出」当成已解除。
- 状态：`useEdgeSnap` 仍是唯一写入方（五相状态机 + `docked-visible → docked-revealed`
  新转移）；`useCapsuleStore` 只保存"当前分类"这一纯 UI 选择，且**恒有值**——
  收起面板不清空分类，面板可见性只由相位决定（避免两处状态源的提交时机差）。
- 数据：任务/Agent/剪贴板/应用全部读既有 store 与既有命令，不新增轮询、不新增状态源；
  Agent 徽标只统计 waiting + failed。
- 兼容：`snap_state` 新增可选 `center`；停靠期不写 `window_rect`；
  解除吸附按模式尺寸恢复。
- 稳定性修复（2026-11-04，窗口定位 / 状态机 / Win32 裁剪）：
  - `capsule_regions` 在面板矩形越界或零尺寸时返回 `None`（整次应用显式失败并记 warn），
    不再退化成「只裁轨道」却报告成功；前端展开前先回读容器尺寸并按可用宽度收敛，区域写入
    后仍以 `GetWindowRgn` 真实几何校验。展开请求失败时 `App.tsx` 只按相位判定胶囊模式
    （`isCapsuleMode`），缺边宁可不渲染内容，也不回退完整主界面把控件泄露进翼片。
  - 拖拽期（原生合成层）：`magnetic::in_size_move` 标记 `WM_ENTERSIZEMOVE` 窗口，
    `window_shape::apply` 在拖拽循环内跳过 `GetWindowRgn` 回读与 `apply_dwm` 写入，
    只在尺寸/DPI 真变时重建区域；松手由 `WM_EXITSIZEMOVE → flush_deferred` 一次性回读补写。
    诊断开关 `TASK_DOCK_DRAG_DIAG=1` 以 ≥500ms 低频记录原生事实（前端拖拽期无 CSS 状态写入）。
    该路径的真实拖拽观感验收未在本次授权范围内执行（见验收报告）。
  - 形态切换事务：`formSwitchSeq` 令牌 + 有界 `runExclusiveResult`；只有回读成功才确认新偏好，
    失败回滚到最后确认成功的 `snap_display_mode`，快速连续切换只落最后一次；引擎忙碌导致的
    「延后」不算失败，不回滚偏好。
  - 用户尺寸：完整面板解除吸附前把用户矩形写入 `window_rect`（胶囊容器尺寸永不写入），
    解除后从 `window_rect` 恢复；无记录时回退模式默认尺寸。
  - 工作区/DPI：`refreshDockedMonitor` 每 20 tick 检查真实显示器几何变化并按比例锚定重贴，
    应用失败时回退记忆值，避免「记了新显示器但几何没跟上」。
  - `snap_state` 兼容扩展：新增可选 `center_ratio` 与 `display`（name / bounds / workArea /
    scaleFactor）；旧记录缺字段仍按绝对 `center` 与窗口所在屏恢复，顺序为
    name → bounds → workArea → 窗口所在屏，比例优先于越界的绝对中心。
  - 形态语义分离（2026-11-05）：`snap_display_mode` 只代表**用户长期偏好**，由设置页 /
    右键菜单 / 托盘经 `requestDockForm` 更新；胶囊轨道「完整面板」与完整面板「收缩为
    胶囊」按钮走 `requestSessionForm`，只切换**本次停靠会话**（`sessionFormOverride`），
    不写 `snap_display_mode`。解除停靠或换边后临时覆盖自动失效，`dockTo` 按
    「临时覆盖 → 持久化偏好」选形态，因此「胶囊 → 临时完整 → 拖离 → 再吸附」回胶囊；
    临时切换失败只回滚几何与相位，不回写偏好；临时形态期间用户明确修改默认偏好时，
    新设置优先并清掉旧临时覆盖。重启恢复不读临时状态，只按持久化偏好与既有安全恢复协议。
  - 沿边拖动（2026-11-05）：自由窗口进入候选除几何命中外，还要求本次手势内相对起点
    有真实的「向边」净位移（`SNAP_DOCK_INTENT_CSS`，大于磁力领先上限
    `SNAP_MAGNET_MAX_LEAD`），沿边平行拖动或仅被磁力吸进吸附区都不再吸附收缩；
    已停靠窗口跨边切换必须先真正离开当前边磁吸区（`shouldSwitchDockEdge`，阈值
    与 `SNAP_CANDIDATE_EXIT_DIST` 一致），避免齐平窗口在角落处因距离平手被判成
    换边——换边会解除停靠并按默认偏好重新吸附，完整面板因此意外变回胶囊。
  - 极简吸附态 Edge Tab（2026-11-05）：停靠形态扩为三态——完整面板 / 胶囊 / 极简标签
    （`SnapPhase` 新增 `docked-tab`），仍由 `useEdgeSnap` 单一状态机 + `canTransition`
    守卫写入；标签几何 `10×46 CSS`（水平边镜像为 `46×10`）由 `capsuleLayout.ts` 与
    `window_shape.rs::edge_tab_regions` 双端锁定，区域为贴屏直边 + 内侧 8px 圆角的圆角矩形，
    另加缺口探针验证不误拦其他应用。收起/恢复复用同一套 `tabTransition` 过渡（
    `to-tab` / `from-tab`）：轨道 `transform` 侧滑 + `clip-path` 收成 46px 高条 + 标签
    38% 起交叉渐显，300ms `cubic-bezier(.22,1,.36,1)`，reduced-motion 直接提交；过渡中
    `tabAnimating` 防重入，窗口区域只在过渡结束提交一次（`setRegionThenPhase`），不每帧
    发窗口命令。持久化在既有 `snap_state` 上追加可选 `form`（`capsule` / `tab`），重启按
    偏好直接恢复标签；自由态 → 标签的转移仅用于重启恢复。标签点击恢复、垂直拖动只改
    纵向中心（`beginTabDrag/dragTabBy/endTabDrag` + `tabAlongDelta`），明显向内拖动按
    `TAB_RESTORE_DRAG_CSS` 阈值恢复且拖动结束不再触发点击恢复。面板展开态收起额外有一段
    160ms 离场（`panelExiting` + `PANEL_EXIT_MS`）：面板先淡出再写轨道区域，避免相位推进
    当拍卸载面板造成「突然消失」。
  - 构建溯源（2026-11-05；触发条件于 2026-11-06 修正）：`build.rs` 注入 `TASK_DOCK_GIT_COMMIT` / `TASK_DOCK_GIT_DIRTY` / `TASK_DOCK_BUILD_TIME`，
    `performance_diagnostics` 在 `build` 段返回 commit、dirty（`true`/`false`/`unknown`，轻量
    `status --porcelain --untracked-files=no`）、构建时间（Unix 秒）、debug/release
    profile 与当前 exe 路径；构建脚本监听 Git `HEAD`、当前分支 ref 与 `packed-refs`，
    分支提交前进也会刷新诊断。Git 路径通过 `git rev-parse --git-path` 解析，兼容 worktree
    的 `.git` 指针文件；不新增依赖、不写用户路径到公开日志。

### 11. 快速捕获（quick_capture/，v0.7）

任意界面按 `Ctrl+Shift+Space` 打开独立的常驻捕获窗口，主窗口不展开；提交后内容按类型进入任务
或临时收集箱。窗口与命令在 `src-tauri/src/quick_capture/mod.rs`，数据与校验在 `store.rs`；
前端窗口在 `capture.html` + `src/capture/`，收集箱面板在 `src/components/inbox/` +
`src/store/useCaptureStore.ts`。

**静态窗口**（`src-tauri/tauri.conf.json`，全部 `decorations=false`、`transparent=true`、
`shadow=false`、`alwaysOnTop=true`、`skipTaskbar=true`、默认 `visible=false`；主窗只保留托盘/
热键/第二实例唤回入口，不占任务栏（2026-11-09 按用户选择恢复，取代 2026-11-08 的进任务栏
方案）；详细能力见 `src-tauri/capabilities/`）：

| 窗口 | 用途 | 尺寸（逻辑像素） | 关闭语义 |
|---|---|---|---|
| `main` | 托盘主窗（极简/紧凑/完整） | 400×560，可缩放 | 关闭行为按设置（ADR-0009）：`close_window`（默认）隐藏到托盘；`quit_app` 统一走 `request_exit` |
| `workspace` | 完整工作台（v49+，独立窗口） | 1200×760 默认，最小 960×600 | 关闭行为按设置（ADR-0009）：`close_window` 正文保存后关窗驻留；`quit_app` 关闭入口统一 `request_exit`；几何/最大化独立持久化 |
| `context-menu` | 托盘/右键菜单 | 250×620，固定 | 失焦隐藏 |
| `notification` | 桌面通知 | 400×400，固定 | 隐藏后复用 |
| `capture` | 快速捕获（v0.7） | 640×360，固定、不占任务栏 | `prevent_close` + hide 复用同一 WebView |

**关闭与退出（2026-11-22 第二轮）**：
- 主窗 `CloseRequested` 一律先 `api.prevent_close()`，再按 `window_close_behavior`
  （纯函数 `main_window_close_plan`）分支：`close_window` → `hide_main_window_inner`
  （hide + `VaultState::lock(WindowHidden)`，锁幂等）；`quit_app` → `request_exit`。
  自绘 X 调 `request_main_window_close` 命令，与 Alt+F4/系统关闭共用同一策略；
  X 不再直接 `getCurrentWindow().hide()`，也不存在第二套策略。
- 工作台 quit_app 的前端 `CloseRequested` 处理器必须同步 `preventDefault()` 后让路
  （只阻止 Tauri JS 包装自动 `destroy()`），由 Rust `prevent_close` + `request_exit`
  接管；`request_exit` 是唯一退出实现：几何落盘 → `app-before-exit` 正文握手（5s）→
  管线排空 → 剪贴板/语音收尾 → `PROCESS_EXIT`。
- 工作台退出监听（`app-before-exit` / `app-exit-blocked`）分别注册、显式
  `initializing|ready|failed`；失败记录真实异常、Toast + tooltip 暴露原因，X 可点击
  重试注册，成功后恢复关闭入口；`app-exit-blocked` 取消退出并复位 `quitBusy`。
- 托盘左键只打开/聚焦完整工作台（不再切换主窗）；隐藏后的主窗经「显示/隐藏快捷工具
  面板」或热键 `show_and_focus` 唤回。验收令牌：`MAIN_CLOSE_REQUESTED source=…`、
  `MAIN_HIDDEN_TO_TRAY`、`MAIN_VAULT_LOCKED`、`APP_BEFORE_EXIT request_id=…`、
  `APP_EXIT_HANDSHAKE_COMPLETED`、`PIPELINE_DRAIN_COMPLETED`、
  `CLIPBOARD_SHUTDOWN_COMPLETED`、`PROCESS_EXIT`。

捕获窗口 capability 为 `core:default` + `core:event:default` + `core:window:allow-start-dragging`
（`src-tauri/capabilities/capture.json`），业务调用走自定义命令，不在窗口内直接调 Tauri
window API；唯一的窗口 API 是 drag-region 触发的原生拖动（2026-11-11）。

**生命周期**：
- `Ctrl+Shift+Space` 与托盘/右键菜单「快速捕获」都调用 `quick_capture::toggle`：隐藏时记录
  唤起前前台 HWND（仅进程内存），按「前台窗口显示器 → 光标显示器 → 主显示器」的 work_area
  物理像素居中并收敛，必要时缩小窗口，`show` + `set_focus` 后发 `quick-capture-summoned`；
  已可见未聚焦只聚焦；已可见且聚焦则 toggle 隐藏。窗口只创建一次，热键不重复注册。
- 统一隐藏入口 `hide_capture(app, restore_focus)`：hide → 若隐藏前捕获窗口是前台，单次尽力
  `focus_window` 恢复唤起前窗口（失败静默、不重试）→ 发 `quick-capture-hidden` → 清 HWND。
  失焦时先通知前端 flush 草稿再隐藏，不抢回焦点；`Alt+F4` 走 `prevent_close` + hide。
- 退出路径：窗口可见时发 `capture-flush-draft` 并最多等 300ms 让前端落草稿，再走原有退出排空；
  隐藏后无轮询。
- 前端收到 `quick-capture-summoned` 后重读 `quick_capture_state`，恢复草稿与上次类型
  （设置键 `quick_capture_last_type`）。

**头部拖拽（2026-11-11）**：标题、类型标签与空白区声明 `data-tauri-drag-region`（关闭按钮不声明），
由 Tauri drag-region 进入 Win32 系统移动循环；`src/capture/main.tsx` 安装
`installNativeDragBridge()`，后端 `drag_watch::install` 监听 `WM_ENTERSIZEMOVE`/`WM_EXITSIZEMOVE`
并发 `window-drag {phase, generation, token}`（2026-11-16 起带按下时预置的会话身份），前端据此
切换 `grabbing` 光标会话（与主窗/微件同一协议）。
捕获窗固定 640×360，拖拽只改位置不改尺寸；双击拖拽面被前端拦截，避免默认
`internal_toggle_maximize` 把卡片撑满屏幕。

**语音输入（2026-11-11）**：`quick_capture/voice.rs` 封装
`Windows.Media.SpeechRecognition.SpeechRecognizer`（听写主题约束）的连续识别会话。
- 专用常驻线程只初始化一次 MTA COM（与 `audio::tts` 同一理由：避免 windows-core 激活工厂
  缓存在套间拆除后失效）；任务队列有界（8），满载返回可重试 busy；启动/停止全部带超时轮询，
  命令层 `spawn_blocking`，不阻塞 UI。
- 首次 `start` 才创建线程与会话；`stop`、窗口隐藏/失焦、提交、应用退出都会停止会话并
  `Close` 识别器，麦克风不后台常驻。自然静音超时（初始 10s、连续 30s）由 WinRT 结束会话。
- 语言优先中文听写语言；系统无中文识别包时回退系统语音语言并通过
  `VoiceStartResult.language` 如实上报，前端提示「系统未提供中文语音包」。
- 事件只发 capture 窗口：`capture-voice-partial`（临时假设，仅展示）、`capture-voice-final`
  （定稿片段，追加正文，草稿防抖落盘）、`capture-voice-status`
  （`{status: idle|error, code, message}`）。识别正文不进日志、不进错误文案。
- 识别引擎由 Windows 语音服务提供；是否走在线识别取决于系统「在线语音识别」设置，
  Task Dock 自身不保存、不上传音频。
- **隐私开关未开启（2026-11-11 增补）**：WinRT 返回隐私策略未接受
  （`0x80045509` / `0x800455A0`）时映射为结构化 `PERMISSION_REQUIRED`（不再把英文系统
  原文直接暴露给用户），前端展示中文说明与「打开设置」入口，经
  `quick_capture_open_speech_settings` 打开 `ms-settings:privacy-speech`；应用不代替用户
  修改系统隐私设置。Windows 按进程缓存该判定，运行期间才开启设置的旧进程仍会失败，
  因此文案明确要求重启 Task Dock 后重试。`StartAsync`/`CompileConstraintsAsync` 的异步
  失败现在读取 `GetResults()` 的真实 HRESULT 再分类，不再退化成无原因的通用错误。
- **停止时补发最后一句（2026-11-11 增补）**：
  `SpeechContinuousRecognitionSession.StopAsync` 会把待定音频交给 `ResultGenerated`
  （`CancelAsync` 才丢弃）。停止收尾期间后端保持结果通道打开，把片段改道到有界缓冲
  （上限 64 条）并随 `quick_capture_voice_stop` 回包返回；前端新增 `stopping` 相位，期间
  继续接收 `capture-voice-final`，用户主动停止时收到回包后追加片段再回 idle。
  停止完成前把 `active` 置 false 会吞掉最后一句，相关命令与事件契约同步为返回片段数组。

**提交与数据流**：`quick_capture_submit` 在单事务内完成「按 `client_id` 查重 → 插入
`quick_capture_items` → task/todo 在同一事务用 `commands::tasks::create_task_tx` 建任务并回写
`task_id`/`status='converted'` → 删除 active 草稿 → 提交」；唯一索引冲突时回查并返回
`duplicate=true`。任务/待办复用现有任务创建链路与中文 NLP 解析，不建第二套任务系统。
`quick-capture-created` 事件只带 `kind/id/task_id/status`，不含正文。收集箱是完整模式新增的
第 5 个 tab（导航共 8 个，Ctrl+5）。当前主窗订阅该事件后直接 `useCaptureStore.load()`（完整
列表 + 计数），且工作台未订阅；目标改为按可见性分级刷新（收集箱可见才拉列表，否则只刷计数）。
详见 [collection/ARCHITECTURE](collection/ARCHITECTURE.md) 与
[collection/CAPTURE_INTERACTIONS](collection/CAPTURE_INTERACTIONS.md)。

**数据表**：SQLite v17 追加 `quick_capture_items`（kind 五值、status
inbox/handled/converted、可选 url/note/task_id、`client_id` 唯一索引）与
`quick_capture_draft`（单行 `id='active'` 草稿），两表均登记 `BACKUP_TABLES`（core 组）；
v80 追加 `quick_capture_attachments`（草稿/条目图片元数据，文件不随备份打包）。
字段、索引、备份与兼容边界见 [collection/CAPTURE_DATA_MODEL](collection/CAPTURE_DATA_MODEL.md)，
附件生命周期见 [collection/DATA_LIFECYCLE](collection/DATA_LIFECYCLE.md)。

**隐私**：捕获内容只来自用户显式输入，不读剪贴板、不采集密码/凭据；日志与错误信息不记录
正文，错误不拼接内容；无任何外网请求。语音输入仅在用户点击麦克风后录音，音频交给 Windows
语音识别服务，Task Dock 不保存音频与识别中间结果（只把定稿片段写入正文/草稿）。功能与用户
说明见 [quick-capture/README.md](quick-capture/README.md)。

### 12. 任务统计 / 快速笔记 / 自定义快捷键 / Agent 工作时间统计（v0.9，2026-11-04）

四个模块各自独立（`task_analytics/`、`notes/`、`hotkeys/`、`agent_stats/`），共用同一套
数据层与命令层，不新建平行任务系统，也不在前端重复聚合。
- **任务统计（`task_analytics/`）**：迁移 v24 新增 `task_completion_events`（完成事实表，
  `origin` 仅 `user|backfill`、`kind` 仅 `once|recurring`），并补 `tasks(due_at)` 索引。
  普通任务完成时写入事件；重复任务每一期各写一条。升级时只用既有 `tasks.completed_at`
  回填 `origin='backfill'`，**不推断、不伪造历史期次**。命令 `task_analytics(range)` 只读，
  range ∈ `day|week|month`（默认 day），趋势按本地自然日/周/月分桶。取消完成会按
  `(task_id, completed_at)` 删除对应事件，保证统计可回退。
  **期次原子性与幂等（迁移 v28）**：重复任务完成时「期次推进（含提醒重建）+ 写入本期完成
  事件」在同一事务提交，任一步失败整体回滚；推进以进入命令时读到的 `due_at` 作为期次身份
  做 `UPDATE ... WHERE due_at IS ?` 乐观并发控制，并发/重放请求返回 `Conflict`，不会把同一
  周期推进两次。迁移 v28 清理历史重复并建立部分唯一索引
  `(task_id, kind, due_at) WHERE due_at IS NOT NULL`；`due_at` 为 NULL 的期次不参与去重
  （否则重复任务的无截止期次会被永久吞掉），并发保护由事务内期次 CAS 负责。调度器自动到期
  推进**不写**完成事件（不是用户完成），但照常写通知历史。
- **快速笔记（`notes/`）**：迁移 v25 建 `notes` 表（`NOTES_SCHEMA` 常量，正文仅本地存储），
  与任务 / 工作现场为弱关联（`ON DELETE SET NULL`）；`notes_convert_capture` 只把捕获箱
  条目复制为笔记（原条目不改、不删除；同一 `capture_id` 重试幂等返回已有笔记）。搜索为本地
  `LIKE`（limit 1~200，默认 50），无外网、无向量索引。全局搜索以 `notes` 分类接入，
  复用 `notes::store::search_in_conn`；定位走「收集与暂存 → 笔记」子页。
  **当前边界**：前端 `LIST_LIMIT=100` 只加载第一页、无真实总数/loadMore；编辑器只有
  textarea，正文用等宽字体，无 Markdown 预览；`workspace_id` 是工作现场快照 ID，不是
  `project_id`。完整架构、数据模型、自动保存、搜索分页与验收见
  [notes/README](notes/README.md)。
- **自定义快捷键（`hotkeys/`）**：不新增迁移，注册状态存本机 `hotkeys.json`（应用数据目录），
  旧设置 `hotkey_enabled` 仅作为「系统级默认启用」种子。管理器在启动时按动作注册，
  **只记录实际注册成功的组合**；失败原因写入快照供 UI 展示，不静默失败。按键分发统一走
  `tauri-plugin-global-shortcut` 单一 handler → `hotkeys::handle_shortcut`，未匹配即返回。
  应用内（`app_local`）按键由 `useHotkeysRuntime` 在渲染进程分发；系统级（`system_global`）
  按键不在前端重复监听。`hotkeys.json` 随备份迁移；恢复时逐项重新校验/注册，冲突则降级
  或禁用并保留原配置为待解决项（见「v0.10 用户配置备份」）。默认动作不占用
  Ctrl+C / V / X / Z / A 等常用编辑组合；`hotkeys_change` 拒绝把**新改动**绑定到这些组合
  （`model::EDITING_CHORDS`，会破坏其他程序的复制/粘贴/撤销），已保存配置仍原样加载、
  升级不做回滚（兼容契约）。
- **Agent 工作时间统计（`agent_stats/`）**：迁移 v26 只补两个索引
  （`agent_runs(origin, started_at)`、`agent_events(source_id, session_external_id, ingest_seq)`），
  **不新增表、不写回运行状态**；按本机自然日切窗聚合运行时长与事件量，未观测到的空闲时间
  不计入。命令 `agent_work_time_stats({ from, to, origin? })` 只读（阻塞查询在线程池执行），
  不做轮询。
- 两张新表 `task_completion_events`、`notes` 均登记 `BACKUP_TABLES`（class=core，
  快速备份全量）与 `EXTENDED_TABLES`（通用行格式，旧备份缺段按缺表跳过）。

### 13. 专注与休息（core.focus-timer，v0.10，2026-11-04）

模块位于 `focus/`（`core` / `model` / `store`），前端为 `components/focus/` 与
`store/useFocusStore.ts`。状态由 Rust 侧权威维护，前端只读快照并用共享时钟推算展示。

2026-12-25，工作台和桌面舱共用 `lib/bridge/focus.ts` 与 `lib/contracts/models/focus.ts`。
工作台收到快照即记录时间并更新会话，历史列表独立读取。成功操作使旧快照查询失效，
历史查询也只接纳最近请求的结果，避免延迟响应把刚开始的会话改回空闲或显示过期错误。

- **时间模型**：有效时长只由单调时钟 `Instant` 增量累加，墙钟时间仅作锚点与持久化。
  两次 tick 间隔 **≥10 秒**视为进程被挂起/休眠，会话转「已暂停（unconfirmed_gap）」且
  **不补记**该区间。落库只发生在状态变化、完成与每 30 秒恢复点，**绝不每秒写库**。
- **调度复用**：`focus::tick` 由既有 `scheduler.rs` 的 1 秒循环调用，**不新增第二套常驻
  定时器**；通知复用 `AgentHub` 提醒通道，事件为 `focus-changed/completed/sedentary`。
- **单活跃会话**：数据库部分唯一索引 `idx_focus_single_active(active) WHERE active=1` 与
  内存守卫双重保证；暂停态仍算活跃；重复开始/暂停/结束均为幂等空操作。
- **启动恢复**：`lib.rs` setup 在调度器启动后调用 `focus::restore_on_startup`，把上次退出时
  仍在运行的会话转「已暂停（app_restart）」，不补记退出区间。数据导入/备份恢复成功后调用
  `focus::reset_runtime` 丢弃进程内缓存，避免旧偏好或幽灵会话写回新库。
- **数据**：迁移 v27 建 `focus_sessions`（保留 `task_title` 快照、无外键，任务删除后历史仍
  可读）与 `focus_daily_stats`（按本地日期聚合）；两表登记 `BACKUP_TABLES`（class=focus，
  快速备份全量）与 `EXTENDED_TABLES`。偏好存 `application_settings` 的 `focus_*` 键。
- **入口**：任务页「专注与休息」子视图（按需挂载，关闭即卸载），胶囊面板顶部状态徽标
  （显示当前阶段和剩余时间）。在胶囊任务详情可为该待办开始专注，任务面板接入同一个
  `useFocusStore` 的暂停、继续和结束操作。面板关闭后由后端继续计时。
  2026-11-12：改为**独立工作视图**（`TasksPanel` 单一 `mode` 状态：list / focus / analytics）。
  进入后只保留「← 返回任务 + 专注模式」头部与 `FocusWorkspace`，任务列表专用工具栏
  （概览 / 快速添加 / 日期 / 搜索 / 状态 / 排序 / 提醒摘要）全部不渲染；返回按钮与 Escape
  走同一 `backToList()`，筛选与列表滚动位置恢复。计时状态在 store 与后端，切视图不重置。

### 14. 桌面微件独立窗口（v0.10，2026-11-04）

微件可从主窗内看板升级为独立桌面窗口，**复用既有微件组件、Store 与数据源**，不复制业务层。

- **宿主入口**：`widget.html` + `src/widgets/main.tsx` 是独立前端入口，**不挂载 `App.tsx`**，
  因此不启动主窗全局监听、刷新调度、贴边吸附与偏好镜像。宿主只做「读快照 → 渲染 → 上报几何」；
  主窗内的 `components/widgets/WidgetDesktopBridge.tsx` 是唯一窗口创建/销毁调度方。
- **窗口与权限**：Rust `widget_windows.rs` 用 `WebviewWindowBuilder` 动态创建 label
  `widget-<type>`，透明无边框、关闭即 `destroy`（不保留隐藏 WebView）。权限单独收口在
  `capabilities/widgets.json`（`windows: ["widget-*"]`，仅 `core:default`、`core:event:default`
  与 `core:window:allow-start-dragging`），**不继承主窗能力集**。
- **层级与焦点**：默认普通层级，用户可开「始终置顶」；窗口 `set_focusable(false)`，不抢键盘焦点；
  首版不做 WorkerW 桌面嵌入与复杂吸附/自动隐藏。
- **跨 WebView 状态**：Zustand 不跨窗口共享。主窗是唯一数据所有者，微件只读带 `revision` 的快照，
  按 `revision` 丢弃旧消息；事件协议 `widget-snapshot` / `widget-snapshot-request` /
  `widget-action` / `widget-bounds-changed` / `widget-window-dismissed`。专注与效率数据仅在窗口
  打开期间订阅，提醒仅在提醒窗口打开时读取，Agent 复用既有监控快照（**不新增扫描器**）。
- **位置与 DPI**：配置存归一化锚点 `nx/ny`（相对显示器工作区）+ 显示器名称快照 + 逻辑尺寸 +
  `topmost`，不存物理像素坐标；Rust 按当前显示器 `scale_factor` 换算，显示器缺失/越界/插拔时
  回落主屏并 `clamp` 回工作区，**永不永久留在屏外**。拖动/缩放结束去抖后上报，主窗写盘一次，
  **不逐帧写**。跨设备恢复不盲用原显示器坐标。
- **配置模型**：扩展现有 `taskdock.widgets.layout.v1` 与 `preferences.json` 镜像的 `widgets` 镜像
  （`WidgetDesktopState`），旧数据缺字段按「不显示/不置顶」安全默认补齐；`enabled`（看板卡片）
  与 `desktop.visible`（桌面窗口）相互独立。恢复默认会同时关闭桌面窗口并清位置，管理页已明示。
- **材质与圆角**：独立窗口不启用原生 Mica/Acrylic，统一使用 CSS 半透明表面（`solid` 材质回退
  不透明）；Win32 圆角裁剪复用 `window_shape::apply_with_radius` 的独立窗口路径，DPI 变化时重裁。
- **证据边界**：单元/构建验证覆盖迁移、状态独立、坐标归一化与协议；真实多窗口拖动、多显示器插拔、
  100–200% DPI 与资源回收需真机验收，不作为自动化结论。

**复验修正（2026-11-04，review-fix）**

- **尺寸三态**：`size`（sm/md/lg）决定窗口预设；`desktop.width/height` 只保存**用户手动缩放**后的
  自定义尺寸，切换预设时清空。Rust 记录每个类型最后一次 `set_size` 的逻辑尺寸，几何上报时
  与之比较判定 `customSize`；程序缩放、DPI 换算、首次创建测量值都不得写成自定义尺寸。
- **今日任务**：桌面微件不读任务页 `tasks`（会受筛选/排序/分页影响），改由主窗调用
  `list_tasks({ view: "due_today_or_overdue", status: "pending", sort: "due", limit })`，
  后端只查「今日到期 + 已逾期且未完成」并在排序后限量；失败保留上次成功数据并显式标记过期。
  点击条目时若当前列表不含该任务，主窗调用 `fetch_task(id)` 取回后打开编辑器，任务页仅是最终失败兜底。
- **窗口生命周期对账**：主窗按类型串行窗口命令，创建完成后再次校验 `desktop.visible`，期间被关闭
  则立即销毁；Rust `Destroyed` 事件补发 `widget-window-dismissed`（幂等），避免幽灵窗口。
  `desktopRuntime`（hidden/creating/shown/failed，仅内存）区分配置期望与实际窗口，管理页分别统计
  「桌面 N」与「已显示 N」，失败可重试。
- **可见性判定**：不再以「与显示器有任意交集」算可见；要求任一显示器工作区内至少保留
  `120×48` 逻辑像素的可操作区域，否则收进当前屏或回落默认层叠位。
- **窗口表面可读性**：独立微件窗口直接叠在壁纸上，表面透明度收紧到接近不透明（≥0.975），
  仅保留高光/渐变；不改主窗与胶囊材质。

**真机修正（2026-11-04，real-run）**

- **窗口创建命令必须 async**：`show_widget_window` 原为同步命令，在 IPC/Windows 消息线程内执行，
  而 `WebviewWindowBuilder::build()` 创建 WebView2 控制器依赖消息循环继续运转，同线程阻塞等待
  会互锁——前端永久停在「正在创建」，桌面不出现任何窗口。改为 `async fn` 后创建、尺寸、置顶、
  关闭重开、退出回收全部恢复正常。
- **隔离实例即独立应用身份**：`instance_identifier`（`lib.rs`）在设置 `TASK_DOCK_DATA_DIR` 时把
  AUMID 派生为 `com.taskdock.desktop.iso.<hash>`。并行验收同时启动多个隔离实例时，系统任务栏 /
  应用列表会把它们视为多个独立应用（同名图标）。这是隔离设计的有意行为，不是应用条目重复。

## 三、数据模型（SQLite）

```
tasks ──┬── recurrence_rules (1:0..1)
        ├── task_reminders (1:N，UNIQUE(task_id, occurrence))
        ├── task_agent_links (1:N，v0.1~0.3 Agent 会话关联，保留)
        └── task_navigation_targets (1:N，v0.4 通用目标关联)

agent_sources (codex/qoder/workbuddy/mock/bench …，v0.5 起带 category=real/mock/benchmark)
agent_sessions (UNIQUE(source_id, external_id)；v0.5 起带 origin)
agent_runs     (UNIQUE(source_id, external_run_id) WHERE NOT NULL；v0.5 起带 origin)
agent_events   (流水，仅元数据；v0.5 起带 origin + (origin, received_at) 复合索引)
agent_instances(v0.5 起带 origin)

navigation_targets        （用户确认的目标；普通应用按 app_key+target_type 去重，
                            v33 起指定窗口按 shortcut_kind+bound_window_identity 区分）
navigation_log            （导航执行流水，供失败回看）

clipboard_items           （内容哈希唯一；文字/元数据；图片/文件引用）
clipboard_assets          （图片原图/缩略图文件路径，role=image/thumb）
clipboard_groups          （auto/manual；collecting/closed）
clipboard_group_items     （组内 position 顺序，双外键级联）
clipboard_task_links      （任务↔条目/分组；任务删除只删关联）
clipboard_item_project_links   （v98 条目↔项目根，只存引用；项目删除只级联关联）
clipboard_group_project_links  （v98 分组↔项目根，同上；关联不构成 Agent 授权）
clipboard_paste_jobs      （逐项粘贴审计：sent/remaining/status/restored）
clipboard_snapshot_links  （v0.5 工作现场↔素材，只存关联）

voice_packs               （v39 自定义语音包元数据）
voice_assets              （v39 SHA-256 去重的 MP3/WAV 资产元数据）
voice_pack_assets         （v39 语音包↔共享音频资源，保存显示名）
voice_bindings            （v39 每包每事件至多一条固定语音绑定）

workspace_snapshots       （任务现场/手动现场；任务删除 SET NULL 降级）
workspace_snapshot_items  （≤30 项；窗口身份字段，无 HWND/PID）
action_acks               （行动中心已处理，按 event_id 幂等）

quick_capture_items       （v0.7 捕获记录；client_id 唯一索引幂等；kind 五值；status inbox · handled · converted）
quick_capture_draft       （v0.7 单行草稿 id='active'；提交成功在同一事务内删除）

planning_projects         （v0.7 规划中心「我的项目」；status planning/in_progress/paused/completed；archived 独立）
planning_milestones       （v0.7 项目内里程碑；删除时功能关联 SET NULL）
planning_features         （v0.7 功能规划；状态六值与步骤进度相互独立；completed_at 随状态维护）
planning_feature_steps    （v0.7 开发步骤；done/completed_at；功能删除级联）
planning_activity         （v0.7 进度历史：note/status_change/step_done 三类；项目/功能删除级联）

task_categories · notification_history (UNIQUE(kind, ref_id, occurrence)) · application_settings
task_reminder_links        （v41 任务提醒联动：一任务一条；target_kind workspace|scene；删任务级联）

-- v95–v101 专业工作空间表（小说、漫剧、游戏内容对象）以及工作区未提交的 v102
-- 小说故事企划表，字段与迁移边界以 architecture/DATABASE_ARCHITECTURE.md 为准；
-- 本节不重复展开，避免与数据库专题产生第二套事实源。
```

时间一律以 UTC ISO8601 字符串存储，展示层转本地时区。

### v0.4 缺陷整改：规则与任务窗口身份（2026-10-29）

- 编辑请求中 recurrence 缺失表示保留，null 表示取消；修改已有规则原位更新，保留 ID、until、anchor。仅修改截止时间不改变周期锚点；普通字段编辑不重建提醒行。
- SQLite v6 在 task_navigation_targets 增加 window_identity（可空 JSON）及 window_fallback（reselect / focus_app / launch，默认 reselect）。身份包含 EXE、类名、标题和 user 来源，不保存 HWND。应用目标继续复用。
- 任务卡与工作区通过 task_link_id 传递关联上下文；后端核对关联与目标。显式身份只接受唯一完整匹配，标题变化或窗口关闭默认要求重新选择，降级结果明确标注。
- 应用自动记忆在同一数据库锁内检查来源并写入，不能覆盖 user 记忆。任务窗口选择与关联创建事务化保存。
- Agent 徽标按旧关联与导航关联的 source/session 并集计数。手工关联将 auto 影子升级为 user；解除导航只删除 auto，手工列表只展示 user，失效引用保留。
- 备份格式 v4 保存任务窗口配置并兼容导入 v1～v3；旧程序应拒绝新版本文件，避免静默丢失窗口配置。SQLite schema 版本与备份格式版本分别维护。

### v0.5 备份与恢复架构（2026-10-30）

**统一注册表**：`src-tauri/src/commands/backup/schema.rs` 的 `BACKUP_TABLES` 声明全部用户业务表
（v0.7 规划、v0.8 货架/工作流、v0.9 笔记/专注/任务完成事件以及 v39 语音包均在同一注册表中
登记）、恢复顺序与外键依赖；`EXTENDED_TABLES` 标记剪贴板、工作现场、行动中心与语音包等
v0.5 扩展表。新增迁移表若未登记，`backup_registry_covers_every_schema_table` 会直接失败，
防止“新模块数据从未进入备份却无人发现”。

2026-11-18 起，快速备份从注册表读取扩展表全量策略，能力中心、Agent 共享工作空间和协作中心的近期日志每表保留最近 500 条。协作中心和项目中枢的 SQLite 数据段随备份导出，恢复按外键顺序写入。清单 v3 要求文件提供已登记的扩展数据段；v1/v2 兼容曾登记但未写出的 v77/v78 数据段。旧程序应拒绝 v3，以免恢复时遗漏新增数据段。数据库结构和 IPC 无需迁移。

**完整与快速备份**：

- full：全量业务表 + 事件归档 JSONL + 全部剪贴板原图/缩略图；不静默截断。
- quick：事件最近 20000 行 + 全部 running/waiting 保护行，通知 500、导航流水 500、
  剪贴板条目 2000、粘贴作业 500；header 记录数据库总量、`partial=true`、
  `partial_reasons` 与 `truncated_tables`。快速备份不打包事件归档，并只打包被导出条目
  引用的剪贴板/暂存架资产，避免恢复出“有数据库行、无图片文件”的半套数据；语音包属于用户
  托管资产，quick/full 均全量保存语音元数据、事件绑定与去重音频文件。
- bundle 为流式 JSONL（header/section/archive/asset/integrity），表行 500 行/块，
  归档 1 MiB/块，资产 512 KiB/块；先写临时文件再原子替换，已有目标轮换为 `.previous`。
- header 声明 `manifest_version`、`registry`、`excluded_settings` 与
  `device_specific_settings`；integrity 行是此前全部字节的 SHA-256，读取时逐行重算。

**设置分类**：

- 普通用户设置：外观、提醒、导航偏好、剪贴板策略、工作现场与 Agent 接入参数等，随 full 导出；
- 设备相关设置：`window_rect`、`snap_state`、`nav_window_memory`、`autostart`，允许导出，
  但恢复后按本机窗口/自启动状态重新校验；
- 本机安全项：`http_token` 与恢复内部标记 `restore_commit_id` **绝不进入任何导出文件**；
  恢复后 `http_token` 在本机重新生成，验收比较时按设计排除。

**恢复原子性**：`src-tauri/src/commands/restore.rs` 使用会话目录（staging / vault）与
`restore-journal.json` 状态机：
`preparing → validated → ready_to_commit → committing → completed`；
失败进入 `rollback_required → rolling_back → rolled_back`，回滚失败为
`failed_unrecovered`（保留 pre-backup、vault 与日志作为证据）。
数据库替换与 `restore_commit_id` 标记在同一 SQLite 事务提交；资产/归档在提交前先留底，
逐个原子替换，回滚按逆序还原并删除新建文件。进程在任意时刻退出，启动时由
`recover_pending` 依据标记决定续跑还是回滚。旧版 JSON/bundle 恢复使用
`allow_extended=false`，保留库内剪贴板、工作现场与行动中心数据。

**兼容性**：旧版 JSON 导出仍可导入；旧 bundle 缺少扩展模块时不会删除新模块数据；
新程序拒绝高于 `MANIFEST_VERSION` 的备份，避免静默丢失未知模块。

### v0.10 用户配置备份与恢复（2026-11-04）

`hotkeys.json`、语言偏好（`taskdock.locale`）与微件布局原本只在数据目录 / localStorage，
换机或恢复备份会丢失。现复用既有 bundle，在 **header 增加可选 `config` 字段**，不新增
顶层 record：旧读取器会忽略 header 未知字段，因此「旧版本读新备份」与「新版本读旧备份」
双向都不因配置被拒；缺失即旧备份语义（不改本机配置）。`BUNDLE_VERSION` / `MANIFEST_VERSION`
与 SQLite schema 均未变，配置自身 `version=1`。

- **偏好镜像**：前端变更经 `set_user_preferences` 原子写 `preferences.json`（300ms 防抖）；
  启动时 `get_user_preferences` 对账，localStorage 缺失才用文件补齐，冲突时 localStorage
  优先并回写。恢复后写 `preferences.restore-pending.json` 并广播
  `user-preferences-restored`；前端以文件为准覆盖 localStorage，再以 `restoreId` 回执清除。
- **应用网格排序（2026-11-05）**：`taskdock.apps.grid.order.v1` 与语言/微件共用同一份
  `preferences.json` 镜像与备份 header；数组包含普通应用 ID 和加号伪项
  `__taskdock_app_add__`。Rust 与前端使用同一归一化规则（去重、空/超长 ID 丢弃、上限 500、
  空数组视为无手动排序）。旧备份缺该字段、字段损坏或版本不符时保留本机排序；恢复时只覆盖
  明确携带的字段，未知/已删除应用 ID 由前端 `buildAppGrid` 安全跳过。
- **校验**：语言仅接受 `zh-CN|en-US|system`，非法回退 `zh-CN`；微件按
  `WIDGET_DEFAULTS` 白名单过滤未知类型、重复 ID 与非法尺寸，保留支持项顺序/启用状态；
  配置损坏只跳过该字段并返回 warning，不阻断数据恢复。
- **快捷键**：恢复后逐项重新校验组合合法性、重复项与系统占用；成功才标记已注册，
  失败降级默认组合或禁用并保留 `hotkeys.restore-pending.json`。管理器尚未初始化时只写
  文件并提示「下次启动注册」，不伪装成功。
- **顺序与失败策略**：数据库事务 → 资产/归档 → 用户配置；配置是次要数据，写失败只产生
  warning，不回滚已恢复的任务数据；恢复点 bundle 同样包含恢复前配置。
- **列表/确认**：`bundle_meta` 与 `list_backups` 返回 `config_included`，恢复确认与备份列表
  据此提示是否携带用户配置。

### v0.7 规划中心数据与备份兼容（2026-11-03）

- 迁移 v18 新增 `planning_*` 五表（项目/里程碑/功能/步骤/进度历史），全部登记
  `BACKUP_TABLES`（class=planning）与 `EXTENDED_TABLES`（依赖序：项目 → 里程碑 →
  功能 → 步骤/历史）；完整与快速备份均**全量保存规划数据，不做截断**。
- 扩展模块完整性校验改为以**备份文件自带的 registry 头**为准（v0.5 起每个 bundle
  都写入了导出时的表注册表）：文件 registry 声明且属于当前 `EXTENDED_TABLES` 的表
  必须提供 section；新版本新增扩展表后，**旧备份不会因缺新表被误判为不完整**。
  无 registry 头的极老文件按 `PRE_PLANNING_EXTENDED_TABLES` 兜底校验。
- 恢复语义不变：整体替换用户数据。旧备份（无规划数据）恢复会清空当前规划数据
  （与其余业务表行为一致）；规划中心导入按 `EXTENDED_TABLES` 顺序插入满足外键依赖。

### v39 自定义语音包与资产备份（2026-11-06）

- 迁移 v39 追加 `voice_packs`、`voice_assets`、`voice_pack_assets`、`voice_bindings` 四表；
  `BACKUP_TABLES` 按包定义 → 全局资源 → 包资源关联 → 事件绑定排序，quick/full 都完整备份这四表。
- 托管音频位于 `app_data_dir/audio/voice-packs/`，使用 SHA-256 文件名；同一内容可跨包引用。
  backup bundle 使用 `voice/<sha256>.<mp3|wav>` 资源路径，写入前校验文件真实大小和哈希，读入时再与
  数据行摘要/大小核对。quick backup 与 full backup 均包含所有语音音频。
- 备份/导入/恢复通过共享语音资产门禁串行化。restore 按既有 staging/vault/journal 流程留底与回滚，
  音频和数据库提交期间不会并发删除或导入同一资产；恢复完成后清理无引用的托管文件。
- 向后兼容：旧 registry 没有 voice 表时保留本机语音包及当前设置；registry 声明 voice 表但缺 section
  时拒绝；明确给出空 section 才按整体替换语义清空语音包。SQLite v39 升级默认关闭语音包功能，保留旧
  TTS 行为。`BUNDLE_VERSION` / `MANIFEST_VERSION` 不变。

### 通用 Agent 覆盖扩展迁移 v21（2026-11-03）

- 迁移 v21 仅追加 `agent_sources` 初始来源行（`INSERT OR IGNORE`），不改表结构、
  不覆盖用户已有启用/验证/配置状态；新增 Claude Code、Cursor、Gemini CLI（官方 Hooks）
  与一批仅安装/运行发现的来源（Windsurf、Cline、Roo Code、Copilot、Antigravity、Kiro、
  Continue、Aider、Augment、OpenHands、OpenClaw）。
- `agents/` 新增 `claude.rs`、`cursor.rs`、`gemini.rs`、`discovery_only.rs`；仍复用
  `ManagedAdapter` + `AgentHub` + 有界事件管线，不新增监控架构。
- Hooks 多文件安装改为事务化：全部预检查 → 统一快照 → 写入 → 语义校验 →
  任一失败按快照恢复全部文件；Windows 使用 `MoveFileExW(MOVEFILE_REPLACE_EXISTING |
  MOVEFILE_WRITE_THROUGH)` 原子替换，消除「先删后改名」窗口期。

### v0.7 智能日程提醒 2.0 迁移 v20（2026-11-03）

- 迁移 v20 为 `recurrence_rules` 追加可空列 `by_setpos INTEGER`；旧库升级后旧规则
  `by_setpos = NULL`，`daily` / `weekly(by_weekday)` / `monthly(by_monthday)` 行为不变。
- `Task.next_remind_at` **不落库**：查询时由
  `MIN(task_reminders.remind_at) WHERE fired = 0` 子查询计算，避免把调度状态物化成第二份真值。
- 备份/导出与数据导入同步读写 `by_setpos`；旧备份缺该列时按 null 处理，向前兼容。

### 任务提醒联动迁移 v41（2026-11-08）

- 迁移 v41 新增 `task_reminder_links`：`task_id`（PK，FK→tasks ON DELETE CASCADE）、
  `target_kind`（CHECK `workspace|scene`）、`target_id`（目标 UUID；场景/现场为软引用，
  不落窗口标题、路径、HWND/PID）、`created_at` / `updated_at`。**一个任务最多一条联动**
  （通知卡不堆多个启动按钮）；重复 set 走 `ON CONFLICT(task_id) DO UPDATE` 覆盖。
- 命令三个（`commands/tasks.rs`，参数 camelCase，`lib.rs` 注册）：
  `task_reminder_link_get`（目标已删除返回 null，对上层等于未关联）、
  `task_reminder_link_set`（校验任务存在、kind 白名单、目标存在，任一不满足拒绝写入）、
  `task_reminder_link_clear`（幂等）。前端入口在任务上下文抽屉「提醒联动」区
  （`scenario_list` 全量 / `workspace_list(taskId)` 按任务过滤候选）。
- 通知载荷 additive：`NotifyItem` / `Popup` / `NotificationCardPayload` 新增
  `link_kind` / `link_target_id` / `link_label`（serde camelCase + `skip_serializing_if`），
  仅关联过且目标仍存在的提醒卡携带；合并摘要卡不带联动。稍后提醒往返
  （`Popup` ↔ `NotificationCardPayload`）保留三字段，snooze 后重新展示动作仍在。
- 调度器每 tick 按 `task_ids` **一次批量解析**（`resolve_reminder_links`，
  label 用相关子查询取目标当前名称，`label IS NULL ⇔ 目标已删除 → 不附加`），
  避免 N+1；沿用现有 1s tick 与通知管线，无新线程/无界队列。
- **安全语义：提醒触发绝不自动执行联动**——「进入场景 / 恢复现场」只由用户在
  通知卡显式点击触发（`scenario_enter` / `workspace_restore`），失败保留卡片并给
  `role=alert` 反馈；`workspace_restore` 返回 false（恢复进行中）如实提示可重试。
  与导航安全红线「任务提醒触发时不自动打开任何软件」一致。
- 删除清理（双保险之一）：`scenario_delete` / `workspace_delete` /
  `workspace_prune` 在同事务删除匹配联动；读取时再校验目标存在（双保险之二）；
  删除任务经外键级联。备份：登记 `BACKUP_TABLES`（class=core、restore_order=410、
  depends_on tasks/scenarios/workspace_snapshots）与 `EXTENDED_TABLES` +
  快速备份 SQL 白名单（全量保存）；完整/快速备份均包含，恢复逐行还原，
  旧备份缺该段按「缺表即跳过」。

## 四、安全设计

- 本地 HTTP 接入：仅绑 `127.0.0.1`；Bearer 令牌（首次启动随机生成，存本地设置）；
  请求体 ≤64KB；日志只记方法/路径/状态/对端/耗时，**绝不记录请求体**。
- 命令层全部做输入校验；跳转 Agent 会话使用白名单程序 + 受限字符参数，不经过 shell。
- 前端能力收敛：Tauri capability 仅授权必要权限（窗口控制/光标位置/通知/对话框等）。
- 无任何外网请求代码；不上传 Prompt、聊天内容、代码、密钥。
- 导航安全（v0.4）：
  - 跳转只读数据库中用户确认过的目标配置，执行前重新校验；前端只传目标 ID；
  - exe 必须绝对路径 + 存在 + 非解释器黑名单（cmd/PowerShell/wscript/cscript/mshta/rundll32 等）；
  - URL 仅 http/https（file:/javascript:/ms-settings: 等一律拒绝）；UWP AUMID 白名单字符集；
  - 全部走结构化进程 API（`Command::new` + args 数组），不拼接 shell 字符串；
  - Agent 事件携带的路径/命令属不可信数据，永不直接执行；恢复会话要求会话存在于本地观测库；
  - UWP 经 `explorer shell:AppsFolder` 启动；指定浏览器失败按偏好回退系统默认；
  - 工作区批量启动有数量上限（默认 8，设置可调 1~20）；
  - 任务提醒触发时不自动打开任何软件（无该自动化路径）。
- 剪贴板安全（v0.5）：
  - 纯本地；日志只记类型/大小/计数/原因，**绝不记录正文、完整图片、文件路径、密码/令牌**；
  - 尊重系统/密码管理器的排除标记；支持应用排除名单（按 exe basename 匹配）与全局暂停/停用；
  - 高置信敏感特征过滤默认开启；来源未知时额外启用保守凭据模式；明确不承诺识别全部密码
    （边界见 04 文档）；
  - 粘贴只由用户显式触发；进程级 `ACCESS_LOCK` 串行化本进程全部剪贴板访问，
    `OpenClipboard` 持锁期间比较内容后再写入；不匹配绝不覆盖；恢复仅在内容仍等于
    本任务最后写入时进行，用户中途复制的新内容不会被覆盖；
  - 逐项状态机区分“按键已发送”与“目标已确认”；无可靠信号时 `confirmed` 恒 0；
  - 自身写入的最终序列号在写入锁内原子登记，采集线程在同一把锁内复核，不产生自记录；
  - 采集有界（事件 64 / 内容 8 条 /128 MB），丢弃计数可查，不伪装零丢失；
  - Agent 导出只写本地文件，不调用网络、不写入 Agent 会话；直接发送明确标注不支持。
- 快速捕获安全（v0.7）：
  - 捕获内容只来自用户显式输入；不读剪贴板、不做后台采集，不采集密码/凭据；
  - 日志与错误信息只记录类型/计数/耗时，**绝不记录捕获正文**，校验错误不回显内容；
  - 无任何外网请求；草稿与捕获记录只存本地 SQLite，随备份策略处理；
  - 唤起前前台 HWND 只存进程内存、不落库；焦点恢复单次尽力，失败静默降级；
  - 捕获窗口 capability 仅 `core:default` + `core:event:default`，业务命令走自定义 IPC。

### v0.9 一键工作流（2026-11-04）

- 迁移 v23 新增四表：`workflows`（定义）→ `workflow_steps`（编排，`step_type`
  CHECK 白名单 + params JSON）→ `workflow_runs`（运行头，只存稳定态）→
  `workflow_run_steps`（逐步骤回执，含副作用前落库的 `operation_id`）。
  全部登记 `BACKUP_TABLES`（class=workflow；定义/步骤快速备份全量，运行/回执按
  最近 20 次截断）与 `EXTENDED_TABLES`（依赖序如上）。
- 步骤类型白名单：`open_app / open_url / open_path`（引用 `navigation_targets.id`，
  执行时由 router 重新校验目标）、`create_task`（复用 `create_task_inner`）、
  `restore_workspace`（显式选择快照，走统一恢复门禁）、`enter_scene`（场景工作区
  未集成，校验层拒绝执行，仅保留类型）。**无任意 Shell / PowerShell / 脚本执行面**；
  前端不能透传可执行路径，参数保存与执行双重校验。
- 执行引擎（`src-tauri/src/workflows/engine.rs`）：顺序执行；进程内全局单槽保证
  同一时刻最多一个工作流（槽锁内只做内存读写与建运行事务，无 IO/窗口操作）；
  暂停/取消经 `RunControl` 原子位 + Condvar，取消不强制终止系统操作；会抢焦点的
  步骤在工作现场恢复运行期间等待（有界 30s，超时如实失败）；单步 panic 由
  `catch_unwind` 隔离为步骤失败。进度经 `workflow-run-progress` 事件推送完整运行
  详情，前端不做轮询。
- 幂等与恢复：连续运行请求被槽拒绝；`operation_id` 在副作用前持久化；启动时把
  遗留 running/paused 运行标为 `interrupted`（running 步骤标 failed、pending 标
  cancelled），**绝不自动重放有副作用的步骤**。运行历史每工作流保留最近 50 条
  （`prune_runs` 只删运行记录，不碰定义）。
- 新命令 16 个（`commands/workflows.rs`，`workflow_*` 前缀），参数 camelCase；
  详细数据模型、状态机与接口边界见 [docs/workflows/README.md](workflows/README.md)。
- 前端编辑交互（2026-11-04）：工作流「新建/编辑」由 `Dialog lg` 改为**页面内编辑态**
  （`src/components/workflows/WorkflowEditorView.tsx`，列表在 `WorkflowsPanel.tsx` 内切换）。
  不新开窗口、不铺全局遮罩；操作按钮随内容流式排布、不使用固定底栏。2026-11-09 起列表页
  页头固定、列表独立滚动；编辑态由 `.workflows-panel.wf-editor-page` 自身滚动。「添加步骤」复用
  `Select/Popover` 锚定菜单；未保存返回为页内确认条。执行链路、数据模型与命令不变。

## 资源管理与智能清理（2026-11-06）

- 资源清理按 `ResourceCleanupSection → Bridge → Tauri command → ResourceCleanupState` 分层；类别固定为临时文件、TTS 缓存、无引用缩略图，不接受任意文件路径。
- TTS 操作复用 `AudioService` 缓存锁；剪贴板操作复用采集闸并检查活跃粘贴；缩略图引用复查在 SQLite `BEGIN IMMEDIATE` 事务内执行。Shelf producer、过期孤儿回收和资源清理共享一个写入/维护闸，避免文件先写入、数据库后登记时误删。
- 不变更数据库 schema、备份 manifest 或持久设置。资源快照与清理预览都按需执行；详细路径白名单、文件句柄验证、限制与剩余缺口见 [docs/RESOURCE_CLEANUP.md](RESOURCE_CLEANUP.md)。

## 诊断日志（diagnostics/，2026-11-06）

统一诊断日志基础设施：**本机 JSONL 持久化 + 有界队列 + 单写线程 + 轮转保留 + 异常聚合 +
脱敏报告导出**，完整技术说明见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。

- `src-tauri/src/diagnostics/`：事件模型（`DiagnosticEvent`）、单写线程（追加/轮转/保留/
  聚合）、查询与摘要、字段白名单脱敏、`tracing` 桥接层。写入端唯一，读写线程分离。
- `src-tauri/src/commands/diagnostics.rs`：`diagnostics_record` / `diagnostics_status` /
  `diagnostics_set_mode` / `diagnostics_query` / `diagnostics_summary` / `diagnostics_export` /
  `diagnostics_clear` / `diagnostics_open_dir`。
- 启动顺序：`.setup()` 先确定数据目录 → 初始化诊断日志 → 挂载 `EnvFilter + fmt +
  DiagnosticsLayer` → 再创建窗口；退出在 `request_exit` 中先记录 `system/shutdown` 并
  `shutdown()` 写线程（刷出尾部与聚合摘要）。
- 前端：`src/lib/diagnostics.ts`（有界队列 + 批量 IPC + 错误归属去重 + `startOperation`）、
  `invokeCommand` 统一记录 IPC 失败、`ErrorBoundary`/`globalErrors` 记录渲染与未捕获异常。
- 界面分工：左侧独立「诊断中心」`DiagnosticsCenterPanel` 负责异常列表（默认 WARN+）、
  按 `operation_id` 的全级别操作链时间线、筛选、导出与带确认的清理；设置页
  `DiagnosticsLogsSection` 只保留状态/容量/详细模式开关/最近异常摘要与「打开诊断中心」，
  不再维护第二套事件列表。操作链查询必须关闭 `anomaliesOnly` 且不带级别/时间过滤。
- 噪声控制：HTTP 接入的 401 按 10s 窗口聚合为累计 WARN（`rejected_auth` 计数保留），
  非 401 请求降为 DEBUG；端口绑定失败只在首次与每 30 次（约 5 分钟）记录一次。
- 一致性校验：`update_settings` 写入后逐键回读（`settings/persist_verify`，只记键名），
  `src/lib/consistencyChecks.ts` 在设置首次加载后校验导航布局孤儿项（一次性，不轮询）。
- 诊断日志**不进入 SQLite**，也不替代工作流回执、备份 manifest、文件投递恢复记录等业务
  审计数据；清理只删诊断目录内的 JSONL 与导出报告。

## 手机配对与局域网连接（v0.16，2026-11-08）

- 分层：`src-tauri/src/mobile_sync/`（配对会话/令牌/设备表）→ [服务端路由](../src-tauri/src/mobile_sync/server/router.rs)（hyper，
  `/v1/health`、`/v1/pair`、`/v1/ping`，以及同步的 `/v1/changes`、`/v1/ops`）→
  `commands/mobile_sync.rs` → `src/lib/bridge.ts` → 左侧导航「手机互传」
  `MobileTransferPanel`（复用 `MobileSyncSection`）+ 全局 `MobilePairingDialog`。
  手机端为 `apps/mobile`（协议纯函数 + expo-camera 扫码 + SecureStore 令牌）。
- 配对入口：左侧导航「手机互传」，以及标题栏「配对新设备（手机）」快捷按钮（完整/紧凑模式）。
  v0.17 起从「设置 → 手机与同步」提到一级导航；设置页不再承载配对/文件列表。
  两处共用 App 根部唯一弹层实例（`src/lib/mobilePairing.ts` 管理开合）；服务未开启时弹层内
  可直接开启并生成配对码。
- 默认关闭：设置键 `mobile_sync_enabled=false` / `mobile_sync_port=47822`；只有显式开启后
  主管任务才绑定 `0.0.0.0:<port>`，关闭、端口变更或应用退出时监听循环在 2s 内退出。
- 配对：一次性 6 位码 + 120s TTL + 最多 5 次尝试；成功后签发 256 位令牌，SQLite
  `mobile_devices`（迁移 v42）只存 SHA-256 哈希；撤销写 `revoked_at`，令牌立即失效。
- [配对](mobile/06-pairing.md)负责建立设备身份与连通性，业务数据由同步和文件互传各自处理。[局域网传输](mobile/12-transport-security.md)使用 TLS 和桌面端证书公钥指纹固定。
- 兼容性：新增表 `mobile_devices` 已登记 `BACKUP_TABLES` 并按设备本地瞬时状态处理（备份只写
  空 section，不迁移令牌哈希）；新增设置键带默认值，旧库/旧备份无需迁移。

## 手机同步

- 手机手动和前台自动同步共用 [syncNow](../apps/mobile/src/lib/sync/engine.ts)。桌面[请求处理器](../src-tauri/src/mobile_sync/server/sync.rs)将 `GET /v1/changes`、`POST /v1/ops` 交给[同步服务](../src-tauri/src/mobile_sync/sync.rs)。覆盖任务、笔记、收集箱和生活数据。
- 变更日志：v43 触发器覆盖 `tasks`，v44 追加 `notes`（entity=`note`）与
  `quick_capture_items`（entity=`capture`）的 INSERT/UPDATE/DELETE；`seq` 既是同步游标也是
  记录版本，DELETE 写墓碑；升级时回填任务、笔记与 `inbox` 收集箱基线。
  `sync_changes` / `sync_ops` 属于本机瞬时状态，备份只写空 section、恢复忽略。
- 手机 [同步数据层](../apps/mobile/src/db/sync.ts)只结算已发送快照中的 outbox 成员。未发修改导致首轮读回受阻时保留分页检查点，发出后再读回。生活数据沿用专用延后队列。冲突由用户选择，保留本机与采用桌面前需核对所选版本。协议、兼容边界和重放上限见[同步说明](mobile/07-sync.md)。

## 手机文件互传

- 分层：`mobile_sync/files.rs`（记录、分块落盘、SHA-256、路径安全）→ [文件请求处理器](../src-tauri/src/mobile_sync/server/file_handlers.rs)
  （文件列表、旧创建入口、幂等创建 `POST /v1/files/uploads`、分块、完成与删除）→
  `commands/mobile_sync.rs`（offer/list/delete/reveal/open inbox）→ `bridge.ts` →
  左侧导航「手机互传」页 `MobileTransferPanel`。手机端 `FilesScreen` 发起操作，前台任务协调器复用 `FileClient` 和 `fileIo`，将传输状态与接收 URI 写入手机 SQLite。
- 存储：`data_dir/mobile_files/{outbox,inbox,tmp}`；SQLite v45 `mobile_files`
  （本机瞬时状态，不进备份）。单文件 200MB、分块 192KB，完成时校验大小/分块数/SHA-256，
  先持久化完成摘要，再改名到 `inbox/` 并提交 ready；启动按完成意图对账。删除只允许 `mobile_files` 根目录内普通文件。
- 传输：与同步共用 Bearer 令牌与 XSalsa20-Poly1305 信封；分块 AAD 绑定文件 id 与序号，
  换文件/换序号/跨端点重放都会解密失败。`stored_path` 不下发给手机。
- 手机端使用 `expo-file-system` 58 的 `File.pickFileAsync`、SAF 目录授权、
  `FileHandle` 分块读写与 `File.preview`，不新增原生依赖；接收目录 URI 存 kv。
- 兼容性：桌面迁移 v132 建立设备内任务键唯一索引，手机迁移 v13 保存本机任务；旧协议仍使用原创建入口。outbox 目前为所有配对手机共享。
  详见 [docs/mobile/08-file-transfer.md](mobile/08-file-transfer.md)。

## 通用跨应用拖入（dragdrop/，2026-11-13）

窗口拖入不再只是「文件路径」：Windows 上由 `src-tauri/src/dragdrop/` 接管 OLE 接收
（`IDropTarget` 装到主窗与全部子 HWND，替换 wry 那个只认 `CF_HDROP` 的处理器），
把来源内容分类成 `local-files / virtual-files / image / url / html / text / mixed /
unsupported`，字节与流落到 `data_dir/drag-incoming` 的暂存副本，前端只拿
`operationId` 与有界预览；提交时复用既有 `shelf` 入库与 `fsops::drop_paths` 投递，
**不新增第二套存储**，也不改前端 `lib/fileDrop` 的单消费者仲裁。

- 事件：`taskdock://drag-probe`（enter/over/leave）、`drag-accepted`（松手受理）、
  `drag-payload`（暂存完成），与 Tauri 内置 `tauri://drag-*` 并列；非 Windows 平台
  自动退回内置通道（只有本地路径）。
- 契约、类型阶梯、资源上限、目录/暂存语义与已知差异见
  [docs/DRAG_INPUT.md](DRAG_INPUT.md)；错误码见 [docs/DIAGNOSTICS.md](DIAGNOSTICS.md) §23。
- 兼容性：`dragDropEnabled` 保持开启（关掉会让资源管理器拖入一起失效）；
  无新增 SQLite 迁移、无新增设置键；暂存目录只在真实 `Drop` 后创建，退出清理 +
  启动 sweep。

## 统一大型工作台（U0，2026-11-14）

### 1. 窗口职责（唯一大型宿主）

普通启动在数据库、设置和托盘准备完成后，由后台线程串行创建或聚焦 `workspace`。Windows 在创建 WebView2 时会嵌套处理消息。如果此时再次启动应用，单实例的 `WM_COPYDATA` 回调会在同一事件线程执行。旧入口在该回调中同步创建第二个 WebView，重复取得 Wry 的 WebContext 锁，导致首个窗口无响应。因此系统回调只投递冷启动请求，事件线程继续处理窗口消息。启动就绪事件在创建返回后发出，导航请求继续使用各自的回执。独立桌面回归见 [工作台普通启动与并发打开](../scripts/acceptance/workbench-startup.mjs)。

| 角色 | 窗口 label | 职责 |
|---|---|---|
| Quick Surface Host | `main` | 常驻的贴边胶囊、吸附、提醒音和桌面微件数据服务；胶囊快捷操作可直接使用，需要完整页面的动作导航到 `workspace` |
| Full Workbench Host | `workspace` | 唯一大型完整功能宿主：全局导航、任务、Agent、开发工作台、项目工作空间、收集与暂存、剪贴板、应用、工作流、规划、资源、诊断、设置、手机互传；普通可缩放/最大化/任务栏可见/几何持久化 |
| Auxiliary | `capture` / `notification` / `context-menu` / `tab-hint` / `widget-*` | 职责与生命周期不变 |

没有第三个大型窗口：`workspace` 沿用 v49 的 label、创建命令、几何键
`workspace_window_rect`、显示器收敛与关闭语义；`workspace.html` / `src/workspace/workspaceEntry.tsx` 保留。注意：`workspace.html` 内注释仍写旧文件名 `main.tsx`，实际 Vite 入口以 `vite.config.ts` 和 `workspaceEntry.tsx` 为准；源码注释清理另立任务，不在本轮文档治理修改业务文件。
`WorkspaceApp` 收敛为「初始化 + 组合 `WorkbenchShell`」的薄入口，旧的项目列表/顶栏 JSX
不再作为第二套导航外壳存在。

`workspace` 窗口 `decorations(false)`，顶栏本身就是它的标题栏：品牌 + 工作空间选择 +
搜索 + 快速创建 + 右栏开关 + 收为胶囊 + 明暗主题菜单 + 视觉主题（预设）菜单 + 窗口按钮。两个外观入口
（`src/workbench/WorkbenchThemeMenu.tsx` / `src/workbench/WorkbenchPresetMenu.tsx`，2026-11-15）
与主窗口标题栏的同名菜单同一语义：明暗写 `useSettingsStore.update({ theme })`、预设写
`update({ visual_preset })`——Rust 更新成功后分别广播 `theme-changed` /
`visual-preset-changed`，主窗口、右键菜单与胶囊同步应用，不新增第二套主题/预设管道。
预设切换会改 `--radius-window`（柔光玻璃 20 / 梦幻渐变 18），工作台圆角由
`windowFrame` 观察 `data-preset` 后重算并下发 Win32 区域，与主窗同一份窗口外形逻辑。

**收为胶囊入口（2026-12-15）**：完整面板 → 胶囊方向原先只有窗口控制簇里一枚 13px
`PanelRight` 图标（与顶栏「右栏」同一枚图标、无文字），用户反馈「完整面板少了一个变成
胶囊的按钮」，实际等于没有入口。现由 `src/workbench/WorkbenchCapsuleButton.tsx` 承担：
落在顶栏动作区末尾，样式完全复用 `.wb-icon-btn`（透明 30px 方块 + 悬停底 + tooltip，
与主题 / 预设 / 置顶同一语言，无文字无描边），图标是自绘的**横向胶囊**（圆角条 + 中缝，
与胶囊停靠态同构；lucide 的斜放 `Pill` 在 16px 下读不出胶囊）；点击走 `show_capsule`
（后端允许 `main` / `workspace` 窗口调用），成功后本窗口 `minimize()` 让位、绝不关闭。
窗口控制簇（`WorkbenchWindowControls`）由此回归纯窗口命令：最小化 / 最大化-还原 / 关闭，
不再夹带业务入口；`workbench.windowDockCapsule*` 文案更名为 `workbench.capsuleDock*`。

原生伴随阴影 `window_shadow` 的注册表只在取出/归还状态时持锁，禁止持锁调用
`SetWindowPos` / `UpdateLayeredWindow` 等可同步重入窗口过程的 Win32 API。更新期间保留
原窗口过程与阴影身份，嵌套回调正常转交宿主、合并重复阴影更新；宿主在回调中销毁时，
外层只释放资源，不恢复旧状态。此约束修复了工作台恢复/热重载时的 UI 线程自锁，见
[根因与验证记录](development/2026-11-20-startup-shadow-deadlock.md)。

顶栏整条是 `data-tauri-drag-region="deep"` 的拖动区（Tauri 的 deep 语义：子树任意后代可拖，
按钮/输入等可交互元素与 `="false"` 子树阻断）。悬停显示 `grab`、按住拖动期间 `grabbing`，
复用主窗口的 `src/lib/dragCursorSession.ts` 会话机制（`.ui-drag-surface` / `.ui-drag-session`）；
会话以 `deepRegion: true` 镜像 `drag.js` 的命中规则，否则「只有事件 target 自身声明才起拖」
会让 deep 顶栏能拖却不变光标。原生相位来自 `drag_watch::install`（本窗口 label，
`WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE` → `window-drag`，载荷含按下时预置的 `token`），与微件窗口共用同一机制：系统模态
移动循环期间 WebView2 收不到 `pointerup`，只有原生 `end` 才能松手即复位 grabbing；安装时机
与 `window_cursor` 相同，经 `run_on_main_thread` 在窗口创建后完成。会话 effect 必须等顶栏
真正挂载后再建（与 `booted = settingsReady && routeHydrated && projectHydrated` 同条件）：
启动加载卡片阶段 `topbarRef` 为空，若只写 `[]` 依赖会永久漏挂，表现为悬停有 `grab`、按下没有
`is-dragging`（2026-11-16 真机反馈的根因）。按住后的**系统光标**仍由 Windows 模态循环拥有，
CSS `grabbing` 只表达前端会话态，技术边界见本章 1023–1033 节。窗口按钮簇声明
`data-tauri-drag-region="false"` 且 CSS `cursor: default`，不继承拖动区的抓取手型。

窗口外形仍由 Win32 `SetWindowRgn` 与 `.wb-root` 的 CSS 弧共同定义（见
`src/workbench/windowFrame.ts`）。WebView2 内容铺满到窗口边缘会吞掉原生四边热区，区域裁剪又裁掉了
原生 4×4 像素的四角缩放热区，因此工作台挂载 `src/components/WindowResizeGrips.tsx` 边角补偿层
（2026-11-15 为四角 12px；2026-12-23 补齐四条 8px 边手柄，角手柄在树序上压住边手柄，均调用
`startResizeDragging`），拖拽四边或四角都可正常缩放；`capabilities/workspace.json` 相应只增
`core:window:allow-start-resize-dragging`（仍不授予改位置/改尺寸）。工作台没有磁力层窗口过程，
松手后的光标回退由 `window_cursor::install` 挂的最小钩子在 `WM_EXITSIZEMOVE` / `WM_SETCURSOR`
按边角补 `SetCursor`，最大化时边角热区由 CSS 撤掉，不显示不可用的缩放光标。
边 8px / 角 12px 与 Rust `window_cursor::EDGE_GRIP_CSS` / `GRIP_CSS` 是跨端契约，改动需两端同步。

**窗口尺寸规范（2026-11-16）**：`workspace` 默认 **1200×760 DIP**、最小 **960×600 DIP**，
由 `src-tauri/src/window_layout.rs` 统一计算（创建、恢复几何、跨屏/改缩放重算同一入口）。
三条硬约束：

1. **DIP 与物理像素不混用**：最小尺寸、默认尺寸、`set_min_size` 全部用 `LogicalSize`；
   已保存的物理矩形只在 `clamp_into_area` 边界按 `scale_factor` 换算再比较。
   修改前的缺陷正是把 880×600 DIP 的最小值直接套在物理矩形上，125%/150% 缩放下
   实际最小只剩 704/587 DIP。
2. **按显示器工作区（已扣任务栏）降级**：可用宽/高不足 960×600 时，最小尺寸跟随可用区；
   720×480 只作规范口径，可用区本身低于它时仍以可用区为准（否则窗口大于屏幕、反而开不出来），
   由内容响应式接管。默认尺寸同时收敛进可用区，绝不超出屏幕。
3. **跨屏重算**：监听 `Moved` / `ScaleFactorChanged`，以「工作区矩形 + 缩放比」为签名判断
   是否真的换了显示器；同一屏内移动不触发任何 `set_min_size`（无时间节流，避免跨屏后立刻停手
   丢掉最后一次应用）；最大化/最小化期间不改约束。

顶栏按**窗口宽度档位**分配空间（`src/lib/layoutMetrics.ts`：1100 / 900 / 780）：
`full` 全量内联 → `compact` 隐藏快捷键提示/品牌名/创建文案并收起右栏 →
`narrow` 外观工具组（明暗/视觉主题/置顶）收进「更多」菜单 → `cramped` 顶栏换行、
项目选择器独占第二行。图标与窗口按钮恒为 `flex: 0 0 auto`，功能不删除、写入管道不变
（`workbenchTitlebarItems.tsx` / `useWorkbenchPin.ts` 与内联入口共用）。完整规范见
[window-size-spec.md](window-size-spec.md)；内容响应式仍按容器宽度（
[ui-responsive-layout.md](ui-responsive-layout.md)），两者边界不得混用。

**窗口可见性与置顶（2026-11-17，2026-11-29 修订）**：工作台创建时 `always_on_top(false)`、
`skip_taskbar(false)`，顶栏「置顶」按钮只走 Tauri window API（`setAlwaysOnTop`），不新增业务 IPC，
也不持久化（重开回到未置顶）。可见性随置顶状态联动：**未置顶时点击窗口外（前台换到普通应用/
桌面）即收起**——最小化到任务栏，任务栏按钮与 Alt-Tab 身份都保留，点按钮即可回来（不用 `hide()`，
避免窗口从任务栏失联）；置顶时越过失焦继续留在最前。

判定在 `Focused(false)` 后 120ms 于主线程复核，全部条件收敛在纯函数
`project_workspace_window::decide_blur_collapse(前台探测, 已聚焦, 已最小化, 置顶, 可见)`：以下任一
条成立都不收起——复核时已重新聚焦、已最小化（用户自己最小化会先失焦，不能被重复收起）、期间被置顶、
窗口已不可见、前台无法识别（探测过渡态，不臆断用户离开），以及前台属于**本进程窗口**（原生文件
对话框、快速捕获、右键菜单、通知）或**外部临时浮层**（`WS_EX_NOACTIVATE`、UWP cloaked 窗口，
以及「覆盖整块显示器」的 `WS_EX_TOOLWINDOW` / 置顶浮层）。覆盖范围是关键判据：任务栏
（实测 `Shell_TrayWnd` 为 `TOOLWINDOW|TOPMOST`）与置顶小窗（截图贴图、画中画）不满足全屏覆盖，
仍按「点击窗口外」收起。`was_focused` 只让真正
拿到过焦点的窗口参与，避免「以 `visible(false)` 创建、揭示时前台被别的应用占着」产生的假失焦把刚
显示的工作台收起。收起后由任务栏按钮、托盘、胶囊「工作台」或再次启动经同一条
`open_or_focus_workbench` 恢复（`unminimize` + `show` + `set_focus`）。

**临时浮层识别（2026-11-29，Snipaste 截图回归）**：修复前只区分「前台是否本进程」。截图工具
（Snipaste 等）的全屏选区覆盖层属于别的进程，被误判成「用户点击了窗口外」：工作台在覆盖层背后
被最小化到任务栏，Ctrl+C 复制或 Esc 取消**结束截图后**才暴露。两次收起的真实触发点都是覆盖层
**出现**时的失焦与 120ms 后的复核，与 Ctrl+C / Esc 按键本身无关（默认快捷键未注册 Ctrl+C/Esc；
主窗口的 Escape→隐藏到托盘也不会作用于工作台窗口）。Windows 无法在失焦瞬间判断浮层会驻留
多久，因此用**样式 + 覆盖范围组合**而不是进程名认定「临时浮层」：`NOACTIVATE`、cloaked，或
「覆盖整块显示器」的 `TOOLWINDOW`/置顶浮层不收起；任务栏（`Shell_TrayWnd` 实测为
`TOOLWINDOW|TOPMOST`，0x88，仅占屏幕边缘）与置顶小窗仍收起。已知取舍：用户点击置顶的
截图贴图等常驻悬浮小窗时按原规则收起（它们不是全屏覆盖层）；真实 Snipaste 覆盖层的样式位
仍需实机验证（待授权）。浮层关闭后前台通常回到工作台，窗口重新获焦即重新武装判定。兼容与
回归范围：普通应用窗口、任务栏与桌面点击仍按原规则收起；工作台创建/揭示/最大化/关闭/
几何恢复路径不变；已保存快捷键配置不受影响（编辑组合治理只作用于新改动，见 §12「自定义
快捷键」）。

主窗口（`main`）作为胶囊宿主，吸附引擎根据屏幕边缘和轨道状态设置几何。工作台有独立的窗口尺寸与持久化记录。

### 2. 单一导航注册中心

工作台左侧导航与胶囊轨道使用 `src/lib/navigationRegistry.ts`：
同一稳定 ID、同一 `navigation_layout` 显隐/排序、同一 `locked` 规则（设置固定在底部）。
工作台没有自己的入口数组；新增功能仍按注册中心流程登记。工作台额外只有「工作台首页」
（`home`）这一个外壳级目标，它不是业务入口，不占用快捷键。

### 3. 打开/导航协议（排队 + 拉取 + 回执）

代码：`src-tauri/src/project_workspace_window.rs`、`src/lib/workbenchNav.ts`、
`src/lib/bridge.ts`、`src/workbench/WorkbenchShell.tsx`。

1. 胶囊等主窗口调用方在 `invoke` **之前**生成 `requestId` 并登记回执监听
   （回执可能先于命令响应到达）。
2. `workbench_open_window`：校验目标 tab 白名单（`home` + 全部逻辑 Tab）、项目存在性；
   窗口已存在则唤醒/显示/聚焦，不存在则创建；导航请求**先入队**（最多 8 条）再推
   `workbench-navigate` 事件快路径。**活跃项目不在原生层提前写入**：带 projectId 的
   请求可能被草稿门禁取消，项目上下文只由工作台在路由成功/用户确认后提交。
3. 工作台挂载时、收到事件时、窗口重新获得焦点时调用 `workbench_take_nav` 拉队列；
   `requestId` 去重（事件与拉取可能重复交付）。一次事件/焦点会把队列**逐条拉到空**
   （上限 8，与队列容量一致），覆盖页面重载期间错过 ping 的积压请求。`take_nav`
   **只读队首**，请求在 `workbench_nav_ack` 后才移除：StrictMode 双执行/页面重载
   丢弃一次拉取不会丢请求。窗口已存在时 Rust 在事件后额外 `eval` 页面内
   `taskdock-workbench-nav-ping`，事件因重载/监听未注册而丢失时工作台仍会立即拉取。
4. 工作台执行路由：未保存草稿走既有 `setTab` 门禁（`pending` 时在工作台内显示确认条）；
   确认/取消后回最终结果。项目上下文**只在路由切换成功后提交**：失败/取消不写，
   提交失败把页面退回原路由。携带 `projectId` 的导航在提交在途即占住目标项目
   （`navProjectCommitIntentRef` + 乐观选中），首挂的默认项目水合（`navAppliedProjectRef`）
   与外部活跃项目同步不得覆盖；`adoptExternalActiveProject` 重读项目/设置后以 `isStale`
   丢弃已被更新显式意图取代的过期快照，避免 CLI 默认活跃项目回写导航目标。
5. `workbench_nav_ack` 回传 `succeeded / pending / cancelled / failed` 并清掉队列中同号请求；
   主窗口调用方只认同号回执，12s 无回执按失败如实提示（不把「事件已发」当成功）。
6. 旧命令 `open_project_workspace_window` 保留为兼容：映射为「打开工作台并导航到项目页」，
   仍只允许主窗口调用。

**IPC 兼容性**　`show_main_window` 保留原参数，改为唤起工作台。原悬浮面板的可见行为有意改变。工作台目标可选带 `taskId`、`objectId`、`sub`，以及用于定位 Agent 的 `sourceId`、`sessionId`、`refId`；旧的仅指定页面的调用仍有效。Breaking Change（IPC 签名）为 No。

工作台或主窗口可调用 `show_capsule` 启用吸附。主窗口通过 `capsule-show` 和 `take_capsule_show_request` 领取请求，完成轨道挂载、裁剪和定位后再显示窗口。

### 4. 宿主角色与页面活跃状态

- `src/lib/windowHost.ts`：`quick / workbench / auxiliary` 角色在窗口入口挂载前设置一次；
  `useMainUiVisible` / `useFullViewVisible` 只在工作台角色且当前页面活跃时返回真。
- 已访问页面用 `DeferredView` 保活（切页不丢草稿/滚动）；`WorkbenchPageActiveContext`
  为每个路由提供真实 `active`，隐藏页面经同一对钩子暂停剪贴板实时订阅、资源轮询等
  「消费者门控」刷新；恢复可见按各页面既有语义补刷。**后台服务本身不因页面隐藏而停止。**
- 快捷键：`useHotkeysRuntime` 在每个 WebView 内分发 `app_local` 动作到本窗口 store；
  `isFullMode()` 在工作台角色下恒为真，Ctrl+数字/Ctrl+Shift+C 作用于工作台，
  不会导航隐藏的主窗口页面。系统级快捷键仍由 Rust 常驻注册（仅窗口切换/快速捕获）。
- 后台所有权：工作台**不**挂载 `useAudioNotifications`、`WidgetDesktopBridge`、贴边吸附、
  通知窗口调度；只订阅主题/设置广播与数据事件并按需重读权威数据。桌面微件的唯一数据
  发布者仍是主窗口 `publish_widget_snapshot`（Rust 仅允许 `main`）。工作台将桌面微件的布局、重试与位置重置请求发给主窗口；主窗口回传实际显示状态。两端挂载时交换当前状态，因此先打开工作台或先恢复微件均能完成同步。

### 5. 状态所有权

| 类别 | 权威来源 | 说明 |
|---|---|---|
| 业务状态 | Rust 命令 + SQLite | 任务/项目/Agent/交接包/验收/文件/工作流/诊断；工作台不持有副本 |
| 全局工作上下文 | `workspace_active_project`、`workbench_current_project`、`workbench_current_task` | 只由显式选择/导航事务写入；项目选择经 `activeProjectWriter` 串行 latest-wins |
| 窗口级 UI | 工作台自己的 `useUiStore` + 本地 state | 两个 WebView 内存隔离；草稿、弹层、当前路由互不覆盖 |
| 持久化布局 | `navigation_layout`、`workbench_layout`、`workspace_instances.layout_json` | 三层正交，见下 |

`settings-changed` 事件只广播**变更键名、来源窗口与单调修订号**（不含值）；主窗口与工作台
收到后按需重新读取设置，修订号倒序/重复的旧事件被忽略。工作台自身写入
`workbench_layout` 时主窗口跳过重读（不消费该键）。

### 6. 布局协议（三层）

1. **Quick Surface**：`navigation_layout.capsule`（胶囊入口显隐/排序），语义不变。
2. **Workbench Shell**：`workbench_layout`（新增，v1）：
   ```json
   { "version": 1, "route": "home", "projectId": null,
     "detailOpen": true, "navWidth": 224, "detailWidth": 320 }
   ```
   路由必须是注册中心逻辑 Tab 或 `home`；项目 ID 去空白/限长；宽度钳制
   （导航 72–320，右栏 260–480；2026-11-20 前导航下限为 96）；版本/对象损坏整体回默认；
   未知字段忽略。
   后端 `validate_setting` 只做结构边界校验（对象/版本/路由/项目/布尔/宽度范围），
   语义归一化在 `src/lib/workbenchLayout.ts`，写入经串行链。
3. **Project Workspace**：`workspace_instances.layout_json`（模块顺序/隐藏/当前模块），
   沿用 `workspaceProfiles.ts` 解析与 `withActiveModule`；工作台项目页复用同一份。

旧窗口几何 `workspace_window_rect` 不变；多显示器失效仍按既有逻辑收敛到主屏工作区。

### 7. 权限

`src-tauri/capabilities/workspace.json` 仍只授予真实消费者：`core:default`、
`core:event:default`（跨窗口事件与窗口焦点）、`dialog:default`（备份/语音包/资源/工作流
文件选择）、`opener:default`（打开项目目录/定位文件）。**没有**复制主窗口的
notification / autostart / global-shortcut / 窗口几何/拖拽权限。业务 IPC 仍由 Rust 校验：
工作台窗口打开命令只允许 `main`；微件显示/隐藏/重置允许 `main|workspace`，快照发布
仍只允许 `main`；设置写入从任意窗口都带来源 label 但不是授权依据。

### 8. 迁移状态（诚实口径）

- Phase A（外壳/无项目首页/导航/路由/错误边界/回执/布局）：**已实现**，自动化验证；
- Phase B/C（全部完整功能页复用既有面板）：**已实现**，自动化与原生逐页走查通过；
- Phase D 在 2026-11-14 首先把 11 个大型管理页迁入工作台。2026-12-05 决定退役独立小面板，其余完整页面和操作入口由同一工作台承接；常驻主窗口继续提供胶囊、提醒和微件服务。见 ADR-0033。
- Phase E（开发/游戏/AI 漫剧/小说专业模块）：开发项目页与 Profile 模块已在工作台内复用；
  游戏/漫剧仍只有事项阶段承载（与旧边界一致）；小说（B1，2026-11-16）已接入
  v57 类型 + v58 `novel_volumes`/`novel_chapters`、`manuscript` 模块与纯文本正文自动保存，
  并纳入备份往返；人物、世界观、AI 辅助与富文本/版本历史/导出仍未实现（`planned` 或未登记）。
  B1 第二轮（2026-11-16）为正文增加单章节串行保存与离开前 async flush 协议：模块切换由
  `ProjectWorkspacePanel` 守卫、项目切换由 `WorkbenchShell` 守卫，保存失败取消离开；
  小说专用命令在 Rust 层强制 `kind=novel`，写入再要求 `status=active`，归档项目只读可查看。
- **原生冒烟（2026-11-14，隔离实例）已通过**：唯一工作台目标、创建即导航、已存在窗口导航、
  无项目使用、路由持久化、ack 清队、任务栏扩展样式（`WS_EX_APPWINDOW`、非
  `WS_EX_TOOLWINDOW`）、最大化/恢复、`WM_CLOSE` 后主窗口存活与重开；1180×760 @125% DPI
  单屏（CSS 944×608）。证据见 `tmp/acceptance/efficiency-hub-u0/native3/`。
- **原生补充验收（2026-11-14，最终二进制，隔离实例）已通过**：胶囊四边停靠/展开收起
  （left/right/top/bottom 几何与轨道方向）、胶囊直接入口打开工作台、关闭工作台后胶囊
  继续可用并重开；工作台 19 个路由逐页渲染与右栏/紧凑布局；草稿确认条、取消保留草稿、
  确认后切页且项目上下文仅在确认后提交、持久化任务未被修改；Phase D 兼容入口与跳转。
  证据见 `tmp/acceptance/efficiency-hub-u0/native4/`。
- **仍为 ENVIRONMENT BLOCKED / NOT VERIFIED**：多显示器（本机仅 1 台显示器）、
  150%/200% DPI（修改系统缩放会影响同机其他会话，本机固定 125%）、窗口焦点策略、
  2K/4K 视觉走查、关闭后资源释放与空闲 CPU/内存的完整测量（仅做过开关与进程观察）。
  不能用 jsdom/组件测试替代这些原生结论。

## 工作台页面级页头与内容宽容器（2026-11-15）

- **统一页头**：`src/workbench/WorkbenchPageHeader.tsx`（图标块 + 标题/副标题 + 动作区）。
  19 张效果图的共同结构；页面只传内容，尺寸/间距/换行由 `.wb-page-header` 统一。
  已接入 `tasks` / `agents` / `resource` / `collection`；其余路由保留既有页头，
  未强行一次性替换（避免无收益的回归面）。
- **内容宽容器**：`.wb-content` 声明 `container-type: inline-size; container-name: wb-content`。
  页头动作区与页内分栏按**真实内容宽度**自适应（1180×760 @125% 时内容宽约 600 CSS px，
  与窗口外框 944 不等价），不使用视口断点。
- **收集与暂存页内分栏**：文件暂存子页为「暂存架主区 + 右侧信息栏」（≥880px 内容宽）；
  窄内容区信息栏降级为底部三段横排，避免挤压暂存架行宽。信息栏只读
  `useShelfStore.stats` / `useDropTargetsStore.targets`，分类瓦片直接写回既有筛选 Store，
  **不新增第二套筛选状态**；统计缺失时退回「已加载项」口径并在文案注明。
- 该组件与 `.wb-content` 容器查询属公共 Shell 资产：页面不得自行复制页头尺寸或另建容器查询。
  验收证据见 `tmp/acceptance/workbench-final-20261115/`。

## 文件工作区（多目录分栏，2026-11-14）

工作台内路由 `files`（左侧导航「文件工作区」，`workbenchOnly`——只接入统一工作台宿主，
主窗口完整面板不渲染）。一个窗口内多分栏浏览真实目录，支持横向/纵向/嵌套分割、
每分栏独立导航与标签、跨分栏文件复制/移动、布局持久化与模板。

- **后端** `src-tauri/src/file_workspace/`（核心）+ `commands/file_workspace.rs`（命令层）：
  `fs_list_dir / fs_dir_signature / fs_places / fs_create_dir / fs_create_file / fs_rename /
  fs_copy_paths / fs_move_paths / fs_delete_paths / fs_stat / fs_open / fs_reveal / fs_thumbnail`。
  只接受绝对路径；名称经 `sanitize_name`（穿越/保留名/非法字符）；受保护目录（应用数据目录）
  拒绝写入侧操作；删除默认走回收站（SHFileOperationW FOF_ALLOWUNDO），永久删除单独语义
  （有界递归 + 重解析点不跟随，深度 64/总量 20 万上限）；目录复制/移动父目录优先去重，
  同卷 rename 优先、跨卷回退复制+删除；报告逐条 ok/failed/skipped，部分成功如实返回。
- **缩略图**：Shell `IShellItemImageFactory`（复用 windows 0.62 既有依赖，零新增 crate），
  并发信号量 4、进程级 LRU 256（键含 mtime+size）、HBITMAP→PNG；失败返回 None 前端回落
  类型图标（不伪造占位成功）。
- **前端** `src/components/files/` + `src/lib/filesWorkspace/` + `useFilesWorkspaceStore`：
  递归分割树（窗格 ≤12、树深 ≤6、每窗格标签 ≤12、比例 0.15–0.85）；目录列表按路径缓存
  （dirCache，多窗格同目录复用，轮询 `fs_dir_signature` 单次 metadata 变化才重拉，仅可见页轮询）；
  列表/网格虚拟化渲染（≤8000 条）；应用内拖拽（`interactions.ts` 单例：标签→边缘分栏/中心并入/
  标签栏插入，文件→中心/文件夹行；Ctrl=复制、Shift=移动、默认同卷移动跨卷复制，释放前恒显示）；
  外部 OS 拖入经 `fileDrop.ts` 仲裁认领（priority 20 > 暂存架 10），仅接受本地路径并**恒为复制
  语义**投递到命中分栏。内部复制/剪切刻意不触碰系统剪贴板（不覆盖用户已复制内容）。
- **持久化**：独立设置键 `file_workspace_layouts`（`ALLOWED_KEYS` 注册 + 结构边界校验：
  states ≤8 / 模板 ≤20 / ≤256KB；语义归一化在前端 `persist.ts`，损坏整体回默认、单条丢弃）。
  与 `workbench_layout`（外壳路由/右栏）、`navigation_layout`、`workspace_instances.layout_json`
  正交，不互相写入。保存分割树 + 各窗格标签路径 + 激活窗格；视图/排序/搜索属会话态不落库；
  目录失效保留布局并标注不可用。内置模板（通用整理/开发项目/游戏制作/AI 漫剧制作）只恢复
  布局形状，不内置示例路径；自定义模板保存当前树与标签路径。
- **Agent/模块接口预留**：`FilesWorkspacePanel.ts` 导出 `openFilesWorkspacePath(path)`（显式
  打开目录）与 `getFilesWorkspaceContext()`（只暴露活动窗格目录与用户选择；不读取文件夹内容，
  写入/删除走既有确认 UI）。
- **测试与验收边界**：Rust 单测 17 条（临时目录，覆盖清洗/列目录/冲突策略/父子去重/自引用
  拒绝/移动语义/删除/创建重命名/签名/类别）；前端 Vitest 52 条（分割树/路径/持久化/交互效果/
  store）；导航契约与工作台回归 41 条。预览走查（通道 B，内存 shim 文件树）截图见
  `tmp/acceptance/files-workspace/shots/`。原生真机（OLE 拖入实际投递、回收站 UI 对话、
  DPI/多显示器、缩略图真实渲染）**未验证**，预览 shim 不能替代。

### 第二轮修复与原生验收（2026-11-14）

第一轮缺陷修复 + Windows 原生验收，报告 `tmp/acceptance/files-workspace/round2/report.md`。
对上文的历史更正：测试条目以本节为准（Rust 29 / 前端 78 / 回归 48）；「原生真机未验证」一行
自本轮起部分解除——文件 IPC 操作、回收站删除、应用内拖拽分栏、缩略图渲染、持久化闭环已在
隔离实例（CDP + `TASK_DOCK_DATA_DIR`）真机通过，**OLE 物理拖入、DPI/多显示器物理操作、
回收站系统对话框语义仍未验证**。

- **路径安全（P0）**：新增词法规范化 `normalize_lexical`（verbatim 前缀剥离、`.`/`..`
  解析、盘符与 UNC server/share 为不可越过基底）+ `real_path`（canonicalize 最深存在祖先
  后拼接词法尾部，防 junction/symlink 绕过保护目录）；`is_under` 分量边界比较（拒绝
  `C:\AppData` 与 `C:\AppDataBackup` 前缀混淆）；根路径拒绝删除/写入；回收站删除只用词法
  路径（不 canonicalize，防误删符号链接目标）；重解析点删除优先于 `is_dir`（std 对 junction
  `is_dir()==false` 陷阱）。`list_dir` 分页契约见下文「目录列举分页契约（r6 冻结）」。
- **拖拽（P0）**：`interactions.ts` 重写——订阅回调内 `updateFwHover` 的事件重入以签名检测
  转迭代收敛（不再无限递归）；坐标只在变化时广播；四方向分栏 side="before"|"after"
  （左/上必须前侧插入树）；PointerUp/Cancel/Escape/失焦/卸载全清理；文件拖拽 ghost 显示
  类型/数量/允许与否。组件级 PointerEvent 测试 6 条（jsdom 桩 getBoundingClientRect）。
- **持久化（P0，原生验收抓出的真 bug）**：`db::Settings` 缺 `file_workspace_layouts` 字段
  导致 `get_settings` 序列化时**静默丢弃该键**（写入落库成功但读回为空）——布局不恢复，且
  强杀时的卸载 flushPending 读-改-写以空基线覆盖，把刚保存的模板擦掉。修复：`db/mod.rs`
  Settings 增加 `#[serde(default)] file_workspace_layouts: serde_json::Value`（与
  `workbench_layout` 同模式，旧库缺键兼容），前端 `bridge.ts` Settings 补类型。修复后原生
  闭环验证：保存双标签布局+模板 → SQLite 961 字节落库（旧模板共存，RMW 不再擦除）→ 强杀
  重启 → 窗格/标签/激活标签/模板全部恢复。另：hydrate 复用持久化 tabId（激活标签跨重启
  生效）；`applyTemplate` 按 `reassignPaneIds` 映射重绑定标签数据；写入失败 `persistError`
  可见反馈；项目切换/卸载前 `flushPendingPersist` 串行落盘。
- **操作反馈（P1）**：复制/移动返回 `FsOpReport` 逐条 ok/failed/skipped；Ctrl+V 剪切粘贴
  失败项保留在剪贴板（成功项移除）；拖拽协调器带 Ctrl/Shift 修饰键实时重算（按键无
  pointermove 也刷新）；缩略图队列 >500 丢弃最旧未执行任务（不积压）；窄分栏文件名列挤压
  修复（CSS container query 按分栏宽度降级列，rowNameWidth 0→333 实测）。
- **暂存架投递**：只做接收侧（`taskdock-fw-deliver` 事件，mode 缺省恒 copy）；发送侧
  （他人模块所有权）未重造。
- **验证状态**：Rust 29/29（db 46/46、settings 13/13、file_workspace 29/29 直调测试 exe——
  cargo test 每次重链会清掉 mt.exe 嵌入的 comctl6 清单，须嵌后直调）；前端 78/78（7 文件）；
  导航/工作台回归 48/48；`npm run build` 通过。原生证据：`tmp/acceptance/files-workspace/
  round2/native/`（persist-a/b/c-results.json、persist-*.png、native-full-results.json）。
  遗留：跨窗口并发读-改-写同键的竞态（写入链仅窗口内串行）属已知限制，与其他布局键同。

### 第三轮：目录会话与布局解耦 / 原生目录选择 / 布局编辑模式 / Flat 2D（2026-11-15）

第二轮解决了持久化与拖拽仲裁，但用户真机暴露了更高层缺陷：`applyPreset()` 重建布局树
（新窗格 ID、重建窗格状态、清空标签）导致**换布局就丢已打开目录**；「打开文件夹」只能手输
路径；整窗格把手拖拽与文件/标签拖拽争抢命中区；关闭区域会静默丢弃标签；布局操作不可撤销；
文件工作区沿用全局 `--card-face` 渐变，与统一工作台的 2D 方向冲突。报告
`tmp/acceptance/files-workspace/round3/report.md`。核心原则：**目录属于用户的工作内容，布局
只是组织方式；任何非显式关闭标签的布局操作都不得让已打开目录消失。**

- **职责边界**：目录会话 = 标签（tabId/path/导航历史/激活/排序显示/视图）+ 收纳 + 固定/最近
  目录；布局 = 分割树（方向/比例/窗格位置）+ 标签到窗格分配 + 活动区域 + 最大化 + 编辑模式。
  布局操作只允许「重排」标签，不创建/销毁目录会话；标签仅在显式关闭标签/关闭区域并选择丢弃
  时才消失。
- **布局转换** `src/lib/filesWorkspace/layoutTransfer.ts`：收集全部标签 → 生成目标树
  （`reassignPaneIds`）→ 稳定分配。区域变少（N≤M）按源窗格合并 `floor(i*N/M)`；区域变多
  （N>M）按标签视觉展平 `floor(j*N/max(T,N))`；超出每窗格 12 先向仍有空间的区域溢出，仍放
  不下进收纳（上限 64，超限 `ok:false,reason:"capacity"` 阻止，不截断）；扩容时收纳标签按
  视觉顺序自动放回空位。`sameLayoutShape` 比较结构+方向+比例（忽略 split id），点击当前预设
  返回 `unchanged`，不重建树、不打断最大化与分割线拖动。
- **关闭区域**：`closePane(paneId,{mode})`：`transfer`（默认）先把标签转移到相邻区域及其余
  区域，容量不足返回 `blocked/capacity` + 待安置标签且**状态不变**（分配在副本上完成）；
  `stash` 把装不下的放回收纳；`discard` 才丢弃并逐条返回；最后区域 `lastPane` 拒绝。
  `closeOtherPanes` 同一语义。空区域直接关闭。
- **布局撤销/重做**：历史快照含 tree/panes/activePaneId/maximized/stashed，上限 20；同
  kind+key 600ms 内合并（一次比例拖动只产生一条）；撤销/重做只恢复布局与标签分配，不记录
  文件系统操作；快照之后新开的标签在撤销时按原区域优先放回，装不下进收纳（不丢目录）。
- **原生目录选择** `folderPicker.ts`：`@tauri-apps/plugin-dialog` 的 `open({directory:true,
  multiple:false,title,defaultPath})`；`cancelled` 不改变任何状态；选中路径用 `fsStat([path])`
  （bridge 该命令收数组、返回数组）区分 `notFound/notDir/unreadable/error`，失败只提示不清空
  页面。打开方式 `newTab`（默认）/`replace`/左/右/上/下分栏；空窗格提供浏览、手输路径、
  最近、固定、项目根，外部拖入目录打开为标签、拖入文件才走文件投递。
- **布局编辑模式**：`layoutEditMode` 由布局菜单进入/退出（Esc 退出）。普通模式无整窗格把手，
  标签/文件拖拽语义不变；编辑模式只显示区域顶部把手（`FwDragPayload.pane`），拖到另一区域
  中心触发 `pane-swap`（解决为 `swapPanes` 叶节点互换，保留两侧标签/激活/导航，不产生新窗格、
  不触碰文件系统），方向键微调最近一层分割比例。落点预览改为细边框 + 半透明方向区 + 小标签
  （最多 38%），方向键与 Esc 可取消；空区域不再出现「移动整个窗格（0 个标签）」。
- **Flat 2D**：`.fw-root` 内定义 `--fw-surface-base/raised/overlay`、`--fw-border-*` 纯色
  标度并覆盖 `--surface-*`/`--border-*`/`--shadow-raised`（深色 `#101320/#171b28/#1e2333`，
  `html[data-theme="light"]` 覆盖浅色），使 `--surface-raised` 不再继承全局 `--card-face`
  渐变；不改共享主题 Token（其他 UI 会话所有权）。移除 grip/粗紫边/整窗格移动提示，新增空态
  分组、打开方式 chips、目录行、抽屉说明/收纳恢复、关闭区域对话等样式。
- **预设 vs 模板**：预设只改区域排列（保留目录）；模板恢复完整现场（树/标签/分配/激活/比例），
  应用前明确提示并允许先保存当前；抽屉移除 4 个误导性「内置模板」入口（只保留用户模板）。
- **持久化**：`file_workspace_layouts` 的 `states[key]` 增加 `stashed`/`pinnedDirs`/
  `recentDirs`；hydrate 复用持久化 tabId、恢复收纳与固定/最近、清空布局历史与编辑模式。
  项目键隔离、失效路径保留标签的语义不变。
- **验证状态**：见第三轮报告（命令/退出码/证据路径以报告为准）。未执行项（无 Windows 原生
  选择器真实点击、视觉截图对照等）在报告中标 `NOT VERIFIED`，不以预览 shim 推断通过。

### 第六轮：目录分页完整性与搜索完整性（2026-11-17）

修复前端两个调用方把后端 `scanned` 二次累加导致的跳页漏文件，以及目录对比只读首页、
搜索把中间页 `has_more` 误判为截断的问题。报告 `tmp/acceptance/files-workspace/round6/agentA/`。

**目录列举分页契约（`file_workspace::list_dir`，r6 冻结；后端实现、`bridge.ts` 类型、
前端 dirCache / workspaceSearch / folderCompare 与测试均按此解释，调用方不得自行解读）：**

1. `offset` 是**绝对磁盘序偏移**，指向本页第一个候选条目（`read_dir` 原始序，含隐藏项与
   元数据失败项）；不是已展示条目数。
2. `scanned` 为本轮结束时从目录开头累计的已消费位置；恒 `>= offset`（offset 超界时等于
   目录条目总数且 `has_more=false`）。
3. 新增 `nextOffset` 字段（Rust `next_offset`，serde camelCase），显式等于 `scanned`；
   `has_more=true` 时保证 `nextOffset > offset`。**前端一律用 `nextOffset` 翻页**，
   禁止再 `offset + scanned` 或 `consumed + scanned` 自行累加。
4. `has_more` 仅表示「因返回条数上限（`MAX_LIST_ENTRIES=8000`）或扫描预算
   （`MAX_SCAN_PER_PAGE=16000`）停止、且目录尚有未读条目」；遍历到末尾必为 false。
5. 隐藏项与元数据失败项都消耗偏移（计入 `scanned`/`nextOffset`），但不阻塞翻页、不返回。
6. 前端必须有「不前进」保护：`hasMore && nextOffset <= offset` 即分页停滞
  （dirCache 错误码 `PAGING_STALLED`），停止翻页并如实报错，绝不重复请求同一页，
  也不静默当作完整。

**搜索完整性语义（`searchWorkspace` / `collectWorkspaceFiles`）**：结果区分
`complete / truncated / cancelled / failedDirs`。中间页 `hasMore=true` 是正常分页，
**不**置 `truncated`；只有结果数上限、目录数上限、扫描预算耗尽、分页停滞、目录读取失败、
用户取消且结果未完整等真实限制才认定不完整。`truncated`/`cancelled`/`failedDirs`
对外字段保持兼容，新增 `complete` 为合并后的完整性结论。文件夹对比两侧都按 `nextOffset`
翻页读完，停滞或未读全时 `complete=false`，未加载条目不得判断「不存在」。




## 文件操作与回收站：统一任务服务与缓存边界（2026-11-17）

- **统一入口** `src-tauri/src/fsops/`：复制/移动/删除/永久删除/回收站恢复/回收站永久删除/清空
  加批量重命名，八类任务共用 `JobSnapshot`（kind/status/progress/ok/failed/partial/skipped/cancelable/phase）。
  调度为固定 2 个 worker 的队列（`MAX_CONCURRENT_HEAVY`），排队上限 32；任务先 `pending`
  再 `running`，取消进入 `cancelling`。复制及需要复制的移动在 Windows 文件复制回调中检查取消，
  目录复制也在子项间检查。重命名与同卷原子移动在顶层条目之间停止，已提交的操作保留。
- **注册表**只保留 24 个**终态**任务；运行中/排队中任务永不淘汰（旧实现按插入数淘汰，
  长任务会被后续小任务挤出注册表，进度与取消随之丢失）。任务仅在进程内存在，重启后
  不恢复、不伪造运行中状态。
- **批量重命名**：保留旧 `fs_batch_rename`，新增 `fs_batch_rename_job_start`；整批冲突
  预检仍在执行前完成，条目间可取消，完整旧名/新名/失败原因通过 `fs_job_report` 按需读取。
- **回收站索引**（`src-tauri/src/recycle/`）只是缓存：浏览/搜索/统计只读 SQLite，真实状态
  以 Shell 为准；扫描一遍目录项 + 只读新增/变化 `$I` 头部，绝不读 `$R` 内容、不递归。
- **大回收站查询**（v70）：按删除时间分页时先走覆盖索引取当页主键，再回表读取详情。
  删除时间相同的条目按记录键和回收站根目录稳定排序。各卷统计一次分组聚合，再合并扫描状态。
- **还原后的残留元数据**（v71）：Windows Shell 还原成功后可能保留 `$I`，而 `$R` 已经移走。
  还原成功时将旧索引的元数据指纹写入本机缓存，同时移除索引记录。后续只跳过同卷、同键、
  同指纹且缺少 `$R` 的记录。元数据消失或变化后回收缓存标记，存在 `$R` 的条目仍正常索引。
  两项迁移均由 SQLite 启动时追加执行。v70 重建查询索引，v71 增加本机瞬态表，均不改写旧条目、
  IPC 或备份格式。标记生命周期限于本机数据库，备份不含其内容。旧版本无法使用标记，回退时应使用迁移前数据库副本。
- **缓存职责（不强行合并）**：文件工作区 `dirCache`（目录内容+签名，随窗口/会话失效）、
  回收站 `recycle_index`（持久化元数据索引）、资源管理（磁盘/应用占用快照）、
  全局搜索（结果与索引）。公共能力是错误分类、失效通知与扫描取消，而不是一张全盘大表。
- **文件拖出**：文件仍在工作台内部时由窗格协调器处理。按住左键越过 WebView2 边界时，协调器
  结束内部会话，调用 `fs_drag_out({ paths })`。它校验现有绝对路径及保护目录，复用暂存架的主线程
  Windows OLE 数据源及进程级单飞守卫，只提供复制效果。正在拖出的源窗格不接收自身的原生投递。
  IPC 为新增命令，已有拖放接口和 SQLite 数据保持兼容。
- **职责边界**：`resource_cleanup::user_junk` 只做「预览可清理空间 + 用户授权清理」，
  卷/SID 发现统一委托 `recycle::volume::bin_volumes`；不再维护第二套回收站浏览/恢复实现。

### 2026-11-17 首轮后端可靠性与逐项报告补充（后续能力见第二轮）

- `pending → running` 与取消使用同一快照锁裁决，已取消任务不再被 worker 重新启动。
  排队中的复制/移动也返回 `cancelable=true`；执行开始后按原能力变为 false。
- 回收站同步的准入/取消/收尾使用同一状态锁，强制刷新也不能并发启动第二轮；节流仍以
  上轮结束时间为基准。恢复目标沿用文件工作区的绝对路径、词法边界及真实路径保护检查。
- `recycle_empty` 的 `volumes=null` 保留全部卷语义；`volumes=[]` 返回 validation，
  禁止将“未选择”扩大成永久清空全部卷。
- Windows 原生清空在同一可执行文件的单卷子进程运行。父进程先把子进程加入退出即回收的
  Windows Job，再允许调用 Shell。子进程只处理已选卷当前用户目录中的配对条目，绑定到回收站
  Shell 命名空间后每批最多 1,000 项，经 `IFileOperation::DeleteItems` 永久删除。至少两批时最多使用
  两个独立 STA 线程，各处理不重叠的条目；一个批次时串行执行。
  子进程每完成一批发送一次心跳。显式取消或连续 15 分钟无批次进展时结束子进程并保留索引，
  后续同步读取实际变化。取消无法回滚已经删除的项目。
- Shell 分批删除可能留下无载荷元数据。确认已选卷没有配对条目后，将孤立元数据按现有指纹表记录，
  并与清理该卷索引、刷新卷状态一起提交。同卷重现载荷或指纹变化时正常同步。对账与同步写入串行，
  其他卷不参与对账。原先只有 `$R`、没有 `$I` 的孤立载荷保留为异常诊断，Windows 不将其计为可恢复条目。
  没有数据库迁移，现有 IPC 兼容。
- 新增只读 IPC `fs_job_report({ jobId }) → FsOpReport | null`，前端桥接 `fsJobReport`。
  复制/移动在结束前保存原始逐项报告，包含 `operationId/attempted/ok/failed/skipped/partial/entries`，
  `entries` 保留源路径、目标路径、状态、原因与阶段；预检整批失败也返回逐项失败报告。
  未产生报告（排队中、排队取消或其他任务类型）返回 null；任务不存在/已淘汰返回 NotFound。
  报告按需读取，不进入进度广播或诊断日志；单批上限 500，随进程内任务历史淘汰，重启不恢复。
  旧命令及事件结构保持兼容，Breaking Change: No，无迁移。
- 此接口使前端可以转用复制/移动任务，同时保留“只清除成功源项”的既有语义；本轮只增加
  后端与桥接契约，页面接线仍待前端任务完成。批量重命名仍使用原有有界 IPC。

### 2026-11-17 第二轮功能补齐

- `copy_paths_with_progress` / `move_paths_with_progress` / `batch_rename_with_progress` 共用原有
  校验、父目录去重与冲突逻辑，在顶层条目间检查取消并回调真实逐项结果。任务事件节流到
  100ms，完整报告单独保留；取消后的报告只包含实际处理项，未执行项不能被当成成功。
- 目录复制遇到枚举/类型读取失败或重解析点会明确失败并保留源，防止不完整复制后移动继续
  删除源；递归预算耗尽返回错误，不因下一条目录重用零预算而下溢 panic。
- 回收站目录枚举阶段现在可取消并报告进度；任何枚举/元数据读取失败均终止本轮差集删除，
  保留旧索引。取消产生 partial，非离线 IO 错误标 error，不伪装为空或离线成功。
- 多选粘贴计划去重但保留部分失效 ID，由现有执行器记录 skipped；全部失效则拒绝开始。
  `PasteJob.skipped` 从逐项持久化状态读回，无新计数列；保持跨重启的事实口径。
- 新增 `workspace_project_progress`，分别统计事项状态和关联任务完成度；事项分母不含
  archived，空分母返回 null，不混合两种百分比，不把 Agent 完成视为任务完成。
- 新增 `commands/workspace_resources.rs` 与 v69 `workspace_resource_links`：五类项目共用
  笔记/Agent 会话/外部产物弱关联。项目端外键级联，资源端不建多态外键，目标失效仍保留
  关联用于定位/修复；不复制内容、不移动/删除外部文件。产物存在性检查在 SQLite 锁外执行。
  列表默认 50/上限 200，项目最多 2000 关联，支持 kind 筛选、offset、total、hasMore。
  新建笔记/会话关联要求目标存在；旧失效关联可编辑/解除；归档项目对此能力只读。
  新命令 `workspace_resource_save/list/remove`，同项目/类型/目标保存幂等，移除必须匹配 projectId。
- v69 只追加新表和索引，旧项目/关联不改写。完整与快速备份都全量包含关联元数据，恢复
  顺序 451（晚于 workspace_projects）；旧备份缺表时恢复为空。schema 前进到 69，旧版本
  不保证能读取新库/新备份；回退应使用升级前备份。IPC 为加法，Breaking Change: No。
- 前端仅同步 bridge 契约和任务 kind 的一处展示映射；页面接线另交前端任务书，不据此
  提升整体验收状态。记录形成时，单文件/目录内部取消尚未实现。

### 2026-11-18 文件传输取消与目标提交

- 文件先复制到目标目录内独立创建的临时目录。Windows 使用 `CopyFileExW` 的回调检查取消，
  并在提交前复核取消状态。取消或提交失败只清理本次临时内容，原目标保留。
- 跳过和改名策略使用 Windows 不覆盖的原子改名。若目标在预检后被创建，本项报告冲突或提交失败，
  并发创建的数据保留。目录目标仅在明确选覆盖时允许合并，合并不进入目标重解析点。
- 跨卷移动或目录合并先完成复制，再进入删源阶段。复制阶段取消保留源；已经落地的目录内容
  保留并报部分完成。取消是协作式的，系统调用阻塞期间仍可能等待。当前进度按条目统计，
  文件任务仅在本进程内保留。

### 2026-11-20 回收站统一入口、墓碑对账与 Shell 生命周期（P1-A/B/C/D）

- **统一清空入口**：`resource_cleanup::user_junk` 不再调用 `SHEmptyRecycleBinW`。回收站类别
  一律提交 `fsops::start_empty`（全卷），等待任务终态后再生成类别结果；超时返回
  `partial/EMPTY_TIMEOUT` 并注明任务仍在后台，绝不伪装完成。其他清理类别（临时文件、崩溃
  转储）的根目录白名单、身份/大小/年龄复核保持不变。
- **同一统计口径与新鲜度**：资源面板回收站预览优先读 `RecycleService::stats()`（索引已建立、
  状态 `ready|partial`、10 分钟内同步）；否则回退有界文件系统遍历。预览类别新增
  `source`（index/filesystem/live）与 `dataAsOfMs`，界面可区分「缓存值」与「实时值」。
  索引读取失败只降级，不阻断预览。
- **逐项反馈与占用声明**：`recycle_restore/purge` 的 ID 解析返回可执行项与**全部**不可执行项
  （`INVALID_ID/NOT_FOUND/AMBIGUOUS/DUPLICATE`）；任务总数始终等于请求条数，个别无效 ID
  不会悄悄缩小范围。进程内 `RecycleClaims` 以 `(bin_root, record_key)` 和卷名为键，恢复、
  永久删除、清空互斥；冲突条目/卷逐项返回 `RECYCLE_ENTRY_BUSY` / `RECYCLE_VOLUME_BUSY`。
- **墓碑对账**：系统操作成功后统一调用 `index::mark_removed`，把 `(bin_root, record_key)` 的
  `$I` 指纹写入原 `recycle_restored_metadata` 表（现作为恢复/删除共用墓碑）并移除索引行。
  扫描写入前按指纹比对墓碑：旧快照无法复活已完成的真实操作；键被系统复用时指纹变化使墓碑
  失效。清空在 `reconcile_empty` 中先为全部索引行写墓碑，再清空索引并刷新卷状态。
- **系统结果与缓存结果分开记录**：索引写入失败不再被忽略——该条记为 `partial` +
  `INDEX_UPDATE_FAILED`、任务计 `indexPending`，并把卷标记为 `stale`（统计呈现为 partial）。
  下一次同步检测到 `stale` 绕过 8 秒节流，按真实 `$I/$R` 重建；进程异常退出后的缓存失效
  同样由这一机制恢复。不引入分布式锁或消息队列，仍使用固定 worker 池与有界队列。
- **Shell 生命周期（ops.rs）**：COM 按线程初始化——首个成功的 `CoInitializeEx(STA)`
  （含 `S_FALSE`）登记 thread_local 守卫，线程退出时恰好 `CoUninitialize` 一次；
  `RPC_E_CHANGED_MODE`/初始化失败对整批返回 `RECYCLE_COM_UNAVAILABLE`，不在 MTA 线程继续
  使用 STA Shell 接口。PIDL 由 `CoTaskMemFree` 恰好释放一次；`IShellItem` 自持副本。
- **项目定位与逐项结果**：优先用 `IShellFolder::ParseDisplayName($R 路径)` 定位回收站项目，
  失败时枚举一次回收站命名空间，以 `SIGDN_DESKTOPABSOLUTEPARSING` 建立 `$R` 路径映射
  （仅本次批量调用内有效）。每项都挂 `IFileOperationProgressSink`：成功必须同时满足
  「`PostMoveItem`/`PostDeleteItem` HRESULT 成功」与「文件系统复核成立」（恢复看目标出现，
  永久删除看 `$R` 消失），否则失败（`RECYCLE_VERIFY_FAILED`）。`GetAnyOperationsAborted`
  对恢复、逐项永久删除、批量清空都生效；无系统结果的条目按中止返回 `RECYCLE_CANCELLED`。
  清空仍用 `DeleteItems(IShellItemArray)` 批量入队（PIDL 批次内释放），由共享 sink 按
  系统回调的项目身份回填逐项 HRESULT，不按名称猜测归属；任一批次有失败项即返回 Err。
- **普通删除批量化（P1-D）**：`file_workspace::delete_paths` 对同一批的非永久删除路径构造
  双 NUL 结尾的多路径 `pFrom`，一次 `SHFileOperationW` 完成整批（原实现逐文件一次）；
  逐项结果以「原路径已不存在」复核，Shell 返回码映射到稳定错误码。卷根/UNC 根保护、
  重解析点只删链接不跟随、受保护目录拒绝、缺失路径逐项失败、批次间取消语义均保持不变。


## 安全保险箱（Secure Vault，P1 本地实现，2026-11-18）

- **定位**：保存不常用但不能忘的敏感凭据（账号密码、API Key、软件许可证、恢复码、设备凭据、
  私密备忘）。与知识库/任务/生活记录的职责边界见
  [docs/features/secure-vault/README.md](features/secure-vault/README.md) §1。
- **独立库**：数据存 `<数据目录>/secure-vault.db`，**不进** `task-dock.db`。原因：主库所有表
  强制登记 `BACKUP_TABLES`（[备份覆盖测试](../src-tauri/src/commands/backup/tests/part_04.rs) 的 `backup_registry_covers_every_schema_table`
  会 panic），主库设置进备份，无令牌 CLI 等同 UI 权限，全局搜索直接持主库读连接。库分离是
  物理隔离，不依赖调用方自律。
- **加密**：AES-256-GCM；主密码经 Argon2id（64 MiB / t=3 / p=1）派生 KEK，解封装 32B 随机 DEK；
  每条记录的 `meta` / `secret` 两个载荷各用 `HKDF(DEK, info=record/{id}/{purpose}/v{dek_ver})`
  派生的独立子密钥，AAD 绑定 `id + purpose + 版本`。改主密码只重封装 DEK，不重加密记录。
  恢复密钥为 20B CSPRNG（32 字符 Base32），HKDF 派生 KEK 解同一 DEK。
- **明文边界**：库内只留 `id/rev/dek_ver/alg_ver/data_ver/tombstone` 与非敏感元数据；标题、
  账号、URL、标签、分类、自定义字段名全部在密文内。搜索只在解锁态内存中进行，不建 FTS、
  不落查询缓存。
- **锁定**：后端单一 2s ticker 驱动。默认闲置 5 分钟、后台 60 秒宽限；系统锁屏通过
  `WTSQuerySessionInformationW` 轮询检测，休眠通过墙钟跳变（>10s）检测，窗口失焦/最小化/关闭
  立即锁定；前端定时器不作为安全机制。**未接** WTS 事件回调与 `WM_POWERBROADCAST`，最坏有
  约 2 秒检测窗口。
- **外部入口**：MCP 能力位、MCP 工具、CLI 子命令、本地 REST 端点、全局搜索**均不含保险箱**；
  38 个保险箱命令依赖仅桌面端 `manage` 的 `State<VaultState>`，因此在这些入口里结构性不可达。
  未来若开放，只能走"用户当场授权 + 指定记录 + 短时租约 + 可审计"，见 threat-model T-09/T-10。
- **备份**：独立 `.tdvault` 容器（头部明文 + 载荷密文），每次导出随机 `file_key`，由独立备份口令
  封装；P1 **只支持空库导入为新保险箱**，不覆盖/合并已有库，也不写 `.pre-restore`。
  **不得写入 `<数据目录>/backups/`**（`list_backups`/`prune_backups` 会枚举该目录并按保留天数
  删除所有文件）。
- **兼容性**：P1 已落 38 个 IPC 命令与工作台 UI；主库 schema **零变更**；依赖新增
  `argon2/aes-gcm/hkdf/hmac/base32/unicode-normalization/zeroize/parking_lot`；
  `featureCatalog.ts` 已登记第 62 项（`security.secure-vault`，`partial` / `unverified`）。
  IPC 为加法，Breaking Change: No。
- **文档入口**：[docs/features/secure-vault/](features/secure-vault/README.md)，含需求矩阵、
  现状分析（F-01..F-08）、威胁模型（T-01..T-15 / R-01..R-22）、安全架构、数据模型、
  方法级接口、桌面与移动端交互、备份恢复、多设备同步架构、测试验收与路线图。

## 前端按需加载与功能生命周期（2026-11-18）

完整规范见 [ON_DEMAND_LOADING.md](ON_DEMAND_LOADING.md)；这里是架构定位与不可破坏的边界。

**四个概念必须分开**：导航项隐藏（配置）≠ 页面代码未加载（bundler/动态 import）≠ 业务数据未加载
（面板请求）≠ 后台服务未启动（Rust/控制器）。隐藏入口只影响渲染，不停止常驻服务。

**代码落点**

| 文件 | 职责 |
| --- | --- |
| `src/lib/navigationRegistry.ts` | 导航元数据（ID/图标/顺序/默认显隐）；**只依赖图标与类型**，不 import 页面 |
| `src/lib/featureRuntime.ts` | 功能生命周期：`register/load/retry/activate/deactivate/suspend/dispose/preload`、去重、指标、事件环 |
| `src/lib/featureRegistry.ts` | 每个页面的**唯一**代码入口（动态 import）与策略（tier/instance/preload） |
| `src/components/feature/FeatureView.tsx` | 加载占位、失败重试、`keep`/`release` 实例策略、活跃态上报 |
| `src/components/diagnostics/FeatureLoadSection.tsx` | 诊断中心「按需加载」分区（内存快照，不写库） |

**生命周期**：`registered → loading → loaded → active ⇄ inactive/suspended → disposing → disposed`；
加载失败进入 `failed`，`retryFeature` 才会重新 import（`React.lazy` 的失败 Promise 不可重试，
因此页面加载不使用 `lazy`）。

**边界**

- 页面组件卸载 ≠ 功能服务销毁：任务/Agent/剪贴板采集/微件桌面桥等由外壳与设置开关管理。
- 页面在隐藏时必须停止自己的轮询/订阅（`useFullViewVisible` / `useWorkbenchPageActive`）。
- 预加载只取代码，不初始化连接/Worker/设备会话；有加载在飞时让路。
- 新增页面漏登记 `featureRegistry` 会被 `featureRegistry.test.ts` 拦下。
