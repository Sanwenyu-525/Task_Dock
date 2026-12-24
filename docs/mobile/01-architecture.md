# 手机端架构（Android 独立模式 + 局域网配对）

> 适用范围：`apps/mobile` 当前实现。配对与连通性探测自 2026-11-08 接入；
> 任务、收集箱与笔记同步（pull/push）自 2026-11-09 接入（见 [07-sync.md](07-sync.md)）。
> 后台同步、字段级合并与日志清理仍未实现，相关描述不当作能力承诺。
> 更新（2026-12-19）：`sync_changes` 已有 90 天保留期整理（折叠中间历史，见
> [07-sync.md](07-sync.md) §3.5）；冲突页已支持任务/笔记/收集箱**手动按字段合并**
> （见 07 §4.4）；「后台仅拉取」已按官方 expo-background-task/WorkManager 路径落地代码层
> （默认关闭、只 pull、真机未验证，见 07 §4.6 与 11 §6）；**自动字段级合并 / 自动冲突消解**已落地
> 代码层（限任务 / 笔记：跨端改不同字段或收敛则桌面端自动合并并 ack；同字段异值、删除、收集箱、
> 生活实体与缺基线仍走冲突流程，见 07 §3.4/§4.3，真机未验证）。后台 push/常驻与收集箱 / 生活实体
> 自动合并仍未实现。

## 1. 定位与边界

手机端业务数据全落在本机 SQLite；网络能力只包括**用户显式发起的局域网配对、心跳与同步**：

- 桌面端保持默认关闭，只有用户开启「允许手机连接」后才监听局域网端口；
- 手机端只在用户点「配对 / 测试连接 / 立即同步」时发请求，不做后台轮询、不自动同步；
- 配对本身不传输业务数据；同步是独立动作，配对成功也不代表已同步。

不可突破的边界：

1. 桌面端 `http_ingest` 只监听 `127.0.0.1`，**不得**直接当作手机接入点，也不得为此改动监听地址；
   手机接入是独立的 `mobile_sync` 监听与端点。
2. 手机端不持有桌面端「权威源」的身份。将来跨设备合并以桌面端规则为准，手机端只做本地副本。
3. 工具链、依赖不擅自新增；2026-11-12 起新增本地 Expo 原生模块
   `modules/secure-http/`（Kotlin HttpsURLConnection + SPKI 指纹固定），作为同步/
   配对/文件互传的唯一安全传输通道；`withCleartextTraffic` 明文放行插件已移除，
   Android 9+ 默认禁明文 = fail-closed。
4. 令牌只允许进 SecureStore；配对码、令牌、证书与私钥不得写日志或 kv 明文
   （TLS SPKI 指纹为公开值，允许进日志与状态接口）。

传输为 **TLS-only（协议 v2）**：二维码携带 SPKI SHA-256 指纹，手机端从首个字节起
固定桌面端身份；威胁模型与实现细节见 [06-pairing.md](06-pairing.md) §5.1
（2026-11-08～11 的明文 HTTP 偏差已消除，历史记录保留在该篇变更记录）。

## 2. 分层与依赖方向

| 目录 | 职责 | 允许依赖 | 禁止 |
|---|---|---|---|
| `src/domain/` | 纯函数：类型、筛选/排序/时间格式化、重复规则、搜索匹配 | 仅标准库 | 任何 `react` / `react-native` / `expo-*` / SQLite |
| `src/db/` | 唯一 SQL 所在层：连接、迁移、各表读写、事务 | `domain`、`lib` | UI 组件、平台通知 API |
| `src/notifications/` | 通道、权限、排期、对账、通知动作 | `db`、`expo-notifications` | 直接渲染 UI |
| `src/lib/` | insets、错误类型、ID、同步协议与客户端骨架 | 标准库 | 业务 SQL |
| `src/theme/` | Token、主题上下文、动效、阴影 | 仅 RN 原语 | `db`、业务状态 |
| `src/components/` | 展示组件 | `theme`、`domain` 类型 | 直接 SQL、直接改库 |
| `src/screens/` | 页面组合与交互编排 | 上述全部（**不写 SQL**） | `expo-sqlite` 直接调用 |

依赖方向单向：`screens → components → theme`，`screens → db/notifications → domain`。
`domain` 不得反向依赖任何层——这是将来整体迁入 `shared/` 的前提。

