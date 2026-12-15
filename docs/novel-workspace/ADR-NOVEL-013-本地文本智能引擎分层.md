# ADR-NOVEL-013｜小说本地文本智能引擎分层

状态：Proposed｜日期：2026-11-28

## 背景
正文事实来源为 `novel_chapters.content`。当前 global_search 不含 novel 正文搜索；knowledge search 是文档分块 LIKE。小说已有结构化人物、世界观、场景、时间线、大纲、Story Thread 和连续性 Finding，但正文与结构化资料缺少自动、可解释关联。

## 决策
1. 建立 Novel Intelligence Engine 作为小说领域本地应用服务。
2. 正文仍由 `novel_chapters.content` 持有，不建第二套正文主存储。
3. 搜索索引是可重建派生数据；分析结果按 content hash/analyzer version 追溯。
4. Candidate/Evidence 与正式领域事实分离。
5. 第一阶段只用确定性/启发式本地算法。
6. 候选接受复用现有领域 use case。
7. 搜索暂定 SQLite FTS5 混合方案，但必须先验证 bundled SQLite 和中文检索；探针失败则应用层 n-gram/倒排回退。
8. offset 统一 Unicode scalar，前端集中转换 UTF-16。
9. 分析失败不影响正文保存；旧结果标 stale。
10. 强制项目隔离、归档只读、隐私和备份规范。

## 备选
A. 复用 global_search：不作为唯一实现。全局搜索限量元数据结果不适合全书多命中和精确 offset，可未来作为入口集成。
B. 复用 knowledge search：拒绝。文档分块和章节正文在定位、版本、权限、更新语义上不同。
C. 直接 LIKE 全正文：只作为受限 fallback，不作为默认主搜索。
D. Tantivy 独立索引：第一阶段不采用，额外引入索引文件、事务、备份、修复和打包复杂度。
E. 直接调用大模型提取：第一阶段拒绝。未来模型输出仍只能作为 suggestion candidate。

## 后果
收益：正文所有权清晰；搜索/分析可独立迭代；本地工作无需模型；结果可追溯；未来 AI 复用同一契约。
成本：索引生命周期、中文短词召回、offset 映射、候选事务和迁移备份需额外工程投入。

## 未决
FTS5 跨平台能力、中文 tokenizer 质量、索引备份策略、分页 cursor、后台任务调度复用、候选 operation ledger。必须在 Phase 0 后冻结。

## 2026-12-05 补充：Phase 0 验证与冻结

- 状态更新：**Accepted（架构冻结，实施状态 planned）**；原文保留为 2026-11-28 的决策记录。
- 决策 7 已实测：SQLite 3.46.0 / `rusqlite 0.32` bundled，`ENABLE_FTS5=1`；`contentless_delete=1` 可建/删/改/integrity-check；单 trigram 对 1～2 字与 emoji 命中为 0，因此冻结为"1 字 unigram / 2 字 bigram / 3+ trigram / 1～2 位 ASCII 整词 / emoji 码点"五索引路由，FTS 只召回章节，命中位置回正文 literal 扫描。
- 决策 3/10 细化：索引独立为 `novel_index.db`（不进备份、自有连接 + WAL），主库只保留 `novel_search_jobs` 队列；原因是主库 WAL 下跨附件库不保证原子提交，且备份覆盖测试会枚举 FTS 影子表。
- 决策 8 已验证：scalar `[4,6)` 对应 UTF-16 `[5,7)`（emoji 代理对），Node 22.23.2 对照一致；证据携带 `content_hash`，哈希不符禁止跳转。
- 未决项（备份恢复、真实语料、10k 章、候选 ledger）转入 `source-ingestion/00-Phase0-架构冻结报告-20261205.md` §10 与 Phase 1 计划。
- 外部文件来源与导入所有权另立 [ADR-NOVEL-014](source-ingestion/ADR-NOVEL-014-外部资料与正文唯一事实来源.md)。

