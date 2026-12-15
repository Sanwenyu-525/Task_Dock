# Task Dock 小说全文搜索与本地文本智能分析引擎
版本：1.1.0（2026-12-05 基线纠偏）｜状态：Proposed（设计规范，未实施；Phase 0 架构冻结已完成）｜基线：main / HEAD `7aac124`（工作区 dirty）

本专项是 `docs/novel-workspace/target-v1.1/` 的增量规范，不替代原有 00～21 文档。实施前必须逐篇合并，不得无条件覆盖。

## 文档

当前已实现的桌面范围和接口见[全文搜索当前实现](06-全文搜索当前实现.md)。其他条目保留设计与历史基线。

1. `01-总体架构与边界.md`
2. `02-全文搜索与索引设计.md`
3. `03-本地文本分析与候选确认.md`
4. `04-数据模型接口安全性能.md`
5. `05-开发路线测试与Agent提示词.md`
6. `ADR-NOVEL-013-本地文本智能引擎分层.md`
7. [Phase 0 架构冻结报告](../source-ingestion/00-Phase0-架构冻结报告-20261205.md)（2026-12-05）
8. [ADR-NOVEL-014 外部资料与正文唯一事实来源](../source-ingestion/ADR-NOVEL-014-外部资料与正文唯一事实来源.md)

## 已核对的工程基线（2026-12-05）

- 正文事实来源：`novel_chapters.content`，v58，DDL 在 `src-tauri/src/db/migrations/part_03.rs:306`；`content_sha256` 由 v116 追加。
- 章节目录由 `project_workspace/chapter_directory.rs` 分批读取摘要；正文按稳定章节 ID 单独读取。旧版无参列表保留单次 5000 条上限，完整目录使用[分页读取契约](../10-Agent与外部接口接入规范.md)。
- 小说领域实现：`commands/novel_workspace/`（目录，含 `entity_ref_writes.rs`、`gate.rs` 等）、`novel_story_planning.rs`、`novel_timeline_scene/`、`novel_arcs_threads.rs`、`novel_revisions.rs`、`novel_continuity.rs`。
- 全局搜索：`src-tauri/src/global_search/mod.rs`，当前 11 类，不含 novel；它不是小说正文全文搜索引擎。
- 知识库检索：`src-tauri/src/capability/knowledge.rs`，当前分块 LIKE，不可代替章节正文搜索。
- Rust 使用 `rusqlite 0.32` bundled；2026-12-05 探针确认 SQLite 3.46.0 且 `ENABLE_FTS5=1`，`contentless_delete=1` 可用（见 Phase 0 报告 §5）。
- 连续性检查已确立只产生带证据 Finding、不自动改写正文或领域事实的原则。
- 本文新增表、命令、算法均为目标设计，不代表已存在；HEAD 已提交最新迁移为 v125，工作树另有未提交的 v126（project_hub），下一号必须由集成负责人按届时注册表分配。

状态术语：Implemented=源码存在；Test-covered=有测试；Verified=本轮实际执行通过；Proposed=目标设计；Not-verified=无本轮证据。
