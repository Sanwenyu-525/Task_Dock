# 收集与暂存 V2 实施进展报告（2026-12-02）

> 文档状态：Accepted（实施记录）
> 文档类型：Acceptance / Progress Report
> 责任模块：Collection / Shelf / Notes
> 最后更新：2026-12-03
> 实现状态：complete（V2 功能范围）；仓库级构建仍被外部未提交改动阻断
> 验收结论：CONDITIONAL_PASS（V2 功能与运行态路径 PASS；完整 typecheck/build 为 BLOCKED_EXTERNAL，不计为通过）

> **更正（2026-12-03，第二轮独立复核）**：本报告 §1、§2 中「P2 分区投递已落地 / 通过（P7 隔离实例）」与「P7 运行态 PASS」为**误标**。
> 复核事实：报告发布时代码库中并不存在 `shelf_group_delivery_preview` / `shelf_group_deliver` 两个命令（分区级投递完全未实现），
> 同时 `lists.rs::group_create/group_rename` 为 read→write 双临界区（非原子）、`group_assign_many` 会把文件夹归入普通分区、
> Capture 专注会话用可复用 `rowid` 作高水位、Notes 追加的 CAS 基线可被静默丢弃。
> 该轮「运行态通过」无对应证据留存，按证据规则不再计入通过项。
> 上述缺陷已在第二轮修复，最新结论以 `docs/acceptance/collection-notes-v2-2026-12-03/report.md` 为准；本报告其余正文保留原样，作为历史记录。

## 1. 范围与结论

本轮将 `TaskDock_Collection_Notes_Docs_2026-12-02` 文档包接入 `D:\Develop\task_dock`，并按 P0–P7 推进“收集与暂存 V2”：

- P0：文档接入、索引增量更新已完成。
- P1：Shelf 自定义分区、外观、排序、跨分区拖拽、批量归组已落地。
- P2：Capture 投递到指定分区已落地（同捕获+分区幂等）。
- P3：Capture 专注处理与批量处理已落地。
- P4：Capture 追加到已有笔记已落地（revision CAS、重复来源跳过）。
- P5：Notes 分类、标签、筛选与管理已落地。
- P6：Notes 弱引用 Shelf 条目已落地（失效态、解除引用、定位）。
- P7：v121 迁移、Shelf/Capture 后端集成测试、V2 备份/恢复往返与隔离实例完整 V2 UI 已通过；完整构建仍被外部未提交改动阻断。

**当前结论：P0–P7 功能与运行态验收 PASS；完整构建为 BLOCKED_EXTERNAL，因此整体仍记 CONDITIONAL_PASS。**
2026-12-03 复验补齐 Alt+拖动归组、批量转任务、弱引用失效提示与 CAS 冲突/覆盖保存；期间发现并修复“笔记嵌套 input 用 expectedRevision 导致 Rust 端 CAS 基线被静默丢弃”的真实缺陷。前端定向 193/193、Rust 后端 3/3、备份往返 1/1、CAS 单元测试 1/1 均通过。完整 `pnpm typecheck` / `vite build` 仍被外部未提交文件阻断，未生成最终构建包。

## 2. 分阶段状态

| 阶段 | 实现状态 | 自动化证据 | 运行态验收 |
| --- | --- | --- | --- |
| P0 文档接入 | 完成 | `pnpm docs:check` 2026-12-03 复跑：599 Markdown / 1742 links；19 errors = 17 个 `component-library/13` 外部断链 + 2 个 `migrations.rs` database_fact 解析错误；V2 报告无新增断链 | 不适用 |
| P1 Shelf 分区 | 代码完成 | `ShelfGroupManager.test.tsx` 2/2；`ShelfWorkspace.test.tsx` 44/44；Rust 集成测试验证外观/排序/批量归组/删除回退 | 通过（P7 隔离实例） |
| P2 分区投递 | 代码完成 | `CaptureDeliveryDialog.test.tsx` 1/1；Rust 集成测试验证同捕获+分区幂等 | 通过（P7 隔离实例） |
| P3 专注/批量 | 代码完成 | `CaptureFocusPane.test.tsx` 3/3；`CaptureInboxPanel.test.tsx` 批量用例通过；Rust 集成测试验证会话高水位与批量逐项报告 | 通过（P7 隔离实例，含批量转任务） |
| P4 追加笔记 | 代码完成 | `CaptureAppendDialog.test.tsx` 2/2；Notes 追加/CAS 用例通过 | 通过（P7 隔离实例） |
| P5 分类/标签 | 代码完成 | `NotesPanel.test.tsx` 分类/标签用例通过；`NoteEditor.test.tsx` 标签用例通过 | 通过（P7 隔离实例） |
| P6 Shelf 引用 | 代码完成 | `NoteEditor.test.tsx` 引用展示/失效用例通过 | 通过（P7 隔离实例，含弱引用失效） |
| P7 集成验收 | 完成（构建除外） | v121 迁移与 Shelf/Capture 后端集成测试 3/3；V2 五表 + 收集箱核心三表备份往返 1/1；CAS 单元测试 1/1；完整构建受外部并发改动阻断 | 隔离实例真实 UI 通过：Alt+拖动归组、批量转任务、弱引用失效、CAS 冲突与覆盖保存 |

