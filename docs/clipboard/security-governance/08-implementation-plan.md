# 08 · 实施计划、风险与回滚

| 项目 | 内容 |
|---|---|
| 状态 | 规划草案（待主 Agent 审核；获得实施授权后才改代码） |
| 日期 | 2026-11-23 |
| 前置 | 本目录 01–07 文档；ADR-0012 经审核 Accepted |
| 红线 | 不破坏现有剪贴板历史与工作篮/任务引用关系；不重复上一轮已完成功能；最小改动，不顺手重构 |

## 1. 实施阶段划分（建议，非开工指令）

### Phase 0：评审与定稿（本阶段交付物）

- 完成现状盘点、威胁模型、方案对比、ADR、隐私授权、迁移/备份方案、测试矩阵。
- 评审未决项：恢复 slot 形态、检索范围、资产加密容器布局、ACL 范围、旧库授权补确认策略。
- 输出实施授权清单：改动路径、契约变更、测试准入。

### Phase 1：加密基础设施（不含历史迁移）

1. 新增剪贴板密码学模块：CEK 随机生成、DPAPI 封装/解封装（独立 entropy/错误类型）、信封结构、AAD 与 info 命名空间。
2. 字段/资产加解密原语：复用 `aes-gcm`/`zeroize`/`sha2`/`base64`；记录与文件容器格式版本位。
3. 信封持久化落点（表或小文件）与设置白名单登记；DB 迁移只在 `MIGRATIONS` 末尾追加。
4. 单元测试：封装往返、篡改拒绝、AAD 绑定、空值/超限失败路径。
5. 此阶段不批量迁移旧数据；新写入路径可在特性开关下双写/灰度。

### Phase 2：采集与读取链路接入

1. `store.rs` 入库/读取路径改造：敏感字段加密落库、按需解密；资产写入/读取加密容器。
2. 预览缓存、缩略图、缺图/损坏路径对接；补预览缓存孤儿清理。
3. 前端设置页：授权状态、图片授权、清理入口、加密状态与文案局限；IPC 命令同步类型与 Rust 签名。
4. 隐私开关回归：暂停、图片关闭、排除名单、配置 fail-closed、OCR 缓存失效。

### Phase 3：迁移工具与历史数据加密

1. 迁移状态机（PENDING → BACKED_UP → ENCRYPTING → VERIFYING → SWITCHED → OBSERVING → CLEANED）与断点水位。
2. 备份校验、影子库/影子资产、计数对账、往返抽样、哨兵扫描、WAL checkpoint 策略。
3. 旧明文库读取兼容；切换与回滚路径；观察期旧副本保留策略。
4. 迁移回放测试：v 当前版本旧夹具 → 新格式；中断续跑、失败回滚、关联一致性。

### Phase 4：备份/恢复与 Agent 导出

1. bundle 加密标记、BEK 双 slot、恢复口令/密钥包流程；旧明文包导入迁移路径。
2. 恢复流程校验、staging 不明文落地、资产还原、journal 续跑。
3. Agent 导出能力登记、授权粒度、审计落点、导出目录清理与提示。
4. 备份往返集成测试与干净环境恢复验收。

### Phase 5：加固与验收

1. 数据目录/剪贴板目录显式 ACL；跨用户隔离真机验证。
2. 诊断/日志白名单复核：不回含正文、图片、路径正文、密钥材料。
3. 全量测试矩阵执行；Dev 真机验收取证入 `tmp/acceptance/<task-name>/`。
4. 文档同步：`docs/clipboard/03-data-model.md`、`04-monitor-security.md`、备份/恢复归属文档；更新索引。

## 2. 依赖与接口影响

| 区域 | 变更类型 | 注意事项 |
|---|---|---|
| DB schema | 末尾追加迁移；新增信封表/列 | 不改已发布迁移；新设置键同步 `db::Settings`/`ALLOWED_KEYS`；新表登记 `BACKUP_TABLES`（若入备份） |
| `clipboard/store.rs` | 读写路径加解密 | 主键/外键/UUID/哈希不动；去重与索引语义不变 |
| `clipboard/image.rs` / 资产写入 | 容器格式 | 临时文件原子替换与失败清理保留 |
| `commands/backup.rs` / `restore.rs` | bundle 版本与加密层 | 旧格式可读；完整性校验先于解密 |
| `agent_access` | 剪贴板能力登记 | 未授权拒绝；审计不记正文 |
| 前端 bridge / store / 设置页 | 命令与状态类型同步 | 遵循按需加载与组件层规范，不绕统一组件 |
| `secure_vault/` | 仅复用原语经验 | 不共享密钥、信封、会话、entropy |

## 3. 风险登记与缓解

