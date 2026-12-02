# Task Dock 外部 Agent 访问体系整改执行报告（2026-12-02）

> 执行依据：`12-外部Agent访问体系与能力中心集成治理规范.md` 与配套执行提示词 v1.0\
> 代码/文档提交：`fdf997a6bc9a`（`fix(agent-access): enforce project grants for readonly and tighten MCP boundaries`）\
> 报告时点：2026-12-02（Asia/Shanghai）\
> 范围：`D:\Develop\task_dock` 共享工作树；未覆盖其他 Agent 的未提交改动。

## 1. 总体结论

**CONDITIONAL PASS（条件通过，库级/构建级）**。

- 生产代码 `cargo check --lib` exit 0；最终库测试二进制上 `mcp::tests` **92/92**、`agent_access::tests_domain::part_01` **15/15**、Token 提示用例 **1/1** 通过。
- 真实子进程 `mcp_e2e` **4/4** 通过（该二进制构建早于最后两处小改，见 §5）；权限组件 Vitest **25/25** 通过。
- 未执行原生 Tauri/WebView2、真实 Agent 装配、真实 CLI/REST 客户端、真实 Skill 目录验收，因此不能判 PASS。
- 提交只包含本任务生产代码、前端、可安全分离的文档与证据；共享拆分目录中的测试与混有他人改动的 09/索引文档留在工作树，未纳入本提交（§4/§9）。

## 2. 原始问题与根因

逐项确认的问题（均以当前源码与失败用例为准，不是提示词复述）：

1. **`readonly` 被当成项目读取豁免**：`agent_access::permissions::ensure_project_grant()` 对 `McpScope::ReadOnly` 直接跳过了 `mcp_agent_grants` 校验；`require_agent_in_conn()` 同样有 scope 条件；`authorized_reads()` 只对 `project_rw` 过滤项目授权。结果是“全局只读”可跨项目读取私有项目/计划/决策/交接。
2. **任务上下文能力可互相替代**：`taskdock_get_task_context` 以 `knowledge.read` 作为入口，未要求 `context.read`；任务正文没有独立按 `tasks.read` 校验；Profile 内知识、Skill、任务没有逐项授权过滤，缺少 `omittedKinds`。
3. **任务列表与任务详情只校验任务能力，不校验项目 Grant**：项目私有任务可能出现在全局列表；任务关联多个项目时只凭其中一个 Grant 即可读；历史项目行消失时存在 fail-open 风险。
4. **Skill 正文读取缺少项目作用域 Grant**：`taskdock_get_skill` / `taskdock_list_skills` 对 `project_id` / `workspace_id` 未统一解析项目根并校验 Grant；跨项目与不存在可能返回不同错误，形成存在性侧信道。
5. **disabled 身份发现边界不完整**：`disabled`/`revoked` 的 `tools/list`、`resources/list`、`prompts/list` 仍可能返回注册表；拒绝路径也未先写审计，审计表出现 `authz=0` 行数为 0 的测试失败。
6. **manifest 暴露本机路径**：无 `workspace.read` 时 `taskdock://manifest` 仍返回 `root_path` 与 `filesystem.import_dirs`。
7. **Token 配置提示不安全**：`config_hint` 未统一推荐用户级/本机级配置；codex 等客户端未明确提示“项目级共享配置会泄露内联 Token”，也未提示客户端不保证展开本地环境变量。
8. **两个权限编辑入口并存**：Agent 页保留 grant/revoke 表单，设置页另有编辑入口；加载失败时页面渲染为空授权，容易被误判为“没有任何授权”。
9. **测试缺口**：缺少 readonly 无 Grant/有 Grant、任务上下文分段过滤、manifest 脱敏、disabled 空发现与拒绝审计的固定用例；原有 e2e 只覆盖主流程。

测试过程中又暴露并修复了三个真实问题：

