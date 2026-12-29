# 20 · 手机投屏（手机端推流 → 桌面窗口）

2026-12-14 起落地 3A：手机端 `MediaProjection` 抓帧 → JPEG → TLS 帧流 → 桌面显示。
本文是**协议与边界定义**，先于代码；对应实现见 `modules/cast-stream/`（手机）与
`src-tauri/src/mobile_sync/cast/`（桌面）。

> 与既有的两条路区分：
> - [13-android-screen-control.md](13-android-screen-control.md) 是**桌面拉流**（scrcpy + adb，需要 USB/Wi-Fi 调试）；
> - 本篇是**手机推流**（无需调试，但必须前台服务）；
> - 「内容投放」（把某张图/文件投到电脑）是另一件事，不在本篇；
> - 3B 受控模式（同 Wi-Fi 免 ADB：本机认证 + 触摸/导航键回传，v2 握手）见
>   [22-android-remote-control.md](22-android-remote-control.md)。本篇的 v1 帧协议与只读投屏保持兼容。

## 1. 3A 范围

| 做（3A） | 不做（3B 受控模式另见 22 号文档） |
|---|---|
| 屏幕整帧 JPEG 推流，长边 ≤1280、q=70 | H.264 / 硬件编码（需新增依赖，另批评估） |
| 桌面显示最新帧 + fps/字节/分辨率 | 音频、剪贴板、触摸/按键回传 |
| 单会话、单设备 | 多设备并发同一桌面 |
| 失败即停，不保活重连 | 断线自动续投、后台常驻 |

## 2. 拓扑与端口

```
手机 (cast-stream 模块 + CastForegroundService)
   │  ① HTTPS POST /v1/cast/ticket   （走既有 47822 TLS 通道，Bearer 设备令牌）
   │     ← { port, ticket, expires_in, fingerprint }
   │  ② TLS 连接 桌面 <lan_ip>:47823  （同一张自签证书，SPKI 固定）
   └──────► ③ 握手行 + [len][seq][jpeg] × N
```

- 监听方向：**手机主动连桌面**（桌面不主动连手机，避免在手机上开监听端口）。
- 端口：`cast_port = mobile_sync_port + 1`（默认 47822 → **47823**）。
  候选端口要跳过 http_ingest（47821）、手机接入默认值（47822）与 Agent API（47911），
  或超出 65534 时依次尝试 +2 … +9；全部冲突则禁用投屏并在状态里说明原因。**不新增设置键**，
  避免为了 3A 再动一次设置迁移。
- 桌面只在 `mobile_sync_enabled = true` 时开这个监听；关掉手机接入 = 投屏一并关闭。

## 3. 三层鉴权

| 层 | 做法 | 失效后果 |
|---|---|---|
| 传输 | TLS（复用 `mobile_sync::tls` 的自签证书），手机端自定义 TrustManager 只认 SPKI 指纹 | 指纹不符 → 连接拒绝（提示可能存在中间人） |
| 票据 | `/v1/cast/ticket` 用设备令牌换**一次性票据**（32 位 hex，60s TTL，用后即焚，最多存 8 张） | 过期/复用/伪造 → 握手返回 `unauthorized` 并断开 |
| 设备 | 票据绑定设备 ID；桌面事件里带设备名，撤销设备后旧票据同时失效 | 撤销 → 下次握手失败 |

**没有明文路径**：cast 端口同样是 TLS-only，明文中继/扫描器在握手阶段被丢弃。
帧内容不落盘、不写日志；日志只记会话开始/结束、帧数、字节数与断开原因。

## 4. 帧协议（v1）

握手：手机连上后先发一行 UTF-8 JSON（≤2KB，`\n` 结尾）：

```json
{"v":1,"ticket":"<32hex>","device":"<device_uid>","w":1080,"h":2400,"fmt":"jpeg","fps":5}
```

桌面回一行：

```json
{"ok":true,"session":"<uuid>","max_fps":10}
```

之后每帧：

```
+--------+--------+-----------------+
| len u32| seq u32| jpeg bytes ...  |
+--------+--------+-----------------+
  len = 8 + jpeg 字节数（大端），上限 2MB
```

- `len == 8`（`seq` 保留原值、无 jpeg）表示**心跳**，用于手机端连续 5s 无画面变化时保活；
  桌面收到只刷新 `last_seen`，不产帧事件。
- `seq` 单调递增，桌面用它丢弃乱序与重复帧（3A 走 TCP，理论上不乱序，纯防御）。
- 单帧上限 2MB；超过直接断开（不读入内存）。
- 桌面用已有 `image` crate 校验 JPEG 是否可解码；连续 10 帧解码失败才断开，偶发坏帧只计数。

## 5. 采集与编码（手机端）

- `MediaProjection` + `ImageReader`（`PixelFormat.RGBA_8888`，`maxImages = 2`）。
- 目标分辨率：按屏幕宽高比缩到长边 ≤1280；虚拟显示宽高必须是偶数（`VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR`）。
- 编码：`Bitmap.compress(JPEG, 70)`；一帧处理完再取下一帧（`acquireLatestImage` + 丢弃旧帧），
  **不做帧队列**，慢就降帧而不是堆内存。