| 风险 | 等级 | 缓解 |
|---|---|---|
| 迁移导致历史/关联丢失 | P0 | 迁移前备份校验；影子库对账；关联计数断言；观察期保留旧副本；回滚脚本/流程就绪 |
| DPAPI 在目标环境不可用/主密钥损坏 | P1 | fail-closed 不写明文；备份恢复材料引导；错误分类可诊断；不降级到无保护存储 |
| 加密热路径性能回退（入库/列表/预览解密） | P1 | 批量与预览路径基准测试；按需解密；缓存边界明确；p50/p95 附证据 |
| 备份包明文兼容被破坏，旧备份无法导入 | P1 | 旧格式读取路径保留；旧包导入走一次性迁移；往返测试覆盖 |
| 字段加密破坏搜索/去重/排序 | P2 | 哈希与排序元数据明文；检索范围在 Phase 0 定稿；密文检索不承诺 |
| 缩略图/预览派生信息泄露 | P2 | 文件加密；文档登记派生残余风险；不声称派生图不可读 |
| 预览缓存/导出目录/staging 孤儿残留 | P2 | 清理策略补齐；扫描用例覆盖；失败计数如实 |
| 同用户恶意进程读内存/调 DPAPI | 模型外 | 威胁模型明确不承诺；不扩大本期范围 |
| 依赖膨胀/构建失败 | P3 | 现有加密/DPAPI 依赖已在 `Cargo.toml`；不新增未评估 crate |

## 4. 回滚方案

### 4.1 代码回滚

- 改动按精确路径提交；每个 Phase 独立可回退。未获授权不合并主分支。
- 特性开关隔离灰度；开关关闭时行为回到现状明文路径（迁移完成后该开关移除需单独评审）。
- 回滚不使用 `reset --hard`/`clean` 清理用户数据；工作区他人改动不还原。

### 4.2 数据回滚

- 迁移/切换出现 P0：使用迁移前通过校验的明文备份 bundle + 旧资产目录恢复；恢复后库格式回到明文。
- 备份恢复本身失败：保留现场、journal 与诊断日志；不二次覆盖现有数据。
- 观察期内旧副本未清理前，回滚路径始终可用；清理动作必须在观察期结束且验证通过后执行。

### 4.3 回滚触发条件

- 条目/资产/关联计数不一致且无法在限定批次内修复。
- 抽样往返解密失败或哨兵扫描在生产库命中明文。
- 干净环境备份恢复不可用，或恢复后核心历史不可读。
- DPAPI 封装/解封装在受支持环境普遍失败，且无可行兜底。
- 出现数据泄露、崩溃、核心功能不可用的 P0 问题。

## 5. 交付检查清单（实施完成后）

- [ ] ADR-0012 状态更新为 Accepted；未决项逐条闭环或登记。
- [ ] 数据库/资产/备份/导出四条链路加密行为符合方案；测试矩阵全绿或缺口单列。
- [ ] 迁移回放、中断续跑、回滚、备份往返有真机/隔离环境证据。
- [ ] 日志与诊断不含正文、图片、路径正文、密钥材料。
- [ ] 文档归属同步：数据模型、监听安全、备份恢复、帮助文案、索引。
- [ ] 精确路径提交；暂存区复核；不提交用户数据库、产物、证据日志。
- [ ] 残余风险与未覆盖项如实汇报，不宣称绝对安全。

## 6. 本阶段交付边界

### 6.1 批次 1（2026-11-23，已实施）

已落地：

- 加密原语与信封：`clipboard/secure.rs`（独立 CEK、DPAPI 当前用户封装、AAD 绑定、字段/资产编解码、未知版本拒绝、密钥缺失 fail-closed）。
- 写入/读取接入：`clipboard/store.rs` 正文与 HTML 入库加密（开关 `clipboard_encrypt_history`，默认关闭）、行映射统一解密。
- 启动密钥加载：`lib.rs` 启动 `prime_cache`。
- 迁移核心：`clipboard/secure_migration.rs`（幂等批量加密、批内往返校验、WAL `checkpoint(TRUNCATE)`、明文哨兵扫描）。
- 契约同步：`src/lib/contracts/models.ts` 增加可选字段。
- 测试：12（加密原语）+ 4（store 接入）+ 3（迁移）= 19 个新用例；`cargo test --lib clipboard::` 279 通过 / 1 ignored，`db::` 51 通过，`npm run typecheck` 通过。

未落地（后续批次）：

- 图片资产加密接入（`paste`/导出/工作篮路径改造）、`preview`/`title`/`source_*`/`file_paths` 加密与解密后搜索。
- 迁移命令与设置页 UI（开关、状态、恢复材料引导、首次授权流程）。
- 备份 bundle 加密（BEK/恢复口令）、旧明文包导入迁移、staging 清理。
- Agent 导出授权与审计、目录显式 ACL。
- 真机 Dev 验收与性能基准。

