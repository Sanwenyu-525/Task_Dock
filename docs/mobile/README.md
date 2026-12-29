# 手机端规范索引（TaskDock Mobile / Android）

本目录是 `apps/mobile` 的正式规范集，对应桌面端的 `docs/ARCHITECTURE.md` /
`docs/DEVELOPMENT.md` / `docs/TESTING.md` / `docs/ui-themes/` 分工。

**权威顺序**：代码与可复现输出 > 真机证据 > 本目录文档。文档与实现冲突时以代码为准，
并按本目录各篇末尾的「变更记录」追加带日期的更正，不覆盖历史结论。

## 文档地图

| 文档 | 内容 | 对应桌面端 |
|---|---|---|
| [01-architecture.md](01-architecture.md) | 分层、依赖方向、启动序列、提醒子系统、状态刷新 | `docs/ARCHITECTURE.md` |
| [02-data-model.md](02-data-model.md) | 表结构、迁移策略、三态补丁、`rev`/outbox、重复规则契约 | `docs/ARCHITECTURE.md` 数据章 |
| [03-ui-spec.md](03-ui-spec.md) | 设计 Token、表面硬规则、组件约束、字阶与交互 | `docs/ui-themes/01-design-spec.md` |
| [04-testing.md](04-testing.md) | 自动化、真机通道、用例矩阵、证据要求、已知阻塞 | `docs/TESTING.md`、`docs/ACCEPTANCE_ROUTING.md` |
| [05-build.md](05-build.md) | Windows 构建 Android 的工具链、版本管理、产物校验、故障表 | `docs/DEVELOPMENT.md` |
| [06-pairing.md](06-pairing.md) | 配对协议、二维码/深链、令牌存储、安全偏差与验收证据 | `docs/ARCHITECTURE.md` 手机配对章 |
| [07-sync.md](07-sync.md) | 任务 / 收集箱 / 笔记双向增量同步、载荷加密、冲突处理、真机验收 | `docs/ARCHITECTURE.md` 手机同步章 |
| [08-file-transfer.md](08-file-transfer.md) | 文件互传：幂等上传、完成对账、下载校验、本机任务与共享发件箱权限 | `docs/ARCHITECTURE.md` 手机文件互传章 |
| [09-share-receive.md](09-share-receive.md) | 系统分享接收（2026-11-12 文本-only 规范；已扩展为文本/图片/文件/多选，见 14） | —（手机端专项） |
| [10-widget.md](10-widget.md) | 主屏小组件 2×2 / 4×2：快照、点击路由、刷新与主题 | —（手机端专项） |
| [11-background-sync-design.md](11-background-sync-design.md) | 后台/自动同步方案评估（前台自动同步已落地，见 14 §7；后台仅拉取已落地代码层，默认关闭，见 §6） | — |
| [12-transport-security.md](12-transport-security.md) | 传输安全索引：威胁模型、SPKI 固定、fail-closed、偏差与安全验收矩阵 | `docs/ARCHITECTURE.md` 四、安全设计 / 手机配对章 |
| [13-android-screen-control.md](13-android-screen-control.md) | 桌面端 Android 屏幕镜像/独立虚拟屏：会话状态机、设备去重、应用选择、截图与诊断 | `docs/ARCHITECTURE.md` 窗口与子进程章 |
| [14-capture-and-quick-entry.md](14-capture-and-quick-entry.md) | 统一采集中心、拍照/相册/文件、语音速记、分享接收增强、系统快捷方式、前台自动同步与附件传送 | —（手机端专项） |
| [15-workbench-entries.md](15-workbench-entries.md) | 工作台入口自定义：注册表、`workbench_entries` 配置、迁移与合并规则、管理页/全部功能页、两端隔离 | —（手机端专项） |
| [16-dev-tools-network-review.md](16-dev-tools-network-review.md) | 开发者工具与 API 调试网络边界：威胁模型、禁止复用 `secure-http` 的理由、发送阻塞与准入清单 | —（手机端专项） |
| [19-doc-scan-and-speech.md](19-doc-scan-and-speech.md) | 文档扫描（手动四角 + `setPolyToPoly` 透视校正）与语音转文字（系统 `SpeechRecognizer`）：坐标系、拒绝条件、能力矩阵、错误码 | —（手机端专项） |
| [20-cast-streaming.md](20-cast-streaming.md) | 手机投屏 3A：手机推流 → 桌面窗口（`MediaProjection` 抓帧、TLS 帧协议、一次性票据、`mediaProjection` 前台服务、性能预算与降级） | —（手机端专项） |
| [21-remote-actions.md](21-remote-actions.md) | 手机 → 桌面远程动作通道：`POST /v1/actions` 与状态查询、四个白名单动作、幂等、限流、审计、安全边界 | —（手机端专项） |
| [22-android-remote-control.md](22-android-remote-control.md) | 手机被控 3B（同 Wi-Fi 免 ADB）：本机设备凭据认证、一次性 grant、v2 握手与控制帧、触摸/导航键注入、状态机与时限 | `docs/personal-hub/ARCHITECTURE_BASELINE_v1.0.md` §7.2 / §14 |
| [design-refs/](design-refs/README.md) | 移动端视觉参照：用户选定的《开发效率中枢 · 蓝青专业版》概念稿（1122×1402） | 设计稿/参考图 |
| [../MOBILE_STACK.md](../MOBILE_STACK.md) | 选型与共享边界**设计稿**（含未实现能力的规划，不是现状） | 选型报告 |

任务级验收报告在 `tmp/acceptance/mobile-app-skeleton/report.md`（`tmp/` 不入库）。

## 当前状态（2026-12-19 更新）

> 更正（2026-11-12）：配对与同步自 2026-11-09 起已实现并真机验证；本节此前部分条目
> 仍写「未实现」，以代码为事实源已更正。传输自 2026-11-12 起为 TLS-only（协议 v2）。

### 2026-12-19 三板块状态评审（数据同步 / 便捷功能 / 远控）

评审口径：以代码为事实源核对 `apps/mobile` 与 `src-tauri/src/mobile_sync`，**未做真机验证**；
每条结论标注「代码层 / 已验证」。本轮实测（2026-12-18 夜）：`npx tsc --noEmit` exit 0；
`npx vitest run` **107 文件 / 1201 例全过**（vitest `Start at 23:57:22`，耗时 106s）。

#### 1. 数据同步：工程完整度高，覆盖面偏窄

已落地的硬事实：

- 实体 7 类：`apps/mobile/src/lib/sync/protocol.ts:8-15`（`task` / `capture` / `note` /
  `life_item` / `life_event` / `life_event_item` / `life_document_link`）；手机本地查询同一
  集合见 `src/db/sync.ts:128`。桌面触发器：`src-tauri/src/db/migrations/part_02.rs:547-600`
  （tasks / notes / quick_capture_items）、`src-tauri/src/commands/life/mod.rs:118-166`
  （4 张生活表）。
- 限流与批量：桌面 `src-tauri/src/mobile_sync/sync.rs:51-55`（`MAX_PULL_LIMIT = 500`、
  `MAX_PUSH_OPS = 100`、`SYNC_MAX_BODY = 1 MiB`）；手机 `src/lib/sync/engine.ts:32-38`
  （`PAGE_SIZE = 500`、`MAX_PAGES = 10`、`MAX_BATCH_OPS = 50`、`MAX_BATCH_BYTES = 700 KiB`）。
- 传输与加密：`src/lib/sync/crypto.ts:16-17` 的 AAD 绑定「方法 + 路径」；`engine.ts:164-174`
  缺 SPKI 指纹时 fail-closed（仅测试注入可绕过）；一轮同步 = pull → push → 再 pull
  （`engine.ts:156-234`）；`src/db/syncConnection.ts:18-19` 只保存一条配对连接。
- 冲突：整条记录级乐观锁，`src-tauri/src/mobile_sync/sync.rs:419-436`（`latest != op.base_rev`
  → `revision_mismatch`，不做字段级合并）。
- 前台自动同步：`src/lib/sync/autoSync.ts:20-28`（5min 最小间隔、8s 防抖、
  30s–300s 退避、`enabled` / `wifi_only` / `transfer_attachments` 三个开关）。

缺口（同一轮核对）：

- **只在前台同步**：`apps/mobile/package.json` 依赖与 `app.json:25-62` 插件表里没有任何
  后台任务 / WorkManager 类库；退后台即停（与 11 号文档、14 §7 一致）。
- **日志无清理**：全仓 `src-tauri/src` 对 `sync_changes` 只有触发器 `INSERT` 与 pull 的
  `SELECT`（`sync.rs:211`），不存在 `DELETE FROM sync_changes`。
