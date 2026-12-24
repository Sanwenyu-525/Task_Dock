# AGENTS.md — apps/mobile

本文件约束 `apps/mobile` 内的开发。与根 `AGENTS.md` 同时生效；本目录规则更具体时以本文件为准，
本文件没写的仍按根规范（Git 安全、验收纪律、构建产物管理）执行。

## 1. 定位

- 业务数据全部在本机 SQLite；网络只限**用户已配对**的局域网连接（配对/连接测试由用户显式发起；
  协议 v2，TLS-only + SPKI 指纹固定，见 `docs/mobile/06-pairing.md`、`docs/mobile/12-transport-security.md`）。
- 允许**仅前台**自动同步与文件互传：不注册后台任务、不做常驻轮询/网络监听、不申请前台服务
  （投屏会话是唯一例外，见 §1.1）；判定链与退避见 `src/lib/sync/autoSync.ts`。
- 另开放**默认关闭、用户显式开启**的「后台仅拉取」周期任务（`expo-background-task` → Android WorkManager）：
  只 pull，不 push、不写 outbox、不发通知/前台服务；边界见 §1.2。
- 所有请求必须走 `src/lib/sync/secureFetch.ts`（本地原生模块 `modules/secure-http/`，
  仅接受 `https://`）；不得引入绕过指纹固定的网络路径，不得恢复明文放行插件。
  已配对连接缺少已钉住的 SPKI 指纹时必须 **fail-closed**（提示重新配对），
  不得退回「首用信任」继续发送设备令牌。
- 本地 Expo 模块均由 autolinking 链接、由 `plugins/` 里的 config plugin 写清单：
  `secure-http`（TLS + 指纹固定）、`share-intent`（ACTION_SEND / SEND_MULTIPLE 接收）、
  `taskdock-widget`（AppWidgetProvider 2×2 / 4×2）、`voice-recorder`（AAC 录音与本地回放）、
  `network-state`（计费网络判定，仅前台查询）、`launch-intent`（快捷方式跳板）、`clipboard`（剪贴板）、
  `media-store`（MediaStore 写入 + 图片裁剪/透视校正）、`device-identity`（Personal Hub 设备身份：
  Ed25519 + Keystore 包装 seed）、`logger`（SafeLog 原生落盘）、
  `speech-recognition`（系统 `SpeechRecognizer`，13+ 可纯离线）、
  `cast-stream`（`MediaProjection` 投屏推流 + `mediaProjection` 前台服务，边界见 §1.1）、
  `window-insets`（当前 Activity 的真实 WindowInsets 安全区，只读；Android 15+ edge-to-edge 下
  替代纯 JS 差值计算，见 `src/lib/insets.ts`）。
  模块清单以 `modules/` 目录为准；改原生代码后必须重跑 `npx expo prebuild --platform android`
  并做 Gradle 编译验证；`android/` 仍不入库。
- 小组件、分享接收、录音与网络判定**只允许事件驱动**：小组件 `updatePeriodMillis=0`，
  不得引入后台轮询、常驻服务、定时刷新或录音常驻；网络类型只在同步前按需查询一次。
  （投屏会话的临时前台服务不在此列，边界见 §1.1。）
  快照只写标题/勾选态/计数/时间戳，绝不写令牌、密钥或同步元数据。
- 桌面端 `http_ingest` 只监听 `127.0.0.1`，不得改成局域网/公网监听，也不得把它当作手机接入点。
- 不新增依赖（新增必须单独说明理由、体积影响与回退路径并取得同意）。
  已登记新增：`expo-background-task ~58.0.15` + 配套直接依赖 `expo-task-manager ~58.0.16`
  （传递依赖 `unimodules-app-loader`；node_modules 约 454 KB；Gradle 引入
  `androidx.work:work-runtime-ktx:2.10.5`），用于 §1.2 的后台仅拉取。
  回退：关闭同步页「后台仅拉取」并移除依赖、app.json 插件与 `backgroundPull.ts` / `backgroundTask.ts` 注册。

### 1.1 前台服务的唯一例外：投屏会话

屏幕投送（`MediaProjection`）自 Android 10 起被系统强制要求运行在 `mediaProjection` 类型的前台服务里，
没有其它合法实现路径，因此开此**唯一**例外，其余禁止项一律不变：

- 允许的 `foregroundServiceType` **只有** `mediaProjection`；权限只加 `FOREGROUND_SERVICE` 与
  `FOREGROUND_SERVICE_MEDIA_PROJECTION`。其它类型（`dataSync` / `camera` / `location` /
  `connectedDevice` / `microphone` …）一律不得使用。
- 只能由用户显式操作触发，顺序不可颠倒：用户点「开始投屏」→ 系统一次性授权 →
  `startForeground()` → `getMediaProjection()`。禁止退到后台后自行拉起，禁止复用上次授权
  （Android 14+ 每次会话都必须重新征得同意）。
