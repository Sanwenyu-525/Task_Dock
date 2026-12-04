# 收集与暂存 V2 第二轮架构修复与独立验收报告（2026-12-03）

> 文档状态：Accepted（实施记录）
> 文档类型：Acceptance / Remediation Report
> 责任模块：Shelf / Capture / Notes / 共享层（db、IPC 契约、bridge、备份恢复）
> 最后更新：2026-12-03
> 核对基准：`696480f`（任务期间由并发任务提交的 checkpoint；本轮起点为 `82ca810`）+ 当前未提交工作树
> 实现状态：implemented（八项缺陷全部修复并落地）
> 验收结论：CONDITIONAL_PASS（Rust 定向、前端定向、tsc、docs 检查全部通过；**真实 Tauri 窗口运行态未执行**，不得记为整体 PASS）
> 验证证据：`C:\taskdock-work\` 下 `shelf_part06.log`、`rust_notes.log`、`rust_quick_capture.log`、`rust_restore.log`、`rust_migrations.log`、`fe_v2.log`、`fe_notes_component.log`、`tsc.log`、`docs-check.log`

## 1. 范围与结论

第一轮报告 `docs/acceptance/collection-notes-v2-2026-12-02/report.md` 把 P1–P7 记成「功能与运行态 PASS」，独立预检否定了该结论（该报告已加更正说明，原文保留）。本轮按真实代码复检出的八项缺陷逐项修复并重建证据：

| 结论 | 依据 |
| --- | --- |
| 修复完成 | 八项缺陷均有对应实现与定向自动化；`cargo test --lib` 相关模块 4 组全绿 |
| 自动化通过 | Rust `shelf::tests::part_06` 12/12、`notes` 21/21、`quick_capture` 62/62；前端 V2 定向 11 文件 158/158；`tsc --noEmit` 退出码 0 |
| 未验证 | 真实 Tauri 窗口 UI（浅/深色、多宽度、DPI、超长名称、失效引用、专注与批量工具条）本轮**未执行** |
| 外部阻断 | `vite build` 仍被仓库内 `src/lib/componentLibrary/scanWorkerClient.ts` 的 `worker.format=iife` 阻断（非本轮引入，记 `BLOCKED_EXTERNAL`） |

**整体记 CONDITIONAL_PASS**：代码层与自动化层可复现通过；运行态证据缺位，不得写成 PASS。

## 2. 八项需求追溯矩阵

| # | 需求（第一轮缺陷） | 实现位置 | 关键语义 / 事务边界 | 自动化证据 | 运行态 |
| --- | --- | --- | --- | --- | --- |
| 1 | Shelf 分区 CRUD/排序原子化，`shelf-default` 恒在首位 | `src-tauri/src/shelf/lists.rs:227`（`group_create`）、`:266`（`group_rename`）、`:344`（`group_reorder`） | 重名检查 + 写入放进同一 IMMEDIATE 事务；`group_reorder` 要求提交全量 id，缺位/重复/遗漏整批拒绝；`shelf-default` 不在首位即拒绝 | `part_06::group_rename_conflict_is_rejected_case_insensitive`；`part_02` 既有首位断言 | 未验证 |
| 2 | 批量归组报告（文件夹、缺失条目拒绝并给原因） | `lists.rs:389` `group_assign_many` → `GroupAssignReport{assigned, rejected[{id,reason}]}`；`MAX_GROUP_ASSIGN=200` | 逐项分类，不静默截断；文件夹拒绝（前端右键菜单不提供、Alt 拖动先剔除） | `part_06::group_assign_rejects_folders_and_reports_mixed_missing` | 未验证 |
| 3 | 未分组真实统计 + 独立分页 | `lists.rs:141` `shelf_ungrouped_stats`（`group_id IS NULL` 拆分 files/folders）；`list(kind="files")`；前端 `ShelfWorkspace.tsx` 未分组独立分页 | `add_*` 传 `group_id=None` 时经 `items::resolve_group_id` 落 `shelf-default`；NULL 只承载用户显式移出分区的条目（文件夹因拒绝归组不会出现 NULL，仅历史数据） | `part_06::ungrouped_stats_splits_files_and_folders`、`ungrouped_pagination_splits_beyond_first_hundred`（125 条跨页不相交） | 未验证 |
| 4 | 分区级投递（预览 + 执行 + 逐项结果） | `src-tauri/src/shelf/group_delivery.rs`（`preview`、`deliver`，`MAX_DELIVER_BATCH=200`）；命令 `shelf_group_delivery_preview`/`shelf_group_deliver`；前端 `ShelfGroupDeliveryDialog.tsx` | preview 分类 eligible/unsupported/missing/managed_move_blocked，超 200 整批拒绝不截断；deliver 只按 `target_id` 解析目标，复用 `fsops::copy_items/move_items`，`remove_after=false`，仅 `success>0` 更新 `last_used_at`；未进入 eligible 的条目按 selected 顺序补 `status="skipped"` + 真实 `display_name` + `reason`，并据合并 entries 重算 success/skipped/failed/partial | `part_06` 六个投递用例：四类分类、超 200、跨分区 id 拒绝、copy/move、skipped 顺序、纯 eligible、纯 skipped 子集整批拒绝 | 未验证 |
| 5 | Capture 专注会话高水位（删除最大 rowid 后不得混入旧会话） | v123：`quick_capture_items.ingest_seq` + `capture_ingest_counter` + AFTER INSERT 触发器 + 唯一索引；`quick_capture/store.rs` 高水位 `MAX(ingest_seq)`、两处 `ingest_seq <= ?` 过滤、`session_token = v2:{upper}`（v1 拒绝） | 序号在同一插入事务内分配，只增不减；`submit` 同事务读回断言非空 | `cargo test --lib quick_capture` 62 例（含专注快照用例） | 未验证 |
| 6 | Capture 专注状态机、焦点恢复、模式互斥 | `CaptureFocusPane.tsx`（`currentIndex/viewedIds/processedIds/skippedIds` 单一状态机，`goNext/goPrev/recordSuccess/runAction/exitFocus`）；`CaptureInboxPanel.tsx`（`focusStartRef` + `isConnected` 守卫恢复焦点，进入专注清空批量选择并隐藏工具条） | Esc 与按钮同走 `exitFocus`，无第二套退出路径 | `CaptureFocusPane.test.tsx` 6 例；`CaptureInboxPanel.test.tsx` 42 例 | 未验证 |
| 7 | Capture 批量投递与批量转任务报告 | `quick_capture/store.rs::batch_deliver_to_shelf`（逐条 `delivered/duplicate/failed`+reason，≤100）；命令 `quick_capture_batch_deliver`；`batch_convert_to_task` 报告新增 `created/existing`；前端 `CaptureDeliveryDialog.tsx` 合并报告、只重试失败子集 | 逐条独立结果，**无整批原子回滚**；附件不迁移 | `useCaptureStore.test.ts` 26 例、`CaptureDeliveryDialog.test.tsx` 2 例 | 未验证 |
| 8 | Notes 多来源/弱引用 + 追加 CAS 基线 | `notes/store.rs`：`notes_capture_sources`（LEFT JOIN exists，失效来源保留弱引用，legacy `source_capture_id` 只读回退）；append 正文 + 来源同事务，`expected_revision` 在「有新内容」时必填（缺失 Validation），纯重复幂等；`AppendCapturesResult{note,appended,skipped}`；`relation_kind ∈ {converted_from, appended}` + 唯一 `(note_id,position)` | 旧 revision 冲突回滚正文与来源；元数据编辑不递增正文 revision | `cargo test --lib notes` 21 例（含新增基线用例与修正后的 CAS 用例）；前端 `useNotesStore` 16、`NoteEditor` 10、`NotesPanel` 8、`CaptureAppendDialog` 3 | 未验证 |

## 3. 架构与数据流

### 3.1 v123 迁移（收集箱可排序会话序号）

- `quick_capture_items.ingest_seq INTEGER NULL`，按 `rowid` 回填历史行，避免历史行序号冲突。
- `capture_ingest_counter(id=1, next_seq)`：只增不减的分配源，`AFTER INSERT` 触发器在同一事务内为无序号新行分配 `next_seq`。
- 唯一索引 `idx_quick_capture_ingest_seq` 保证序号唯一；`ingest_seq` 不参与对外契约（`CaptureItem` 不变），只作会话快照游标。
- 注册：`src-tauri/src/db/migrations.rs`（`MIGRATION_123`）+ `db/migrations/part_03.rs`（`(123, MIGRATION_123)`）。

### 3.2 分区级投递调用链

```
前端 ShelfGroupManager「投递到…」
  → bridge.shelfGroupDeliveryPreview({group_id, target_id})
      → commands::shelf::shelf_group_delivery_preview (async + spawn_blocking)
          → shelf::group_delivery::preview → classify(link/text/missing/managed+move/folder)
  → 对话框展示 eligible / unsupported / missing / managed_move_blocked
  → bridge.shelfGroupDeliver({group_id, target_id, entry_ids, op_mode})
      → shelf::group_delivery::deliver
          → fsops::copy_items / move_items（remove_after=false）
          → 按 selected 顺序合并 entries（eligible 取真实落架结果，其余补 skipped+reason）
          → 重算 success/skipped/failed/partial；success>0 才 touch last_used_at