### 6.2 批次 2（2026-11-23，已实施）

已落地：

- 图片资产加密接入：`write_assets` 写入容器密文（原图/缩略图），`read_asset_plain` 透明解密；
  `image_png`/`image_data_url`/`thumb_data_url`/`preview_data_url` 全部改走解密读取；
  640 预览缓存在有密钥时加密落盘。
- `image_abs_path` / `image_abs_path_by_conn`：密文资产按需解出 `transient/<id>-image.png`
  明文供 OCR/另存/外发/工作篮使用；`purge_transient_assets` 在启动、删除、清空历史时清理。
- 设置页开关与文案：`clipboard_encrypt_history` Switch + 局限说明（中英），说明已有历史仍需迁移、
  备份/导出/OCR 未覆盖。
- 测试新增 3 项：资产密文写入与透明读取、旧明文 PNG 兼容与路径保持、预览缓存加密复用。

未落地（后续批次）：

- 历史**图片资产**迁移（当前迁移工具只处理正文/HTML）。
- `preview`/`title`/`source_*`/`file_paths` 加密与“解密后过滤”搜索。
- 迁移命令与设置页迁移入口（现有历史 -> 密文）。
- 备份 bundle 加密（BEK/恢复口令）、Agent 导出授权与审计、目录显式 ACL。
- 真机 Dev 验收与性能基准。

### 6.3 批次 3（2026-11-23，已实施）

已落地：

- `secure_migration::encrypt_existing_history_with_backup`：迁移前 `VACUUM INTO` 一致性快照 +
  图片/缩略图目录拷贝 + SHA-256 与回读计数校验；校验失败直接中止且不写任何密文。
- 历史**图片资产**加密：逐文件加密后解密往返比对，一致才原子落盘；已是密文/缺图跳过。
- 640 预览缓存迁移时清理，按需重建为密文；`transient/` 明文副本一并清理。
- 命令 `clipboard_encrypt_history_migrate`：在阻塞线程池执行，与采集写入共用 `capture_gate` 临界区。
- 设置页维护区新增「加密现有历史」按钮（需先开启开关），展示加密条数、资产数与备份路径。
- 测试新增 2 项：带备份的整体迁移（含图片、幂等重跑）、备份不可创建时零写入中止。

未落地：

- `preview`/`title`/`source_*`/`file_paths` 加密与“解密后过滤”搜索。
- 备份 bundle 加密（BEK/恢复口令）、Agent 导出授权与审计、目录显式 ACL。
- 真机 Dev 验收与性能基准。

### 6.4 批次 4a（2026-11-23，已实施）

已落地（`src-tauri/src/clipboard/backup_crypto.rs`，仅密钥信封原语，不改 bundle 行为）：

- 每次备份独立随机 BEK，不复用剪贴板 CEK 或保险箱 DEK/KEK。
- 口令 slot：Argon2id（64 MiB / 3 / 1），盐与参数随信封持久化；HKDF info
  `taskdock-clipboard/kek/backup-password/v1` 域分离；口令最少 8 字符并做 NFKC 规范化。
- 恢复密钥 slot：160-bit 随机，Crockford Base32 展示（忽略分隔符/易混字符），
  HKDF info `taskdock-clipboard/kek/backup-recovery/v1`。
- 双 slot 解出同一 BEK；信封 AAD 绑定 `backup_id`，解封前复算校验，防跨备份拼接。
- 段落密文 AES-256-GCM，AAD `tdclbk|<backup_id>|<section>|v1`。
- 测试 6 项：口令往返与错误口令、恢复密钥往返与异码、双 slot 一致、篡改信封、
  形状校验（无 slot/未知格式/超版本/短口令）、段落 AAD 绑定。

### 6.5 批次 4b（2026-11-23，已实施）

已落地（备份写入 / 读取 / 恢复链路接入，默认不改变现有备份行为）：

- `backup::write_bundle_sealed`：剪贴板类表（`clipboard_items`/`assets` 元数据/`groups`/
  `group_items`/`task_links`/`paste_jobs`/`paste_items`）合并为单条 `clipboard_sealed` 记录，
  整段用 BEK + AES-256-GCM 加密，AAD 绑定 `backup_id` 与段名。
- header 新增 `clipboard_sealed` 标记；`bundle_meta` 透出 `clipboard_sealed` 供界面提示。
- `read_bundle_with_secret` / `RestoreOptions.clipboard_secret`：缺口令报
  `PermissionRequired("…需要输入备份口令…")`，错误口令/篡改按解密失败拒绝；解密后按表落回暂存行。
- 命令 `backup_now(full, passphrase?)`、`import_data(path, allowPartial, passphrase?)` 透传口令；
  自动备份保持不加密（无用户口令可用）。