- 通知必须如实写明「正在投屏到 <设备名>」，点击进投屏页，页面提供一键停止；
  不得伪装成同步或「正在优化」之类文案。
- 会话结束、用户停止、投屏页退出、TCP 连接断开、客户端 10s 无响应、进程被杀，
  都必须 `stopForeground(STOP_FOREGROUND_REMOVE)` 并释放 `MediaProjection`；
  **不允许「保活待重连」**，也不得靠重启服务续命。
- 同一时刻只允许一个投屏会话；投屏期间不得顺带同步、上传附件、录音或跑其它后台工作。
- 仍然禁止（§1.2 的后台仅拉取除外）：`JobScheduler` / `AlarmManager` 周期任务 / `BOOT_COMPLETED` 自启 /
  后台网络监听 / 其它任何类型的前台服务；任何形式的后台 push、后台写库（outbox）与后台常驻服务。
  后台 push 与远程推送仍未实现（仅在 §1.2 例外内支持周期只读拉取），代码与界面不得宣称支持推送。
- 落地时必须同步：主清单只多出上述两个权限与一个 `service` 声明，`allowBackup` 仍为 `false`；
  改完重跑 prebuild 并对照 `docs/mobile/05-build.md` §8.5 的静态核对表。
- 现状：`modules/cast-stream/` 是**唯一**的前台服务实现（`CastForegroundService`，
  `foregroundServiceType="mediaProjection"`），协议与降级口径见 `docs/mobile/20-cast-streaming.md`；
  主清单只允许 `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_MEDIA_PROJECTION` + `POST_NOTIFICATIONS`
  与这一个 `service` 声明。新增第二个前台服务、改成常驻/自启动/自动重连都属于越界，必须先改本节。

### 1.2 周期后台任务的唯一例外：后台仅拉取

- **默认关闭**：kv 开关 `sync.background.pull_enabled` 默认 `0`，只有用户在同步页「后台仅拉取」
  显式打开后才向系统注册；解除/清空配对自动注销（开关值保留），重新配对恢复注册。
- **只 pull**：任务回调只调用 `engine.pullOnlyNow()`（`pullAll` 最多 10 页）；不读/不写 outbox、
  不调用 `/v1/ops`、不发本地通知/Toast、不启前台服务、不做常驻轮询。
- **同一套门禁**：必须在后台开关开 + 前台自动同步总开关开 + 已配对且非旧连接 + 有令牌
  + 同步不在途；「仅 Wi-Fi 下同步」开启时计费网络与无法判定的网络都跳过（fail-closed）。
  判定见 `src/lib/sync/backgroundPull.ts` 的 `decideBackgroundPull`，任何一项不满足静默跳过。
- 调度：`expo-background-task`（Android 端 WorkManager），请求最小间隔 30 分钟；系统只把它当
  最小值，实际触发时间由系统决定（vivo 等厂商后台策略可能进一步推迟）。注册/注销见
  `src/lib/sync/backgroundTask.ts`，任务在入口 `index.ts` 于根组件注册前定义。
  合并清单由这两个官方库自动带入 `WorkManagerInitializer`、`SystemJobService`、
  `TaskJobService`、`TaskBroadcastReceiver` 及 WorkManager 自带的 `RECEIVE_BOOT_COMPLETED`
  重排接收器（用于系统重启后恢复已注册任务）；**不得**再新增应用自有的 BOOT_COMPLETED 接收器。
- **范围**：仅 Android（iOS 未构建）；任务在 `src/lib/sync/__tests__/` 有判定/调度/仅拉取单测，
  **真机存活率与系统唤醒未验证**（无设备在位），不得在 UI 或文档里承诺准时执行。
- 新增/调整后台任务类型、周期或允许 push 均须先改本节；不得借本例外恢复其它周期任务。

## 2. 分层红线

| 层 | 规则 |
|---|---|
| `src/domain/` | 纯函数，**不得** import `react` / `react-native` / `expo-*` / `db` |
| `src/db/` | 唯一允许出现 SQL 的目录；`screens`/`components` 不得直接调 `expo-sqlite` |
| `src/notifications/` | 管通道与排期；不得直接渲染 UI、不得绕过 `db` 写库 |
| `src/components/` | 展示组件；不得直接查库或写库 |
| `src/screens/` | 编排与交互；只调 `db` 暴露的函数 |

`src/theme/` 不依赖业务层；组件不自行读 `useColorScheme`，统一用 `useTheme()`。

## 3. 数据层硬规则

1. **迁移 append-only**：只往 `MIGRATIONS` 末尾追加，不改已发布 SQL、不重排；版本号与 DDL 同事务。
2. **三态补丁**：`undefined` = 不改，`null` = 清空，有值 = 写入。禁止用 `?? null` 抹平两种状态。
3. **写操作同事务**：业务表 + `outbox` 必须同一事务；`tasks` 的每次写都要 `rev = rev + 1`。
4. **重复任务完成只推进期次**，不标成已完成（与桌面端 `toggle_task` 一致）；提醒偏移优先
   `advance_minutes`，没有才退回 `due - remind`，原本没提醒就保持没有。
