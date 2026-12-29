# 22 · 手机被控 3B（同 Wi-Fi 免 ADB：本机认证 + 触摸/导航键回传）

2026-12-26 起实施。本文是 3B 的**协议与边界定义**，先于代码；实现见
`apps/mobile/modules/{local-auth,input-control,cast-stream}/` 与
`src-tauri/src/mobile_sync/{control,cast}/`、`server/control_routes.rs`。

> 与 3A 的关系：[20-cast-streaming.md](20-cast-streaming.md) 的 3A 是手机推流、桌面只看画面（v1）；
> 本篇在同一 Wi-Fi、同一 TLS 通道上增加「本机认证 → 触摸/导航键回传」的受控模式（v2）。
> 与 ADB 屏幕控制（[13-android-screen-control.md](13-android-screen-control.md)）完全独立：
> 新链路不使用 ADB、开发者选项或 root，也不与 scrcpy 共用授权。
> 基线依据：`docs/personal-hub/ARCHITECTURE_BASELINE_v1.0.md` D4 / D9 / D10 / D11、§5.2–5.4、§7.2、§8.4、§9、§10、§14、§16。

## 1. 范围（第一期，已确认）

| 做 | 不做（下一期 / 明确不做） |
|---|---|
| 手机端发起受控会话；同 Wi-Fi、已配对、TLS-only | 跨网 / 公网 / WebRTC / 云端信令 / TURN（P4） |
| 每次会话系统设备凭据认证（`DEVICE_CREDENTIAL`：PIN / 密码 / 图案） | 指纹 / 人脸替代、App PIN 降级、跳过认证 |
| 画面：复用 3A JPEG 帧流（长边 ≤1280、q=70、目标 5–10fps） | H.264 / 硬编 / 音频 / 剪贴板 |
| 输入：点击、长按、滑动、滚轮（折算 swipe）、返回 / Home / 最近任务 | 文本输入（`INPUT_KEYBOARD` 不启用）、多指手势、拖拽过程跟手 |
| 单会话；最长 15 分钟；无输入 5 分钟结束并要求重新认证 | 多设备并发、断线自动续连 |
| Windows 被控端 / Windows Hello PoC | 本期不实施、不启用（用户 2026-12-26 确认门禁口径） |

**阶段门**：先完成并实测通过 P5-Android 门禁（M1：本机认证 + 会话门禁 + grant 校验 + 全部失败路径拒绝），
才允许开发或启用任何输入注入代码（M2 起）。任何失败路径不能安全关闭即停止，不降级。

## 2. 拓扑与角色

```
Android TaskDock（被控端，会话状态机唯一事实源）
  ① POST /v1/control/session/request   47822 HTTPS（Bearer 设备令牌 + Ed25519 签名）
  ② 手机本机：系统 DEVICE_CREDENTIAL → LocalAuthGrant（仅内存，单次，≤60s）
  ③ 系统录屏授权（MediaProjection，本会话独立弹窗）
  ④ POST /v1/control/session/ticket    47822 HTTPS（Bearer + session_id + grant）
  ⑤ TLS 连接 桌面:47823 → v2 握手（ticket + session_id + scopes + grant）
  ⑥ 双向：手机→桌面 画面帧（v1 帧格式不变）；桌面→手机 控制帧（JSON，长度前缀）
桌面 TaskDock（控制端）
  · mobile_sync::control 持有待认证会话、grant 校验与单次消费、活动会话与指令序号
  · mobile_sync::cast 的同一 TLS 连接：读帧 + 写控制帧
```

- 监听方向不变：**手机主动连桌面**；手机不开入站端口。
- 端口不变：47822（HTTPS 会话接口）、47823（cast/control TLS）；不新增端口、不新增设置键。
- 总闸复用 `mobile_sync_enabled`：关闭手机接入 → 新会话请求 503、现有会话在监听退出时一并结束。

## 3. 信任与密码学

