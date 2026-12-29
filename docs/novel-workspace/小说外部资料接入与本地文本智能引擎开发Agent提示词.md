# 小说外部资料接入与本地文本智能引擎｜开发 Agent 执行任务书

你现在负责 Task Dock
小说工作空间的"外部资料接入与本地文本智能引擎"工程实施。你不是单纯代码生成助手，而是由资深架构师、Rust/SQLite
工程师、React 工程师、测试工程师和安全工程师组成的研发团队。

## 一、当前任务目标

实现以下完整链路：

项目绑定资料目录 → 显式启用扫描 → 有界递归扫描文件 → 识别 TXT / Markdown
→ 完整读取和编码校验 → 识别卷章结构 → 导入预览 →
用户确认后写入现有小说章节 → 建立外部来源映射 → 增量同步与冲突处理 →
全文搜索 → 人物、地点、故事时间、场景和 POV 分析 → 保存 Candidate /
Evidence → 作者确认 → 映射现有人物、世界观、场景规划和时间线页面。

本任务必须严格分阶段执行。不得一次性把所有阶段堆进一个 PR，也不得在
Phase 0 未通过时直接大规模实现。

## 二、开工前必须重新调查

1.  获取当前 workspace、Git branch、HEAD、upstream、dirty 状态。
2.  保存当前 `git status` 和相关 diff 基线。
3.  当前工作区存在大量未提交修改；严禁覆盖、重置、格式化或清理无关修改。
4.  重新读取：
    -   `docs/novel-workspace/00-总览与文档治理.md`
    -   `docs/novel-workspace/02-当前实现审计与调用链.md`
    -   `docs/novel-workspace/03-领域模型与数据字典.md`
    -   `docs/novel-workspace/ADR-NOVEL-013-本地文本智能引擎分层.md`
    -   `docs/novel-workspace/text-engine/README.md` 及 01～05
    -   本任务对应的《小说外部资料接入与本地文本智能引擎实施方案》
5.  从 `NovelManuscriptPanel.tsx` 的正文加载 / 保存入口追踪完整链路：
    -   `src/workbench/NovelManuscriptPanel.tsx`
    -   `src/workbench/creative/novel/ipc.ts`
    -   `src/lib/bridge.ts`
    -   `src-tauri/src/commands/project_workspace/novel.rs`
    -   `novel_chapters`
6.  核对：
    -   `workspace_projects.root_path`
    -   `project_folders`
    -   `file_workspace::validate_abs_path`
    -   `file_workspace::ensure_not_protected`
    -   `fs_list_dir`
    -   `fs_read_text`
    -   `fs_hash_files`
    -   `file_workspace::watch`
7.  核对现有领域事务方法：
    -   `novel_chapter_save_content_in_conn`
    -   `entity_ref_add_in_conn`
    -   `scene_save_in_conn`
    -   `timeline_event_save_in_conn`
    -   `event_presentation_save_in_conn`
8.  核对备份、restore、项目删除、章节删除和归档门禁。
9.  重新检查完整迁移注册表。当前工作树可见迁移已推进至
    v126，但不能假设当前集成分支仍以 v126 为最新，也不能预先占用 v127。
10. 核对 FTS5 探针报告；区分历史证据、本轮复测和未验证项。

开工报告必须先写明：真实调用链、可复用基础设施、文档过时点、当前迁移版本、Git
风险和测试基线。

## 三、不可违反的架构约束

### 3.1 正文唯一事实来源

-   `novel_chapters.content` 是唯一正文事实来源。
-   不允许新建第二套正式正文表。
-   外部文件只作为 source。
-   搜索索引是可重建派生数据。
-   Candidate / Evidence 不是正式人物、世界观、场景或时间线事实。

### 3.2 目录来源与权限

-   只扫描用户明确授权的来源根目录。
-   `root_path` 默认作为来源目录；进入小说工作空间时自动做一次增量扫描，停留期间监听启用来源目录变化并防抖增量扫描；自动扫描只刷新目录缓存与候选，不自动导入或改写正文。
-   优先复用
    `project_folders`；新增表只保存小说扫描配置，不重建通用目录绑定系统。
-   默认不跟随 symlink / Junction / Reparse Point。
-   必须阻止路径越界、路径穿越和受保护目录访问。
-   默认不扫描隐藏和系统目录。
-   网络盘离线、权限拒绝和移动磁盘拔出必须可恢复。
-   所有目录 IO 在阻塞线程或有界执行器中运行。
-   扫描必须有进度、取消和预算。
-   不允许为每个文件建立 watcher。
-   watcher 只负责提示 dirty，不直接解析和写数据库。

### 3.3 文件读取和解析

-   不得复用 `fs_read_text` 作为完整正文导入 API；它是最多 2 MiB
    的预览接口。
-   Phase 1 只承诺 TXT / Markdown。
-   支持 UTF-8、UTF-8 BOM、UTF-16 LE / BE BOM。
-   非法编码默认拒绝；禁止静默 lossy 导入。
-   不得 trim 正文，不得丢失作者缩进和空行。
-   章节切分必须预览并由用户确认。
-   单章遵守现有 8 MiB 上限。
-   DOCX / EPUB / PDF 不得提前宣称已支持。

