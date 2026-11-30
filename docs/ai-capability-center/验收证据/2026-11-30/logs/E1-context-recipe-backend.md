# E1 — 上下文与能力配方后端（v118 整改）验收证据

- 任务：子任务 E1，Context / Recipes / Steps 后端 + commands.rs 上下文、配方两段命令壳。
- 仓库：`D:\Develop\task_dock`；Rust 工程：`D:\Develop\task_dock\src-tauri`。
- 环境：Windows，PowerShell 7.6.4；cargo 1.95.0 (f2d3ce0bd 2026-03-21)，rustc 1.95.0 (59807616e 2026-04-14)。
- 时间：2026-11-30（Asia/Shanghai）。
- 工作树纪律：main 分支存在大量无关未提交改动；未执行 `git clean / reset --hard / checkout / restore / add . / add -A / commit -a / stash`，未提交任何改动。

## 1. 改动文件（绝对路径，仅这四个）

| 文件 | 归属说明 |
|---|---|
| `D:\Develop\task_dock\src-tauri\src\capability\context.rs` | 独占：默认 Profile、任务绑定、picker 候选、装配预览 |
| `D:\Develop\task_dock\src-tauri\src\capability\recipes.rs` | 独占：prepare_run / run / cancel 领域逻辑与运行记录 |
| `D:\Develop\task_dock\src-tauri\src\capability\steps.rs` | 独占：三种步骤唯一执行器，MCP 步骤走策略入口 |
| `D:\Develop\task_dock\src-tauri\src\capability\commands.rs` | 仅精确替换「上下文」「配方」两段命令壳；未动 MCP / Skill / Knowledge 段 |

未修改（禁止清单）：`external_mcp.rs`、`knowledge.rs`、`skills.rs`、`mod.rs`、`schema.rs`、`lib.rs`、前端及其它 Rust 文件。

## 2. 自检命令与真实结果

工作目录均为 `D:\Develop\task_dock\src-tauri`。

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 1 | `cargo check --lib` | **0** | 非测试 lib 编译通过（`Finished dev profile`）。63 条告警全部位于其它任务文件；本任务四个文件零错误、零告警。 |
| 2 | `cargo test --lib capability::context` | **101** | lib test 编译被并行任务文件阻断，**本任务用例未编译、未执行**；通过 0 / 失败 0（未运行）。 |
| 3 | `cargo test --lib capability::recipes` | **101** | 同上，同一测试二进制编译阻断；**本任务用例未编译、未执行**；通过 0 / 失败 0（未运行）。 |

> 判定：定向单元测试因**环境/并行任务编译阻断（ENVIRONMENT BLOCKED）**未能运行，不计为通过；非测试 lib 编译已真实通过。本地 TEMP 日志：`%TEMP%\tdock-check6.log`（check EXIT=0）、`%TEMP%\tdock-test-context7.log`、`%TEMP%\tdock-test-recipes1.log`（均 EXIT=101）。

### 2.1 测试二进制编译阻断明细（10 条，均不在本任务文件内）

| # | 位置 | 错误 | 归属（并行任务） |
|---|---|---|---|
| 1 | `src\capability\adapters.rs:582` | E0425 `AppError` 不在作用域（测试模块缺 `use crate::AppError`）；`:540` 未用 `rusqlite::params` | B Skill 后端 |
| 2 | `src\agent_access\cli_novel_relation_delete_tests.rs:105` | E0046 `impl store::WriteGuard` 缺 `complete`（trait 定义 `src\agent_access\store.rs:1685`） | agent_access 并行任务 |
| 3 | `src\capability\mcp_auth.rs:224` | E0061 `consume` 定义 6 参，测试调用传了第 7 参 `"unknown"` | A 安全 |
| 4 | `src\capability\skill_files.rs:979` | E0308 `dir.clone()` 应为 `to_path_buf()` | B Skill 后端 |
| 5 | `src\capability\skill_files.rs:1032` | E0308 collect 结果 `rusqlite::Error` 未包 `Ok(...)` 转换为 `AppError` | B Skill 后端 |
| 6 | `src\capability\skill_files.rs:1109` | E0609 `SkillDocument` 无 `fields` 字段 | B Skill 后端 |
| 7 | `src\capability\skill_scan.rs:707` | E0277 `&[rusqlite::types::Value]` 未实现 `Params` | B Skill 后端 |
| 8 | `src\capability\skill_scan.rs:736` | E0308 collect 未包 `Ok(...)` | B Skill 后端 |
| 9 | `src\capability\skill_scan.rs:774` | E0308 collect 未包 `Ok(...)` | B Skill 后端 |
| 10 | `src\capability\skill_scan.rs:831` | E0308 `query_row` 结果未包 `Ok(...)` | B Skill 后端 |