- **一对一局域网**：单一连接键（`syncConnection.ts:18`），一台手机 ↔ 一台桌面；无跨网、无多端。
- **未同步域**：`src/lib/entryRegistry.ts:289-365` 的 7 条 `unavailable`
  （`dev-workbench` / `scene-workspace` / `project-space` / `feature-board` / `workflow` /
  `ai-assistant` / `clipboard`）。
- 矩阵此前**未单列生活实体同步**（代码与 [07-sync.md](07-sync.md) 已有），本次补一行（见下）。

#### 2. 便捷功能：能力面齐全，卡在真机与后台

- 统一采集中心：路由键 `src/lib/nav.ts:16-36`；页面在 `src/features/capture/`（拍照 / 相册 /
  文件 / 文本 / 语音 / 扫描 / 暂存架）。
- 分享接收：`android/app/src/main/AndroidManifest.xml` 的 `SEND` / `SEND_MULTIPLE`
  intent-filter 覆盖 `text/*`、`image/*`、`audio/*`、`application/*`；原生模块
  `modules/share-intent/.../ShareIntentModule.kt`。
- 快捷方式：`android/app/src/main/res/xml/shortcuts.xml` 4 个静态 shortcut
  （`capture` / `camera` / `voice` / `task`），跳板 `ShortcutActivity`
  （`modules/launch-intent/android/src/main/AndroidManifest.xml`，`exported="true"`）。
- 小组件：主清单注册 `TaskDockWidget4x2` / `TaskDockWidget2x2` 两个 receiver，
  `TaskDockWidgetProvider.kt` 在 `onUpdate` 读 `WidgetStore.load`，
  `taskdock_widget_2x2_info.xml` / `4x2_info.xml` 均为 `updatePeriodMillis="0"`（无周期轮询）。
- 工作台入口注册表：`src/lib/entryRegistry.ts` 共 33 条——26 条 `available`（含默认隐藏的
  `cast` 与 5 个效率工具）、7 条 `unavailable`；`kv('workbench_entries')` 与桌面端独立。
- 依赖面：`apps/mobile/package.json` 除上述外无后台调度库；`expo-notifications` 是唯一与
  系统后台行为相关的依赖。
- 真机现状沿用矩阵：小组件 vivo OriginOS 阻断（第 10 篇）、语音转文字 / 文档扫描真机未验证
  （第 19 篇）、后台提醒不投递（第 04 篇 §6）、iOS 未做。

#### 3. 远控：通道与宿主齐备，手机端没有出口；跨网只到 P3

- **桌面通道已建**：`src-tauri/src/mobile_sync/server/router.rs:57-65` 的精确路由只有 8 条
  （health / pair / ping / changes / ops / shelf/groups / cast/ticket / actions），加上
  `router.rs:78-81` 的 `GET /v1/actions/{id}`；文件互传走 `router.rs:38-55` 的
  `parse_file_route`。白名单 4 个动作在 `remote_actions/mod.rs:34-41`，限额在 `62-79`
  （动作表 64 条 / TTL 30min、幂等 10min / 128 条、每设备 20 次 / 60s、剪贴板文本上限
  100 000 字符）；宿主 `remote_actions/host.rs:66-107` 走既有命令层
  （`workflows::engine::start_run` / `cancel_run`、`commands::scenario::enter`、
  `clipboard::store::record_capture`），`src-tauri/src/lib.rs:1320-1324` 启动时
  `attach_host(AppActionHost)`。
- **手机侧只有服务层**：`src/features/actions/service.ts:22-26,181-204`（15s 请求超时、
  1s 轮询、120s 预算 + 4 个类型化包装）；全量检索 `apps/mobile/src` 的 `*.ts,*.tsx`，
  除 `features/actions/` 自身与 `__tests__/validate.test.ts` 外**没有任何引用** → 无页面、
  无按钮、无调用点。`21-remote-actions.md:138` 已写明「本刀不新增页面」，但能力状态矩阵
  原「远程动作通道」行未点出「无 UI 出口」（本次已在矩阵补注）。
- **目录接口缺失**：路由表没有工作流 / 场景 / 剪贴板列表端点，手机拿不到可提交的 `id`
  （`router.rs:57-65`）；即使现在补 UI 也只能让用户手填 UUID。
- **入口注册表口径滞后**：`src/lib/entryRegistry.ts:334-343` 的 `workflow` 仍写
  `unavailable`、reason「移动端没有执行通道」；`301-310` 的 `scene-workspace` 同理。
  对「手机端可点的入口」成立，对「通道」不成立——本次不改代码，留作 P0。
- **投屏 3A 是单向画面**：`modules/cast-stream` 只做 `MediaProjection` 抓帧 → JPEG → TLS
  帧流；`20-cast-streaming.md:14-17` 明确不做「音频、剪贴板、触摸/按键回传」；入口
  `App.tsx:451-452` + `entryRegistry.ts:366-378`（默认隐藏）。真机未验证。
- **跨网远控（Personal Hub）只到 P3**：`src-tauri/src/personal_hub/mod.rs:6-12` 写明已实现
  仅 P1 常驻服务 + P3 身份/配对；「P2 云端服务端、P4 WebRTC/信令、P5 本机认证、P6 远控
  采集与输入」禁止提前实现。手机端 `src/lib/hub/` 只有配对客户端（`hubClient.ts` /
  `pairing.ts` / `identity.ts` / `audit.ts`），没有远控会话。
- **口径提醒**：`commands/virtual_display.rs`、`commands/projection_window/`（第 13 篇）
  是桌面用 ADB/scrcpy 控制 Android 屏幕，方向为桌面 → 手机，不属于手机远控桌面。

#### 4. 本次对矩阵 / 限制清单的补注（不覆盖历史结论）

| 位置 | 原文要点 | 补注 |
|---|---|---|
| 能力状态矩阵 · 远程动作通道 | 「已实现（代码层）… 真机未验证」 | 追加：**手机端只有 `features/actions/` 服务层，无 UI 调用点；路由表无工作流/场景目录接口；`entryRegistry` 的 `workflow` / `scene-workspace` 仍标 `unavailable`**——现状是「curl 能用、App 不能用」 |
| 能力状态矩阵 · 手机投屏 3A | 「MediaProjection 抓帧 → …」 | 追加：**单向画面**，不做音频 / 剪贴板 / 触摸按键回传（20 号文档 §1） |
| 能力状态矩阵 | （缺行） | 新增「生活实体同步（`life_item` / `life_event` / `life_event_item` / `life_document_link`）」：**已实现**（触发器 `commands/life/mod.rs:118-166`，手机端 `db/lifeSync.ts`）；整条记录级冲突、依赖延后重放见 [07-sync.md](07-sync.md) |
| 已记录的已知限制 | （缺条） | 追加：远程动作无手机端页面与目标目录；动作记录只在桌面内存（重启即丢），不做推送，手机轮询 |
| 已知限制 · `sync_changes` | 「日志尚无保留期清理」 | 2026-12-19 复核仍成立（全仓无 `DELETE FROM sync_changes`） |

**建议顺序（本轮未执行）**：P0 = 加只读目录端点（工作流 / 场景 `id + 名称`）+ 把
`features/actions/service.ts` 接到设备页或工作台一块「远程动作」面板，并同步修改
`entryRegistry` 中 `workflow` / `scene-workspace` 的 reason；P1 = `sync_changes` 保留期清理、
字段级（或按字段子集）冲突合并、WorkManager 仅 pull 的周期性后台同步；P2 = 按阶段门
先 P5 再 P6，不跳步做跨网远控。

#### 5. 2026-12-19 P0 落地：远程动作面板（S4.2，代码层）

> 以下为本节第 3 小节「手机侧只有服务层 / 目录接口缺失 / 入口口径滞后」三条缺口的后续落地，
> 原文保留作评审时点的历史记录。

- 桌面端新增只读目录 `GET /v1/catalog`（`src-tauri/src/mobile_sync/server/catalog_routes.rs`，
  路由注册在 `router.rs`）：与 `/v1/actions` 同 bearer 鉴权与开关校验（关闭时 503
  `mobile_sync_disabled`），**字段白名单**只下发工作流 `{id,name,description,enabled,step_count}`
  与场景 `{id,name,icon,app_count,url_count,folder_count}`，不下发步骤参数、应用路径、网址或目录；
  新增 3 个接口测试（鉴权/白名单/空库/开关）。
- 手机端 `features/actions/` 补 `fetchCatalog` / `parseCatalog` / `newIdempotencyKey`；
  新增 `screens/RemoteActionsScreen.tsx`（路由 `remote_actions`）：列工作流（运行 / 取消运行，
  停用置灰）与场景（进入），底部剪贴板文本推送；失败原样展示桌面端 reason；未配对引导去配对。
