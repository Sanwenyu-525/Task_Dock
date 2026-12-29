# CLI 规范（`taskdock`）

## 1. 分发与安装

- 独立 console 可执行文件 `taskdock.exe`（Cargo bin 目标，链接同一 `task_dock_lib`）。
- 直接打开同一个 SQLite 文件（`%APPDATA%\com.taskdock.desktop\task-dock.db`，可用
  `TASK_DOCK_DATA_DIR` 覆盖），调用**统一服务层**，不复制业务逻辑。
- 不依赖 TaskDock UI 是否打开；UI 打开时并发写入由 WAL + `busy_timeout=5s` 处理。
- PATH：把 `taskdock.exe` 所在目录加入用户 PATH；UI「Agent 接入」页显示实际路径并给出复制命令。
- 版本检查：`taskdock info` 输出版本、协议版本、schema 版本、数据库路径、工作空间路径。

## 2. 身份与权限

| 情形 | 身份 | 权限 |
|---|---|---|
| 无 `TASKDOCK_AGENT_TOKEN` | `local`（本机用户） | 读 + 写（等价 UI），全量审计，`actor_kind=local` |
| 有 token | `agent`（`mcp_agents` 行） | 按能力授权；无能力即拒绝 |
| `TASKDOCK_CLI_READONLY=1` | 任意 | 强制只读（写命令返回 `FORBIDDEN`） |

Token 从环境变量读取（不落 argv，避免进程列表泄露）；`--token-stdin` 可选。

## 3. 命令

```
taskdock status                     # 接口/工作空间/数据库/版本总览
taskdock info                       # 版本、路径、协议、schema

taskdock project list [--json] [--limit N] [--offset N] [--fields a,b]
taskdock project get <project_id> [--json]
taskdock project current [--json]
```

`project current` 在本机人类身份下优先返回工作台当前活跃项目（`workspace_active_project`）；
活跃项目已删除或归档时回退到原有「最近更新的规划项目」选择逻辑。注册 Agent 不读取用户活跃项目。

```text
taskdock task list [--status pending|completed|all] [--view today|week|overdue|all]
                   [--category X] [--tag Y] [--priority 0-3] [--search Q]
                   [--limit N] [--offset N] [--fields a,b] [--json]
taskdock task get <task_id> [--json]
taskdock task create --title <t> [--description D] [--priority N] [--category C]
                     [--tags a,b] [--due <ISO>] [--json]
taskdock task update <task_id> --base-revision N [--title T] [--description D] [--priority N]
                     [--status pending|completed] [--due <ISO>|null] [--json]
taskdock task complete <task_id> [--base-revision N] [--json]
taskdock task search <keyword> [--limit N] [--json]

taskdock plan list [--project <id>] [--json]
taskdock plan current [--json]
taskdock plan get <project_id> [--json]

taskdock knowledge search <query> [--kb <id[,id]>] [--limit N] [--offset N] [--json]
taskdock knowledge get <document_id> [--json]
taskdock knowledge create --title T --content-file <path> [--kb <id>] [--json]
taskdock knowledge update <document_id> --base-revision N [--title T] [--content-file <path>] [--json]

taskdock decision list [--project <id>] [--status accepted] [--json]
taskdock decision get <decision_id> [--json]
taskdock decision create --title T --decision-file <path> [--context-file <path>]
                         [--project <id>] [--tags a,b] [--status proposed|accepted] [--json]

taskdock context get [--project <id>] [--task <id>] [--query Q] [--budget N]
                     [--format markdown|json] [--json]
taskdock context get --project <id>
taskdock context search <query> [--budget N] [--json]
taskdock context export --format markdown|json [--out <path>]

taskdock agent registry [--json]       # 已注册 Agent 列表（别名：agent list）
taskdock agent activity [--agent <id>] [--interface cli|mcp|rest|file] [--limit N] [--json]
taskdock agent handoff list [--status pending|accepted|completed] [--project <id>] [--json]
taskdock agent handoff get <handoff_id> [--json]
taskdock agent handoff create --to <agent_id> --summary S [--task-id <id>] [--project <id>]
                              [--completed-file f] [--pending-file f] [--next-file f] [--json]
taskdock agent handoff accept <handoff_id> --base-revision N [--json]
taskdock agent handoff reject <handoff_id> --base-revision N --reason <文本> [--json]
taskdock agent handoff complete <handoff_id> --base-revision N [--json]
taskdock agent report create --summary S --result completed|partial|blocked|failed
                              --handoff <id> [--task-id <id>] [--json]
taskdock agent report list [--agent <id>] [--handoff <id>] [--json]

taskdock search <keyword> [--kind task|knowledge|decision|project] [--limit N] [--json]

taskdock sync status [--json]
taskdock sync init [--path <绝对目录>] [--name <名称>] [--json]
taskdock sync export [--json]         # 立即导出脏资源（别名：sync push）
taskdock sync scan [--json]           # 扫描可导入目录并导入（别名：sync pull）
taskdock sync conflicts [--json]
taskdock sync resolve <conflict_id> --resolution db|file|dismiss [--json]
```

