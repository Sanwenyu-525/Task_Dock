# 手机 → 桌面远程动作通道（S4.1）

- 状态：已实现（代码层），真机未验证
- 适用版本：手机接入协议 v2（TLS-only + 设备令牌）
- 关联：[06-pairing.md](06-pairing.md)（配对与鉴权）、[20-cast-streaming.md](20-cast-streaming.md)（同为「手机发起、桌面执行」的旁路）

## 1. 范围

手机端想让桌面「做一件事」，但**不允许手机下发任意命令**。本通道只做一件事：
把一组**写死的动作类型**翻译成桌面已有的命令层调用，并把结果回传给手机。

做：

- `POST /v1/actions` 提交一个动作，立刻返回动作 ID 与初始状态；
- `GET /v1/actions/{id}` 查询状态（手机轮询，不推送）；
- 四个动作：`workflow.run`、`workflow.cancel`、`scenario.launch`、`clipboard.push`；
- 幂等键、按设备限流、`security_audit_log` 留痕。

不做（明确写在代码注释里，避免以后被顺手扩大）：

- 不接受命令行、脚本、任意 Tauri 命令名、任意文件路径；
- 不做动作取消（除 `workflow.cancel` 这一具体动作本身）；
- 不做服务端推送：手机用 `GET` 轮询，省掉一条长连接；
- 不落库：动作记录只在本进程内存里，桌面重启即丢（重跑由用户重新点）。

## 2. 端点与报文

```
POST /v1/actions          Authorization: Bearer <设备令牌>
{
  "type": "workflow.run",
  "id": "<目标对象 ID>",
  "payload": { ... },           // 可选，按 type 校验
  "idempotency_key": "abc123"   // 可选，8–64 位 [A-Za-z0-9_-]
}
→ 202 { "action": { "id": "...", "type": "...", "status": "running", ... }, "deduplicated": false }

GET /v1/actions/{action_id}
→ 200 { "action": { ..., "status": "succeeded", "result": {...}, "error": null } }
→ 404 not_found（不存在或已过期）
```

`202` 而不是 `200`：提交只代表「已受理」，是否成功要查状态。`status` 取值
`running` / `succeeded` / `failed` / `rejected`；`rejected` 表示参数或白名单不通过，
不进入执行。

## 3. 白名单与参数 schema

| `type` | `id` | `payload` | 桌面调用 |
|---|---|---|---|
| `workflow.run` | 工作流 ID，1–128 字符 | 必须为空或 `{}` | `workflows::engine::start_run` |
| `workflow.cancel` | 工作流 ID，1–128 字符 | 必须为空或 `{}` | `workflows::engine::cancel_run` |
| `scenario.launch` | 场景 ID，1–128 字符 | 必须为空或 `{}` | `commands::scenario::enter` |
| `clipboard.push` | 必须为空 | `{ "text": "..." }`，1–100 000 字符 | `clipboard::store::record_capture` |

拒绝规则（全部返回 `400` + 稳定错误码，且不执行）：

- `action_not_allowed`：`type` 不在表内（含大小写变体、任何命令/脚本名）；
- `action_invalid_payload`：`id` 缺失/超长/含控制字符，或 payload 形状不对；
- `action_payload_too_large`：`clipboard.push` 文本超过 100 000 字符；
- `action_invalid_idempotency_key`：幂等键格式不对（宁可不做，也不猜）。

## 4. 幂等

- 键 = `(设备 ID, type, idempotency_key)`；同键在 **10 分钟**内重复提交，直接返回
  原动作记录，`deduplicated: true`，**不重复执行**。
- 没有幂等键就不去重：手机端网络重试必须自带键，否则可能把同一次点击执行两次。
- 去重表与动作表同域（进程内），上限 128 条，按写入顺序淘汰。

## 5. 限流

- 维度：**每设备**滑动窗口，60 秒内最多 **20 次**提交；
- 超限返回 `429` + `Retry-After: <剩余秒数>` + `action_rate_limited`；
- 查询 `GET` 不计入限流（手机轮询是正常行为）；
- 限流状态不落库、不审计（否则日志会被刷爆），审计只记被拒绝的动作本身。

## 6. 状态机

```
提交 ──白名单/参数/限流通过──► running ──宿主返回 Ok──► succeeded
       │                          └──宿主返回 Err──► failed
       └──拒绝（不执行）────────► rejected
```

- `running` 在提交响应里就返回，手机据此开始轮询；
- `succeeded` 带 `result`（`workflow.run` 回 `run_id`、`clipboard.push` 回 `item_id`，
  其余为 `{}`）；
