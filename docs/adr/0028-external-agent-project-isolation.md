# ADR-0028：外部 Agent 访问 Task Dock 的项目隔离与发现边界

| 项目 | 内容 |
|---|---|
| 状态 | Accepted（2026-12-01；2026-12-03 第三轮补充 MCP 路径安全投影、错误码与 revoked/disabled 契约；验证状态见 09 台账） |
| 日期 | 2026-12-01（第三轮修订 2026-12-03） |
| 决策范围 | MCP Server 入站身份、scope 四态、Capability/Project Grant、任务上下文、Skill 权限、manifest 路径、MCP 路径出口、Resources/Prompts 错误码、Token 配置提示、权限管理 UI |
| 关联决策 | [0008](0008-unified-project-identity-and-creation.md)（统一项目身份）、[0011](0011-project-plan-dual-aggregate.md)（Project Root / Plan 双聚合）、[0027](0027-project-workspace-single-lifecycle-entry.md)（项目工作空间单一入口） |
| 上游规范 | `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/12-外部Agent访问体系与能力中心集成治理规范.md` v1.0 |
| 当前实现状态 | 后端权限收口与 UI 统一已实现；测试与验收证据以 09 §9 为准，不因本 ADR 宣称原生验收通过 |

---

## 1. 背景

外部 Agent 通过 MCP Server 访问 Task Dock 时，存在以下冲突：

1. 知识库工具已在第三轮收紧为 `readonly` 读取项目私有库也需项目 Grant；
   但 `agent_access::ensure_project_grant()`、`authorized_reads()` 与 MCP 通用项目/任务
   读路径仍保留 `readonly` 例外，导致「全局只读」成为跨项目读取通道。
2. `taskdock_get_task_context` 入口只检查 `knowledge.read`，未要求 `context.read` /
   `tasks.read`；知识段落按配置全量装配，Profile 中越权 `kb_ids` 可使整个装配失败，
   也可能把未授权知识带入上下文。
3. Skill 列表/正文只检查 `skills.read`，未校验项目/工作区作用域的 Project Grant。
4. `disabled` 身份仍可通过 `tools/list` 看到完整工具名，`resources/read` 的 manifest
   返回 `root_path` / `import_dirs` 等本机绝对路径。
5. 权限编辑存在两个入口（设置页 `McpAccessSection` 与 Agent 页 `AgentAccessSection`），
   授权列表加载失败时被渲染成「空授权」，用户会误判。
6. MCP 配置片段默认推荐项目根 `.mcp.json`，该文件可能随仓库共享，泄露内联 Token；
   且客户端不保证展开本地环境变量。

## 2. 决策

### 2.1 单一授权语义

所有项目私有数据读取统一使用：

```text
允许 = 身份有效
    ∧ scope 允许该操作（readonly 仅可读；disabled/revoked 全拒绝）
    ∧ Capability 覆盖（全局或资源级）
    ∧ 项目 Grant 覆盖（键 = workspace_projects.id；计划 ID 仅入参兼容）
```

`readonly` 只限制写，**不是**项目读取豁免。`ensure_project_grant()` 与
`authorized_reads()` 不再按 scope 跳过 Grant；Capability 之间不得互相替代。

### 2.2 任务上下文的入口与分段权限

`taskdock_get_task_context`：

- 入口必须同时具备 `context.read`（全局）与目标任务的 `tasks.read`（全局/任务级）；
- 目标任务的**全部**关联项目都必须已授权；
- 知识候选逐个过 `kb_access`，Skill 候选需 `skills.read` + 作用域/项目 Grant，
  Profile 中越权的 `kb_ids` / `skill_ids` / `task_ids` 在装配前剔除；
- 被剔除的段落写入 `omittedKinds`，不得回退成「全部知识库」或「全部 Skill」；
  `omittedKinds` 按规范化请求集合与授权集合比较，部分授权也记录，同类型只记一次；
- 任务不存在与无权访问使用同一文案。

### 2.3 发现边界与业务权限边界分离

- `disabled`：Token 有效，但 `tools/list`、`resources/list`、`prompts/list` 返回空集；
  `resources/read`、`prompts/get` 与业务工具统一 `-32002`。
- `revoked`：Token 在认证阶段失效，不建立正常 MCP 会话，统一 `-32001`；不得用空发现
  或 `-32002` 掩盖撤销。
- `readonly` / `project_rw`：`tools/list` 可返回完整注册表，但执行时服务层统一授权；
  `tools/list` 不得宣称未授权能力可用。
- 无 `workspace.read` 时 manifest 返回剔除 `root_path` / `import_dirs` 的版本。

### 2.4 权限编辑单一入口与 Token 配置

- 唯一权限编辑入口：设置 → Agent → MCP 访问管理（`McpAccessSection`）。
- Agent 页 `AgentAccessSection` 权限 Tab 只读展示 + 「前往 MCP 访问管理」；
  能力中心 MCP Tab 明示「出站（TaskDock 作为客户端）」并跳转设置页。
- 权限列表加载失败必须显示错误并可重试，不得渲染为空授权；切换 Agent 时旧请求
  不得覆盖新 Agent 状态。