- **传输**：与 3A 相同的 TLS（自签证书 + 手机端 SPKI pin）+ `mobile_sync` 配对设备令牌。
- **设备身份**：复用 `modules/device-identity`（Ed25519，KeyStore 保护；原生只暴露公钥 / 指纹 / 签名）。
  - 公钥：标准 base64（32 字节，带 `=` 填充）；签名：标准 base64（64 字节）。
  - 指纹：`hex(sha256(raw 32B pubkey))[0..32]`（32 位小写 hex），与 Personal Hub 契约 §1 一致。
  - 身份公钥随 `session/request` 在已鉴权的 TLS 通道内上报，桌面校验 `fingerprint == 指纹(公钥)` 并通过签名验证；
    仅运行期保存（会话快照 / 内存），**不写库、不迁移**。持久身份绑定与双端人工指纹比对不在本期。
- **请求签名载荷**（UTF-8 字符串，Ed25519 签名）：
  `taskdock-control-v1|request|<device_uid>|<session_nonce>|<scopes 逗号连接>|<identity_fingerprint>`
- **Grant 签名载荷**：
  `taskdock-control-v1|grant|<grant_id>|<session_id>|<session_nonce>|<device_uid>|<scopes 逗号连接>|device_credential|<issued_at>|<expires_at>`
  （时间为 unix 毫秒十进制；`scopes` 顺序为 `SCREEN_VIEW,INPUT_TOUCH`）。
- **`LocalAuthGrant`**（由手机原生 `RemoteSessionGate` 在本机生成，仅内存）：
  `{ grant_id, session_id, session_nonce, device_uid, scopes, auth_method:"device_credential", issued_at, expires_at, signature }`；
  单次使用；`expires_at - issued_at <= 60_000`；绑定 controller（桌面）/ target（本机）/ session / nonce / scopes。

## 4. HTTP 接口（47822，均需 Bearer 设备令牌）

请求体上限 4KB；响应 `Cache-Control: no-store`；日志不记签名、grant、nonce 明文，只记事件与结果码。

### 4.1 `POST /v1/control/session/request`

请求：

```json
{
  "scopes": ["SCREEN_VIEW", "INPUT_TOUCH"],
  "session_nonce": "<32 位小写 hex>",
  "device_uid": "<手机安装级标识>",
  "identity_public_key": "<base64 32B>",
  "identity_fingerprint": "<32 位小写 hex>",
  "signature": "<base64 64B>"
}
```

- 校验：会话开关开启；scope 必须是允许集合的子集且非空（`INPUT_KEYBOARD` 等一律 `invalid_scopes`）；
  nonce 为 32 位小写 hex；设备令牌有效且未撤销；`fingerprint == fingerprint_of_public_key(pubkey)`；
  Ed25519 请求签名通过；当前无任何投屏 / 受控会话（否则 409 `cast_busy`）。
- 成功：生成 `session_id`（32 位小写 hex），待认证记录有效期 120 秒；返回
  `{ "ok": true, "session_id": "...", "nonce": "...", "expires_at": <unix ms>, "scopes": [...] }`。
- 错误码：`control_disabled`(503) / `control_busy` 或 `cast_busy`(409) / `invalid_scopes`(400) /
  `invalid_nonce`(400) / `invalid_identity`(401) / `invalid_signature`(401)。
- 同一时刻只允许一个待认证或活动受控会话；新请求覆盖旧待认证记录前必须先由旧记录过期或 cancel。

### 4.2 `POST /v1/control/session/ticket`

请求：`{ "session_id": "...", "grant": { ... } }`。

- 校验：待认证记录存在且未过期；`grant.session_id == session_id`；绑定字段（nonce、device_uid、scopes）一致且
  scopes 与请求一致；`auth_method == "device_credential"`；`issued_at` 不早于请求时间 − 5s；
  `expires_at <= issued_at + 60_000` 且未过期；grant 签名用请求阶段保存的身份公钥验证通过；grant 未被消费过。
- 成功：把会话标记为 `ticket_issued`；签发**绑定该会话**的一次性票据（60 秒，用后即焚，最多存 8 张）；返回
  `{ "port": 47823, "ticket": "<32 hex>", "expires_in": 60, "fingerprint": "<桌面 TLS SPKI 指纹>", "max_fps": 10, "control": { "session_id": "...", "scopes": [...] } }`。
- 错误码：`control_session_not_found`(404) / `control_session_expired`(410) / `grant_invalid`(401) /
  `grant_expired`(401) / `grant_scope_mismatch`(401) / `control_busy`(409)。

