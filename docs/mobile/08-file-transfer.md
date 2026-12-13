# 手机文件互传

> 双向传输走 TLS v2。2026-12-06 增加持久化前台任务、幂等上传和桌面完成对账，并在 vivo V2323A / Android 16 上经无线局域网验证双向传输、取消和重启续传。覆盖范围见 §8。
>
> 2026-11-12 增量：分块请求与同步共用安全通道；已配对连接**缺少 SPKI 指纹时拒绝传输**
> （fail-closed，不再以首用信任发送令牌）。
>
> **2026-11-13 真机收口**：v2 传输首次在物理机跑通（桌面→手机 16KB、手机→桌面 8KB，
> 双向 SHA-256 一致）；**手机端下载后本地 SHA-256 复核已实现**——JS 分块解密处流式
> 摘要（`src/lib/sync/sha256.ts`，FIPS 180-4），与桌面清单不一致时删除半成品并报错
> （fail-closed）。同轮修复 `SecureHttpModule` 未落地请求方法/头部/请求体（曾导致
> POST 变无头 GET、Bearer 丢失）。真机验证经 `adb reverse` 通道完成（本机防火墙
> Private profile 未放行 LAN 入站），真实局域网使用需放行桌面端入站。

## 1. 范围与入口

| 已实现（v1） | 未实现（下一轮） |
|---|---|
| 电脑 → 手机：桌面选择文件、手机下载到用户选定目录并保存接收记录 | 锁屏持续传输、多文件并发（当前严格串行） |
| 手机 → 电脑：系统文件选择、分块上传、落盘到应用数据目录 | iOS 接收目录（SAF 为 Android 专属） |
| 分块加密（XSalsa20-Poly1305）、AAD 绑定文件与序号 | 传输限速、流量统计、失败自动重试队列 |
| 完成后 SHA-256、大小、分块数校验 | 电脑端自动加入文件暂存架（当前手动「在文件夹中显示」） |
| 桌面撤回、手机本机隐藏、启动时对账未完成上传 | 手机定向投递 |

入口：
- 桌面端：左侧导航「手机互传」（发送文件 / 打开接收文件夹 / 记录列表；配对与设备状态同页）。
- 手机端：工作区 → 文件集合 → 文件互传。
  文件行用 13 种自绘类型图标区分 PDF/文档/表格/演示/图片/视频/音频/压缩包/代码/文本/
  Markdown/APK/通用，不再在图标里写扩展名；方向只由底色与分组表达。

## 2. 存储与数据表

桌面端根目录：`data_dir/mobile_files/`

| 子目录 | 用途 |
|---|---|
| `outbox/` | 桌面端提供给手机下载的副本（发送时复制，原文件变动不影响已提供内容） |
| `inbox/` | 手机上传完成后落盘的文件 |
| `tmp/` | 上传中的 `{id}.part`。启动时核对完成日志与已提交的分块进度 |

SQLite 迁移 **v45** 新增 `mobile_files`：

```sql
CREATE TABLE mobile_files (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL CHECK (direction IN ('to_phone', 'to_desktop')),
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  stored_path TEXT NOT NULL DEFAULT '',
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  received_chunks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
```

- `stored_path` 只在桌面进程内使用，**不序列化给手机**；桌面 UI 通过命令定位文件。
- `mobile_files` 已登记 `backup::is_local_transient_table`：备份只写空 section，
  恢复忽略，避免把指向本机路径的记录迁移到另一台机器。