- `mcp_e2e` 首次失败：`tools/list` 返回 `result.tools = None`。根因是 bridge 注入 extras 后非 disabled 分支遗漏了 `tools/list` 注册表返回，已补。
- `part_01::disabled_scope_is_denied_for_reads_and_writes` 首次失败：disabled 拒绝发生在审计之前，审计表没有拒绝行。已在拒绝分支先写 `audit_tool_failure(..., ToolError::Authz(...))` 再返回 `-32002`。
- `hints_prefer_user_scope_and_warn_about_shared_project_config` 首次失败：codex 文案只说“不要提交到仓库”，不含 Token 风险。已改为“不要提交到仓库或放入共享项目配置：内联 Token 会随配置泄露”，最终二进制 1/1 通过。
- `part_04::task_context_readonly_also_requires_project_grant` 原有断言错误地期待多项目任务只凭 A 的 Grant 唯一确定；按“全部关联项目 Grant”规则改为与不存在任务同文案拒绝。

## 3. 架构与权限决策

最终统一规则（代码与文档一致）：

| 维度 | 最终规则 |
|---|---|
| 身份 | `LocalHuman` 为本机用户全量；外部 Agent 必须为有效、未撤销身份；`disabled`/`revoked` 不进入业务执行。 |
| `readonly` | **只限制写**，不是项目读取豁免。项目私有项目/计划/决策/交接/任务/知识/Skill/上下文，`readonly` 与 `project_rw` 都必须满足“Capability + Project Grant”。 |
| Project Grant | 统一键为项目根 `workspace_projects.id`；入参为计划 ID 时先 `resolve_project_root`，再按项目根判定。Grant 不跨项目继承。 |
| Capability | `projects.read`、`projects.write`、`tasks.read`、`tasks.write`、`context.read`、`knowledge.read`、`skills.read`、`workspace.read` 等各自独立，不得互相替代。 |
| 项目清单 | `taskdock_list_projects` 要求 `projects.read`（全局或项目级）；无该能力返回 Authz；有能力但无任何 Grant 返回空列表，不泄露项目名。 |
| 任务 | 任务读取需 `tasks.read`（全局或任务级）且**全部关联项目** Grant；无法解析的历史项目链接按 fail-closed 处理。任务列表与到期列表逐条过滤。 |
| Context | `taskdock_get_task_context` 入口要求 `context.read`；任务正文再按 `tasks.read`；Profile 的 `project_id` 传入装配层，`readonly` 与 `project_rw` 都校验 Grant；知识逐项过 `kb_access`，Skill 需 `skills.read` + 作用域 + Grant，任务逐项过 `tasks.read` + Grant；剔除段落写入 `omittedKinds`。 |
| Knowledge | 全局库受全局 `knowledge.read` 覆盖；项目/工作区库仍要项目 Grant；不可见时与不存在同文案，不回退全库。 |
| Skill | 只返回登记正文，不返回 `source_path`，不执行 Skill 内脚本，不提供通用文件读取；项目/工作区作用域需 `skills.read` + Grant；不存在/无权统一“项目不存在或不可访问”。 |
| 发现边界 | `disabled`/`revoked` 的 `tools/list`、`resources/list`、`prompts/list` 返回空集；`resources/read`、`prompts/get` 与业务工具统一 `-32002`；认证失败 `-32001`。 |
| Manifest | 无 `workspace.read` 返回脱敏版，剔除 `root_path` 与 `filesystem.import_dirs`；有权限才返回完整路径。 |
| Token 配置 | 默认用户级/本机级配置优先；项目级 `.mcp.json` 等共享配置显示明文 Token 泄露风险；不假设客户端展开环境变量。 |
| 权限 UI | 唯一编辑入口为“设置 → Agent → MCP 访问管理”；Agent 页只读摘要 + 跳转；能力中心 MCP Tab 只做运行总览，明示“外部 MCP Server”，不提供第二套授权表单。 |

## 4. 文件变更清单

### 4.1 Rust 后端（已提交）