- `entryRegistry` 的 `workflow` 与 `scene-workspace` 由 `unavailable` 改为 `available`，
  `launch` 指向 `remote_actions`（`defaultVisible:false`）；`DeviceScreen` 新增「远程动作」入口。
  注册表变为 28 条可用 / 5 条暂不可用（`dev-workbench` / `project-space` / `feature-board` /
  `ai-assistant` / `clipboard`）。
- 测试：手机端 `npx tsc --noEmit` exit 0，`npx vitest run` **108 文件 / 1214 例全过**（改前 107 / 1201）；
  桌面端 `TASK_DOCK_TEST_MANIFEST=1 cargo test --lib mobile_sync::server::tests::catalog`
  **3 passed / 0 failed**（exit 0）。验收报告 `tmp/acceptance/mobile-remote-actions-panel/report.md`。
  **真机未验证**（无设备在位，ENVIRONMENT BLOCKED）。
- 后续：P1 三项（保留期整理、按字段合并、后台仅拉取）与剩余「自动字段级合并」已落地代码层，
  见 §6、§7、§8、§9；P2（Hub P5→P6）未开始。

#### 6. 2026-12-19 P1-①：同步变更日志 90 天保留期整理

> 对应评审与已知限制「`sync_changes` 随写操作增长；90 天保留期与清理任务未实现」，
> 现已在桌面端落地；原文保留作历史记录，详见 [07-sync.md](07-sync.md) §3.5。

- **策略**：`mobile_sync/retention.rs` 的 `prune_sync_changes` 删除「`changed_at` 早于 90 天且
  同记录仍有更新行」的中间历史；**每条记录永远保留最新一行**（含墓碑），最近 90 天一行不删。
- **安全性**：旧游标 `since` 之后有变化的记录其最新行 `seq` 必大于 `since` 且仍在日志中，
  旧手机回来 pull 仍拿到当前完整状态；`rev = MAX(seq)` 不变 → push `base_rev` 冲突判定不变；
  协议与手机端零改动，旧 APK 无需升级。
- **调度**：`lib.rs` 启动时接线 `spawn_retention_worker`：启动立即一次 + 每 24h 一次，
  随应用退出信号结束，与「允许手机连接」开关无关。
- **测试**：`TASK_DOCK_TEST_MANIFEST=1 cargo test --lib mobile_sync::retention` **4 passed / 0 failed**
  （折叠规则、旧游标 pull 与 push base_rev、墓碑保留与幂等、非法保留天数）。
  证据 `tmp/acceptance/mobile-sync-retention/report.md`。
- **未覆盖**：`sync_ops` 幂等表仍无清理；字段级合并、WorkManager 后台同步仍为 P1 待办。

#### 7. 2026-12-19 P1-②：冲突页「按字段合并」（任务 / 笔记 / 收集箱）

> 对应评审 P1「字段级（或按字段子集）冲突合并」与已知限制「冲突是整条记录级」。本轮落地的是
> **按字段子集的手动合并**（不自动判定冲突、不自动消解），详见 [07-sync.md](07-sync.md) §4.4。

- **数据层**：新增 `apps/mobile/src/db/conflictMerge.ts`：
  - `readConflictMergePreview(conflict)` 读取本机记录与冲突里的桌面快照，按实体白名单列出
    字段并标注两端值是否不同（不可合并时给原因：生活实体 / 桌面端已删 / 本机已删 /
    缺少快照 / 快照不匹配）；
  - `resolveConflictWithMerge(conflict, choices)` 在事务内校验冲突快照仍是最新
    （复用 `takeConflictInTx`），按字段选择（缺省本机、`"server"` 取桌面端）写回本机新记录，
    `server_rev` 对齐桌面端 `rev`，清掉冲突守卫后 `requeueCurrentVersion` 重新入队 `update`；
    桌面端若又改过，下一次同步会再次产生冲突。
- **合并字段白名单**：任务 标题/描述/状态/优先级/分类/标签/截止时间/提醒时间/提前提醒/重复规则/
  完成时间；笔记 标题/正文/置顶/收藏；收集箱 内容/类型。不含 `createdAt`/`updatedAt`/`clientId`。
- **界面**：`ConflictScreen` 对可合并且存在差异字段的冲突显示「按字段合并（N 项不同）」，
  展开后逐字段二选一（本机 / 桌面端，标出当前选择），底部「应用合并并重新发送」→ 合并写回
  + `syncNow()`。生活实体、任一端已删除或没有差异时不显示入口。
- **兼容性**：协议与桌面端零改动，无 schema 迁移；`db/sync.ts` 仅把既有
  `takeConflictInTx` / `requeueCurrentVersion` 导出供复用。
- **测试**：`conflictMerge.test.ts` 6 例（任务/笔记/收集箱合并与重入队、不可合并原因、
  冲突快照过期拒绝、不支持实体报错）、`conflictScreenMerge.test.ts` 2 例（展开/切换/应用、
  不展示入口）、既有 `sync.test.ts` 回归通过；全量 vitest 结果见
  `tmp/acceptance/mobile-conflict-field-merge/report.md`。**真机未验证**。
- **未覆盖**：自动字段级合并/自动冲突消解、生活实体按字段合并仍待做。

#### 8. 2026-12-19 P1-③：后台仅拉取周期同步（WorkManager，默认关闭）

> 对应评审 P1「WorkManager 仅 pull 的周期性后台同步」。采用 11 号设计推荐的官方包路径
> （`expo-background-task`，Android 底层 WorkManager），范围收紧为**只 pull / 默认关闭 / 用户显式开启**；
> 设计与适用范围见 [11-background-sync-design.md](11-background-sync-design.md) §6。

- **仅拉取引擎**：`engine.ts` 新增 `pullOnlyNow()`，与 `syncNow()` 共用单飞与 `execute` 主体；
  只跑 `pullAll`（最多 10 页），不读/不写 outbox、不打 `/v1/ops`、不做 push 后二次 pull；
  同配对有完整同步在途时直接复用该轮结果。
- **开关与门禁**：kv `sync.background.pull_enabled` 默认关（同步页「后台仅拉取」开关，
  替换原「不支持常驻」占位）；`decideBackgroundPull` 纯判定：后台开关 → 前台自动同步总开关 →
  已配对且非旧连接 → 有令牌 → 仅 Wi-Fi 开关下只允许非计费网络（未知 fail-closed）→ 同步不在途。
- **调度**：`backgroundTask.ts` 在入口 `index.ts` 注册 `taskdock-background-pull`；开启且已配对时
  `registerTaskAsync(..., { minimumInterval: 30 })`，关闭/解除或清空配对注销，配对成功后按开关
  恢复；任务只在判定通过后调用 `pullOnlyNow()`，异常返回 `Failed` 交系统退避，跳过返回 `Success`。
- **依赖与原生**：新增 `expo-background-task ~58.0.15`、`expo-task-manager ~58.0.16`
  （传递 `unimodules-app-loader`，node_modules 约 454 KB；Gradle 引入 work-runtime-ktx:2.10.5）；
  `app.json` 加 `expo-background-task` 插件。prebuild 后合并清单含 WorkManagerInitializer /
  SystemJobService / TaskJobService / TaskBroadcastReceiver 与 WorkManager 自带的
  `RECEIVE_BOOT_COMPLETED` 重排接收器；`allowBackup=false` 与两条 `tools:node="remove"` 保持不变。
- **测试与构建**：`backgroundPull.test.ts` 6 例、`backgroundTask.test.ts` 7 例、`engine.test.ts`
  新增 `pullOnlyNow` 2 例；`npx tsc --noEmit` exit 0；全量 vitest **112 文件 / 1238 例全过**；
  `npx expo prebuild --platform android --clean --no-install` 成功；Gradle
  `:app:processDebugMainManifest` 与 `:app:compileDebugKotlin` BUILD SUCCESSFUL。
  证据 `tmp/acceptance/mobile-background-pull/report.md`。
- **未验证（ENVIRONMENT BLOCKED / 仅方案验证）**：无真机，系统唤醒频率、vivo 后台存活率、
  杀进程后 headless JS 冷启动、后台 SecureStore/SQLite、锁屏/断网切换均未验证；未打 APK。
- **仍不做**：后台 push、后台附件上传、iOS 后台任务、常驻服务/轮询或应用自有 BOOT 接收器。

#### 9. 2026-12-19 P1-④：自动字段级合并 / 自动冲突消解（任务 / 笔记）

> 对应评审 P1「字段级（或按字段子集）冲突合并」与已知限制「无字段级自动合并」的剩余项：
> 两端改**不同字段**时不再弹冲突，由桌面端自动合并并确认；真正同字段改成不同值、删除、
> 收集箱 / 生活实体仍进入冲突页手动处理。协议与实现见 [07-sync.md](07-sync.md) §3.4、§4.3。