- 桌面 v132 为原表增加可空 `client_transfer_id` 和 `upload_request_name`，并对非空键建立设备内唯一索引。旧行保留 NULL，互传表沿用原有备份排除策略。回退旧桌面前须用新版完成对账并处理在途上传；旧程序启动时会清理 pending，无法保留新版上传进度。
- 12 月 4 日便携版的专用热修在 v124 库上只追加这两列和索引，同一事务建立固定只读视图 `mobile_upload_schema_backport` 作为标记，保留 `user_version=124`。以后升级主线时仍逐项执行 v125–131。到 v132 时，先验证视图定义、两列类型、可空性和部分唯一索引，再移除标记并推进版本。结构不符会回滚当前迁移，便于核查；已保存的任务键与收件记录继续沿用。
- 手机 SQLite v13 追加本机任务表，持久化配对身份、任务键、源/目标 URI、远端记录、进度、结果和错误。远端清单仍按需获取，接收目录偏好沿用 kv。见[移动端数据模型](02-data-model.md)。

## 3. 协议与端点

所有端点与同步接口共用 Bearer 设备令牌与同一把派生密钥
（`SHA-512("taskdock-sync-v1:" + SHA-256(token))[0..32]`）；请求/响应都是
`{v,n,d}` 加密信封，明文内嵌 AAD（方法 + 完整路径）。

| 方法 | 路径 | 请求 data | 响应 data |
|---|---|---|---|
| GET | `/v1/files` | — | `{ files: [...] }` |
| POST | `/v1/files` | 旧客户端 `{ name, size }` | 旧行为，每次独立创建 |
| POST | `/v1/files/uploads` | `{ name, size, clientTransferId }` | `{ file }`，含 `client_transfer_id`；部分上传重放另含 `received_sha256` |
| GET | `/v1/files/{id}/chunk/{index}` | — | `{ index, data: base64 }` |
| POST | `/v1/files/{id}/chunk/{index}` | `{ data: base64 }` | `{ file }` |
| POST | `/v1/files/{id}/complete` | `{}` | `{ file }` |
| POST | `/v1/files/{id}/delete` | `{}` | `{ deleted: true }` |

手机端先校验列表信封，再逐条解析记录。源码中的文件页会显示格式校验未通过的条数，保留其他可用记录，并区分空列表与全部记录无效。创建、分块及完成操作的单条响应仍需通过完整校验。此项兼容修复已通过定向测试，尚未内置到本次验收的 0.1.20（68）安装包。

AAD：
- 列表：`taskdock-sync-v1|GET|/v1/files`
- 创建：旧入口 `taskdock-sync-v1|POST|/v1/files`，幂等入口 `taskdock-sync-v1|POST|/v1/files/uploads`。
- 分块：`taskdock-sync-v1|{GET|POST}|/v1/files/{id}/chunk/{index}`
- 完成：`taskdock-sync-v1|POST|/v1/files/{id}/complete`
- 删除：`taskdock-sync-v1|POST|/v1/files/{id}/delete`

把分块密文换到另一个文件或另一个序号会因 AAD 不匹配而解密失败；跨端点重放同理。

幂等入口先按已认证设备和任务键查原记录，再检查 pending 名额。同键且原始文件名、大小一致返回同一 ID；参数不同返回 409，清洗后同名仍能区分。键为 1–128 个 ASCII 字母、数字、下划线或连字符，手机使用 UUID。用户删除远端记录后其键随记录释放。

**Breaking Change: No（旧客户端访问新服务）**。新版上传需要桌面支持新入口，旧桌面返回 404/405 时提示升级。手机不会向旧入口补发有副作用的请求。现有下载要求清单具有 SHA-256，旧服务若缺少有效摘要，手机会明确拒绝。

## 4. 分块、上限与校验

- 单文件上限 **200 MB**，空文件拒绝；分块明文 **192 KB**。
- 请求体上限：分块 512 KB（base64 + 信封余量），其余 JSON 1 MB / 4 KB。
- 上传只接受下一块（`index == received_chunks`）或上一次已确认的块（`index + 1 == received_chunks`）。带任务键的上传逐字节核对重复块，内容一致才确认，内容不同返回 `409 conflict`。旧入口创建的上传保留原有的上一块重写行为。
  跳块返回 `409 conflict`，长度不符返回 `400 invalid_request`。