| 文件 | 变更目的与关键方法 | 兼容性影响 |
|---|---|---|
| `src-tauri/src/agent_access/permissions.rs` | `ensure_project_grant` 删除 readonly 放行；`require_agent_in_conn` 不再跳过 readonly；`authorized_reads` 对所有非 disabled 身份统一过滤 projects/plans/decisions/handoffs。 | 安全语义收紧：既有 readonly Agent 需显式 Grant；函数签名保留 scope 参数以兼容调用方。 |
| `src-tauri/src/agent_access/workspace.rs` | 新增 `manifest_value_redacted()`，剔除 `root_path`、`filesystem.import_dirs`。 | manifest 响应在低权限下少两个字段；高权限不变。 |
| `src-tauri/src/agent_access/mcp_tools.rs` | `taskdock://manifest` 按 `workspace.read` 分支返回完整/脱敏版本。 | 低权限 Agent 不再看到本机路径。 |
| `src-tauri/src/mcp/tools.rs` | `ensure_can_read_project` 去掉 readonly 早退；新增 `has_any_capability()`；`taskdock_list_projects` 要求 `projects.read`，无能力 Authz、有能力无 Grant 空列表；`run_tool_call` 入口统一拒绝 disabled/revoked 并先写拒绝审计。 | 工具错误码语义更准确；disabled 调用多一条审计行。 |
| `src-tauri/src/mcp/task_tools.rs` | 新增 `task_project_roots()`、`task_projects_granted()`、`is_task_readable()`；任务读取要求 tasks.read + 全部项目 Grant；列表/到期列表 `retain_task_project_access` 过滤；DB 错误清空列表；悬空项目关联 fail-closed。 | 项目私有任务不再出现在未授权全局列表；多项目任务需全部授权。 |
| `src-tauri/src/mcp/capability_tools.rs` | 任务上下文入口改 `context.read` + 目标任务 `tasks.read`；知识 `kb_access`、Skill `skills.read` + 作用域 + Grant、任务逐项过滤；剔除段落写 `omittedKinds`；`ensure_skill_scope_grant()`；Skill 工具统一不存在/无权文案。 | 上下文包内容可能变少但显式说明；工具描述同步。 |
| `src-tauri/src/mcp/knowledge_tools.rs` | `kb_access`、`visible_kb_ids` 改为 `pub(crate)` 供上下文复用；可见性判定集中。 | 无外部 API 变化。 |
| `src-tauri/src/mcp/protocol.rs` | `tools/list` 在 bridge 注入 extras 时先走 extras；无身份单测仍返回完整注册表。 | 协议注册表行为按身份分流。 |
| `src-tauri/src/mcp/bridge.rs` | extras 中 disabled/revoked 的 list 方法返回空集，其他方法 `-32002`；非 disabled 的 `tools/list` 返回注册表。 | 修复 e2e 首次 `tools=None`；客户端需能处理空列表。 |
| `src-tauri/src/mcp/config.rs` | `config_hint` 用户级/本机级优先；claude-code、codex、cursor、trae、generic 明示共享项目配置 Token 风险；新增对应文案测试。 | 仅提示文案变化，不迁移既有配置。 |
| `src-tauri/tests/mcp_e2e.rs` | 追加 disabled 空发现与 `-32002` 用例；原有 e2e 补 `projects.read`。 | e2e 覆盖入站边界。 |

### 4.2 前端（已提交）