- **手机端基线记录**：新增 `apps/mobile/src/db/outboxBase.ts`（`taskBaseSnapshot` /
  `noteBaseSnapshot` / `pickBaseFields` / `attachBaseFields` / `utf8ByteLength`）。`updateTask`、
  `toggleTask`（status 与重复任务 advance）、`updateNote` 在 outbox payload 附带
  `base_fields`：仅本次实际改动字段的修改前值，归一化口径与桌面 `load_*_change` 一致
  （空分类 / `advanceMinutes=0` / 空重复规则→`null`，priority 夹 0..3）。
  `buildPendingOps` 合并同记录多次编辑：同字段保留最早一行的基线；仅 `task` / `note`、
  `base_rev>0`、组内每条非删除行都有合法基线且非空时，才在 push op 携带 `base_fields`。
  单条基线序列化超过 32KB（`OUTBOX_BASE_FIELDS_MAX_BYTES`）时省略（如旧正文很长），
  退回手动冲突。协议 `Op.base_fields` 为可选字段。
- **桌面端三方合并**：`SyncOp` 增加 `#[serde(default)] base_fields`（旧手机不传照常走原流程；
  旧桌面忽略未知字段，手机新字段不会破坏旧端）。`apply_task_op` / `apply_note_op` 在
  `latest_seq != base_rev` 时调用 `auto_merge_patch`：客户端新值==基线→保留桌面值；
  桌面当前值==基线→采用客户端值；两端收敛同值→无需写入；两者都改且不同→原
  `revision_mismatch`。全部字段可合并时用仅含客户端实际改动字段的缩窄补丁调用既有
  `update_*_from_patch`（缺失键=不改，桌面改过的其它字段保持），再 `ack_op`；空补丁只 ack。
  合并落库产生新 `sync_changes` 行，手机随后二次 pull（含暂缓页重放）拉回最终合并态。
- **不自动合并的边界**：删除 / `promote`、收集箱、生活实体、`base_rev=0` 创建、基线缺失 /
  不完整（如 `requeueCurrentVersion` 的通用 update 行）、同字段两端改成不同值、旧客户端；
  没有「最后写入者覆盖」。
- **测试与验证**：手机端新增 `src/db/__tests__/autoMergeBaseFields.test.ts` 12 例（纯函数归一化
  与字节预算、updateTask / toggle（含重复任务 advance）/ updateNote 入队基线、多编辑合并
  保留最早基线、缺基线行与新建不携带、超大旧正文省略基线）；`npx tsc --noEmit` exit 0；
  全量 vitest **113 文件 / 1250 例全过**（改前 112 / 1238）。桌面端新增单测 7 例
  （`push_auto_merge*` 6 例 + `push_delete_still_conflicts_with_base_fields_present` 1 例；
  覆盖异字段合并且不覆盖桌面改动、同字段异值冲突、收敛/改回基线、空分类归一化、笔记
  合并与冲突、基线不完整/旧客户端回退、删除仍冲突）。证据
  `tmp/acceptance/mobile-auto-field-merge/report.md`。**真机未验证**（无设备在位）。
- **仍未做**：收集箱 / 生活实体自动合并、冲突页自动消解 UI、P2（Hub P5→P6）。

### 2026-11-23 P1 可靠性加固（Dev 验收，不含真机）

- 写入触发：任务/笔记/收集箱/生活记录/票据关联全部在 SQLite 事务**提交成功后**统一发出
  一次变更信号（`src/db/localWrite.ts`），空补丁、幂等命中、事务回滚不发；自动同步因此
  不再依赖各页面手动调用。
- 自动同步边界：退后台同时取消防抖与重试计时；执行前复查前台与开关；回前台按 outbox
  实际条数补一次；冷启动显式检查一次。后台绝不发起自动请求。
- 页面失效：同步的 `applied / deleted / deferred / conflicts` 都触发刷新；
  生活、收集箱、任务详情、待处理、冲突页均接收 `version`，静默重查保留输入与滚动位置。
- SecureHttp：请求 ID 全局唯一；原生「先登记后提交」+ 有界线程池（6/32）+ `E_BUSY`；
  取消只影响所属请求，快速完成/失败不残留登记。
- 附件传输：统一协调器单飞（同附件只传一次）、状态条件更新（`sent` 不回退）、
  `remote_file_id` 对账复用、本地结算失败删除远端副本。
- 安全：`Ed25519Ops.derivePublicKey()` 不再产生无法清零的 seed 副本；手动配对成功页
  展示已钉指纹并提示带外核对；`allowBackup=false`，移除悬浮窗与读存储权限。
- 测试：`npm run typecheck` 通过；`npm test` **91 文件 / 981 例全过**（新增写入通知、
  自动同步前后台边界、SecureHttp 取消隔离、附件协调器/状态机、失效判定）；
  Kotlin 单测新增 SecureHttp 登记表/线程池与 `derivePublicKey` 用例（执行结果见
  `tmp/acceptance/mobile-p1-hardening/report.md`）。**真机、prebuild 与 Release 构建未执行**。

### 已实现并在真机验证（2026-11-09 基线）

- 配对与连接（2026-11-09 物理机）：应用内扫码配对、连接测试、强停重启后配对保持；
  桌面端设备列表/撤销。同步能力见 [07-sync.md](07-sync.md)。
- 任务同步（2026-11-09 物理机）：手动 pull/push、载荷加密、冲突页；真机接收 4 条、
  发送 21 条通过。
- 收集箱 / 笔记同步（2026-11-09 物理机）：笔记整篇双向、收集箱仅 `inbox`（handled 为
  墓碑）、真机 push/pull 与恢复通过；后台/自动同步仍未实现，详见 [07-sync.md](07-sync.md)。
- 文件互传支持幂等上传、完成对账、SAF 接收和持久化前台任务。2026-12-06 在 Android 16 真机经 Wi-Fi 核对双向文件摘要，并验证了强制结束后的续传、取消和本机隐藏。详见 [08-file-transfer.md](08-file-transfer.md)。
- 任务：新建 / 编辑 / 完成 / 软删除 / 优先级 / 分类 / 标签 / 截止时间 / 提前提醒
- 重复任务：按日/周/月推进期次，完成只推进不落地为「已完成」
- 列表：今天 / 本周 / 以后 / 无日期 / 已完成分组，逾期提示，搜索（标题、描述、分类、标签）
- 收集箱：录入（`client_id` 幂等）、删除、一键转任务（单事务）、搜索
- 设置：主题三态、通知权限状态与申请、测试通知、本地数据概览
- 提醒：本地通知排期（上限 64）、启动对账、通知动作「完成 / 10 分钟后」、处理完收起通知
- 数据：SQLite（WAL）、迁移事务化、`rev` 自增、`outbox` 同事务入队；**当前 schema v13**
  （2026-11-09 该基线为 v5，后续 v6–v13 见 [02-data-model.md](02-data-model.md)）
- 传输安全（协议 v2）使用 TLS 和固定的证书 SPKI。2026-12-06 在 Windows 签名密钥隔离修复后，以原有证书完成了 Android 真机配对与文件传输。参见 [06-pairing.md](06-pairing.md) 和 [12-transport-security.md](12-transport-security.md)。
- 自动化测试（**2026-12-14 实测**）：`npx tsc --noEmit` exit 0；`npx vitest run`
  **107 文件 / 1201 例全过**（约 20–37s，视机器负载）。2026-11-12 集成时为 118 例，此后随
  P1 加固（981 例）、采集增强（561→…）、四角校正、语音双模式、投屏票据解析与远程动作校验
  累积到当前数字；真机运行时仍待验证，见 [04-testing.md](04-testing.md)。

### 已实现（本轮 UI 落地；真机走查结果见 2026-11-13 更正）

- 导航（2026-11-13 蓝青专业版重构）：底部 5 栏为 **首页 / 任务 / 工作区 / 工具 / 我的**；
  收集箱与笔记改为「工具」下的推送页，设备与设置改为「我的」下的推送页，
  App 内栈推送页（隐藏 TabBar，硬件返回 = pop）；旧入口映射见
  [03-ui-spec.md](03-ui-spec.md) §5 与 `src/lib/navigationMap.ts`。
- 工作区页：项目空间 / 我的工作区 分段、常用工具（收集箱/笔记/文件互传/同步中心为真实固定入口）、
  协作动态与项目空间占位（手机端无 `workspace_projects` 同步链路）、文件集合
  （文件互传真实，文件暂存架/项目资源占位）。