- 完成时校验块数、长度与 SHA-256，将摘要写入 pending 行作为完成意图，再把临时文件改名到 `inbox/{id}-{name}`，最后提交 ready。完成请求和启动恢复共用对账逻辑。改名前核对临时文件，改名后核对 inbox 内容；旧版已改名但尚未记 ready 的窗口按记录的确定性路径恢复。校验失败保留可追查的记录。
- 具备任务键的未完成上传保留已提交前缀，重启时修剪超前于数据库进度的尾部；缺少任务键的旧协议未完成上传仍依原策略清理。手机续传部分文件前重新核对本地前缀摘要，避免同尺寸替换文件拼接出错误内容。
- 记录删除只允许删除 `mobile_files` 根目录内的普通文件；符号链接、越界路径与
  非普通文件一律拒绝。手机端只能删除自己的上传或任意 `to_phone` 记录。

## 5. 手机端实现

- 选文件：`expo-file-system` 58 的 `File.pickFileAsync({ multipleFiles: true })`
  （Android `ACTION_OPEN_DOCUMENT`），不需要 `expo-document-picker`。
- 读分块：`File.open(FileMode.ReadOnly)` + `FileHandle.readBytes`，循环补齐；
  单次上传最多 20 个文件，严格串行。
- 接收目录：`Directory.pickDirectoryAsync()`（`ACTION_OPEN_DOCUMENT_TREE`，
  持久化 URI 授权），URI 存 kv；首次下载未选择时现场弹出。
- 写分块：`Directory.createFile(name, mimeType)` + `File.open(FileMode.WriteOnly)`；
  SAF `content://` 不支持 `ReadWrite`，下载只使用写模式。失败/取消时**先关句柄再删半成品**：
  SAF 在文件句柄未关闭时 `delete()` 会失败（真机实测），顺序反了会在用户目录留下
  大小不对的文件。
- 打开文件：`File.preview()` 交给系统查看器；不使用 `expo-sharing`。
- 接收前检查清单的 SHA-256 恰好为 64 位十六进制，边写边计算摘要和总字节数，全部匹配且关闭句柄成功才记录完成。登记过目标 URI 的下载中断后可校验并认领完整文件，已知半成品从头下载。
- 协调器在第一次创建请求前登记任务，独立于文件页执行。换页后仍可在前台传输，重进可读取本机任务和接收 URI。取消会中止在途请求并在分块间检查。进程重启后由用户继续，按原配对身份和任务键核对创建/完成结果。原生后台服务与锁屏持续执行均未实现。
- 取消上传时保留远端状态待核对，用户可从“发往电脑”明确移除自己的上传。已撤回的记录释放任务键；已完成或已取消的其他本机任务不会自动重新发送。
- 布局：主操作固定在底部操作区，列表再长也不用滚到底；传输中同一位置切换为
  「已传字节 / 总字节 + 百分比 + 取消」，进度不随列表滚走。列表按「来自电脑 /
  发往电脑」分组，行内显示扩展名色块、名称、大小和时间。来自电脑的记录可在本机隐藏，发往电脑的文件可确认删除桌面副本；
  ready 用中性色，只有接收中（琥珀）与失败（红）上色。320dp 窄屏隐藏 ready
  状态胶囊，把宽度让给文件名与时间。支持下拉刷新。
- 文件名：`expo-file-system` 的 `File.name` 只取 URI 末段；vivo 文件管理器返回
  `document:<数字>` 而不是显示名，`uploadDisplayName()` 识别这种值后回退为
  `手机文件-YYYYMMDD-HHmmss.<扩展名>`（扩展名由 MIME 推断）。AOSP 路径式 URI 不受影响。

## 6. 安全边界

- 业务数据（文件名、大小、分块内容）为「TLS + 加密信封」双层保护（2026-11-12 起与
  配对/同步共用同一 TLS-only 监听，见 [06-pairing.md](06-pairing.md) §5.1）；
  TLS 元数据（端点、时间、请求大小）仍可见。
