# Task Dock 外部 Agent 访问体系（第三轮）安全整改与独立验收报告

- 日期：2026-12-03
- 范围：MCP Tools / Resources / Prompts / Context Bundle / Project Resources 的本机路径出口、错误码、存在性语义、`omittedKinds` 与 `revoked` 契约
- 代码基线：`main`，HEAD `c7dd88eea92e0afe462aa6ff3e027020141b9f46`；第一轮实现 `fdf997a6bc9a`
- 验收结论：**CONDITIONAL PASS（MCP 安全与权限范围）**；全仓独立验收仍受并行未完成改动限制，详见第 6 节

## 1. 本轮目标与结论

本轮的验收目标不是扩展 MCP 业务能力，而是关闭外部 Agent 通过 MCP 读取本机绝对路径的通道，并把 Resources/Prompts 的错误、项目/计划存在性、`omittedKinds` 与 `revoked` 语义固定为可测试契约。

已完成：

- 新增 MCP 专用路径安全投影，Skill、Knowledge、Context Bundle、Project Resources 统一剔除本机路径字段。
- 项目/计划工具对“不存在”和“无授权”返回同一授权错误文案，避免受保护资源存在性侧信道。
- Resources/Prompts 错误码统一为 `-32002` / `-32602` / `-32603`，内部错误只记录日志。
- `omittedKinds` 改为按“请求集合是否为授权集合子集”判定，部分过滤也会记录且同类型只记录一次。
- `disabled` 与 `revoked` 拆开：`disabled` 在发现/读取/执行阶段拒绝；`revoked` 在认证阶段失效并返回 `-32001`，不进入会话。
- 增加真实子进程 E2E、路径出口、混合授权、Project Resources 与错误映射测试。

## 2. 修复内容

### 2.1 统一路径安全投影

新增 `src-tauri/src/mcp/redaction.rs`，递归删除 JSON 对象中的本机路径字段，包括：

- `path` / `rootPath` / `root_path`
- `sourcePath` / `source_path`
- `filePath` / `file_path` / `localPath` / `absolutePath` / `workspacePath`
- `importDirs` / `import_dirs`

投影只作用于 MCP 响应副本，不修改共享 DTO、桌面预览或数据库存储。

### 2.2 出口处理

| 出口 | 处理 | 证据 |
| --- | --- | --- |
| `taskdock_get_skill` | 查询只取 `content`，响应不再返回 `sourcePath`；`skill` 名称/描述/正文保留 | `mcp-tests-part05-final.log` / `mcp-e2e-all-direct.log` |
| 知识搜索与文档读取 | 删除 `sourcePath`；搜索/正文业务字段保留 | `mcp-tests-part05-final.log` |
| `taskdock_get_task_context` | 返回前对 JSON 副本执行递归路径投影；`BundleSource` 共享模型不变 | `mcp-tests-part05-final.log` / 混合授权用例 |
| `taskdock://projects`、`taskdock://projects/{id}` | JSON Resource 默认执行路径投影，`rootPath` / `root_path` 及嵌套路径字段不返回 | `mcp-e2e-all-direct.log` / `mcp-tests-part05-final.log` |
| `taskdock://manifest` | 唯一例外：仅在 `workspace.read` + 根目录授权时按原语义返回完整 manifest；否则返回脱敏版本 | `mcp-tests-part05-final.log` |

### 2.3 Resources / Prompts 错误投影

`src-tauri/src/mcp/bridge.rs` 新增 `resource_rpc_error()`：

- `AppError::Agent` / `Forbidden` / `PermissionRequired` / `NotFound` → `-32002`，文案“资源不存在或不可访问”
- `AppError::Validation` → `-32602`，文案“请求参数无效”
- 其他 DB / IO / JSON / Tauri / Conflict → `-32603`，文案“内部错误”
- 内部真实错误只写 `tracing::warn!`

受保护资源存在但无权访问、以及资源完全不存在，外部返回完全一致，避免存在性侧信道。

### 2.4 项目/计划存在性

`src-tauri/src/mcp/tools/part_02.rs` 增加项目可见性校验：