- 笔记：本机 CRUD（SQLite v3 `notes` 表）、置顶/收藏/搜索/筛选、编辑器（返回即保存、
  加粗/列表/待办/标签/分享，字数与 revision 展示）
- 通知与后台页：权限/测试通知真实；「完成后收起通知」「10 分钟后动作」两个开关持久化 kv
  并分别作用于动作收起与排期类别（对之后排期的提醒生效）；vivo 后台警告卡（跳系统设置）
- 设备页结构（真实状态，无假数据）：配对新设备、同步（待发送=本机 outbox 实数）、
  处理冲突（空态+规则）、主屏小组件（真实快照预览 + 真实添加请求）、分享接收（可真实存收集箱）

### 能力状态矩阵（2026-11-13 真机收口后）

| 能力 | 状态 |
|---|---|
| 配对 / 设备身份 / 连通性测试 | **已实现并在物理机验证**（v2：2026-11-13 vivo V2323A ↔ 真实桌面服务，深链=扫码等价载荷预置 SPKI 指纹，配对 200 + 设备入库 + 撤销 401 + 重配对恢复）；见 [06-pairing.md](06-pairing.md) §8 |
| 任务同步 / 冲突检测 / 墓碑 | **已实现并在物理机验证**（v1 2026-11-09；v2 2026-11-13 真机双向：手机 push 桌面落库、桌面 push 手机 pull cursor 0→3 applied:3），见 [07-sync.md](07-sync.md) |
| 收集箱 / 笔记同步 | **已实现并在物理机验证**（2026-11-09）；**2026-12-19 更新**：冲突页支持任务 / 笔记 / 收集箱按字段子集手动合并（见 [07-sync.md](07-sync.md) §4.4 与本节 §7）；任务 / 笔记已支持自动字段级合并（两端改不同字段或收敛则桌面端自动合并，同字段异值 / 删除 / 缺基线仍冲突，§9）；收集箱 / 生活实体无自动合并；后台仅拉取已落地代码层（默认关闭，§8） |
| 生活实体同步（`life_item` / `life_event` / `life_event_item` / `life_document_link`） | **已实现**（触发器 `commands/life/mod.rs:118-166`，手机端 `db/lifeSync.ts`）；整条记录级冲突、依赖延后重放见 [07-sync.md](07-sync.md)（2026-12-19 补行） |
| `server_rev` / 墓碑日志（收集箱、笔记） | **已建**（v5）；日志保留期清理未实现（2026-12-19 复核：全仓无 `DELETE FROM sync_changes`）。**2026-12-19 P1 更新：已实现 90 天保留期整理**——`mobile_sync/retention.rs` 折叠超过 90 天的中间历史、每条记录保留最新一行（含墓碑），游标与 `rev` 语义不变，协议零改动；`sync_ops` 仍无清理，见 [07-sync.md](07-sync.md) §3.5 |
| TLS + SPKI 指纹固定 | **已实现并在真机端到端验证**（2026-11-13）：TLS-only、叶证书（`Profile::Leaf`，旧 CA 证书自动轮换）、SPKI 预置指纹、缺指纹 fail-closed 三入口；修复 `SecureHttpModule` 未落地 method/headers/body（曾致配对 405、同步/文件 401）。见 [12-transport-security.md](12-transport-security.md) |
| 系统分享接收（`ACTION_SEND` text/plain） | **已实现并在真机验证**（2026-11-12，vivo V2323A）：冷启动、运行中 `onNewIntent`、4500 字截断（DB 实测 4000）、确认后落收集箱均 PASS；取消空态与图片分享未执行。见 [09-share-receive.md](09-share-receive.md) |
| 系统分享接收（图片 / 文件 / 多选，`SEND_MULTIPLE`） | **已实现**（2026-11-14）：流式复制到私有目录、9 项/50MB/200MB 上限、逐项失败隔离、签名去重，落地页为统一采集中心；真机实测结果见 `tmp/acceptance/mobile-efficiency/report.md`。见 [14-capture-and-quick-entry.md](14-capture-and-quick-entry.md) |
| 统一采集中心（拍照 / 相册 / 文件 / 文本 / 语音） | **已实现**（2026-11-14）：私有目录 + `capture_stash` 暂存、单事务保存到收集箱/任务/笔记、`clientId` 幂等、附件与实体稳定关联；见 14 |
| 语音速记 | **已实现**（2026-11-14）：本地 AAC 录制、计时、试听、取消清理。2026-12-14 起语音页为双模式：**录音保存**（保留音频，界面明示「尚未转写」）与**转成文字**（系统 `SpeechRecognizer`，见下行） |
| 语音转文字 | **已实现（2026-12-14，代码层）**：`modules/speech-recognition`，Android 13+ 且装中文离线包时走 `createOnDeviceSpeechRecognizer` 纯离线，否则回退系统服务并在界面明示「经过系统语音服务」；与录音互斥（同一麦克风）。真机未验证，见 [19](19-doc-scan-and-speech.md) §2 |
| 文档扫描：手动四角 + 透视校正 | **已实现（2026-12-14，代码层）**：编辑页第三模式，拖四角 → `TaskDockMedia.warpQuadAsync`（`Matrix.setPolyToPoly`）→ JPEG；拒绝退化/自交/过小选区，输出上限 12MP。自动边缘检测与 OCR 未实现。真机未验证，见 [19](19-doc-scan-and-speech.md) §1 |
| 手机投屏（3A：手机推流 → 桌面窗口） | **已实现（2026-12-14，代码层）**：`modules/cast-stream` 的 `MediaProjection` 抓帧 → JPEG(q70, 长边≤1280, 5fps) → TLS 帧流（一次性票据 + SPKI 固定）→ 桌面「手机互传 → 手机投屏」显示；会话以 `mediaProjection` 类型前台服务运行，通知带「停止」。**单向画面**，不做音频 / 剪贴板 / 触摸按键回传（20 号文档 §1）。真机未验证（无设备在位），见 [20](20-cast-streaming.md) |
| 远程动作通道（S4.1：手机让桌面做事） | **已实现（2026-12-14，代码层；仅桌面通道 + 手机服务层）**：`POST /v1/actions` + `GET /v1/actions/{id}`，白名单只有 `workflow.run` / `workflow.cancel` / `scenario.launch` / `clipboard.push`；含参数校验、幂等键、每设备 20 次/分钟限流、`security_audit_log` 留痕。**动作记录只在内存**（桌面重启即丢），不做推送，手机轮询。**手机端只有 `features/actions/` 服务层，全仓无任何 UI 调用点；路由表没有工作流/场景目录接口（手机拿不到 `id`）；`entryRegistry` 的 `workflow` / `scene-workspace` 仍标 `unavailable`**（2026-12-19 补注，现状是「curl 能用、App 不能用」）。**（2026-12-19 S4.2 更新：已新增 `GET /v1/catalog` 只读目录与手机端 `RemoteActionsScreen` 面板，上述 UI/目录/入口缺口已闭合；动作记录只在内存、不推送仍成立；真机仍未验证）**。见 [21](21-remote-actions.md) |
| 系统快捷方式（长按图标） | **已实现**（2026-11-14）：4 个静态 shortcut + 跳板 Activity，冷/热启动统一入口；磁贴与通知常驻未做 |
| 前台自动同步 / 待同步计数 / 失败退避 | **已实现**（2026-11-14）：回前台与本地写入后自动同步，单飞 + 8s 防抖 + 5min 最小间隔 + 30s–5min 退避；**仅前台**，后台同步仍未实现。**2026-12-19 更新**：可选的「后台仅拉取」已落地代码层（默认关闭、只 pull，见 §8），后台 push 仍未实现 |
| 采集附件传送（独立生命周期） | **已实现**（2026-11-14）：`transfer_state` pending→uploading→sent/failed/skipped，复用 `/v1/files`；默认不自动传 |
| 主屏小组件（AppWidgetProvider 2×2 / 4×2） | **已实现**：标准 AOSP 模拟器真实添加 PASS（pin 确认弹窗 → 落桌面 4×2 → 显示真实任务数据，2026-11-13）；**vivo OriginOS 桌面复现阻断**（`requestPinAppWidget` 无系统弹窗、组件面板不列标准 AppWidget），应用内提示已改为带手动兜底路径；vivo 落桌面/点击/刷新未验证。见 [10-widget.md](10-widget.md) |
| 文件互传（v2） | **已实现并在真机双向验证**（2026-11-13）：桌面→手机 16KB（三方 SHA-256 一致，**手机端本地复核生效**）、手机→桌面 8KB（桌面 inbox 哈希一致）；取消/路径穿越/清理/重复请求由协议级 42/42 覆盖。见 [08-file-transfer.md](08-file-transfer.md) |
| 后台 / 自动同步、远程推送 | **前台自动同步已实现（2026-11-14）**；后台任务调度与远程推送仍**未实现**（不改默认承诺，见 [11-background-sync-design.md](11-background-sync-design.md) 与 14 §7）。**2026-12-19 更新**：后台任务调度已有「后台仅拉取」例外（opt-in、默认关闭、只 pull，expo-background-task/WorkManager，代码层真机未验，见 §8 与 11 §6）；后台 push 与远程推送仍未实现 |
| iOS | 未验证（本机无 macOS/Xcode），本轮只做 Android |