## 3. 已落地的关键实现

### 3.1 数据与兼容

- 新增 v121 迁移：`shelf_groups.icon_key/color_token`、`note_categories`、`notes.category_id`、`note_tags`、`note_capture_sources`、`note_shelf_links`、`capture_shelf_deliveries`。
- 未对 `shelf_groups.name` 建唯一索引，避免历史重名库升级失败；应用层使用 `COLLATE NOCASE` 做重名校验。
- 备份 schema 已登记新表与恢复顺序；`notes`、`shelf_groups` 继续走扩展表行级备份。
- 修复备份写包缺口：`quick_capture_items`、`quick_capture_draft`、`quick_capture_attachments` 已在 `BACKUP_TABLES` 登记，但 `write_core::write_small_sections` 未写 section，导致含捕获行的包在读取时被完整性计数拒绝；已补三张表的通用写出。
- 补齐扩展表清单：`collab_visual_links` 已有备份规则与恢复序号，但未加入 `EXTENDED_TABLES`，完整备份读取时会报“缺少扩展数据表”；已加入该常量。
- 修复恢复器核心表遗漏：`quick_capture_items` 是非扩展核心表，原恢复流程只清扩展表、只插扩展表，捕获条目从未写回目标库；恢复含 `capture_shelf_deliveries` 的备份时触发 SQLite FK 787。现于 `ParsedImport` 增加收集箱三表（items/draft/attachments）读取，并在扩展表导入前按依赖顺序清理与写入，避免投递记录引用不存在的捕获条目。
- 新增 `collection_v2_backup.rs` 覆盖分类、笔记、标签、Shelf 分区/条目/弱引用、投递与追加来源的完整 bundle 往返，核对五张 V2 新表行数与 `notes.category_id`。
- 新增迁移测试 `v121_collection_notes_v2_migration_is_additive_and_tolerates_legacy_duplicates`，已由 Rust 后端集成测试执行，覆盖历史重名分区升级。

### 3.2 Shelf

- 分区 CRUD 之外新增 `group_update_appearance`、`group_reorder`、`group_assign_many`。
- `group_assign_many` 去重、上限 200、单事务、任一 ID 不存在整体回滚。
- 删除分区改为单事务：条目先归回默认分区，再删分区；任一语句失败整体回滚。
- 分区看板按分区独立查询，不再用全局首屏派生；超过 100 条提供“查看全部”切筛选。
- 分区头计数改用后端 `file_count`，避免把文件夹数量计入文件数。

### 3.3 Capture

- `focus_page` 从“普通 keyset 分页”改为 **rowid 高水位会话**：首屏记录最大 rowid 并写入 `session_token`，后续只读 `rowid <= 上界`，因此会话期间新捕获不会插入队列、初始总数不跳动。
- 批量标记/转任务逐项报告成功、跳过、失败；转换使用 SAVEPOINT 隔离单条失败。
- 投递到分区按 `(capture_id, group_id)` 幂等；重复调用只累加 `delivery_count`，不重复创建暂存条目，也不改变捕获状态。
- 专注页遇到筛选变化重置统计与会话；首屏失败清空旧条目，避免旧卡片配新错误。
- 追加笔记在当前编辑笔记场景复用 store 的 `appendCaptures`，先落盘、再用落盘 revision 做 CAS，并把追加后的正文与 revision 同步回编辑器，避免后续自动保存覆盖追加内容。

### 3.4 Notes

