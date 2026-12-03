# 收集与暂存（Collection）

> 本目录是「收集」这一层的长期文档入口：快速捕获窗口、收集箱、图片附件、
> 拖入收集路径与验收矩阵。**实现细节以代码为准**；与代码冲突时先改代码或回写本文，
> 不把验收结论写进规范。

## 1. 定位

收集层的职责只有一个：**先把内容安全地收下来，再让用户决定去哪**。

| 组成 | 作用 | 归属文档 |
|---|---|---|
| 快速捕获窗口（`capture`） | 全局热键唤起的轻量输入窗，提交前只做草稿 | [QUICK_CAPTURE](QUICK_CAPTURE.md)、`docs/quick-capture/README.md` |
| 收集箱（`inbox` tab） | 未处理内容的落点：列表、筛选、转任务/笔记、逐张存图 | [CAPTURE_INBOX](CAPTURE_INBOX.md)、[ARCHITECTURE](ARCHITECTURE.md) |
| 图片附件 | 捕获时粘贴的图（PNG 化后本地保存） | [DATA_LIFECYCLE](DATA_LIFECYCLE.md)、[CAPTURE_DATA_MODEL](CAPTURE_DATA_MODEL.md) |
| 跨应用拖入 | OLE 桥 → 分类 → 载荷 → 两个落点 | [DRAG_INPUT](DRAG_INPUT.md)、`docs/DRAG_INPUT.md` |
| 验收矩阵 | 每个场景「代码/单测/实机」三档证据 | [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md)、[CAPTURE_TESTING](CAPTURE_TESTING.md) |

## 1.1 2026-11-29 专项文档索引

任务书要求「收集 + 笔记」文档先行。为避免重复造册，2026-11-29 专项只补齐缺口：

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE](ARCHITECTURE.md) | 收集与笔记总体架构、数据流、多窗口、作用域、Agent/移动端边界 |
| [CAPTURE_DATA_MODEL](CAPTURE_DATA_MODEL.md) | 三张捕获表真实 DDL、索引、备份、兼容、未来扩展 |
| [CAPTURE_LIFECYCLE](CAPTURE_LIFECYCLE.md) | 三状态机、转换/投递/删除边界、幂等 |
| [CAPTURE_INTERACTIONS](CAPTURE_INTERACTIONS.md) | 页面布局、空态矩阵、事件刷新策略、转换反馈、Token |
| [CAPTURE_SEARCH_AND_FILTER](CAPTURE_SEARCH_AND_FILTER.md) | 搜索字段、类型/状态筛选、分页、定位越页 |
| [CAPTURE_INTEGRATION](CAPTURE_INTEGRATION.md) | 任务/笔记/暂存/剪贴板/全局搜索/MCP/移动端/备份 |
| [CAPTURE_TESTING](CAPTURE_TESTING.md) | 测试分层、场景、证据标准 |
| [../notes/README](../notes/README.md) | 笔记模块总入口与 8 篇专题 |

以下既有文档仍是权威，不复制整篇：窗口生命周期见 [QUICK_CAPTURE](QUICK_CAPTURE.md)，
附件状态机见 [DATA_LIFECYCLE](DATA_LIFECYCLE.md)，拖入见 [DRAG_INPUT](DRAG_INPUT.md)，
产品细节见 `docs/quick-capture/README.md`。

不在本层：暂存架自身的存储/清理/拖出（`docs/shelf/README.md`）、任务与笔记的数据模型
（`docs/ARCHITECTURE.md`）、剪贴板采集（`docs/clipboard/`）。收集层**不新建第二套存储**：
条目入库走 `shelf::add_*`，任务落库走既有 `tasks` 事务。

## 1.2 收集与暂存 V2 实施进展（Proposed，partial）

以下文档是 2026-12-02 的目标设计。第二轮（2026-12-03 核对，基准 `82ca810` + 当前未提交工作树）：
专注会话快照（`ingest_seq` 高水位、`v2` 会话 token）、专注页状态机、模式互斥、批量投递、批量转任务
`created`/`existing` 计数已实现并通过自动化；真实 Tauri 窗口运行态**未验证**，集成验收待补。早前
「P7 运行态与集成验收未完成」的口径仍然成立。实施证据见 [V2 进展报告](../acceptance/collection-notes-v2-2026-12-02/report.md)
与 2026-12-03 验收报告 §5。

