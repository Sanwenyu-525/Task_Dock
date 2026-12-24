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
| `sync_changes` 90 天保留期整理（折叠中间历史，见 §3.5，2026-12-19） | `sync_ops` 幂等表无清理；跨网业务同步 |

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
- **自动字段级合并 / 自动冲突消解（2026-12-19，P1-④）**：手机端在任务 / 笔记的本机编辑
  入队时，把**本次实际改动字段的修改前值**记入 outbox payload 的 `base_fields`（camelCase，
  取值形态与桌面 `Change.fields` 对齐）；`buildPendingOps` 合并同记录多次编辑时，同字段取
  最早一行的基线，并在 push op 上携带 `base_fields`（可选字段，仅任务 / 笔记、`base_rev>0`、
  且组内每一条非删除 outbox 行都有合法基线时发送）。桌面端 `apply_task_op` /
  `apply_note_op` 在 `latest_seq != base_rev` 时做三方比较：
  - 客户端新值 == 基线 → 客户端没改（或改回原值），保留桌面端当前值；
  - 桌面端当前值 == 基线 → 桌面端没改，采用客户端值；
  - 客户端新值 == 桌面端当前值 → 两端收敛，无需写入；
  - 两者都改且值不同 → 返回原 `revision_mismatch`（带 `server_record`），手机进入冲突页手动处理。
  仅当 `base_fields` 中每个字段都满足前三条时，桌面端用**仅含客户端实际改动字段的缩窄
  补丁**调用既有 `update_task_from_patch` / `update_note_from_patch`（缺失键=不改），
  因而桌面改过的其它字段保持当前值；落库触发新 `sync_changes` 行，手机随后 pull 拉回
  合并后的完整记录。空补丁（改动已改回）只 `ack_op` 不写库。
  - **归一化**：空分类、`advanceMinutes=0/null`、空重复规则统一视为 `null`；优先级夹到 0..3，
    与桌面 `load_*_change` 序列化口径一致，避免把「服务端没改」误判成冲突。
  - **不自动合并的边界**：删除 / `promote`、收集箱、生活实体、`base_rev=0` 创建、
    基线缺失 / 不完整（如冲突后 `requeueCurrentVersion` 的通用 update 行）、
    基线序列化超过 32KB（`OUTBOX_BASE_FIELDS_MAX_BYTES`）、旧手机不带 `base_fields`、
    同字段两端改成不同值——全部走原有冲突流程（旧桌面忽略未知字段 `base_fields`，
    照常返回冲突，向后兼容）。
  - **并发语义**：合并基于桌面事务内当时的 `latest_seq` 快照；若手机 push 前桌面又改过，
    合并结果包含新改动，手机在 push 后二次 pull（含被暂缓页的重放）落回最终合并态。

### 3.5 变更日志保留期整理（2026-12-19，P1）

`sync_changes` 由触发器持续追加，此前没有清理。现在桌面端按 **90 天保留期折叠历史**，
而不是按时间直接删行：

- **规则**：`changed_at` 早于 90 天、且同一条记录（`entity + id`）还有更新行的中间行被删除；
  **每条记录永远保留它的最新一行**（包括墓碑，即使该行也已超过 90 天）；
  最近 90 天内的行一行不删。
- **为什么安全**：手机端游标只增不减；任意游标 `since` 之后有变化的记录，其最新行
  的 `seq` 必然大于 `since` 且一定还在日志里，所以旧游标回来 pull 仍能拿到该记录的
  当前完整状态（`rev` 仍是最新行的原始 `seq`）。`MAX(seq)` 不变 → push 的 `base_rev`
  校验、`revision_mismatch` 冲突快照、幂等 tombstone 语义全部不变。
- **协议零改动**：`/v1/changes`、`/v1/ops` 的报文与手机端代码不用改；旧 APK 继续可用。
- **时间比较**：SQL 用 `julianday(changed_at) < julianday(?cutoff)`，兼容各表 `updated_at`
  的 `Z` / `+00:00` 格式差异；无法解析的时间视为「不旧」不删（保守）。
- **执行时机**：主程序启动后立即执行一次，之后每 24 小时一次（`spawn_retention_worker`），
  随应用退出信号收尾；与「允许手机连接」开关无关（关闭状态下触发器仍会写日志）。