- 设置页「数据与备份」新增备份口令输入与说明，恢复加密备份前校验口令长度（≥8）。
- 测试新增 1 项：密封备份正文/预览/哈希不落明文、缺口令与错口令拒绝、正确口令往返并导入、
  未加密备份行为不变。

未落地：图片资产字节仍未纳入口令加密（加密开关开启时随 CEK 密文、关闭时为明文 PNG）；
恢复密钥 slot 导出 UI 已在 4c-1 补齐（见 §6.6）；跨设备恢复剪贴板正文仍受图片资产与检索限制。

### 6.6 批次 4c-1（2026-11-23，已实施）

已落地（恢复密钥通道真正可用，不改变未加密备份行为）：

- `backup::write_bundle_sealed_with_recovery` / `write_bundle_inner(..., with_recovery)`：
  sealed 备份可同时写入恢复密钥 slot；header 增 `clipboard_recovery_slot`，`bundle_meta` 透出。
- 读取侧 `read_bundle_with_secrets(path, staging, secret, recovery)`：口令优先，其次恢复密钥；
  两者皆缺报 `PermissionRequired("…备份口令或恢复密钥…")`；错口令/错密钥按解密失败拒绝。
- 命令 `backup_now_encrypted(full, passphrase, with_recovery?) -> {path, recoveryCode}`：
  仅在填写口令时使用；返回的一次性恢复密钥不落盘。`import_data(..., recovery_code?)` 与
  `RestoreOptions.clipboard_recovery` 透传到恢复链路。
- 设置页「数据与备份」：恢复密钥输入框、`withRecovery` 勾选、备份后一次性密钥展示与复制
  （`navigator.clipboard`），恢复时「口令 ≥8 优先，否则用恢复密钥」；确认框标注恢复方式。
- 测试新增 1 项：恢复密钥不落盘、header 标记、缺口令且缺密钥拒绝、错密钥拒绝、正确密钥往返导入、
  口令通道同一备份仍可用、无 slot 的 sealed 备份不能用恢复密钥。
- 本批验证：`cargo test --lib commands::backup` 31 passed / 1 failed（既有
  `quick_and_full_bundles_include_all_voice_tables_and_assets` 计数口径缺陷，非本批引入；
  该缺陷已在 4c-3 修正，见 §6.8）；`npm run typecheck` 0；`cargo check` 0。

未落地：图片资产字节仍未纳入口令加密；恢复后的正文未按本机开关重新加密；旧明文包一次性加密
迁移未做。（以上三项均已由批次 4c-2/4c-3/10 补齐，本节保留批次 4a 当时状态。）

### 6.7 批次 4c-2（2026-11-23，已实施）

已落地（图片资产纳入同一份备份口令加密）：

- 密封备份中，剪贴板图片原图/缩略图从明文 `asset` 分块改为 `asset_sealed`：逐块
  BEK + AES-256-GCM，AAD `tdclbk|<backup_id>|asset|<rel>|<chunk>|v1`；文件名、明文大小与
  SHA-256 仍随记录保存，解密后按原摘要校验，换序/换文件/篡改一律拒绝。
- 读取侧复用同一套分块落盘与校验逻辑（`ingest_asset_chunk`），`clipboard_sealed` 解出的
  BEK 在本次读取内复用，不逐文件重复解封；旧加密备份里的明文 `asset` 分块与未加密备份
  行为不变。
- header / `bundle_meta` 增 `clipboard_assets_sealed`，供界面判断图片资产是否加密。
  设置页口令说明改为「正文、分组、粘贴记录与图片原图/缩略图」。
- 测试：密封备份原图/缩略图 Base64 不落明文、`clipboard_assets_sealed=true`、恢复后
  PNG 字节一致；未加密备份该标记为 false。

未落地：恢复时资产仍以明文 PNG 提交、正文恢复后未按本机开关重新加密、旧明文包一次性
加密迁移未做；前两项已在 4c-3 补齐（见 §6.8），旧包迁移在批次 10 补齐（见 §6.16）。

### 6.8 批次 4c-3（2026-11-23，已实施）

已落地（密封备份真正可跨机恢复，且不破坏同机密钥）：

- 密封导出：`clipboard_items` 的 `text`/`html` 先解掉本机 CEK（`plaintext_item_fields`），
  图片资产先经 `secure::decrypt_blob_if_encrypted` 解出 PNG，再按 BEK 分块密封；
  任一字段解不开即整包失败，不产出「口令加密但仍绑原机」的备份。
- 恢复归一：`backup::normalize_clipboard_for_restore` 在验证/导入前按目标机开关处理：
  开关开启时正文/HTML 按键目 AAD 重加密、暂存图片重写为 CEK 容器并更新 `StagedAsset`
  大小/SHA-256（计划与续跑校验的是最终字节）；开关关闭时保持备份原样。
