# 05｜开发路线、测试与 Agent 执行提示词

> 执行授权：本文是领域路线与测试提示词，不构成永久开发授权。实际开发/测试必须绑定当前用户授权与当前任务分配单；审查与验收默认只读；已完成阶段不得自动重跑。

## 1. Phase 0：技术探针与架构冻结

**状态（2026-12-05）：完成，CONDITIONAL PASS。** 证据与结论见 [Phase 0 架构冻结报告](../source-ingestion/00-Phase0-架构冻结报告-20261205.md)。已确认：SQLite 3.46.0 + FTS5、contentless-delete 可删可改、五索引路由、offset→UTF-16、独立索引库可行；未确认：真实语料、10k 章、备份恢复、CI（仓库当前无 workflow）。

- 验证 Windows/MSVC release 的 FTS5 可用性（已通过；默认 GNU 工具链编不了 bundled，必须 MSVC）。
- 对比 unicode61/trigram/CJK n-gram fallback（已测：1 字 unigram、2 字 bigram、3+ trigram、ASCII 整词、emoji 码点）。
- 建立中文/英文/混合搜索样本（已建人工语料矩阵；真实语料待补）。
- 1000/5000/10000 章索引基准（1000/5000 已测；10k 与真实语料待补）。
- 追踪正文保存、修订快照、Db read/write、归档门禁、迁移、备份和删除链路（已核对）。
- 冻结 offset、索引一致性、候选状态机和 DTO（已完成）。
验收：无未验证依赖假设；不改正文存储（本轮未改生产代码）。

> 编号提示：本文的 Phase 1～5 是"文本引擎"路线（搜索→实体→场景→候选→性能）；`source-ingestion` 任务书的 Phase 1～6 是"外部资料接入"路线（扫描/导入→搜索→分析→格式扩展）。两套编号不可混用，落地时以任务书表格为准。

## 2. Phase 1：全文搜索 MVP
标题+正文检索、项目隔离、卷章过滤、上下文、精确定位、分页、增量更新、dirty、rebuild/verify/repair、搜索 UI。暂不做跨章替换。

## 3. Phase 2：已知实体识别
人物名称/别名、世界观名称、最长匹配、同名歧义、证据 span、提及统计、作者确认后建立章节引用。

## 4. Phase 3：场景/时间/关键句
分隔符场景候选、时间表达规则、关键词、重复段落、对话统计、抽取式关键句。所有结果带证据与版本。

## 5. Phase 4：候选确认与规划辅助
Candidate Inbox；接入现有场景/时间线/大纲领域用例；幂等、事务、失败恢复、候选过期检测。

## 6. Phase 5：性能与扩展
长篇优化、索引修复工具、跨章节替换单独 ADR。语义模型仅在明确授权后作为独立 suggestion source。

## 7. 测试矩阵
搜索：中文 1/2/3+ 字、英文、数字、混排、标点、emoji、通配符字面值、重复命中、分页、章节重排、索引 stale。
分析：别名、短名歧义、同名、最长匹配、场景分隔符、时间锚点、重复运行去重、analyzer version 升级、emoji/组合字符 offset。
安全：跨项目隔离、归档拒绝写、错误恢复、幂等接受、章节/项目删除、备份恢复、日志不泄露正文。
UI：旧请求保护、定位、空/错/过期状态、窄宽度、键盘、焦点恢复、编辑期间不阻塞。
性能：1000/5000/10000 章搜索 P50/P95、首次 rebuild、增量更新、极长章节分析、词典规模、DB 增长、内存峰值、取消释放。

## 8. 发布门禁
TS typecheck、Rust compile、单元/集成/前端测试、迁移升级、备份恢复、项目隔离、归档只读、索引重建修复、正文保存回归、真实桌面 UI 验收、docs-check、架构边界检查全部通过。主 Agent 必须独立检查 Agent diff。

## 9. 可直接交给开发 Agent 的执行提示词
```text
你负责 Task Dock 小说全文搜索与本地文本智能分析引擎实施。你是资深架构师、Rust/SQLite 工程师、React 工程师、测试和安全工程师组成的团队。

开始前：
1. 调查 Git branch/HEAD/dirty，不覆盖任何未提交修改。
2. 读取现有小说 v1.1 文档和本专项全部设计。
3. 从 NovelManuscriptPanel 正文保存入口追踪 bridge、Tauri command、Rust、SQLite。
4. 检查 novel_chapters v58、修订快照、归档门禁、Db、迁移注册、备份 manifest、删除链路。
5. 核对 global_search 和 knowledge search，不把它们当作小说正文搜索。
6. 实测 bundled SQLite FTS5；不能凭依赖名推断。
7. 输出调用链、差距、探针结果、风险和实施计划。Phase 0 未验收，不得直接大规模编码。

架构约束：
- novel_chapters.content 是唯一正文事实来源。
- 搜索索引是可重建派生数据。
- Candidate/Evidence 与正式领域事实分离。
- 后端强制 project scope、kind=novel、归档状态和实体归属。
- 搜索/分析不自动改正文或正式故事事实。
- 候选含 content hash、原文证据、offset、算法版本和方法。
- offset 统一 Unicode scalar，前端统一转换 UTF-16。
- 候选接受必须幂等且事务化/可恢复。
- UI、IPC、Agent 复用同一领域用例。
- 不重复建设任务、文件、知识库、Agent 权限。
- 不修改已发布迁移；迁移号由集成负责人分配。

实施：
严格 Phase 0→1→2→3→4。每阶段独立验收、可回滚。正文保存不等待分析；索引失败可重试重建；使用有界队列；SQL 参数绑定；日志不记录正文。未验证的按钮不得展示。不得覆盖用户未提交修改。

交付：
每阶段报告需求理解、源码调用链、技术取舍、文件变更、迁移/API、测试命令和真实结果、性能样本、真实 UI 验收、风险、文档和 ADR。区分 Implemented/Test-covered/Verified/Not-verified。主 Agent 独立验收，不能只采信子 Agent 自述。
```

## 10. 多 Agent 边界
Phase 0 冻结后才拆分：
- A：FTS 探针、搜索 repository 和 Rust search use case。
- B：纯 Rust 文本算法库，不改 DB/IPC。
- C：搜索与分析 UI，只消费冻结 DTO。
- 主 Agent：schema/迁移、候选确认事务、集成和独立验收。
共享文件 `db/mod.rs`、`lib.rs`、bridge 核心文件和同一领域模块只能由集成负责人协调修改。
