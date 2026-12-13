# 手机同步（任务、收集箱、笔记与生活数据）

> 本文维护局域网增量同步协议、回执和冲突决策。配对与连接见 [06-pairing.md](06-pairing.md)。传输约束见 [12-transport-security.md](12-transport-security.md)。

## 1. 范围

| 已实现 | 未覆盖 |
|---|---|
| 任务 pull（桌面 → 手机）与 push（手机 → 桌面），前台自动同步与网络偏好 | 后台常驻同步 |
| 收集箱 pull/push（仅 `inbox`；handled/converted 视为墓碑） | 字段级三方合并、自动冲突消解 |
| 笔记 pull/push（整篇标题 / 正文 / 置顶 / 收藏） | 墓碑保留期与日志清理（当前无限增长） |
| 复合游标 `seq`、服务端版本 `rev`、本地 `server_rev` | 笔记的任务 / 工作现场关联同步（桌面字段保留，不下发） |
| 冲突检测、冲突落库与手机端「采用桌面端 / 保留本机」 | 跨网业务同步 |
| 生活商品、事件、明细、票据关联及依赖延后处理 | 文件字节不走此队列 |
| 删除墓碑（桌面硬删除或收集箱已处理 → 手机软删除） | iOS |
| `op_id` 幂等（重放只 ack）、长笔记按体积分批 | |

同步有两条入口：手机「同步」页点「立即同步」（解析式手动），以及**仅前台**的自动同步
（业务写入提交后 8 秒防抖、回到前台/冷启动各检查一次，受 5 分钟最小间隔与 30–300 秒
退避约束，退后台立即取消所有待执行调度）。两条入口共用 `engine.syncNow()` 单飞。
配对成功不等于已同步，首次同步会把桌面现有任务 / 笔记 / 收集箱条目作为基线拉下来。

文件互传是同一配对通道上的独立协议（不进入 `sync_changes`，不使用 pull/push 游标），
端点、分块与存储见 [08-file-transfer.md](08-file-transfer.md)。

## 2. 传输与加密

> 2026-11-12 起传输为 **TLS-only（协议 v2）**：桌面端自签证书 + schannel，无明文回退；
> 手机端按二维码里的 SPKI SHA-256 指纹固定桌面端身份（详见
> [06-pairing.md](06-pairing.md) §5.1）。以下加密层保留为第二层：

业务字段在 TLS 之内还有一层端到端信封加密：

1. 配对时桌面端只保存 `token_hash = SHA-256(token)`（hex）；手机端令牌在 SecureStore。
2. 两端各自计算同步密钥：
   `key = SHA-512("taskdock-sync-v1:" + token_hash_hex)[0..32]`。
   手机端用 `expo-crypto` 现算 SHA-256，再经 `tweetnacl` 的 SHA-512；桌面端用 `sha2`。
3. 信封：`{ "v": 1, "n": "<base64 24B nonce>", "d": "<base64 ciphertext>" }`。
   明文是 `{"aad": "<方法|路径>", "data": ...}`；AAD 不匹配时解密直接失败，
   防止把 pull 密文重放到 push。
4. 鉴权仍是 `Authorization: Bearer <token>`；撤销/过期返回 401。

边界（可信局域网假设）：

| 风险 | 现状 | 说明 |
|---|---|---|
| 同网段嗅探业务正文 | **已加密（TLS + 信封双层）** | TLS 元数据（端点/大小/时间）仍可见 |
| 数据库泄露 | 哈希即 KDF 输入 | 拿到 `token_hash` 可解密历史密文，但无法反推令牌、不能通过 Bearer 鉴权；独立 sync_key 为后续增强项 |
| 中间人替换桌面端 | **已消除（扫码路径）** | 二维码携带 SPKI SHA-256，手机端从首个字节起固定；手动输码首轮为首用信任（见 06 §5.1） |
| 重放到另一端点 | AAD 阻止 | 同端点重放：pull 只读；push 由 `op_id` 幂等 |
| 公网暴露 | 默认关闭，只绑局域网 IPv4 | 不要把端口映射到公网 |

## 3. 桌面端

### 3.1 变更日志（SQLite v43 + v44）

```sql
sync_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,
             entity, id, deleted, changed_at)
sync_ops(op_id PRIMARY KEY, device_id, applied_at)
```