> v81 对齐说明：旧文档里的 `sync pull` / `sync push` / `agent list` / `--action keep-db|keep-file`
> 与实现漂移，现已统一到上表的真实命令；旧写法保留**兼容别名**（`pull`→`scan`、`push`→`export`、
> `list`→`registry`、`--action keep-db|keep-file|dismiss`→`--resolution db|file|dismiss`）。
> 冲突解决方式与 UI / REST 完全一致：`db` / `file` / `dismiss`。

针对开发项目的任务交接，先用 `agent handoff get` 确认目标和当前版本，领取后再用原交接 ID 追加工作报告。权限要求、任务互斥和兼容变化见[交接协议](handoff-protocol.md)第 8 节。

## 3.1 命令注册表与文档契约（v81）

- `taskdock task list --project <id> --limit 20 --offset 0 --json` 查询项目内可读任务。
- `taskdock task create --title "…" --project <id> --json` 在同一事务创建任务并关联项目。
- `taskdock task link <task_id> --project <id>` 与 `taskdock task unlink <task_id> --project <id>`
  修改关系，解绑保留任务。项目参数接受项目根 ID 或暂可解析到项目根的计划 ID。
- Breaking Change: Yes（同步命令授权收紧）。`sync init`、`sync export/push` 仅供本机用户，
  带 Agent 凭据的 `sync status`、`sync conflicts` 需要全局 `projects.read`。

- `agent_access::cli::COMMANDS` 是命令真源（命令组、子命令、说明）；
- `describe_cli_commands()` 输出人类可读清单（诊断/帮助用）；
- `check_cli_documentation_contract(USAGE)` 校验帮助文本覆盖注册表，缺命令即失败（有单测锁定）；
- `validate_cli_arguments()` 在解析后检查残留 `--xxx`：未知参数 → `USAGE`（退出码 2），
  不再静默忽略拼错的参数。

## 4. 输出协议

`--json`（或 `TASKDOCK_CLI_JSON=1`）时 stdout **只有**一个 JSON 对象：

```json
{
  "success": true,
  "data": {},
  "error": null,
  "meta": {
    "request_id": "cli-<uuid>",
    "timestamp": "2026-11-18T09:00:00+00:00",
    "schema_version": "1.0",
    "interface": "cli",
    "actor": "local",
    "agent_id": null,
    "pagination": {"limit": 20, "offset": 0, "total": 42, "has_more": true}
  }
}
```

失败：

```json
{
  "success": false,
  "data": null,
  "error": {
    "code": "NOT_FOUND",
    "message": "任务不存在",
    "details": {"resource_kind": "task", "resource_id": "…"},
    "retryable": false
  },
  "meta": { "…": "…" }
}
```

- stdout 只输出结果；诊断、进度、警告一律 stderr。
- 分页：`meta.pagination`；`limit` 默认 50，上限 200；`offset` 为从 0 开始的偏移。
  例外：`novel chapter list` 用于一次读取完整卷章目录，省略 `--limit` 时默认 200；显式传入仍按通用默认与上限分页。
- 字段筛选：`--fields title,status,due_at`（逗号分隔，未知字段报 `VALIDATION`）。
- 非 `--json`：人类可读表格/段落；空结果输出 `（无结果）`。
- Agent 可用 `taskdock context get --task-id <id> --format compact_json --budget 1500 --json`。
  这会保留 JSON 信封和结构化上下文，省略 Markdown 并使用单行 JSON。只阅读文本时可使用
  `--format markdown` 并省略 `--json`。

## 5. 退出码

