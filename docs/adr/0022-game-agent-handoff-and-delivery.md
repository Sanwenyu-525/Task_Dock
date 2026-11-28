# ADR-0022 · 对象 Agent 交接包、成果回执与独立核验（W6 切片）

- 状态：**Accepted（2026-11-28；后端、前端与定向真机主流程已完成，限制见 §5）**
- 日期：2026-11-28
- 依据：`docs/game-workspace/26-游戏Agent开发交接与成果回流规范.md`、`18-游戏内容生产Agent上下文与操作契约.md` §11、`05-接口与Agent接入契约.md` §8、`09-分阶段实施路线图.md` W6、`21-游戏内容对象研发生命周期规范.md`
- 关联：[ADR-0020 对象测试用例与只追加运行](0020-game-object-test-cases.md)、[ADR-0021 对象验收门禁与发布引用](0021-game-acceptance-gate-and-release-refs.md)

## 1. 背景与切片边界

W5b 已能回答“对象当前设计在某个构建上是否可批准”，但对象研发仍缺少从“把明确工作交给 Agent/执行人”到“成果交回并被独立核验”的可追溯闭环。没有交接包时，Agent 只能看到项目与通用任务，无法确认对象 revision、批准设计、授权工程引用、修改边界、禁止动作和验收标准；没有回执与独立核验时，Agent 自述“完成”容易被误当成系统执行事实。

**W6 实现**：装配对象级 `HandoffContext` 快照；追加 `DeliveryReport`；每份回执只能被独立核验一次；拒绝后允许基于同一交接重新提交回执；把结果暴露为 5 个 IPC、2 个 Agent operation、MCP/CLI 入口与对象详情 UI。

**W6 明确不实现**：不执行 Unity/Unreal/Godot、不执行任意 shell/脚本、不打开任意文件、不自动生成或修改工程文件、不自动构建/测试、不做真实 CI webhook、不做外部 Agent 运行平台、不把 `reported` 回执自动升级为 `observed`。真实引擎/CI 回执留给 W7 专项 ADR 与安全评审。

## 2. 决策

### D1 三张纯新增表，交接、回执、核验各自只承担一种事实

迁移 **v115** 纯新增：

- `game_handoffs`：`project_id`、`object_id`、固化 `object_revision`、可选 `design_version_id`、必填 `task_item_id`、执行方、状态、目标/非目标、允许范围、授权引用 ID、验收标准、禁止动作、上下文预算、完整 `context_snapshot_json`、`revision`、取消原因/时间、`request_id + request_hash`。
- `game_delivery_reports`：`handoff_id`、对象与 `base_object_revision`、设计版本、结果 `completed|partial|blocked|failed`、完成项、变更文件、提交引用、测试命令/结果、证据引用、未验证范围、偏差、风险、回滚、提交人、`source=reported|observed`（当前写入固定 `reported`）与幂等指纹；**只追加**。
- `game_delivery_verifications`：`report_id`、`handoff_id`、结论 `verified|rejected`、核验说明、核验人、时间与幂等指纹；同一 `report_id` 只能一条，**只追加**。

不改 `game_content_objects`、`game_design_versions`、`game_test_cases`、`game_acceptance_decisions`，不复制任务、资源或构建台账。三表均登记 `BACKUP_TABLES`，规则 **695/696/697**，恢复顺序 handoffs→reports→verifications。

### D2 交接把“对象版本 + 设计版本 + 任务 + 授权引用”固化为一个可审计快照

- 创建要求 `objectRevision` 等于当前对象 revision；对象必须未归档；任务必须存在且未归档；设计版本可缺失（明确 null），存在时必须 approved 且属于同一对象；至少 1 条验收标准；上下文预算 1000–30000。
- 授权工程引用只接受当前对象已有、`targetStatus=available` 的实现引用；快照只保存相对路径、资源名、角色与 kind，不写入绝对路径，也不因路径出现在上下文中自动授予文件访问。
- `context_snapshot_json` 生成时包含项目引擎事实、对象 revision/摘要/父对象、任务、批准设计、授权引用、一跳关系、有效用例数与实现引用数、截断标记和 `shell/engine/arbitraryFiles=false` 约束；读取时直接返回已固化快照，不随后续对象变化重算。
- 上述快照只作为“可执行任务的上下文预算”，不等于授权执行；Agent 仍受 Agent Access 项目权限与 operation 权限约束。

