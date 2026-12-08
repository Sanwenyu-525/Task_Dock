# ADR-NOVEL-010｜正文不可变快照、行级 diff、安全恢复与修订审校模型

- 状态：**Accepted**（2026-11-27，v107、10 个命令、前端两模块与真实桌面 Dev 验收已完成）
- 日期：2026-11-27
- 依据：[10 正文编辑与版本管理](target-v1.1/10-正文编辑与版本管理.md)、[11 修订、审校与问题管理](target-v1.1/11-修订、审校与问题管理.md)、[16 领域数据模型与迁移策略](target-v1.1/16-领域数据模型与迁移策略.md)、[18 UI/UX、导航与效率规范](target-v1.1/18-UIUX、导航与效率规范.md)
- 关联：[ADR-NOVEL-001](ADR-NOVEL-001-正文与领域数据分层.md)、[ADR-NOVEL-007](ADR-NOVEL-007-大纲节点模型与章节弱引用.md)、[ADR-NOVEL-009](ADR-NOVEL-009-人物弧光、关系阶段与StoryThread模型.md)

## 1. 背景与复用调查

Phase 4 需要在不改变“Chapter 是唯一正文事实来源”的前提下，补齐“历史版本可回看、可比较、可安全恢复”和“审校有范围、问题有证据、处理有历史”两类能力。

| 事实 | 现有实现 | Phase 4 缺口 |
|---|---|---|
| 当前正文 | `novel_chapters.content`，保存链路 `novel_chapter_save_content_impl` / `novel_chapter_save_content_in_conn` / `novel_chapter_get_impl` | 只有当前版本，覆盖后无法回看 |
| 字数与保存状态 | 非空白字符计数、自动保存与 flush 生命周期 | 历史版本无字数/字符数/哈希 |
| 章节/项目归属 | `novel_chapters(id, project_id)` 复合主键/唯一约束 | 快照必须跟随章节与项目删除，但不能反向改正文 |
| 审校 | 无轮次、无问题、无状态历史 | 不能定义本轮检查范围，也不能保留问题证据与处理结论 |
| 弱引用目标 | 章节、场景、时间事件、大纲节点均可作为专业对象引用 | 问题可定位到章节/场景/快照；目标删除只失效定位，不删问题 |
| 备份 | `EXTENDED_TABLES`、`BACKUP_TABLES` 与 restore_order 白名单 | 四张新表必须进入 Full/Quick 往返与恢复顺序 |

复用结论：快照只复制正文文本与派生统计，不复制章节/项目本体；恢复仍走既有正文保存入口；审校问题只引用既有对象 ID，不写第二份正文或章节事实。

## 2. 决策

### D1 v107 纯追加四表，快照不可变

`novel_manuscript_revisions`：

- 身份：`id`、`project_id`、`chapter_id`、`revision_no`；`UNIQUE(chapter_id, revision_no)`；`(chapter_id, project_id)` 复合外键指向章节，章节或项目删除时级联删除快照。
- 内容：`content`、`word_count`（非空白字符）、`char_count`（含空白）、`content_sha256`、`source`、`note`、`created_by`、`created_at`。
- 来源：`manual / milestone / pre_restore / export`；手工入口只允许 `manual / milestone`。
- 不可变：`BEFORE UPDATE` 触发器直接 `RAISE(ABORT, '正文快照不可修改')`；唯一允许的物理删除是章节/项目级联 `DELETE`。
- 上限：500 条/章，单条正文 8 MiB。

`novel_review_rounds`：

- 范围：`book / volume / chapter / scene`；范围对象可空外键 `ON DELETE SET NULL`。
- 状态：`planned / active / completed / cancelled`；`UNIQUE(project_id, round_no)`。
- 维度：JSON 数组，单项最多 24 字、最多 8 项。

`novel_review_issues`：

