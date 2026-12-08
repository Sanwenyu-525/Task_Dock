# Task Dock 小说全文搜索与本地文本智能分析引擎
版本：1.0.0｜状态：Proposed（设计规范，未实施）｜基线：main / HEAD 287a3b2（调查时工作区 dirty）

本专项是 `docs/novel-workspace/target-v1.1/` 的增量规范，不替代原有 00～21 文档。实施前必须逐篇合并，不得无条件覆盖。

## 文档

当前已实现的桌面范围和接口见[全文搜索当前实现](06-全文搜索当前实现.md)。其他条目保留设计与历史基线。

1. `01-总体架构与边界.md`
2. `02-全文搜索与索引设计.md`
3. `03-本地文本分析与候选确认.md`
4. `04-数据模型接口安全性能.md`
5. `05-开发路线测试与Agent提示词.md`
6. `ADR-NOVEL-013-本地文本智能引擎分层.md`

## 已核对的工程基线
- 正文事实来源：`novel_chapters.content`，v58，定义于 `src-tauri/src/db/mod.rs`。
- 章节目录由 `project_workspace/chapter_directory.rs` 分批读取摘要；正文按稳定章节 ID 单独读取。旧版无参列表保留单次 5000 条上限，完整目录使用[分页读取契约](../10-Agent与外部接口接入规范.md)。
- 小说领域实现：`novel_workspace.rs`、`novel_story_planning.rs`、`novel_timeline_scene.rs`、`novel_arcs_threads.rs`、`novel_revisions.rs`、`novel_continuity.rs`。
- 全局搜索：`src-tauri/src/global_search/mod.rs`，当前 11 类，不含 novel；它不是小说正文全文搜索引擎。
- 知识库检索：`src-tauri/src/capability/knowledge.rs`，当前分块 LIKE，不可代替章节正文搜索。
- Rust 使用 `rusqlite 0.32` bundled；未发现明确的 FTS5 feature、Tantivy 或 jieba 依赖。不能推定 FTS5 已启用，必须先做构建探针。
- 连续性检查已确立只产生带证据 Finding、不自动改写正文或领域事实的原则。
- 本文新增表、命令、算法均为目标设计，不代表已存在。

状态术语：Implemented=源码存在；Test-covered=有测试；Verified=本轮实际执行通过；Proposed=目标设计；Not-verified=无本轮证据。
