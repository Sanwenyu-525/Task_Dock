# 笔记模块（Notes）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented（分页/总数/预览/多来源追踪/草稿基线已落地）｜
> 验证证据：`test_executed`（前端定向 4 文件 37 例通过；Rust `cargo test --lib notes` 21 例通过；真实 Tauri 窗口运行态未验证）
> 核对基准：`82ca810` + 当前未提交工作树（2026-12-03 复核）

笔记是 Task Dock 的**全局长期知识载体**：不是任务描述输入框，也不是项目文档副本。它独立存在，
可弱关联任务与工作现场，可从收集箱接收派生内容，可被全局搜索与 Agent 读取（受权限约束）。

## 1. 文档索引

| 文档 | 回答 |
|---|---|
| [ARCHITECTURE](ARCHITECTURE.md) | 前后端分层、数据流、生命周期、依赖与边界 |
| [DATA_MODEL](DATA_MODEL.md) | 真实 `notes` 表、索引、弱关联、备份、扩展边界 |
| [EDITOR_DESIGN](EDITOR_DESIGN.md) | 布局、字体、Markdown、预览、附件、响应式 |
| [AUTOSAVE_AND_CONFLICTS](AUTOSAVE_AND_CONFLICTS.md) | 700ms 防抖、保存队列、revision、草稿恢复、冲突时序 |
| [SEARCH_AND_PAGINATION](SEARCH_AND_PAGINATION.md) | LIKE 搜索、limit/offset、总数、定位边界 |
| [NOTE_TEMPLATES](NOTE_TEMPLATES.md) | 模板接口、追加语义、失败行为 |
| [NOTE_RELATIONSHIPS](NOTE_RELATIONSHIPS.md) | 任务/工作现场/来源捕获/Agent/移动端边界 |
| [CAPTURE_CONVERSION](CAPTURE_CONVERSION.md) | 收集箱转笔记的字段映射、幂等、原记录保留 |
| [NOTE_TESTING](NOTE_TESTING.md) | 测试分层、场景、命令、证据 |
| [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) | 验收项、状态、证据、未覆盖 |

### 1.1 V2 实施进展（Proposed，partial）

- [分类与标签](CATEGORIES_AND_TAGS.md)
- [引用文件暂存资料](SHELF_REFERENCES.md)
- [捕获追加到已有笔记](../collection/CAPTURE_TO_NOTE_APPEND.md)

上述文档原标注为 Proposed 目标设计；分类、标签、Shelf 弱引用、捕获追加与多来源追踪已按 V2 落地（partial），笔记附件仍未实施。实施证据见 [V2 进展报告](../acceptance/collection-notes-v2-2026-12-02/report.md)。

> 更正（2026-12-03）：本轮复核确认 `notes_capture_sources` 多来源追踪、追加 CAS/幂等、标签补全与全量筛选、分类排序失败回滚、Shelf 引用多选分页均已落地；自动化结果为前端 37 例、Rust notes 21 例通过，真实窗口 UI 尚未运行态验收。

## 2. 三条硬边界

1. **单一存储**：笔记只存在 `notes` 表；不新建第二套 DB/JSON/IndexedDB 笔记库。
   `localStorage` 只是未保存草稿的崩溃恢复副本，不是事实源。
2. **全局数据**：`notes` 没有 `project_id`；`workspace_id` 是 `workspace_snapshots`（现场快照），
   不是项目 ID。不要为了「项目笔记」复制项目字段。
3. **并发保护不可绕过**：所有更新走 `revision` + `expected_revision`；冲突必须让用户选择，
   不允许静默覆盖。编辑器优化不能破坏该机制。

## 3. 产品范围（本期）

### 3.1 已实现（现状）

- 新建、编辑标题/正文、删除、置顶、收藏、搜索（标题/正文）、任务/工作现场关联、模板追加、
  保存状态、冲突覆盖/放弃、本地草稿恢复、收集箱转笔记。
- 列表 50/页 + `loadMore` + 真实总数 `notes_count`；搜索/收藏/置顶分页共用同一过滤。
- 编辑器标准阅读字体、760px 阅读宽度、代码等宽、编辑/预览分段、安全 Markdown 预览。
- 多来源追踪展示（`converted_from` / `appended`）与收集箱定位；失效来源保留弱引用并标记「来源已删除」。
- 草稿带 revision 基线：同版本自动恢复，旧/无 revision 交给用户选择。

### 3.2 本期实施（已完成）

- 列表/搜索/收藏/置顶分页（复用后端 `limit/offset`），真实总数 `notes_count`，代数保护。
- 新建笔记后列表与编辑器一致（搜索/筛选下复位条件再插入）。
- 编辑器正文/代码字体、阅读宽度/行距、编辑/预览、安全 Markdown 渲染。
- 保存状态、关联属性、长文阅读、滚动优化。
- 来源追踪：新来源经 `note_capture_sources` 关系表记录；历史 `source_capture_id` 保留为只读兼容回退。
- V2：笔记分类/标签的创建、管理、筛选、编辑器 metadata（不递增正文 revision）；Shelf 弱引用建立/失效/解除。
- 加载更多/错误重试/空态。

### 3.3 明确不做（future）

| 项 | 原因 |
|---|---|
| `project_id` 项目关联 | 当前无可靠「项目」实体映射；不得把 workspace 当 project |
| 笔记附件 | 需要文件存储/备份/清理生命周期，ADR 未定 |
| 笔记间双向链接/图谱 | 需要关系表与渲染，本轮不引入 |
| 块编辑器/协同实时编辑 | 复杂度过高，破坏现有 textarea + revision 契约 |
| 回收站 | 当前硬删除；新增软删除需迁移与清理策略 |

## 4. 快速开始

- 入口：收集与暂存 → 笔记子页（`collectionSub='notes'`）。
- 新建：`notes_create`，默认空标题、空正文（编辑器用 placeholder 提示），写库后选中。
- 编辑：改内存草稿，700ms 防抖自动保存；`Ctrl+S` 立即 flush。
- 搜索：标题/正文 LIKE；250ms 防抖；默认按 `pinned DESC, updated_at DESC`。
- 转换：收集箱「转笔记」→ 独立笔记，原捕获保留。

## 5. 术语

| 术语 | 含义 |
|---|---|
| Note | `notes` 表一行；标题 + 正文 + 标志 + 弱关联 |
| Summary | `notes_list` 返回的列表摘要（含 excerpt/content_chars） |
| Active | 当前编辑器打开的完整笔记 |
| Draft | 未提交的内存 `{title, content}`；localStorage 有副本 |
| Revision | 每次成功更新 +1；用于 CAS |
| Conflict | `expected_revision` 与库内不一致；停止自动保存 |
| Workspace | `workspace_snapshots` 现场快照，不是项目 |