```

与「Capture 投递到分区」的区别：后者按 `capture_shelf_deliveries(capture_id, group_id)` 幂等落架单条捕获；分区投递面向 Shelf 已存在条目，按 `selected` 逐项产出报告，重试只重投失败子集。

### 3.3 Notes 追加事务

```
flushSave()（把正文落盘并获得真实 revision）
  → notes_append_captures(note_id, capture_ids, expected_revision)
      BEGIN IMMEDIATE
        逐条：已在 note_capture_sources 中 → skipped（幂等短路，不要求基线）
             新来源且 expected_revision=None → Validation（不写正文/不写来源）
             新来源且 revision 不匹配 → Conflict（回滚）
        UPDATE notes.body（追加 Markdown 片段，revision+1）
        INSERT note_capture_sources(relation_kind='appended', position=next)
      COMMIT
```

## 4. 迁移与备份兼容

| 项 | 事实 |
| --- | --- |
| 迁移版本 | v121（收集 V2 表）、v122（collab）、**v123（ingest_seq/计数器/触发器/唯一索引）** |
| 备份 bundle 表 | 新增登记 `capture_shelf_deliveries`、`note_categories`、`note_tags`、`note_capture_sources`、`note_shelf_links`（`commands/backup/schema.rs`） |
| 计数器不入 bundle 的原因 | `capture_ingest_counter` 是可重建状态，随 bundle 携带会与 `ingest_seq` 形成两套真值 |
| 恢复兜底 | `commands/data/restore.rs` 在 COMMIT 前执行幂等 `UPDATE capture_ingest_counter SET next_seq = MAX(next_seq, (SELECT COALESCE(MAX(ingest_seq),0)+1 FROM quick_capture_items)) WHERE id=1`；旧 bundle（无 ingest_seq/无计数器）由触发器逐行分配，该语句只抬升上界，避免恢复后首次插入撞唯一索引导致收集箱不可写 |
| 旧数据兼容 | 回填按 `rowid` 顺序赋 `1..n`；`ingest_seq` 为空的历史行在下次插入前不会被会话快照命中（快照上界取 `MAX(ingest_seq)`），不会混入旧会话 |

## 5. 测试报告（命令 / 退出码 / 结果）

全部命令在 `D:\Develop\task_dock` 执行；Rust 命令需 `TASK_DOCK_TEST_MANIFEST=1`（lib test 目标不会继承主程序 manifest，缺 manifest 时进程在加载阶段直接 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`；该机制由 `src-tauri/build.rs` 提供，不是本轮引入）。

| # | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | `cargo test --lib shelf::tests::part_06` | 0 | **12 passed / 0 failed**（3720 filtered） | `C:\taskdock-work\shelf_part06.log` |
| 2 | `cargo test --lib notes` | 0 | **21 passed / 0 failed**（3711 filtered） | `C:\taskdock-work\rust_notes.log` |
| 3 | `cargo test --lib quick_capture` | 0 | **62 passed / 0 failed**（3670 filtered） | `C:\taskdock-work\rust_quick_capture.log` |
| 4 | `cargo test --lib restore` | 101 | **104 passed / 1 failed / 1 ignored**；唯一失败 `collab::tests::visual_versions_diff_and_restore`（`Validation("项目尚未选择活跃计划，无法定位可视化数据")`），属 collab 可视化模块的并发改动，与本轮 V2 备份/恢复无关，记 `BLOCKED_EXTERNAL` | `C:\taskdock-work\rust_restore.log` |
| 5 | `cargo test --lib migrations` | 0 | **5 passed / 0 failed**（v123 迁移链） | `C:\taskdock-work\rust_migrations.log` |
| 6 | `npx vitest run`（V2 定向 9 文件） | 0 | **9 files / 140 tests passed** | `C:\taskdock-work\fe_v2.log` |
| 7 | `npx vitest run src/components/notes/NoteEditor.test.tsx src/components/notes/NotesPanel.test.tsx` | 0 | **2 files / 18 tests passed** | `C:\taskdock-work\fe_notes_component.log` |
| 8 | `npx tsc --noEmit` | **0** | 全仓类型检查通过（此前外部 `NavIcons.test.tsx:49` TS6133 已消失） | `C:\taskdock-work\tsc.log` |
| 9 | `node scripts/docs-check.mjs` | 0（report 模式） | 639 Markdown / 1850 links；**19 errors**（17 个 `docs/component-library/13-*` 外部断链 + 2 个 `migrations.rs` `database_fact` 解析错误），**本轮新增/修改文档 0 新增错误** | `C:\taskdock-work\docs-check.log` |
| 10 | `vite build` | 未执行 | **BLOCKED_EXTERNAL**：`src/lib/componentLibrary/scanWorkerClient.ts` 的 `worker.format=iife` 与当前构建策略冲突（非本轮引入） | — |