| 文件 | 变更目的 | 关键行为 |
|---|---|---|
| `src/components/capability/AgentAccessSection.tsx` | 权限 Tab 改为只读展示 + 唯一编辑入口 | 移除 grant/revoke 表单；新增“前往 MCP 访问管理”；加载失败清空并显示 `role=alert`，不渲染空授权 |
| `src/components/capability/AgentAccessSection.test.tsx` | 固定只读入口与失败态 | 断言跳转按钮存在、撤销/授权按钮不存在、失败不渲染空授权 |
| `src/components/settings/McpAccessSection.tsx` | 设置页成为唯一编辑入口 | 新增 `capErrors`、`capRequestId`、`loadAgentPanel()`；切换 Agent 旧请求不覆盖；失败显示错误 + 重试；配置片段旁 Token 风险条 |
| `src/components/settings/McpAccessSection.test.tsx` | 固定能力加载失败态 | 断言失败显示错误而非“全未勾选” |
| `src/components/capability/McpServersSection.tsx` | 设置跳转统一 | 同时 `requestSettingsSectionReveal("agent")` |
| `src/components/settings/settings-page.css` | 错误态样式 | 新增 `.setting-note.settings-error` 危险色 |
| `src/locales/{zh-CN,en-US}/agents.ts` | Agent 页只读文案 | 新增 readonlyHint、openMcpAccess、retry、loading、loadFailed |
| `src/locales/{zh-CN,en-US}/settings-integrations.ts` | 设置页错误与 Token 风险 | 新增 configRisk、capabilities.loadFailed/loadFailedHint/retry |
| `src/locales/{zh-CN,en-US}/capture.ts` | 能力中心职责澄清 | `cap.tab.mcp` 改“外部 MCP Server”；serverSideHint 指向设置页唯一入口 |

### 4.3 文档与证据（已提交）

| 文件 | 变更目的 |
|---|---|
| `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/12-外部Agent访问体系与能力中心集成治理规范.md` | 规范 v1.0 入仓，作为本轮契约来源 |
| `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/05-安全与权限治理规范.md` | 新增外部 Agent 项目隔离、四态表、Token 配置风险、验收清单 |
| `docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/08-能力中心集成契约.md` | 新增入站/出站边界、readonly 非豁免、Grant 键、disabled 空集、Skill 正文边界 |
| `docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md` | 更新 context.read/tasks.read、Grant、kb/skill/task 过滤、omittedKinds、manifest 脱敏 |
| `docs/adr/0028-external-agent-project-isolation.md` | 新增 ADR-0028，记录 readonly 不越过 Grant 的决策 |
| `docs/ai-capability-center/README.md` | 索引补充 12 号规范 |
| `docs/ai-capability-center/验收证据/2026-12-02/logs/*` | 11 份真实命令日志（mcp tests、e2e、config、agent_access、vitest、tsc、docs-check、arch-guard、cargo check 等） |
| 本报告 `docs/ai-capability-center/验收证据/2026-12-02/report.md` | 执行报告 |

### 4.4 已修改但未纳入本提交（共享工作树归属）

| 文件/目录 | 原因 |
|---|---|
| `src-tauri/src/mcp/tests/part_05.rs`、`part_01.rs`、`part_04.rs`、`common.rs`、`mod.rs` | 所在 `mcp/tests/` 是其他 Agent 的模块化拆分未跟踪目录；单独提交会吞并其工作或形成不可用提交。`part_05` 3/3 已真实通过。 |
| `src-tauri/src/agent_access/tests_domain/part_01.rs`、`tests_domain.rs` | 同上，属其他 Agent 的 tests_domain 拆分；本任务修改的 readonly manifest 断言已 15/15 通过。 |
| `docs/.../09-功能实现矩阵（四态台账）.md` | 同一文件含其他 Agent 的知识库专项回填（K-05～K-15 等）；本任务只回填 M/C/X 行与 12-02 证据，整文件暂存会带走他人改动。 |
| `docs/ARCHITECTURE.md`、`docs/adr/README.md`、`docs/.../README.md` | 分别混有 ADR-0027、项目工作空间、10/11 号知识库文档等他人未提交改动；未整文件暂存。 |
| `09`/索引的工作树版本 | 已落盘并含本轮内容，提交由对应共享文件所有者统一处理。 |

## 5. 测试报告

所有命令均在 `D:\Develop\task_dock` 执行；“最终二进制”指 `src-tauri/target/debug/deps/task_dock_lib-bfcab5485cff9e31.exe`（2026-12-02 13:33:49）。

