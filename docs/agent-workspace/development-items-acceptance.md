# 开发事项 Agent 接入验收（2026-11-28）

## 1. 结论

**CONDITIONAL PASS**：开发事项的列表、详情、创建、更新已在 CLI / MCP / REST 与桌面端共用同一
`workspace_items` 业务核心；跨入口一致性、revision 冲突、幂等、权限、项目隔离、字段校验与
其他四类工作空间兼容性均已用真实 SQLite 测试通过。条件项为：本轮结束前的全量复跑被其他任务
正在编辑的未提交模块阻塞。公共 CLI 删除的独立验收见第 10 节。

## 2. 实际实现

| 能力 | CLI | MCP | REST |
|---|---|---|---|
| 列表 | `development item list` | `taskdock_development_list_items` | `GET .../development/items` |
| 详情 | `development item get` | `taskdock_development_get_item` | `GET .../development/items/{itemId}` |
| 创建 | `development item save` | `taskdock_development_save_item` | `POST .../development/items` |
| 更新 | `development item save` | `taskdock_development_save_item` | `PUT .../development/items/{itemId}` |
| 删除 | 通过公共 `project item delete`，见第 10 节 | 未开放 | 未开放 |

列表支持 `parent_id`、`stage`、`status`、`limit`、`offset`。创建省略 `id/expected_revision`；
更新必须提供 `expected_revision`。保存返回 `{item,id,projectId,revision}`。

## 3. 修改文件

- `src-tauri/src/commands/project_workspace.rs`：共享事项核心、分页/筛选、revision、带版本保存。
- `src-tauri/src/agent_access/domains/development.rs`：事项领域服务、三态字段、幂等与恢复。
- `src-tauri/src/agent_access/domains/policy.rs`：重放时事项真实归属校验。
- `src-tauri/src/agent_access/domain_cli.rs` / `cli.rs`：CLI 命令、参数、写分类与资源 ID。
- `src-tauri/src/agent_access/domain_mcp.rs` / `mcp/tools.rs`：MCP 工具、Schema、资源目标。
- `src-tauri/src/agent_access/domain_rest.rs` / `rest.rs` / `operations.rs`：REST 路由、幂等、OpenAPI。
- `src-tauri/src/agent_access/tests_domain.rs`：7 个跨入口/HTTP/兼容性测试。
- `src/lib/contracts/models.ts` / `src/lib/bridge.ts` / `src/workspace/useWorkspaceProjectContext.ts`：
  `WorkspaceItem.revision` 与 `expectedRevision` 透传。
- `docs/agent-workspace/architecture.md`、`data-model.md`、`feature-matrix.md`、
  `cli-specification.md`、`mcp-specification.md`、`rest-api-specification.md`、`test-plan.md`。

## 4. 架构与安全

- 桌面 IPC 与 Agent 三入口只调用 `workspace_item_save_in_conn` / `workspace_item_get_in_conn` /
  `workspace_item_list_page_in_conn`，入口层不写事项 SQL。
- 事务内完成项目授权、类型/状态门禁、字段校验、父级同项目与防环、业务写入和 revision 推进。
- revision 复用 `agent_resource_revisions` 的 `development.item` 命名空间，无新表、无迁移。
- 写入要求 `projects.write`、项目 `active`、`kind=development`；归档只读。
- REST 使用 `RequestCacheGuard` + `OperationGuard`，MCP/CLI 进入既有幂等与 Operation 管线。
- 跨项目事项、跨项目父级统一「资源不可访问」；重放按当前授权重新检查。
- 本节首次验收时 Agent 删除尚未开放。第 10 节补记公共 CLI 的级联确认与审计；Development 专用别名不提供删除。

## 5. 实际检查

| 命令 | 结果 | 证据 |
|---|---|---|
| `npm run cargo -- check` | 通过（改动完成时） | `tmp/cargo-check-agent-items.log` |
| `npm run cargo -- test agent_access::tests_domain::development_item --lib` | 5 passed | `tmp/test-development-items.log` |
| `npm run cargo -- test agent_access::tests_domain::other_workspace_kinds_still_share_item_core --lib` | 1 passed | 终端输出 |
| `npm run cargo -- test agent_access::tests_domain::development_items_route_through_real_rest --lib` | 1 passed | `tmp/test-development-items-http.log` |
| `npm run cargo -- test commands::project_workspace --lib` | 13 passed（改动完成时） | `tmp/test-project-workspace.log` |
| `npm run cargo -- test agent_access:: --lib` | 385 passed / 1 failed | `tmp/test-agent-access-all.log` |
| `npx tsc --noEmit` | 通过 | `tmp/typecheck-agent-items.log` |
| `npx vitest run src/workspace` | 9 files / 101 tests passed | 终端输出 |
| `npm run docs:check` | OK（历史归档链接 warning 不阻断） | 终端输出 |

`agent_access::` 唯一失败为 `cli_help_matches_command_registry`，缺失 `taskdock comic prompt /
skill / generation` 帮助文本。该不一致在 `HEAD` 已存在，属于其他模块遗留，本轮未改动漫剧命令。

## 6. 最终复跑阻塞