前端定向文件与用例分布：`useCaptureStore` 26、`useShelfStore` 41、`useNotesStore` 16、`CaptureDeliveryDialog` 2、`ShelfGroupDeliveryDialog` 2、`CaptureAppendDialog` 3、`CaptureFocusPane` 6、`ShelfGroupManager` 2、`CaptureInboxPanel` 42（合计 140）；`NoteEditor` 10、`NotesPanel` 8（合计 18）。

### 5.1 本轮修正的测试夹具（非产品缺陷）

| 用例 | 原断言 | 真实契约 | 处理 |
| --- | --- | --- | --- |
| `part_06::ungrouped_stats_splits_files_and_folders` | 认为 `add_text/add_reference(..., None)` 会落 `group_id = NULL` | `items::resolve_group_id(None)` 写入 `shelf-default`；NULL 只承载显式移出分区的条目 | 改为先 `group_assign_many(..., None)`；NULL 文件夹不可由 API 产生（归组拒绝文件夹），用直接写库模拟历史数据 |
| `part_06::ungrouped_pagination_splits_beyond_first_hundred` | 同上 | 同上 | 先收集 125 个 id 再批量移出分区 |
| `part_06::group_assign_rejects_folders_and_reports_mixed_missing` | 文件夹被拒后 `group_id` 应为 `None` | 文件夹仍在 `shelf-default`（未被归组） | 先模拟未分组文件夹，再断言拒绝后仍为 NULL |
| `part_06::group_rename_conflict_is_rejected_case_insensitive` | 把「改名到未占用名称」当成错误 | 只有 id 不存在才是 NotFound | 改为 `is_ok()` + 另加不存在 id 的 `is_err()` |
| `part_06::ungrouped_stats_splits_files_and_folders` | 断言 id 前缀 `item-` | 条目 id 是裸 UUID（`Uuid::new_v4()`） | 改为长度/唯一性断言 |