- 令牌只进 `Authorization` 头；桌面端只存 SHA-256 哈希，`stored_path` 不下发。
- 文件名在落盘前清洗：取末段、替换 Windows 非法字符、去尾部点/空格、
  规避 `CON`/`NUL`/`COM1` 等保留名，长度上限 120 字符。
- 上传临时文件只在 `tmp/`；完成前不可下载（`read_chunk` 只接受 `to_phone` 且 `ready`）。
- 日志只记录错误类别与计数，不记录文件名、路径、令牌或分块内容。

## 7. 已知限制

1. 文件页上传支持按服务端已确认前缀继续；下载不保存分块断点。
2. 严格串行：同一时刻只跑一个传输，批量文件逐个执行。
3. 无文件类型限制与病毒扫描；接收目录由用户显式选择，桌面端接收目录固定在应用数据目录。
4. 200 MB 上限由手机端 JS 加密与内存约束决定；更大文件需要流式加密改造。
5. 桌面的 outbox 是共享发件箱。新版手机隐藏只作用于当前配对的本机记录，其他手机仍可下载。旧客户端的共享删除或桌面撤回会移除托管副本。数据可见性、定向投递和删除权限的分步迁移见 [ADR 0034](../adr/0034-mobile-file-delivery.md)。
6. iOS 未实现（接收目录选择依赖 Android SAF）。
7. vivo 文件管理器不返回原显示名：上传文件使用时间戳回退名，需在桌面重命名；
   AOSP 选择器返回路径式 URI 时可保留原名。
8. Android SAF 创建目标和 SQLite 登记目标 URI 分两步执行。如果进程在两步之间退出，接收目录可能留下空文件。已登记的 URI 才能在恢复时安全核对。

## 8. 验证范围

| 可靠性回归 | 自动化入口 | 真机边界 |
|---|---|---|
| 创建响应丢失、同键参数冲突、并发创建与配额、完成响应丢失 | Rust `files/upload*_tests.rs`、`server/tests/upload_protocol.rs`；移动端 `files.test.ts`、`fileTransferTasks.test.ts` | 未执行新版手机与桌面的断网联调 |
| 移动前后和两次数据库提交边界 | Windows 文件共享冲突、SQLite 故障触发器及关闭/重开数据库 | 未执行操作系统断电实验 |
| 双设备列表、分块下载、旧协议删除、本机隐藏 | `server/tests/device_files.rs` 的两个已认证设备身份；移动端任务测试的本地隐藏 | 一台真机隐藏后，同一 outbox 记录仍为 ready，桌面副本哈希一致。双物理手机联调未执行 |
| 摘要缺失、畸形、长度与内容错误、页面进出、进程重建与目标认领 | `fileIo.test.ts`、`fileTransferTasks.test.ts`、`filesTaskLifecycle.test.ts` | 真机 SAF 下载 196,645 字节并核对 SHA-256。摘要为空时明确报错，接收目录无同名文件。其他异常见自动化用例 |

2026-12-06，正常内部包保留数据覆盖安装。独立验收包与正常包使用相同的 Hermes 字节码和 arm64 原生库，通过固定证书指纹的 Wi-Fi 配对连接隔离桌面。上传 280,800 字节后，桌面实际文件与手机源文件摘要一致。另一笔 16,779,264 字节的上传在第 2/86 块时强制结束手机进程；冷启动后显示已暂停，手动继续并离开文件页，原远端记录最终 ready，桌面文件与源文件哈希一致。另选 64 MiB 测试文件，在传输中取消，手机记录已取消，桌面保留待核对的 pending 记录。

同日又在常用 Windows 便携版与手机常用安装包 0.1.20（68）上完成实传。手机原先信任开发版证书，经用户选择改配常用版。常用版清单中的旧共享记录 `mf_seed_1` 指向缺失文件，编号也不符合协议；经用户批准将该记录标为失败后，手机恢复正常读取。电脑发出的 7,187 字节文件下载到手机已有的接收目录，手机发回的 8,539 字节文件落入电脑收件箱。两个方向均对发送端和接收端的磁盘文件核对了大小和 SHA-256。

