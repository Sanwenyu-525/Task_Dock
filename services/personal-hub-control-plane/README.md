# TaskDock Personal Hub — Cloud Control Plane（P2 + P3 配对批准）

独立 Node.js 22 LTS 服务，实现基线 §3.A / §7.4 / §11.3 的云端控制平面。
**技术栈（锁定，不偏离）**：Node 22 + TypeScript + Fastify 5 + `@fastify/websocket` + PostgreSQL + coturn + Docker Compose。

## 启动

```bash
npm install
npm run typecheck
npm test
# 本地开发（无 DB 时用内存仓储，仅演示）：
npm run build
TURN_SECRET=dev-only-secret-at-least-16 npm start
# 完整栈（需要本机有 Docker）：
cp .env.example .env  # 修改 TURN_SECRET
docker compose up -d --build
```

Compose 新建空库时挂载 [001 基础表](schema/sql/001_init.sql) 和 [002 配对申请](schema/sql/002_pairing_requests.sql)。已有 PostgreSQL 数据卷重启时不会重跑初始化脚本。旧环境先核对 `ph_pairing_requests` 及索引，若缺失，备份并在副本验证 002 后按部署变更流程补齐。回退服务时保留已有数据，不删除数据卷。

schema 校验选型：**zod**（与 TS 类型推断契合，`.strict()` 拒绝任何未声明字段，
阻断 privateKey / password / grant / 媒体正文进入云端）。

## 配对审批与数据库验证

[服务装配](src/services.ts) 为路由和独立服务创建同一组依赖。`createDeps` 保留路由使用的 `pairings`、`turn` 字段名。内存模式只用于本地演示。生产使用 [PostgreSQL 仓储](src/store/postgres/PostgresStores.ts)。

申请、审批和惰性过期通过 `withPairingTransaction` 处理。决定时在同一连接内依次锁定申请、邀请和相关设备，重新读取状态。邀请消费、设备创建、申请终态和相应审计写入失败时整笔回滚。拒绝不会创建设备。过期状态先提交，再返回 410。发生网络中断时，手机先按申请 ID 查询原结果。已决定的申请再次决定会返回冲突。控制面的事务不包含桌面端本地保存。

在本目录运行 `npm test`。如要验证真实 PostgreSQL，先将环境变量 `TASKDOCK_TEST_PG_BIN` 指向含 `initdb`、`pg_ctl` 和 `postgres` 的本地绝对目录。可选的 `TASKDOCK_TEST_PG_TMP` 指向已有可写临时父目录。以支持初始化数据库的普通账号运行。

`npm test -- test/integration/pairing-postgres.test.ts` 只创建全新的临时集群，使用回环 HTTP 和动态端口。覆盖空库建表、旧库增量和重复执行、并发申请、并发决定、故障回滚、重启回读。未提供二进制目录时该组明确跳过，不计入通过。`GET /v1/health` 不检查迁移是否完整，部署时仍须按上文核对表和索引。

## 安全边界（不可破坏）

- 只存公钥与最小元数据：无私钥、无系统密码、无长期 TURN 密码、无 LocalAuthGrant 正文。
- 邀请 secret 只存 SHA-256 哈希；一次性、默认 5 分钟、最多 5 次错误尝试。
- **配对必须由 PC 本机批准**：Android 提交申请只进入 `awaiting_pc_approval`，
  批准前不消费邀请、不创建设备、不授予能力（基线 §6.2 第 4–8 步）。
- 所有数据接口必须签名（Ed25519）、schema 校验、限流、新鲜度检查、审计。
- 信令网关只转发签名绑定的不透明密文：不解析 SDP/ICE、不解密、不重写、不落库密文。
- 网关不能签发被控端授权、不能读取媒体或 Control DataChannel 内容。
- 审计只写脱敏设备 ID + 结果码 + 时间 + 元数据，不写凭据/正文。
- 时间全部 UTC。

## 接口契约摘要

签名 HTTP 请求的时间戳超出有效窗口时，服务返回 HTTP 400 和 `STALE_TIMESTAMP`。WebSocket 身份校验沿用 `IDENTITY_MISMATCH`。成功响应及签名格式兼容原客户端。

- HTTP（POST + JSON，body 含 `timestamp`/`nonce`/`signature`）：
  `/v1/devices/register`、`/v1/devices/get`、`/v1/devices/revoke`、
  `/v1/invitations/create`、`/v1/pairing/request`、`/v1/pairing/requests/list`、
  `/v1/pairing/decide`、`/v1/pairing/status`、`/v1/turn/credentials`、
  `/v1/presence/update`、`/v1/presence/get`、`/v1/revocations/list`。
- P3 配对状态机：Android `POST /v1/pairing/request` 只产生 `awaiting_pc_approval`；
  PC 本机 `POST /v1/pairing/decide`（approved=true）才消费邀请并创建设备。
  **`POST /v1/invitations/consume` 已下线（410）**，Android 不能单方面完成配对。
- WSS `/v1/signaling`：首帧 `auth`，之后 `presence.update`/`presence.get`/
  `revocations.list`/`revocation.publish`/`signal.forward`。
- 签名规范：对请求体剔除 `signature` 后的规范化 JSON（键字典序）做 Ed25519 签名，base64 编码。

字段级契约见 `REPORT.md` 的「依赖接口」章节（P3 章节为最新）。
