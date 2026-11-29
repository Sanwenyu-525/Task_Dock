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