本轮结束前复跑 `cargo check` / `project_workspace` 时，其他任务正在编辑的未跟踪文件
`src-tauri/src/commands/novel_delete_impact.rs` 及 `src/shelf/url_image.rs` 出现编译错误
（`Copy` derive、`with_read` 可变连接、未闭合括号）。这些文件不属于本任务，未修改、未回退、
未提交。因此最终全量结果以改动完成时已通过的命令为准，最后时刻的复跑记为 `ENVIRONMENT BLOCKED`。

## 7. 续修（同日）

- `workspace_item_save_impl` 收口为 `#[cfg(test)]` 测试夹具；生产代码与 IPC 只能走
  `workspace_item_save_checked_impl`，避免新增无版本写入路径。
- OpenAPI 的 `POST` / `PUT .../development/items` 增加字段级 requestBody schema：
  标题 240 字符、阶段 64 字符、状态枚举、排序范围、metadata 上限、显式 null 语义，
  更新要求 `id` 与 `expected_revision`。
- 架构文档补充 Agent 删除开放前的预览、确认、事务、审计与验收准入条件，删除仍保持关闭。

## 8. 兼容性

无新表、无迁移、无新依赖。既有桌面 IPC 仍可调用旧签名；新增可选 `expected_revision`。
旧客户端不传版本仍能写入但会推进版本，Agent 能检测 UI 修改。其他四类工作空间继续共用事项核心。

## 9. 隔离验证（续修）

共享工作区被其他任务的未提交文件持续打断后，按 Worktree 规范在
`D:\Develop\task_dock-worktrees\agent-items-fix` 基于 `bd114c9` 建立隔离工作区，
应用续修补丁并使用独立 `target-agent-items-fix` 验证：

| 命令 | 结果 |
|---|---|
| `cargo check` | 通过，`Finished dev profile ... in 10m 46s` |
| `cargo test agent_access::tests_domain::development_item --lib` | 6 passed / 0 failed |
| `cargo test commands::project_workspace --lib` | 13 passed / 0 failed |
| `cargo test agent_access::tests_domain::other_workspace_kinds_still_share_item_core --lib` | 1 passed / 0 failed |

证据：`tmp/cargo-check-agent-items-isolated.log`、`tmp/test-agent-items-isolated.log`、
`tmp/test-project-workspace-isolated.log`。验证后 Worktree 与 5.63 GB 独立 target 已按工具清理。
续修提交：`d61ead9 fix(agent): 收紧开发事项生产写入入口并补 OpenAPI 请求体`。

## 10. 共用事项 CLI 与小说写作事项（2026-12-04）

原 `development item` 三命令仍限定开发项目；它们不能作为小说“写作事项”的接入证明。新增公共 `project item list|get|save --project-id ID`，支持五类已登记项目，继续使用 `projects.read/write`、scope、项目根授权、归档写禁用和真实资源归属检查。该组属于公共项目服务，不加入小说领域的 119 项计数；MCP/REST/文件入口范围不变。

保存参数沿用 `SaveItemInput` 的 snake_case 字段：创建省略 `id/expected_revision`，更新必须携带两者；省略字段保留原值，`stage/metadata_json/parent_id` 的显式 null 分别清空阶段、重置元数据、解除父级。列表支持父级、阶段、状态与公共分页参数。内联载荷或 UTF-8 `--payload-file` 二选一，上限 96 KiB。

共享实现现在位于 `agent_access/service/workspace_items.rs`；Development 的 CLI/MCP/REST 保留薄包装与原类型门禁。公共与领域命令复用既有幂等执行核心，不新增身份、缓存表或版本系统；`development.item` 是既有事项版本/Operation 资源命名空间，公共命令仍复用以保持原生版本兼容，动作名为 `workspace.item.save`。等号形式的 CLI 参数也参与提交前的项目根绑定。

界面通过既有 Operation 同步器定向刷新事项和任务关联；隐藏期间暂停，恢复补读。项目切换和每条读取通道的代次校验防止旧响应覆盖新列表。

`taskdock project item delete-impact --project-id ID --item-id ID` 返回 `projectId`、`target`（含 `id` 和 `revision`）、`impact.descendantsDeleted`、`impact.gameLinksDeleted` 及 `previewHash`。`taskdock project item delete --project-id ID --payload JSON` 接收 `id`、`expectedRevision`、`previewHash` 和 `confirm: true`。存在子事项时，还须明确传入 `cascadeChildren: true`。根事项、任一子项或受影响的游戏对象关联变更后需重新预览。删除只解除与被删事项的游戏对象关联，游戏对象、章节、人物和项目任务关联保留。

删除和全部被删事项的版本、CLI `workspace.item.delete` Operation 及响应缓存同事务提交。注册 Agent 重放时仍检查当前项目授权。通用桌面事项页使用独立 `workspace_item_delete_checked` IPC 读取影响、显示子事项数量并确认同一次预览，旧 IPC 和 Development 专用入口维持原契约。

验证证据与未覆盖边界统一见[小说接入开发记录](../development/novel-story-planning-cli.md)。Breaking Change: No；无新表、迁移、依赖或新的 MCP/REST 承诺。