| 码 | 含义 | 典型错误码 |
|---|---|---|
| 0 | 成功 | — |
| 2 | 用法错误 | `USAGE` |
| 3 | 资源不存在 | `NOT_FOUND` |
| 4 | 校验失败 | `VALIDATION` / `SCHEMA_MISMATCH` |
| 5 | 版本冲突 | `CONFLICT` |
| 6 | 未认证/无权限 | `UNAUTHORIZED` / `FORBIDDEN` |
| 7 | 服务不可用（数据库占用/未初始化） | `UNAVAILABLE` |
| 8 | 内部错误 | `INTERNAL` |

## 6. 错误与并发

- 任务更新传 `--base-revision`，领域更新按对应命令提供当前版本。
- `task get` / `task list` 的 JSON 均返回 `revision`（与 REST/MCP 同一有效版本口径：
  `agent_resource_revisions` 计数器 + 业务 `updated_at`），可直接作为下一次写的 `--base-revision`。
- 冲突时 stderr 打印当前 revision 与更新时间，退出码 5；脚本可重新 `get` 后重试。
- 并发安全：CLI 每次调用独立开库，写事务短；同一秒内多次写入串行化，不缓存跨进程状态。

## 7. 与 UI 的一致性

Windows CLI 将操作状态写入数据库后通知同库桌面。可见窗口随即读取操作记录并展示反馈；
收到提交结果后，受影响的业务视图刷新。通知不可用时，可见窗口每 4 秒补读一次，恢复可见时也会补读。

工作台设置页在只读状态接收当前项目 `project.update` 的提交并重读项目资料。编辑期间保留草稿，
基础信息和目标资料均按打开时的项目根版本保存；CLI 并发更新后，旧版本写入返回冲突。
基础信息的桌面 IPC 新增可选 `expectedProjectRevision`，旧调用方可省略，CLI 参数与版本口径保持兼容。

`project get <项目 ID>` 的 `data.summary` 提供 `goal`、`description`、`targetDate` 和项目根 `revision`。使用
`project update <项目 ID> --base-revision N --goal "…" --target-date YYYY-MM-DD` 修改目标和日期。
省略字段保留原值，传入空字符串可清空目标或日期。未知参数及多余位置参数在写入前拒绝。Breaking Change: No。

## `taskdock project create`（2026-11-21）

```text
taskdock project create --name <名称> [--kind general] [--description ...] [--goal ...]
                        [--target-date YYYY-MM-DD] [--template ID]
                        [--root <绝对目录>]
                        [--dir-mode metadata_only|attach_existing|create_new]
                        [--request-id ID] [--json]
```

- 身份：本机人类（默认）或 `TASKDOCK_AGENT_TOKEN`；Agent 身份必须有 `projects.create`
  （全局能力）且 scope=`project_rw`，否则返回 `FORBIDDEN`；
- `--dir-mode` 缺省：给了 `--root` 按 `attach_existing`，否则 `metadata_only`；
  `create_new` 必须显式指定，父目录必须存在、目标必须不存在；
- 输出（`--json`）：`{ created, project{id,...}, activePlan{id,...}, workspace{...}, provisioningStatus }`；
- 幂等：`--request-id` 相同且参数相同返回原结果（`created=false`），参数不同返回 `CONFLICT`；
- 活跃项目：本机人类（无 token）创建成功后会把新项目设为 `workspace_active_project`，与工作台
  「创建后自动选中」一致；已注册 Agent 的创建不改变用户当前活跃项目；
- Agent 创建成功后自动获得**该项目根**的授权，不扩大为全局。

## 专业工作空间

专业领域写入中使用 `--payload JSON` 的命令，也接受 `--payload-file PATH`，二者互斥。文件必须是 UTF-8 JSON 普通文件，内容仍按操作注册的 `maxPayloadBytes` 限制读取；未声明大小时，文件输入上限为 1 MiB。该选项用于 Windows 命令行无法容纳的合法载荷，授权、版本与 requestId 幂等语义不变；同一内容换文件名仍是同一请求，改变内容重用 requestId 返回冲突。Breaking Change: No。

`taskdock domain manifest --project-id ID --json` 可查询当前项目的领域能力。
游戏、通用、开发命令见[功能矩阵](feature-matrix.md)。读取列表用 `--limit` 和 `--offset`。
同时开放 REST 的写命令使用 [REST 请求体](rest-api-specification.md)约定的字段。CLI 专属命令的参数见下文。
注册 Agent 应为每次逻辑写入使用独立的 `--request-id`，遇到超时以原 ID 和原载荷重试。
注册 Agent 的领域写入取得幂等执行权后才记录操作。重放已提交结果或收到在途冲突时，操作历史保留原记录。