`App.tsx` 只做启动编排与页面切换，不含业务查询。

## 3. 模块地图

```
App.tsx                 启动编排：通知 handler → 开库 → 动作按钮 → 对账 → 主题 → 挂载
src/
  domain/
    types.ts            Task / Capture / 筛选与补丁入参
    taskQuery.ts        过滤、排序、搜索匹配、日期边界
    recurrence.ts       重复规则解析、下一次发生、描述文案、预设
  db/
    schema.ts           MIGRATIONS（append-only）+ 版本号
    database.ts         单例句柄、迁移事务、版本回退拒绝
    tasks.ts            列表/新建/切换完成/软删除/outbox 计数
    taskUpdate.ts       三态补丁（独立文件，对外仍从 tasks.ts 导出）
    taskRows.ts         行映射、列名、校验（两处共用）
    captures.ts         收集箱：幂等新增、删除、转任务
    notes.ts            笔记 CRUD（三态补丁、outbox）
    sync.ts             pull 应用、outbox 合并、push 结算与冲突存储
    reminderSchedule.ts 排期记录表读写
    kv.ts               设置键值（含连接元数据 `sync.connection.v1`）
    syncConnection.ts   令牌 → SecureStore；连接元数据 → kv；解除配对
    diagnostics.ts      PRAGMA quick_check 等只读自检
  notifications/
    reminders.ts        通道、权限、category/action、单条排期、取消
    reminderEngine.ts   全局对账、整体重建、64 条上限
    actions.ts          通知按钮响应、去重、收起通知
  lib/
    insets.ts           安全区（原生 WindowInsets 优先 + 纯 JS 兜底，见 §7）
    sync/protocol.ts    补丁载荷、冲突分类、响应解析（纯函数）
    sync/client.ts      同步客户端（超时/退避/加密信封）
    sync/crypto.ts      KDF 与 XSalsa20-Poly1305 信封
    sync/engine.ts      pull → push → 再 pull 的单飞编排
    sync/pairing.ts     二维码 URI（v2，含 TLS 指纹）解析、地址归一化、配对码清洗（纯函数）
    sync/pairClient.ts  `/v1/pair` 与 `/v1/ping` 客户端（超时、稳定错误码）
    sync/secureFetch.ts 安全通道 FetchLike 包装（SPKI 指纹固定；原生实现可注入）
    sync/pendingPairing.ts 深链配对载荷的内存队列 + 订阅
  screens/
    TasksScreen.tsx     任务列表、筛选、搜索、分组、编辑器入口
    InboxScreen.tsx     收集箱、转任务
    SettingsScreen.tsx  主题、权限、本地数据、配对入口
    PairingScreen.tsx   应用内扫码/手动输码 → 确认 → 配对 → 保存令牌
    SyncScreen.tsx      已配对连接、连通性测试、立即同步、解除本机配对
    ConflictScreen.tsx  同步冲突逐条处理（采用桌面端 / 保留本机）
    taskGroups.ts       列表分组（纯展示切分）
  components/           见 03-ui-spec.md §4
  theme/                tokens / ThemeProvider / MotionProvider / shadows
modules/secure-http/        本地 Expo 原生模块：HTTPS + SPKI 指纹固定（Android Kotlin）
```

## 4. 启动序列

`App.tsx` 的启动是**串行且失败可见**的：

0. 原生启动图（`expo-splash-screen`）：模块加载时 `preventAutoHideAsync()` 保持原生图；
   原生图与 JS 启动层使用同一张「清单骨架」，见 `03-ui-spec.md` §7.1。
1. `installNotificationHandler()` —— 前台展示策略，必须在任何通知到达前注册。
2. `openDatabase()` —— 打开 → `PRAGMA journal_mode=WAL` / `foreign_keys=ON` → 迁移。
3. 迁移失败不降级、不吞异常：进入错误页，写明原因，提示重启与检查存储；渲染错误页前
   必须 `SplashScreen.hide()`，否则原生图会一直盖住错误信息。
4. 通知对账（异步、失败不阻塞启动）：
   `ensureReminderCategory()` → 读 `kv.reminder_actions_version` →
   版本一致走 `rescheduleAllReminders()`，不一致走 `rebuildAllReminders()` 并写回版本。