- 项目不存在、项目存在但无 Project Grant：统一 `项目不存在或不可访问`
- 计划不存在、计划存在但所属项目不可见、无 Grant：统一 `计划不存在或不可访问`
- 不再在未授权时返回项目根 ID 作为“指路”错误

### 2.5 `omittedKinds` 语义

`capability_tools.rs` 不再只在“请求非空且过滤后为空”时记录，而是对知识库、Skill、任务分别比较规范化后的请求集合与授权集合：

- 只要请求集合不是授权集合的子集，即记录对应 `kind`
- 部分被过滤也记录
- 同类型只 push 一次
- 允许资源仍正常装配

### 2.6 `disabled` / `revoked`

- `disabled`：发现返回空集，Resources/Prompts/工具调用返回 `-32002`；不进入正常会话。
- `revoked`：认证阶段 token 失效并返回 `-32001`；既有会话和新子进程均拒绝，不进入 `disabled` 分支。

## 3. 验收结果

### 3.1 编译

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `cargo +msvc check --lib` | **exit 0**，7m43s | `logs/cargo-check-lib.log` |
| `cargo +msvc check --test mcp_e2e` | **exit 0**，6m45s | `logs/cargo-check-mcp-e2e.log` |
| `cargo +msvc check --lib --tests` | 首次 **exit 101**：并行未完成的 `tests/visual_style_tokens.rs` 缺少 `template_origin`；该文件随后由并行任务修复，最终 `cargo test --lib agent_access::tests_domain::part_01 --no-run` 整体测试目标 **exit 0** | `logs/cargo-check-lib-tests.log`、`logs/cargo-test-agent-access-build.log` |

### 3.2 MCP E2E（真实子进程）

`cargo +msvc test --test mcp_e2e -- --test-threads=1` 构建成功后直接运行同一测试二进制：

```text
running 5 tests
test disabled_agent_sees_empty_discovery_and_is_denied ... ok
test resources_prompts_errors_are_uniform_and_revoked_token_is_rejected ... ok
test stdio_end_to_end_handshake_read_write_conflict_audit_reconnect ... ok
test stdio_returns_unavailable_when_task_dock_not_running ... ok
test stdio_without_agent_token_reports_authorization_error ... ok

test result: ok. 5 passed; 0 failed
```

日志：`logs/mcp-e2e-all-direct.log`、`logs/mcp-e2e-final.log`。

新用例覆盖：

- 存在但无权的 `proj-secret` 与不存在的 `proj-not-exist`，Resources 与 Prompts 错误码和文案一致。
- 缺 `project_id` 返回 `-32602` /“请求参数无效”。
- 授权后可读，但详情、列表与 Prompt 均不含 `C:\secret\taskdock-project`、`rootPath`。
- `auth::revoke_agent` 后既有会话返回 `-32001`，新子进程旧 Token `initialize` 也返回 `-32001`。
- 既有 disabled 用例仍通过。

### 3.3 MCP 单元测试与 Agent Access

| 套件 | 结果 | 日志 |
| --- | --- | --- |
| `mcp::tests`（最终源码，`--test-threads=1`） | **94 passed / 1 failed**；失败为并行新增工具 `taskdock_collab_create_visual_from_template` 缺少并发令牌 schema 断言，与本轮路径/授权改动无关 | `logs/mcp-tests-all-final2.log` |
| `mcp::tests::part_05`（第三轮用例） | **6 passed / 0 failed**：`mixed_authorization...`、`skill_knowledge...`、`project_resources...`、`manifest_paths...`、`readonly_project_reads...`、`task_context_capabilities...` 全部通过 | 同上，见第 92-97 行 |
| `agent_access::tests_domain::part_01` | **15 passed / 0 failed** | `logs/agent-access-part01-final.log` |

第三轮新增的项目资源单元测试最初夹具使用了 `agent_access::workspace::init` 返回的 workspace ID，而非项目根 ID，导致测试自身报 `项目不存在`；已改为真实 `create_project_outcome_impl` 项目根并回填 `root_path`，最终套件中该用例通过。