### 2026-11 历史验收

| 项 | 通道 | 结果 |
|---|---|---|
| Rust 数据层单测（分块/重试/完成校验/路径安全/恢复/设备隔离） | A | **9/9 PASS** |
| 桌面端前端类型检查 | A | `npx tsc --noEmit` exit 0 |
| 移动端类型检查 | A | `npx tsc --noEmit` exit 0 |
| 协议级上传/下载/删除（Node 加密客户端 → 隔离桌面端） | C | **20/20 PASS** |
| 手机端真机上传/下载/打开/删除（vivo V2323A） | D | **PASS**：640B 下载内容一致、54B 上传 SHA-256 一致、删除后桌面 0 行且目录为空 |
| 手机端 UI 真机走查（vc18） | D | **PASS**：空态、分组列表、2.4MB 下载进度、640B 打开、20MB 上传（底部进度 93% / 第 1/1 个）、取消后 SAF 半成品删除、桌面 inbox SHA-256 一致 |
| 最终 APK | — | 0.1.6 / versionCode 18，arm64-v8a，sha256 `605cbc8a…`，非 debuggable，覆盖安装后配对保持 |

真机条件与截图见 `tmp/acceptance/mobile-file-transfer/report.md` §5；
本轮 UI 走查与取消修复见 `tmp/acceptance/file-transfer-ui/report.md`。

证据与命令见 `tmp/acceptance/mobile-file-transfer/`。

## 9. 采集资产导入暂存架与失败分类（2026-11-15）

手机采集资产（`capture_assets` + `capture_destinations`）上传完成后可直接导入桌面暂存架；
**传输记录与暂存架托管副本是两个生命周期**，任一侧删除都不影响另一侧。

### 9.1 新增端点

| 方法 | 路径 | 请求 data | 响应 data | 失败语义 |
|---|---|---|---|---|
| GET | `/v1/shelf/groups` | — | `{ groups: [{ id, name, builtin }] }` | 401 未授权；404 路由不存在（旧桌面端） |
| POST | `/v1/files/{id}/shelf` | `{ group_id?: string \| null }` | `{ file }`（含 `shelf_item_id` / `shelf_imported_at` / `shelf_group_id`） | 400 分组非法；401 未授权；404 记录不存在/不属于本设备/路由不存在；409 记录未完成或方向不符；429 并发过多 |

AAD：
- 分组列表：`taskdock-sync-v1|GET|/v1/shelf/groups`
- 导入暂存架：`taskdock-sync-v1|POST|/v1/files/{id}/shelf`

`group_id` 缺省、`null` 或空串 = 默认分组；不存在的分组在复制**之前**失败（400），
不会留下空分组或半成品条目。

### 9.2 生命周期隔离（桌面端）

- 导入以 `mf-{mobile_file_id}` 作为稳定 `shelf_items.id`：重复导入返回同一条，被删后可重新导入。
- 导入成功后复制**独立托管副本**：删除 `mobile_files` 记录不会删除暂存条目；
  删除暂存条目也不会删除 `mobile_files` 的 `inbox` 副本。
- 导入失败不删除上传记录，记录保持 `ready`，手机端可重试导入（不必重新上传）。
- 暂存架配额不足时导入整体失败，不留下条目、分块或链接字段。

### 9.3 版本不兼容（旧桌面端）

旧桌面端没有上述两条路由，统一返回 404。手机端只在**收到 404 时**多用一次只读探测
（`GET /v1/shelf/groups`）：