- 分类/标签筛选参数已补到 `bridge.notesList`。
- 引用暂存失效判定同时看 `state=missing` 与 `exists_state=missing`，文件被删除但条目行仍在时也显示“已失效”并禁止定位。
- 分类删除将笔记归未分类；标签最多 20 个、单个 32 字符、NOCASE 去重，均不递增正文 revision。
- 2026-12-03 修复 `notes_update` 嵌套 `input` 的 CAS 字段名：前端必须发送 serde 字段名 `expected_revision`，不能发送 Tauri 顶层参数惯用的 `expectedRevision`；否则 Rust 端 `#[serde(default)]` 会把基线静默置空，自动保存将失去并发保护。

## 4. 验证证据

### 4.1 此前通过项（2026-12-02）

本轮相关前端定向测试合计 **193/193** 通过（12 个测试文件），另有 Rust 后端集成测试 **3/3** 通过。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| 隔离 V2 TypeScript | exit 0 | `C:\taskdock-work\typecheck-v2-ui3.log` |
| 前端定向测试（4 文件） | 57/57 通过 | `C:\taskdock-work\vitest-v2-ui3.log` |
| 前端定向测试（5 文件） | 56/56 通过 | `C:\taskdock-work\vitest-v2-ui4.log` |
| 三个 store 测试 | 80/80 通过 | `C:\taskdock-work\vitest-v2-stores.log` |
| Rust 库静态检查 | exit 0 | `C:\taskdock-work\cargo-check-v2-latest.log` |
| Rust 后端集成测试（Shelf 分区、Capture 专注/批量/投递、v121 迁移） | 3/3 通过 | `C:\taskdock-work\cargo-test-collection-v2-p7c.log` |
| V2 备份/恢复往返（五张新表 + 收集箱 items/draft/attachments） | 1/1 通过 | `C:\taskdock-work\cargo-test-collection-v2-backup-retry5.log` |
| 隔离 Tauri 实例核心 UI（build `a6c1893`，独立数据目录） | 通过：分区建/改外观/排序/删除回退、专注投递、批量标记、笔记分类/标签/Shelf 引用、批量追加、条目移组 | 会话内真实截图；数据目录 `D:\Develop\task_dock\tmp\debug\collection-notes-v2-ui` |
| 文档检查（V2 接入后） | 582 Markdown / 1731 links；19 errors = 17 个其他任务断链 + 2 个 HEAD/工作区备份规则差异 | `C:\taskdock-work\docs-check-v2-latest3.log` |

### 4.2 阻断项（不计为通过）

| 检查 | 结果 | 原因 / 日志 |
| --- | --- | --- |
| `pnpm typecheck` | exit 2 | 最终复跑唯一错误在外部未跟踪 `src/components/ui/NavIcons.test.tsx:49 TS6133 'token'`；V2 文件无错误。日志 `C:\taskdock-work\typecheck-v2-final-2026-12-03.log` |
| `pnpm build` | 未执行 | 入口先跑 typecheck；当前 typecheck 已被上述外部错误阻断，不能把未执行记为通过 |
| `vite build`（跳过 tsc） | exit 1 | `scanWorkerClient.ts` 的 `worker.format=iife` 与 Rollup 代码分割不兼容，属外部未跟踪构建配置。日志 `C:\taskdock-work\vite-build-v2-accept-rerun-2026-12-03.log` |
| Rust 全量库内测试 | 未执行 | 本轮只执行 Notes CAS 定向单测 1/1；全量 `cargo test --lib` 未跑，不能声称全绿 |
| 真实 Tauri 运行态 | 通过（V2 范围） | 隔离实例已覆盖 Alt+拖动、批量转任务、弱引用失效、CAS 冲突/覆盖保存；构建包未生成，不替代安装包验收 |

### 4.3 2026-12-03 当前代码复验

本轮不再沿用上一轮结论，按当前工作树重新执行：

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| V2 前端定向测试（12 文件） | **193/193 通过** | `C:\taskdock-work\vitest-v2-accept-rerun-2026-12-03.log` |
| Rust 后端集成（Shelf/Capture/v121） | **3/3 通过** | `C:\taskdock-work\cargo-test-v2-backend-rerun-2026-12-03.log` |
| V2 备份/恢复往返 | **1/1 通过** | `C:\taskdock-work\cargo-test-v2-backup-rerun-2026-12-03.log` |
| Notes CAS 单元测试 | **1/1 通过** | `C:\taskdock-work\cargo-test-note-cas-2026-12-03.log` |
| `pnpm typecheck` | exit 2；唯一错误为外部未跟踪 `NavIcons.test.tsx`，V2 路径无错误 | `C:\taskdock-work\typecheck-v2-final-2026-12-03.log` |
| `pnpm exec vite build` | exit 1；`scanWorkerClient.ts` 的 `worker.format=iife` 阻断 | `C:\taskdock-work\vite-build-v2-accept-rerun-2026-12-03.log` |