- 密钥边界：`clipboard_crypto_envelope` 加入 `EXCLUDED_SETTINGS`（不导出、导入跳过），
  避免 DPAPI 信封覆盖目标机密钥；`clipboard_encrypt_history` 加入
  `LOCAL_PRIVACY_SETTINGS`，恢复旧备份不会悄悄改变本机加密选择。
- 测试新增 2 项：加密源导出后包内无 `tdcl1:`/本机容器密文、可解出明文正文与 PNG；
  明文密封包恢复到开启加密的目标机后，暂存行与图片均为目标机密文、导入后可解回原文。
- 本批验证（MSVC 工具链，GNU 工具链缺 dlltool）：
  `cargo test --lib commands::backup` 34 passed / 0 failed；
  `cargo test --lib commands::restore` 33 passed / 0 failed；`cargo check` 0。
  其中备份语音包资产与恢复语音资产用例已随计数口径修正转绿。

同时修正既有资产计数口径缺陷：写入端 `counts["assets"]`/`asset_bytes` 过去含暂存架/语音资产，
读取端却只与剪贴板资产比对，导致含语音包的备份/恢复报「期望 3，实际 2」。现写入端按
`assets`（剪贴板）/`shelf_assets`/`voice_assets` 分开计数，读取端兼容旧包的合并口径
（`assets` 等于三类之和时也接受），旧备份仍可恢复。

### 6.9 批次 5a（2026-11-23，已实施）

已落地「用户手动清理过期 Agent 导出」，不改动自动删除策略：

- `clipboard/agent_bridge.rs`：`purge_exports(app_data, older_than_days)` 只扫描
  `clipboard-exports/` 的直接子目录；跳过符号链接与普通文件，根目录与同级数据目录不动；
  年龄按目录 mtime（导出写入会刷新 mtime），`0` 表示全部清理、其余 clamp 到 1–3650 天；
  单个目录删除失败只计 `failed` 并保留，不中断其余清理、不回滚已删目录。
- 结果结构 `ExportPurgeReport{removed, skipped, failed, bytes}`（camelCase），只回传计数，
  不把具体导出路径写进界面或日志；`dir_size_no_follow` 迭代统计且不跟随符号链接。
- 命令 `clipboard_purge_agent_exports(olderThanDays?)`：`spawn_blocking` 执行，默认 7 天；
  `lib.rs` 注册；`bridge.ts` 增 `clipboardPurgeAgentExports`、`models.ts` 增类型。
- 设置页「清理 Agent 导出」：保留天数输入（1–365 天）+ 危险操作确认框；成功/部分失败/失败
  分别提示计数与释放空间，并说明导出包含明文、此操作不自动运行。
- 测试新增 2 项：0 天清理只删直接子目录（根下普通文件与同级 `clipboard-backups` 保留、
  字节计数正确）；大保留期保留新导出并计 `skipped`，根目录缺失时返回零结果。
- 本批验证（MSVC）：`cargo test --lib clipboard::` 292 passed / 0 failed / 1 ignored；
  `npm run typecheck` 0；`cargo check --lib` 0。

### 6.10 批次 5b（2026-11-23，已实施）

已落地 Agent 导出的安全审计（授权门槛仍留待后续）：

- `mobile_sync::audit_events` 新增 `category=clipboard` 与
  `CLIPBOARD_EXPORT_SUCCEEDED`/`CLIPBOARD_EXPORT_FAILED`/`CLIPBOARD_EXPORT_PURGED`；
  `security_audit` re-export，诊断中心统一视图把 `clipboard` 直通为独立分类。
- `clipboard_export_for_agent` 在导出成功/失败后写审计，`clipboard_purge_agent_exports`
  在清理后写审计；`reason_code` 只含 `target=item|group;items=..;images=..`、
  `retentionDays=..;removed=..;failed=..;skipped=..` 或错误码，
  **不写目录、文件名、正文**。导出审计按高影响事件处理（写失败 ERROR 告警）。
- 本批未实现：导出前确认与自动清理；导出仍只由本机 UI 显式触发。导出前确认已在批次 7 补齐；导出未暴露给 Agent API/MCP，能力白名单当前无接入点。
- 测试新增 2 项：成功审计的分类/事件/计数正确且不含路径正文；失败与清理审计只留错误码/计数。
- 本批验证（MSVC）：`cargo test --lib commands::clipboard` 8 passed / 0 failed；
  `cargo test --lib security_audit::` 17 passed / 0 failed；`cargo check --lib` 0；
  `npm run typecheck` 0；诊断中心前端测试 29 passed。

### 6.11 批次 6（2026-11-23，已实施）

已落地剪贴板可检索元数据加密与解密后过滤搜索：