本轮期间曾出现又自行消失的阻断（不计入上表当前快照）：`src\db\repair.rs`、`src\db\settings.rs`、`src\db\bootstrap.rs`、`src\db\mod.rs`、`src\db\tests\part_04.rs`（HashMap 导入）、`src\agent_access\domains\novel\relations.rs`（Page 形参类型）。

## 3. 已实现要点（对照 07 §2 / §3 与任务清单）

### 3.1 Context（context.rs）

- **显式默认 Profile**：`set_default_impl` 在事务内先将同作用域旧默认置 `is_default=0`、新默认置 1；项目作用域按 `project_id` 隔离，全局作用域按 `project_id IS NULL` 隔离，遵守 118 的两条部分唯一索引；孤儿（orphaned）Profile 拒绝设默认。`list/get` 返回 `isDefault`。
- **删除默认回退**：`delete_impl` 返回 `ContextDeleteReport{deleted, fallback}`；删除默认 Profile 时返回 `next_profile`（剩余可用项 id/name + 提示）或 `none`（提示重新创建/指定）。**未**按 `updated_at` 静默推断新默认，代码中无“最近更新即默认”逻辑。
- **任务级绑定**：`task_binding_get_impl / task_binding_set_impl` 写 `capability_context_task_bindings`（`task_id` 主键，冲突更新）；校验任务存在；项目 Profile 只能绑到归属项目的任务；全局 Profile 不能绑项目私有任务；传入 `projectId` 与 Profile 归属不一致时拒绝。`profileId=""` 空串语义为解绑（删除绑定行）。
- **picker 候选**：`picker_options_impl` 按项目作用域复用既有口径——知识库 `list_bases_scoped_impl`、Skill `list_applicable_conn`（UI 无 Agent 身份，agent 级 Skill 不进候选）、MCP 仅列已启用 Server 的已发现工具、任务按项目链接过滤；不返回跨项目私有资源，全局视图不自动获得项目资源。
- **装配预览**：`preview_impl` 调用真实 `assemble_impl`，返回 `profileId/profileName/projectId/sections/sources/excluded/budget{maxChars,usedChars,truncated,sections}/generatedAt`。排除原因覆盖：缺失（不存在/已删除）、未启用、不在作用域、权限不足（`permission_denied`）、预算截断、UI 预览无 Agent 身份导致 agent 级 Skill 未纳入；装配被拒绝时单列 `assembly` 排除项。保留 `agent_access::context` 的 Agent 会话注入边界，本模块只读能力中心资源。

### 3.2 Recipes / Steps（recipes.rs + steps.rs）

- 保留三种步骤：`knowledge_search` / `mcp_tool` / `save_note`；`project_id IS NULL` 为全局模板，非空为项目配方。
- **prepare_run**：返回 `recipeId/projectId/scopeKind/steps[{index,type,label,requiresConfirmation,riskLevel,warnings,authorizationId}]/blocked/blockReasons`，不产生外部副作用。阻断条件覆盖：全局模板读项目私有知识库但未传 `projectId`；Server 禁用；MCP 参数非 JSON 对象 / 超 4000 字符；知识库不在作用域；查询词/标题为空；配方已禁用。需要确认且本步未阻断的 MCP 步骤，由 prepare 阶段经 `mcp_auth::issue(db, "recipe_run", …)` 签发一次性令牌，写入步骤 `authorizationId`。
- **run**：入参为 `projectId` + `approvals[{index, authorizationId}]`；**已删除/忽略 `confirmed=true` 布尔授权**。逐步按索引取令牌，先复核作用域/可用性/参数合法性（硬阻断落一条 `failed` 运行记录，不执行任何步骤），再交步骤执行器。
- **MCP 步骤授权**：`steps.rs` 唯一调用 `external_mcp::call_tool_with_policy(db, server_id, tool_name, args_json, McpSubject::Recipe{run_id}, authorization_id)`；不自行判定风险、不绕过 Server `enabled`、不直连 Server。Medium/Unknown 首次确认、High 每次确认由该策略入口统一处理。
- **失败与副作用**：确定性失败记 `failed`；可能已产生外部副作用但结果未知记 `indeterminate`，**不自动重试**，停止后续步骤；`blocked`（禁用/令牌无效过期不匹配）、`needs_approval`（待确认）单独记录。运行记录区分 `failed` 与 `indeterminate`。
- **取消**：`cancel_impl` 按 `runId` 将 `running` 记录置 `cancelled`（幂等）；执行循环每步先查取消标记，取消后不启动后续步骤。
- **步骤日志**：记录 `index/stepType/status/output/durationMs/error`；输出超 32KB 截断为可追溯预览；未引入无限画布或第二套 Workflow 引擎。

### 3.3 命令壳（commands.rs，07 §2）