| # | 命令/动作 | 退出码 | 通过/失败 | 结果与边界 |
|---|---|---|---|---|
| 1 | `cargo check --lib --message-format short` | 0 | — | Finished 4m34s，68 条既有 warning；生产代码编译通过 |
| 2 | `cargo test --lib --no-run` | 0 | — | 最终测试 profile 编译成功 |
| 3 | 最终二进制 `mcp::tests --test-threads=1` | 0 | **92 passed / 0 failed**（3575 filtered） | 138.72s；覆盖 part_01～part_05，含 readonly/Grant、任务上下文、Skill、manifest、disabled 审计 |
| 4 | 最终二进制 `hints_prefer_user_scope_and_warn_about_shared_project_config` | 0 | **1 passed / 0 failed** | 0.00s；Token 配置文案用例 |
| 5 | 最终二进制 `agent_access::tests_domain::part_01` | 0 | **15 passed / 0 failed**（3652 filtered） | 18.85s；manifest readonly/disabled/revoked、引用分页、并发 revision |
| 6 | `cargo test --test mcp_e2e`（既有二进制） | 0 | **4 passed / 0 failed** | 3.16s；真实子进程主流程、disabled 空发现、-32002、读写冲突审计重连。**注：该二进制构建早于 disabled 审计与 config 文案两处小改；新增语义由第 3 项最终库测试覆盖，严格的原生最终二进制 e2e 未重跑** |
| 7 | `part_05` 单独首跑 | 0 | **3 passed / 0 failed** | 2.23s；readonly 无/有 Grant、任务上下文分段过滤、manifest 脱敏 |
| 8 | `npx vitest run AgentAccessSection.test.tsx McpAccessSection.test.tsx` | 0 | **2 files / 25 tests passed** | 42.61s；jsdom，不证明原生布局 |
| 9 | `npm run typecheck` | 2 | 1 个错误 | 唯一错误 `src/components/ui/NavIcons.test.tsx(49,46) TS6133 'token' declared but never read`，属其他 Agent；本任务 UI 文件 0 错误 |
| 10 | `npm run docs:check` | 0（report 模式） | 17 个断链 | 全部在 `docs/component-library/13-V3.1纠偏与验收报告.md`，属其他 Agent；本任务新增链接 0 断链 |
| 11 | `npm run arch:guard` | 报告模式，不阻断 | 159 条有效历史违规 | 不构成本任务通过证据；本轮未逐条比对是否新增 |
| 12 | `git diff --cached --check` | 2 | 仅空白提示 | 12 号规范原始表格尾随空格 + 4 份日志 EOF 空行；代码 0 空白错误 |

关键失败与修复摘要：

- e2e `tools/list` 无 `result.tools` → bridge 非 disabled 分支补注册表返回。
- disabled 测试审计行缺失 → 拒绝分支先写审计再返回 `-32002`。
- config 测试 codex 文案缺 Token → 补“共享项目配置”风险文案。
- 多项目 readonly 期待错误 → 改为全部关联项目 Grant，测试与规则一致。

未覆盖：原生 Tauri/WebView2、真实 MCP 客户端 CLI/REST、真实 Agent 装配、真实 Skill 目录、真实文件系统、Recipe 端到端。

## 6. 安全验收矩阵