### 3.4 前端

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `npx vitest run McpAccessSection AgentAccessSection --maxWorkers=1` | **25 passed (2 files)** | `logs/vitest-mcp-access-agent-access.log` |
| `npm run typecheck` | **exit 2**：`src/components/ui/NavIcons.test.tsx(49,46)` 未使用 `token`，属并行未完成前端改动，非本任务文件 | `logs/typecheck.log` |

### 3.5 文档

`npm run docs:check` 为 report 模式（exit 0）：第三轮 `README` 报告链接已通过；仍有 19 个历史归档/组件库文档链接错误与 63 个警告，均不涉及第三轮文档。日志见 `logs/docs-check.log`。

`npm run arch:guard` exit 0（报告模式，147 条既有 UI-IMPORT 警告）；`npm run size:guard` exit 0（报告模式，既有超限 365 条，第三轮新增/修改文件未出现在 error 明细）。日志见 `logs/arch-guard.log`、`logs/size-guard.log`。

## 4. 代码变更清单（本任务）

- `src-tauri/src/mcp/redaction.rs`（新增）
- `src-tauri/src/mcp/mod.rs`
- `src-tauri/src/mcp/capability_tools.rs`
- `src-tauri/src/mcp/knowledge_tools.rs`
- `src-tauri/src/agent_access/mcp_tools.rs`
- `src-tauri/src/mcp/bridge.rs`
- `src-tauri/src/mcp/tools/part_02.rs`
- `src-tauri/src/mcp/tests/part_01.rs`
- `src-tauri/src/mcp/tests/part_05.rs`
- `src-tauri/tests/mcp_e2e.rs`

文档：

- `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/05-安全与权限治理规范.md`
- `08-能力中心集成契约.md`
- `09-功能实现矩阵（四态台账）.md`
- `12-外部Agent访问体系与能力中心集成治理规范.md`
- `docs/adr/0028-external-agent-project-isolation.md`
- `docs/ai-capability-center/README.md`
- 本报告与 `logs/`

## 5. 验证边界与残余风险

1. `metadataJson` 或正文中内嵌的绝对路径未被深层内容扫描；当前投影只按字段名剔除。若未来资源包含任意字符串正文，需要增加内容级策略或脱敏测试。
2. `taskdock://projects/{id}/context` 的 Markdown 输出尚未被路径测试固定；当前判断不含根路径，但属于测试盲区。
3. 未验证原生客户端、真实桌面 UI 或第三方 MCP 客户端；所有 E2E 均为真实 `task-dock --mcp-server` 子进程 + stdio 协议。
4. 共享工作树同时存在大量其他 Agent 的未完成改动；全仓 `cargo check --lib --tests` 会被并发未完成测试夹具阻塞，不能把该失败归因于本任务。
5. 本任务未修改共享 DTO、数据库存储或桌面预览；路径投影仅在 MCP 响应副本上生效。

## 6. 提交与证据索引

- 本任务提交：`f649f9a`（`fix(agent-access): redact MCP local paths and unify resource errors`），只包含已跟踪代码、文档与本次证据目录。
- `mcp/tools/part_02.rs`、`mcp/tests/part_01.rs`、`mcp/tests/part_05.rs` 属于其他 Agent 的未跟踪模块拆分文件；本任务的项目/计划存在性修复与新测试已保留在工作树中，未进入 `f649f9a`，待模块拆分所有者提交时一并纳入。
- `09-功能实现矩阵（四态台账）.md` 同时包含并行 X-01/R-03/M-09 等改动；本任务的 M-06/M-08/M-11/C-07/C-08 证据回填已在工作树完成，但未纳入 `f649f9a`，避免吞入并行台账改动。
- 其余未跟踪模块文件、其他 Agent 的 rustfmt 与测试改动均未暂存。
- 证据目录：`docs/ai-capability-center/验收证据/2026-12-03/logs/`
- 第一轮历史证据：`docs/ai-capability-center/验收证据/2026-12-02/report.md`（不作为本轮通过证明）
