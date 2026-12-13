# 交接协议（Handoff）

## 1. 数据结构

```json
{
  "id": "uuid",
  "project_id": "",
  "project_kind": "none|project",
  "task_id": null,
  "from_agent_id": "agent-a",
  "to_agent_id": "agent-b",
  "status": "pending|accepted|rejected|completed|cancelled",
  "summary": "工作总结",
  "completed_items": [],
  "pending_items": [],
  "decisions": [{"title":"…","decision_id":"…"}],
  "files_changed": ["src/…"],
  "risks": [],
  "next_steps": [],
  "revision": 1,
  "created_at": "ISO-8601",
  "updated_at": "ISO-8601"
}
```

字段约束：
- `summary` ≤ 2000 字符；各数组 ≤ 50 项，单项 ≤ 500 字符；`files_changed` 只存相对路径。
- 发起方由服务端身份决定，接收方必须是未撤销的注册 Agent。历史 `project_kind=planning|workspace` 仍可读。解析归属时项目根优先于同名计划。
- 通用创建允许多条待领取记录。开发任务的桌面指派额外校验活动交接和操作标识，详见第 8 节。

## 2. 状态机

```
pending ──accept──▶ accepted ──complete──▶ completed
   │                    │
   ├──reject──▶ rejected└──cancel──▶ cancelled
   └──cancel───────────────────────▶ cancelled
```

- 领取、拒绝和完成由目标 Agent 或本机协调者操作，取消由发起方或本机协调者操作。
- 完成交接只改变交接状态，不要求额外的报告 ID，不完成业务任务或签署人工验收。
- 任何状态变更写 `agent_resource_revisions`（kind=handoff）+ 审计；`revision` +1。
- 终态（completed/rejected/cancelled）不可再改状态。开发任务交接进入终态后不能再追加报告。

## 3. 工作报告

```json
{
  "id": "uuid",
  "handoff_id": "…",
  "project_id": "…",
  "task_id": "…",
  "agent_id": "agent-b",
  "result": "completed|partial|blocked|failed",
  "summary": "…",
  "completed_items": [], "pending_items": [],
  "files_changed": [], "evidence": [], "risks": [],
  "created_at": "ISO-8601"
}
```

- `evidence` 只放可复核信息（命令、退出码、路径、截图文件名），不放原始日志正文。
- 报告不可修改（追加式），需要更正时提交新报告并在 summary 说明。

## 4. 方法映射

| 职责 | 实现 |
|---|---|
| 创建交接与校验接收方 | `handoff::create_handoff_guarded` |
| 列表与详情 | `handoff::list_handoffs`、`handoff::get_handoff` |
| 领取、拒绝、完成和取消 | `handoff::transition_guarded` |
| 提交工作报告 | `handoff::create_report_guarded` |
| 交接流转审计 | `store::write_activity` |

## 5. 多 Agent 冲突控制

- 创建时没有旧交接版本。领取、拒绝、取消、完成必须传 `base_revision`，版本不一致返回 `CONFLICT`。
- 一条交接同一时刻只属于一个 `to_agent`；转交需先 `cancel` 再新建（保留历史）。
- 两个 Agent 同时 `accept`：后到者收到 409（首个成功者推进 revision）。
- 交接与任务的关系是弱引用：任务被删除不删除交接（`task_id` 保留用于追溯）。

## 6. 操作者身份约束（v81 修订）

状态机之外新增**操作者**约束，统一在 `handoff::authorize_handoff_transition()` 生效
（`transition()` 在写库前调用，`accept/reject/complete` 共用）：

| 迁移 | 允许的操作者 |
|---|---|
| pending → accepted | 目标 Agent，或本机协调者（`LocalHuman`） |
| pending → rejected | 目标 Agent，或本机协调者 |
| accepted → completed | 目标 Agent，或本机协调者 |
| → cancelled | 创建方，或本机协调者 |
| 其他 | 一律拒绝（`FORBIDDEN`） |

范围约束：
- 读/写交接按**项目范围**判定（`HandoffsRead/Write` + `resource_id=project_id`）；
  项目为空的交接只对全局授权可见。
- 工作报告必须挂到**可访问**的交接上；报告项目与交接项目不一致时拒绝；
- 报告不写空项目绕过范围限制。

## 7. 按授权范围发现交接（2026-11-21）

CLI `agent handoff list`、MCP `taskdock_list_handoffs` 与 REST
`GET /api/v1/agents/handoffs` 共用 `handoff::list_handoffs`：

- 省略项目筛选时，项目级 `handoffs.read` 返回全部已授权项目的交接；不再要求全局授权。
- 项目范围、状态筛选都在 SQL 分页前应用，`total` 只统计可见记录。
- 显式指定未授权项目（包括空项目）仍返回 `FORBIDDEN`；无项目交接仅全局授权或本机身份可读。
- 每次请求重新读取授权，禁用或撤销立即生效；`projects.read`、`handoffs.write` 不替代读取权限。
- 文件导入身份必须显式持有 `handoffs.read`，且不能超出导入授权项目；绑定 Agent 时复核其有效权限。

兼容性：Breaking Change: No（已授权客户端的请求参数与响应结构不变；项目级发现由拒绝变为受限列表）。
文件导入列表原先跳过鉴权的行为被修复；缺少读取授权的调用现在被拒绝。
无数据库迁移，不改变交接状态迁移和写入权限。

## 8. 开发项目的任务级领取与接续（2026-12-12）

仅在交接同时绑定开发项目和任务时应用以下规则。底层沿用 `agent_handoffs`、`agent_work_reports`、资源版本和活动日志。无数据库迁移。

- 项目必须可写，任务必须真实归属该项目。仅有归档来源计划时只读。已完成或已取消的任务不能派发和领取，已有交接仍可收尾。
- 目标注册行须有效，具备 `project_rw`、该项目的授权及 `handoffs.read`、`handoffs.write`。写事务中重新检查注册行、身份、项目和授权。同名 Agent 不能替代原登记身份。
- 同一项目下的同一任务至多允许一条交接新进入 `accepted`。在同一 IMMEDIATE 事务检查其他交接是否已被领取，再按交接版本更新并记审计。历史记录不自动合并。转交时先结束或取消旧交接，再创建新交接。
- 报告须追加到已领取交接，作者为目标身份或本机协调者。未声明任务时按交接补齐，声明不一致则拒绝。受阻或失败后可以在同一交接追加新进展，原报告保留。业务 Task 状态、真实 Agent 轮次、交接状态、工作报告和人工验收结论独立。
- 目标撤权、任务删除或最后一个项目归属解除时，原发起人或本机协调者仍可在可写项目按原交接 ID 和当前版本取消。桌面「Agent 共享 → 交接」支持按 ID 查找并二次确认取消。
- 桌面 `development_lifecycle_write_task_execution` 用任务修订和操作 ID 防止过期提交或重试重复落库，指派时只允许没有活动交接的任务。外部 Agent 仍用原有 MCP、CLI 或 REST 服务，通用创建允许先有多份待领取交接，不提供桌面操作 ID 的重放语义。

Breaking Change: Yes（限已有开发任务交接的写入条件）。需要先授予目标读写权限和项目权限，先领取再提交报告，已终结的交接需另建。请求字段及已有存储格式不变。新增桌面命令和取消操作为兼容扩展。