- `failed` / `rejected` 带 `error`（稳定错误码）+ `reason`（人话，不含令牌/路径）；
- 动作记录保留 30 分钟或最多 64 条，先到者先淘汰；过期后 `GET` 返回 `not_found`。

## 7. 审计

写 `security_audit_log`（迁移 v82），`category = "action"`：

| event_type | 触发 | result |
|---|---|---|
| `REMOTE_ACTION_ACCEPTED` | 通过校验并开始执行 | `ok` |
| `REMOTE_ACTION_SUCCEEDED` | 宿主返回成功 | `ok` |
| `REMOTE_ACTION_FAILED` | 宿主返回失败 | `failed` |
| `REMOTE_ACTION_REJECTED` | 白名单/参数/幂等键/限流拒绝 | `denied` |

字段：`action` = 动作类型（如 `workflow.run`），`subject` = 设备库 UUID，
`correlation_id` = 动作 ID，`reason_code` = 稳定错误码。
**不记录**：动作目标 ID、payload 正文（`clipboard.push` 的文本绝不进审计）、令牌、路径。
高风险的只有 `REMOTE_ACTION_FAILED`，写失败时按 ERROR 上报诊断，其余按 WARN。

## 8. 安全边界

- 通道开在既有 TLS 监听上（默认 47822），复用设备令牌鉴权；**没有新的监听端口**。
- 手机接入开关关闭时不签发动作（`503 mobile_sync_disabled`）。
- 动作执行以**桌面进程自身的权限**运行：手机能让桌面跑一个工作流、进一个场景、
  往剪贴板历史里塞一段文本，但拿不到文件、拿不到 shell、拿不到其它 Tauri 命令。
- 动作类型只能由桌面端代码新增：手机端发什么都不可能扩展白名单。
- 不做「手机 → 桌面 → 手机」的回环动作（避免把手机当执行器）。

## 9. 实现落点

桌面（`src-tauri/src/`）：

| 文件 | 职责 |
|---|---|
| `mobile_sync/remote_actions/mod.rs` | `RemoteActions` 状态：白名单、校验、幂等、限流、动作表、状态机 |
| `mobile_sync/remote_actions/host.rs` | `ActionHost` trait + `AppActionHost`（真实 AppHandle 实现），测试用假宿主 |
| `mobile_sync/server/action_routes.rs` | `POST /v1/actions`、`GET /v1/actions/{id}` |
| `mobile_sync/server/router.rs` | 路由注册、`/v1/actions/{id}` 路径解析与 405 分组 |
| `mobile_sync/part_01.rs` | `MobileSyncState.remote_actions` + `remote_actions_state()` |
| `src/lib.rs` | 启动时 `attach_host(AppActionHost::new(handle))`（主管保持泛型，测试用 MockRuntime） |
| `mobile_sync/audit_events.rs` | 新增 `CATEGORY_ACTION` 与四个事件常量 |

手机端（`apps/mobile/src/features/actions/`）：

| 文件 | 职责 |
|---|---|
| `types.ts` | 动作类型、状态、请求/响应形状 |
| `validate.ts` | 纯函数：动作类型白名单、幂等键、请求构造、响应解析 |
| `service.ts` | 走 `createSecureFetch` 提交/查询，错误码映射 |

本刀不新增页面：动作通道给 S4.2 / S4.3 / S4.5 用，那几个域落地时才有入口。

## 10. 验收方法

```powershell
cd src-tauri
cargo check
cargo test --test mobile_remote_actions     # 白名单/参数/幂等/限流/状态机/审计
cargo test --test mobile_tls_shutdown       # 主管接线不回归

cd apps/mobile
npx tsc --noEmit
npx vitest run src/features/actions         # 纯函数与解析
```

真机清单（**无设备，全部 ENVIRONMENT BLOCKED**）：
手机上点「运行工作流」→ 桌面真的开始跑且手机看到 `succeeded`；
同一请求连点两次只执行一次（幂等）；60 秒内狂点被 429；
关掉手机接入后提交返回 503；`clipboard.push` 的文本能在桌面剪贴板历史里看到。

## 11. 变更记录

- 2026-12-14 首版：定义端点、白名单、幂等、限流、状态机、审计与安全边界；
  动作记录只存内存（不落库），真机未验。
- 2026-12-14 实现：`remote_actions` 模块 + `server/action_routes.rs`；宿主在 `lib.rs`
  接线（不放进泛型主管，避免为了 AppHandle 把主管钉死在 Wry 上）。
  `RecordingHost` 供集成测试使用，生产路径由 `AppActionHost` 走既有命令层。