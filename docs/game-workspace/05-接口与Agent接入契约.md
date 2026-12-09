# 05 · 接口与 Agent 接入契约

## 项目研发生命周期

桌面读取 `game_lifecycle_get({projectId})`，返回阶段、轮次、revision、只读状态、阶段退出条件、近期证据与活动。门禁项包含结论、原因与关联证据 ID。项目质量门禁还返回 `blockers`，按严重度列出有效 P0 / P1 的记录 ID、标题、所属对象 ID 与名称。旧评审快照可缺少该字段。历史通过 `game_lifecycle_history({projectId,beforeRevision?})` 按 revision 倒序读取，每页最多 100 条活动和该页登记的证据；下一页使用返回的 `nextBeforeRevision`。

`game_lifecycle_apply({projectId,expectedRevision,action})` 与 CLI 调用同一领域实现。可登记证据、作阶段评审、开启新迭代。服务端只接受本项目的有效引用，写入时重新检查归档状态、源记录版本及发布依据。Agent 入口另外实施调用人鉴权、项目授权、请求幂等与写入审计。CLI 写操作只回传最新记录；完整历史使用读取入口。[游戏 CLI 契约与示例](../agent-workspace/cli-specification.md#游戏研发生命周期)

Breaking Change: No。新增接口，已有构建、测试和对象登记命令保持兼容。旧项目首次读取从第 1 轮立项开始。

## 玩家需求追溯（v139）

桌面 IPC：

| 命令 | 输入与结果 |
|---|---|
| `game_requirement_list` | `projectId`、可选 `limit/offset`；返回 `requirements`、`total`、`readOnly` |
| `game_requirement_get` | `projectId`、`id`；返回 `requirement`、`readOnly` 和 `links`，每条关联携带来源 `target` 的实际状态、明细及失效原因 |
| `game_requirement_create` | `input: {projectId,title,problem,goal,acceptanceCriteria}`；返回完整需求详情 |
| `game_requirement_update` | `input` 为完整需求字段，加 `id`、`expectedRevision`；版本过期返回冲突 |
| `game_requirement_targets` | `projectId`、`kind`、可选 `limit/offset`；分页返回 `targets` 与 `total` |
| `game_requirement_link/unlink` | `projectId`、`id`、`kind`、`targetId`；返回更新后的需求详情 |

`kind` 只允许 `design_version`、`workspace_item`、`test`、`release_receipt`。新增关联须显式选择同项目有效来源；不根据同名、阶段或事项完成状态猜测关系。来源的 `valid` 表示引用是否有效，结果是否通过仍须读取测试等来源的真实状态。IPC 列表默认每页 100 条，上限 500；CLI 的 `list/targets` 默认 50 条，上限 200。`get` 返回该需求全部已建立的关联。

CLI 的 `game requirement list/get/targets/create/update/link/unlink` 对应 `game.requirement.*`，写操作仍通过 CLI 开放，读取与覆盖关系另开放 MCP/REST，见[调用参数与示例](../agent-workspace/cli-specification.md#游戏玩家需求追溯)。读取要求 `projects.read`，写入要求 `projects.write`；注册 Agent 必须取得项目授权，项目参数不能由载荷覆盖。CLI 未指定 `--request-id` 时自动生成；需要超时重试时显式传入稳定 ID，使用同一项目、ID 和载荷回放原结果。写入沿用游戏 CLI 的事务、幂等回执和审计；`update` 另外校验需求 revision。归档项目只读，所有写入口重新核对 active 状态。

CLI 的 `create/update` 载荷上限 1 MiB，匹配最多 50 条多语言验收标准，长文本使用 `--payload-file`；`link/unlink` 载荷上限 16 KiB。该字节上限不替代领域层对各字段字符数与验收标准条数的校验。

`game_lifecycle_apply` 的 `brief` 证据可选 `referenceId`，引用同项目玩家需求并保存内容指纹。需求正文变化使当前引用失效，需重新登记；历史评审保留当时快照。未引用需求的原有立项材料继续有效。Breaking Change: No；既有命令与旧数据不强制新增需求引用。

## 1. 前端 IPC 规则

游戏 IPC 由 `src/workbench/creative/game/ipc.ts`、资源和生命周期的类型化包装提供，统一经 `creativeInvoke` 调用。

游戏台账与漫剧制作命令由 `src-tauri/src/production_workspace_commands.rs` 集中登记，随 `lib.rs` 的统一 Tauri handler 编译，以便新增领域命令时只改专业清单。内容对象、试玩、验收和交接命令继续在 `lib.rs` 登记。

当前命令族如下。

- 项目生命周期：`game_lifecycle_get/apply/history`，见本页的「项目研发生命周期」。
- 玩家需求：`game_requirement_list/get/create/update/targets/link/unlink`，见本页的「玩家需求追溯」。
- 项目/台账：`game_project_detect`、`game_project_facts_get/save`、`game_asset_list/save/relocate/delete`、`game_build_list/save/delete`、`game_test_list/save/delete`、`game_overview_stats`
- 内容对象 M0：`game_content_list/get/save/set_lifecycle`、`game_content_relation_list/create/delete`
- 跨域关联与实现引用：`game_content_link_list/create/delete`、`game_content_implementation_list/create/delete/resolve/refresh/open`
- 设计版本与影响：`game_content_design_version_list/create/approve/restore/compare`、`game_content_impact_analysis`
- 试玩：`game_content_playtest_session_list/create`、`game_content_playtest_observation_create/status`
- 对象用例与运行：`game_content_test_case_list/save`、`game_content_test_run_list/create`
- 验收与发布（W5b）：`game_content_acceptance_overview`、`game_content_acceptance_decision_create`、`game_content_acceptance_blocker_save`、`game_content_acceptance_waiver_create`、`game_release_ref_create`
- Agent 交接（W6）：`game_content_handoff_overview`、`game_content_handoff_create`、`game_content_handoff_cancel`、`game_content_delivery_create`、`game_content_delivery_verify`
- 复用能力：`workspace_item_list/save/delete`、`fs_open`（受控只读打开）

新增命令同步更新 Rust command、IPC wrapper、前端类型、注册入口、单测/集成测试、Agent 接入（如适用）、能力目录和本文档。

### 桌面资源引用诊断与重新定位（2026-12-06）

`game_asset_list({ projectId })` 最多读取当前项目的前 500 条登记，同时返回各项的 `pathStatus` 和可选的 `pathStatusMessage`。诊断覆盖可用文件（`available`）、缺失文件（`missing`）、不可访问或指向目录（`inaccessible`）、相对引用越出工程根（`outside_project`），以及缺少有效解析条件（`unresolved`）。用户在桌面登记的工程外绝对路径可以是可用文件。Agent 清单继续仅读取登记元数据。

`game_asset_relocate({ projectId, assetId, path, expectedUpdatedAt })` 接受新选文件的绝对路径，返回 `{ asset }`。服务端核对项目、归档状态与原记录的更新时间，在同一笔更新中保留资源 ID、名称、分类、备注和事项关联。原为相对引用且新文件位于项目内时继续以相对路径保存，随项目根目录移动仍可解析。记录被其他编辑更新时返回冲突，用户刷新后可以核对新路径再保存。路径变化沿用现有资源表和备份格式。Breaking Change: No。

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
| `game.handoff.get` | Read | 读取对象交接详情与固化上下文（W6） |
| `game.delivery.create` | Write | 追加 Agent 成果回执；强制 request_id，提交人由 Principal 注入（W6） |

读取使用 ProjectsRead / HandoffsRead，写入使用 ProjectsWrite / HandoffsWrite。写操作要求 request_id；更新有 revision 保护。文件导入仅对允许写操作开放。核验 operation 未注册，必须由独立人工路径完成。

### 游戏策划与质量操作（2026-12-07）

以下能力复用 `agent_access::domains::game`，CLI、MCP、REST 使用同一授权与领域核心。读取均要求 `projects.read` 与项目根授权，写入要求 `projects.write`、项目 active；身份、对象/用例归属及 revision 在同一事务内重新校验。Breaking Change: No。

| Operation | CLI 子命令 | MCP 工具 | REST（前缀 `/api/v1/projects/{id}/game`） |
|---|---|---|---|
| `game.content.object.list/get/save` | `content list/get/save` | `taskdock_game_list_content_objects` / `get_content_object` / `save_content_object`（均带 `taskdock_game_` 前缀） | GET `/content`、GET `/content/{objectId}`、POST `/content` |
| `game.design.version.list` | `design list` | `taskdock_game_list_design_versions` | GET `/design-versions?objectId=...` |
| `game.requirement.list/get/targets` | `requirement list/get/targets` | `taskdock_game_list_requirements` / `get_requirement` / `list_requirement_targets`（均带同上前缀） | GET `/requirements`、`/requirements/{requirementId}`、`/requirement-targets?kind=...` |
| `game.lifecycle.get/history` | `lifecycle get/history` | `taskdock_game_get_lifecycle` / `get_lifecycle_history`（均带同上前缀） | GET `/lifecycle`、`/lifecycle/history?beforeRevision=...` |
| `game.test_case.list/save` | `test-case list/save` | `taskdock_game_list_test_cases` / `taskdock_game_save_test_case` | GET/POST `/test-cases` |
| `game.test_run.list` | `test-run list` | `taskdock_game_list_test_runs` | GET `/test-runs?objectId=...` |
| `game.test_fact.list` | `test-fact list` | `taskdock_game_list_test_facts` | GET `/test-facts` |
| `game.test_execution.request/list` | `test-execution request/list` | `taskdock_game_request_test_execution` / `taskdock_game_list_test_executions` | POST/GET `/test-executions` |
| `game.acceptance.list` | `acceptance list` | `taskdock_game_list_acceptance` | GET `/acceptance?objectId=...` |
| `game.release_scope.list/get` | `release-scope list/get` | `taskdock_game_list_release_scopes` / `taskdock_game_get_release_scope` | GET `/release-scopes`、`/release-scopes/{scopeId}?revision=...` |

对象/用例保存的输入为既有 camelCase 字段；项目只能由入口参数提供。新建省略资源 ID 与 `expectedRevision`，修订同时提供两者；对象保存只开放基础信息、设计字段与参数表，保留既有生命周期/设计/实现/验证状态。测试请求输入仅为 `objectId`、`caseId`、`expectedCaseRevision`、`buildId`、`expectedSha256`；业务 `requestId` 与请求人由入口注入。

CLI 示例：`taskdock --json game test-case save --project-id P --request-id stable-key --payload-file case.json`，`case.json` 内容为 `{"objectId":"O","title":"冲刺距离","steps":"触发冲刺","expected":"前进五米"}`。读取对象用例/运行/验收使用 `--object-id O`；发布范围详情使用 `--scope-id S [--revision N]`。

MCP 写入参数统一为 `{"project_id":"P","requestId":"stable-key","input":{...}}`，读取过滤字段使用 `object_id`、`scope_id`、`design_version_id`、`build_id` 等 snake_case。真实 stdio 入口仍为 `task-dock.exe --mcp-server`，通过隔离数据目录的 `mcp-transport.json` 连接已启用的本机 bridge；Agent token 使用 `TASKDOCK_MCP_TOKEN`。

REST 写入必须有 Bearer token 和 `Idempotency-Key`；请求体直接为 input。服务端沿用外层已取得的幂等键与守卫，不在领域服务重新 claim；业务写入、资源指针、操作终态同事务，提交后响应丢失只能恢复读取。CLI/MCP/HTTP 重放仍检查当前授权，撤销、归档或能力收回不能靠旧缓存继续访问。

文件入口仅开放 `game.content.object.save`、`game.test_case.save`、`game.test_execution.request` 这三类新写操作，使用 `taskdock.import/1` 信封。保存类修订把 revision 放在信封 `base_revision`，payload 不得再提供 `expectedRevision`；新建省略 ID 与 `base_revision`。执行请求以 payload `expectedCaseRevision` 固定用例版本，省略 `base_revision`。目录必须显式绑定同一项目与 `projects.write`；执行请求还必须绑定已注册 Agent，以便执行前重新核验发起人的真实权限。文件执行权沿用导入租约，不嵌套 REST/CLI 请求缓存；payload 声明的 Agent ID 不是身份凭据。

普通 Agent 不能提交运行结果、自动化回执、`source`、执行人或 `automationKind`，也没有批准、豁免或独立核验 operation。测试请求只排队，需本机人工授权的用例与桌面触发固定受控执行代码；读取请求不等于已执行。测试运行证据与执行回执向 Agent 隐去本机绝对文件路径。对象运行/事实列表默认 50、上限 200；执行请求列表最多 200，发布范围列表最多 100 个最新快照，历史通过 scope ID 与 revision 显式读取。

新增回归源码：`agent_access/tests_domain/game_quality.rs`（MCP 调用、真实 HTTP、CLI 映射、文件扫描与拒绝路径）、`tests/game_agent_quality.rs`（真实 CLI/MCP stdio 子进程）。本节记录接口实现；测试结果以本轮实际执行输出为准。

### 构建产物证据复核

桌面 `game_test_artifact_recheck({projectId,runId})` 对可写游戏项目中已有通过回执的受控运行启动本机复核。返回 `artifactCheck`，含五态 `status`、实际检查 `checkedAt`、来源 `source`、`originalSha256`、可用时的 `currentSha256`、原始 `artifactPath`、`executorId` 和可用的独立观察 `id`。桌面测试事实及对象运行列表可附同一结构。原运行结果与首次回执字段保留；无法读取或尚未复核时没有当前摘要。已有输入保持兼容，Agent 无新增复核 operation，其序列化投影继续过滤本机路径。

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

## 8. v2.1 外部工具与 Agent 交接（W6 部分已实现）

- 工程实现引用（22）：typed locator + `list/link/unlink/resolve/open/refresh` 目标操作；`open` 只返回启动结果，不等于实现或构建成功。错误沿用现有协议（NOT_FOUND/FORBIDDEN/PROJECT_ARCHIVED/REVISION_CONFLICT/PATH_OUTSIDE_SCOPE/TARGET_MISSING/PROVIDER_UNAVAILABLE）。
- Agent 交接（26）：`HandoffContext` 只含任务相关字段与一跳关系，附批准设计版本、授权工程引用、禁止操作、上下文预算；`DeliveryReport` 区分 reported 与 observed/verified，最终批准由人或既有审批策略形成。**v115 已注册** `game.handoff.get`（HandoffsRead）与 `game.delivery.create`（HandoffsWrite）；MCP `taskdock_game_get_handoff` / `taskdock_game_create_delivery`，CLI `taskdock game handoff get` / `taskdock game delivery create`。Agent 不能自核验，真实 `observed` 与引擎/CI 执行未开放。
- 其余 22/26 新操作在注册、授权与测试前不得暴露；W7 才评估真实执行器回执。