## 6. UI / 运行态证据

**本轮未执行真实 Tauri 窗口运行态验收**，原因与边界：

- 仓库级 `vite build` 被外部未提交改动（`scanWorkerClient.ts` iife）阻断，无法产出当前代码对应的前端产物；
- 任务期间本机 `D:` 磁盘被并发构建占满（`target/debug` 峰值 38–40 GB，多次出现 `no space on device`、链接产物不可执行），为保证测试可复现，本轮清理了构建缓存（`incremental`、陈旧测试 exe/pdb、`cargo clean -p task-dock`），未清理他人源码、证据与日志；
- 因此浅/深色主题、1280/960/719/600/360 内容宽、125%/150% DPI、超长文件名、空/大分区、批量工具条、专注模式、多来源笔记、失效引用等运行态项，本轮结论一律为**未验证**。

未验证项不影响「代码存在 + 自动化通过」的判定，但按验收口径不得折算为 PASS。

## 7. 剩余风险

| 风险 | 影响 | 现状 |
| --- | --- | --- |
| 运行态零证据（含 DPI/窄宽/主题） | 布局与焦点行为只能靠 jsdom 单测推断 | 未验证，需在可构建环境补 P7 |
| 未分组文件夹仅历史数据存在 | 统计的 `folder_count` 在真实数据里可能长期为 0；前端未分组看板的文件/文件夹分区在该场景是死代码路径 | 已在 `part_06` 用直接写库覆盖，读码已确认 `group_assign_many` 拒绝文件夹，需产品确认是否允许把文件夹移出分区 |
| `ShelfOpEntry` 契约无 `kind` 字段 | skipped 明细只能靠 `reason` 文案区分「链接/文本/失效/移动不兼容/随父目录」 | 已知限制，前端已按 reason 渲染；若后续要按类型分组需扩契约（破坏性） |
| 分区投递逐项执行无事务包裹 | 中途失败时已落架文件不回滚（与 fsops 既有语义一致） | 已知，报告按 success/partial/failed 如实呈现 |
| `note_shelf_links.shelf_item_id` 无 FK | Shelf 条目被清理后引用靠 `exists` 标记弱引用 | 设计如此，删除笔记只删关系 |
| 备份 bundle 不含 `capture_ingest_counter` | 依赖 restore 兜底 SQL | 幂等语句已实现，仅静态核对 + `restore` 用例覆盖 |
| 磁盘（`D:`）余量 | 后续构建/验收易再次失败 | 本轮清理后约 8 GB，需持续关注 |

## 8. 文档同步