- `store.rs`：`preview`/`title`/`source_app`/`source_title`/`file_paths` 使用同一 CEK、
  同一开关与条目 AAD 入库加密；行映射/分页映射/分组封面/任务与快照关联标签/自动分组候选/
  来源聚合全部透明解密，`file_paths` 解密后才解析 JSON。
- 搜索与来源筛选：移除对密文的 SQL `LIKE`/等值匹配；`scan_filtered_items` 先按既有非敏感筛选
  与排序取页字段，再在 Rust 内解密比较，`POST_FILTER_SCAN_LIMIT=5000`；`view` 一次扫描同时
  供条目分页、总数和分组成员匹配，避免重复解密。
- 全局搜索：剪贴板分类改为只读连接内取最近 5000 条页字段、按 AAD 解密后匹配标题/预览/来源/路径；
  不加载 `text/html`，覆盖面如实写入 ADR。
- 暂存架快照：`shelf::snapshot_clipboard_item` 解密正文与 `file_paths`；图片改走
  `store::image_png`，修复此前直接读资产容器可能把密文当 PNG 的缺陷。
- 迁移：`secure_migration` 的待迁移条件与批量更新扩展到 7 个字段，逐字段往返校验；
  `scan_plaintext_needles` 增加来源与路径列。
- 备份：`plaintext_item_fields` 与 `normalize_clipboard_for_restore` 覆盖全部 7 个字段，
  密封备份跨机恢复后元数据一并按目标机开关重加密。
- 测试更新/新增：加密写入后 5 个元数据列均为 `tdcl1:` 且无明文哨兵；解密列表/搜索/分组封面/
  来源筛选/来源聚合一并断言；迁移计数从 3/1 修正为 4/2（图片行的来源元数据也需迁移）。
- 本批验证（MSVC，`+stable-x86_64-pc-windows-msvc`）：`cargo test --lib clipboard::`
  295 passed / 0 failed / 1 ignored（含半迁移保留已加密字段）；`global_search::` 19；`shelf::` 173；
  `commands::backup::tests::` 34（含密封备份恢复后 7 字段重加密断言）；`commands::restore::tests::`
  33；`commands::data::tests::` 19；`npm run typecheck` 0。
- 未实现/边界：搜索最多覆盖排序前 5000 条；全局搜索不搜长正文；性能基准与真机走查待后续。

### 6.12 批次 7（2026-11-23，已实施）

已落地 Agent 导出前预览与一次性确认：

- `clipboard/export_gate.rs`：进程内、容量 64 的待确认 token 表；token 120 秒过期、单次使用，绑定目标类型/ID、任务 ID 与内容指纹；过期/不匹配/重复使用均拒绝。指纹由条目 ID、顺序、标题、预览、来源、路径、时间等组成，不读取正文/HTML。
- `agent_bridge::preview_snapshot`：只读统计条目/图片/字节/类型，响应不含正文/HTML，任务上下文只报告是否存在；空分组直接拒绝。`clipboard_export_preview` 返回统计 + `confirmationToken` + 有效期。
- `commands::clipboard::clipboard_export_for_agent` 新增必填 `confirmationToken`；导出前重新取快照、复算指纹并消费 token，再进 `spawn_blocking` 写文件。成功审计明细增加 `confirmed=1`。
- `AgentExportPanel`：首次点击只预览，弹出危险确认框列出范围与任务上下文、明文留存风险；取消不写文件；确认后才携带 token 导出。内容变化/过期失败后关闭确认框并要求重新预览。
- 未接入 Agent 能力白名单：导出未暴露给 Agent API/MCP，当前不存在可被 Agent 直接调用的导出口；门槛只防误触和确认后内容漂移，不防被攻陷的渲染进程。
- 本批验证（MSVC）：`cargo test --lib clipboard::` 301 passed / 0 failed / 1 ignored；其中 `export_gate::` 4、`preview_snapshot_counts_and_context_without_body` 1、`export_audit_omits_paths_and_content` 1、`denied_export_is_audited_without_token_or_target_id` 1；`npx vitest run src/components/clipboard` 18 files / 322 tests passed；`npm run typecheck` 0。
- 测试隔离：统一 `secure::TEST_LOCK`，避免 `secure`/`store`/迁移用例并行清空全局 CEK 缓存造成偶发失败。

### 6.13 批次 8（2026-11-23，已实施）

已落地 Agent 导出可选自动清理、保留设置持久化，并修复加密开关的设置白名单遗漏：

- `db::Settings` 新增 `clipboard_export_retention_days`（1–365，默认 7）与
  `clipboard_export_auto_purge`（默认关闭）；同步 `CLIPBOARD_SETTING_KEYS`、布尔校验、
  范围校验、加载映射与 `clipboard_setting_default`。