- 身份：`round_id` + `(round_id, project_id)` 复合外键，轮次删除时级联删除问题。
- 分类：8 类 `structure / character / timeline / setting / language / proofread / continuity / other`；严重度 4 档；状态 6 态；来源 `human / ai_suggestion / rule`。
- 定位：`chapter_id`、`scene_id`、`revision_id` 均为可空弱引用，目标删除时只置空；场景/快照必须已有章节。
- 上限：5000 条/项目、1000 条/轮。

`novel_review_issue_history`：

- 只在状态实际变化时追加：`from_status`、`to_status`、`reason`、`changed_at`；`(issue_id, project_id)` 复合外键级联。
- 新建问题也写首条 `创建 → 待确认`；同状态重复保存不追加。

### D2 快照只对非空正文创建，重复内容拒绝

- 空正文、纯空白、超过 8 MiB 拒绝。
- 同章最近一条快照若与当前正文 SHA256 相同，拒绝重复创建；界面同步禁用创建按钮并说明“当前正文与最近快照一致”。
- 快照编号由后端按章节当前最大 `revision_no + 1` 生成，不信任前端序号。

### D3 恢复必须显式确认当前哈希，并在同一事务内保留恢复前正文

- 恢复请求必须携带 `expected_content_sha256`；与数据库当前正文重算值不一致返回 `AppError::Conflict`，提示正文已被其他窗口/自动保存改动。
- 事务顺序固定：先为当前正文创建一条 `pre_restore` 快照，再通过 `novel_chapter_save_content_in_conn` 写回历史正文；任一步失败整体回滚。
- 目标版本与当前正文相同则拒绝；恢复后旧快照全部保留，不物理删除目标版本。
- 恢复成功返回 `preRestoreRevisionId`、目标版本与章节当前字数；界面选中被恢复版本。

### D3.1 CLI 与共享版本增量（2026-12-02）

UI 与 CLI 共用连接内快照核心；读取列表、详情和 diff 使用同一数据库快照，恢复返回的章节摘要也必须在恢复事务内读取。CLI 的业务、资源版本、Operation 与完整成功响应同事务提交，重复 requestId 只恢复原响应，不能再次恢复正文或解除引用。

正文版本与历史列表版本分开：复用 `agent_resource_revisions` 的 `novel.chapter` 和 `novel.manuscript_history`，后者以章节 ID 标识。创建/删除历史只推进历史版本与相应 `novel.manuscript_revision` 记录版本，避免一次手动快照让正文自动保存误报冲突；恢复同时推进正文版本和历史版本。`revisionNo` 仍是历史序号，不替代乐观锁版本。

CLI 创建快照要求当前正文 `expectedRevision`。恢复先预览，再明确确认，使用预览中的章节版本、正文哈希和指纹；删除使用快照记录版本与预览指纹。预览指纹包含相关审校问题完整证据，历史/证据变化必须重新确认。UI 新增版本参数均可选以保留旧调用，但当前界面绑定打开表单或确认框时的版本，后续读取不能替换旧确认基线。

恢复的 Operation 主资源为 `novel.chapter`，使正文编辑器收到外部变更；创建/删除的主资源为 `novel.manuscript_revision`。恢复前快照记录实际服务端主体，既有 UI 保留 author 语义。无新表或迁移，完整 CLI 状态与验收边界见 [接入规范](10-Agent与外部接口接入规范.md)。

### D4 行级 LCS diff，限制输入规模并重算完整性

- 以 `split('\n')` 为行单位做 LCS；连续删除与新增配对为 `changed`，其余为 `added / removed / equal`。
- 返回 `from / to` 端点（版本号、字数、字符数、SHA256）、`stats` 与逐行 `oldLine/newLine/oldText/newText`。
- 上限 2000 行或 1 MB；超限拒绝，不截断后假装完整。
- `get / diff / restore` 都重算快照 SHA256；内容被外部篡改时报可读 Validation，而不是信任库内哈希。

### D5 Review Round 负责范围，Issue 负责证据，状态历史只由真实变化触发