| 场景 | 允许/拒绝 | 期望 | 对应测试/证据 |
|---|---|---|---|
| disabled `tools/list` | 拒绝 | 空集，不暴露工具名 | `mcp_e2e::disabled_agent_sees_empty_discovery_and_is_denied`；`part_01::disabled_scope...` |
| disabled `resources/list` / `prompts/list` | 拒绝 | 空集 | 同上 |
| disabled `resources/read` / 业务工具 | 拒绝 | JSON-RPC `-32002`，且先写拒绝审计 | e2e disabled 用例；`part_01` 审计断言 |
| revoked 身份 | 拒绝 | 立即失效；不作为有效身份 | `agent_access::tests_domain::part_01` |
| readonly 无项目 Grant 读项目清单 | 拒绝（列表为空） | 有能力但无 Grant → 空列表，不泄露 | `part_05::readonly_project_reads_require_project_grant_everywhere` |
| readonly 无 Grant 读项目详情/任务/上下文/知识 | 拒绝 | 统一未授权/不可访问，不泄露存在性 | 同上 |
| readonly 有 Grant 读项目/任务/上下文/Skill | 允许 | 可读 | 同上 |
| readonly 有 Grant 写项目 | 拒绝 | Grant 不提升 scope | 同上（`taskdock_update_project`） |
| project_rw 无匹配 Grant 读上下文 | 拒绝 | 不因有写能力放行 | `part_04::task_context_project_rw_requires_matching_project_grant` |
| 多项目任务只授权 A | 拒绝 | **全部关联项目** Grant 才可读 | `part_04::task_context_readonly_also_requires_project_grant`（已修正断言） |
| 任务上下文缺 `context.read` | 拒绝 | 不因 `tasks.read`/`knowledge.read` 替代 | `part_05::task_context_capabilities_are_not_interchangeable_and_filter_sections` |
| 任务上下文缺 `tasks.read` | 拒绝 | 与任务不存在同文案 | 同上 |
| 历史 Profile 绑定 B 项目知识/Skill/任务 | 过滤 | 不进入 sections；`omittedKinds` 含 knowledge/skills/tasks | 同上 |
| Skill 跨项目/无 Grant | 拒绝 | “项目不存在或不可访问” | `part_05`；`part_04::skill_tools_filter_by_scope_project_and_agent` |
| manifest 无 `workspace.read` | 脱敏 | 无 `root_path`、`import_dirs` | `part_05::manifest_paths_are_redacted_without_workspace_read` |
| manifest 有 `workspace.read` | 允许 | 返回完整路径 | 同上 |
| 配置片段含 Token | 提示 | 用户级优先 + 项目共享泄露风险 | `config-hint-final.log` 1/1 |
| 权限加载失败 | 不渲染空授权 | 显示错误 + 重试 | Vitest 25/25（两个组件） |

## 7. UI 验收

- **设置页 → Agent → MCP 访问管理**：唯一权限编辑入口。授权/撤销、scope、项目 Grant、配置片段均在此；能力加载失败显示错误与重试，不把失败渲染成“全未勾选”。
- **Agent 页权限 Tab**：只读摘要。展示授权结果与加载错误，提供“前往 MCP 访问管理”；不再提供 grant/revoke 表单，避免双写。
- **能力中心 MCP Tab**：标题与文案改为“外部 MCP Server”，只做运行总览与跳转；入站 TaskDock MCP Server 的认证、Token、Grant、审计明确指向设置页，不形成第二套权限编辑。
- **职责边界**：能力中心 MCP = 出站第三方 Server 管理；设置页 MCP 访问管理 = 入站 Agent 身份/Token/能力/项目授权。出站 Server 不会自动转发给入站 Agent。
- 验收范围：仅 jsdom 行为测试（25/25），**未做原生布局/截图验收**。

## 8. 文档更新

- 新增 ADR-0028：`docs/adr/0028-external-agent-project-isolation.md`，并在工作树更新 `docs/adr/README.md`（该索引混有 ADR-0027，未纳入本提交）。
- 新增规范 12 号文档并提交；更新 05、08、全局项目数据范围架构文档并提交。
- 更新 `docs/ai-capability-center/README.md` 索引并提交。
- 更新 09 四态台账（M-08/M-09/M-10、C-06/C-07、X-11 与 12-02 证据账本）及能力中心体系 README、`docs/ARCHITECTURE.md`；这些文件混有其他 Agent 未提交内容，**留在工作树，未整文件提交**。
- 证据：`docs/ai-capability-center/验收证据/2026-12-02/logs/` 下 11 份日志；本报告同目录。

## 9. 剩余风险