领域命令结构（与 `domain_cli.rs` 错误提示一致，五个组同一格式）：

```text
taskdock domain manifest|ops --project-id ID
taskdock novel <volume|chapter|character|worldview|ref> <action> --project-id ID
taskdock comic <episode|shot|media|character|scene> <action> --project-id ID
taskdock game <facts|asset|build|test|handoff|delivery|lifecycle|content|design> <action> --project-id ID
taskdock general <milestone|material|stats> <action> --project-id ID
taskdock development <summary|git-snapshot|task-evidence|build-trace|task-link|item> <action> --project-id ID
```

`--project-id` 接受项目根 ID 或可解析到项目根的计划 ID。参数缺失、命令拼错或残留未知
`--xxx` 都返回 `USAGE`（退出码 2），提示文本包含上述全部五组命令结构。

```powershell
taskdock game facts confirm --project-id <游戏项目ID> --request-id <请求ID> --payload '{"engine":"godot","engine_version":""}' --json

taskdock general milestone save --project-id <项目ID> --request-id <请求ID> --payload '{"title":"完成首轮评审"}' --json
taskdock game asset save --project-id <游戏项目ID> --request-id <请求ID> --payload '{"kind":"model","name":"角色","relative_path":"Assets/hero.glb"}' --json
taskdock general material save --project-id <通用项目ID> --request-id <请求ID> --payload '{"title":"参考资料","url":"https://example.com/docs"}' --json
taskdock general material get --project-id <通用项目ID> --material-id <资料ID> --json
taskdock development build-trace list --project-id <开发项目ID> --task-id <已关联任务ID> --limit 50 --offset 0 --json
```

`game facts confirm --project-id ID --request-id ID --payload JSON` 对应 `game.facts.confirm`，
要求 `projects.write`，载荷上限 16 KiB，严格使用 snake_case。`engine` 必填且只能为
`unity/unreal/godot/custom`，`engine_version` 省略或为空表示未知。首次确认省略 `id/expected_revision`；
已有事实先执行 `game facts get --project-id ID --json` 取得真实 ID 与 revision，再同时提供
`id/expected_revision` 更新。旧桌面事实的 `revision=0` 是有效版本，不能据此当作新建。
保存返回已登记事实摘要，服务端固定手动确认且证据为空；拒绝识别方式、证据、路径与命令字段，不执行扫描。

`game asset save` 与 `general material save` 创建省略载荷中的 `id`/`expected_revision`，
更新时提供两者；从资源列表或资料详情/列表取得 `revision`。载荷上限分别为 16 KiB、32 KiB。
游戏只登记项目相对引用，资料只新建无内嵌凭据的 HTTP(S) 链接；字段、缺省保留与目标安全规则
见 [REST 请求体](rest-api-specification.md)。构建追溯为已有任务构建关联的分页只读摘要，不产生构建或验收结论。

### 游戏研发生命周期

`taskdock project create --kind game --dir-mode metadata_only --name ...` 建立游戏项目。`project item` 管理事项，`game content` 管理策划对象，`game design` 管理设计版本，`game lifecycle` 管理项目阶段。生命周期与策划的新增操作通过 CLI 开放，并出现在 `domain manifest`。读取要求 `projects.read`，写入要求 `projects.write`，注册 Agent 均须取得项目授权。新增写命令使用 camelCase，证据登记载荷上限 96 KiB，内容保存及玩家需求创建/更新上限 1 MiB，其余上限 16 KiB。长文本使用 `--payload-file`。阶段评审与设计版本批准要求本机用户身份。