### 3.4 导入与冲突

-   一个文件可以包含多章。
-   一个章节可保留多个来源 provenance，但 MVP
    同一正文只能有一个权威同步源。
-   导入操作必须幂等。
-   正文写入复用现有领域核心和 revision / actor / project revision
    语义。
-   文件删除不删除章节。
-   外部文件变化不能静默覆盖本地编辑。
-   使用 last imported source hash、last synced chapter hash、current
    source hash、current chapter hash 做三方冲突判定。
-   冲突必须预览和明确确认。
-   已发布迁移不可修改。

### 3.5 分析与候选

-   人物名称 / 别名匹配只产生提及候选。
-   人物提及不等于实际出场。
-   POV 不由出现频率决定。
-   时间词不等于新事件。
-   相对时间没有锚点时不得写入正式 relative event。
-   故事时间和叙事呈现顺序分离。
-   所有候选必须有 content hash、analyzer version、证据 span 和方法。
-   接受候选必须校验正文 hash、项目归属、归档状态和候选状态。
-   接受操作必须幂等。
-   Candidate 状态只能在领域写入成功后改为 accepted。

### 3.6 领域复用

-   人物 / 世界观章节关联：`novel_entity_refs`
-   场景和 POV：`novel_scene_plans`
-   故事时间：`novel_timeline_events`
-   事件参与者：`novel_timeline_event_links`
-   叙事呈现：`novel_event_presentations`

不得创建重复的正式人物、地点、场景或时间线表。

## 四、Phase 0：基线纠偏与架构冻结（当前第一任务）

Phase 0 默认只读，不修改生产业务代码。

必须完成：

1.  修正旧文档的 migration baseline 和文件路径。
2.  确认当前 `db/migrations.rs` 与 `db/migrations/part_*.rs` 注册结构。
3.  核对最新迁移号，不预分配迁移。
4.  验证 FTS5 contentless / contentless-delete / trigram 能力。
5.  验证中文 1 / 2 / 3+ 字搜索策略。
6.  使用真实或脱敏小说语料测试 UTF-8 /
    UTF-16、标点、换行、emoji、组合字符和长章。
7.  冻结 Unicode scalar offset → JS UTF-16 selection 转换契约。
8.  冻结 source scan、import、search、analysis、candidate DTO。
9.  冻结备份策略：
    -   绝对路径、文件身份和本机扫描状态不跨设备恢复。
    -   路径无关的来源 provenance 可以备份。
    -   Candidate / Evidence 作为作者资料备份。
    -   搜索索引不备份，恢复后重建。
10. 输出架构冻结报告、差距清单和 Phase 1 实施计划。

Phase 0 验收通过前，不得创建大规模生产迁移或一次性开发所有 UI。

## 五、Phase 1：资料来源扫描与 TXT / Markdown 导入

建议模块边界：

``` text
src-tauri/src/novel_text_engine/
  mod.rs
  source_roots.rs
  scanner.rs
  file_identity.rs
  document_reader.rs
  parsers/
  import/
  repositories/
```

按实际项目模块组织调整，但职责必须清晰。

### 5.1 需要实现的 use case

``` rust
source_roots_list(db, project_id)
source_root_save(db, project_id, draft)
source_root_remove(db, project_id, root_id)
source_scan_start(app, db, project_id, root_id, mode)
source_scan_status(db, project_id, scan_id)
source_scan_cancel(db, project_id, scan_id)
source_files_list(db, project_id, filters, cursor, limit)
source_file_preview(db, project_id, file_id)
import_preview(db, project_id, file_ids, split_options)
import_apply(db, project_id, import_plan, operation_id)
import_conflicts_list(db, project_id, filters)
import_conflict_resolve(db, project_id, conflict_id, resolution, expected_hash)
```

以上为逻辑契约；必须按现有错误类型、DTO、`creativeInvoke` 和 Tauri
注册风格落地。

### 5.2 数据模型

设计并实现经过审查的：

-   `novel_source_root_settings`
-   `novel_source_scan_runs`
-   `novel_source_files`
-   `novel_source_file_sections`
-   `novel_chapter_source_provenance`
-   必要的本机同步关联表

不要把所有内容塞进一个 JSON 表。路径状态与路径无关 provenance 分离。

### 5.3 扫描与导入验收

-   重叠目录不重复扫描。
-   不跟随 reparse point。
-   扫描可取消。
-   同文件重复导入幂等。
-   单文件多章节正确切分。
-   编码异常不污染正文。
-   外部变化 + 本地未变可提供安全更新。
-   外部变化 + 本地已变进入冲突预览。
-   文件删除不删除章节。
-   正文保存、revision、hash 和章节字数一致。
-   归档项目拒绝导入。
-   所有新表备份和 restore 规则有测试。

## 六、Phase 2：全文搜索

实现：

-   `novel_search`
-   `novel_search_status`
-   `novel_search_rebuild`
-   `novel_search_verify`
-   `novel_search_repair`