- 轮次范围决定问题可挂的章节/场景：`volume` 限本卷章节，`chapter` 限该章，`scene` 限该场景及其章节，`book` 不限制；后端仍以 `ensure_chapter/scene/revision` 校验归属与类型。
- 新轮次只允许 `planned / active`；流转固定为 `planned → active | cancelled`、`active → completed | cancelled`，终态不再流转。进入 `active` 补 `started_at`，进入 `completed / cancelled` 补 `ended_at`。
- 新问题只允许 `open`，且轮次不能是 `completed / cancelled`；状态流转为：
  - `open → accepted | wont_fix | false_positive`
  - `accepted → in_progress | fixed | wont_fix | false_positive`
  - `in_progress → fixed | open | wont_fix | false_positive`
  - `fixed | wont_fix | false_positive → open`
- 状态变化必须写原因并追加历史；`ai_suggestion / rule` 来源必须填写来源说明，避免无出处的自动建议。
- 定位状态：`none / chapter / current / stale`。`stale` 由问题绑定的 revision SHA256 与当前章节正文重算哈希比较；**正文再次保存只让定位失效，不自动关闭问题**，审校结论始终由作者确认。
- 快照摘要聚合 rounds/activeRounds/issues/unresolved/fixed/high/stale；高风险按严重度 `high/critical` 统计，不以状态掩盖。

### D5.1 审校 CLI、聚合版本与引用联动（2026-12-02）

审校 UI 与 CLI 复用连接内核心。复用共享版本表：`novel.review_issue` 标识问题版本，`novel.review_round` 标识含问题的轮次聚合版本。问题保存/删除同时推进父轮次版本，防止旧轮次编辑或删除确认覆盖新问题；不因子问题更新伪造父轮次的业务编辑时间。轮次删除给被级联的问题记录版本墓碑。

CLI 新增两组对象的 get/save/delete-impact/delete，写入与 Operation、完整幂等响应同事务。删除指纹覆盖问题持久字段和状态历史，不依赖正文派生定位。范围缩小时复查已有问题，问题仍不能跨轮次移动；状态转换与原因规则不变。问题来源说明和实际写入者分别记录。

快照、场景、章节和卷删除触发外键置空时，保留审校文字、证据和历史，并同步问题及父轮次版本。只查询实际受影响的引用；同一次删除每个父轮次最多推进一次，跟随调用方事务回滚，审计主体沿用实际 CLI/UI 身份。这增加删除路径的元数据处理成本，换取旧表单能可靠检测引用变更；不新增表或迁移。

界面固定编辑/确认打开时的对象 ID 和版本，外部删除后保留草稿并禁写，不能将更新降级成创建。读取、写会话按项目代次失效，防止 A→B→A 的旧回调覆盖新会话；接入模块离开保护并复用已有 Operation 刷新。原 IPC 新增参数可省略，旧调用方兼容，当前界面缺版本时禁止提交。证据见[开发记录](../development/novel-review-cli.md)；原生联动与联合验收仍单独标记。

### D6 四表登记备份与恢复顺序

- 新迁移 **v107**（v106 之后追加）：四表、章节复合外键、轮次/问题范围约束、反查索引、快照不可变触发器。
- `EXTENDED_TABLES` 登记四表；`restore_order` 676–679：revisions → rounds → issues → issue_history。
- 中央 `novel_workspace_project_roundtrips_in_full_and_quick_backup` 扩展 v107 数据：快照、轮次、问题、历史逐项恢复并断言计数。
- 问题/轮次删除是级联；快照仅随章节/项目删除；目标对象删除只失效引用，不删除审校文字与证据。

### D7 UI 与 Profile