- v43 建表并覆盖 `tasks`；v44 追加 `notes`（entity=`note`）与 `quick_capture_items`
  （entity=`capture`）的 INSERT/UPDATE/DELETE 触发器，命令层与内部 SQL 都无需改；
  `seq` 即该记录的同步版本号，`rev` 是「该记录最新一条变更的 seq」。
- 删除没有软删除列，DELETE 触发器写墓碑（`deleted=1`）。
- 迁移时回填基线：全部任务、全部笔记、仍在 `inbox` 的收集箱条目；已 handled/converted
  的条目不入基线。
- 收集箱状态改为 handled/converted 时仍记录更新，pull 读取时映射为墓碑——手机端只保留
  `inbox` 条目，处理完的条目从手机列表消失。
- `sync_changes` / `sync_ops` 属于本机同步状态：备份只写空 section，恢复忽略
  （`backup::is_local_transient_table`）。

### 3.2 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/changes?since=<seq>&limit=500` | 响应加密；`cursor` 为最后一条 seq |
| POST | `/v1/ops` | 请求/响应均加密；`{device_id, ops}` → `{ack, conflicts}` |

- 请求体上限 **1MB**（单条笔记正文上限 20 万字符，中文约 600KB），单批最多 100 条 op；
  Bearer 令牌鉴权并刷新 `last_seen_at/last_ip`。
- `since` 非法按 0；`limit` 限制在 1–500。
- push 在单事务内：`op_id` 幂等 → 版本比较 → 写入/墓碑 → 记 `sync_ops`。
- 未知实体跳过但推进游标，便于未来扩展。

### 3.3 字段映射（任务）

| 桌面 | 手机 | 规则 |
|---|---|---|
| `priority` 0–3 | `priority` 0–3 | 原样；桌面新建默认 2，手机默认 0 |
| `category` 非空字符串 | `category` 或 null | 空串 ↔ null |
| `tags` JSON 文本 | `tags: string[]` | 解析/序列化 |
| `due_at`/`remind_at` ISO | `dueAt`/`remindAt` epoch ms | RFC3339 ↔ 毫秒 |
| `advance_minutes` 0 表示不提醒 | `advanceMinutes` null | 0 ↔ null |
| `recurrence_rule_id` → `recurrence_rules` | `recurrenceRule` JSON | 展开为 freq/interval/by_weekday/by_monthday/by_setpos/anchor；`until` 暂不下发 |
| 硬删除 | `deleted_at` 软删除 | 墓碑 |

push 的补丁键使用手机 camelCase（`title/description/status/priority/category/tags/dueAt/
remindAt/advanceMinutes/recurrenceRule/completedAt/createdAt`），三态语义：
键缺失 = 不改，`null` = 清空，有值 = 写入。

### 3.3.1 字段映射（笔记）

| 桌面 `notes` | 手机 | 规则 |
|---|---|---|
| `title` | `title` | 原样；上限 200 字符 |
| `content` | `body` | 协议字段名为 `body`，上限 20 万字符 |
| `pinned` 0/1 | `pinned` boolean | |
| `favorite` 0/1 | `favorited` boolean | |
| `created_at` / `updated_at` ISO | `createdAt` / `updatedAt` epoch ms | |
| `revision` | 不下发 | 桌面并发编辑检测；同步更新会 `revision + 1` |
| `task_id` / `workspace_id` / `source_capture_id` | 不下发 | 手机端无对应字段；push 更新不触碰这些列 |
| 硬删除 | `deleted_at` 软删除 | 墓碑 |

### 3.3.2 字段映射（收集箱）

| 桌面 `quick_capture_items` | 手机 | 规则 |
|---|---|---|
| `id` / `client_id` | `id` / `clientId` | `client_id` 唯一索引继续做幂等键 |
| `content` | `content` | 上限 4000 字符；手机端本地先拦截超限 |
| `kind` | `kind` | 桌面五种 kind 原样下发；手机 UI 统一按纯文本展示 |
| `created_at` / `updated_at` ISO | `createdAt` epoch ms | 手机没有 `updated_at` 列 |
| `status != 'inbox'` | 墓碑 | handled/converted 不在手机展示 |
| 硬删除 | `deleted_at` 软删除 | 墓碑 |

### 3.4 冲突

- push 的 `base_rev` 必须等于该记录最新 `seq`；否则返回
  `{reason: "revision_mismatch", server_record}`，**不落库、不覆盖**。