| 文档 | 本轮改动 |
| --- | --- |
| `docs/shelf/GROUP_DELIVERY.md` | 状态 Active/Implemented；新增「与 Capture→Shelf 的区别」「0.1 实现状态对照」；§5/§6/§7 对齐实际 API、`MAX_DELIVER_BATCH=200`、skipped 语义、`ShelfOpEntry` 无 `kind` |
| `docs/shelf/README.md` | 顶部状态改为「代码已落地、运行态未验证」；§3 补 `group_id` 归属语义（`None → shelf-default`，NULL 仅显式移出）；§13.3 文件夹不可归组更正 |
| `docs/collection/CAPTURE_INTERACTIONS.md` | 新增 §11（会话快照 `MAX(ingest_seq)`、`v2:` token、单一状态机、模式互斥、批量投递逐条语义、`created/existing`）；§9 批量行改为已实现 |
| `docs/collection/README.md` | §1.2 V2 进展补第二轮事实；§4 IPC 表新增 `quick_capture_batch_deliver` |
| `docs/collection/CONTENT_FLOW_V2.md` | §3.3 Notes 实际语义、§3.4 两种投递对照、§7 当前事实表重写 |
| `docs/collection/DATA_MIGRATION_AND_COMPATIBILITY.md` | §2 改为 v121+v123 实际 DDL，§3.5/§3.6 补 `capture_shelf_deliveries` 与 `ingest_seq` |
| `docs/collection/CAPTURE_TO_NOTE_APPEND.md` | `relation_kind` 更正为 `appended`（含事务流程内旧标签）；`AppendCapturesResult{note,appended,skipped}`、基线必填语义 |
| `docs/collection/TESTING_ACCEPTANCE.md` / `IMPLEMENTATION_PLAN.md` | 头部状态与验收结论改为本轮事实（CONDITIONAL_PASS；运行态未完成） |
| `docs/notes/README.md`、`ACCEPTANCE_MATRIX.md`、`EDITOR_DESIGN.md` | 证据口径改为 37+21 例、来源区改多来源+弱引用、NA-26 由未实现更正为已实现、NA-40 标签全局重命名标注未实现 |
| `docs/notes/CATEGORIES_AND_TAGS.md`、`SHELF_REFERENCES.md` | DDL/API 实际化，`notes_tag_rename` 标注未实现；选择器 missing 条目灰显禁用 |
| `docs/acceptance/collection-notes-v2-2026-12-02/report.md` | 顶部新增「P2 误标更正」说明，原文保留 |

## 9. Git 状态

- 起点 `82ca810`；任务期间并发任务在 02:07 提交 checkpoint `696480f chore(checkpoint): 提交多任务累计改动（…）`，本轮 V2 代码因此进入该提交（`src-tauri/src/shelf/group_delivery.rs`、`shelf/tests/part_06.rs`、`src/components/shelf/ShelfGroupDeliveryDialog.tsx`、`src-tauri/src/db/migrations.rs` 等已 tracked）。
- 本轮**未执行** `git add` / `git commit` / `git restore` / `git clean` / `reset --hard` / `checkout --` / `stash`，未覆盖他人未提交改动。
- 当前工作树剩余为：本报告（`docs/acceptance/collection-notes-v2-2026-12-03/`，未跟踪）、`docs/README.md`、`docs/INDEX_INTEGRATION.md`、`docs/collection/TESTING_ACCEPTANCE.md`、`docs/acceptance/collection-notes-v2-2026-12-02/report.md`（加更正说明）四处文档修改、`src-tauri/src/shelf/tests/part_06.rs` 夹具修正，以及他人遗留的未跟踪临时文件（`src-tauri/tmp/*`、`tmp-*.json/log`、`dist-w4b/` 等）；未做任何清理或提交。

## 10. 交付清单

| 类别 | 内容 |
| --- | --- |
| 共享层 | v123 迁移、TS 契约（`GroupDeliveryPreview*`、`GroupAssignReport`、`CaptureBatch*`）、bridge 4 个新函数 + `shelfGroupAssignMany` 返回类型、`lib.rs` 5 个命令注册、restore 计数器兜底 |
| Shelf | `lists.rs` 事务化与报告、`group_delivery.rs`（新）、`ShelfGroupDeliveryDialog.tsx`（新）、`ShelfWorkspace` 分区懒加载/未分组分页/折叠持久化、`useShelfStore` 回滚与报告归一化 |
| Capture | 高水位 `MAX(ingest_seq)`、`v2:` token、专注状态机与焦点恢复、`batch_deliver_to_shelf` + `quick_capture_batch_deliver`、`created/existing` 计数、i18n |
| Notes | `notes_capture_sources`、多来源展示与定位、追加 CAS 基线、标签补全/筛选、分类排序回滚、Shelf 弱引用对话框、i18n 87 键 |
| 测试 | Rust 12+21+62（+restore/migrations）、前端 140+18、tsc、docs-check |
| 文档 | 见 §8 |