### D3 状态机以 revision 为并发令牌，过期即拒绝回执/核验

`ready → delivered → verified|rejected`；`rejected → delivered`（同一交接返工）；`ready|delivered|rejected → cancelled`；`verified` 不可取消。回执/核验/取消均要求 `expectedHandoffRevision` 与当前 `revision` 一致。

以下门禁在回执创建和核验时检查：

- 对象归档：拒绝；
- 对象当前 revision 与交接固化的 `object_revision` 不同，或读取时判定 stale：拒绝并提示重新装配；
- 交接绑定的设计版本不再是 approved：拒绝回执；
- 交接状态不允许（`delivered` 已有待核验回执、`verified` 已终态、`cancelled`）：Conflict；
- 核验时回执已核验过：Conflict；核验人（忽略大小写）与回执提交人相同：Validation 拒绝；
- 取消已验证交接：拒绝。

**对象任何保存导致 revision 前进都会使旧交接过期**，即使只是改名或非内容字段变化；这是有意的保守策略，避免 Agent 基于旧快照继续改代码。

### D4 回执只追加，核验独立且拒绝后可返工

- 回执 `source` 当前只写 `reported`，UI/文档统一称“Agent/执行人自述”，不得显示成系统执行事实。
- `completed` 回执必须填写未验证范围（没有就写“无”），避免用空字符串伪装全部验证；`testResults` 非空时与 `testCommands` 必须逐条等长。
- 核验只接受 `verified|rejected`，必须写核验说明；核验通过后交接状态为 `verified`，拒绝后为 `rejected`。拒绝不删除回执，新回执继续引用同一 `handoff_id`。
- 核验记录一旦写入不可修改；后续返工形成新回执 + 新核验，保留完整历史。

### D5 幂等指纹排除并发令牌，requestId 重放原结果

三张表都以 `(project_id, request_id)` 唯一。`objectRevision`、`expectedHandoffRevision` 属于并发控制令牌，**不进入**请求内容指纹；同一 `requestId` 在刷新 revision 后重试可重放已创建结果，内容变化则返回 Conflict。这样网络重试不会重复建交接/回执/核验，同时不把“并发令牌刷新”误判为不同请求。

### D6 Agent 入口最小化，身份由 Principal 注入

- `game.handoff.get`：Read，`HandoffsRead`，返回交接详情与固化上下文；CLI/MCP/REST 同源。
- `game.delivery.create`：Write，`HandoffsWrite`，`request_id_required=true`；提交人由 `Principal.agent_id` 注入，**不接受 payload 自报 `submittedBy`**。
- MCP 工具：`taskdock_game_get_handoff`、`taskdock_game_create_delivery`；CLI：`taskdock game handoff get`、`taskdock game delivery create`。
- 未注册核验 operation：核验必须由人类/独立验收路径完成，Agent 不能给自己的回执核验。UI 手工路径的 `submittedBy` 仍是自述字符串；未来接真实 Agent 时统一走 Principal。

### D7 UI 在对象详情展示交接历史，不把 reported 画成 verified

对象详情“验收与发布”后、“试玩反馈”前新增“Agent 交接与成果回流”：

