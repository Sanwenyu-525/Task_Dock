# IPC 架构（IPC ARCHITECTURE）

| 项目 | 内容 |
|---|---|
| 文档状态 | 生效（Phase 1，待评审） |
| 最后更新 | 2026-12-25（专注命令与关闭诊断） |
| 适用范围 | 桌面前端 ↔ Rust 后端 IPC；跨端同步 HTTP 协议 |
| 上级 | [目标架构](TARGET_ARCHITECTURE.md) |
| 事实依据 | [当前架构审计](CURRENT_STATE_AUDIT.md) §3.1 |

---

## 1. 现状事实

在安装了项目依赖的仓库根，用[命令定位器](../../scripts/architecture/ipc-context.mjs)读取当前工作树。把示例替换成目标 IPC 名称。

```powershell
node scripts/architecture/ipc-context.mjs global_search
node scripts/architecture/ipc-context.mjs --check
node --test scripts/architecture/ipc-context.test.mjs
```

1. 先沿「调用 → 注册 → 同名函数」核对实际模块路径。常规业务先查 [bridge](../../src/lib/bridge.ts) 及 [DTO 出口](../../src/lib/contracts/models.ts)，已有领域桥接如 [globalSearchBridge](../../src/lib/globalSearchBridge.ts) 复用 `invokeCommand`。文档命中最多列五处，只作为检索线索。
2. 注册由 [lib.rs](../../src-tauri/src/lib.rs) 的 `invoke_handler` 和[专业工作空间宏](../../src-tauri/src/production_workspace_commands.rs)共同组成。只查主列表会漏掉专业命令。同名函数需对照注册路径，不能仅凭名字推断绑定。
3. `--check` 用 TypeScript 语法树检查 `src/` 中具名导入的 `invokeCommand`、`creativeInvoke`、Tauri `invoke` 及其别名。剔除测试、声明、生成文件和插件命令。重复注册、所识别的静态调用缺注册或注册宏格式不兼容时返回非零。动态调用单列计数，包装器转发、命名空间调用、条件编译及参数类型须另查。没有静态调用记录不等于可删除。
4. 按命令核对参数、返回字段、事件和错误。[搜索契约测试](../../src/lib/globalSearchBridge.contract.test.ts)以 Rust 源码核对分类、参数名、返回字段及可空性，实际序列化和跳转用独立 Dev 实例复验。

- 事件订阅 `listen` 遍布窗口入口与各 store。
- 契约层约束：只放纯类型、不 import 业务模块（`navigation.ts` 反向 re-export 契约，单向依赖）。

## 2. 统一调用契约（目标）

**诊断基础设施例外（2026-11-29）**：`diagnostics.ts` 的日志发送与模式同步直接使用 Tauri 原始
`invoke`，不经过 `bridge` / `invokeCommand`。模式同步原先动态加载 `bridge`，形成
`bridge → errors → diagnostics → bridge` 的依赖闭环，并拉入整套业务出口；现直接读取
`diagnostics_status`，保持对外 API、模式有效期与失败保留本地状态的语义。诊断自身失败不入诊断队列，
防止递归上报。此例外仅限诊断基础设施，业务 IPC 仍经统一桥接。

2026-12-25，关闭追踪也从 `diagnostics.ts` 的专用函数同步投递到 `workbench_close_trace`，
避免等待日志批次或动态导入时窗口已销毁。`closeTrace.ts` 负责运行环境判断和失败后停发。
专注命令由 `lib/bridge/focus.ts` 集中声明，桌面舱沿用原有导出。命令名、参数和返回结构不变。

```typescript
// 命令契约：每个命令的 args / result 类型单一事实源
interface CommandContracts {
  "tasks_list": { args: { filter?: TaskFilter }; result: Task[] };
  // ... 由现有命令逐步登记
}

function invokeCommand<TCommand extends keyof CommandContracts>(
  command: TCommand,
  args: CommandContracts[TCommand]["args"],
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<CommandContracts[TCommand]["result"]>;
```

必须支持：
- 参数/返回值类型约束（编译期）；
- 统一错误处理（经 `AppError`，见 [ERROR_HANDLING.md](../engineering/ERROR_HANDLING.md)）；
- 请求取消（适用时，`AbortSignal`）；
- 超时控制（默认 + 可覆盖）；
- 日志追踪（operationId / correlationId，不含敏感正文）；
- 多窗口上下文（command 不绑定具体窗口，窗口操作经 platform）；
- 兼容旧调用方（`bridge.ts` 作为 Facade 保留全部导出）。

## 3. 事件契约（目标）

```typescript
interface Unsubscribe { (): void }

function subscribeEvent<T>(
  event: string,
  handler: (payload: T) => void
): Promise<Unsubscribe>;
```

必须确保：
- 监听器可正确清理（组件/stores 卸载时调用 Unsubscribe）；
- 事件有类型定义、有版本（payload schema 版本字段）；
- 高频事件合并/节流；
- 禁止事件循环、禁止把全局 EventBus 当架构主干；
- 参考现有 `featureRuntime.subscribeFeatureRuntime`、`bridge` 里 listen 的用法统一封装。

## 4. 收敛路线

| 出口 | 现状 | 目标 |
|---|---|---|
| `bridge.ts` | `contracts/models.ts` 已按域重导出，函数仍集中 | 按真实调用链迁移到领域桥接，保留原有导出 |
| `creative/ipc.ts` | 受控例外 | 补 CommandContracts + 注释理由；Phase 3 评估并入 |
| `widgets/desktopBridge.ts` | 窗口/微件命令 | 归入 `platform/tauri/`，仍走统一契约 |
| `dragCursorSession.ts` / `windowFrame.ts` | 直连 | 业务命令并 bridge，窗口几何归 platform |

> 2026-11-19 已完成第一步：`src/lib/contracts/models.ts`（434 DTO）+ `contracts/navigation.ts`；`bridge.ts` 通过 `export *` 与 `import type` 保持 1028 导出零变化。详见 `tmp/acceptance/architecture-governance/phase3-1-ipc-contracts/report.md`。

## 5. 命令设计规范

- 参数 camelCase，Rust 侧 `rename_all = "camelCase"`；新增命令同步前端类型与 Rust 签名。
- 命令层 thin：参数校验、DTO 转换、调用下层、返回结果；复杂编排下沉 Application。
- 命令不记录敏感正文（剪贴板内容/图片/路径/密钥）。
- 新增命令核对实际宿主、调用方和注册路径。测试宿主和生产宿主分开统计，禁止用宏总数减去注册数推断缺失项。
- 事件载荷 `origin` 由服务端判定，客户端不可伪造（继承 agents 机制）。

## 6. 跨端同步协议（独立但相关）

- 移动端 ↔ 桌面端走 `secureFetch`（TLS-only + SPKI 固定），不经过 Tauri IPC。
- 配对层 v2，HTTP 数据路由 `/v1/*`，加密 AAD `taskdock-sync-v1`——语义差异需在契约文档明确。
- 同步 DTO 单一事实源与契约测试见 [MOBILE_ARCHITECTURE.md](MOBILE_ARCHITECTURE.md) §3.1。

## 7. 测试要求

- 契约测试：TS 命令签名 ↔ Rust 命令参数/返回（可用脚本比对或 golden 文件）。
- 集成测试：Command → Service → Repository 全链路。
- 事件测试：订阅 → 触发 → 清理，验证无泄漏、无循环。
- 多窗口上下文测试：同一命令在不同窗口调用行为一致。