- **实现**：`src-tauri/src/mobile_sync/retention.rs`（`prune_sync_changes` /
  `spawn_retention_worker`，常量 `SYNC_CHANGES_RETENTION_DAYS = 90`、
  `RETENTION_SWEEP_INTERVAL = 24h`），在 `src-tauri/src/lib.rs` 启动段接线。
- **效果与边界**：日志规模由「记录数 × 1 + 最近 90 天写入量」有界，不再随同一记录的
  历史编辑次数无限增长；墓碑每个记录最多保留一行。`sync_ops`（push 幂等表）不在本次
  整理范围内，仍随 push 次数增长。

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
- 自动合并基线（2026-12-19，P1-④）：`updateTask` / `updateNote` / `toggleTask`（status 与
  advance）入队时在 outbox payload 附带 `base_fields`（只含本次改动字段的修改前值，
  来自 `src/db/outboxBase.ts` 的统一归一化）；`buildPendingOps` 合并组内基线后只在
  任务 / 笔记 op 上附带 `base_fields`。组内缺任何一行基线或单条基线超过 32KB 时整组不携带
  （保守退回手动冲突）。基线不包含 `createdAt` / `updatedAt` 等不可变字段。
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
- 跨端改了不同字段时桌面端**自动合并**（2026-12-19 起，见 §3.4），不再进入冲突页；
  真正重叠（同字段两端改成不同值）、删除、收集箱、生活实体与缺基线记录不自动合并，
  留待用户手动整条选择或按字段合并（下方）。
- **按字段合并（2026-12-19，P1-②）**：任务 / 笔记 / 收集箱的普通冲突在冲突页多出
  「按字段合并」入口（`src/db/conflictMerge.ts`）。展开后只列两端**值不同**的字段，
  每个字段二选一（本机值 / 桌面端值，缺省本机）；点「应用合并并重新发送」后，把所选值
  合成一条新记录写回本机，`server_rev` 对齐到冲突快照的桌面端 `rev`，清掉冲突守卫并按该
  版本重新入队一次 `update`，由下一次同步携带合并结果；期间桌面端再改过会再次产生冲突，
  不会静默覆盖。合并字段是白名单子集：
  - 任务：标题 / 描述 / 状态 / 优先级 / 分类 / 标签 / 截止时间 / 提醒时间 / 提前提醒 /
    重复规则 / 完成时间（不含 `createdAt`/`updatedAt`）；
  - 笔记：标题 / 正文 / 置顶 / 收藏（不含 `createdAt`）；
  - 收集箱：内容 / 类型（不含 `clientId`/`createdAt`）。
  生活实体与任一端已删除、缺少桌面端快照的冲突不提供按字段合并（仍走整条选择 / 同名商品
  关联）；不自动判定冲突，选择权始终在用户。并发保护沿用 `takeConflictInTx`：冲突快照在
  展开后被新同步刷新时会拒绝并提示重新打开。

### 4.5 在途请求按配对隔离

- [同步引擎](../../apps/mobile/src/lib/sync/engine.ts) 只在同一配对内合并并发请求。首次读取、发包与重试、落地、游标、推送回执、最近结果和在线状态都按[本机配对代号](06-pairing.md)检查。短队列只串行本机操作与发包起点，网络等待不占用队列。解除或重新授权后，已取消请求即使返回也不能给新配对结算。
- [自动同步状态](../../apps/mobile/src/db/autoSyncState.ts) 将成功时间、失败次数、下次尝试时间和 `sync.auto.pairing_id` 一起写入已有 kv。其他配对的计时不会阻挡当前配对。旧记录没有归属键时沿用旧计时。编辑防抖不会撤销到期重试。
- [同步页](../../apps/mobile/src/screens/SyncScreen.tsx) 的探活、手动同步和附件反馈须仍对应发起连接。旧结果不会覆盖当前状态。自动和手动[附件发送](../../apps/mobile/src/lib/sync/attachmentTransfer.ts)在读取开关、等待本地文件及上传时均保持原配对。中途换配时停止后续传输，对本次认领中的附件按失败可重试处理。远端已经接收的数据不能靠取消请求撤回，不得在新连接清理另一台电脑的文件。
- 数据库表和远程协议不变，新增元数据和 kv 归属字段允许缺省。回退旧客户端前应停止在途同步并确认待发队列，旧客户端没有代号隔离。跨连接回归入口为 [引擎](../../apps/mobile/src/lib/sync/__tests__/engineConnection.test.ts)、[屏幕](../../apps/mobile/src/screens/__tests__/syncScreenConnection.test.ts)和[附件](../../apps/mobile/src/lib/sync/__tests__/attachmentConnection.test.ts)。