`capability_context_set_default(id)`、`capability_context_task_binding_get(taskId)`、`capability_context_task_binding_set(taskId, profileId, projectId?)`、`capability_picker_options(projectId?)`、`capability_context_preview(id?, projectId?, query?, maxChars?)`、`capability_recipe_prepare_run(id, projectId?)`、`capability_recipe_run(id, projectId, approvals)`、`capability_recipe_cancel(runId)`。返回结构均 `serde(rename_all = "camelCase")`。命令在 `lib.rs` 的注册由主协调者统一完成，本任务未改 `lib.rs`。

### 3.4 本任务内测试用例（已写入，待测试二进制可编译后执行）

context.rs：
- `default_profile_is_unique_per_scope_and_replaces_previous`
- `delete_default_profile_returns_explicit_fallback_hint`
- `task_binding_rejects_cross_project_and_global_mismatch`
- `picker_options_are_scoped_to_project`
- `preview_reports_missing_resources_and_budget`
- 既有上下文用例（保存引用校验、跨项目资源拒绝、项目装配只取关联文档、预算与来源、草稿优先、项目删除留孤儿、孤儿显式转全局）保持不破坏。

recipes.rs：
- `disabled_server_step_is_blocked_in_plan`
- `mcp_step_without_approval_is_held_before_call`
- `global_template_cannot_read_project_kb_without_project_id`
- `project_recipe_rejects_cross_project_run`
- `failure_stops_before_next_step_without_retry`
- `cancel_marks_running_run_and_is_idempotent`
- 既有用例：知识检索+保存笔记成功并记录步骤、禁用配方不可运行、导出/导入往返、敏感参数默认脱敏。旧 `run_impl(db, id, confirmed)` 调用点已更新为新签名。

## 4. 跨任务依赖与未决项

1. **schema CHECK 待放宽（主协调者持有 schema.rs，本任务未改）**：`capability_recipe_runs.status` 当前 CHECK 仅允许 `('running','succeeded','failed')`（`schema.rs:166`）。本任务按契约写入 `cancelled`（取消）与 `indeterminate`（副作用结果未知）；在 CHECK 放宽前，持久化这两类状态的 UPDATE/INSERT 会触发 SQLite CHECK 约束错误。需主协调者在 schema 侧放宽枚举（建议 `running/succeeded/failed/indeterminate/cancelled`）。对应风险用例：`cancel_marks_running_run_and_is_idempotent`、任何进入 `indeterminate` 分支的运行。
2. **命令注册**：8 个新命令 handler 在 `lib.rs` 的注册由主协调者统一添加；本任务未动 `lib.rs`。
3. **策略入口签名一致性（与 A 方核对）**：`steps.rs` 调用点与 07 §2.1 契约一致——
   `call_tool_with_policy(db: &Db, server_id: &str, tool_name: &str, args_json: &str, subject: McpSubject, authorization_id: Option<&str>) -> AppResult<McpCallOutcome>`；主体为 `McpSubject::Recipe { run_id: run_id.to_string() }`，令牌 `Option<&str>` 直接透传。`McpCallOutcome` 字段消费：`status / risk_level / requires_confirmation / authorization_id / confirmation_reason / report / error`，与 A 方结构一致。
4. 并行任务文件编译修复完成后，需重跑 §2 两条定向测试并回填通过/失败数。

## 5. 与 07 契约的偏差说明

- `capability_recipe_run` 的 `projectId` 在命令壳保留为 `Option<String>`（契约表未标 `?`）。原因：全局模板在无项目上下文运行时不传 `projectId`；后端 `resolve_run_scope` 仍强制项目配方只能在归属项目内运行，作用域校验不放宽。如需前端严格传字符串，可在桥接层归一化为 `null`。
- 计划步骤的 Rust 字段名为 `kind`，经 `#[serde(rename = "type")]` 序列化为前端冻结类型要求的 `type`；JSON 契约字段名与 `CapabilityRecipeRunPlanStep` 一致（`index/type/label/requiresConfirmation/riskLevel/warnings/authorizationId`）。
- 其余命令名、参数 camelCase、返回结构字段名与 07 §2 及前端冻结模型 `capability-workspace.ts` 逐项对齐；未发现单侧改名。

## 6. 未完成 / 未验证项（不隐藏）

- 两条定向单元测试未取得真实通过/失败数：测试二进制被 §2.1 的并行任务文件编译错误阻断，本任务用例**未执行**；当前结论仅限“非测试 lib 编译通过”。
- 端到端（应用启动 / Tauri 命令注册后真机调用）未验证，依赖 §4.2 的 `lib.rs` 注册与 §4.1 的 schema 放宽。
- `indeterminate` 运行分支在当前 CHECK 下无法落库验证，待 schema 放宽后补跑。