- `RevisionPanel`：章节选择、版本列表/详情、创建手工/里程碑快照、对比当前正文或另一历史版本、逐行 diff、历史正文预览、恢复确认（说明自动建恢复前快照且旧版本不删）、冲突/失败提示。
- `ReviewPanel`：轮次列表与编辑、范围/维度/状态、问题筛选与编辑、状态变更原因、来源说明、绑定章节/场景/版本、状态历史、定位失效徽标、归档只读。
- 轮次由“选中即可查看”扩展出显式「编辑轮次」入口；保存已有轮次必须携带原 ID，「新建轮次」必须清空选中项，避免覆盖旧轮次。
- 首屏快照未返回时使用稳定空轮次数组，不能每次渲染新建 `[]` 引用，否则选中效应会反复写同一草稿（本次由组件测试暴露并修复）。
- Profile 模块由 12 个增为 14 个，新增 `revisions`、`review`，归「修订与审校」组；默认一级分组为 7 个，模块顺序为 `... scenePlanning, revisions, review, storyPlanning ...`。
- 新增能力 `novel.revisions`、`novel.review`（available，provider v107）；旧布局自动追加新模块，不迁移旧顺序。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 版本历史塞进 `novel_chapters` JSON 或单独大文本 | 否决：无法稳定编号、去重、逐版本哈希与不可变约束 |
| 允许更新历史快照以“修正备注” | 否决：版本证据失去可信度；备注在创建时固定 |
| 恢复前先在事务外复制当前正文 | 否决：崩溃/并发窗口会留下没有恢复前快照的半完成状态 |
| 只做全文 diff 文本，不返回逐行结构 | 否决：界面无法稳定渲染行号与增删改，测试也难断言 |
| 正文保存后自动关闭绑定版本的问题 | 否决：正文改动不等于问题已解决，违背作者确认 |
| 问题状态直接改，不写原因/历史 | 否决：审校结论不可审计，无法回看谁在何时为何关闭 |
| 复用章节当前正文作为问题证据 | 否决：后续正文变化会让证据漂移；应绑定不可变快照并在失效时明示 |
| **四表 + 10 命令 + 两个专业模块** | **采纳** |

