# 收集与暂存 V2 实施进展报告（2026-12-02）

> 文档状态：Accepted（实施记录）
> 文档类型：Acceptance / Progress Report
> 责任模块：Collection / Shelf / Notes
> 最后更新：2026-12-02
> 实现状态：partial（P0–P6 代码已落地；P7 运行态与集成验收未完成）
> 验收结论：NOT_ASSESSED（自动化与静态检查通过；真实 Tauri 运行态未执行）

## 1. 范围与结论

本轮将 `TaskDock_Collection_Notes_Docs_2026-12-02` 文档包接入 `D:\Develop\task_dock`，并按 P0–P7 推进“收集与暂存 V2”：

- P0：文档接入、索引增量更新已完成。
- P1：Shelf 自定义分区、外观、排序、跨分区拖拽、批量归组已落地。
- P2：Capture 投递到指定分区已落地（同捕获+分区幂等）。
- P3：Capture 专注处理与批量处理已落地。
- P4：Capture 追加到已有笔记已落地（revision CAS、重复来源跳过）。
- P5：Notes 分类、标签、筛选与管理已落地。
- P6：Notes 弱引用 Shelf 条目已落地（失效态、解除引用、定位）。
- P7：迁移/备份兼容、真实 Tauri 运行态、跨模块独立验收均未完成，因此本报告不把整体结论记为通过。

**当前结论：代码实现为 partial；自动化定向测试与 Rust 库静态检查通过；完整验收仍被外部未提交改动与构建环境问题阻断。**

## 2. 分阶段状态

| 阶段 | 实现状态 | 自动化证据 | 运行态验收 |
| --- | --- | --- | --- |
| P0 文档接入 | 完成 | `pnpm docs:check` 已执行；19 errors = 17 个其他任务断链 + 2 个 HEAD/工作区备份规则差异（由本轮未提交 V2 表导致，提交后消失） | 不适用 |
| P1 Shelf 分区 | 代码完成 | `ShelfGroupManager.test.tsx` 2/2；`ShelfWorkspace.test.tsx` 44/44；Rust 集成测试验证外观/排序/批量归组/删除回退 | 未执行 |
| P2 分区投递 | 代码完成 | `CaptureDeliveryDialog.test.tsx` 1/1；Rust 集成测试验证同捕获+分区幂等 | 未执行 |
| P3 专注/批量 | 代码完成 | `CaptureFocusPane.test.tsx` 3/3；`CaptureInboxPanel.test.tsx` 批量用例通过；Rust 集成测试验证会话高水位与批量逐项报告 | 未执行 |
| P4 追加笔记 | 代码完成 | `CaptureAppendDialog.test.tsx` 2/2；Notes 后端追加测试已补，尚未执行 | 未执行 |
| P5 分类/标签 | 代码完成 | `NotesPanel.test.tsx` 分类/标签用例通过；`NoteEditor.test.tsx` 标签用例通过 | 未执行 |
| P6 Shelf 引用 | 代码完成 | `NoteEditor.test.tsx` 引用展示/失效用例通过 | 未执行 |
| P7 集成验收 | 部分 | v121 迁移集成测试通过；备份往返、真实数据库升级、移动端/MCP 边界与真实 Tauri 运行态未执行 | 未执行 |

## 3. 已落地的关键实现

### 3.1 数据与兼容

- 新增 v121 迁移：`shelf_groups.icon_key/color_token`、`note_categories`、`notes.category_id`、`note_tags`、`note_capture_sources`、`note_shelf_links`、`capture_shelf_deliveries`。
- 未对 `shelf_groups.name` 建唯一索引，避免历史重名库升级失败；应用层使用 `COLLATE NOCASE` 做重名校验。
- 备份 schema 已登记新表与恢复顺序；`notes`、`shelf_groups` 继续走扩展表行级备份。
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

## 4. 验证证据

### 4.1 通过项