### 4.6 后台仅拉取（2026-12-19，P1-③）

- **默认关闭**：同步页「后台仅拉取」开关对应 kv `sync.background.pull_enabled`（默认 `0`）；
  打开后通过 `expo-background-task`（Android WorkManager）注册周期任务 `taskdock-background-pull`，
  请求最小间隔 30 分钟（系统只当最小值，实际触发时间由系统调度）；关闭开关或解除/清空配对
  注销任务，重新配对按开关恢复。入口 `index.ts` 在根组件注册前定义任务。
- **只 pull**：任务只调用 `engine.pullOnlyNow()`（与 `syncNow` 共用单飞；同配对已有完整同步
  在途时直接复用该轮结果）；只跑 `pullAll`（最多 10 页），不读/不写 outbox、不发 `/v1/ops`、
  不做 push 后二次 pull、不发通知/Toast。本机待发修改留在 outbox，回到前台后的完整同步再上传。
- **门禁**：后台开关开 + 前台自动同步总开关开 + 已配对且非旧连接 + 有令牌 + 同步不在途；
  「仅 Wi-Fi 下同步」开启时计费网络与无法判定的网络都跳过（fail-closed）。不满足静默跳过
  （任务按 Success 结束）；网络/执行异常才抛错让系统按退避重试。
- **实现**：`src/lib/sync/backgroundPull.ts`（开关、`decideBackgroundPull` 纯判定、调度器注册）、
  `src/lib/sync/backgroundTask.ts`（`runBackgroundPull` / `syncBackgroundPullSchedule` /
  `registerBackgroundPullTask`）、`src/lib/sync/engine.ts` 的 `pullOnlyNow`、`syncConnection.ts`
  在配对变更/解除后请求重新评估注册、`SyncScreen.tsx` 开关。设计见
  [11-background-sync-design.md](11-background-sync-design.md) §6，边界见 `apps/mobile/AGENTS.md` §1.2。
- **边界**：不做后台 push、附件上传、iOS 后台任务、常驻服务/轮询；真机系统唤醒与厂商
  后台存活率未验证（无设备），不承诺准时执行。

## 5. 已知限制与风险

1. **元数据仍可见**：TLS 不隐藏端点、请求大小与时间；敏感正文在 TLS 与信封双层密文内。
2. **冲突：自动合并 + 手动逐字段 / 整条选择**：任务 / 笔记跨端改不同字段或收敛到同值
   时桌面端自动合并（`base_fields` 基线，见 §3.4；实为同字段重叠、删除、缺基线、超大基线
   或收集箱 / 生活实体时不自动合并）。剩余冲突由用户整条选择，或对任务 / 笔记 / 收集箱
   「按字段合并」（白名单子集，逐字段选本机或桌面端，见 §4.4）。没有「最后写入者覆盖」；
   生活实体仍按整条选择或同名商品关联。笔记自动合并以字段为粒度（正文为单字段，
   两端同时改正文仍整篇冲突）。
3. **日志只折叠不按时间丢弃**：`sync_changes` 自 2026-12-19 起有 90 天保留期整理
   （§3.5）：超过 90 天的中间历史被折叠，但每条记录始终保留最新一行（含墓碑），
   旧游标回来仍能拉到最新状态；`sync_ops` 幂等表仍无清理。