1. **原生与真实客户端未验**：没有 Tauri/WebView2 原生窗口、真实 Agent 装配、真实 CLI/REST 客户端、真实 Skill 目录与真实文件系统证据；不得据此宣称端到端 PASS。
2. **共享工作树时点**：`cargo check`、92/92 与前端 25/25 均在包含其他 Agent 未提交改动的共享工作树执行；它们证明当前工作树状态，不等同于仅本提交在干净 HEAD 上独立复现。提交只包含本任务文件，其他 Agent 的未提交生产改动不在此提交内。
3. **e2e 时点**：`mcp_e2e` 4/4 的二进制早于最后两处小改；最终库测试已覆盖 disabled 审计与 config 文案，但没有在最终生产二进制上重跑 e2e。若要求严格同一二进制，应补一次 `cargo test --test mcp_e2e`。
4. **测试拆分未提交**：`part_05.rs`、`tests_domain/part_01.rs` 及 `part_04/common/part_01` 的改动位于其他 Agent 的未跟踪拆分目录，未纳入本提交；这些测试真实通过，但提交完整性依赖拆分所有者。
5. **共享文档未提交**：09、ADR 索引、`docs/ARCHITECTURE.md`、体系 README 混有他人改动，工作树已更新但未整文件提交；提交时需按所有者拆分。
6. **Skill 文件包未实现**：本轮只保证 Skill 登记正文读取边界；Skill 附属文件包需要另立“授权文件包”契约，未实现。
7. **Recipe/出站/远程未扩展**：Recipe 端到端、出站 MCP 代理、远程监听/远程接入未完成；本轮未新增远程监听，也未把出站 Server 自动转发给入站 Agent。
8. **外部检查阻塞**：全量 `tsc` 唯一错误在 `NavIcons.test.tsx`（其他 Agent）；`docs:check` 17 个断链在组件库 13 号文档（其他 Agent）；`arch:guard` 159 条历史违规为报告模式。均非本任务新增，但不能算本任务通过。
9. **UI 仅 jsdom**：权限组件的错误态、跳转和只读语义已固定，但原生布局、真实 IPC 与可访问性未验。

## 10. 回滚与兼容

- **数据库迁移**：无新增迁移；本任务只改授权判定与响应过滤，不改表结构。回滚不需要降级数据库。
- **Grant 键兼容**：统一键仍是 `workspace_projects.id`；计划 ID 入参继续 `resolve_project_root`，既有 Grant 记录可继续使用。
- **行为变更（有意收紧）**：既有 `readonly` Agent 若未授予项目 Grant，将失去项目私有数据读取；这是修复跨项目越权，不是回归。上线前需在设置页为需要的 Agent 补 Grant。
- **Token/配置兼容**：不迁移、不删除既有 Token 与客户端配置；只改提示文案与 UI 风险条。用户级配置优先，旧项目级配置仍可用但会看到泄露风险提示。
- **发现边界兼容**：disabled/revoked 客户端会从“看到工具列表”变为“空列表 + `-32002`”；依赖发现列表做缓存的客户端需按空集处理。
- **manifest 兼容**：无 `workspace.read` 的响应少了 `root_path`/`filesystem.import_dirs`；客户端不得把缺失字段当错误，需按可选字段处理。
- **回滚方式**：回滚提交 `fdf997a6bc9a`（或按文件 revert）并重启应用；无 schema 回滚。回滚会重新打开 readonly 跨项目读取风险，只应在确认安全影响后执行。

## 附：提交与证据索引

- 实现提交：`fdf997a6bc9a`（40 files，生产代码/前端/ADR-0028/12 号规范/05/08/全局架构/证据日志）。
- 本报告：`docs/ai-capability-center/验收证据/2026-12-02/report.md`。
- 关键日志：`logs/mcp-tests-final.log`、`logs/config-hint-final.log`、`logs/agent-access-part01-final.log`、`logs/mcp-e2e-all.log`、`logs/vitest-mcp-access-agent-access.log`、`logs/cargo-check-final.log`、`logs/tsc.log`、`logs/docs-check.log`、`logs/arch-guard.log`、`logs/part05-run2.log`。