| 命令组 | 子命令 | 参数与结果 |
| --- | --- | --- |
| `game lifecycle` | `get` | 返回当前 `stage`、`iteration`、`revision`、`gate` 及最近记录 |
| `game lifecycle` | `history` | `--before-revision N` 为可选游标，按 `nextBeforeRevision` 向前翻页，每页最多 100 条活动 |
| `game lifecycle` | `record` | `expectedRevision`、`kind`、`title`、`details`、`source`，可选 `referenceId` 与含时区的 `occurredAt`。发布计划要求 `version`、`channel`、`rollbackPlan`、`artifactRef` 和 `artifactSha256`，发布回执要求 `artifactSha256` |
| `game lifecycle` | `review` | `expectedRevision`、`decision`（`approve` 或 `revise`）、`reason` |
| `game lifecycle` | `iterate` | `expectedRevision`、`targetStage`、`reason`，可按业务规则携带 `feedbackId` 和 `itemId` |
| `game content` | `list` / `get` | 列表可用 `--object-type`、`--keyword`、`--limit` 与 `--offset`。详情要求 `--object-id`，返回 `object` 与机制 `parameters` |
| `game content` | `save` | 必填 `objectType`、`name`，可选 `slug`、`summary`、`parentObjectId`、`sortOrder`、`fields`、`parameterRows`。更新携带 `id`、当前 `expectedRevision` 和完整对象编辑字段 |
| `game design` | `list` | `--object-id` 加分页参数，返回版本 ID、状态、设计快照及 `contentHash` |
| `game design` | `create` | `objectId`、当前对象 `expectedRevision`、可选 `summary`，保存当前对象的设计草案快照 |
| `game design` | `approve` | 已阅读版本的 `id` 和 `expectedContentHash`，指纹变更后需重新核对 |

新项目从 `concept` 开始，后续为 `pre_production`、`prototype`、`vertical_slice`、`production`、`alpha`、`beta`、`release`、`live_ops`、`retired`。阶段门禁要求以 `gate.requirements` 的当前响应为准。`brief` 对应立项材料，可选用 `referenceId` 引用本项目玩家需求；引用后的需求内容变化会使当前依据失效，未引用需求的既有材料保持兼容。`design` 可关联已批准的本项目设计版本。`build` 和 `test` 使用 `game build create` 与 `game test create` 返回的台账 ID，测试须与同一候选构建对应。构建和测试登记保留 `unverified` 来源信息，阶段批准会保留人工审核意见。

生命周期写命令返回更新后的阶段、门禁和最新记录。使用 `get` 读取近期记录，使用 `history` 翻查更早的活动与证据。

本机用户调用 `game lifecycle`、`game content`、`game design` 和 `game requirement` 的写命令时，24 小时内以原 `--request-id`、原项目和原载荷重试会返回成功时保存的结果。复用请求 ID 提交不同内容会返回冲突。本机用户和注册 Agent 的请求 ID 分别生效，回放时仍按当前项目状态检查访问权限。

`release` 先登记 `release_plan` 和同构建 `test`，在计划内填写外部 CI 或包库中的产物定位 `artifactRef` 与产物的 64 位十六进制 SHA-256 摘要。本机评审批准候选后仍处于 `release`。外部发布完成后登记 `release_receipt`，提供回执来源、获批构建 ID 和实际发布包的 `artifactSha256`。回执中的构建和产物摘要须与获批候选一致，再由本机评审确认进入运营。`feedback` 可用于运营回流，`iterate` 开启新一轮并重新满足对应门禁。`operations` 登记运营复盘与停运计划，批准后进入 `retired`，项目档案随后可由 `project update --status archived` 归档。平台发布与实际构建测试由外部工具完成，CLI 管理登记、证据关系和审批状态。

以下 PowerShell 示例从新项目读取 revision 并登记立项证据。

```powershell
$project = (taskdock --json project create --kind game --dir-mode metadata_only --name '新游戏' | ConvertFrom-Json).data.project.id
$state = (taskdock --json game lifecycle get --project-id $project | ConvertFrom-Json).data
$payloadPath = Join-Path $PWD 'game-brief.json'
@{ expectedRevision = $state.revision; kind = 'brief'; title = '立项材料'; details = '核心循环、MVP 范围、风险和负责人'; source = '立项评审' } |
  ConvertTo-Json -Compress | Set-Content -LiteralPath $payloadPath -Encoding utf8NoBOM
taskdock --json game lifecycle record --project-id $project --request-id ([guid]::NewGuid().ToString()) --payload-file $payloadPath
```

在 Windows 的 Visual Studio C++ 开发环境中，从仓库根目录运行 `cargo +stable-x86_64-pc-windows-msvc test --locked --manifest-path src-tauri/Cargo.toml --test game_lifecycle_cli -- --nocapture`。测试在 `tmp/acceptance/game-lifecycle-cli` 使用独立数据库和本轮凭据。

### 游戏玩家需求追溯