5. 读 `kv.theme_mode` → 挂载 `ThemeProvider` / `MotionProvider` / `Shell`。
6. 启动层退场：`Shell` 先在启动层下方挂载（不露脸），动画播完且距 JS 首帧 ≥640ms 后，
   启动层下沉淡出 180ms 再卸载；减少动态效果时跳过动画，就绪即卸载。
   `MotionProvider` 因此提到启动层外层，冷启动与主界面共用同一条「减少动态」偏好。

为什么对账放在开库之后、主题之前：提醒是增强能力，不能因为通知权限或系统 API 失败让应用打不开；
但它依赖数据库，所以不能早于第 2 步。

数据库版本高于当前应用（用户装回旧版）时**拒绝打开**并报错，不允许继续按旧 schema 写新库。

## 5. 状态刷新模型

没有全局 store，也没有订阅式缓存。刷新靠一个自增的 `version` 计数，
由 `src/app/useDataVersion.ts` 统一持有与推进：

| 触发 | 行为 |
|---|---|
| 任意业务写入事务提交成功（`db/localWrite.ts`） | `notifyLocalChange()` → `version + 1`（本机其它页面立即看到新数据） |
| 同步完成且 `applied/deleted/deferred/conflicts > 0` | `version + 1`（纯拉取无变化不刷新） |
| 处理完通知动作 | `subscribeReminderActions` 回调里 `version + 1` |
| `AppState` 变为 `active`、切换 Tab、推送页返回 | `version + 1`（后台期间可能已被通知动作改库） |

约定：页面只通过 `listTasks()` / `listCaptures()` 这类函数读库；需要感知变化的页面
接收 `version` 并在依赖里重查，不需要的页面（工具、工作区）不接收，避免无意义查询。
重查一律**静默**：只有首次加载显示整页 loading，后续刷新不卸载 `ScrollView`，
因此输入框内容、搜索条件与列表滚动位置都会保留。

### 5.1 推送页栈（2026-11-08 起）

不引导航库。`Shell` 持有 `Route[]`（`src/lib/nav.ts` 定义 `RouteKey`/`Route`/`Nav` 契约）：
`push` 入栈、`back` 弹栈；栈非空时全屏渲染栈顶页并隐藏 TabBar，硬件返回 = 弹栈
（`BackHandler` 按「后注册先调用」工作，编辑页利用这一点先保存再关，避免绕过保存）。
推送页没有页面缓存：返回后由 `version + 1` 驱动列表重查。

### 5.2 写入通知边界（2026-11-23）

- 全部业务写入（任务 / 笔记 / 收集箱 / 生活记录 / 票据关联）经
  `withLocalWrite(db, body, { changed })` 包裹：事务提交成功后才发一次信号；
- 空补丁、幂等命中（`client_id` 已存在）、目标行不存在时 `changed` 为 false，不触发同步；
- 同一事务内的多条写入合并为一次事件（例如收集箱转任务同时建任务、改附件归属、删条目）；
- 信号只表示「本机数据变了」，不携带业务内容；数据层不依赖同步实现，
  避免 `db → lib → db` 循环依赖。

## 6. 提醒子系统

### 6.1 排期

- 数据来源：`tasks.remind_at` 在未来的未完成、未删除任务，按 `remind_at` 升序取前
  `MAX_SCHEDULED_REMINDERS = 64` 条。
- 通知 identifier 只由任务派生：`remind-<taskId>`。因此**同一任务同一时刻只有一条通知**，
  改提醒时间必须走「更新记录 + 重排」，不能只新增。
- 触发时间用 `SchedulableTriggerInputTypes.DATE`（默认精度，不申请精确闹钟权限）。

### 6.2 对账（`rescheduleAllReminders`）

单飞：并发调用复用同一轮 Promise（`inFlight`），避免前台恢复时重复调用系统通知 API。

一轮对账做三件事：

1. 清理不再需要的记录：任务已删除/已完成/提醒已改时刻 → 删 `reminder_schedule` 行；
   只有当任务**整体**不在本次排期集合内时才 `cancelReminder`（否则会把随后要用的同名新通知取消）。
2. 与系统实际状态核对：`getAllScheduledNotificationsAsync()` 里找不到 `remind-<taskId>`
   的，即使本地有记录也重排一次。典型场景：应用更新、系统清理、换机恢复。
