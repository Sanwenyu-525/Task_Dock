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

三张捕获表都登记在 `commands/backup.rs` 的 `BACKUP_TABLES`，随备份导出/恢复。
附件**文件**当前仍不随数据库备份打包；恢复数据库后缺失的文件表现为「图片不存在」，不伪造成功。
把原图/缩略图纳入备份包、清单与回滚方案已记入
[ADR 0024](../adr/0024-capture-attachment-backup.md)（状态 Proposed，待确认后实施）。

## 4. IPC 入口（收集层）

| 命令 | 用途 |
|---|---|
| `quick_capture_show` / `hide` / `focus` | 唤起、隐藏、聚焦捕获窗口（返回真实 `visible/focused`） |
| `quick_capture_state` | 草稿、上次类型、`inbox_count`、`total_count` |
| `quick_capture_list` | 分页列表（`status` / `limit` / `offset`） |
| `quick_capture_submit` | 幂等提交（`client_id`），事务内建任务/记录并转移附件 |
| `quick_capture_mark_handled` / `delete` / `convert_to_task` | 收集箱行内动作 |
| `quick_capture_add_attachment` / `remove_attachment` | 草稿图片增删 |
| `quick_capture_attachment_thumb` / `preview` | 按附件 ID 读缩略图 / 原图（data URL） |
| `quick_capture_attachment_to_shelf` | 单张图片另存为暂存架托管副本（原条目保留） |
| `drag_bridge_status` / `drag_payload_commit_*` / `drag_payload_discard` | 拖入桥状态与落点提交（见 [DRAG_INPUT](DRAG_INPUT.md)） |

参数一律 camelCase；路径与字节不进前端。附件的读取路径只由后端按 ID 回查数据库拼接，
前端不能传路径。

**目标新增（尚未实现，见专项文档）**：
- `quick_capture_list` 增加可选 `kind`/`query`（向后兼容，不改返回类型）；
- `quick_capture_count(kind, query, status)` 只读总数；
- `quick_capture_get(id)` 供全局搜索越页定位。


## 5. 状态标记约定

- **已实现**：代码与单测在当前工作树内可复现；
- **真机待验**：需要 Windows 原生窗口/鼠标/剪贴板等证据，jsdom 与隔离预览不能替代；
- **BLOCKED**：当前环境无法取得所需证据（写明原因与诊断入口），**不写成 PASS**。

本目录的验收结论只出现在 [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) 与 `docs/TESTING.md`，
规范文档只描述行为与边界。