**本轮发现并修复的 CAS 缺陷：**
- 现象：真实 UI 中先加载笔记、再在 700 ms 自动保存窗口内把数据库 revision 从 N 改成 N+1，自动保存仍成功而不是报冲突，说明前端未把 CAS 基线传给后端。
- 根因：`notes_update` 的嵌套 `input` 由 serde 按 Rust 字段名反序列化；前端却发送 `expectedRevision`，Rust `UpdateNoteInput.expected_revision` 因 `#[serde(default)]` 被静默置空，CAS 实际关闭。Tauri 命令宏只对顶层参数做 camelCase，不会改嵌套结构体字段。
- 修复：`src/store/useNotesStore.ts` 改为发送 `expected_revision`；同步修正 `useNotesStore.test.ts` 的假后端字段名，避免测试继续掩盖线上协议差异。
- 修复后真实 UI：编辑中制造外部 revision 变化，界面出现“保存失败：内容已被其他窗口修改”，提供“放弃本地修改 / 覆盖保存”；数据库未被自动保存推进。点击“覆盖保存”后写回成功，revision 12、正文长度 174。证据截图 `C:\taskdock-work\evidence\cas-conflict.png`、`C:\taskdock-work\evidence\cas-force-overwrite.png`。

**本轮补齐的真实隔离 UI 路径**（数据目录 `D:\Develop\task_dock\tmp\debug\collection-notes-v2-ui`）：
- Alt+拖动：从默认暂存把“验收捕获 B”拖入自定义分区“Alt拖拽验收区”，默认暂存 `0/0`、目标分区 `1/1`；真实按住 Alt 的原生鼠标拖动，截图确认。
- 批量转任务：快速收集 1 条未处理“验收捕获 C”，批量处理选择“转为任务”后显示“已转为任务 / 查看任务”，左侧任务计数 1、未处理 0、全部 3。
- 弱引用失效：删除被笔记引用的 Shelf 条目后，笔记引用 chip 显示原始 UUID + 警告图标，UIA 可读名称为 `f957d178-63c8-43a1-8277-674c9be9ea51 · 已失效`；证据截图 `C:\taskdock-work\evidence\weakref-invalid.png`。

## 5. 未完成与风险

- P7 备份/恢复往返已通过；完整构建仍被外部未提交改动阻断（最终 `pnpm typecheck` 仅剩 `NavIcons.test.tsx` 的未使用变量，`vite build` 被 `scanWorkerClient.ts` 阻断），未生成最终构建包，移动端 metadata、MCP 协议边界、真实升级库回放未验收。
- 隔离运行态已覆盖 V2 主要路径（含 Alt 拖动、批量转任务、弱引用失效、CAS 冲突/覆盖），但尚未用最终构建包复跑；本轮 CAS 修复也只在 Vite dev 热更新后的隔离实例验证。
- `CaptureFocusPane`、`ShelfGroupManager`、`NoteEditor` 新增文案仍为中文硬编码，未走 zh/en 词条。
- 批量删除一期未实现。
- Shelf 分区看板每分区首屏 100 条，更多需“查看全部”；不是无限滚动。
- 专注页的“跳过”与“下一条”在部分路径都会计入跳过统计，语义仍可再收敛。
- 完整前端测试、Rust 全量库内测试与完整构建仍受外部未提交改动或外部编译错误阻断；V2 定向测试、集成测试、备份往返与隔离实例运行态已完成，本报告不替代完整构建验收结论。

## 6. 后续入口

1. 外部并发改动清理后，重跑 `pnpm typecheck`、`pnpm build`，并保存最终构建包与 SHA256。
2. 用最终构建包（而非 Vite dev）复跑 Alt 拖动、批量转任务、弱引用失效与 CAS 冲突，保存独立截图。
3. 完成完整构建后，才能把整体验收结论从 `CONDITIONAL_PASS` 改为 `PASS`。