| 探测结果 | 归因 | 手机端表现 |
|---|---|---|
| 也 404 | 桌面端版本过低 | `not_supported`：`desktop=done`、`shelf=failed`，提示升级桌面端 |
| 401/403 | 授权问题 | 用授权错误覆盖 404，停止整批并提示重新配对 |
| TLS/握手失败 | 安全失败 | 保留 TLS 错误，fail-closed，绝不降级为离线 |
| 成功 | 接口存在，404 是记录本身的问题 | `not_found`：`shelf=failed`，提示远端记录不存在，可重新发送后再导入 |

上传结果不会因为「不支持暂存架」被回滚，也不会被伪报成整体成功。

### 9.4 移动端统一失败分类（`src/lib/sync/transferError.ts`）

分类只依据 **HTTP 状态码 + 错误体业务码 + 原生错误码**，不匹配任何中文文案。

| 输入 | kind | 目的地状态 | 自动重试 | 整批中止 |
|---|---|---|---|---|
| 401 | auth | failed | 否 | 是 |
| 403 | forbidden | failed | 否 | 是 |
| 404 + 分组探测 404、405、501 | not_supported | shelf、groups 端点 failed 但不中止；list、create 端点中止 | 否 | 视端点 |
| 404 + 分组探测成功 | not_found | shelf=failed（desktop 已 done） | 否 | 否 |
| 408 | timeout | pending | 是 | 否 |
| 409 | conflict | pending（等待用户手动重试） | 否 | 否 |
| 429 | rate_limited | pending | 是 | 否 |
| 500 / 502 / 503 / 504 | server | pending | 是 | 否 |
| 其它 5xx | server | pending（等待手动重试） | 否 | 否 |
| 其它 4xx | invalid_request | failed | 否 | 是 |
| 原生 `E_PIN_MISMATCH` / `E_TLS_HANDSHAKE` | tls | failed（fail-closed） | 否 | 是 |
| 非 https / `E_INSECURE_URL` | insecure | failed | 否 | 是 |
| 原生 `E_REQUEST_TIMEOUT` / 30s 超时 | timeout | pending | 是 | 否 |
| 原生 `E_NETWORK`（连接被拒/DNS/断网） | offline | pending（`offline=true`） | 是 | 否 |
| 原生 `E_UNKNOWN` / 未知异常 | unknown | failed | 否 | 否 |
| 用户取消 | cancelled | cancelled | 否 | 否 |

分块请求最多 4 次尝试（首次 + 3 次），退避 600 / 1500 / 3000 ms；
只有 408、429、500/502/503/504、明确网络连接失败会重试；409 保留 pending 但不自动重复。
`files.ts` 的自动重试判定只调用 `transferError.ts` 的 `isAutoRetryableTransferFailure()`，
不再维护第二份状态码白名单。

### 9.5 重试幂等

- 超时重发上一块时，带任务键的上传按 §4 校验已写入内容。旧入口创建的上传依赖客户端重发相同字节。
- `complete` 对已 `ready` 的记录直接返回原记录（重复调用无副作用）。
- 同一文件重发时，手机端先 `list` 再按 `sha256 + size` 复用已 `ready` 的远端记录，
  不再 `create` 第二条；文件名被桌面端清洗过也不影响匹配。
  **取舍**：同一内容重复发送不会在桌面 `inbox` 产生第二份副本（幂等优先）。
- 采集资产有独立的重试编排。文件互传页的持久化上传按 §3–5 的任务键与已确认分块进度继续。

### 9.6 暂存资产清理与 pending 保留

`cleanupStagedAfterRun()` 只在本次会话的素材**没有任何待处理目的地**时删除 staged 记录和本地文件。
`pending` 与 `failed`、`cancelled`、`running` 一样属于未完成状态：

- 上传成功、暂存架 409/429/网络中断 → `desktop=done`、`shelf=pending`；此时必须保留资产记录、
  本地文件和 `remoteId`，否则用户会失去“只重试暂存架”的入口。
- 只有所有目的地均为 `done`（或素材已转为 `saved`）时才允许清理。
- 清理删除数据库行成功后才删文件；删除失败保留可诊断信息，不静默吞掉。