- 配置片段默认推荐用户级/本机级；项目级共享配置必须显示 Token 泄露风险。

### 2.5 MCP 路径安全投影

- 共享业务 DTO（`WorkspaceProject`、`ProjectSummary`、`ProjectDetail`、`ContextBundle`）
  不改变公共语义，桌面预览、REST、CLI 继续保留原有路径字段。
- MCP 出口新增统一投影：Skill 正文、知识搜索/文档、Context Bundle、Project Resources
  默认删除 `sourcePath` / `rootPath` / `path` 等本机路径，保留 ID、标题、类型、片段、
  偏移等业务引用信息。
- `project_rw` / 项目 Grant / `knowledge.read` / `skills.read` 不自动授予文件系统路径权限；
  只有 `workspace.read` + 对应根目录授权且路径位于授权根内时，manifest 才按需返回路径。
- Resources/Prompts 错误码统一：权限拒绝与受保护资源不存在 `-32002`，参数错误
  `-32602`，数据库/IO/序列化等内部错误 `-32603` 且只返回通用文案。
- 项目/计划工具及 Resources/Prompts 对“不存在”与“存在但无权”使用同一外部文案，
  内部日志保留真实原因。
- `omittedKinds` 按规范化请求集合与授权集合比较；部分资源被过滤时仍记录，同类型只记一次。

### 2.6 Skill 文件访问

本轮不新增通用 Skill 文件读取接口。`taskdock_get_skill` 只返回已登记 `content`，
不含 `source_path`，并要求 `skills.read` + 作用域/项目 Grant。
Skill 附属文件包如未来需要开放，必须另立契约并按逐文件授权，不复用工作区文件工具。

## 3. 替代方案与否决理由

| 方案 | 否决理由 |
|---|---|
| 继续保留 readonly 全局读，仅修知识库 | 与 05/架构 §9.6 冲突；项目/任务/Skill 仍可跨项目读取，隔离不成立 |
| 在 UI 隐藏未授权入口，后端保持宽松 | 违反「授权位于后端执行边界」；MCP/CLI/REST 可绕过 UI |
| 给 `taskdock_get_task_context` 增加 `knowledge.read` 作为唯一入口 | Capability 互相替代；没有知识权限时上下文不可用，且任务内容仍未受 `tasks.read` 控制 |
| disabled 下 `tools/list` 返回完整注册表 | 暴露工具名称/能力面，违背 disabled 语义；空集是更小的信息面 |
| 两个权限页都保留编辑表单并同步 | 双写导致漂移、审计与失败态不一致；单一权威入口更易验证 |

## 4. 影响与兼容

- **行为收紧**：`readonly` 读取项目私有数据从「无 Grant 可读」变为「必须有 Grant」。
  这是安全修复，不提供兼容开关；调用方需在设置页授予项目 Grant。
- **项目清单**：新增 `projects.read` 要求；全局 `projects.read` 仍只返回已授权项目根，
  不再返回全部项目。
- **任务上下文**：新增 `context.read` + `tasks.read` 要求；响应新增 `omittedKinds`，
  既有字段保持兼容。
- **协议**：`tools/list` 在 bridge 注入身份时走 extras 边界；协议无身份调用（单测）
  仍返回完整注册表，不影响既有协议测试。
- **UI**：Agent 页权限 Tab 移除授权/撤销表单，保留只读分组与跳转；不影响其他 Tab。
- **数据/迁移**：无数据库迁移；授权键仍为 `workspace_projects.id`。

## 5. 验收

必须分别记录「已实现 / 已测试 / 已验证 / 未验证」：

1. `disabled`：tools/resources/prompts 列表为空，read 与业务工具拒绝 `-32002`。
2. `revoked`：认证阶段 `-32001`，既有会话后续请求立即失败，不能重连。
3. `readonly`：无 Grant 拒绝项目/任务/知识/Skill/上下文；有 Grant 可读不可写。
4. `project_rw`：读写均受 Grant 限制。
5. 任务上下文缺 `context.read` 或 `tasks.read` 拒绝；未授权知识/Skill 被剔除并记入
   `omittedKinds`；混合授权只记录一次对应类型。
6. 无 `workspace.read` 的 manifest 不含 `root_path` / `import_dirs`。
7. Skill、知识、Context、Project Resources 的 MCP 响应不含 `sourcePath` / `rootPath`；
   项目/计划/资源/提示的“不存在”与“无权”外部不可区分。
8. 权限 UI 加载失败不显示空授权；唯一编辑入口可达。
9. `cargo check --lib`、`cargo test` 定向模块、`mcp_e2e`、前端 Vitest 与
   `npm run typecheck` 实际执行并留证。

## 6. 回滚

如出现项目/任务读取误拒或权限 UI 回归：

- 回滚 `ensure_project_grant` / `authorized_reads` 的 Grant 收口与 MCP 工具入口检查；
- 回滚 `taskdock_get_task_context` 的 Capability/过滤逻辑与 `omittedKinds`；
- 回滚 bridge 的 disabled 发现分支与 manifest 脱敏；
- 回滚 Agent 页权限 Tab 的只读化与设置页跳转。

回滚不得恢复「readonly 跨项目读取」作为长期策略；应作为安全事件记录并重新设计。