### 已记录的已知限制

- 应用退到后台后提醒未投递（vivo Funtouch / Android 16），判定为厂商后台策略，
  见 [04-testing.md](04-testing.md) §6。
- 提醒使用默认精度排期（约 7.5 分钟窗口），不申请 `SCHEDULE_EXACT_ALARM`。
- 重复规则按自然日/自然周计算，不支持法定节假日与调休。
- 任务同步需手动点「立即同步」：已由 2026-11-14 的前台自动同步缓解（回前台 / 本地写入后
  自动补齐，仍无后台常驻），见 14 §7。
- 同步冲突按整条记录处理；`sync_changes` 日志尚无保留期清理。
  （2026-12-19 更新：`sync_changes` 已实现 90 天折叠整理（每条记录保留最新一行，旧游标
  仍可拉到最新状态）；`sync_ops` 幂等表仍无清理；冲突页已支持任务 / 笔记 / 收集箱按字段
  手动合并（白名单字段子集）；任务 / 笔记已支持**自动**字段级合并（两端改不同字段或收敛
  则桌面端自动缩窄补丁落库并 ack，见 07 §3.4；同字段两端改不同值、删除、收集箱、生活实体
  与缺基线 / 超大基线仍不自动合并；没有最后写入者覆盖）。）
- 远程动作通道没有手机端页面与目标目录（`id` 只能手填）；动作记录只在桌面内存（重启即丢），
  不做推送，手机轮询（2026-12-19 补记）。
- （2026-12-19 复核）远程动作已补上手机端页面与只读目录（21 号文档 §2.1 / §9）；动作记录只在
  桌面内存（重启即丢）、不做推送、手机轮询仍成立。
- 后台仅拉取依赖系统 WorkManager 调度：请求最小间隔 30 分钟只是下限，实际触发时间与存活率由
  系统/厂商决定（vivo 后台策略已有提醒不投递实证），未做真机验证；只 pull 不 push，后台期间的
  本机写入仍留在 outbox 等回前台同步（2026-12-19 记）。

## 变更记录

- 2026-11-08 首版：按桌面端文档分工建立手机端规范集，全部条目以当时代码为准。
- 2026-11-08 原型落轮：按 Stitch v2 原型补齐 8 屏 UI + 笔记数据层（schema v3）+ 4 Tab
  栈导航 + 通知动作开关；真机走查未执行，状态分区已相应拆分。
- 2026-11-08 配对落轮：新增 [06-pairing.md](06-pairing.md)；状态表把「配对/连接」移到已实现，
  数据同步仍明确未实现；补充 expo-camera、SecureStore 与明文 HTTP 偏差说明。
- 2026-11-08 原型归档：33 个导出变体按页面归组迁入 `prototypes/variants/`，v2 终版 11 屏
  归档到 `prototypes/final/`，新增画廊 `index.html` 与 `mapping.json`；`03-ui-spec.md`
  变更记录中的 `tmp/acceptance/stitch-mobile-prototypes/` 为生成期记录，归档后以
  `prototypes/` 为准。
- 2026-11-09 物理机扫码验证：配对与连接从「真机未走查」移入「已实现并在真机验证」；
  扫码配对、连接测试、强停重启后配对保持与扫描线动效均在 vivo V2323A / Android 16 上通过；
  数据同步仍未实现。证据 `tmp/acceptance/mobile-pairing-physical/`。
- 2026-11-09 任务同步落轮：新增 [07-sync.md](07-sync.md)；桌面 SQLite v43 变更日志与
  `/v1/changes`、`/v1/ops`，手机端 schema v4（`server_rev`、`sync_conflicts`），
  载荷 XSalsa20-Poly1305 加密；真机接收 4 / 发送 21 通过，冲突页真机复现并由「采用桌面端」
  解决；收集箱/笔记、后台同步、字段级合并仍为未实现。
- 2026-11-09 收集箱/笔记同步：桌面 SQLite v44 触发器覆盖 `notes` / `quick_capture_items`，
  手机 schema v5；笔记整篇同步、收集箱仅 `inbox`（handled/converted 为墓碑）、长笔记按体积
  分批；真机 APK 0.1.6（versionCode 13）完成 push/pull、handled 墓碑与恢复。后台同步、
  字段级合并与日志清理仍未实现。
- 2026-11-09 文件互传 v1：新增 [08-file-transfer.md](08-file-transfer.md)；桌面 SQLite v45
  `mobile_files`、`/v1/files` 分块端点、设置页文件列表；手机端 `expo-file-system` 58
  （文件选择/SAF 目录/FileHandle/预览）与文件互传页。协议级 20/20；vivo V2323A 真机完成
  640B 下载、54B 上传与删除清理，最终 APK 0.1.6/vc13 sha256 `6356f581…`。
- 2026-11-09 文件互传 UI 真机走查：底部固定操作区、方向分组、字节进度与分方向空态在
  vivo V2323A / vc18 复验；2.4MB 下载、640B 打开、20MB 上传（SHA-256 一致）与 100MB
  取消通过；修复取消竞态与 SAF 半成品清理。最终 APK 0.1.6/vc18 sha256 `605cbc8a…`，
  证据 `tmp/acceptance/file-transfer-ui/`。
- 2026-11-09 设备 Tab：配对/同步/文件互传/冲突/小组件/分享从设置页迁到一级「设备」Tab，
  底部 Tab 变为 5 个；设置页只留外观/提醒/本地数据/关于。文件行改为 13 种 View 自绘
  文件类型图标（不再写扩展名），类型决定形状、方向决定底色。真机 vc20/vc21 复验
  5 Tab、设备页、13 种图标与明暗主题；vc21 补齐入口文案后的空态。桌面端左侧导航
  新增「手机互传」页，设置页移除「手机与同步」。最终 APK 0.1.6/vc21（sha256 见验收报告）。
- 2026-11-12 状态矩阵更正：任务/收集箱/笔记同步与 `server_rev` 自 2026-11-09 起已实现
  并真机验证，原表遗留「未实现」条目以代码为事实源更正；新增 TLS v2 与 vitest 测试体系
  条目（真机复验未执行，如实标注）。
- 2026-11-12 双分支集成：`agent/mobile-stability-fix`（TLS v2）与 `agent/mobile-feature-dev`
  （分享接收 / 主屏小组件）合入集成分支。本条更正状态矩阵：小组件与分享接收从「未实现」
  移入「已实现并接入」（构建层 + 118 例自动化测试；真机运行时未验证）；测试数 93 → 118；
  后台同步与远程推送仍未实现。新增 [09-share-receive.md](09-share-receive.md)、
  [10-widget.md](10-widget.md)、[11-background-sync-design.md](11-background-sync-design.md)。
- 2026-11-12 安全文档收口：新增 [12-transport-security.md](12-transport-security.md)——把散落在
  06/07/08 的 TLS v2 要求收成单一索引（威胁模型、SPKI 信任锚、fail-closed 三入口、令牌与撤销、
  已知偏差、安全验收矩阵），明确真机复验未执行。文档地图同时补齐 09–12 条目。
- 2026-11-12 真机走查（vivo V2323A / Android 16，debug vc22 覆盖 vc21、数据完整）：分享冷/热启动、
  超长截断、确认落库 PASS；小组件 Provider/快照/配置页 PASS，落桌面被 vivo 桌面阻断；
  旧 v1 连接在五处界面统一显示「需重新配对」并拒绝发请求。修复 3 个真机缺陷（小组件偏好
  未读回、预览计数不同源、遗留连接显示「已同步」）与 1 个误导提示；测试 118→126。
- 2026-11-13 蓝青专业版 UI / IA 重构（本仓库多会话并行，本条只涉及 `apps/mobile`）：
  五栏改为 首页 / 任务 / 工作区 / 工具 / 我的；新增工作区页（项目空间/我的工作区、置顶工具、
  协作动态、文件集合）与工具页、我的页；收集箱、笔记、设备、设置保留原页面与数据，改为
  可返回的推送页；Token 换为用户锁定的蓝青色板。手机端仍无 `workspace_projects` 同步链路，
  项目空间与协作动态只做紧凑占位（无演示项目/成员/进度），不新增端点、迁移或同步协议。
  验证：tsc exit 0，vitest 171 例通过；Android 真机未执行（见 `tmp/acceptance/mobile-blue-cyan-ui/report.md`）。