3. 排新条目：写 `reminder_schedule(task_id, occurrence_at, notification_id, scheduled_at)`。

返回值 `{ scheduled, skipped }`：`skipped` 包含「已在排期」「超出 64 条上限」「系统未授权」
「时间已过去」四类，**不是错误计数**，不要当作失败上报。

读取系统通知失败时退回「只信本地记录」（`systemIds = null`），避免对账本身把提醒全清掉。

### 6.3 通知动作

提醒通知带两个 category：`task-reminder-actions`（完成 + 10 分钟后）与
`task-reminder-basic`（仅完成）。排期时按 `kv.reminder_snooze_enabled`（缺省开）
选择类别；开关只影响**之后排期**的通知，已排下通知的按钮不会变。

```
点击动作 → handleNotificationResponse
  ├─ 去重：identifier|actionIdentifier|date 已处理过则直接返回
  ├─ complete：toggleTask(id)
  │    ├─ advanced（重复任务推进）→ rescheduleAllReminders()
  │    └─ 否则 cancelReminder(id)
  ├─ snooze：updateTask(id, { remindAt: now + 10min }) → rescheduleAllReminders()
  └─ finally：kv.reminder_dismiss_on_complete ≠ "0" 时 dismissNotificationAsync(id)
```

- 动作走的路径与界面完全一致（`toggleTask` / `updateTask`），不另写 SQL。
- 从冷启动进入：`getLastNotificationResponse()` 只在 10 分钟窗口内处理，防止旧响应反复触发。
- 通知被点击后必须主动收起：真机实测过不收起会一直留在通知栏（见验收报告 §10）。
  「通知与后台」页可关闭收起行为（关闭后完成的任务通知留在通知栏，便于回看）。

### 6.4 动作能力版本

动作按钮是**排期时**写进通知的，老通知不会自动长出按钮。`kv.reminder_actions_version`
记录能力版本；与代码常量不一致时启动走一次 `rebuildAllReminders()`（取消全部 + 清空记录 +
重排），一致时只做幂等对账。这样升级只付一次全量重排的代价。

## 7. 主题、动效与安全区

- 主题三态（跟随系统 / 浅色 / 深色），偏好存 `kv.theme_mode`；`ThemeProvider` 只暴露
  `tokens` / `scheme` / `mode` / `setMode`，组件不自行判断明暗。
- 动效由 `MotionProvider` 统一处理 `AccessibilityInfo.isReduceMotionEnabled`：
  开启「减少动态效果」时位移/弹簧动画退化为直接呈现。
- 安全区用 `src/lib/insets.ts`，**不引入** `react-native-safe-area-context`：
  仓库路径过长会让该库 codegen 的对象名超过 260 字符而构建失败（见 05-build.md §6）。
  Android 15+ 强制 edge-to-edge 后 `Dimensions` 的 screen 与 window 恒相等，纯 JS 算不出底部
  手势条高度；旧实现固定兜底 24dp，在系统上报底部 inset 为 0 的机型（如 vivo 手势导航）上会
  多出一截留白。现在优先由本地模块 `modules/window-insets` 读取当前 Activity 的真实
  WindowInsets（systemBars + displayCutout，单位 dp），原生不可用时才退回旧的 JS 兜底；
  解析逻辑在 `src/lib/insetsResolve.ts` 并有单测。改动这里要同时验证顶部刘海、底部手势条
  与键盘弹起三种情况。贴底导航、底部弹层、贴底 Toast、底部操作条与全屏预览的底边统一用
  `useWindowInsets().bottom` 叠加设计内边距，不写死安全区占位高度，也不在安全区之外再叠加
  固定「最小安全区」兜底（如 `Math.max(inset, 12) + 12`）；纯底栏只在无安全区时保留设计最小呼吸值。

## 8. 同步（v1 任务已接入）

- `src/lib/sync/protocol.ts` 是纯函数：`buildPatchPayload`（丢弃 `undefined`、保留 `null`）、
  `classifyConflict`、`parsePullResult` / `parsePushResult`。可单测，不触网。
- `src/lib/sync/client.ts` 接受注入的 `FetchLike`，具备 5s 超时与 1/2/4/8/16/32s 退避；
  传入 `syncKey` 时请求/响应走 `{v,n,d}` 加密信封（[07-sync.md](07-sync.md) §2）。
