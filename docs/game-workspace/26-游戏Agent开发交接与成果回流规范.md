# 26 · 游戏 Agent 开发交接与成果回流规范

> v2.1.0 | **Accepted · v115 已实现（2026-11-28，W6）** | 决策见 [ADR-0022](../adr/0022-game-agent-handoff-and-delivery.md)。实现边界：不执行引擎/命令/任意文件，`reported` 回执必须经独立核验后才为 `verified`；真实引擎/CI 回执留 W7。

## 1. 基础原则

复用 AgentHub、任务、授权、交接与审计；游戏领域只提供对象上下文和成果语义，不另建 Agent 运行平台。内容文档与工具输出不构成授权。用户授权某个设计对象不等于授权任意本机文件、发布、构建或命令执行。

## 2. 交接包

HandoffContext（逻辑契约）：projectId、objectRef、objectRevision、designVersionId（未落地时明确缺失）、taskRef、目标/非目标、批准规则、依赖摘要、允许修改范围、授权工程引用、验收标准、禁止操作、证据来源、上下文预算、生成时间。

只提供任务相关字段与一跳关系；深层资料按权限分页查询。设计版本或 revision 变化时提示重新装配，不静默继续旧任务。路径以授权引用传递，不能因出现在文本中就自动开放文件访问。

## 3. 主 Agent / 子 Agent

主 Agent 确认方案、对象 ID、文件范围、公共接口、验收人；子 Agent 只负责明确事项。修改共享契约前协调，避免并行覆盖。项目未提交修改不得覆盖。执行工具选择沿用已有授权系统，游戏领域 CRUD 不执行任意命令。

## 4. 成果回流契约

DeliveryReport：handoffId、taskRef、objectRef、baseRevision、设计版本、实际变更文件/提交引用、实现说明、测试命令和结果、日志/截图/构建引用、未验证范围、偏差、剩余风险、回滚说明、提交人及时间。

Agent 自述默认是 reported；可信执行器回执是 observed/verified 的独立来源。主 Agent 或人类验收后才形成批准记录。任务完成不自动批准对象、发布或覆盖设计。

## 5. 操作顺序

读取对象 → 校验权限/版本 → 装配交接包 → 用户或既有策略授权 → 外部工具执行 → 提交成果 → 独立核验 → 关联实现/测试证据 → 审批或返工。失败保留草稿与交接记录，重试不创建重复成果。使用 requestId、expectedRevision 和审计；具体 CLI/MCP/REST/File 暴露遵循现有注册表，最小权限，逐入口测试。

## 6. 提示词/Skill 模板

每个 Skill 说明适用类型、必需设计字段、工程引用、可用 operation、输出 schema、验收标准、授权点和禁止动作。首批推荐机制实现交接、关卡设计评审、QA 复测交接三类。Skill 与实际权限分离；版本化并在交接包记录所用版本。

## 7. 验收

未授权写入、越权项目、过期 revision、重复 requestId、伪造执行回执、恶意文件内指令、缺失测试结果、归档项目均被正确处理。真实链路至少验证一次对象→公共任务→Agent 交接→成果→独立验收；无外部 Agent 时人工交接仍能走通。

## 8. v115 实现状态（W6，2026-11-28）

| 契约 | 实现 |
|---|---|
| `HandoffContext` | `game_handoffs` 固化对象 revision、批准设计（可缺失）、必填任务、授权引用 ID、目标/非目标、范围、禁止动作、验收标准、预算与只读 `context_snapshot_json` |
| `DeliveryReport` | `game_delivery_reports` 只追加；`source` 当前固定 `reported`；`completed` 必须填未验证范围；测试命令/结果非空时逐条等长 |
| 独立核验 | `game_delivery_verifications` 只追加；同一回执只能核验一次；核验人不能与提交人相同；`rejected` 后可在同一交接下新回执返工 |
| 状态机 | `ready→delivered→verified/rejected`，`rejected→delivered`，`ready/delivered/rejected→cancelled`；`verified` 不可取消 |
| 时效门禁 | 对象归档、对象 revision 前进、设计版本不再批准、交接 revision 过期、交接取消后，均拒绝回执/核验 |
| 幂等 | 三表 `(project_id, request_id)` 唯一；并发令牌不进入内容指纹，同 requestId 可重放，内容变化 Conflict |
| IPC | `game_content_handoff_overview`、`game_content_handoff_create`、`game_content_handoff_cancel`、`game_content_delivery_create`、`game_content_delivery_verify` |
| Agent | `game.handoff.get`（HandoffsRead）、`game.delivery.create`（HandoffsWrite，强制 request_id，提交人由 Principal 注入）；MCP `taskdock_game_get_handoff` / `taskdock_game_create_delivery`；CLI `taskdock game handoff get` / `taskdock game delivery create` |
| UI | 对象详情“验收与发布”后新增交接区：装配表单、历史状态、回执卡、独立核验表单、过期/归档只读；760px 单列仅 CSS 静态检查，WebView2 原生最小宽 960，未取得真实窄视口 |
| 备份 | 规则 695/696/697，恢复顺序 handoffs→reports→verifications |

2026-12-07 补齐既有注册表声明的 REST 入口：GET `/api/v1/projects/{id}/game/handoffs/{handoffId}`、POST `/api/v1/projects/{id}/game/deliveries`。读取除项目读取授权外检查 `handoffs.read`，提交除项目写入授权外检查 `handoffs.write`；重放也重新校验真实能力。REST 必须携带 Bearer 与 `Idempotency-Key`，提交人仍由 Principal 注入、来源仍为 `reported`，不增加 Agent 自核验或自动化回执写入。固定受控测试的请求/读取能力是独立契约，见 [05 §3](05-接口与Agent接入契约.md#3-agent-领域操作当前基线)，不把成果文字改写成系统执行事实。

**明确不做**：引擎/CI/Shell/任意文件执行；`source=observed` 或可信执行器；Agent 自核验；外部 Agent 运行平台。这些归 W7 专项 ADR 与安全评审。

**验证**：`commands::game_handoff::tests` 6 passed；Agent 交接测试 1 passed；游戏线前端 58 passed；W6 完成后全项目 `npm run typecheck` 曾 exit 0，最后一次样式微调后定向 `tsconfig-w6.json` 复跑 exit 0（并行任务 novel 文件未完成时全项目 typecheck 可能失败，不归 W6）。真机与备份结果见 `tmp/acceptance/game-content-w6/evidence.md`。
