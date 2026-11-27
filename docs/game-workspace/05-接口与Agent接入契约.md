# 05 · 接口与 Agent 接入契约

## 1. 前端 IPC 规则

游戏 IPC 唯一包装层：`src/workbench/creative/game/ipc.ts`。所有调用经 `creativeInvoke`，组件禁止直接 `invoke()`。

当前命令族：
- `game_project_detect`
- `game_project_facts_get` / `game_project_facts_save`
- `game_asset_list` / `game_asset_save` / `game_asset_delete`
- `game_build_list` / `game_build_save` / `game_build_delete`
- `game_test_list` / `game_test_save` / `game_test_delete`
- `game_overview_stats`
- `workspace_item_list` / `workspace_item_save` / `workspace_item_delete`
- `fs_open`（受控只读打开）

新增命令同步更新 Rust command、IPC wrapper、前端类型、注册入口、单测/集成测试、Agent 接入（如适用）、能力目录和本文档。

## 2. Command 设计

- Tauri command 保持薄层，调用可单测 `*_impl` / `*_in_conn`。
- 使用既有 AppResult/错误类型。
- 参数采用现有 camelCase 契约。
- 列表支持分页，禁止无上限加载。
- 路径参数必须经过领域路径校验。
- 前端 projectId 不能成为唯一授权依据，后端必须验证归属和权限。
- 删除接口明确“删除登记”还是“删除业务对象”。

## 3. Agent 领域操作当前基线

`src-tauri/src/agent_access/domains/game.rs`：

| Operation ID | 类型 | 说明 |
|---|---|---|
| `game.facts.get` | Read | 读取引擎事实 |
| `game.facts.confirm` | Write | 确认引擎事实 |
| `game.asset.list` | Read | 分页读取资源登记 |
| `game.asset.save` | Write | 保存资源登记 |
| `game.build.list` | Read | 分页读取构建登记 |
| `game.test.list` | Read | 分页读取测试登记 |
| `game.build.create` | Write | 创建构建登记 |
| `game.test.create` | Write | 创建测试登记 |

读取使用 ProjectsRead，写入使用 ProjectsWrite。写操作要求 request_id；更新有 revision 保护。文件导入仅对允许写操作开放。

## 4. Agent 写入安全规则

1. 只能操作当前授权项目，不能通过 payload 指定项目绕过授权。
2. 文件导入中的 project 声明不能单独成为授权依据。
3. Agent 提交未审核数据必须标记为待确认，不能把自述执行结果视为系统执行事实。
4. 普通领域 CRUD 不允许执行 Unity/Unreal/Godot 可执行文件。
5. Agent 不可将任意本机绝对路径作为文件读取授权。
6. 写入带 request_id；重试不得产生重复记录。
7. 外部执行结果由可信执行器回传，包含执行身份、时间、exit code、日志/产物校验信息。
8. 发布、覆盖资源、签名、删除等高影响动作需要显式授权和审批。

## 5. Agent 上下文装配建议

按任务按需装配：
- project：项目 ID、名称、类型、状态、目标平台、引擎事实。
- phase：当前阶段、里程碑、退出门禁。
- item：当前事项、验收条件、依赖、阻塞。
- assets：任务相关资源元数据和授权路径引用。
- build/test：关联构建、测试记录和来源可信度。
- design：相关 GDD/决策文档引用。
- constraints：权限、只读状态、文件边界、不可执行命令。
- history：最近决策/变更/交接摘要。

上下文需限量、可追溯、可解释；不默认塞入整个文件树、全部资产和完整日志。

## 6. 可信度分级

| 来源 | 可信度 | 表述 |
|---|---|---|
| Task Dock 受控执行器回执 | 系统执行事实 | 已执行/执行失败 |
| 签名验证后的 CI Webhook | 外部系统事实 | CI 报告成功/失败 |
| 用户手动登记 | 人工声明 | 已登记（人工） |
| Agent 提交未审核记录 | 待审核声明 | 待确认 |
| 文件名/日志文本推断 | 非权威线索 | 推测/待核实 |

## 7. 未来执行器接口草案（非当前 API）

```ts
interface GameBuildExecutor {
  providerId: string;
  capabilities: string[];
  validate(input: BuildRequest): Promise<ValidationResult>;
  enqueue(input: BuildRequest, idempotencyKey: string): Promise<ExecutionReceipt>;
  getStatus(executionId: string): Promise<ExecutionStatus>;
  cancel(executionId: string): Promise<CancelReceipt>;
}
```

必须支持白名单、超时、取消、重试、幂等、并发配额、输出限制、日志脱敏、产物校验和审计。

## 8. v2.1 外部工具与 Agent 交接（Proposed）

- 工程实现引用（22）：typed locator + `list/link/unlink/resolve/open/refresh` 目标操作；`open` 只返回启动结果，不等于实现或构建成功。错误沿用现有协议（NOT_FOUND/FORBIDDEN/PROJECT_ARCHIVED/REVISION_CONFLICT/PATH_OUTSIDE_SCOPE/TARGET_MISSING/PROVIDER_UNAVAILABLE）。
- Agent 交接（26）：`HandoffContext` 只含任务相关字段与一跳关系，附批准设计版本、授权工程引用、禁止操作、上下文预算；`DeliveryReport` 区分 reported 与 observed/verified，最终批准由人或既有审批策略形成。
- 现有命令与 operation 清单不变；22/26 的新操作在注册、授权与测试前不得暴露。