- 记录不存在且 `base_rev>0` → `record_missing`；不存在且 `base_rev=0` → 创建。
- 本地删除与服务端修改同时发生：同样按版本冲突处理，墓碑不会静默吞掉远端新内容。
- 笔记的桌面 `revision` 与同步 `seq` 是两套版本：桌面编辑器仍用 `revision` 防覆盖；
  同步 push 只比较 `seq`，更新时递增 `revision`，避免桌面编辑器用旧 revision 静默覆盖。

## 4. 手机端

### 4.1 数据库 v5

- `tasks.server_rev`（v4）、`notes.server_rev`、`captures.server_rev`（v5）：
  桌面端最后一次下发的版本号；本地编辑入 outbox 时作为 `base_rev`。
- `sync_conflicts(op_id, entity, target_id, reason, server_json, created_at)`。
- 迁移时把旧 outbox 的 `base_rev` 从本地 `rev` 改写为 `server_rev`（从未同步过为 0），
  避免历史积压操作在首次同步时被误判为冲突。
- 收集箱的软删除与转任务现在也 `rev + 1`，base_rev 使用 `server_rev`（v5 一并修正）。
- 游标与最近结果存 `kv`：`sync.cursor.v1`、`sync.last_result.v1`。
- 解除配对时清空游标/冲突、把三种实体的 `server_rev` 与 outbox `base_rev` 归零，
  避免换一台桌面端后沿用不可比的旧版本号。

### 4.2 pull

- 按页拉取（500/页，最多 10 页）；按顺序应用。
- 首次拉取时，任务、笔记和收集箱遇到本机待发或发送失败的记录会暂缓应用。手机继续处理后续页，
  但将持久游标留在首个受阻页之前。所有批次发送成功后，从该处再拉取，按 `sync_changes.seq`
  略过本轮已处理的记录。内存只需额外保存最多 5,000 个序号。中断后按保留的游标重新拉取。
- 未决冲突不会阻塞其他记录推进游标。收到更新的桌面版本或墓碑时，只更新该条普通冲突里的
  桌面快照，本机内容和冲突数量不变，旧版本重放也不会回退快照。生活记录另用
  `life_sync_deferred` 持久化延后项，待依赖满足后重放。
- 墓碑只软删除本地副本（`deleted_at`），不写 outbox；收集箱 handled/converted 走同一路径。
- 应用到 `server_rev` 比本地旧的变更时跳过，避免分页重放回退版本。
- 收集箱插入前检查 `client_id` 唯一索引；撞到另一条本地记录时跳过而不是覆盖。

### 4.3 push

- outbox 按「实体 + `target_id`」合并。同一条记录的多次编辑只发一个 op，
  按插入顺序取首行 `base_rev` 和末行 `op_id`。原样重试沿用同一幂等键，追加编辑后换键。
  桌面端若已提交旧版本但回执丢失，新版本仍需通过版本检查，必要时进入冲突页。
- 本地已删除、收集箱已转任务（`promote`）→ `deleted: true` 的 op；
  否则发送当前完整字段补丁（笔记：title/body/pinned/favorited/createdAt；
  收集箱：clientId/content/kind/createdAt）。
- 按条数（50）与 UTF-8 体积（约 700KB）分批 push；服务端上限 1MB。
- ack：清理本批的 outbox；冲突：本批 outbox 行置 `state='conflict'` 守卫（不删除）
  并写 `sync_conflicts`——后续 pull 继续跳过该记录，本地未决版本不会被覆盖，
  直到用户在冲突页处理（2026-11-12 修复，见变更记录）。
- 手机端只按本批合并时记录的 outbox 主键集合结算 `pending`、`failed` 行。
  同毫秒写入、时钟回拨后写入的新行和仍有冲突记录的守卫行都保留。主键集合只留在本机。
  解除配对后可能残留已无冲突记录的旧守卫。它不会自动发送给新设备，只有同一实体和记录的
  后续本机写入得到确认且该目标仍无冲突记录时，才随这次确认一并解除。
- push 成功后立即再 pull 一次。没有待处理的本地写入且新版本已拉到时，服务端新 `rev` 落回
  `server_rev`。重放同样受 10 页上限约束，若本轮恰好读满 5,000 条且还有新日志，下次同步续取。
  如果用户在发送期间继续编辑，保留新内容与原 `base_rev`。回执未给出本次写入对应的服务端版本，
  因此下一次发送可能提示版本冲突，不能用此时服务端的最新版本自动替用户确认。

### 4.4 冲突页