- 新建交接表单：任务、设计版本、执行方、预算、摘要、目标/非目标、允许范围、禁止动作、验收标准、授权工程引用多选；
- 交接列表显示状态、任务、设计版本、对象 revision、过期差异、回执数；详情显示目标/边界、验收标准、上下文摘要、授权引用；
- 回执卡固定标注“待独立核验/核验通过/退回返工”，展示完成项、变更文件、提交、测试命令与逐条结果、证据、未验证范围、偏差、风险、回滚；
- `delivered` 才出现核验表单；核验人与提交人相同会在前端先拒绝；对象 revision 变化或归档时隐藏回执/核验/取消入口；
- 归档只读、reduced-motion 无动画；760px 单列仅完成 CSS 静态检查，WebView2 原生最小宽 960，未取得真实 760 CSS 视口，不宣称真机窄屏通过。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 复用通用 `workspace_items` 当交接包 | 否决：任务没有对象 revision、批准设计、授权引用与上下文快照语义 |
| 交接不固化 revision，只在回执时比较 | 否决：Agent 会基于已变化对象继续工作，事后才发现 |
| 回执可编辑或用同一行覆盖 | 否决：成果历史必须只追加，返工要保留旧回执 |
| 核验与回执同一张表、允许自验 | 否决：Agent 自述会伪装成独立事实 |
| 拒绝后关闭交接、必须新建 | 否决：同一对象/任务返工应可追溯，除非对象 revision 已变化 |
| 把 `expectedRevision` 放进幂等指纹 | 否决：刷新后重试会被误判为不同请求，产生重复记录 |
| 交接直接授予项目绝对路径/文件访问 | 否决：路径出现在上下文不等于授权，沿用实现引用相对路径与既有 `fs_open` 边界 |
| 本轮直接做真实引擎执行/CI webhook | 否决：需 W7 专项 ADR、安全评审、执行器身份与回执签名；本轮不能伪造 `observed` |
| **三表 + revision 门禁 + reported 回执 + 独立核验 + 幂等指纹 + 最小 Agent 入口** | **采纳（W6）** |

## 4. 影响与兼容

- 数据库：v115 纯新增三表与索引；旧库沿迁移链升级，不重排历史迁移。
- 备份：新增三表，规则 695–697，恢复按外键依赖；旧备份缺表时按空表处理。
- IPC：新增 `game_content_handoff_overview`、`game_content_handoff_create`、`game_content_handoff_cancel`、`game_content_delivery_create`、`game_content_delivery_verify`；参数 camelCase。
- 前端：新增 `GameHandoffSection.tsx` 并插入 `GameContentDialog`；`ipc.ts`/`types.ts` 增加包装与类型；`game-content.css` 增加交接区样式。
- Agent：新增 2 个 operation、2 个 MCP 工具、2 个 CLI 子命令；权限域为 `HandoffsRead/HandoffsWrite`，写路径强制 request_id。
- 兼容：W5b 验收、W5a 用例/运行、W4 设计/试玩、W1 关联与 W3 实现引用语义不变；`game_tests` 人工台账不被改写。
- 已知限制：UI 手工回执的提交人是自述字段，独立核验仅比较字符串；未通过真实外部 Agent 的 CLI/MCP/REST 传输验证；`source=observed` 未产生；W7 才能接真实引擎/CI 回执。

## 5. 验证

- 后端：`commands::game_handoff::tests` **6 passed**，覆盖 v115 迁移/备份规则、交接触发与幂等、回执→独立核验、拒绝后返工、stale/归档/取消、Full/Quick 备份往返与外键。
- Agent：`agent_access::domains::game::tests::handoff_context_and_delivery_are_agent_scoped_and_idempotent` **1 passed**；注册表 4 passed、MCP 4 passed、CLI 1 passed。
- 前端：`GameHandoffSection.test.tsx` **6 passed**；游戏线全部 `vitest run src/workbench/creative/game` **58 passed**；W6 完成后全项目 `npm run typecheck` 曾 exit 0，最后一次样式微调后定向 `tsconfig-w6.json` 复跑 exit 0（并行任务 novel 文件未完成时全项目 typecheck 可能失败，不归 W6）。
- 真机（隔离数据 `tmp/debug/game-content-w6-acceptance`，从 W5b v114 复制启动）：已完成 v114→v115 升级、创建交接、提交回执、独立核验、拒绝返工、对象 revision 前进后过期提示与写入口隐藏、完整备份导入、重启读回与归档只读；截图、状态 JSON、备份计数与限制见 `tmp/acceptance/game-content-w6/evidence.md`。
- 真机结论：主流程通过；760px 单列未取得真实窄视口，真实外部 Agent CLI/MCP/REST 传输与 `source=observed` 未验证，均列入 evidence 限制。
- 结论：代码、自动化检查与定向真机主流程通过；未覆盖项不以自动化或静态检查替代。
