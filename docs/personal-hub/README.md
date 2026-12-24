# TaskDock Personal Hub · 架构与安全设计文档集

> **唯一架构事实源：[ARCHITECTURE_BASELINE_v1.0.md](ARCHITECTURE_BASELINE_v1.0.md)（PC-first 架构决策锁定基线）。**
> 本目录其余文档为代码审计、威胁模型、方法级设计与测试细节；与基线冲突时**一律以基线为准**。
> 基线由产品/架构负责人预先锁定，实现方不得重新规划架构、更换协议或降低安全标准。

> 事实优先级遵循 `AGENTS.md`：**代码与可复现输出 > 测试/真机证据 > 文档**。现状结论带代码证据路径；
> 未验证项一律标注「未验证 / 待 PoC」，不用「应该 / 理论上」代替证据。

- 建立日期：2026-11-19
- 当前阶段：**P0 文档决策锁定已完成；进入 P1–P8 实现阶段**（见 [15-development-plan.md](15-development-plan.md)）
- 最高原则：**安全第一 > 稳定性 > 易用性 > 功能丰富度**
- 已锁定关键决策（摘要）：PC-first；独立普通用户进程 Hub；Expo/RN + Kotlin Modules；保留 scrcpy 本地栈 + 新增认证远控栈；
  **v1.0 使用 WebRTC 应用层加密覆盖（HTTPS/WSS + WebRTC P2P + STUN/TURN），不安装 WireGuard 系统 VPN、不分配虚拟网卡 IP**；
  TaskDock 云端 Control Plane；每次会话被控端本机设备凭据认证；严格失败关闭、无 App PIN 自动降级。
- 产品硬门槛：**不输入被控设备本机凭据，就无法执行任何远控操作；任何二维码/IP/设备 ID/云端账户/历史配对都不是远控万能钥匙。**

---

## 1. 文档索引与需求项映射

**架构基线（唯一事实源）：[ARCHITECTURE_BASELINE_v1.0.md](ARCHITECTURE_BASELINE_v1.0.md)** — 18 节，含 D1–D12 决策、P0–P8 阶段门、威胁模型、方法级模块设计与完成定义。

用户规格第七节建议的 16 项文档与本文集的对应关系：

| # | 规格要求文档 | 本文集位置 | 状态 |
|---|---|---|---|
| 1 | Personal Hub 产品需求文档 | [01-product-requirements.md](01-product-requirements.md) | 已完成 |
| 2 | 总体架构设计 | [03-architecture.md](03-architecture.md) | 已完成 |
| 3 | 网络拓扑设计 | [04-network-topology.md](04-network-topology.md) | 已完成 |
| 4 | 设备身份与配对协议 | [05-identity-and-pairing.md](05-identity-and-pairing.md) | 已完成 |
| 5 | 安全威胁模型 | [06-threat-model.md](06-threat-model.md) | 已完成 |
| 6 | 远程控制本地认证设计 | [07-local-auth-design.md](07-local-auth-design.md) | 已完成（含 Windows Hello 可用性验证） |
| 7 | 权限矩阵 | [08-permission-and-session.md](08-permission-and-session.md) §1 | 已完成 |
| 8 | 会话状态机 | [08-permission-and-session.md](08-permission-and-session.md) §2 | 已完成 |
| 9 | 数据模型 | [09-data-model.md](09-data-model.md) | 已完成 |
| 10 | API 与通信协议 | [10-api-and-protocol.md](10-api-and-protocol.md) | 已完成 |
| 11 | Windows 方法及类职责 | [11-windows-method-design.md](11-windows-method-design.md) | 已完成 |
| 12 | Android 方法及类职责 | [12-android-method-design.md](12-android-method-design.md) | 已完成 |
| 13 | 云端服务职责 | [10-api-and-protocol.md](10-api-and-protocol.md) §6 | 已完成 |
| 14 | 错误处理与恢复机制 | [13-error-handling.md](13-error-handling.md) | 已完成 |
| 15 | 测试计划 | [14-test-plan.md](14-test-plan.md) | 已完成 |
| 16 | 分阶段开发计划 | [15-development-plan.md](15-development-plan.md) | 已完成 |
| 17 | ADR 架构决策记录 | [adr/](adr/) | 已完成（关键决策） |
| — | **现状审计 / 能力差距 / 红线冲突** | [02-current-state-audit.md](02-current-state-audit.md) | 已完成（阶段 0 前置） |
| — | **阶段 0 验收结论 / 待用户决策** | [00-phase0-verdict.md](00-phase0-verdict.md) | 已完成 |