- 同一实体和记录的普通冲突只展示最新一条。若桌面快照在页面打开后变化，旧卡片的两种选择
  都会被拒绝，并提示重新打开冲突页再决定。同名商品关联独立处理。
- 选择「采用桌面端」时，若本机还有后续编辑，会保留双方并提示先重新同步或选择保留本机。
  桌面版本与冲突清理在同一事务内提交，应用失败时保留原有冲突。
- 选择「保留本机」时，按当前本机整条内容或删除状态合并该记录的待发操作，
  使用所选冲突的桌面版本作为 `base_rev` 重新发送。若期间桌面端又改过，会再次产生冲突。
  桌面已永久删除、手机仍保留的任务或笔记按新建契约使用 `base_rev=0`，手机本地仍记录墓碑
  版本以防旧日志回退。收集箱已处理和生活记录软删除沿用各自的既有语义。
- 不自动合并、不使用「最后写入者覆盖」。

### 4.5 在途请求按配对隔离

- [同步引擎](../../apps/mobile/src/lib/sync/engine.ts) 只在同一配对内合并并发请求。首次读取、发包与重试、落地、游标、推送回执、最近结果和在线状态都按[本机配对代号](06-pairing.md)检查。短队列只串行本机操作与发包起点，网络等待不占用队列。解除或重新授权后，已取消请求即使返回也不能给新配对结算。
- [自动同步状态](../../apps/mobile/src/db/autoSyncState.ts) 将成功时间、失败次数、下次尝试时间和 `sync.auto.pairing_id` 一起写入已有 kv。其他配对的计时不会阻挡当前配对。旧记录没有归属键时沿用旧计时。编辑防抖不会撤销到期重试。
- [同步页](../../apps/mobile/src/screens/SyncScreen.tsx) 的探活、手动同步和附件反馈须仍对应发起连接。旧结果不会覆盖当前状态。自动和手动[附件发送](../../apps/mobile/src/lib/sync/attachmentTransfer.ts)在读取开关、等待本地文件及上传时均保持原配对。中途换配时停止后续传输，对本次认领中的附件按失败可重试处理。远端已经接收的数据不能靠取消请求撤回，不得在新连接清理另一台电脑的文件。
- 数据库表和远程协议不变，新增元数据和 kv 归属字段允许缺省。回退旧客户端前应停止在途同步并确认待发队列，旧客户端没有代号隔离。跨连接回归入口为 [引擎](../../apps/mobile/src/lib/sync/__tests__/engineConnection.test.ts)、[屏幕](../../apps/mobile/src/screens/__tests__/syncScreenConnection.test.ts)和[附件](../../apps/mobile/src/lib/sync/__tests__/attachmentConnection.test.ts)。

## 5. 已知限制与风险

1. **元数据仍可见**：TLS 不隐藏端点、请求大小与时间；敏感正文在 TLS 与信封双层密文内。
2. **冲突是整条记录级**：没有逐字段合并；用户选择一端。笔记冲突同样以整篇为单位。
3. **日志无清理**：`sync_changes` 随写操作增长；90 天保留期与清理任务未实现。
4. **无后台同步**：只有前台自动同步与手动同步；退到后台不会发起任何网络请求，
   后台期间的本地写入留在 outbox，回到前台补一次。Android 后台任务/前台服务仍未实现
   （A3 设计见 [11-background-sync-design.md](11-background-sync-design.md)）。
5. **笔记关联不同步**：桌面 `notes.task_id` / `workspace_id` / `source_capture_id`
   不下发也不被 push 覆盖；手机端暂无对应关联 UI。
6. **收集箱是单向状态机**：手机只展示 `inbox`；桌面标记 handled/converted 后手机删除本地副本。
   若桌面把状态改回 `inbox`，下一次 pull 会重新恢复该条目（服务端 seq 更新）。
7. **收集箱 4000 字符上限**：手机端在本地拦截超限内容，避免推上去变成 `invalid_patch`。
8. **设备去重依赖手机端标识**：新客户端发送安装级 `device_uid`，同一安装重新配对会替换
   旧授权；旧客户端不传该字段时仍会新增记录，需要手动撤销。
9. **历史记录未按桌面数据库分区。** 当前隔离覆盖在途操作。直接换到另一桌面库后，新轮次仍可能读取先前积压的待发记录，同 ID 的旧高版本也可能挡住新库低版本。解除重配会重置部分版本，但不会判断旧内容应归谁。切换前应先在原连接核对未发内容和冲突。禁止把清游标、全量重放或重置所有版本当作无损迁移。