本轮相关前端定向测试合计 **193/193** 通过（12 个测试文件），另有 Rust 后端集成测试 **3/3** 通过。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| 隔离 V2 TypeScript | exit 0 | `C:\taskdock-work\typecheck-v2-ui3.log` |
| 前端定向测试（4 文件） | 57/57 通过 | `C:\taskdock-work\vitest-v2-ui3.log` |
| 前端定向测试（5 文件） | 56/56 通过 | `C:\taskdock-work\vitest-v2-ui4.log` |
| 三个 store 测试 | 80/80 通过 | `C:\taskdock-work\vitest-v2-stores.log` |
| Rust 库静态检查 | exit 0 | `C:\taskdock-work\cargo-check-v2-latest.log` |
| Rust 后端集成测试（Shelf 分区、Capture 专注/批量/投递、v121 迁移） | 3/3 通过 | `C:\taskdock-work\cargo-test-collection-v2-backend.log` |
| 文档检查（V2 接入后） | 582 Markdown / 1731 links；19 errors = 17 个其他任务断链 + 2 个 HEAD/工作区备份规则差异 | `C:\taskdock-work\docs-check-v2-latest3.log` |

### 4.2 阻断项（不计为通过）

| 检查 | 结果 | 原因 / 日志 |
| --- | --- | --- |
| `pnpm typecheck` | exit 2 | 剩余错误均在 `NavIcons.test.tsx`、`workbench/creative/novel/*`、`GenericItemsPanel.test.tsx` 等外部未提交改动；V2 文件错误已清零。日志 `C:\taskdock-work\typecheck-v2-full3.log` |
| `pnpm build` | exit 2 | 同上，被外部 TypeScript 错误阻断。日志 `C:\taskdock-work\build-v2.log` |
| `vite build`（跳过 tsc） | exit 1 | `scanWorkerClient.ts` 的 `worker.format=iife` 与 Rollup 代码分割不兼容，属构建配置/外部改动。日志 `C:\taskdock-work\vite-build-v2.log` |
| Rust 库内单元测试 | 阻断 | 外部未提交测试模块仍在变动：本轮依次遇到 `project_hub/creation/tests/part_01.rs` 路径错误、`dragdrop/windows_ole/worker.rs` 属性错误，`cargo test --lib` 无法编译。独立集成测试 `collection_v2_backend.rs` 不受影响并已 3/3 通过。日志 `C:\taskdock-work\cargo-test-notes-v2-retry.log` |
| 真实 Tauri 运行态 | 未执行 | 未启动应用，未做迁移/备份往返、拖拽、快捷键、CAS 冲突与弱引用失效的真实 UI 验收。 |

## 5. 未完成与风险

- P7 的迁移/备份往返、移动端 metadata、MCP 协议边界、真实 Tauri/Windows 证据均未执行。
- `CaptureFocusPane`、`ShelfGroupManager`、`NoteEditor` 新增文案仍为中文硬编码，未走 zh/en 词条。
- 批量删除一期未实现。
- Shelf 分区看板每分区首屏 100 条，更多需“查看全部”；不是无限滚动。
- 专注页的“跳过”与“下一条”在部分路径都会计入跳过统计，语义仍可再收敛。
- 完整前端测试、Rust 测试、构建与运行态验收均受外部未提交改动阻断；本报告不替代 P7 验收结论。

## 6. 后续入口

1. 外部 Rust 测试模块修复后，执行 Notes/Shelf/Capture 的库内单元测试与 `cargo test --lib`。
2. 外部 `workbench/creative/novel` 类型错误修复后，重跑 `pnpm typecheck`、`pnpm build`。
3. 启动真实 Tauri 实例，按 `docs/collection/TESTING_ACCEPTANCE.md` 执行 P1–P6 场景并保存截图/日志。
4. 完成迁移与备份往返后，才能把 V2 文档验收结论从 `NOT_ASSESSED` 改为通过或条件通过。
