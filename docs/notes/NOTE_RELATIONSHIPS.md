# 笔记关系与权限（Note Relationships）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（桌面）；移动端映射仍不完整｜
> 验证证据：`test_executed`（关联/来源/MCP 合约测试）；跨端真机未验证

## 1. 关系总表

| 关系 | 字段/机制 | 删除目标 | 是否级联 | 备注 |
|---|---|---|---|---|
| 任务 | `notes.task_id → tasks.id` | 任务删除 | `ON DELETE SET NULL` | 弱引用，笔记保留 |
| 工作现场 | `notes.workspace_id → workspace_snapshots.id` | 快照删除 | `ON DELETE SET NULL` | **不是项目 ID** |
| 来源捕获 | `notes.source_capture_id`（部分唯一） | 捕获删除 | 无外键，不级联 | 仅转笔记写入；历史指针 |
| 收藏/置顶 | `favorite/pinned` | — | — | 本地标志，参与筛选/排序 |
| 项目 | **无** | — | — | 本轮不新增 `project_id` |
| 标签/分类 | **无** | — | — | future |
| 笔记间链接 | **无** | — | — | future |
| 附件 | **无** | — | — | future |

## 2. 任务关联

- UI：编辑器属性区下拉；`loadLinkOptions` 一次 `listTasks({view:'all',status:'all',limit:200})`。
- 写入：`notes_set_task({id, taskId})`；空值断开关联。后端校验任务存在，不存在返回 NotFound。
- 删除任务：SQLite 外键 SET NULL；笔记正文保留；列表 `task_id=null`。
- 列表筛选：`notes_list` 支持 `taskId`，但当前 UI 没有「按任务筛选」入口；MCP/其他调用可用。
- 任务进度：MCP `add_task_progress` 以「任务关联笔记」形式记录，不新增任务进度表。

## 3. 工作现场关联

- `workspace_id` 指向 `workspace_snapshots`（一次现场快照），不是项目/工作空间实体。
- UI 下拉数据来自 `workspaceList(null)`；文案统一「工作现场」。
- 写入 `notes_set_workspace`；后端校验快照存在；删除 SET NULL。
- 需要项目关联时，不要复用 `workspace_id`；应先定义项目实体并单独迁移。

## 4. 来源捕获

- 只有 `notes_convert_capture` 写 `source_capture_id`；普通新建/编辑不写。
- 唯一索引保证同一捕获最多一条笔记；重复转换返回已有笔记 `duplicate=true`。
- 捕获删除后，笔记保留，`source_capture_id` 成为历史值；当前点击来源提示定位失败，无独立「来源已删除」文案。
- 来源展示是只读；不允许把笔记「反向覆盖」回捕获。
- 转笔记不改捕获 `status`、不删捕获、不迁附件；详见 [CAPTURE_CONVERSION](CAPTURE_CONVERSION.md)。

## 5. Agent / MCP

### 5.1 工具

| 工具 | 作用 | 权限 |
|---|---|---|
| `taskdock_list_notes` | 列表（标题/摘要，不含全文） | `notes.read` 全局 |
| `taskdock_get_note` | 单条全文 | `notes.read` 全局、该笔记精确授权，或本 Agent 创建 |
| `taskdock_search_notes` | 标题+正文搜索（摘要） | `notes.read` 全局 |
| `taskdock_create_note` | 创建（Markdown 原文） | `notes.write`；创建的笔记归属本 Agent |
| `taskdock_update_note` | 更新标题/正文 | `notes.write` + `expected_revision` |
| `taskdock_link_note_task` | 关联任务/记录进度 | `notes.write` + 任务 `tasks.read` |
| `taskdock_add_task_progress` | 以关联笔记记录任务进度 | 同上；不新建任务进度表 |

### 5.2 数据边界

- 用户既有笔记默认**不可读**：列表/搜索需要 `notes.read` 全局授权；单条读取可精确授权。
- Agent 通过 MCP 创建的笔记写入 `mcp_note_ownership`；只有创建它的 Agent 可自由读写，
  其他 Agent 仍需授权。
- 更新必须带 `expected_revision`；不匹配返回冲突，不静默覆盖。
- **没有删除、覆盖式重写、批量修改工具**；Agent 不能删用户笔记。
- 无捕获 MCP 工具；Agent 不能直接读收集箱。
- 日志/审计不记录正文全文；只记录操作与 ID。

## 6. 移动端同步

真实映射（`mobile_sync/sync.rs`）：

| 桌面 `notes` | 协议字段 | 说明 |
|---|---|---|
| `title` | `title` | — |
| `content` | `body` | 列名不同，语义一致 |
| `pinned` | `pinned` | bool |
| `favorite` | `favorited` | 字段名不同 |
| `revision` | 版本/冲突 | 以同步 seq/revision 机制为准 |
| `task_id` | **不下发** | 手机无对应字段 |
| `workspace_id` | **不下发** | 手机无对应字段 |
| `source_capture_id` | **不下发** | 手机无对应字段 |

- 手机端插入/更新笔记不写 task/workspace/source 关系；桌面关系不会因手机 patch 被清空
  （更新只覆盖 patch 中出现的字段）。
- 冲突：revision/seq 不匹配进入 conflicts，不静默覆盖。
- 笔记附件/标签/项目不同步（当前不存在）。

## 7. 备份

- `notes` 备份规则：core/all，`extended=true`，依赖 tasks/workspace_snapshots。
- 导出完整正文；恢复后关系 ID 若目标不存在，按外键/恢复顺序处理；不做额外清洗。
- 本轮不改 `MANIFEST_VERSION`、不改恢复流程。

## 8. 关系不变量

1. `workspace_id` 永远不解释为 project_id。
2. 删除任务/现场只断关联，不删笔记。
3. 来源捕获只读；笔记不能反向改捕获。
4. Agent 无删除权；更新必须 CAS。
5. 移动端不覆盖桌面关系字段。
6. 标签/项目/附件/笔记链接在未迁移前不得出现在 UI 或 API 中冒充已实现。