- `src/lib/sync/engine.ts` 是唯一调用方：拉取 → 按记录合并 outbox 推送 → 再拉取回填
  `server_rev`；单飞，不并发；手动「立即同步」与仅前台的自动同步共用它。
- `src/db/sync.ts` 负责落库：pull 跳过本地未发送记录；push ack 清理本批 outbox；
  冲突写入 `sync_conflicts`，由冲突页选择「采用桌面端 / 保留本机」。
- 独立模式下 `outbox` 只累积不消费；接入同步后消费 `task` / `note` / `capture` 三种实体。
- 已满足接入前提：设备配对与令牌存储、`base_rev` 冲突判定、墓碑推进、可取消且有上限的重试。

### 8.1 配对与连接（2026-11-08 已实现）

- **屏幕**：`PairingScreen` 状态机 `scan → confirm → pairing → success`；`SyncScreen` 展示
  已配对连接、连通性测试、立即同步与解除本机配对。配对页不读写业务表；同步页通过
  `sync/engine.ts` 读写任务表与 outbox（不属于配对职责）。
- **纯函数**：`sync/pairing.ts` 严格解析 `taskdock://pair?v=2...`（host/port/code/v 校验），
  归一化手动地址（不接受 https/路径），清洗 6 位码；`sync/pairClient.ts` 带 5s/8s 超时与
  稳定错误码（`invalid_code` / `pairing_closed` / `too_many_attempts` / `unauthorized`）。
- **凭据**：令牌只进 `expo-secure-store`（键 `taskdock.sync.token.v1`）；连接元数据进
  `kv['sync.connection.v1']`。`clearConnection()` 同时删两处，失败可见。
- **深链**：系统相机扫描 `taskdock://pair?...` 经 `Linking` 唤起；载荷先进
  `sync/pendingPairing.ts` 的内存队列，配对页挂载时取走或在运行中订阅更新，不写日志。
- **信任锚**：扫码路径从首字节起固定二维码里的 SPKI 指纹；手动输码只能首用信任（TOFU），
  配对成功页会展示已钉住的指纹并提示与桌面端带外核对（详见 [06-pairing.md](06-pairing.md) §5.1）。
- **网络时机**：配对/测试连接只在用户显式操作时请求；同步方向见 §8.4。

### 8.2 前台自动同步的生命周期（2026-11-23）

- 触发链：业务写入提交 → `notifyLocalChange` → `requestAutoSync` → 8s 防抖 →
  `runAutoSync` → 判定链（开关 / 配对 / 令牌 / 计费网络 / 单飞 / 退避 / 5 分钟最小间隔）；
- **后台不发任何自动请求**：`setAutoSyncForeground(false)` 同时取消防抖与重试计时；
  `requestAutoSync` / `runAutoSync` 在入口复查前台，执行前再复查一次开关与前台；
- 后台期间的本地写入不丢：outbox 本身就是持久化待同步状态，回到前台
  （`resumeAfterForeground`）按实际 `countPendingSyncOps()` 补一次，不受 5 分钟间隔限制；
- 冷启动在 Shell 挂载后显式触发一次 `requestAutoSync("startup")`；
- 失败退避 30/60/120/300s 持久化在 `kv`，只有前台才排重试计时；关闭开关会取消所有待执行调度。

### 8.3 SecureHttp 请求生命周期（2026-11-23）

`src/lib/sync/secureFetch.ts` 与 `modules/secure-http/.../SecureHttpModule.kt` 的契约：

- **请求 ID 全局唯一**：计数器在模块级共享（同步 / 文件 / 配对三个客户端不能各自从 1 开始），
  到 Kotlin Int 上限前回绕；原生层对仍被占用的 ID 返回 `E_DUPLICATE_REQUEST`，绝不覆盖；
- **先登记后提交**：`InFlightRegistry` 在提交线程池前登记 slot；取消只标记所属 slot 并
  `Future.cancel(true)` + `disconnect()`，登记由任务 `finally` 统一清理（快速完成/失败/取消同路径）；
- **有界线程池**：6 个核心/最大线程 + 32 长度队列，空闲 30s 回收；队列也满时返回 `E_BUSY`，
  不无限创建线程，也不影响其它在途请求；
