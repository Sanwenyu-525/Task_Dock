# AGENTS.md — services/personal-hub-control-plane

本文件约束 Personal Hub 云端控制面（Node.js 22 + Fastify 5 + PostgreSQL + coturn + Docker Compose）。
运行、接口与安全说明的事实源是 [README.md](README.md)；字段级契约见 [REPORT.md](REPORT.md)。与根 `AGENTS.md` 同时生效。

## 1. 环境与命令

- Node.js `>=22 <23`（`package.json#engines`）；在本目录独立 `npm install`，不依赖根 `node_modules`。
- `npm run typecheck` / `npm test` / `npm run build`。`npm test` 通过 `scripts/test.mjs` 固定顺序执行，不要绕过启动器改并行。
- PostgreSQL 集成测试只在显式提供本地二进制时运行：
  `TASKDOCK_TEST_PG_BIN=<含 initdb/pg_ctl/postgres 的绝对目录> npm test -- test/integration/pairing-postgres.test.ts`
  （可选 `TASKDOCK_TEST_PG_TMP`）；未提供时用例明确跳过，不计为通过。
- 本地完整栈：`cp .env.example .env`（改 `TURN_SECRET`）后 `docker compose up -d --build`。不要读取或提交真实 `.env`、密钥、证书私钥。

## 2. 安全与契约红线（详见 README §安全边界）

- 只存公钥与最小元数据：无私钥、无系统密码、无长期 TURN 密码、无 LocalAuthGrant 正文；邀请 secret 只存 SHA-256 哈希，配对码有效期 300 秒。
- 配对必须由 PC 本机批准（`POST /v1/pairing/decide`）；Android 只能产生 `awaiting_pc_approval`；`POST /v1/invitations/consume` 已下线并返回 410。
- 数据接口必须签名（Ed25519）、zod `.strict()` 校验（拒绝任何未声明字段）、限流、新鲜度检查与审计；时间戳越窗返回 HTTP 400 `STALE_TIMESTAMP`。
- 信令网关只转发签名绑定的不透明密文：不解密、不解析 SDP/ICE、不落库密文；审计只写脱敏设备 ID + 结果码 + 时间。时间统一 UTC。
- 技术栈锁定（Fastify 5 / `@fastify/websocket` / PostgreSQL / coturn / Docker Compose），不擅自替换框架或存储。

## 3. 数据库与部署

- `schema/sql/` 为初始化与增量脚本；Compose 仅在空数据卷首次启动时执行挂载的初始化脚本，已有卷不会重跑。
- 改 schema 前先备份并在副本验证，按 README「配对审批与数据库验证」核对表与索引；回退服务不删除已有数据卷。
- `vitest.config.ts` 将 Vite 缓存/临时目录重定向到服务目录内（避免沙箱 `EPERM`），不要删改该约束。