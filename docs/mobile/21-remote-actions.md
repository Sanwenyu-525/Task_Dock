# 手机 → 桌面远程动作通道（S4.1 / S4.2 面板）

- 状态：已实现（代码层），真机未验证
- 适用版本：手机接入协议 v2（TLS-only + 设备令牌）
- 关联：[06-pairing.md](06-pairing.md)（配对与鉴权）、[20-cast-streaming.md](20-cast-streaming.md)（同为「手机发起、桌面执行」的旁路）

## 1. 范围

手机端想让桌面「做一件事」，但**不允许手机下发任意命令**。本通道只做一件事：
把一组**写死的动作类型**翻译成桌面已有的命令层调用，并把结果回传给手机。

做：

- `GET /v1/catalog` 只读目录：返回工作流与场景的 id、名称、描述、开关与计数
  （手机端面板据此列出可点的目标，2026-12-19 新增）；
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

### 2.1 只读目录 `GET /v1/catalog`（S4.2，2026-12-19）

```
GET /v1/catalog           Authorization: Bearer <设备令牌>
→ 200 {
    "workflows": [
      { "id": "...", "name": "...", "description": "...", "enabled": true, "step_count": 3 }
    ],
    "scenarios": [
      { "id": "...", "name": "...", "icon": null,
        "app_count": 2, "url_count": 1, "folder_count": 0 }
    ]
  }
→ 401 unauthorized（缺令牌 / 令牌无效）
→ 503 mobile_sync_disabled（手机接入开关已关闭）
```

> 开关关闭时 `serve` 的配置巡检（每 2 秒）通常已停止监听并断开连接；路由层的 503 是
> 纵深防御，覆盖巡检窗口内或监听尚未收拢时到达的请求（测试直接起 `handle_conn` 验证该分支）。

- 与 `/v1/actions` 同一套鉴权、开关校验与 TLS 通道；明文 JSON（目录不含业务正文，不进同步信封）。
- **字段白名单**：只下发上表列出的展示字段。工作流步骤 `params`、场景的 `apps_json` /
  `urls_json` / `folders_json`（应用路径、网址、目录）一律不下发；实现用逐项 `json!`
  映射，不复用完整桌面行结构，以后加字段不会自动泄露。
- 排序沿用桌面两个领域函数：工作流按 `sort_order`，场景按更新时间。
- 停用的工作流照常列出，`enabled: false` 让手机端把「运行」按钮置灰。
- 空库返回 `{ "workflows": [], "scenarios": [] }`（200），不是错误。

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
| `mobile_sync/server/catalog_routes.rs` | `GET /v1/catalog`（只读目录，字段白名单） |
| `mobile_sync/server/router.rs` | 路由注册、`/v1/actions/{id}` 路径解析与 405 分组 |
| `mobile_sync/part_01.rs` | `MobileSyncState.remote_actions` + `remote_actions_state()` |
| `src/lib.rs` | 启动时 `attach_host(AppActionHost::new(handle))`（主管保持泛型，测试用 MockRuntime） |
| `mobile_sync/audit_events.rs` | 新增 `CATEGORY_ACTION` 与四个事件常量 |

手机端（`apps/mobile/src/`）：

| 文件 | 职责 |
|---|---|
| `features/actions/types.ts` | 动作类型、状态、请求/响应形状；目录条目 `CatalogWorkflow` / `CatalogScenario` |
| `features/actions/validate.ts` | 纯函数：动作类型白名单、幂等键、请求构造、响应解析、目录解析、`newIdempotencyKey` |
| `features/actions/service.ts` | 走 `createSecureFetch` 读取目录 / 提交 / 查询，错误码映射 |
| `screens/RemoteActionsScreen.tsx` | 远程动作面板（S4.2）：工作流运行 / 取消、场景进入、剪贴板推送 |
| `lib/entryRegistry.ts` | `workflow` / `scene-workspace` 两个入口由 `unavailable` 改为可用，落到 `remote_actions` |
| `screens/DeviceScreen.tsx` | 「设备」页新增「远程动作」入口 |
| `App.tsx` / `lib/nav.ts` | 新路由 `remote_actions` |

页面行为（S4.2，2026-12-19）：进入页面与点「刷新目录」时 `GET /v1/catalog`；未配对只显示
「去配对」；工作流卡片按 `enabled` 禁用「运行」、提供「取消运行」；场景卡片提供「进入」；
底部剪贴板区输入文本后「发送到电脑剪贴板」。每次用户点击生成新的幂等键（同一次点击的
重试由 `runAction` 内部复用），动作失败时原样展示桌面端的 `reason` / `error` 且不显示成功。
面板不缓存目录、不轮询目录；动作状态轮询由既有 `waitForAction` 负责（1s / 总预算 120s）。

## 10. 验收方法

```powershell
cd src-tauri
cargo check
cargo test --test mobile_remote_actions     # 白名单/参数/幂等/限流/状态机/审计
$env:TASK_DOCK_TEST_MANIFEST=1; cargo test --lib mobile_sync::server::tests::catalog   # GET /v1/catalog：鉴权/开关/字段白名单（lib test 需带测试清单，否则 0xc0000139）
cargo test --test mobile_tls_shutdown       # 主管接线不回归

cd apps/mobile
npx tsc --noEmit
npx vitest run src/features/actions         # 纯函数、解析与目录解析
npx vitest run src/lib/__tests__/entryRegistry.test.ts src/lib/__tests__/entryLayout.test.ts
npx vitest run src/screens/__tests__/remoteActionsScreen.test.ts   # 面板接线（jsdom）
```

真机清单（**无设备，全部 ENVIRONMENT BLOCKED**）：
进入「设备 → 远程动作」→ 目录列出桌面工作流与场景（停用的工作流按钮置灰）；
点「运行工作流」→ 桌面真的开始跑且手机看到成功与运行 ID；点「取消运行」→ 桌面取消；
点「进入」→ 桌面进入场景；输入文本点「发送到电脑剪贴板」→ 桌面剪贴板历史出现该文本；
同一请求连点两次只执行一次（幂等）；60 秒内狂点被 429；关掉手机接入后目录与提交都返回 503。

## 11. 变更记录

- 2026-12-14 首版：定义端点、白名单、幂等、限流、状态机、审计与安全边界；
  动作记录只存内存（不落库），真机未验。
- 2026-12-14 实现：`remote_actions` 模块 + `server/action_routes.rs`；宿主在 `lib.rs`
  接线（不放进泛型主管，避免为了 AppHandle 把主管钉死在 Wry 上）。
  `RecordingHost` 供集成测试使用，生产路径由 `AppActionHost` 走既有命令层。
- 2026-12-19 S4.2 补完「最后一百米」：新增只读目录 `GET /v1/catalog`
  （`server/catalog_routes.rs` + 3 个接口测试）；手机端新增 `RemoteActionsScreen`
  （工作流运行/取消、场景进入、剪贴板推送）、`fetchCatalog` / `parseCatalog` /
  `newIdempotencyKey`；`entryRegistry` 的 `workflow` 与 `scene-workspace` 由暂不可用改为
  可用并落到 `remote_actions`，`DeviceScreen` 增加入口。验证：桌面 3 例通过
  （`TASK_DOCK_TEST_MANIFEST=1 cargo test --lib mobile_sync::server::tests::catalog`），
  手机端 `tsc` exit 0、vitest 108 文件 / 1214 例全过、面板测试 7 例。真机仍未验证。