- 更正（2026-11-13）：上条「Android 真机未执行」只反映代码落地时点；随后已用 v27/v28 验证包
  在 vivo V2323A 走查五栏、工作区、工具、我的与二级页。第二轮进一步整改任务页、占位与创建/
  项目卡交互，最终 `tsc` exit 0、vitest 178 例通过，`assembleRelease` exit 0；产物仍是
  debug 签名且 versionCode 21/0.1.6 落后于 app.json 的 24/0.1.7，不能作为正式发布包。
  证据 `tmp/acceptance/mobile-blue-cyan-ui/round2-report.md`。
- 2026-11-14 桌面端 Android 屏幕与控制：新增 [13-android-screen-control.md](13-android-screen-control.md)。
  从「Android 虚拟屏（实验）」MVP 升级为双模式（实体屏镜像/独立虚拟屏）会话服务：状态机与
  scrcpy 日志就绪判定、设备身份去重、可启动应用枚举与应用名记忆、窗口定位、截图、残留诊断、
  多屏实验开关；关闭不再持有全局锁等待。真机复验状态与限制见该文 §14（本轮无可用 ADB 设备，
  新增能力未冒充已真机通过）。
- 2026-11-14 移动端效率能力：新增 [14-capture-and-quick-entry.md](14-capture-and-quick-entry.md)。
  SQLite v6（`attachments` / `capture_stash`，append-only）、统一采集中心（拍照/相册/文件/
  文本/语音 + 暂存与幂等保存）、语音速记（AAC，本地无转写）、分享接收扩展为
  文本/图片/文件/多选（流式落私有目录 + 限额 + 逐项失败隔离）、4 个静态快捷方式与跳板
  Activity、前台自动同步（单飞/防抖/退避/仅 Wi-Fi 默认）与附件独立传送状态机。
  原 `ShareScreen` 删除，分享与快捷方式统一进入采集中心；`09` 的文本-only 描述以 14 为准，
  `11` 的「默认不自动」偏差在 14 §7.1 说明。自动化验证与真机/构建状态以
  `tmp/acceptance/mobile-efficiency/report.md` 为准。
- 2026-11-15 原型目录移除：按用户要求删除 `docs/mobile/prototypes/`（Stitch v2 终版 11 屏 +
  33 个导出变体，92 个文件 / 8.1 MB），移动端视觉基准统一为
  [design-refs/](design-refs/README.md) 的《开发效率中枢 · 蓝青专业版》概念稿。
  原型内容仅保留在 Git 历史中；本文件与 03/04 的历史条目不再指向该目录。
- 2026-11-16 开发者效率工具：工具页 10 个占位替换为 11 个真实入口（代码片段 / JSON /
  时间戳 / 文本编解码 / 正则 / 代码对比 / 图片压缩 / 取色器 / API 调试 / 项目资料 /
  GitHub 入口），SQLite v9 新增 `snippets` / `tool_requests` / `tool_resources`；
  入口全部默认隐藏并接入 `dev` 分类与工作台星标；系统分享新增按内容类型的快捷处理。
  API 调试真实发送**未批准**，只交付离线请求工作台，见
  [16-dev-tools-network-review.md](16-dev-tools-network-review.md)。构建与真机结果以
  `tmp/acceptance/mobile-dev-tools/report.md` 为准。
- 2026-11-16 工具产品整改：按「手机优先做更快/更方便/电脑不方便时也能完成的事」精简为
  5 个入口——常用片段、图片压缩、取色器、资料与链接、文本处理；API 调试 / 正则 /
  代码对比撤下普通入口，JSON / 时间戳 / 编解码并入文本处理，GitHub 并入资料与链接。
  工具页 IA 改为最近使用 / 常用操作 / 图片与素材 / 资料与内容 / 高级工具；旧工作台配置
  按 `LEGACY_ENTRY_ALIASES` 安全迁移，不改稳定 id、不删数据库。详见
  [15-workbench-entries.md](15-workbench-entries.md) §12，验收与构建状态见
  `tmp/acceptance/mobile-tools-product-remediation/report.md`。同日清理已登记构建缓存
  19.40GB 后，Release APK 构建成功（arm64-v8a，versionCode 66），已 `install -r` 到
  vivo V2323A（未清数据）；工具页五段 IA、文本处理、资料与链接、片段只读详情与图片压缩
  高级参数折叠已真机截图。该 APK 来自共享工作区、不是集成快照。2026-11-16 物理补验在用户同意
  临时关闭 TalkBack 后完成取色器端到端：加载 1600×1200 图，采样像素 1599,1199 得
  `#FEDB87`（rgb 254,219,135 / hsl 42,98%,76%），复制 toast「HEX 已复制」；TalkBack 原始设置
  已在 22:49 恢复。图片压缩选图成功（111.5KB），点击「开始压缩」后页面被外部操作切到工作区，
  未取得结果，物理压缩标记环境阻塞，待设备独占窗口复验。随后改用独立 Android 15 x86_64
  模拟器（960×1920/480 = 320dp）补验：取色 `#C8C6A0`、压缩 `111.5KB → 39.5KB` 并落盘
  40,476B JPEG、原图保留，暗色/大字体/搜索焦点回归通过；320dp 取色器底部按钮截断列为 P3。
  详见验收报告。
- 2026-12-14 发布链收口 + 文档扫描/语音转文字：新增
  [19-doc-scan-and-speech.md](19-doc-scan-and-speech.md)。三件事：

  1. **原生工程与 `app.json` 重新对齐**：`npx expo prebuild --platform android --clean`
     重跑后 `allowBackup` 回到 `false`，`SYSTEM_ALERT_WINDOW` / `READ_EXTERNAL_STORAGE`
     变为 `tools:node="remove"`，`build.gradle` 恢复
     `signingConfigs.release` 环境变量分支（`TASKDOCK_UPLOAD_STORE_FILE` 等 3 处）；
     版本升到 0.1.21 / vc69。**`app.json` 改动后必须重跑 prebuild**，
     规则与静态核对表见 [05-build.md](05-build.md) §8.5。
  2. **文档扫描**：`src/domain/scan/corners.ts` 纯几何函数 + `TaskDockMedia.warpQuadAsync`
     透视校正 + `QuadCropOverlay` 四角拖动 + 编辑页第三模式（25 + 4 例单测）。
  3. **语音转文字**：新模块 `modules/speech-recognition`（系统 `SpeechRecognizer`，
     13+ 可纯离线，`<queries>` 声明识别服务），采集页语音改为「录音保存 / 转成文字」双模式。
     14 号文档同步更正（§3 透视校正、§4 双模式、§8 表格拆行：多图导 PDF 实为已实现）。

  验证：`tsc --noEmit` exit 0；`vitest` 105 文件 / 1172 例通过；
  `:media-store` 与 `:speech-recognition` 的 `compileDebugKotlin` BUILD SUCCESSFUL。
  **真机全程未执行**（无 ADB 设备），扫描与识别的真机场景标注未验证。
- 2026-12-14 手机投屏 3A（手机推流 → 桌面窗口）：新增
  [20-cast-streaming.md](20-cast-streaming.md)。手机端第 12 个模块 `modules/cast-stream`
  （`MediaProjection` + `ImageReader` + JPEG + TLS 帧流 + `mediaProjection` 前台服务），
  桌面端 `mobile_sync::cast`（票据签发/核销、独立监听端口 = 手机接入端口 + 1、帧事件），
  桌面 UI 在「手机互传」新增第三个功能区「手机投屏」。`AGENTS.md` §1.1 把这条前台服务
  写成了**唯一允许的例外**并限定边界（仅 `mediaProjection`、用户显式开始、通知可停止、
  断开即停、不保活重连）。验证：`tsc --noEmit` exit 0（移动端）；
  `vitest` 106 文件 / 1184 例通过（移动端，+1 文件 12 例）；
  `:cast-stream:compileDebugKotlin` BUILD SUCCESSFUL；桌面 `cargo check` EXIT 0；
  `tests/mobile_cast_protocol.rs` 6 例、`tests/mobile_tls_shutdown.rs` 1 例通过，
  前端两组件测试 9 例通过。验收中修掉两处：端口推导补上「跳过手机接入默认端口 47822」
  （原先 47820+1/2 会落到 47822），以及 `spawn_supervisor` 加 `AppHandle` 后集成测试
  编译失败（改成 `CastEmitter` 闭包 + 泛型，测试用 `MockRuntime`）。
  验收报告：`tmp/acceptance/mobile-cast-3a/report.md`。
  **真机与 30 分钟长连未执行**（`adb devices` 为空），锁屏/切后台/Wi-Fi 断开/桌面重启
  全部标 ENVIRONMENT BLOCKED。