- 节奏：目标 5fps（200ms 间隔），上限由桌面握手 `max_fps` 决定（默认 10）。
  像素完全一致时跳过编码，只发心跳 → 静态页面几乎不耗流量。
- 前台服务 `CastForegroundService`（`mediaProjection` 类型）承载采集与发送：
  通知文案「正在投屏到 <桌面设备名>」，带「停止」动作；停止/断开/进程被杀都要
  `stopForeground(STOP_FOREGROUND_REMOVE)` + 释放 projection。

## 6. 状态机

手机端：`idle → requesting（系统授权框）→ granted → streaming → paused（桌面要求降帧/无帧）→ ended`

- `requesting` 被拒 → `ended`（原因 `denied`），不重试。
- `streaming` 期间 TCP 断开 → 3s 内重连一次（同票据不可复用，需重新取票）；再失败 → `ended`。
- 用户从通知点「停止」= 调用 `stopCast()`，状态回 `idle`。

桌面端：`idle → listening → live（握手成功，收到首帧）→ ended`。
事件：`mobile-cast-state`（会话与统计）、`mobile-cast-frame`（最新一帧，
`data:image/jpeg;base64,…` + seq/字节/时间戳）。

## 7. 性能与预算（3A 验收口径）

| 指标 | 目标 | 说明 |
|---|---|---|
| 帧率 | 5fps（上限 10） | 静态画面只发心跳 |
| 单帧 | 120–250KB | 1280 长边、q=70、手机常见 UI |
| 带宽 | 1–3Mbps | 5fps × ~200KB |
| 端到端延迟 | < 500ms | 抓帧 + 编码 + TLS + 渲染 |
| CPU | 长连 30 分钟不明显发热 | 静态画面时降为心跳 |

## 8. 降级与失败

| 现象 | 处理 |
|---|---|
| 桌面未开手机接入 | `/v1/cast/ticket` 返回 `cast_disabled`，手机端提示「先在电脑上打开手机接入」 |
| 端口全被占用 | 同上，原因写「投屏端口被占用」 |
| TLS 指纹不符 | 手机端拒绝连接，提示重新配对（fail-closed，不降级明文） |
| 票据过期 | 手机端自动重新取票一次，仍失败即 `ended` |
| vivo 后台清理 | 3A 如实记录；失败则投屏不可用，不用「内容投放」冒充 |
| 桌面端重启 | 手机端 `ended`，需重新点开始（3A 不做自动续投） |

## 9. 安全边界（明确写下）

- cast 端口绑定 `0.0.0.0`，但只有**持有有效一次性票据**的已配对设备能通过握手；其余连接在读握手行的 5s 超时后丢弃。
- 帧内容（屏幕画面）走 TLS，不落盘；桌面只在内存保留最新一帧，关闭面板即丢弃。
- 不做「桌面主动请求某帧」「手机端远程截图」这类能力——那是 scrcpy 路径的职责。
- 手机端不提供「允许后台继续投屏」的开关：投屏会话必须由用户显式开始，服务随会话结束停止。

## 10. 实现落点（3A 已落地）

桌面端（`src-tauri/src/mobile_sync/`）：

| 文件 | 职责 |
|---|---|
| `cast/protocol.rs` | 纯协议：握手结构、票据格式、帧头编解码、端口推导、平均帧率（断言在 `tests/mobile_cast_protocol.rs`，原因见 §11） |
| `cast/mod.rs` | `CastState`：票据签发/核销、会话快照与统计、`mobile-cast-frame` / `mobile-cast-state` 事件 |
| `cast/server.rs` | TLS 监听、单会话约束（`MAX_CONNECTIONS`）、握手鉴权、帧循环与 JPEG 校验、停机信号 |
| `server/cast_routes.rs` | `POST /v1/cast/ticket`：Bearer 鉴权 + 开关/端口/会话检查 → 票据 |
| `commands/mobile_sync.rs` | `mobile_cast_status` / `mobile_cast_stop` |
| `supervisor.rs` | 手机接入监听 bind 成功后 spawn cast 监听，主监听退出即 abort（不会留孤儿端口） |

> 事件出口细节：`CastState` 不直接存 `AppHandle<Wry>`，而是存一层
> `CastEmitter = Arc<dyn Fn(&str, serde_json::Value)>`，由 `attach_app<R: Runtime>` 包住
> `AppHandle<R>`。这样 `spawn_supervisor` 可以是泛型，`tests/mobile_tls_shutdown.rs` 才能用
> `MockRuntime` 驱动主管（投屏监听随主管启动/abort 是它要覆盖的路径）。行为不变：没有
> AppHandle 时事件静默丢弃，只留 `tracing::debug`。

前端（`src/`）：`components/mobile/MobileCastSection.tsx` + `mobile-cast.css`（手机互传第三个功能区）、
`lib/bridge/mobile.ts` 两命令封装、`lib/contracts/models/mobile.ts` 四个类型、`locales/{zh-CN,en-US}/workbench.ts` 文案。

手机端（`apps/mobile/`）：