- `commands::settings` 把上述两键与 `clipboard_encrypt_history` 加入 `ALLOWED_KEYS`；
  此前加密开关既不在白名单也无布尔校验，设置页切换会被「未知设置键」拒绝，本批一并修复。
- `lib.rs` 启动流程在设置加载后、剪贴板 runtime 启动前检查开关；开启则 `spawn_blocking`
  调用 `agent_bridge::purge_exports`，清理失败只告警不影响启动。新导出目录 mtime 为当前时间，
  不会被本次启动误删。
- 清理审计抽出 `audit_purge_outcome_triggered`，手动为 `trigger=manual`、启动为
  `trigger=startup`；保留原 `retentionDays/removed/failed/skipped` 计数，仍不含路径与正文。
- 设置页：删除本地保留天数草稿，手动与自动共用 `clipboard_export_retention_days`；
  新增「启动时自动清理」开关，文案说明默认关闭、失败保留与共用窗口。
- `backup::LOCAL_PRIVACY_SETTINGS` 加入导出保留天数与自动开关：备份可存，但恢复旧备份
  不开启自动清理、不改短保留窗口，避免在用户不知情时删除本机导出包。
- 测试新增：设置白名单/布尔/1–365 范围、默认关闭与持久化往返、启动审计 trigger、
  备份恢复不写回导出清理策略；手动审计补充 `trigger=manual` 断言。
- 本批验证（MSVC）：`cargo test --lib clipboard::` 302 passed / 0 failed / 1 ignored；
  `cargo test --lib commands::clipboard` 10 passed / 0 failed；
  `cargo test --lib commands::settings::tests::clipboard_encryption_and_export_cleanup_settings_are_allowlisted`
  1 passed；`npx vitest run src/components/settings/SettingsPanel.test.tsx` 24 passed；`npm run typecheck` 0。
- 未改变边界：导出包仍为明文；自动清理是 opt-in，不默认删除升级前生成的导出；
  批次 8 交付时目录显式 ACL 与 Agent 能力白名单仍未实现；ACL 已在批次 9 补齐，能力白名单仍无接入点。

### 6.14 批次 9（2026-11-23，已实施）

已落地剪贴板数据目录显式 ACL 加固：

- 新增 `clipboard/acl.rs`；Windows 下用 `OpenProcessToken(TokenUser)` 取当前用户 SID，
  用 `ConvertStringSidToSidW("S-1-5-32-544")` 取 Administrators SID，构造只含两条
  `FILE_ALL_ACCESS` ACE 的显式 DACL；目录 ACE 带 `OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE`，
  文件 ACE 不带继承标志。
- 通过 `SetNamedSecurityInfoW(DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION)`
  阻止父目录继承 ACE 重新放宽；根 `data_dir` 只设置自身，已有 `clipboard/`、
  `clipboard-exports/`、`clipboard-backups/`、`backups/`、`restore/`、`shelf/` 递归处理，
  `task-dock.db(-wal/-shm/-journal)` 单独处理。符号链接/junction 跳过，不跟随到其它目录。
- `lib.rs` 在启动时、`Db::open` 前调用；`--agentctl` 在打开 DB 前同样调用。
  失败只计数并告警（`first_error` 仅 Windows/IO 错误码，不写用户路径），不阻塞启动；
  FAT/网络盘等不支持 ACL 的文件系统按失败计数。
- Cargo 仅向 `windows-sys 0.60` 追加 `Win32_Security_Authorization` feature，无新增 crate。
- 测试新增 2 项（独立模块验证）：根与子目录/子文件均为 protected DACL、ACE 恰好当前用户
  与 Administrators；重复执行结果一致、缺失路径计入 skipped，不产生 failed。
- 本批验证（MSVC）：独立 `acl-verify` crate `cargo test --offline` 2 passed / 0 failed；
  `cargo clippy --offline --all-targets -- -D warnings` 通过。TaskDock 主 crate 的
  `cargo test --lib clipboard::acl` 被共享工作区其它在途编译错误阻塞（17 个错误，
  均在 `agent_access`/`comic_workspace` 等非本批文件），未取得通过结论；
  启动集成与真机 ACL 行为待 Dev 验收。
- 未改变边界：ACL 不防管理员取得所有权、内存读取、磁盘镜像/卷影副本；导出包仍为明文。

### 6.16 批次 10（2026-11-23，已实施）

已落地旧格式（未随包加密）剪贴板备份导入时的一次性迁移提示与验收：

- `bundle_meta` 新增 `clipboard_migration_required`：仅当 `clipboard_sealed=false` 且头部
  `totals` 中确有剪贴板类表行时为 true；旧版单文件 JSON（无扩展剪贴板）不误报。