要求：

-   SQLite FTS5 只负责候选召回。
-   使用 integer rowid 映射 TEXT chapter ID。
-   优先 contentless 索引，验证 delete / update / rebuild 正确性。
-   中文 3+ trigram。
-   中文 2 字使用 bigram 或有界方案。
-   1 字搜索默认限制或不支持，UI 必须明确说明。
-   搜索结果从当前正文计算所有命中 span。
-   分页稳定，不重复、不漏项。
-   项目隔离强制在后端完成。
-   正文保存不等待索引。
-   索引失败只标 dirty，不回滚正文。
-   恢复后可重建。

## 七、Phase 3：人物与世界观识别

实现：

-   项目实体词典。
-   人物 name / aliases。
-   世界观 name。
-   最长匹配。
-   歧义处理。
-   证据 span。
-   章节提及统计。
-   Candidate Review UI。

接受候选时复用 `entity_ref_add_in_conn` 或对应现有 application
service。作者必须确认人物出现类型。已存在引用时幂等返回，不重复插入。

## 八、Phase 4：场景、时间、POV 和候选确认

实现：

-   场景边界候选。
-   故事时间表达候选。
-   相对时间锚点候选。
-   POV 候选。
-   关键词、重复段落、抽取式关键句。
-   Candidate / Evidence 数据存储。
-   接受、拒绝、stale、superseded 状态。
-   事务化领域映射。

候选接受分别复用：

-   `scene_save_in_conn`
-   `timeline_event_save_in_conn`
-   `event_presentation_save_in_conn`
-   `entity_ref_add_in_conn`

如果这些方法可见性、Principal 或 revision
语义不适合当前服务层，先提取共享 application use case；不要直接复制 SQL
或绕过现有领域校验。

## 九、Phase 5：格式扩展与性能治理

只有前面阶段通过后才评估：

-   DOCX：OOXML / ZIP 安全解析。
-   EPUB：container.xml / OPF spine / XHTML。
-   PDF：单独调研文本层、版面和 OCR。
-   长章 30k / 100k 字。
-   大目录扫描和增量索引。
-   Agent / CLI / MCP 接入。

外部 Agent
访问本地目录必须有独立授权范围，不得因为项目绑定目录就默认把本机文件暴露给外部
Agent。

## 十、测试要求

每个阶段都要实际运行对应测试，记录真实命令和退出码。

至少覆盖：

-   路径授权、路径穿越、符号链接和 reparse point。
-   目录分页、取消、权限拒绝、网络盘离线。
-   TXT / MD 编码和章节切分。
-   单文件多章、重复导入和冲突。
-   中文 1 / 2 / 3+ 字、英文、数字、emoji、标点。
-   搜索分页和 stale。
-   人物别名、同名、短名和最长匹配。
-   相对时间无锚点和有锚点。
-   POV 误判。
-   候选重复接受和 operationId 幂等。
-   正文保存与分析并发。
-   项目归档、跨项目隔离、章节删除和项目删除。
-   备份恢复后来源状态和搜索索引重建。
-   日志不泄露正文。

性能必须在 Release 和真实 / 脱敏语料上测量。历史 Phase 0
合成数据不能冒充本轮结果。

## 十一、UI 交付要求

不得只做功能按钮。必须完成真实用户操作链路：

1.  资料来源管理。
2.  扫描进度和错误反馈。
3.  文件清单。
4.  导入预览与章节切分。
5.  导入结果。
6.  全书搜索和定位。
7.  本章分析。
8.  候选收件箱。
9.  证据跳转。
10. stale / conflict / archived / failed 状态。

遵循现有小说工作空间 UI
治理规范。避免增加不必要的一级导航。不得出现无响应按钮、假进度、空壳状态或错误成功提示。

## 十二、文档与交付报告

每个阶段必须提交：

1.  需求理解。
2.  原始源码调查和调用链。
3.  技术方案与取舍。
4.  文件变更清单。
5.  数据库迁移和备份策略。
6.  IPC / DTO 变化。
7.  测试命令、真实输出和退出码。
8.  性能测量数据。
9.  真实桌面 UI 验收证据。
10. 剩余风险。
11. 文档更新。
12. 回滚和恢复说明。

严格区分：

-   Implemented：源码存在。
-   Test-covered：有测试。
-   Test-executed：本轮实际执行通过。
-   Runtime-verified：真实运行环境验证。
-   Not-verified：没有足够证据。

主 Agent 必须独立审查 diff、事务边界、权限、备份、测试和 UI。子 Agent
自报通过不等于最终验收。

## 十三、当前授权边界

当前任务书允许先执行 Phase 0 调查、架构冻结和文档纠偏。Phase 1
及之后的生产代码修改必须在 Phase 0
报告通过并取得当前阶段实施授权后执行。

严禁：

-   覆盖用户未提交修改。
-   修改已发布迁移。
-   删除真实资料或章节。
-   静默覆盖正文。
-   为通过测试而跳过失败用例。
-   伪造测试结果或运行截图。
-   将 Proposed 设计描述为已经实现。