- JS 侧在注册 abort 监听与真正调用原生之间不再有 `await`，因此取消一定晚于原生登记，
  不需要「提前取消」的墓碑集合。

### 8.4 附件传输协调器（2026-11-23）

`src/lib/sync/attachmentTransfer.ts` 是采集附件上传的唯一入口：

- 自动同步收尾、同步页手动发送、采集页「保存并发送」共用同一个进程内协调器；
  同一附件同时只允许一个上传任务，后来者计入 `skipped`，不重复创建远程文件；
- 数据库层再兜底：只有 `pending/failed` 能进入 `uploading`，只有 `uploading` 能结算为
  `sent/failed`；`sent` 永远不会被打回，迟到的失败结算也不生效；
- 远端幂等：`create` 成功立刻把 `remote_file_id` 落库；重试先 `list()` 对账，
  已 `ready` 直接结算，仍 `pending` 先删除半成品再重建；
- 本地状态写入失败时删除本轮远端文件，避免用户重试产生重复副本；
- 进程中断留下的 `uploading` 在启动时由 `resetInterruptedUploads()` 复位为可重试失败；
- 单批上限仍为 5，加密、SHA-256 与分块协议未变（见 [08-file-transfer.md](08-file-transfer.md)）。

## 9. 生命周期与资源

- 全局只有一个数据库句柄，`closeDatabase()` 仅测试/退出用。
- 所有监听在 `useEffect` 清理函数里 `remove()`；通知响应订阅返回取消函数。
- 排期与对账单飞、有上限（64 条）、失败可重试且不写半成品记录。
- 不做常驻轮询、不注册后台任务、不留永不停止的定时器。
- `App.tsx` 只保留组合职责：启动状态、Tab/推送栈、把 `version` 分发给页面；
  数据失效（`useDataVersion`）、自动同步调度（`autoSync`）、附件协调
  （`attachmentTransfer`）各自独立模块，避免单文件继续膨胀。
- 顶层 `ErrorBoundary` 包住 `MotionProvider`：渲染期异常落到可读错误页（可重试），
  不会白屏；只记录异常名与组件栈首行，不写业务数据。

## 10. 明确未实现

字段级自动合并、后台同步（A3 设计，代码中不宣称支持）、远程推送、远程控制、iOS。
任务/收集箱/笔记/生活记录同步、配对、冲突页、主屏小组件、系统分享接收均已实现，
详见 [README.md](README.md)、[06-pairing.md](06-pairing.md)、[07-sync.md](07-sync.md)、
[08-file-transfer.md](08-file-transfer.md)。页面结构始终保持「真实状态 + 规划徽标」，
不给假数据。

## 变更记录

- 2026-11-08 首版：按当前代码（schema v2 / 0.1.1）整理，明确「设计稿 ≠ 现状」。
- 2026-11-08 原型落轮：新增 §5.1 推送页栈；§6.3 更新为双通知类别与「完成后收起」开关；
  §10 更新为「页面结构已就绪、能力未接入」。
- 2026-11-08 配对落轮：§1 边界由「完全离线」改为「用户显式发起的局域网配对」；§3 模块地图
  补齐 sync/pairing、pairClient、pendingPairing、syncConnection 与 prebuild 插件；
  新增 §8.1；§10 区分「已配对」与「已同步」。

## 变更记录

- 2026-11-12 传输硬切 TLS（协议 v2）：新增本地原生模块 `modules/secure-http/` 与
  `src/lib/sync/secureFetch.ts`；移除 `withCleartextTraffic` 明文放行插件；
  传输安全边界从「局域网明文 HTTP（明确偏差）」改为「TLS-only + SPKI 指纹固定」，
  详见 [06-pairing.md](06-pairing.md) §5.1。
- 2026-11-23 P1 可靠性加固：§5 重写为统一的 `useDataVersion` 失效模型（含删除/延后/冲突，
  静默刷新保留滚动与输入）；新增 §5.2 写入通知边界、§8.2 前台自动同步生命周期、
  §8.3 SecureHttp 请求生命周期、§8.4 附件传输协调器；§9 补充顶层 ErrorBoundary 与
  App.tsx 职责边界；§10 按当前能力更新。设备身份（Ed25519 + Keystore）见
  [../personal-hub/02-current-state-audit.md](../personal-hub/02-current-state-audit.md)。