> 更正（2026-12-03）：早前 §1.2 仅标注 P1–P6 落地；第二轮补齐专注模式与批量处理的实现事实，
> 详见 [CAPTURE_INTERACTIONS §11](CAPTURE_INTERACTIONS.md#11-专注模式与批量处理2026-12-03-核对)。

| 文档 | 内容 |
|---|---|
| [CONTENT_FLOW_V2](CONTENT_FLOW_V2.md) | 三个子页职责、目标内容流与不变量 |
| [FOCUS_MODE](FOCUS_MODE.md) | 专注处理会话、稳定游标、快捷键 |
| [BATCH_OPERATIONS](BATCH_OPERATIONS.md) | 当前已加载条目多选与批量操作结果契约 |
| [CAPTURE_TO_NOTE_APPEND](CAPTURE_TO_NOTE_APPEND.md) | 追加捕获到已有笔记、来源关系与 revision |
| [DATA_MIGRATION_AND_COMPATIBILITY](DATA_MIGRATION_AND_COMPATIBILITY.md) | 新增表、备份顺序、移动端/MCP 兼容 |
| [UI_UX_SPEC](UI_UX_SPEC.md) | 三个子页的目标布局、响应式与无障碍 |
| [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) | P0–P7 阶段、依赖与文件所有权 |
| [TESTING_ACCEPTANCE](TESTING_ACCEPTANCE.md) | 目标验收矩阵与证据分层 |

## 2. 三个硬边界

1. **附件不跟随转换**。转任务、转笔记、转暂存架只复制正文与链接；图片仍留在原收集箱
   条目。需要留存时用图片预览里的「保存到暂存架」逐张显式保存（复用
   `shelf::add_managed_png`），不把附件偷偷复制到第二套目录。原始捕获记录同样保留，
   不因转换自动删除。
2. **计数与分页分开**。「未处理 / 全部」来自后端快照；内容类型计数按**已加载条目**统计，
   UI 必须显式说明，不能冒充全量（见 [CAPTURE_INBOX §3](CAPTURE_INBOX.md#3-计数与分页口径)）。
3. **拖入不预取、不猜测**。分类只依据「系统报告的格式 + 有界采样内容」，下载只在用户把
   图片/明确文件链接拖到目录类落点时发生一次；`blob:`/`data:` 没有真实字节时明确拒绝。

## 3. 数据与文件位置

| 对象 | 位置 | 说明 |
|---|---|---|
| 捕获记录 | SQLite `quick_capture_items`（迁移 v17） | `status`：`inbox` / `handled` / `converted` |
| 捕获草稿 | SQLite `quick_capture_draft`（单行 `id='active'`，v17） | 提交成功在同一事务内删除 |
| 图片附件元数据 | SQLite `quick_capture_attachments`（迁移 v80） | 只存相对路径、尺寸、字节数与归属 |
| 图片附件文件 | `<数据目录>/capture-attachments/images/<uuid>.png` | 统一 PNG（JPEG/WebP 输入先转码） |
| 附件缩略图 | `<数据目录>/capture-attachments/thumbs/<uuid>.png` | 约 192px，列表与草稿预览用 |
| 暂存架托管图片 | `<数据目录>/shelf/images/<uuid>.png` | 「保存到暂存架」后的独立副本 |

### 3.1 五种类型的持久化规则（唯一口径）

| 类型 | `tasks` | `quick_capture_items` | 提交后状态 | 用户在哪里看到 |
|---|---|---|---|---|
| `task` | 创建（解析时间/重复/提前提醒） | 插入并回写 `task_id` | `converted` | 任务页；收集箱「全部」 |
| `todo` | 创建（只取标题/描述，不解析时间） | 插入并回写 `task_id` | `converted` | 任务页；收集箱「全部」 |
| `idea` | 不创建 | 插入 | `inbox` | 收集箱「未处理」 |
| `text` | 不创建 | 插入（完整正文，含换行） | `inbox` | 收集箱「未处理」 |
| `link` | 不创建 | 插入；`url` 与 `note` 分列保存，`content` 保留原文 | `inbox` | 收集箱「未处理」 |

- `task`/`todo` **不会留在「未处理」筛选**：任务已建成，记录按 `converted` 归档；
  界面反馈必须说明「任务已创建」，不能暗示「已进入收集箱」。
- `link` 的 URL 只做协议/长度校验；非法 URL 不会阻断内容保存为普通记录（用户仍可在
  备注里看到原文），但会给出可读提示，不静默改写。
- 附件与类型无关：任何类型都可携带图片，附件在提交事务内从草稿转到条目。

### 3.2 保存事务（前端到数据库）

```text
前端：点击保存 / Ctrl+Enter
  → 本地校验（类型、内容 trim 非空、长度、标题首行、图片仍在处理中则拒绝）
  → 等草稿保存 Promise 结束（避免提交清空草稿后被旧保存写回）
  → quick_capture_submit({ client_id, kind, content, url?, note?, attachment_ids })
后端：validate_submit（类型白名单、长度、附件 ID 去重/数量）
  → 单事务：
      ① client_id 查重 → 已存在直接返回 duplicate（不重复建任务）
      ② INSERT quick_capture_items(status='inbox')
      ③ task/todo：create_task_tx（校验标题、写 tasks、写提醒/重复规则）
      ④ UPDATE 条目 status='converted', task_id=…
      ⑤ 附件 transfer_to_item（任一失效 → 整体回滚）
      ⑥ DELETE quick_capture_draft（只有成功才清）
  → 提交事务
  → 发 quick-capture-created（kind/id/task_id/status，不含正文）
前端：成功 → 清空输入、重置 client_id、显示「已保存 · 任务已创建/已加入收集箱」
      失败 → 保留输入、保留同一 client_id、立即落草稿、显示可重试错误
```

- **不允许先提示成功再异步保存**：成功文案只在 IPC 返回后出现。
- **重复点击**：`submitLockRef` 同步锁 + 后端 `client_id` 唯一索引双重保证。
- **失败保留**：草稿、附件、附件 ID 全部保留；重试复用同一 `client_id`。
- **数据库失败**：事务回滚，`tasks` 与 `quick_capture_items` 不出现半套数据。
- **草稿清理**：只由提交事务（成功或 duplicate）或用户显式丢弃触发。

### 3.3 项目上下文（当前边界）

- 快速捕获窗口是**全局入口**（热键/托盘/右键菜单/收集箱「快速记录」），
  当前不携带项目 ID，`quick_capture_items` 也没有 `project_id` 列；
- 因此本期**不会**把所有快速记录自动绑定到「当前项目」，避免用可能过期的全局状态
  把任务错误归入项目；
- 项目工作空间如需「在本项目中快速记录」，正确方向是给捕获窗口传入一次性
  `project_id`，并在同一事务内用 `workspace_task_links` 关联任务；接口设计与兼容
  约束见 [CAPTURE_INTEGRATION §9](CAPTURE_INTEGRATION.md#9-项目工作空间)；
- 关联失败必须整体回滚（不留下「任务已建、项目没关联」的半成品），全局入口继续创建
  全局任务。

三张捕获表都登记在 `commands/backup.rs` 的 `BACKUP_TABLES`，随备份导出/恢复。
附件**文件**当前仍不随数据库备份打包；恢复数据库后缺失的文件表现为「图片不存在」，不伪造成功。
把原图/缩略图纳入备份包、清单与回滚方案已记入
[ADR 0024](../adr/0024-capture-attachment-backup.md)（状态 Proposed，待确认后实施）。

## 4. IPC 入口（收集层）

| 命令 | 用途 |
|---|---|
| `quick_capture_show` / `hide` / `focus` | 唤起、隐藏、聚焦捕获窗口（返回真实 `visible/focused`） |
| `quick_capture_state` | 草稿、上次类型、`inbox_count`、`total_count` |
| `quick_capture_list` | 分页列表（`status` / `kind` / `query` / `limit` / `offset`；`kind/query` 已实现） |
| `quick_capture_get` | 按 ID 取单条，供全局搜索越页定位（已实现） |
| `quick_capture_submit` | 幂等提交（`client_id`），事务内建任务/记录并转移附件 |
| `quick_capture_mark_handled` / `delete` / `convert_to_task` | 收集箱行内动作 |
| `quick_capture_batch_deliver` | 批量投递到指定分区：逐条 `delivered`/`duplicate`/`failed`（+ reason），上限 100；逐条独立结果，无整批原子回滚 |
| `quick_capture_add_attachment` / `remove_attachment` | 草稿图片增删 |
| `quick_capture_attachment_thumb` / `preview` | 按附件 ID 读缩略图 / 原图（data URL） |
| `quick_capture_attachment_to_shelf` | 单张图片另存为暂存架托管副本（原条目保留） |
| `drag_bridge_status` / `drag_payload_commit_*` / `drag_payload_discard` | 拖入桥状态与落点提交（见 [DRAG_INPUT](DRAG_INPUT.md)） |

参数一律 camelCase；路径与字节不进前端。附件的读取路径只由后端按 ID 回查数据库拼接，
前端不能传路径。

`quick_capture_list` 的 `kind`/`query` 与 `quick_capture_get` 均已实现；全仓没有
`quick_capture_count`，它不是现有接口，也不是本轮开发目标。

- 批量转任务（`batch_convert_to_task`）报告在既有 `succeeded / failed` 之外新增 `created`
  （本次新建）/ `existing`（命中已有任务，不计失败）计数。


## 5. 状态标记约定

- **已实现**：代码与单测在当前工作树内可复现；
- **真机待验**：需要 Windows 原生窗口/鼠标/剪贴板等证据，jsdom 与隔离预览不能替代；
- **BLOCKED**：当前环境无法取得所需证据（写明原因与诊断入口），**不写成 PASS**。

本目录的验收结论只出现在 [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) 与 `docs/TESTING.md`，
规范文档只描述行为与边界。