4. **后台只支持仅拉取（opt-in）**：前台自动同步与手动同步不变；自 2026-12-19 起可选开启
   「后台仅拉取」（系统 WorkManager 周期唤醒，只 pull、不 push、不写 outbox，见 §4.6），
   默认关闭且真机存活率未验证。后台 push、后台附件上传与常驻/前台服务同步仍未实现
   （设计见 [11-background-sync-design.md](11-background-sync-design.md)）。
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
- 2026-12-19 P1：`sync_changes` 90 天保留期整理落地（§3.5）。新增
  `src-tauri/src/mobile_sync/retention.rs`：`prune_sync_changes` 折叠超过 90 天且有更新行的
  中间历史、每条记录保留最新一行（含墓碑），旧游标 pull / `rev` / push `base_rev` 语义不变；
  协议与手机端零改动。`src-tauri/src/lib.rs` 启动时 `spawn_retention_worker`（立即一次 + 每 24h，
  随退出信号收尾，与开关无关）。单测 4 例通过（`TASK_DOCK_TEST_MANIFEST=1 cargo test --lib
  mobile_sync::retention`），证据 `tmp/acceptance/mobile-sync-retention/report.md`。
  `sync_ops` 幂等表仍无清理；未做真机验证（本项为桌面端后台整理，无手机端改动）。
- 2026-12-19 P1-②：冲突页支持「按字段合并」（任务 / 笔记 / 收集箱）。新增
  `apps/mobile/src/db/conflictMerge.ts`（`readConflictMergePreview` /
  `resolveConflictWithMerge`，白名单字段子集），`ConflictScreen` 增加展开面板与逐字段
  本机/桌面端二选一、应用后按桌面端版本重新入队；`db/sync.ts` 导出既有
  `takeConflictInTx` / `requeueCurrentVersion` 复用并发保护与入队。协议与桌面端零改动。
  测试：`conflictMerge.test.ts` 6 例、`conflictScreenMerge.test.ts` 2 例、既有 `sync.test.ts`
  回归通过；全量移动端 vitest 结果与证据见 `tmp/acceptance/mobile-conflict-field-merge/report.md`。
  生活实体、自动冲突消解仍未实现。真机未验证。
- 2026-12-19 P1-③：后台仅拉取（opt-in）落地。`engine.pullOnlyNow` + `backgroundPull.ts`
  （`decideBackgroundPull` 纯判定 / kv 开关默认关）+ `backgroundTask.ts`
  （`expo-background-task` + `expo-task-manager`，WorkManager 周期 30 分钟，TaskManager 任务
  `taskdock-background-pull`）+ `index.ts` 注册 + `SyncScreen` 开关 + `syncConnection` 配对
  变更重排。只 pull、不读/不写 outbox；遵守自动同步总开关与仅 Wi-Fi；关闭/解除配对注销。
  AGENTS §1.2 新增边界例外并登记依赖（`expo-background-task ~58.0.15`、
  `expo-task-manager ~58.0.16`）；prebuild 与 Gradle `compileDebugKotlin` 通过。
  单测：`backgroundPull.test.ts` 6 例、`backgroundTask.test.ts` 7 例、`engine.test.ts` +2 例；
  全量移动端 vitest 112 文件 / 1238 例通过。**真机系统唤醒/存活率未验证**。
- 2026-12-19 P1-④：自动字段级合并 / 自动冲突消解落地（任务 / 笔记）。
  手机端新增 `src/db/outboxBase.ts`（协议形态归一化、改动字段基线 `base_fields` 生成、
  32KB 字节上限）；`taskUpdate.ts` / `tasks.ts`（status、advance）/ `notes.ts` 入队时附带
  `base_fields`；`sync.ts` 的 `buildPendingOps` 合并同记录多次编辑基线（同字段取最早）并
  在任务 / 笔记 op 上携带；协议 `Op.base_fields` 可选字段。桌面端 `SyncOp.base_fields`
  （serde default 向后兼容）+ `auto_merge_patch` 三方比较：不重叠或收敛则缩窄补丁落库并
  ack，真正同字段异值 / 删除 / 缺基线仍返回 `revision_mismatch`。测试：
  `autoMergeBaseFields.test.ts` 12 例；全量移动端 vitest 113 文件 / 1250 例全过；桌面端
  新增单测 7 例（`push_auto_merge*` 6 例 + `push_delete_still_conflicts_with_base_fields_present` 1 例），
  证据 `tmp/acceptance/mobile-auto-field-merge/report.md`。旧桌面 / 旧手机双向兼容；
  收集箱、生活实体与 `base_rev=0` 创建不自动合并；真机未验证。