### 4.3 `POST /v1/control/session/cancel`

请求：`{ "session_id": "...", "reason": "auth_cancelled" | "auth_failed" | "auth_timeout" | "unsupported" | "projection_denied" | "user_cancelled" | "client_error" }`。

- 只允许取消**未进入活动状态**的会话（待认证 / 已出票据）；活动会话的结束走 TLS `stop` 帧或直接断开。
  取消待认证会话不需要 grant 校验（取消只会减少权限，不会扩大权限）。
- 返回 `{ "ok": true }`；并发取消幂等。

## 5. 会话状态机与时限

手机端 `RemoteSessionGate`（Kotlin 进程内单例）为唯一事实源：

```
IDLE → REQUEST_RECEIVED → IDENTITY_VERIFIED → LOCAL_AUTH_REQUIRED → LOCAL_AUTHENTICATING
     → LOCAL_AUTH_SUCCESS → PERMISSION_GRANTED → SESSION_ESTABLISHING → SESSION_ACTIVE
     → SESSION_EXPIRED | SESSION_REVOKED | SESSION_FAILED
```

- 禁止跳过 `LOCAL_AUTH_REQUIRED`；任何异常分支只能进入 `SESSION_FAILED`，不允许 catch 后推进为授权成功。
- `LocalAuthGrant` 只在 `LOCAL_AUTH_SUCCESS` 生成且仅内存保存；会话结束 / 失败 / 断开即清空；不得写库、写日志。
- 桌面端镜像 `control_state` 供 UI：`waiting_auth`（收到请求）→ `authorized`（已出票据）→ `active`（v2 握手成功）→ `ended`（附带原因）。
- 时限：
  - 待认证记录 120 秒未换票 → 失效（`control_session_expired`）；
  - grant 60 秒内有效、单次消费；v2 握手时消费（`grant_consumed` 后任何重复使用一律拒绝）；
  - 活动会话最长 15 分钟（`max_duration`）；
  - 连续 5 分钟没有任何输入指令 → 结束会话（`idle_timeout`），再次控制必须重新发起并进行本机认证；
  - TLS 断开即结束并销毁授权（严于基线 30 秒上限，不做重连）；
  - 认证失败 / 取消 / 超时 / 不支持 / 录屏拒绝 / 无障碍未启用 → `SESSION_FAILED`，桌面不进入可控制状态。
- 输入活动以桌面成功发出的输入指令计；仅看画面不算输入，不延长 5 分钟空闲窗口。

## 6. 协议 v2

### 6.1 握手（47823，TLS，一行 JSON + `\n`，≤2048 字节）

v1（仅投屏，保持兼容）：

```json
{"v":1,"ticket":"<32 hex>","device":"<device_uid>","w":576,"h":1280,"fmt":"jpeg","fps":5}
```

v2（受控）：

```json
{"v":2,"ticket":"<32 hex>","device":"<device_uid>","w":576,"h":1280,"fmt":"jpeg","fps":5,
 "session_id":"<32 hex>","scopes":["SCREEN_VIEW","INPUT_TOUCH"],"grant":{ ... }}
```

- v2 必须同时带 `session_id`、`scopes`、`grant`；否则 `invalid_control`。
- 桌面顺序：`parse_handshake`（接受 v1/v2；其它版本 `unsupported_version`）→ 核销票据（绑定会话的票据只能配 v2 且
  `session_id` 一致）→ 校验并**消费** grant → `begin_session` → 注册活动控制会话 → 回复：
  `{"ok":true,"session":"...","max_fps":10,"control":{"enabled":true,"scopes":["SCREEN_VIEW","INPUT_TOUCH"]}}`。
- 拒绝错误码：`invalid_handshake` / `unsupported_version` / `invalid_ticket` / `unauthorized` / `invalid_control` /
  `grant_invalid` / `grant_expired` / `grant_consumed` / `busy`。
- v1 握手收到控制票据 → `invalid_ticket`；v2 握手收到普通投屏票据 → `invalid_control`。

### 6.2 手机 → 桌面

沿用 v1 帧格式：`[len u32 BE][seq u32 BE][JPEG payload]`，`len == 8` 为心跳（每 5 秒），单帧 ≤2MB。
支持 `fmt:"jpeg"`，其余拒绝。