## 变更记录

- 2026-11-09 首版：双向分块传输、v45 `mobile_files`、桌面设置页文件列表、
  手机文件互传页；明确断点续传、并发队列与 iOS 未实现。
- 2026-11-09 真机验收：vivo V2323A / Android 16 完成 640B 下载（SAF + 阅读器）、
  54B 上传（SHA-256 一致）、删除清理；发现 vivo 选择器返回 `document:<id>` 作为文件名，
  增加 `uploadDisplayName` 回退；最终 APK 0.1.6/vc13 sha256 `6356f581…`。
- 2026-11-09 UI 优化：手机端改为底部固定操作区（发送 / 传输进度 + 取消）、按方向分组、
  扩展名色块、状态只对接收中/失败上色、字节进度、下拉刷新与分方向空态；桌面端设置页
  文件列表按方向分组，增加状态胶囊与空态说明，窄窗隐藏 ready 胶囊并压缩间距。
  验证见 `tmp/acceptance/file-transfer-ui/report.md`。
- 2026-11-09 UI 真机走查与修复（vc18）：vivo V2323A 验证空态、列表、下载进度、打开、
  20MB 上传与取消。发现并修复 3 个真实问题：接收位置卡片在 `GlassCard` 纵向容器里
  「更改」掉行；取消只在 `client.cancel()` 时中止在途请求，分块之间会继续下载；
  SAF 半成品在句柄未关闭时删除失败。修复后 100MB 下载取消，半成品文件被删除，
  桌面 inbox 收到的 20MB 上传文件 SHA-256 与手机源文件一致。最终 APK
  0.1.6/vc18 sha256 `605cbc8a…`。
- 2026-11-09 设备 Tab 与文件类型图标（vc20）：手机端入口从「设置 → 手机与同步」迁到
  底部「设备」Tab；文件行不再写扩展名，改为 13 种 View 自绘类型图标（形状区分类型，
  方向色区分来源）。桌面端左侧导航新增「手机互传」页，设置页移除「手机与同步」。
  真机 vc20/vc21 复验 5 Tab、设备页、13 种图标与明暗主题；vc21 补入口文案后的空态。
  桌面端通道 B 复验 400/320 宽、明暗主题与 320 地址行折行。最终 APK 0.1.6/vc21
  （sha256 见验收报告）。- 2026-11-12 传输硬切 TLS（协议 v2）：文件互传与配对/同步共用同一 TLS-only 监听，
  分块协议、AAD 与信封格式不变（`api_version` 1→2，旧 APK 需升级并重新配对）。
  手机端下载完成后的本地 SHA-256 复核仍未实现（expo-crypto 58 无文件摘要/流式哈希
  API；桌面端在 complete 时已计算并落库 SHA-256，`received/failed` 状态据此判定），
  列为下一轮增强（需新增原生摘要能力）。
- 2026-11-13 真机收口：v2 文件互传真机双向 PASS（16KB 下载三方哈希一致且本地复核未
  报错、8KB 上传桌面 inbox 落盘哈希一致）。手机端本地 SHA-256 复核以 JS 流式实现补齐
  （原生 DigestInputStream 不可行的根因：响应体是加密信封密文，明文只在 JS 解密后存在；
  expo-crypto 无流式 API）。新增 `sha256.test.ts`（NIST 向量 + node:crypto 交叉）与
  `fileIo.test.ts`（匹配/不匹配删除/大写归一/取消回归）。
- 2026-11-15 采集资产 → 桌面暂存架：新增 `POST /v1/files/{id}/shelf` 与
  `GET /v1/shelf/groups`（§9），冻结「上传成功 ≠ 暂存架导入成功」的双目的地状态；
  统一传输错误分类（401/403/404/408/409/429/5xx/TLS/离线/取消），修复
  `files.ts` 把 `FileHttpError` 重新包成 `AppError("network")` 导致状态码丢失、
  401 被写成「等待电脑」的根因；旧桌面端 404 走只读能力探测，明确提示升级。
  手机端自动化 39 文件 / 355 例通过，桌面端与真机验收结果见任务报告。