---

## 2. 阅读顺序（建议）

1. **决策者**：[00-phase0-verdict.md](00-phase0-verdict.md) → [02-current-state-audit.md](02-current-state-audit.md) → [adr/](adr/)
2. **架构 / 安全评审**：[01](01-product-requirements.md) → [02](02-current-state-audit.md) → [03](03-architecture.md) → [04](04-network-topology.md) → [05](05-identity-and-pairing.md) → [06](06-threat-model.md) → [07](07-local-auth-design.md) → [08](08-permission-and-session.md)
3. **实现负责人**：[09](09-data-model.md) → [10](10-api-and-protocol.md) → [11](11-windows-method-design.md) → [12](12-android-method-design.md) → [13](13-error-handling.md)

---

## 3. 当前可用能力（2026-12-06 源码核对）

| 路径 | 当前实现 | 验证边界 |
|---|---|---|
| 电脑控制本地 Android | 获得手机 ADB 授权后，桌面通过 scrcpy 镜像或启动虚拟屏，画面和输入均走该会话 | 历史真机结果和设备条件见[本地屏幕控制](../mobile/13-android-screen-control.md) |
| 局域网文件互传 | 手机与桌面的同步配对签发 Bearer 令牌，经 HTTPS、固定指纹和加密信封访问文件接口 | 独立于 Hub 配对，权限边界见[互传协议](../mobile/08-file-transfer.md) |
| Personal Hub 身份、配对、云端 | Windows Hub 骨架、两端设备身份、邀请和 PC 批准逻辑已存在。云端实现注册、撤销、在线状态、签名信令转发和 TURN 临时凭证。批准仅授予 `DEVICE_PAIRED` 与 `HUB_DISCOVERY`。2026-12-19：Hub 发起邀请前幂等注册云端；PC Hub 可经 `/v1/devices/revoke`（`issuerDeviceId`）撤销已配对手机并同步云端；Android 设备页已接 Personal Hub 配对入口并补 12 例契约单测；配对批准后手机将 Hub 公开元数据落盘（`hub.paired.v1`），设备页进入时经 `/v1/revocations/list` 同步撤销状态并清理被撤销记录。 | 服务模块及协议已有测试，真实云部署、跨网和全套设备流程仍待验收；桌面管理 UI、PG 集成测试与真机端到端仍未完成。见[实施进度](15-development-plan.md) §5–§6 |
| Personal Hub 远控 | 客户端 WebRTC、逐会话被控端本机认证与授权、屏幕媒体流和远程输入均待实现；目前无法发起可用的 Hub 远控会话 | P4–P6 待完成。配对成功、设备在线、云端信令回执均不能用作会话授权 |

---

## 4. 文档纪律

- 阶段 0 审计保留 2026-11-19 基线。当前实现以本页 §3、实施进度与对应源码为准。
- 「目标设计」是待评审的方案，**不等于已实现**；每个设计都要标明依赖的现有基础与需新建设施。
- 关键安全决策记录在 [adr/](adr/)，不得因后续开发任务多而遗漏已确定的安全要求。
- 本目录为阶段 0 正式文档，归入版本管理；真机/网络/安全证据按 `AGENTS.md` §7 放 `tmp/acceptance/<task>/` 并另行归档。