### 6.3 桌面 → 手机（控制帧）

`[len u32 BE][UTF-8 JSON]`，`len ≤ 8192`；仅 v2 活动会话可发送。JSON 字段：

| `t` | 字段 | 说明 |
|---|---|---|
| `tap` | `session`, `seq`, `x`, `y` | 归一化坐标 `0..1`，点击时长 60ms |
| `long` | `session`, `seq`, `x`, `y`, `ms` | 长按，`ms` ∈ `[400, 2000]` |
| `swipe` | `session`, `seq`, `pts`, `ms` | `pts` 为 2–64 个 `[x,y]`；`ms` ∈ `[20, 2000]`，由桌面按采样时长折算 |
| `key` | `session`, `seq`, `key` | `BACK` / `HOME` / `RECENTS` |
| `stop` | `session` | 桌面主动断开；不带 `seq`，手机始终接受并结束会话 |

- `seq`：同一会话内桌面从 1 起单调递增（每条输入指令 +1）；手机门禁要求严格递增，回退 / 重复按重放拒绝并终止会话。
- 桌面对输入指令做 60 次/秒节流；发送通道容量 64，满则指令失败并返回可读错误（不静默堆积）。
- 手机端控制指令队列有界（16 条），满则丢弃最旧一条并只执行最新状态；`stop` 不排队。

## 7. 输入语义与安全护栏（手机端）

- 坐标先校验为有限数且在 `[0,1]`，按当前显示尺寸换算成像素；越界即拒绝整条指令（不夹取）。
- `TaskDockAccessibilityService` 只做两件事：`dispatchGesture(GestureDescription)` 注入点击 / 长按 / 滑动；
  `performGlobalAction` 执行 `BACK` / `HOME` / `RECENTS`。
- 门禁前置（缺一不可）：存在 `SESSION_ACTIVE`、scope 含 `INPUT_TOUCH`、未过期、`seq` 递增、
  **非锁屏（Keyguard 未锁定）**、**非系统认证 / 安全窗口**；不满足即拒绝并终止会话（不重试、不降级）。
- 明确不做：读取界面文本、按控件描述查找 / 自动点击、跨应用自动化、静默授权、开机自启恢复。
- 用途披露：首次开启无障碍服务前必须显示范围说明（仅用于用户主动发起的电脑控制会话：查看屏幕、触摸与导航键）。
- 前台服务：`CastForegroundService`（`mediaProjection` 类型）在活动会话期间常驻通知「TaskDock 正在被远程控制」，
  带「停止」动作；会话结束 / 停止 / 断开 / 划掉任务即 `stopSelf`，不保活、不重连。
- 异常路径：无障碍未启用或中途被关闭 → 控制不可用，手机端立即结束会话并通知桌面；不自动开启无障碍。

## 8. 实现落点

### 8.1 手机端（`apps/mobile/`）

| 文件 / 模块 | 职责 |
|---|---|
| `modules/local-auth/`（新增） | Expo 模块 `LocalAuth`：`getCapability`（设备凭据可用性）、`requestDeviceCredential(reason, sessionId)`（系统 `KeyguardManager.createConfirmDeviceCredentialIntent`，仅 PIN / 图案 / 密码，不启用指纹 / 人脸；API 28+；低版本或不可用直接 fail-closed `unsupported`）、`cancel`；只返回结果码枚举，不接触凭据。内含 `RemoteSessionGate`（状态机 / grant 生成与消费 / 时限）。 |
| `modules/input-control/`（新增） | Expo 模块 `InputControl`：`checkAccessibilityEnabled`、`requestAccessibilitySetup`（只跳系统无障碍设置，不自动开启）、`startSessionInput(sessionId, scopes)`、`dispatchTouch(sessionId, cmd)`、`dispatchKey(sessionId, key)`、`stopSessionInput(sessionId)`；`TaskDockAccessibilityService` 与 `InputSessionGate`。 |
| `modules/cast-stream/`（扩展） | `CastSessionConfig` 增加受控字段（`sessionId`、`scopes`、`grantJson`）；`CastSession` v2 握手、保留同一 `BufferedInputStream` 给控制读线程、活动期间按序执行控制帧 / `stop`；`CastForegroundService` 受控文案与停止时清 `InputSessionGate`。v1 仅投屏路径不变。 |
| `src/features/control/remoteControl.ts`（新增） | 编排：生成 nonce → 取身份签名 → `POST /v1/control/session/request` → `local-auth.requestDeviceCredential` → 生成并签名 grant → `POST /session/ticket` → `startCast`（受控模式，触发系统录屏授权）→ 失败 / 取消时 `POST /session/cancel` → `stop`。 |
| `src/screens/CastScreen.tsx`（修改） | 保留「开始投屏」；新增「允许电脑控制」入口、范围披露、状态展示、无障碍引导与「断开控制」。 |
| `src/features/cast/{ticket,service}.ts`（修改/扩展） | 复用现有 `createSecureFetch` + SPKI pin 会话接口调用；`startCast` 选项增加受控字段。 |