## 6. 验收证据（2026-11-09）

| 项 | 通道 | 结果 |
|---|---|---|
| Rust 同步单测（加密/AAD、触发器、pull 游标、push 创建/幂等/冲突/墓碑） | A | **7/7 PASS** |
| 跨语言加密向量（tweetnacl → Rust 解密） | A | PASS |
| 手机端 crypto 模块独立测试（KDF、双向信封、AAD 拒绝） | A（esbuild + Node） | PASS |
| 手机端类型检查 | A | `npx tsc --noEmit` exit 0 |
| 协议级 pull/push（Node 加密客户端 → 隔离桌面端） | C（真实监听） | 基线 4 条、创建 ack、重放幂等、冲突不覆盖、墓碑删除 PASS |
| 手机端真实同步（vivo V2323A，Release APK） | D | 接收 4、发送 21、待发送 0；桌面端任务 4→22、`sync_ops=21`、`last_seen_at` 刷新 |
| 手机端冲突页真机复现 | D | PASS：手机完成任务、桌面改名后同步得到 1 条冲突；冲突页显示两端版本，「采用桌面端」后标题/状态回到桌面版本、冲突清空 |
| 笔记 push（手机 → 桌面） | D | PASS（0.1.6/vc13 真机）：手机待发送 16→0，实际发送 9 条 op；桌面 `notes` 出现「巧 review」，正文完整 |
| 收集箱 push（手机 → 桌面） | D | PASS：桌面 `quick_capture_items` 出现「Z」「B」，`status=inbox`、client_id 保留 |
| 笔记 pull（桌面改 → 手机） | D | PASS：桌面改标题为「巧 review（桌面改）」后手机同步，笔记页标题与 revision 更新；再改回「巧 review」并同步还原 |
| 收集箱 handled → 手机删除 | D | PASS：桌面把 Z 标为 handled，手机同步后收集箱只剩 B；桌面改回 inbox 后同步，Z 重新出现 |
| 收集箱 / 笔记协议级（导出/映射/冲突/墓碑） | A/C | PASS：基线只含 inbox、note content→body、冲突 server_record、handled 墓碑、client_id 重名拒绝 |
| 笔记冲突页（真机） | D | PASS：手机改正文 + 桌面改标题 → 同步得 1 条冲突；冲突页标「笔记 · 桌面端版本 39」，采用桌面端后手机标题更新、桌面 `revision` 不变 |
| 收集箱冲突页（真机） | D | PASS：手机删「B」+ 桌面改内容 → 冲突页标「收集箱 · 桌面端版本 40」；采用桌面端后本地条目恢复为桌面内容 |
| 收集箱 4000 字拦截（真机） | D | PASS：粘贴 4016 字保存提示「收集箱内容不能超过 4000 字」，列表不变、`outbox` 无新增 |
| 解除配对后版本清零（真机） | D | PASS（2026-11-09 20:00–20:12）：解除后「未配对」、待发送仍为 1（outbox 保留）、上次接收清空；重新配对后首次同步 **接收 39（全量基线）+ 冲突 1**（笔记 `base_rev=0` vs 服务端 44）、采用桌面端后收尾。若未清零，`base_rev=44` 会直接 ack 而不是冲突 |
| 后台/自动同步 | — | 未实现 |

证据（v1.1）：`tmp/acceptance/mobile-sync-v2/`（真机截图、协议脚本与结果、APK sha256）。
APK 0.1.6（versionCode 13）sha256 `ad349b80d657f7f8c031052dcfb123180d20723e61ed94e2c83513742c922a28`。

## 变更记录

- 2026-11-09 首版：任务 pull/push、加密信封、v43 变更日志、v4 手机 schema、冲突页与
  真机同步验证；明确收集箱/笔记、后台同步、日志清理与字段级合并未实现。
- 2026-11-09 v1.1：v44 变更日志覆盖 `notes` / `quick_capture_items`；手机 schema v5；
  笔记与收集箱双向同步、handled/converted 墓碑、长笔记分批、收集箱 4000 字本地拦截；
  真机验证 push/pull/墓碑与恢复。后台同步与日志清理仍未实现。
- 2026-11-09 文件互传 v1 作为同通道独立协议加入：v45 `mobile_files`、分块加密与
  AAD、桌面/手机文件页；不改变本文件的 pull/push 契约，详见
  [08-file-transfer.md](08-file-transfer.md)。