- 2026-11-15 第三轮收口（vc59 / 0.1.11）：
  - 暂存架成功必须由桌面返回真实 `shelf_item_id`；200 但缺 id 记 `invalid_response`，
    `desktop=done`、`shelf=failed`，不再把「没有抛异常」当作入架成功。
  - 上传/暂存架 Toast 统一按 `SendOutcome` 判定；批量显示「成功 N · 等待 N · 失败 N · 取消 N」，
    单条失败不再显示「已发送到电脑」。真机撤销设备后实测红色「有失败 / 电脑✖」。
  - 系统选择器 `content://` 导入改用 `FileHandle` 分块复制到应用私有目录，支持 PDF、
    JPEG、未知大小、Unicode 文件名；失败删除半成品；数据库只保存 TaskDock 稳定路径。
  - 系统分享 `ShareIntentModule.kt` 在模块 OnCreate 即复制 URI，优先 Activity resolver，
    `SecurityException` 区分「发送方未授予 FLAG_GRANT_READ_URI_PERMISSION」与「URI 授权已失效」；
    adb 仅 `EXTRA_STREAM`、无 ClipData 的 PDF 分享仍会被系统拒绝，不能当作真实文件管理器结论。
  - 相同 SHA 的素材按 `takeReusableRemote` 复用同一远端文件；若产品要求一素材一远端记录，
    需要另行定义去重策略；UI 的「已发电脑」仍表示该素材可复用远端，不等于新建了独立文件。
  - 双向删除隔离：删除 ShelfItem 不影响 mobile_file/inbox 副本；删除 mobile_file 记录不影响
    ShelfItem/托管副本。删除 ShelfItem 后 `mobile_files.shelf_item_id` 仍可能陈旧，需后续清理。
  - 取消上传：service 已支持 `isCancelled` 与 `cancelled` 状态，但 `CaptureStashScreen` 忙碌遮罩
    尚无用户取消入口，真机取消未验收；列为 UI 主线交接项。


- 2026-11-15 第四轮收口（0.1.13 / vc61，源码基线 e5cb764 之上）：
  - 取消上传统一使用 `TransferCancelToken`（`features/capture/cancel.ts`）：UI 忙碌面板的「取消上传」
    同时置位业务令牌并调用当前 `FileClient.cancel()`，中止在途 HTTP；每个分块前后、`complete` 前、
    上传返回后、暂存架导入前/中都会检查。取消只写 `cancelled`，不删除本机文件；已经返回 `ready`
    的当前文件不因取消被清理或改写成 cancelled，只停止后续条目。
  - 批量取消语义：当前项按真实竞态记 `done` 或 `cancelled`，未启动的后续项写 `cancelled` 或
    明确未执行；暂存架导入取消时 `desktop` 保持 `done`、`shelf=cancelled`，重新尝试复用 remoteId
    只导入暂存架，不重传文件。
  - 桌面 `shelf::delete_matching` 在删除事务内同步清空 `mobile_files.shelf_item_id /
    shelf_imported_at / shelf_group_id`；传输记录与 inbox 文件不删除，受保护/幸存条目不清理。
  - 手机 `GET /v1/files` 对账：只有响应中**明确存在** `shelf_item_id=null` 时才把本地
    `shelf=done` 修正为 `failed` 并清空过期 `remoteShelfId`；字段缺失（旧桌面端）不解释为删除。
    保留 `desktop=done`，现有重试入口用同一 remoteId 重新导入。
  - 相同 SHA 的复用语义仍保留：手机五条素材可能只对应一个桌面 ready 文件；验收必须按
    `remoteId + SHA-256` 区分「复用」与「独立上传」，不能按 UI 行数推断桌面文件数。