| 文件 | 职责 |
|---|---|
| `modules/cast-stream/index.ts` | JS 包装：`startCast` / `stopCast` / `getCastStatus` / `addCastStateListener` |
| `.../CastStreamModule.kt` | `Events("onCastState")`、系统授权（Activity Result 契约）、拉起前台服务 |
| `.../ProjectionConsentContract.kt` | `MediaProjectionManager.createScreenCaptureIntent()` 的契约封装 |
| `.../CastForegroundService.kt` | `mediaProjection` 前台服务：先 `startForeground` 再 `getMediaProjection`，通知带「停止」 |
| `.../CastSession.kt` | TLS（SPKI pin）→ 握手 → ImageReader 抓帧 → JPEG q70 → 帧头写出 + 心跳 |
| `.../CastBridge.kt` | 单例状态源（服务线程与模块事件的唯一交汇点） |
| `src/features/cast/{ticket,service}.ts` | 票据换取与参数校验（纯函数可测）、开始/停止编排 |
| `src/screens/CastScreen.tsx` | 「设备 → 手机投屏」页面：状态、统计、开始/停止 |

入口：`nav.ts` 新增路由 `cast`，`App.tsx` 挂载页面，`entryRegistry.ts` 的 `cast` 入口由
「暂不可用」改为可用（默认仍不进工作台），`DeviceScreen` 的投屏占位替换为真实入口。

## 11. 验收方法（真机未执行）

```powershell
# 桌面
cd src-tauri
cargo check                                    # 协议 + 路由 + 命令能编译
cargo test --test mobile_cast_protocol         # 端口推导 / 握手 / 帧头 / 帧率 6 例
cargo test --test mobile_tls_shutdown          # 主管起停时投屏监听一并收尾
# 手机
cd apps/mobile; npx tsc --noEmit; npx vitest run
cd android; .\gradlew.bat :cast-stream:compileDebugKotlin
```

> 协议断言放在 `tests/mobile_cast_protocol.rs`（不在 `cast/protocol.rs` 的 `#[cfg(test)]`）：
> 2026-12-14 本机 `cargo test --lib` 的测试二进制加载即退 `0xC0000139`
> （STATUS_ENTRYPOINT_NOT_FOUND，`--list` 同样失败，干净重链后仍复现；同工具链的
> 最小工程与 `tests/` 集成测试二进制都能正常运行）。为了让断言真的跑过，挪到集成测试；
> 待该环境问题定位后再决定是否搬回模块内。

真机清单（**当前无设备，全部 ENVIRONMENT BLOCKED**）：开始投屏 → 桌面出画面；
切到微信/相机验证跨应用可见；锁屏；Wi-Fi 断开再恢复；桌面关手机接入；
vivo 30 分钟长连记录 fps/延迟/CPU/流量/发热。

## 12. 变更记录

- 2026-12-14 首版：定义 3A 的端口推导、三层鉴权、帧协议、采集节奏、状态机、
  性能预算、降级与安全边界；代码按此文实现，真机验收待有设备时补。
- 2026-12-14 补「实现落点」：按桌面端 / 前端 / 手机端列出文件职责与入口接线，
  与代码一一对应；真机清单仍为 ENVIRONMENT BLOCKED（无设备在位）。
- 2026-12-14 验收中修一处回归：`spawn_supervisor` 加 AppHandle 后
  `tests/mobile_tls_shutdown.rs` 编译失败（旧签名 2 参）。改为 `CastEmitter` 闭包 +
  泛型 `spawn_supervisor`，测试用 `MockRuntime` 驱动，1 例通过。同轮核对 release 合并清单：
  `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MEDIA_PROJECTION` / `POST_NOTIFICATIONS` 与
  `CastForegroundService(foregroundServiceType=mediaProjection, exported=false, stopWithTask=true)`
  均在位，`allowBackup=false`、`READ_EXTERNAL_STORAGE` 已移除。`SYSTEM_ALERT_WINDOW` 在 release
  合并结果里没有；debug 的合并中间产物里还能看到这一行，来源是
  `com.facebook.react:react-android:0.88.1` 的 debug 变体声明（`manifest-merger-debug-report.txt`
  记为 REJECTED），与本次改动无关，仍需在后续 S0 复核时确认为何残留。
- 2026-12-26 3B 分拆：受控模式（本机认证 + 触摸/导航键回传、v2 握手、控制帧）独立成
  [22-android-remote-control.md](22-android-remote-control.md)；本篇 v1 只读投屏协议与行为保持不变。
- 2026-12-26 修复「握手成功后桌面端报 `connection_closed: early eof`」：`CastForegroundService`
  处理 `ACTION_START` 时误调用 `stopSession(notify = false)`，该函数在 `startForeground` 之后又执行
  `stopForeground(STOP_FOREGROUND_REMOVE)` + `stopSelf()`，服务立刻 `onDestroy` 并关闭刚建好的
  TLS 连接（手机端首帧尚未发出）。改为启动新会话时只 `session?.stop()` 清理旧会话，不触碰前台
  服务生命周期。随 `0.1.32 / versionCode 81` 构建并安装到 vivo V2323A；真机端到端投屏复验待补。