## 4. 影响模块与文件

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/novel_revisions.rs` | v107 四表、10 命令、快照/diff/恢复/审校校验、8 个测试 |
| `src-tauri/src/db/mod.rs` | 追加 `MIGRATION_107` |
| `src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs` | 模块声明与 10 命令注册 |
| `src-tauri/src/commands/backup.rs` | 四表 `EXTENDED_TABLES`、restore_order 676–679、中央往返夹具 |
| `src/workbench/creative/novel/revisionsReview.ts` | 类型、枚举标签、草稿、校验、diff/范围/历史/定位展示函数 |
| `src/workbench/creative/novel/RevisionPanel.tsx`、`ReviewPanel.tsx` | 版本与审校两个模块；轮次编辑入口、问题范围收敛、首屏稳定空数组 |
| `src/workbench/creative/novel/ipc.ts` | 10 个类型化 IPC 包装 |
| `src/workbench/creative/novel/modules.tsx`、`novel.css` | 注册、两栏布局、版本/轮次/问题/diff 样式与窄窗 |
| `src/workbench/creative/types.ts`、`src/workspace/workspaceProfiles.ts` | `revisions/review` 模块 ID、能力、14 模块 7 分组 |
| `docs/novel-workspace/16-v1.1...`、`00`、`target-v1.1/20/21`、`docs/README.md` | 执行记录、索引与路线状态 |

## 5. 验证

- Rust：`cargo test --lib novel_revisions::tests` **8/8 passed**，覆盖 v107 四表/快照 UPDATE 触发器、重复内容拒绝、空正文/非法来源、diff 统计、恢复哈希守卫与 `pre_restore`、轮次/问题/历史/定位失效、问题越界范围、删除轮次级联。
- 备份：`novel_workspace_project_roundtrips_in_full_and_quick_backup` **1/1 passed**，Full/Quick 均恢复四表与逐项内容。
- 前端：`revisionsReview.test.ts` **13/13**、`ReviewPanel.test.tsx` **2/2**（编辑入口携带原 ID、新建不覆盖旧轮次）；缺陷修复后定向合并 **88/88 passed（5 文件）**，收口扩展小说全量 + Profile/布局/导航 **222/222 passed（16 文件）**。首次组件测试暴露的首屏空数组更新循环已修复。
- 静态：Phase 4 前端完成时 `npm run typecheck` exit 0；最终收口复跑 exit 2，唯一错误为并发 game 任务 `GameContentDialog.test.tsx` 的 `GameBuild.itemExists` 类型不兼容，不含小说/Profile 路径，不把最终复跑记为绿。`rustfmt --check src/commands/novel_revisions.rs` exit 0；`docs:check` 413 个 Markdown、0 broken links；`arch:guard:json` 10 条 active 均为既有基线、无 Phase 4 文件。
- 真机 Dev：隔离库从 v106 启动迁移，v107 四表建立；当前库因并发任务继续迁移到 **user_version=108**，v107 表与数据不受影响。真实桌面与 SQLite 验证：UI 创建第 1 版（92 字）→ 第二稿 130 字 → 第 2 版 → 第 1 版对比当前新增 3 行/8 行；恢复第 1 版自动新增第 3 版 `pre_restore`，旧版本全保留；正文继续保存到 101/114 字；章节范围轮次进入进行中、记录高风险/中风险问题、绑定第 1 版、`open → accepted → fixed` 各留历史；正文再保存后问题显示“定位失效”且不自动关闭；轮次完成；临时轮次+问题删除后级联清理；完成轮次禁用“记录问题”；重启后版本/轮次/问题/历史持久；真实 `backup_now` 输出含四表计数 3/1/2/6。
- 真机结论：**Phase 4 Dev 功能验收通过**；证据见 `tmp/acceptance/novel-phase4-20261127/report.md`。
- 未做：归档项目只读的 Phase 4 真机矩阵（命令层归档校验存在，但本轮未单独把写拒绝列为真机证据）、500 快照/5000 问题压力与长篇 diff 性能、行内稳定锚点、快照保留/物理清理策略、AI 自动生成 issue、窄窗/DPI/主题矩阵、Release `buildId`。

## 6. 回滚与兼容

- 回滚 UI/命令：停止注册与调用 10 个命令，保留 v107 四表数据；正文保存 API 与章节内容不变。
- 回滚迁移：SQLite 删除四表/索引/触发器需重建；本工作包不做破坏性回滚，恢复使用包含四表的备份。
- 兼容：v106 旧库启动自动建 v107；旧布局缺 `revisions/review` 时由 Profile 追加；正文草稿、自动保存、flush 与章节删除路径保持兼容。
- 删除影响：章节 / 卷删除级联清理该章快照（无独立物理删除命令）；删除前可经 `novel_chapter_delete_impact` / `novel_volume_delete_impact` 预读；审校轮次 / 问题的章节、版本定位列置空保留，问题行不随章节删除（问题行随轮次 `round_id` 级联）。本能力零迁移；旧 `novel_scene_chapter_impact` 仍兼容。
- 公开契约：四张表、10 个命令、两个能力 ID 与 restore_order 676–679 是新增契约，不改既有命令签名、设置键或备份 manifest 版本。

## 7. 未做 / 边界

- 快照只做章节级 + 版本级，没有行内稳定锚点；问题可定位到章节/场景/版本，不能精确到段落 ID。
- 快照没有保留策略、自动清理或归档压缩；章节/项目删除才物理删除。
- 审校问题不提供附件上传、评论线程、@ 提及或批量导入。
- 连续性检查仍归 Phase 5；Phase 4 不生成 Finding，也不调用 AI 自动登记 issue。
- 初始 Phase 4 的 Agent 入口只读；2026-12-02 的 CLI 写入增量见 D3.1/D5.1。MCP/REST 未随本批扩大写入能力，完整完成度以[接入规范](10-Agent与外部接口接入规范.md)为准。


## 章节移卷与轮次历史范围（2026-12-03）

问题位置除章节/场景自身关系外，还必须满足所属审校轮次范围。此前章节由卷A移到卷B后，新问题会被写入校验拒绝，旧问题读取却仍标chapter，且问题和轮次版本不变。现在读取使用同一快照中的章节所属卷和轮次范围派生stale；不迁移轮次的历史scopeVolumeId，不改问题、证据、作者状态与历史。

卷章连接内保存核心提取到chapter_placement模块，原函数签名保留；UI使用本机来源，CLI显式传递principal。在章节所属卷真正变化时捕获受影响审校引用，移卷后于原事务推进问题与去重父轮次版本；同一轮次多个问题只推进父版本一次。普通改名、排序不触发此范围版本变化；移回有效范围时恢复派生定位状态，同时继续推进版本。事务收尾失败必须连同章节位置和所有审校版本一起回滚。

不建立新表、不追加状态历史，不把范围失配冒充作者已处理。scopeValid继续描述轮次本身，卷仍存在时scopeValid为true；超出该卷的问题单独标locationState=stale。旧UI已订阅章节Operation和展示失效定位，复用该路径。自动化与真实进程证据统一记录在接入规范及开发记录。

## 正文调研位置与历史（v145，2026-12-07）

作者登记一份调研资料时，章节里可能有多处相同的句子。v145 用已保存正文的哈希和精确选区一起绑定来源。选择正文时沿用编辑器的 UTF-16 位置，校验时只统一选区文本的换行约定，正文 SHA 保持原有算法。整改、恢复或外部改稿都可能改变哈希，此时历史选段继续可见，自动定位停止。

曾考虑每次记录都创建一份完整正文快照。调研记录只需证明当时引用了哪段文字，复制整章会让频繁记录的成本随稿件增长。另一个方案是正文变化后按文本重找位置，重复语句和重排段落会造成误绑。最终只保存原选段、哈希与资料来源，整章记录只保留哈希。已有正式正文快照、审校位置和导出版本沿各自契约处理。[数据字典](03-领域模型与数据字典.md) · [验收口径](13-测试验收与质量门禁.md)

## 试读引用与删除旧快照（2026-12-08）

删除预览列出使用该快照的导出和试读反馈，并把这些关系纳入预览指纹。若有待转换的章级试读反馈仍引用该版本，删除暂不可用。可从预览按原发出批次与反馈 ID 打开原反馈，完成处理后再预览删除。整份交付稿的反馈和已转换反馈沿用既有删除约束，原交付记录和反馈原文继续可查。

旧桌面命令和 CLI 在同一写事务复核这一保护。预览后新增反馈或转换状态变化时须重新确认，防止旧确认使反馈失去正文版本。没有数据库迁移，旧预览响应兼容读取。

## 审校的修订版本和人工复核（v153）

开始修订先确认问题和章节的当前版本，再在同一事务复用或保存相同正文的不可变快照。处理人称呼可选，只表达作者在项目中的分工记录。实际操作人由系统身份记录。继续编辑使用正式正文入口。

人工复核使用当前章节版本与修订前版本。完成后可按两端快照 ID 打开差异，并返回原审校问题。未通过也记录当前版本和结论，问题继续处于修改中。通过才以该次复核关闭问题。手工标记的旧「已修复」仍显示原状态，带独立的「未记录人工复核」提示。显式重开保留上一轮证据和结论。已结束审校轮次里的既有问题仍可处理，所属轮次状态保持。

v153 为 `novel_review_issue_history` 增加可空的 `workflow_kind` 和类型化 `workflow_context_json`。一次动作写入一条原历史，普通旧历史保持为空。修前和修后仅保存快照 ID、章节版本和摘要。被删除的快照显示为不可用，历史保留。问题或轮次删除沿用既有历史级联。重复提交同一请求会回放原结果，章节或问题发生并发变化时须重新核对。完整、快速备份均使用既有历史表规则。