`game requirement` 通过 CLI 和 `domain manifest` 开放，读取要求 `projects.read`，写入要求 `projects.write`，注册 Agent 还须取得目标项目授权。所有命令使用 `--project-id ID`；写命令使用 `--payload` / `--payload-file`，载荷不接受 `projectId`。未传 `--request-id` 时 CLI 自动生成；需要超时重试时显式传入稳定 ID，以原项目、ID 和原载荷重试可回放成功结果。`create/update` 载荷上限 1 MiB，容纳最多 50 条多语言验收标准，长文本使用 `--payload-file`；`link/unlink` 上限 16 KiB。归档项目可读，不可新增、修改或增删关联。

| 子命令 | 参数与结果 |
|---|---|
| `list` | `--limit/--offset` 分页，默认 50 条、上限 200；返回需求列表和分页信息 |
| `get` | `--requirement-id ID`；返回 `requirement`、`readOnly` 和四类 `links` 的来源详情 |
| `targets` | `--kind design_version\|workspace_item\|test\|release_receipt`，分页默认 50 条、上限 200；返回同项目可选来源及真实状态 |
| `create` | 载荷为 `title`、`problem`、`goal`、`acceptanceCriteria`；返回新需求 |
| `update` | 完整需求字段，加 `id`、`expectedRevision`；过期 revision 返回冲突 |
| `link/unlink` | `id`、`kind`、`targetId`；返回需求，重复关联与解除不存在的关联不重复修改 |