- 2026-12-14 远程动作通道 S4.1（手机让桌面做事）：新增
  [21-remote-actions.md](21-remote-actions.md)。桌面 `mobile_sync::remote_actions`
  （白名单四个动作 + 参数校验 + 幂等 + 每设备 20 次/分钟限流 + 内存动作表 + 状态机 +
  `security_audit_log` 留痕），路由 `POST /v1/actions`、`GET /v1/actions/{id}`，
  宿主在 `lib.rs` 接 `AppActionHost`（走既有命令层，不新开端口）。
  手机端 `src/features/actions/`（`types` / `validate` / `service`，17 例），**本刀不出页面**。
  验证：桌面 `cargo check` EXIT 0；`tests/mobile_remote_actions.rs` **11 例通过**；
  手机端 `tsc --noEmit` exit 0、`vitest` **107 文件 / 1201 例全过**。
  注意：本机有运行中的 `task-dock.exe` 占着 bin 产物，`cargo test --test …` 无法刷新，
  测试二进制是手工 `rustc` 编的（见验收报告 §2），下次需用标准命令复核。
  **真机未验**（连点幂等、429、503、剪贴板落库全部 ENVIRONMENT BLOCKED）。
  验收报告：`tmp/acceptance/mobile-actions-s4-1/report.md`。
- 2026-12-19 三板块状态评审（数据同步 / 便捷功能 / 远控）：按代码逐条核对并写入
  「当前状态 → 2026-12-19 三板块状态评审」（含文件行号证据与缺口清单）。补注矩阵三条：
  远程动作通道只有桌面通道 + 手机服务层（无 UI 调用点、无目录接口、entryRegistry 的
  `workflow` / `scene-workspace` 仍标 unavailable）、投屏 3A 为单向画面、新增「生活实体
  同步」行；已知限制补「远程动作无手机端页面与目标目录」。复核：全仓无
  `DELETE FROM sync_changes`；手机端无后台调度依赖。测试实测（2026-12-18 夜）：
  `npx tsc --noEmit` exit 0；`npx vitest run` 107 文件 / 1201 例全过（106s）。未改业务代码。
- 2026-12-19 P0 落地：远程动作面板（S4.2）。桌面新增 `GET /v1/catalog` 只读目录
  （`mobile_sync/server/catalog_routes.rs` + `tests/catalog.rs` 3 例）；手机端新增
  `RemoteActionsScreen`（工作流运行/取消、场景进入、剪贴板推送）、`fetchCatalog` /
  `parseCatalog` / `newIdempotencyKey`；`entryRegistry` 的 `workflow` / `scene-workspace`
  改为可用并落到 `remote_actions`（28 可用 / 5 暂不可用），`DeviceScreen` 新增入口；
  同步更新 [21-remote-actions.md](21-remote-actions.md)（新增 §2.1、§9、§10、§11）与
  [15-workbench-entries.md](15-workbench-entries.md)。定向 vitest 4 文件 / 89 例通过，
  桌面目录测试 3 passed（`TASK_DOCK_TEST_MANIFEST=1`）；手机端全量 vitest 108 文件 / 1214 例全过，
  验收报告 `tmp/acceptance/mobile-remote-actions-panel/report.md`；**真机未验证**（无设备在位）。
- 2026-12-19 P1-①：同步变更日志 `sync_changes` 90 天保留期整理。新增
  `src-tauri/src/mobile_sync/retention.rs`（折叠超过 90 天的中间历史，每条记录保留最新一行
  含墓碑；游标 / `rev` / push `base_rev` 语义不变，协议与手机端零改动），`lib.rs` 启动时
  `spawn_retention_worker`（立即一次 + 每 24h，与开关无关）。单测 4 例通过
  （`TASK_DOCK_TEST_MANIFEST=1 cargo test --lib mobile_sync::retention`）；同步更新
  [07-sync.md](07-sync.md)（§1、§3.5、§5、§11）、[01-architecture.md](01-architecture.md) 顶部说明
  与本 README（矩阵 `server_rev / 墓碑日志` 行、已知限制、评审节 §6）。`sync_ops` 仍无清理；
  字段级合并与 WorkManager 后台同步仍未做。
- 2026-12-19 P1-②：冲突页「按字段合并」（任务 / 笔记 / 收集箱）。新增
  `apps/mobile/src/db/conflictMerge.ts`（`readConflictMergePreview` / `resolveConflictWithMerge`，
  白名单字段子集；合并写回本机、`server_rev` 对齐桌面端 `rev` 后重新入队 `update`），
  `ConflictScreen` 增加展开面板与逐字段本机/桌面端二选一、「应用合并并重新发送」；
  `db/sync.ts` 仅导出 `takeConflictInTx` / `requeueCurrentVersion` 供复用。协议与桌面端零改动。
  新增 `conflictMerge.test.ts` 7 例、`conflictScreenMerge.test.ts` 2 例；`npx tsc --noEmit`
  exit 0；全量 vitest **110 文件 / 1223 例全过**（改前 108 / 1214）。同步更新
  [07-sync.md](07-sync.md)（§4.4、§5 第 2 条、变更记录）、[01-architecture.md](01-architecture.md)
  顶部说明与本 README（矩阵、已知限制、评审节 §7）。生活实体按字段合并与自动消解仍未做；
  真机未验证。
- 2026-12-19 P1-③：后台仅拉取周期同步（opt-in / 默认关闭）。新增
  `src/lib/sync/backgroundPull.ts`（开关 kv、`decideBackgroundPull`、调度器注册）、
  `src/lib/sync/backgroundTask.ts`（`runBackgroundPull` / `syncBackgroundPullSchedule` /
  `registerBackgroundPullTask`，`expo-background-task` + `expo-task-manager`，30 分钟周期）、
  `engine.ts` 的 `pullOnlyNow`（只 pull、不动 outbox）、`SyncScreen` 开关、`syncConnection`
  配对/解除后重排注册、`index.ts` 入口定义任务。新增依赖 `expo-background-task ~58.0.15`、
  `expo-task-manager ~58.0.16`（传递 `unimodules-app-loader`，约 454 KB；Gradle
  work-runtime-ktx:2.10.5）；`app.json` 加插件；`AGENTS.md` 新增 §1.2 边界例外并登记依赖；
  更新 [11-background-sync-design.md](11-background-sync-design.md) §6 与状态、
  [07-sync.md](07-sync.md) §4.6 / §5 / 变更记录、[01-architecture.md](01-architecture.md) 顶部。
  测试：`backgroundPull.test.ts` 6 例、`backgroundTask.test.ts` 7 例、`engine.test.ts` +2 例；
  `npx tsc --noEmit` exit 0；全量 vitest **112 文件 / 1238 例全过**（改前 110 / 1223）。
  `npx expo prebuild --platform android --clean --no-install` 成功；Gradle
  `:app:processDebugMainManifest` 与 `:app:compileDebugKotlin` BUILD SUCCESSFUL。
  **真机系统唤醒/存活率、未构建 APK（ENVIRONMENT BLOCKED）**；验收报告
  `tmp/acceptance/mobile-background-pull/report.md`。
- 2026-12-19 P1-④：自动字段级合并 / 自动冲突消解（任务 / 笔记）。手机端新增
  `apps/mobile/src/db/outboxBase.ts`（归一化、改动字段基线、32KB 上限）；
  `taskUpdate.ts` / `tasks.ts`（status、advance）/ `notes.ts` 入队附带 `base_fields`；
  `db/sync.ts` 的 `buildPendingOps` 合并基线并随 `Op.base_fields` 发送；协议 `Op.base_fields`
  可选字段。桌面端 `SyncOp.base_fields`（serde default 向后兼容）+ `auto_merge_patch`
  三方比较：异字段 / 收敛自动缩窄补丁落库并 ack，同字段异值 / 删除 / 缺基线仍
  `revision_mismatch`。测试：`autoMergeBaseFields.test.ts` 12 例；`npx tsc --noEmit` exit 0；
  全量 vitest **113 文件 / 1250 例全过**（改前 112 / 1238）；桌面端新增单测 7 例通过。
  同步更新 [07-sync.md](07-sync.md)（§3.4、§4.3、§4.4、§5、变更记录）、
  [01-architecture.md](01-architecture.md) 顶部与本 README（矩阵、已知限制、评审节 §9）。
  收集箱 / 生活实体自动合并仍未做；真机未验证。验收报告
  `tmp/acceptance/mobile-auto-field-merge/report.md`。