### 8.2 桌面端

| 文件 | 职责 |
|---|---|
| `src-tauri/src/mobile_sync/control/`（新增） | `protocol.rs` 纯函数（请求 / grant 结构、签名载荷、验签、控制帧编解码、seq 校验与测试）；`mod.rs` `ControlState`（待认证记录、grant 校验与单次消费、活动会话、指令序号与 mpsc 发送、时限、`mobile-control-state` 事件与快照）。 |
| `src-tauri/src/mobile_sync/cast/protocol.rs` | `PROTOCOL_VERSION_V2 = 2`；`Handshake` 增加 v2 字段与 `parse_handshake` v1/v2 分支；`grant` 结构引用 `control::protocol`。 |
| `src-tauri/src/mobile_sync/cast/mod.rs` | 票据支持绑定 `control_session`；`SessionSnapshot` 增加 `mode`（`view` / `control`）与 `control_scopes`；`issue_control_ticket` / `take_ticket_full`。 |
| `src-tauri/src/mobile_sync/cast/server.rs` | v2 握手校验、grant 消费、活动控制注册；帧循环 select 增加控制指令写出与超时 / 空闲判定；停止时先尽力发 `stop` 帧。v1 分支语义保持。 |
| `src-tauri/src/mobile_sync/server/control_routes.rs`（新增） + `router.rs` | 三条 `/v1/control/session/*` 路由与错误映射；路由表与 405 列表更新。 |
| `src-tauri/src/mobile_sync/server/mod.rs`、`serve.rs` | `ServerCtx` 增加 `control: ControlState`；模块导出。 |
| `src-tauri/src/mobile_sync/supervisor.rs`、`part_01.rs` | `MobileSyncState` 增加 `control` 字段与 `control_state()`；`attach_app` 同时挂到控制状态；`cast::serve` 传入控制状态。 |
| `commands/mobile_sync.rs`、`lib.rs` | 新命令：`mobile_control_status`、`mobile_control_send`、`mobile_control_stop`；注册 handle。 |
| 前端 | `contracts/models/mobile.ts`、`lib/bridge/mobile.ts` 增加控制类型 / 命令；`useMobileCastCore.ts` 增量透出 `control` 状态（不影响胶囊）；`MobileCastSection.tsx` 增加状态徽标、指针覆盖层与控制条；新增 `components/mobile/control/controlMapping.ts`（纯函数）与 `MobileControlOverlay.tsx`；`locales/{zh-CN,en-US}/workbench.ts` 文案。 |

### 8.3 桌面控制 UI

- 等待态提示增加：「在手机上点『允许电脑控制』后会出现在这里」。
- 受控状态徽标：等待手机认证 / 已授权，等待连接 / 受控中 / 已暂停 / 已结束（带原因）；显示设备名与授权范围。
- 画面覆盖层仅在 `session.mode === "control"` 且活动状态下挂载：
  - 单击 → `tap`；按住 ≥600ms 且未移动 → `long`；按下后移动 → 松手发 `swipe`（轨迹抽稀 2–64 点）；
  - 滚轮 → 画面中部为起点的垂直 `swipe`（方向与步长由纯函数换算）；
  - 指针坐标按画面实际显示区域（`object-fit` 缩放后）归一化到 `[0,1]`。
- 控制条：返回 / Home / 最近任务 / 断开（均只在活动受控会话出现）。
- 胶囊面板 `MobileLite` 不获得控制层。

