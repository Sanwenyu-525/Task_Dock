# ADR-NOVEL-014｜外部资料接入与正文唯一事实来源

状态：Accepted（Phase 0 架构冻结，2026-12-05）｜实施状态：`planned`（Phase 1 起分阶段落地）
关联：ADR-NOVEL-001（正文与领域数据分层）、ADR-NOVEL-013（本地文本智能引擎分层）
证据：`tmp/acceptance/novel-text-engine-phase0-20261205/`、[Phase 0 冻结报告](00-Phase0-架构冻结报告-20261205.md)

## 背景

小说项目已经能绑定项目根目录与项目目录（`workspace_projects.root_path`、`project_folders`），文件工作区也能列目录、哈希、预览文本和监听目录变化。但"目录绑定成功"只是登记路径，不等于内容导入；`fs_read_text` 是单次最多 2 MiB 的预览接口，无 BOM 的非 UTF-8 数据会走 lossy 路径，不能作为正文导入 API。

同时，正文已经只有一个事实来源：`novel_chapters.content`（v58，v116 追加 `content_sha256`）。人物、世界观、场景、时间线、叙事呈现都已有正式领域表和事务内写入用例。外部资料接入如果不明确所有权，很容易长出第二套正文、第二套人物或"扫描即入库"的隐式写入。

## 决策

1. **正文唯一事实来源仍是 `novel_chapters.content`。** 外部文件只作为 source，不建第二张可编辑正文表；搜索索引是可删除、可重建的派生数据。
2. **目录绑定与扫描授权分离。** 复用 `project_folders`（`role in source/assets/documents/build/export/reference/cache/custom`）作为目录绑定事实；新增 `novel_source_root_settings` 只保存小说扫描授权与策略（只接受 `source`/`reference`/`documents` 三类角色）。项目根目录默认不扫描，必须用户显式启用。
3. **路径状态与导入来源分离。** 绝对路径、文件身份、mtime、扫描状态是本机瞬时数据，不进跨设备恢复；导入 provenance 只保存相对路径、文件名、section key 和四组哈希，可备份，恢复后要求重新绑定来源目录。
4. **导入必须复用现有正文写入语义。** 写入 `novel_volumes` / `novel_chapters` 时走 `novel_chapter_save_content_in_conn` 及既有 revision / actor / project revision 链路，不直接拼 SQL 绕过版本与归档门禁。
5. **外部变化不静默覆盖本地稿。** 用 `lastImportedSourceHash`、`lastSyncedChapterHash`、`currentSourceHash`、`currentChapterHash` 做三方判定；源变化而本地未变才提供安全更新，双方都变进入冲突预览。
6. **搜索索引采用 FTS5 contentless-delete 多索引，并独立成库。** 本机 SQLite 3.46.0 / `rusqlite 0.32` bundled 已实测 `content='' , contentless_delete=1` 可建表、可删行、可 integrity-check，且不存正文副本；普通 contentless 不支持 DELETE，因此不采用。索引放在独立的 `novel_index.db`（自有连接与 WAL），不放进主库：主库已使用 WAL（`db/bootstrap.rs:151`），附件库跨库事务在 WAL 下不保证原子提交；同时独立库可避开 `backup_registry_covers_every_schema_table` 对 FTS 影子表的强制登记，并保证索引不进入备份。章节保存只在主库写 `novel_search_jobs` 队列表（本机瞬时），由索引 worker 异步消费。
7. **中文检索按长度路由，不假定单一 tokenizer 覆盖全部查询。** 1 字 → unigram 索引；2 字 → bigram 索引；3+ 字 → trigram；1～2 位 ASCII 按整词索引；emoji 走码点索引。FTS 只负责召回章节，命中位置一律回到当前正文做 literal 扫描。
8. **候选不是正式事实。** 所有分析结果先成为 Candidate / Evidence，带 `content_hash`、`analyzer_version`、方法、置信度和 scalar 证据区间；接受时才调用既有领域用例，且必须幂等。
9. **相对时间没有锚点就不落正式事件。** "第二天""三日后"只保存为候选与原始表达；作者选定锚点后才允许创建 `time_kind='relative'` 的 `novel_timeline_events`。
10. **迁移与备份按现有机制登记。** 不修改已发布迁移；2026-12-05 核对：HEAD `7aac124` 已提交最新 v125，工作树另有未提交的 v126（project_hub，属并行任务）；下一号由集成负责人按届时注册表分配，不预设。主库新表必须登记 `BACKUP_TABLES`；来源路径、扫描状态、搜索队列登记为 `is_local_transient_table`（写空 section）；provenance、冲突、候选与证据正常备份。索引库不进备份，恢复后整体重建。

## 备选与否决

- **新建第二套正文表**：否决。会造成双写、diff 与修订语义分裂。
- **扫描目录即自动建章**：否决。误切章、重复文件和用户既有正文都会被破坏。
- **把 `fs_read_text` 直接当导入 API**：否决。2 MiB 截断 + lossy 解码会破坏正文与哈希。
- **单 trigram 索引覆盖全部查询**：否决。实测 1～2 字与 emoji 命中为 0。
- **无界 `LIKE` 全文扫描作为默认**：否决。10k 章历史探针已测到 342 ms 无命中扫描，且不可取消。
- **把 `novel_chapters` 直接做 FTS5 external-content**：否决。`novel_chapters.id` 是 TEXT，FTS5 需要整数 rowid；必须经 `novel_search_documents` 映射。
- **云端模型参与首期分析**：否决。首期全本地；未来接入需独立授权、内容预览与撤销。

## 后果

- 收益：正文所有权单一；外部资料可追溯、可撤销；索引可重建、不复制正文；分析结果可解释、可拒绝、可过期；Agent/CLI 未来复用同一 application use case。
- 成本：需要维护五类索引与路由、三方冲突状态、候选/证据生命周期、路径与 provenance 两套模型；扫描、解析、索引都要有预算与取消。
- 风险：真实长篇语料的索引体积与查询延迟仍需 Phase 1 复测；FTS 虚表无外键，章节/项目删除必须显式清理索引并 verify；编码误判与错误切章只能靠预览与确认兜底。

## 未决（Phase 1 前/中补齐）

真实小说语料（脱敏）检索矩阵、备份 restore 后 rebuild/verify、项目删除与章节级联的索引清理、冲突表保留策略、候选指纹去重规则、UI 证据跳转的窄宽度验收。