- `ReadBackup` 新增 `clipboard_sealed`，恢复流程据此区分「密封包」与「旧格式包」；
  `normalize_clipboard_for_restore` 返回 `ClipboardNormalizeReport`（条目数、资产数、是否实际加密），
  恢复成功时把迁移条数/资产数写入 `warnings`，让用户看见一次性迁移确实发生。
- 目标机 `clipboard_encrypt_history=true`：明文/旧机 CEK 先读出，按本机 CEK 重加密；
  开关关闭：保持原样，并明确告警「导入后仍为明文，建议先开启加密」。
- 原备份文件不改写，保持只读兼容；跨机旧包缺少原机 CEK 时仍在归一化阶段 fail-closed。
- 设置页导入确认框新增两种提示（本机已开/未开加密），避免用户把「旧包只读」误解为
  「文件已被原地重封」。
- 验证：集成测试 `tests/legacy_clipboard_backup_migration.rs` 1 passed（旧未密封包 → 加密目标，
  条目与两张图片均迁移为 CEK 密文）；`npm run typecheck` 0；`cargo check --lib` 0。
  `cargo test --lib` 被共享工作区其它任务的非 ASCII 测试源码编译错误阻塞，内联单测未取得执行结论。

本批不改变：旧包文件不原地重封；导出包仍为明文；ACL 边界与自动清理默认值不变。

### 6.17 批次 11（2026-11-23，复核完成）

`clipboard_paste_jobs` / `clipboard_paste_items` 列级复核结论：

- 加密范围排除：`target_title`、`target_exe`、`message`、`error_message`、
  `remaining_items`、`uncertain_items`、`position`、时间戳与标志。
- 依据：这些列是粘贴操作审计元数据，不写剪贴板正文；队列列只存条目 UUID，
  状态/错误列只含固定文案、序号、错误码或数据库错误。审计查询需要按任务/时间直接读取，
  不引入解密开销。
- 残余风险：`target_title` 是前台窗口标题，可能包含文档名、网页标题或会话名称；
  离线拿到数据库仍可看到。若后续要求连窗口标题一起隐藏，应单独立项做字段加密并与备份
  归一化一起处理，不能只改本机写入而遗漏跨机恢复。
- 复核未改变运行行为；粘贴状态机、剩余队列、不确定项语义保持原样。

### 6.18 尚未执行（等待后续批次）

- 批次 4c（余项）：恢复续跑日志对资产重加密后的版本兼容复核。
- Dev 真机验收（旧包导入提示、启动 ACL/自动清理、设置页交互）与性能基准。
- Agent 能力白名单：导出未暴露给 Agent API/MCP，当前无接入点。
- 残余风险按 ADR §14「实施偏差与影响」如实登记，不得对外宣称剪贴板历史已全面加密。

### 6.19 批次 12（2026-11-28，隐私授权闭环 / 缓存生命周期 / 文档统一）

| 项 | 落地 |
|---|---|
| 版本化授权 | 新增 `clipboard/consent.rs`（`clipboard_consent`，version=1，5 态）；`db::seed` 幂等补写 pending（不覆盖已存在记录）；fresh 默认 `enabled=false` |
| 后端闸门 | `capture_allowed()` 要求 consent=granted；`kind_allowed()` 按范围二次判定；`clipboard_probe` 未授权不读剪贴板；设置写侧拒绝越权开启图片/文件/HTML |
| 旧库兼容 | `pending_upgrade` + `prior` 保存原 enabled/paused/scopes；确认前不采集；不删历史、不静默改偏好；`repair_clipboard_tx` 遇 `Consent` 错误只返回 Ok 不写设置 |
| 运行时 | `apply_config(capture_allowed, enabled, paused)` 四维收敛；未授权只回收采集，不取消粘贴 |
| 状态 | `clipboard_status` 新增 `unauthorized` / `captureState` / `consent`；前端未授权优先级最高，不再折叠为暂停 |
| 加密恢复材料 | `secure::self_check` / `crypto_status` / `mark_recovery_issued` / `mark_recovery_risk_ack`；首次开启加密要求自检 + 恢复材料或风险确认；删除 `maybe_encrypt_blob` 明文降级 |
| 预览缓存 | `preview_data_url` 加密开启时走 `require_encrypted_blob`，失败只返回内存预览；删除条目/分组/清理/清空立即 `remove_preview_caches` |
| 测试 | consent 7 项；db 5 项新增/改写；store 4 项新增 + 2 项改写；前端授权/状态 12 项 + 组件 342 项 |
| 未验证 | Rust 全量编译/测试被共享工作树他人重构阻塞；真实 Windows DPAPI/DACL/监听/粘贴/跨环境恢复未执行 |

本批不改变：CEK/DPAPI/BEK 架构；备份 bundle 格式；数据库表结构；不新增云同步/自动 OCR。