- 2026-11-09 补真机验证（v1.1 范围）：笔记冲突页与收集箱冲突页在物理机复现并「采用桌面端」
  解决；收集箱 4000 字由真机粘贴 4016 字触发本地拦截且不落库。解除配对后的版本清零仍未
  执行（需桌面端配对码），从「未验证」保持原状。
- 2026-11-09 解除配对真机验证：解除后重配同一桌面端，首次同步接收 39 条全量基线并让
  1 条遗留笔记 op 命中 `revision_mismatch`，证明游标与 `server_rev/base_rev` 均已清零；
  「采用桌面端」后冲突清空、待发送 0。设备上的 APK 在 19:59:40 被并行会话以同版本
  （0.1.6/13）覆盖安装，同步代码来自同一工作树。配对新设备时 vivo 输入法会把地址里的
  `.` 转成 `。`、且漏字符，需人工修正后再提交。
- 2026-11-12 **传输硬切 TLS（协议 v2）**：与配对同一监听改为 TLS-only；业务数据为
  「TLS + XSalsa20-Poly1305 信封」双层加密；本文原「局域网 HTTP」偏差已消除。
  同步密钥与信封格式不变（`api_version` 1→2，旧 APK 需升级并重新扫码配对）。
- 2026-11-12 正确性修复（复现测试先行）：① 删除墓碑补上 rev 比较，旧墓碑不再覆盖
  较新记录；② push 冲突改置 outbox `state='conflict'` 守卫，冲突未决期间 pull 不再
  静默覆盖本地版本（原实现冲突即清 outbox，引擎的再 pull 会用服务端版本覆盖本地，
  「保留本机」实际无本机可保留）；③ pull 落地后触发一次系统提醒对账，桌面端改动
  的提醒时间在手机通知里生效。outbox `state` 新增 `'conflict'` 值（TEXT 列，无迁移）。
  新增 vitest 自动化测试 93 例（node:sqlite 真实 SQL harness），覆盖 pull/push/冲突/
  幂等/迁移/文件分块/引擎端到端；真机回归 **未执行**（本机无真机连接）。
- 2026-11-12 集成审计补充：同步入口增加指纹 fail-closed（缺 SPKI 指纹直接拒绝并提示
  重新配对，不再静默降级为首用信任）；测试总数在集成后为 118 例（同步 95 + 小组件/
  分享 23），`npm run typecheck` 通过；真机复验仍未执行（无连接设备）。
- 2026-11-23 同步触发边界修复：所有业务写入（任务/笔记/收集箱/生活记录）统一在事务提交后
  经 `db/localWrite.ts` 发出一次变更信号，空补丁/幂等命中/回滚不发；自动同步退后台取消
  防抖与重试、执行前复查前台与开关，回前台按 outbox 实际条数补一次，冷启动显式检查一次。
  页面失效条件改为 `applied + deleted + deferred + conflicts`，纯拉取无变化不刷新。
  单测覆盖见 `src/lib/sync/__tests__/autoSyncScheduler.test.ts`、
  `src/db/__tests__/localWriteNotification.test.ts`。
- 2026-12-12 修复按时间戳结算会误删并发编辑、复用最早操作 ID 会把旧回执算作新编辑成功的问题。
  任务、笔记、收集箱和生活记录共用本批成员结算规则。沿用现有表与线上协议，无需迁移。
  升级时若旧客户端已发送多行合并操作却未收到回执，改用末行 ID 后可能出现一次版本冲突。
  同步修复在途编辑遇到冲突时重复使用旧版本、未写入却提示已采用桌面版本的问题，见 §4.4。
  回归覆盖见 `src/db/__tests__/sync.test.ts` 和 `src/lib/sync/__tests__/engine.test.ts`。
- 2026-12-12 回执丢失后原样重试只会收到幂等确认，桌面不会再次写变更日志。此前手机可能在首次
  拉取时跳过该记录却推进游标，后续无法读回最新版本。现按 §4.2 保留重放位置，分页上限和线上
  协议不变。旧版本已经跳过且游标已推进的历史记录不会被自动回退重扫。
- 2026-12-12 未决冲突期间，桌面再次更新时曾只推进游标，用户采用桌面版本后可能仍拿到旧内容。
  现在随 pull 在同一事务内刷新普通冲突的桌面快照，旧卡片失效，保留用户对两端内容的选择权。
