# Personal Hub 专题 ADR 索引

本目录是 Personal Hub 专题决策记录，编号 `ADR-0001`–`ADR-0007` **仅在本目录作用域内有效**，与 `docs/adr/` 下的全局 `ADR-0001`–`ADR-0014` 是两套独立命名空间。引用时必须写清路径作用域，禁止按编号跨目录混用或重编号。

| 编号 | 决策 | 正文状态 |
|---|---|---|
| [ADR-0001](0001-security-first-and-local-auth-gate.md) | 安全第一与本机认证强制门槛 | Accepted |
| [ADR-0002](0002-windows-local-auth-fallback.md) | Windows 严格系统凭据认证（无 App PIN 降级） | Accepted |
| [ADR-0003](0003-screencast-route-dual-stack.md) | 投屏路线（scrcpy 与合规被控端 Agent） | Accepted |
| [ADR-0004](0004-android-stack-and-signing.md) | Android 实现载体与发布签名 | Accepted |
| [ADR-0005](0005-service-form.md) | Windows 后台服务形态 | Accepted |
| [ADR-0006](0006-crypto-and-wireguard-toolchain.md) | 加密库选型（WireGuard 部分已废止） | `Superseded`（正文附加 Deferred：仅 WireGuard 部分未采用，不构成第二个决策状态） |
| [ADR-0007](0007-cloud-signaling.md) | TaskDock 云端 Control Plane 与 STUN/TURN | Accepted |

决策状态以各 ADR 正文为准；本索引只做同步，不自行改变 Accepted、Superseded 等决策状态。