5. **时区**：存 epoch ms（UTC），按设备本地时区展示与计算；不得按墙钟重算已排定的绝对时刻。
6. **提醒对账**：改排期必须同时维护 `reminder_schedule` 与系统通知；对账要用
   `getAllScheduledNotificationsAsync()` 核对，不能只信本地记录。
7. 通知动作只走 `toggleTask` / `updateTask`，不在 `actions.ts` 里另写 SQL。

## 4. 视觉硬规则（详见 `docs/mobile/03-ui-spec.md`）

- 卡片**不用** `elevation`，表面必须不透明——半透明 + elevation 会在浅色模式下透出矩形白框。
- 所有 `TextInput` 显式底色 + `underlineColorAndroid="transparent"`。
- 滑删红底外圈圆角与卡片一致，并比卡片内缩 1dp。
- 只用 `tokens.*`，不写字面量颜色；可点区域 ≥44dp。
- 改视觉不改业务语义（分组、完成态、重复文案、提醒模式）。

## 5. 构建与版本

- `android/` 是 `expo prebuild` 生成物且被 gitignore：**不要手改**，也不要提交。
- 版本号唯一事实源是 `app.json`（`version` + `android.versionCode`）；
  `SettingsScreen` 的「关于」文案随版本同步。`versionCode` 单调递增（同版本重装会被安装器拒绝）。
- 构建命令与故障处理见 `docs/mobile/05-build.md`。
- **两类 Release 产物必须区分**：内部调试安装包默认 `-Pandroid.enableMinifyInReleaseBuilds=false`
  （不混淆，与历史交付一致）；正式发布包必须显式开启混淆并配置四项
  `TASKDOCK_UPLOAD_*` 签名环境变量。`debug.keystore` 只允许出现在内部安装包。
- **正式 APK 只从集成快照构建**：`npm run integrate -- build --snapshot <快照> --platform android`
  （桌面与移动端分别构建、分别记录，不能视为同一个安装包）。集成构建工作区不含 `android/` 时脚本会
  明确拒绝，需先在集成构建工作区内 `npx expo prebuild` 或改用主工作区的调试产物；该工作区的
  `apps/mobile/node_modules` 也按 `apps/mobile/package-lock.json` 一致性链接，缺依赖时不会静默构建。
  日常自测仍可直接用
  `npm --prefix apps/mobile run build:android`（Windows 启动前检查物理内存使用率，低于 85% 直接执行 Gradle）。机制见
  [docs/INTEGRATION_BUILD.md](../../docs/INTEGRATION_BUILD.md)。

## 6. 改完必须做

1. `cd apps/mobile && npx tsc --noEmit` → exit 0；`npm test`（vitest）→ 全过。
   纯函数/数据层/协议改动必须补 vitest 用例（node:sqlite harness 跑真实 SQL，
   不为测试重写业务逻辑）。
2. 纯函数改动：执行与受影响功能直接相关的专项测试并补回归用例（重复任务规则、任务查询/搜索、
   同步协议、导航纯函数、数据模型等按对应测试入口），报告实际 PASS/FAIL 数，不许只说「通过」。
   仅在本地存在历史专项脚本且改动落入其覆盖范围时执行；产物不可用则如实写「未执行」并改用对应 vitest 入口，不得当作全移动端统一测试框架。
3. 涉及数据/通知/UI：真机走一遍受影响用例；模拟器或「看起来没问题」不算证据。
4. 任务级报告写 `tmp/acceptance/<task-name>/report.md`（当前任务专属目录，短横线英文）；
   历史报告保持原样，不改写。分节：范围/根因/修改/命令与退出码/已验证/未验证/证据路径/结论。
5. 交付前列 `git status`，只含本次预期改动；提交按根规范，不自动 push。

## 7. Skill 路由（移动端）

- 先按根 [Skill 路由](../../docs/AGENT_SKILL_ROUTING.md) 选 Skill（其中已含移动端行）：新增页面/视觉精修/动效/Expo 能力分别取对应 Skill，只读当前 Flat、touch-first 与 Expo 栈适用的条目。
- **项目规范优先**：`docs/mobile/` 与根 `AGENTS.md` 的约束高于 Skill 建议；Skill 不得另造设计语言。

## 8. 禁止

- 伪造真机验证、截图、耗时或测试数字；未执行就写「未执行」，环境阻塞写 `ENVIRONMENT BLOCKED`。
- 把设计稿（`docs/MOBILE_STACK.md`）里的未实现能力写成现状。
- 在 `apps/mobile` 内执行桌面端构建（Vite/Tauri/cargo），或修改 `src-tauri/`。
- 清理他人的 `tmp/` 目录、构建缓存或验收证据；新证据用独立文件名。