## 9. 失败与降级（全部 fail-closed）

| 现象 | 结果 |
|---|---|
| 设备未设锁屏 / 无设备凭据 / API < 28（或能力不可用） | `local_auth_required` 失败 → 会话 `SESSION_FAILED`（`unsupported`）；不降级 |
| 认证取消 / 失败 / 超时 | 取消或失败；桌面收到 `cancel` → `ended(auth_cancelled/auth_failed/auth_timeout)`，无票据、无控制通道 |
| 录屏拒绝 | 手机取消会话（`projection_denied`）；桌面无画面、无控制层 |
| 无障碍未启用 / 被关闭 | 手机结束会话（`accessibility_unavailable`）并通知桌面；不自动开启、不改用 ADB |
| 待认证 120s 过期 / grant 60s 过期 / 票据 60s 过期 | 拒绝；重新发起完整流程 |
| grant 复用、篡改、扩权、错绑 session/nonce/设备 | 拒绝；不建立会话 |
| 桌面发第二条会话 / 手机重复请求 | 409 `cast_busy` / `control_busy` |
| 版本错配（旧桌面、旧手机） | v1 只投屏保持可用；控制请求在旧端被拒或旧手机不支持入口，不会半开控制 |
| 控制帧乱序 / 重复 / 越权 / 超长 / 未知类型 | 手机拒绝并终止会话（`protocol_violation`） |
| 锁屏 / 系统认证界面 | 拒绝输入（`blocked_window`），会话结束 |
| 5 分钟无输入 / 15 分钟到 / 断线 | 手机结束会话；桌面兜底计时同样结束，清空画面与控制层 |

## 10. 安全边界清单

- 不落盘：grant、nonce、私钥、画面帧、输入指令正文均不写入数据库 / 日志 / 磁盘；只在内存保留。
- 不新增危险权限；Android Manifest 只新增 `BIND_ACCESSIBILITY_SERVICE` 的服务声明及 meta-data。
- 不暴露 ADB / 开发者选项 / root；不监听公网；不新增端口；`mobile_sync_enabled=false` 时全部不可用。
- 配对本身不授予远控权限；每次会话都要设备凭据认证 + 录屏授权 + 独立 grant。
- 手机始终可停止：通知栏「停止」、页面「断开」、划掉应用；桌面断开发送 `stop` 帧后立即结束。
- 桌面端不保存手机身份公钥到数据库；身份指纹仅随会话记录与 UI 展示。

## 11. 验收方法

```powershell
# 桌面
cd src-tauri
cargo check
cargo test --test mobile_cast_protocol        # v1 回归 + v2 握手
cargo test --test mobile_control_protocol     # 签名载荷 / grant / 控制帧 / seq
cargo test --test mobile_tls_shutdown         # 主管起停时投屏/控制监听收尾
# 手机
cd apps/mobile; npx tsc --noEmit; npx vitest run
cd android; .\gradlew.bat :local-auth:compileDebugKotlin :input-control:compileDebugKotlin :cast-stream:compileDebugKotlin
# 桌面前端
npx tsc --noEmit; npx vitest run <相关用例>; npm run build
```

- **AVD 联调**：本机 `taskdock_api35`（Android 15，x86_64）安装 debug APK，测试夹具用 adb 设置锁屏 PIN、开启无障碍、点击系统弹窗；覆盖 M1 失败矩阵、受控闭环、停止与资源释放。**模拟器结论不写成真机验收。**
- **真机**（vivo V2323A / Android 16，当前不在位）：系统凭据弹窗、录屏授权、跨应用点击、通知栏停止、锁屏、切后台、30 分钟长连、断网。能测多少记多少，其余记 `ENVIRONMENT BLOCKED`。
- 七类场景与安全负例见实施方案 §7（正常 / 异常 / 边界 / 状态 / 兼容 / 回归 / 交互）。

## 12. 变更记录

- 2026-12-26 首版：定义 3B 受控模式范围、Ed25519 请求 / grant 签名、三条会话 HTTP 接口、v2 握手与控制帧、会话状态机与时限、输入护栏、文件落点与验收方法；用户已确认四项取舍（P5-Android 先决 / 触摸+导航键 / 复用 3A 画面 / 手机端发起）。