来源关联必须显式选择，保存稳定 ID；不存在或失效的来源保留原 ID 与原因。`valid` 只表示引用完整性，不表示测试成功或需求完成。验收标准为 1–50 条可测文本，需求内容字段及数据库兼容规则见[游戏数据字典](../game-workspace/04-领域模型与数据字典.md#28-玩家需求与显式关联v139)。需求正文变化会使已引用它的 `brief` 内容指纹过期，关联增删不会。

Debug 桌面可用 `task-dock --cli <同样参数>` 调用与独立 `taskdock.exe` 完全相同的 CLI 入口，适用于单构建 Dev 的同版联调。

例如，先写入 UTF-8 JSON 文件，再创建需求并显式关联制作事项：

```powershell
taskdock --json game requirement create --project-id $project --request-id $createRequest --payload-file $requirementPayload
taskdock --json game requirement link --project-id $project --request-id $linkRequest --payload-file $linkPayload
taskdock --json game requirement get --project-id $project --requirement-id $requirementId
```

其中需求载荷为 `{"title":"闪避可预期","problem":"玩家难以判断无敌窗口","goal":"明确提示并稳定触发闪避反馈","acceptanceCriteria":["提示覆盖完整无敌窗口"]}`，关联载荷为 `{"id":"需求ID","kind":"workspace_item","targetId":"本项目制作事项ID"}`。这些操作只登记与关联研发事实，不执行引擎或自动完成验收。Breaking Change: No。

### 开发事项（2026-11-28）

```powershell
taskdock development item list --project-id <开发项目ID> --json
taskdock development item list --project-id <开发项目ID> --status doing --limit 20 --offset 0 --json
taskdock development item get --project-id <开发项目ID> --item-id <事项ID> --json
taskdock development item save --project-id <开发项目ID> --request-id <请求ID> --payload '{"title":"实现事项接入","stage":"进行中","status":"doing","sort_order":10}' --json
taskdock development item save --project-id <开发项目ID> --request-id <请求ID> --payload '{"id":"<事项ID>","title":"更新后的标题","stage":null,"expected_revision":2}' --json
```

`item list` 支持 `--parent-id`、`--stage`、`--status`、`--limit`、`--offset`；`item get`
返回单个事项；`item save` 对应 `development.item.save`，要求 `projects.write`、项目
`active` 且 `kind=development`，载荷上限 96 KiB。创建省略 `id`/`expected_revision`，更新
必须提供两者。`stage`、`metadata_json`、`parent_id` 缺省保留原值，显式 `null` 分别表示
清空阶段、重置元数据、解除父级；`title` 最多 240 字符，`stage` 最多 64 字符，
`metadata_json` 须为合法 JSON 且不超过 64 KiB，状态只允许
`todo/doing/blocked/done/archived`。写入进入既有幂等与 Operation 记录，返回
`{item,id,projectId,revision}`。`development item` 仍只提供列表、详情和保存。

### 共用事项（2026-12-05）

`project item list|get|save|delete-impact|delete` 可用于五类已登记的工作空间。删除先运行
`taskdock project item delete-impact --project-id ID --item-id ID --json`，再将该次预览的版本与指纹提交给
`taskdock project item delete --project-id ID --payload JSON --request-id ID --json`。
完整字段、确认、级联和兼容规则见[共用事项接入](development-items-acceptance.md#10-共用事项-cli-与小说写作事项2026-12-04)。

### 小说卷/章删除（2026-11-30，增量验收中）

`novel chapter delete-impact --chapter-id ID` / `novel volume delete-impact --volume-id ID` 先取一致快照预览；随后 `chapter delete` / `volume delete` 使用 `--payload`，提供 id、expectedRevision、previewHash、confirm=true，并保留项目 ID 与注册 Agent 的 requestId。预览后目标版本或卷内章节变化会拒绝删除，要求重新预览。

注册 Agent 的删除响应与业务同事务缓存，重放仍按当前授权检查；本机未注册身份不承诺跨进程幂等。能力矩阵、完整载荷语义和本批验证状态以[小说接入规范](../novel-workspace/10-Agent与外部接口接入规范.md)为准，不能将这些增量描述为全部小说业务已接通。

### 小说 TXT 版本导出（2026-12-06）

```powershell
taskdock novel export create --project-id <小说项目ID> --payload '{"confirm":true}' --request-id <本次导出请求ID> --json
taskdock novel export list --project-id <小说项目ID> --limit 50 --offset 0 --json
taskdock novel export get --project-id <小说项目ID> --export-id <导出记录ID> --json
```

范围固定为全书的已保存章节，按创建时的一致快照生成 UTF-8 TXT，并保留当时的章节标题、顺序与正文版本清单。输出固定到**当前数据库文件所在目录**的 `novel-exports` 子目录；不接收任意路径、范围或格式参数，项目不需要绑定外部目录。`create` 载荷只允许 `confirm:true`，上限 1 KiB；不修改当前正文或覆盖已有输出文件。

`novel.export.create` 要求 `projects.write`、项目授权和进行中项目；`TASKDOCK_CLI_READONLY=1` 禁止创建。`novel.export.list/get` 要求 `projects.read` 和项目授权，归档后仍可读取。三项操作仅开放 CLI，不自动开放 MCP、REST 或文件导入；`domain manifest/ops` 可发现。成功操作资源类型为 `novel.export`。

创建与详情返回 `{record,chapters}`，其中 `record.filePath` 为实际输出路径；列表返回 `{items,total,truncated}`，统一信封提供分页，均不返回章节正文。章节清单包含当时的标题、卷标题、顺序以及正文快照 `revisionId/revisionNo/contentSha256`。文件缺失时，历史记录保留并通过 `fileExists` 反映。

注册 Agent 与本机 CLI 使用原 `requestId` 重放时返回原导出记录，不创建第二份文件；撤权或归档后的写重放仍拒绝。文件写入、正文快照、导出历史和成功响应由同一业务事务协调，提交失败回收本次创建的文件。文件系统和 SQLite 不具备跨介质事务，进程强制终止时的边界以导出实现与测试文档为准。

Breaking Change: No（新增三个 CLI 操作和对应 IPC）。本批真实 CLI、桌面与文件失败场景的验证状态统一记录在[小说接入规范](../novel-workspace/10-Agent与外部接口接入规范.md)。

### 小说正文批注（CLI-only，增量）

`taskdock novel chapter annotations --project-id ID --chapter-id ID [--limit N --offset N] --json` 直接查询指定章节的已保存人工批注，使用既有项目读取权限，每页最多 50 条。质量状态、证据与写入/作者审阅边界的唯一详细契约见[正文批注 CLI 直读](../novel-workspace/10-Agent与外部接口接入规范.md#正文批注-cli-直读)。

### 小说创作规范（CLI-only）

`taskdock novel rules get --project-id ID --json`（`list` 同义）读取已保存的完整项目级规范，`data.effectiveMarkdown` 仅含启用规则。AI 进入项目写作、审校与批注修改前先读；作者明确授权且已有 `projects.write` 时，还可用 `taskdock novel rules save --project-id ID --payload-file PATH --request-id ID --json` 直接编辑，提交完整规则及当前版本和令牌；详细契约见[小说创作规范 CLI](../novel-workspace/10-Agent与外部接口接入规范.md#小说创作规范-cli)。
