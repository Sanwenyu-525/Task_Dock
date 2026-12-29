# 10｜Agent / CLI / MCP / REST 接入规范

固定业务基准 **79 项**与增量辅助读取 **3 项**保持既有 CLI 接入，外部资料另提供 **14 项** CLI-only 动作。运行时操作总数以对应二进制的 `domain ops` 为准；验收证据集中记录在[测试验收与质量门禁](13-测试验收与质量门禁.md#外部资料-14-项-cli-的候选集成)。

命令、来源目录权限与跨进程确认/取消见[外部资料实现说明](source-ingestion/01-外部资料扫描与导入实现-20261205.md#cli-接入)。CLI 按同一操作注册表识别资料写入并记录项目和资源；已打开的资料窗口据此刷新来源、扫描和章节。读取与导入预览不产生写操作记录。桌面 IPC 与 CLI 复用同一资料业务逻辑，保留已有草稿和项目隔离规则。

概览订阅目标、卷章、人物、设定以及故事企划、大纲、剧情线、时间线的已提交操作；CLI提交后通过既有统一操作同步重读，暂停期间的补读仍复用公共机制。默认展开与手动卷切换的竞态及验证边界见[开发记录](../development/novel-story-planning-cli.md)。

## 1. 架构原则

小说 Agent 接入复用公共 Agent Access Layer，不创建第二套小说 Agent 身份、权限、会话或审计系统。领域适配器位于 `src-tauri/src/agent_access/domains/novel.rs`；MCP 定义在 `domain_mcp.rs`；导入路径在 `domain_import.rs`；底层复用 `novel_workspace.rs` 和 `project_workspace.rs` 的领域函数。

### 人物势力归属

人物详情和列表保留 `faction` 文字，附加 `factionEntryId` 与读取时的 `factionEntryName`。普通人物保存在顶层、调研采纳保存在 `draft` 中接受可选 `factionBinding`。传 `{"entryId":"势力ID"}` 绑定，传 `{"entryId":null}` 解除。省略时沿用旧调用语义，已有文字未改则保留当前归属；新建或改写阵营文字时，只对同一作品内的唯一匹配建立关系。空对象、跨项目及非势力目标会被拒绝。仍使用原版本和请求幂等契约。

人物成员列表可与关键词和分页组合。桌面 `novel_character_list` 和 REST 使用 `factionEntryId`，CLI 使用 `--faction-entry-id`，MCP `taskdock_novel_list_characters` 使用 `faction_entry_id`。原有桌面 `faction` 文字筛选保留。删除预览的 `impact.factionMembersDetached` 为待解除的成员数。兼容性为 Breaking Change: No。

### 试读历史原稿

`novel_beta_read_original_get({projectId,roundId,chapterId})` 是桌面只读 IPC，归档项目可用。由试读轮次解析实际交付批次，返回 `exportId`、原章标识/章名、快照 ID、版号及摘要。`chapterState` 为 `active | merged | deleted`，可携带现章名与合章目标 ID。成功时 `readFrom` 为 `snapshot` 或 `export_file`；无法校验正文时保留元信息并返回 `content=null` 及 `unavailableReason`。原问题来源读取追加原章、快照与摘要字段。章卷删除预览的 `impact.weakInvalid.pendingBetaFeedback` 为未转章级反馈数。旧调用兼容（Breaking Change: No）。

## 2. 已观察到的 operation/tool

本机恢复稿桌面 IPC `novel_manuscript_recovery_{list,get,write,clear,clear_saved}` 只服务本机正文编辑器。列表只返回元数据，预览和清除校验记录序号，写入及清理校验项目、章节和窗口会话。`clear` 只用于作者明确丢弃；保存后或相同恢复稿自动清理调用 `clear_saved`，要求 `expectedFormalSha256`、`expectedRecoverySha256` 与 `expectedSequence`，在数据库 IMMEDIATE 写事务内重新核对实际两份正文及 SHA-256，逐字一致才清理，否则保留恢复副本并提示重新审阅。外部 Agent 继续沿用正式稿的查询、受版本保护的写入和不可变交付清单。现有 CLI/MCP/REST 请求与响应兼容（Breaking Change: No）。

建库时检索到：
- `novel.chapter.list` → `taskdock_novel_list_chapters`
- `novel.chapter.get` → `taskdock_novel_get_chapter`
- `novel.chapter.content.read` → `taskdock_novel_get_chapter_content`
- `novel.chapter.content.update` → `taskdock_novel_update_chapter_content`
- `novel.character.list` → `taskdock_novel_list_characters`
- `novel.worldview.list` → `taskdock_novel_list_worldview`
- `novel.ref.list` → `taskdock_novel_list_entity_refs`

这不是完整能力矩阵。人物/关系/世界观/章节引用 CRUD 是否覆盖 CLI/MCP/REST/import，必须逐项审计 registry 和入口注册。

## 3. 统一写入要求

- Agent 身份来自 Agent Access principal。
- 资源授权限定到指定 project。
- 项目 kind 必须为 novel。
- 归档项目拒绝写入。
- 正文更新复用统一领域函数，不得自行 SQL。
- 写操作支持幂等请求/操作记录。
- 并发更新应使用 expectedRevision/更新时间前置条件；当前接口若不支持，明确登记缺口。
- 领域写入和 operation 提交标记应在同一事务。
- MCP/REST/CLI 错误语义一致，不泄露其他项目是否存在或其 ID。

## 4. 正文 Agent 写入协议

1. 读取目标章节并确认 projectId/chapterId。
2. 明确全量替换、追加或局部编辑语义。
3. 读取当前 revision/updatedAt。
4. 写入前检查授权和归档状态。
5. 要求 expectedRevision 或等价冲突保护。
6. 写入后回读确认。
7. 记录操作摘要，不记录完整正文。
8. 冲突返回 conflict，不覆盖 UI 新稿。

若当前接口缺 revision 前置条件，先补协议，不允许 Agent 用最后写入者胜出覆盖用户正文。

## 5. 禁止事项

- 不越过项目资源授权。
- 不跨项目引用章节/人物/设定。
- 不绕过领域服务写生产数据。
- 不未经授权导出整本小说。
- 不在日志/错误/trace 输出正文。
- 不把 planned AI 辅助声明为可调用。
- 不自动删除卷/章/人物等破坏性数据，除非有明确授权和二次确认。

## 6. CLI 接入清单与验收

### 写作活动与日历

v147 候选支持 `taskdock novel writing-activity get --project-id ID [--month YYYY-MM]`。返回当前设置、当前本地日期、所选月的净增和保存次数，以及连续写作天数。桌面与 CLI 读取同一份活动历史。

`settings-save` 接受 `{enabled,timezone}`，`clear-preview [--date YYYY-MM-DD]` 返回指定日期或整书的记录数量与确认指纹。使用 `clear` 提交 `{date?,previewHash,confirm:true}`，日期范围须与预览一致，记录变化后需重新预览。两条写命令使用 `--payload` 或 `--payload-file`，可指定 `--request-id`。本机成功回执在有效期内重放，注册 Agent 沿用公共请求缓存。项目授权和归档状态由接入层与领域共同验证。既有 CLI 正文更新保留原行为，写作统计的记录来源为桌面正文保存。

### TXT 版本导出增量

新增 `novel_export_create/list/get` 三个 IPC，对应 `taskdock novel export create/list/get` 与 `novel.export.create/list/get`。全书范围、确认载荷、项目授权、受管输出路径、历史响应和同请求重放规则见[CLI 规范](../agent-workspace/cli-specification.md#小说-txt-版本导出2026-12-06)。创建同一事务固化各章版本、TXT 与导出清单；不接受调用方文件路径。IPC 复用相同核心，文件工作在阻塞线程执行。另有 UI 专用 `novel_export_open({projectId,exportId})`，按已登记记录验证路径与文件后交给默认文本编辑器，不开放 CLI 开窗或任意路径访问。

本增量独立于下方 79 项固定业务基准和既有 36 场景验收；新增回归位于 `src-tauri/src/agent_access/cli_novel_export_tests.rs`。当前实现与验证由本轮导出专题同步，既有验收结论不自动证明本增量通过。

目标：桌面现有小说业务全部具备可发现、可授权、可验证的 CLI 链路，不以部分基础读写作为完成条件。
基准固定为2026-11-29启动接通任务时的79项小说IPC业务；下表用于逐项追踪业务覆盖，CLI 与 IPC 不要求一对一同名。
通用项目、事项、任务关联和设置使用已有公共 CLI，并纳入桌面联合验收。出版导出、写作日历和计划中的 AI 辅助另由各专题跟踪。

写入验收统一要求：项目授权与归属、归档只读、版本前置条件、requestId 幂等、Operation 与业务同事务、UI 修改后冲突检测、失败回滚；删除/恢复/覆盖还须明确确认与影响预览。
真实 CLI 隔离数据调用与回读、注册 Agent 权限负例、并发与重放均通过后才标为已验证。

2026-12-06 完成本清单的 CLI 接通及联合验收。独立 Windows Dev 桌面的 36 个场景全部通过，覆盖下表的写入、版本冲突、破坏性操作确认，以及公共项目、事项、关联与设置。证据及复跑命令见[桌面联合验收记录](../development/novel-story-planning-cli.md#可复跑的桌面联合验收)。正式安装包行为未执行。

| 既有业务入口 | CLI 对应 / 当前进度 |
|---|---|
| `novel_character_arc_snapshot` | `arc snapshot`。真实 CLI 和 WebView2 核对弧光、节点和关系阶段的外部写入与删除后的归属记录。 |
| `novel_character_arc_save` | `arc save`。真实 CLI 和 WebView2 验证外部新建弧光在当前人物列表出现。 |
| `novel_character_arc_delete` | `arc delete-impact/delete`。真实 CLI 和 WebView2 验证新增节点使旧确认失效，重新预览后删除两个节点。 |
| `novel_character_arc_node_save` | `arc-node save`。真实 CLI 和 WebView2 验证外部新建节点在已打开的弧光中出现。 |
| `novel_character_arc_node_delete` | `arc-node delete-impact/delete`。真实 WebView2 确认删除，独立 CLI 回读弧光保留。 |
| `novel_relation_stage_save` | `relation-stage save`。真实 CLI 和 WebView2 验证外部新建阶段显示在所属关系下。 |
| `novel_relation_stage_delete` | `relation-stage delete-impact/delete`。真实 WebView2 确认删除，独立 CLI 回读所属人物关系保留。 |
| `novel_story_thread_snapshot` | `thread snapshot`。真实 CLI 与桌面验证已打开的线索列表接收外部写入，CLI 回读旧确认被拒和新确认删除的结果。 |
| 同一快照的章节位置读取 | `thread snapshot --project-id ID --chapter-id ID` 查本章直接关联及章内场景关联。改用 `--link-id ID` 查某条关联当前所属章。两参数互斥。桌面传 `chapterId` 或 `linkId` 时返回 `{locations:[{threadId,threadTitle,threadKind,status,linkId,role,targetType,targetId,targetName,chapterId}]}`。失效链接返回空数组，章节范围须为本项目现行章。无筛选参数时仍返回原全量快照。Breaking Change: No。 |
| `novel_story_thread_save` | `thread save`。真实 CLI 和 WebView2 验证外部新建、桌面旧草稿拒绝、采用新版后的桌面保存与 CLI 回读。 |
| `novel_story_thread_delete` | `thread delete-impact/delete`。真实 CLI 和 WebView2 验证同一影响指纹，关联目标变化后拒绝旧确认，重新预览后删除线索并保留章节正文。 |
| `novel_story_thread_links_set` | `thread links-set`。真实 CLI 设置一条章节关联，桌面删除预览显示该关联；完整替换和长载荷另有真实 CLI 验证。 |
| `novel_continuity_snapshot` | `continuity snapshot`。真实 CLI 与桌面核对导入的问题、桌面规则运行结果及处理后的历史。 |
| `novel_continuity_run` | `continuity run`。真实 WebView2 执行全书「线索没有设置位置」检查，独立 CLI 回读规则、范围、已完成状态和命中问题。 |
| `novel_continuity_finding_update` | `continuity-finding update`。真实 WebView2 驳回 CLI 导入的问题，独立 CLI 回读下一版、驳回状态和作者理由。 |
| `novel_continuity_finding_delete` | `continuity-finding delete-impact/delete`。真实 CLI 与 WebView2 核对终态限制和影响计数，驳回后确认删除两条证据及两条历史，正文保留。 |
| `novel_continuity_ai_import` | `continuity ai-import`。真实 CLI 已验证大批量导入，真实 WebView2 已验证已打开的面板显示导入结果。 |
| `novel_chapter_delete_impact` | `chapter delete-impact`。真实 CLI 与 WebView2 验证预览区分永久删除和审校引用解除。 |
| `novel_volume_delete_impact` | `volume delete-impact`。真实 CLI 与 WebView2 验证旧卷内章节数与重新预览后的最新章节数。 |
| `novel_manuscript_revision_list` | `revision list`。CLI 与桌面版本列表同时确认恢复前快照出现，过期恢复期间历史数量保持。 |
| `novel_manuscript_revision_get` | `revision get`。真实 CLI 返回历史快照全文，独立 Windows 桌面「查看全文」显示相同内容。 |
| `novel_manuscript_revision_create` | `revision create`。独立 CLI 创建历史快照后，真实桌面已打开的版本列表显示并可选中该快照。 |
| `novel_manuscript_revision_diff` | `revision diff`。真实 CLI 和独立 Windows 桌面对比历史快照与当前正文，核对修改行及变化计数。 |
| `novel_manuscript_revision_restore` | `revision restore-impact/restore`。真实 CLI 与 WebView2 验证新正文和新审校关联均会拒绝旧确认，重新预览后生成恢复前快照。 |
| `novel_manuscript_revision_delete` | `revision delete-impact/delete`。真实 CLI 与 WebView2 验证新增审校引用后拒绝旧确认，重新预览后只解除引用，保留最新快照、正文和证据。 |
| `novel_review_snapshot` | `review snapshot`。真实 CLI 与桌面核对外部新增的轮次和问题、旧删除确认与重新确认后的列表。 |
| `novel_review_round_save` | `review-round save`。真实 CLI 已验证聚合版本、范围收窄与原子响应，真实 WebView2 已验证新建轮次自动出现。 |
| `novel_review_round_delete` | `review-round delete-impact/delete`。真实 CLI 与 WebView2 验证新增审校问题会拒绝旧确认，重新预览后同时删除轮次及预览中的两条问题，正文保留。 |
| `novel_review_issue_save` | `review-issue save`。真实 CLI 已验证状态历史、共享版本与父轮次联动，真实 WebView2 已验证新建问题自动出现。 |
| `novel_review_issue_delete` | `review-issue delete-impact/delete`。真实 WebView2 确认删除一条问题及其两条状态历史，独立 CLI 回读轮次和同轮其他问题保留。 |
| `novel_story_planning_snapshot` | `planning snapshot`。真实 CLI 与桌面核对大纲和剧情线的外部创建、双向保存及节点关联解除。 |
| `novel_story_brief_save` | `brief get/save`；共享版本、冻结重放、长梗概文件与真实进程通过，原生概览已验证自动接收 CLI 修改 |
| `novel_story_brief_save_with_adoptions`、`novel_story_brief_adoptions_list`、`novel_story_brief_adoption_note` | 对应 `brief save-with-adoptions`、`brief adoptions`、`brief adoption-note`。独立 CLI 还可通过 `brief source-notes/source-note` 读取本书已关联且授权的笔记。旧 `brief save` 更新企划文字时保留既有来源记录。Breaking Change: No。 |
| `novel_outline_node_save` | `outline save`。真实 CLI 和 WebView2 验证外部新建节点带剧情线关联，桌面改名及 CLI 回读。 |
| `novel_outline_node_delete` | `outline delete-impact/delete`。桌面预览并确认子树和剧情线关联的影响，独立 CLI 回读已删除子节点及保留的其他节点、剧情线和正文。 |
| `novel_outline_node_move` | `outline move`。真实 CLI 将节点换到另一父级，已打开的桌面大纲树更新归属。 |
| `novel_outline_reorder` | `outline reorder`。真实 CLI 和桌面双向保存同级节点顺序，核对聚合版本。 |
| `novel_plotline_save` | `plotline get/save`。真实 CLI 和 WebView2 验证外部新建与桌面改名回读。 |
| `novel_plotline_delete` | `plotline delete-impact/delete`。真实 CLI 验证完整关联指纹和弱引用保留，真实 WebView2 验证影响计数、桌面确认、节点解绑及正文保留。 |
| `novel_plotline_reorder` | `plotline reorder`。真实 CLI 调整顺序后桌面自动刷新，从桌面重新排序后 CLI 回读下一版。 |
| `novel_outline_node_plotlines_set` | `outline plotlines-set`。桌面显示 CLI 设置的关联，桌面再勾选一条剧情线后 CLI 回读。 |
| `novel_timeline_snapshot` | `timeline snapshot`。真实 CLI 从快照取得时间线版本并修改事件，已打开的桌面时间线显示新标题。 |
| `novel_timeline_event_save` | `timeline-event save`；真实 CLI 已验证，真实 WebView2 已验证时间线接收外部修改 |
| `novel_timeline_event_delete` | `timeline-event delete-impact/delete`。独立 Windows 桌面拒绝新增关系前打开的旧确认，刷新后可预览最新影响，确认后保留关联事件和正文。 |
| `novel_timeline_relation_save` | `timeline-relation save`。真实 CLI 为当前事件新增的关系进入已打开时间线的最新删除预览，并改变聚合版本。 |
| `novel_timeline_relation_delete` | `timeline-relation delete-impact/delete`。桌面预览并确认单条关系删除，独立 CLI 回读两端事件保留。 |
| `novel_timeline_event_links_set` | `timeline-event links-set`。真实 CLI 设置事件参与人物，桌面实时显示并可解除，CLI 回读最新关联。 |
| `novel_event_presentation_save` | `event-presentation save`。真实 CLI 创建呈现后，独立 Windows 桌面在事件和场景的删除预览中计入该呈现。 |
| `novel_event_presentation_delete` | `event-presentation delete-impact/delete`。桌面预览并确认单条呈现删除，CLI 回读事件和正文保留。 |
| `novel_scene_planning_snapshot` | `scene snapshot`。真实 CLI 从快照取得场景版本并修改场景，已打开的场景列表显示新标题。 |
| `novel_scene_save` | `scene save`。真实 CLI 与 WebView2 验证外部修改和移章，叙事呈现随迁，原审校定位与连续性范围提示失效，证据和作者状态保留。 |
| `novel_scene_delete` | `scene delete-impact/delete`。真实桌面确认影响后删除场景，独立 CLI 回读叙事呈现、审校证据和原章节正文保留。 |
| `novel_scene_reorder` | `scene reorder`。独立 CLI 调整整组顺序，已打开的场景列表自动更新，桌面调整后由 CLI 回读顺序和下一版版本。 |
| `novel_scene_links_set` | `scene links-set`。真实 CLI 设置场景参与人物，桌面实时显示并可解除，CLI 回读场景保留。 |
| `novel_scene_chapter_impact` | `chapter delete-impact` 的 `impact.cascade.scenes` / `presentations`。真实 CLI、旧 WebView2 IPC 和当前章节删除预览均返回相同计数，删除后保留事件及其他章节正文。 |
| `novel_character_list` | `character list`；2026-12-05 新版真实 CLI 复验通过 |
| `novel_character_get` | 新增 `character get`；分发/项目隔离/注册 Agent 权限及真实外部进程回读通过 |
| `novel_character_save` | `character save --payload JSON`。真实 CLI 创建人物后，桌面可搜索并选择该人物，随后显示 CLI 为其创建的弧光；局部更新、版本和幂等另有真实 CLI 验证。 |
| `novel_character_delete` | `character delete-impact/delete`；真实 CLI 与原生强关联清理通过，正文及弱引用保留 |
| `novel_character_relation_list` | `novel relation list/get`；真实 CLI 与隔离后端已验证 |
| `novel_character_relation_save` | `novel relation save`；真实 CLI 与隔离后端已验证 |
| `novel_character_relation_delete` | `novel relation delete-impact/delete`。独立 Windows 桌面验证预览后新增关系阶段会阻止旧确认，重新确认后删除关系及阶段，保留人物档案。 |
| `novel_worldview_list` | `worldview list`；2026-12-05 新版真实 CLI 复验通过 |
| `novel_worldview_get` | 新增 `worldview get`；分发/项目隔离/注册 Agent 权限及真实外部进程回读通过 |
| `novel_worldview_save` | `worldview save --payload JSON`；真实 CLI 与原生界面双向版本流通过 |
| `novel_worldview_delete` | `worldview delete-impact/delete`；真实 CLI 通过，原生验证章节引用清理、场景与事件地点解绑及正文保留 |
| `novel_entity_ref_list` | `ref list`，指定章节用 `ref snapshot --chapter-id`；新版真实 CLI 复验通过 |
| `novel_entity_ref_add` | `ref add`。真实 CLI 添加人物和设定引用，桌面本章资料可展开人物引用并保存备注。 |
| `novel_entity_ref_update` | `ref update`；真实 CLI 与原生冲突回归通过，草稿保留、明确放弃以及双向版本流已验证 |
| `novel_entity_ref_delete` | `ref delete-impact/delete`。真实 CLI 查看解绑影响，桌面解除单条人物出场引用，CLI 回读人物档案、同章其他引用及正文保留。 |
| `novel_entity_ref_reorder` | `ref reorder`。CLI 与已打开的本章资料双向核对同组人物的完整顺序和版本。 |
| `novel_overview_stats` | `overview stats`。真实 CLI 与桌面核对章节统计、字数目标及清除后的状态。 |
| `novel_project_goal_save` | `goal save --payload JSON`。桌面保留 CLI 更新前的字数草稿并拒绝旧保存，重新读取后可更新与清除，独立 CLI 回读最新版本。 |
| `novel_volume_list` | `volume list`。独立 CLI 回读卷列表，与真实桌面的卷章树和确认删除后的状态一致；分页另有真实 CLI 验证。 |
| `novel_volume_save` | `volume save --payload JSON`。已打开的桌面章节树显示独立 CLI 新建的卷，卷菜单可打开影响预览。 |
| `novel_volume_delete` | `volume delete`。真实 CLI 与 WebView2 验证新增章节会使旧确认失效，重新预览确认后级联删除且其他章正文保留。 |
| `novel_chapter_list` | `chapter list`；2026-12-05 新版真实 CLI 复验通过 |
| 同一 IPC 的完整目录读取 | 正文、版本和选章导出在首批传 `{limit:1000,offset:0,directorySnapshot:true}`，同一读事务返回章节摘要、完整有序的 `volumes` 和不含首批的 `pageTokens`。续页使用相同 limit、对应 offset 和 `expectedPageToken`。页内章标识、归属、标题、排序或总数不符时报 `directory_snapshot_stale`，整轮重读。正文自动保存独立于目录位置。旧无参 IPC 保留前 5000 条与截断标志，原 CLI 分页契约兼容。Breaking Change: No。 |
| `novel_chapter_get` | `chapter get / content`；新版真实 CLI 复验通过 |
| `novel_chapter_goal_save` | `chapter goal-save --project-id ID --payload JSON`。输入 `{id,targetWords,expectedRevision}`，从章节摘要取 `goalRevision` 作为预期版本，传 0 字清除目标。成功返回章节摘要和正文版本 `revision`。CLI Operation `novel.chapter_goal.save` 携带独立的目标版本，已打开的正文据此刷新目标。新增 IPC 与 CLI 操作，Breaking Change: No。 |
| `novel_chapter_save` | `chapter save --payload JSON`。独立 CLI 新建的章节显示在已打开的桌面章节树，并正确改变卷删除预览；改名、移动和排序另有真实 CLI 验证。 |
| `novel_chapter_save_content` | `chapter update-content`；新版真实 CLI 写入、回读与旧版本拒绝通过 |
| `novel_chapter_delete` | `chapter delete`。真实 CLI 与 WebView2 验证章节删除解除审校定位，问题、证据及其他章正文保留。 |

### 当前验证记录

2026-11-29：领域定向 8 项通过；注册 Agent CLI 详情读取权限定向 1 项通过（无项目授权、无 projects.read、授权成功）。均为隔离内存数据库测试，未替代真实外部 CLI 进程验收。小说操作注册现为 9 项，其中新增两项仅声明 CLI；MCP/REST 未扩展这两项。完整任务仍在进行中。

### 人物/世界观写入增量（2026-11-30，原生联动待验）

- 输入为 camelCase JSON，拒绝未知字段；创建人物需要 name，创建设定需要 kind/name；更新需 id 与 expectedRevision，未传字段保留原值。
- 详情读取新增 revision，供后续更新使用。UI 保存与 Agent 保存共享同一事务内业务核心，UI 也推进版本，避免时间戳未变化时漏检冲突。
- 注册 Agent 复用公共幂等封装、权限与 Operation 守卫；本机未注册身份沿用公共框架的本地事务语义，不能宣称支持跨进程幂等重放。
- 自动化：小说 Rust 回归 118 项通过；注册 Agent CLI 分发专项 2 项通过，覆盖创建/局部更新、重复请求、请求内容冲突、过期版本、归档禁写与 Operation 资源归属；真实 CLI 二进制构建及独立进程专项 1 项通过：注册令牌、创建/回读/更新、跨进程重放、冲突退出码 5、跨项目及撤权后退出码 6。
- 桌面人物/世界观面板复用 `useAgentOperationsStore` 的已提交记录合并刷新，不新增轮询；编辑或隐藏期间停订阅，恢复补读。人物仅回填干净草稿；世界观从最新详情建立编辑基线。组件与订阅回归 69 项通过，尚未替代原生桌面验收。
- 类型检查：人物/设定批次当时被文件列表模块错误阻断；卷章增量时在当前共享代码上重跑 `npm run typecheck` 已通过。历史失败不再代表当前状态。
- 证据日志：`tmp/acceptance/novel-cli-completion/` 下 `novel-rust-tests-20261130.log`、`novel-object-cli-tests-20261130.log`、`real-cli-process-tests-20261130.log`、`object-ui-tests-20261130.log`（本地临时证据，不提交数据库或令牌）。
- 尚未验收：原生桌面已打开面板的数据刷新、全部其他矩阵行。不能把这些写入入口标为完整链路通过。

### 卷/章节元数据增量（2026-11-30，原生联动待验）

- 新增 CLI-only 操作：`novel.volume.list/get/save`、`novel.chapter.save`，该批注册总计 15 项；后续删除增量见下节。
- `volume get --volume-id ID` 和列表返回 revision。创建使用 title，更新携带 id/expectedRevision；未传字段保留，sortOrder 沿用原有非负校验。
- `chapter save` 创建/更新元数据，返回摘要与 revision，不读取或覆盖正文。`volumeId` 未传保留原卷，显式 null 移出卷，字符串移动到指定同项目卷；标题和顺序可局部更新。
- UI 与 CLI 共用事务内保存核心，UI 更新卷/章节时推进共享版本；章节元数据保存的回读也移入同一事务，业务与回读失败一同回滚。Breaking Change: No（新增 CLI 入口，Tauri IPC 签名和数据库结构不变）。
- 正文面板复用统一提交订阅刷新卷章树和干净正文；请求期间开始编辑则丢弃外部回读，保留草稿。刷新桥修正为普通 UI 编辑结束不再无条件重载；暂停期间只有操作记录变化才保守补读一次（包括相关提交可能已被挤出最近窗口的情况），可见期间仍按项目/资源类型过滤并去重。
- 当前小说 Rust 完整回归 124 项通过、1 项真实进程专项默认忽略（必须另行显式执行）；包括新建/局部更新/移出卷、版本冲突、跨项目卷拒绝、归档禁写及事务收尾失败后业务/版本/Operation 回滚。前端六文件 122 项、全项目 TypeScript 检查和文档严格检查通过；拆分后全部 CLI 测试组 22 项通过、用法测试 1 项通过；重建 CLI 后显式运行独立进程专项 1 项通过，覆盖人物/设定/卷/章的创建、更新、回读、跨进程重放、冲突退出码与项目权限负例。暂存区强制规模检查无新增债务、无旧大文件净增长；原生联动仍未验收。

#### 本批模块边界调整

为避免继续扩张既有大文件，卷查询/保存事务核心移至 `commands/project_workspace/novel_volumes.rs`，父模块保留原函数路径；小说 CLI 分发移至 `agent_access/domain_cli_novel.rs`，写操作分类移至 `agent_access/cli_write.rs`，小说注册清单移至 `domains/novel/operations.rs`。正文诊断独立到 `workbench/manuscriptDiagnostics.ts`，外部刷新测试独立成文件，编辑状态仍由正文组件唯一持有。

这些调整不改变公开 IPC/CLI 路径，不新增框架或依赖。相对本批起点，CLI、领域分发、小说领域父模块、项目命令父模块、正文组件均净减少行数；新增独立模块均低于 400 行。历史大文件仍需后续按职责拆分，本次没有将报告模式退出码 0 视为全仓规模治理通过。

本批证据位于 `tmp/acceptance/novel-cli-completion/structure-*-20261130.log`：`all-cli-tests`、`novel-regression`、`cli-usage-tests`、`cli-build`、`real-cli-tests`、`ui-tests`、`typecheck`、`docs-check`、`size-staged`；均为本地临时证据，不提交用户数据。

### 卷/章安全删除增量（2026-11-30，原生联动待验）

新增 CLI-only 操作 `novel.chapter.delete_impact/delete`、`novel.volume.delete_impact/delete`，当前共 19 项操作；79 业务基准中新增删除相关 4 行；既有 scene_chapter_impact 只读取同一聚合中的 scenes/presentations，也由章预览覆盖，当前 61 行仍待接通。Breaking Change: No（新增入口，无迁移，既有 Tauri 签名不变）。

1. `chapter delete-impact --project-id ID --chapter-id ID` / `volume delete-impact --project-id ID --volume-id ID` 返回 target（含 revision）、impact、卷内章节摘要及 previewHash，均无正文。
2. `chapter delete --project-id ID --payload JSON` / `volume delete ...` 必须包含 id、expectedRevision、previewHash、confirm=true。注册 Agent 仍携带 requestId（全局 `--request-id`）。
3. 授权、资源归属、归档禁写在写事务内检查；重新读取目标、影响计数和卷内章节身份/版本后核对哈希。章节正文或卷成员变化后必须重新预览，不能沿用旧确认。
4. 删除、目标/级联章节版本记录、Operation 与成功响应同事务提交；缓存写失败则整体回滚。已删除资源的成功重放直接使用现有幂等缓存，不依赖业务行重建；重放仍重新校验当前项目写授权。注册身份保留缓存 24 小时，本机未注册身份沿用既有无跨进程缓存语义。
5. UI 与 Agent 复用事务内删除核心；影响聚合提取为同连接核心，UI 预览也改为显式读快照，避免多条计数混用不同已提交状态。现有 CASCADE、SET NULL 和弱引用保留语义不变。

当前 `cargo check --lib` 通过；删除定向 6 项、Agent Access 全组 405 项通过（1 项进程专项默认忽略，已显式执行通过），覆盖旧幂等协议、MCP/REST/import 及缓存裁剪屏障；小说后端回归 130 项通过、1 项进程专项默认忽略。重建 CLI 后真实进程专项 1 项通过，包含卷/章删除、级联和跨进程响应重放；暂存区强制规模检查有效违规 0、旧大文件净增长 0。原生联动与相关页面刷新仍待验收。原子响应设计与取舍见 ADR-0026。

本批公共回归还暴露并修复了两处发现契约漂移：MCP 工具仅核对并发布声明支持 MCP 的操作，CLI 帮助补齐既有漫剧 prompt/skill/generation。另复现并修复[待恢复提交标记被清理](../development/agent-request-cache-committed-prune.md)的问题；这些修复不扩大小说 MCP/REST 能力。

删除批次证据：本地 `tmp/acceptance/novel-cli-completion/deletion-*-20261130.log` 下的 `agent-access-regression`、`novel-regression`、`cli-build`、`real-cli-tests`、`docs-check`、`size-staged`；初始发现契约失败及帮助模块拆分编译失败单独保留，不能作为最终验证结果。

### 引用区块的外部提交刷新（2026-11-30）

已复现外部删卷后人物/设定引用区块仍显示旧章节的问题：区块原来只在项目或实体切换时读取数据，未订阅卷章提交。现复用项目 Operation 刷新 Hook，同时更新引用、父级引用指标及章节候选；页面隐藏时暂停，恢复后补读，其他项目及失败操作不触发刷新。

刷新保留未提交的备注和出现类型。完整候选确认章节已删除时清除失效选择；候选截断时保留选择并提示列表不完整，候选不可用期间禁止提交。关闭实体后晚到的读取失败不会污染空详情。无新增 IPC、CLI 或数据库契约，本项不增加 CLI 覆盖数量。

组件回归六文件 95 项通过，包含外部删除/改名、部分候选、草稿保留、隐藏恢复和过期响应；证据为本地 `tmp/acceptance/novel-cli-completion/ref-refresh-regression-20261130.log`。这仅证明组件联动，原生桌面及其他业务面板的依赖刷新仍待验收。

本批定向规模检查两文件均低于 400 行，无违规。当前共享工作树全量 TypeScript 检查失败，诊断位于能力中心和组件库的并行改动，引用区块两文件无诊断；全仓文档严格检查也被能力中心两处失效链接阻断。本批不将这些检查记为通过，日志分别为 `ref-refresh-typecheck-current-20261130.log`、`ref-refresh-docs-current-20261130.log`。

### 概览、字数目标与七类快照（2026-11-30，原生联动待验）

新增九项 CLI-only 操作；操作定义共 28 项，对应 79 项业务基准中的 27 项能力，仍有 52 项待接通。不得据此宣称小说 CLI 已全部开发完成，也不扩展 MCP/REST。

- `novel overview stats --project-id ID`：返回既有聚合统计及 `goalRevision`。近七天字段是更新章节的当前字数，不是写作增量。
- `novel goal save --project-id ID --payload '{"targetWords":100000,"expectedRevision":0}'`：设置目标，0 清除目标；必须使用刚读取的 `goalRevision` 作为 `expectedRevision`。
- `novel planning/arc/thread/timeline/scene/continuity/review snapshot --project-id ID`：分别读取企划、人物弧光、故事线、时间线、场景、一致性和审阅快照。实际执行时只选择其中一个子命令。

#### 目标的版本与 UI 草稿

UI 概览响应新增 `goalRevision`，目标保存 IPC 新增可选 `expectedRevision`；当前表单携带开始编辑时的版本，后端在同一写事务内校验，旧调用方仍可省略该参数。UI 和 CLI 共用连接内业务核心，写入都推进 `novel.project_goal` 的项目级版本。清除设置行保留版本记录，以空业务时间作为未设置状态的稳定基线；数据库允许的零目标实体行则依据原行时间读取版本，展示为 null 不制造额外版本。

CLI 写入、版本、Operation 和完整幂等响应同事务提交，重放旧清除请求不会再次清除后来设置的目标。统计值与版本号来自同一读取快照。概览复用 Operation Hook 刷新数据，隐藏时暂停、恢复后补读；目标草稿由独立 Hook 持有，外部刷新保留输入，切项目使旧保存响应失效。缺少版本时禁止写入，输入法组合期间 Enter 不触发保存。

#### 查询边界与模块归属

概览/目标核心位于 `commands/novel_workspace/overview.rs`，七个快照核心从五个历史大模块提取到各自 `snapshots.rs`，原 IPC 和 `*_snapshot_impl` 路径保留，父文件均净减少。授权、项目类型校验与 CLI 查询共用同一读取事务，返回原有结构，不导出章节正文。

审阅仍需按关联章节读取正文计算位置过期哈希，不能称为完全不读正文。此次修复了旧查询缺少项目条件的问题：只为本项目章节集合中的引用计算哈希，查询同时约束章节 ID 和项目 ID；异常弱引用继续显示过期状态。根因及 BLOB 隔离回归设计见 [开发记录](../development/novel-review-project-scope.md)。其余六类快照查询不读取章节正文。

Breaking Change: No（新增 CLI 入口、响应字段和可选 IPC 参数），无数据库迁移、框架或依赖变更。

#### 最终验证及证据边界

共享工作树首次检查因其他模块的在途改动出现编译错误，本批使用基准 `58dd49b` 加本批 33 个源码文件的隔离快照验证。源码清单和 SHA256 为本地 `overview-snapshot-126f6c12/manifest.json`，交付前逐一确认工作树与快照一致。隔离结果不证明其他未提交改动通过，也不替代原生桌面验收。

- 小说后端回归 137 项通过、1 项真实进程默认忽略；Agent Access 完整回归复验 412 项通过、1 项默认忽略。
- 重建 CLI 后，显式执行默认忽略的独立进程专项 1 项通过，覆盖人物/设定/卷/章读写、确认删除和级联、目标设置/清除、旧请求重放、七类快照读取、冲突退出码 5 与跨项目/撤权退出码 6。
- 概览/发布概览组件三文件 45 项通过；提取共用夹具后，受影响的概览两文件 25 项复验通过。隔离快照全量 TypeScript 检查通过。
- 全部 33 个源码文件规模检查无新增违规或历史大文件净增长；小说专题与开发记录的文档严格检查均通过。

后端日志：`novel-final-regression-20261130.log`、`novel-final-agent-access-rerun-20261130.log`、`novel-final-cli-build-rerun-20261130.log`、`novel-final-real-cli-20261130.log`。前端/规模/文档日志：`overview-ui-20261130.log`、`overview-ui-final-20261130.log`、`overview-snapshot-typecheck-20261130.log`、`novel-snapshots-all-size-final-20261130.log`、`novel-snapshots-docs-final-20261130.log`、`novel-review-development-docs-20261130.log`。均位于本地 `tmp/acceptance/novel-cli-completion/`，不提交用户数据或令牌。

初始全组检查暴露的帮助文本契约问题已修复并复验；执行脚本误带测试 manifest 变量造成的 CLI 资源重复，在清除该变量后重建通过。原失败日志保留，不记为通过。真实进程由独立保留的已验证测试程序执行，其 SHA256 记在 `novel-final-tests-sha256.json`；前两阶段源码及清单亦保留以区分历史验证范围。

### 人物关系链路（2026-12-01，CLI 已验证，原生联动待验）

新增 CLI-only 操作 `novel.character_relation.list/get/save/delete_impact/delete`，源码共定义 33 项小说操作。本批三项既有业务入口经真实进程复验，业务覆盖增至 **30/79，仍有 49 项待接通**；新增五个命令不等于增加五项既有业务覆盖。通用项目/事项/关联/设置的联合验收及原生联动仍待完成，不能据此宣称完整小说工作空间已全部打通。

- `novel relation list --project-id ID [--character-id ID]` 支持公共分页；`get --relation-id ID` 读取关系和版本。
- `novel relation save --project-id ID --payload JSON` 创建须提供两端人物和关系类型；更新须提供 `id/expectedRevision`，未传字段保留。写入、版本、Operation、幂等响应同事务提交。
- `novel relation delete-impact --project-id ID --relation-id ID` 返回目标、阶段摘要和 `previewHash`；`delete` 的 JSON 须带 `id/expectedRevision/previewHash/confirm:true`。指纹覆盖全部阶段内容，阶段同时间戳修改也会使旧预览失效；仅删除关系及阶段，不删除人物。
- UI/CLI 共用连接内业务核心。IPC 保存/解除增加可选 `expectedRevision`，旧调用方兼容；界面解除使用当前列表版本，冲突后只回读，不自动重试。外部提交刷新保留关系草稿，隐藏时暂停，恢复补读；切换项目/人物、归档或卸载后，旧响应和旧处理器不得继续写入。

最终使用 MSVC 工具链验证：解除专项 3 项、小说回归 143 项、Agent Access 回归 418 项通过；后两组各默认忽略 1 项真实进程专项，重建 CLI 后显式执行该专项 1 项通过。真实进程覆盖关系读写、UI 写入后的版本冲突、旧请求冻结重放、未确认/阶段变化拒绝解除、删除阶段但保留人物以及跨项目拒绝。

后端日志为 `relation-delete-final-20261201.log`、`relation-novel-final-20261201.log`、`relation-agent-access-20261201.log`、`relation-cli-build-20261201.log`、`relation-real-cli-20261201.log`。测试程序和 CLI 的 SHA256 见 `relation-final-binary-sha256.json`。首次缺少测试守卫方法、误用默认 GNU 工具链、错误断言权限内部枚举的失败日志均保留；统一错误码断言和数据未变断言复验通过，不把失败算作通过。

界面最终两文件 38 项通过，证据为 `relation-ui-final-lifecycle-20261201.log`，包含切换首帧、归档/卸载后的旧处理器、外部更新保留草稿及人物面板解除携带新版本。后端使用既有隔离快照，不能据此证明共享工作树其他模块或原生桌面通过。本批文件清单为本地 `relation-final-source-files.json`；共享父文件仅提交本批关系增量，其他任务的拆分保留在工作树。根因与验证范围见 [人物关系事务与隔离](../development/novel-relation-atomic-write.md)。Breaking Change: No；无数据库迁移或新增依赖。

当前工作树全量 TypeScript 检查及 MSVC `cargo check --lib` 均通过，日志为 `relation-typecheck-final-lifecycle-20261201.log`、`relation-rust-worktree-check-20261201.log`；这证明当前源码的类型和编译兼容，不代替当前工作树全量测试。46 个相关源码文件的规模门禁及小说专题/开发记录文档严格检查通过，未为历史大文件增加净行数。日志均位于本地 `tmp/acceptance/novel-cli-completion/`。

### 人物弧光、节点与关系阶段（2026-12-01，CLI 已验证，原生联动待验）

新增 12 项 CLI-only 操作，源码定义共 45 项；本批六项既有业务能力经真实进程复验，累计 **36/79，仍有 43 项待接通**。原生联动与通用项目/事项/关联/设置联合验收仍未完成，不据此宣称全部链路打通。

三个命令组为 `arc`、`arc-node`、`relation-stage`，均支持 `get/save/delete-impact/delete`。读取与删除预览分别使用 `--arc-id`、`--node-id`、`--stage-id`，均须 `--project-id`。已有 `arc snapshot` 保留，并为三类记录增加 `revision`。

保存复用原 IPC 的**完整 draft**语义，未提供的可选字段按原业务默认值处理，不作字段补丁；调用方应由读取结果构造完整表单，字段及默认值以 [三类 Draft 契约](../../src-tauri/src/commands/novel_arcs_threads.rs) 为准。更新须同时带 `id/expectedRevision`，创建不能带版本。节点另带 `arcId`，阶段另带 `relationId`；外层和 draft 的未知字段均拒绝。例如：

```text
taskdock novel arc save --project-id ID --payload '{"draft":{"characterId":"PERSON","title":"成长弧光"}}'
taskdock novel arc-node save --project-id ID --payload '{"arcId":"ARC","draft":{"title":"关键选择"}}'
taskdock novel relation-stage save --project-id ID --payload '{"relationId":"RELATION","draft":{"label":"结盟","relationType":"friend","isCurrent":true}}'
```

删除须先 `delete-impact`，再将目标 `id/revision` 与 `previewHash` 组成 `id/expectedRevision/previewHash/confirm:true` 的 JSON。弧光删除只级联其节点，不删除人物；节点和阶段删除保留父对象。指纹包含完整子节点内容，同条数、同时间戳的子节点修改也会使旧预览失效。

节点写入推进节点及父弧光版本，改挂时推进新旧两个父对象；阶段写入推进阶段及父关系版本。设为当前阶段同时更新被替换阶段的时间与版本，整个变更与 Operation、幂等响应同事务。UI/CLI 共用连接内核心；旧 IPC 可省略新增的 `expectedRevision`，当前界面绑定开始编辑或打开确认框时的版本，冲突只回读，不自动重试。完整根因及边界见 [聚合版本开发记录](../development/novel-arc-aggregate-revision.md)。

后端专项 8 项、隔离小说回归 151 项、Agent Access 回归 426 项通过，后两组各默认忽略 1 项真实进程专项。共享编译目录被其他任务占用时，仅停止本批等待中的 Cargo，改用已通过专项且记录 SHA256 的测试程序执行完整回归，没有停止对方进程。日志为 `arc-targeted-final-20261201.log`、`arc-novel-direct-20261201.log`、`arc-agent-access-direct-20261201.log`。CLI 重建后显式执行进程专项 1 项通过，覆盖三个命令组读写、UI 写入后的旧版本拒绝、当前阶段切换、旧响应冻结重放、三类预览/确认删除与级联。日志为 `arc-cli-build-direct-20261201.log`、`arc-real-cli-direct-20261201.log`，程序哈希见 `arc-final-binary-sha256.json`。

界面最终七文件 81 项通过，覆盖确认删除携带原版本、冲突后显式放弃恢复、阶段离开保护、后台读取失败保留表单，以及弧光/节点/阶段/父关系删除后保留可复制草稿并阻止继续写入。节点编辑器记录所属弧光，首帧选中同步不能关闭刚打开的编辑器。证据为 `arc-ui-last-20261201.log`。

本批前端隔离全量 TypeScript 检查通过（`arc-typecheck-valid-base-20261201.log`）；基于此前验证过的 `58dd49b` 前端快照、五项 `fe1fbba` 关系依赖及本批前端覆盖文件，清单见本地 `arc-ui-valid-base-58dd49b/manifest.json`。工作树此前全量检查被并行 `App.tsx` 三处 `t` 未定义阻断，相关文件更新后的全量复验通过，日志为 `arc-typecheck-worktree-recheck-20261201.log`。直接使用 HEAD 的首份快照也暴露导航/语言文件依赖未提交改动的基线问题，失败日志保留，未混入本批修复。

36 个相关源码文件的规模门禁通过，无新增超限或历史大文件净增长。最初接线编译及节点首帧交互失败已修复复验，失败证据保留。后端采用固定基础提交加 52 项源码覆盖的冻结快照，前端另按独立清单验证；日志及清单均在本地 `tmp/acceptance/novel-cli-completion/`。当前工作树 MSVC `cargo check --lib` 在共享目录释放后复验通过（`arc-rust-worktree-check-20261201.log`），但编译与冻结快照测试不能替代当前工作树全量测试及原生验收。Breaking Change: No（新增 CLI、响应字段及可选 IPC 参数），无数据库迁移或新依赖；原生桌面联动未执行。

### 故事线（2026-12-01，CLI 已验证，原生联动待验）

新增五项 CLI-only 操作 `novel.story_thread.get/save/links_set/delete_impact/delete`，源码共定义 50 项小说操作。本批补齐三项既有业务写入，累计 **39/79，仍有 40 项待接通**；辅助详情和删除预览不额外增加业务覆盖。通用项目/事项/关联/设置联合验收、原生联动仍未完成。

- `novel thread get --project-id ID --thread-id ID` 返回条目、revision、关联、状态历史与提醒的一致快照。
- `novel thread save --project-id ID --payload JSON` 使用 `{id?,expectedRevision?,draft}`；创建省略 id 和版本，更新同时提供两者。draft 是既有完整表单，支持 threadKind/title/description/status/importance/expectedPayoff/actualPayoff/statusReason，拒绝未知字段。
- `novel thread links-set --project-id ID --payload JSON` 使用 `{id,expectedRevision,links}` 整体替换关联。每条关联只接受 role/targetType/targetId/note，沿用既有角色/目标匹配、项目归属、去重和 100 条上限；空列表明确清空。响应为完整详情，旧请求只恢复原响应，不重写后续关联。
- 条目与关联共享同一版本。UI 和 CLI 任一修改都使旧版本失效，状态仅由作者显式保存改变；章节有正文、场景写完仅产生提醒。界面分别保存正文/关联时保留另一部分草稿；外部刷新、冲突或外部删除后可复制草稿，明确放弃才替换/清除。
- `novel thread delete-impact --project-id ID --thread-id ID` 返回完整 target、关联/历史数量、`referencedTargetsDeleted:0` 与 previewHash。`novel thread delete --project-id ID --payload JSON` 使用 `{id,expectedRevision,previewHash,confirm:true}`；关联备注、历史原因同时间戳变更也会使预览失效。只删除条目及自己的关联/历史，保留引用目标。
- 所有领域 JSON 写命令可改用 `--payload-file PATH`，与 `--payload` 互斥；UTF-8 文件读取仍遵守操作载荷上限。关联替换上限 1 MiB，保存/删除 256 KiB；注册 Agent 仍须全局 `--request-id`。文件名不进入幂等指纹，改内容重用同一 requestId 返回冲突。

新增故事线专项 7 项、扩大后的隔离小说完整回归 158 项、Agent Access 完整回归 434 项通过。后两组各默认忽略的真实 CLI 专项已在重建本轮 CLI 后显式执行 1 项通过，包括 100 条各 500 字备注的文件载荷、回读、旧请求冻结重放、过期版本/确认/指纹负例及删除后保留目标；专项还覆盖正文/关联并发只允许一个同版本提交，以及只读/撤权后不能写入或重放。

前端九文件 57 项在工作树和独立快照均通过，覆盖外部 Operation、冲突与删除后的草稿保留、分别保存、项目代次和共享写会话。独立快照全量 TypeScript、工作树 MSVC `cargo check --lib`、34 个相关源码规模检查通过；工作树全量 TypeScript 被其他任务新增的 `NavIcons.test.tsx` 未使用变量阻断。共享 IPC 中对方概览改动保留，只冻结和提交本批补丁。完整根因、兼容范围及验证边界见 [开发记录](../development/novel-story-thread-cli.md)。Breaking Change: No；无数据库迁移或新依赖。后端使用 `overview-snapshot-126f6c12/manifest.json` 冻结，前端使用 `thread-ui-valid-base-58dd49b/manifest.json`；本地日志均在 `tmp/acceptance/novel-cli-completion/`，原生桌面联动未执行。

### 正文历史（2026-12-02，CLI 已验证，原生联动待验）

新增八项 CLI-only 操作 `novel.manuscript_revision.list/get/create/diff/restore_impact/restore/delete_impact/delete`，源码共 58 项小说操作。本批补齐六项既有业务能力，累计 **45/79，仍有 34 项待接通**。通用项目/事项/关联/设置联合验收、旧入口补充复验和原生联动仍须完成。

- `novel revision list --project-id ID --chapter-id ID [--limit N] [--offset N]` 返回本章当前哈希/正文版本/历史版本与分页历史元数据，不返回历史正文；历史序号 `revisionNo` 与乐观锁 `revision` 不同。
- `novel revision get --project-id ID --revision-id ID` 按需读取单份历史正文并校验完整性。`novel revision diff --project-id ID --chapter-id ID --from-revision-id ID [--to-revision-id ID]` 比较同章两个快照，省略后者则比较当前正文，沿用既有行级 diff 上限。
- `novel revision create --project-id ID --payload JSON` 使用 `{chapterId,expectedRevision,source?,note?}`，版本取 `list.chapter.revision` 或 `chapter get.revision`。只对当前正文创建 manual/milestone 快照，重复内容拒绝；不接收外部正文、序号或创建主体，不推进正文版本。
- 恢复先执行 `novel revision restore-impact --project-id ID --revision-id ID`，再 `novel revision restore --project-id ID --payload JSON`，载荷为 `{id,expectedRevision,expectedContentSha256,previewHash,confirm:true}`。这里 `expectedRevision` **取预览的 chapter.revision**，哈希取 chapter.contentSha256；不能误用 target.revision。恢复同事务创建恢复前快照、写回正文、推进正文/历史版本并缓存完整响应，Operation 主资源为章节。
- 删除先执行 `novel revision delete-impact --project-id ID --revision-id ID`，再 `novel revision delete --project-id ID --payload JSON`，载荷为 `{id,expectedRevision,previewHash,confirm:true}`，版本取 **target.revision**。预览包含最新快照、当前章节、历史版本与审校关联影响；最新快照不可删，其他快照删除后保留正文、审校问题和证据，只解除快照引用。
- 预览指纹覆盖完整审校证据与实际快照校验值，同时间戳修改也使确认失效；损坏快照不能读取、对比或恢复，但非最新损坏快照可通过删除预览清理。注册 Agent 的旧恢复/删除请求只重放原成功响应，后续写作不受影响；`matchesCurrent` 等动态字段需重新 get/list 判断，不能把历史缓存响应当作当前状态。本机未注册身份不承诺跨进程幂等。
- 创建/删除仅推进历史与快照记录版本，恢复同时推进正文版本，避免手动快照使正文自动保存误报冲突。UI 在打开备注表单/确认框时捕获基线，后台回读不替换；项目/章节切换、归档、卸载和同轮重复提交均有守卫。既有 IPC 新增版本参数可省略，当前界面缺少版本时禁止写入。

后端新增专项 9 项、隔离小说完整回归 167 项、Agent Access 完整回归 443 项通过；后两组各有 1 项真实进程专项默认忽略，重建本轮 CLI 后已显式执行该专项 1 项通过。覆盖正文 ABA/并发、三类写入的响应失败回滚、创建/恢复/删除冻结重放、最新快照保留与审校证据保留。历史清理核心不读取或改写当前正文，另有兼容回归。

独立前端七文件 41 项及全量 TypeScript、工作树 MSVC `cargo check --lib`、32 个相关源码规模检查通过。工作树全量 TypeScript 被其他任务 `NavIcons.test.tsx` 未使用变量阻断；共享 IPC 仅提取本批补丁。稿件契约拆至 `manuscriptTypes.ts`，原 `revisionsReview.ts` 导出路径兼容，未压缩代码规避规模门禁。完整根因、证据与后续边界见 [开发记录](../development/novel-manuscript-cli.md)及 [ADR-NOVEL-010](ADR-NOVEL-010-正文快照、diff与修订审校模型.md)。Breaking Change: No；无新表、迁移或依赖，原生桌面联动未执行。

### 审校轮次与问题（2026-12-02，CLI 已验证，原生联动待验）

新增八项 CLI-only 操作：两组 `novel.review_round` / `novel.review_issue` 的 get/save/delete_impact/delete，源码定义共 66 项小说操作。补齐四项既有业务能力，累计 **49/79，仍有 30 项待接通**；辅助详情和删除预览不额外计数。通用项目/事项/关联/设置联合验收、旧入口补充复验和原生桌面联动仍待完成。

- `novel review-round get --project-id ID --round-id ID` 返回轮次、其问题及状态历史；`novel review-issue get --project-id ID --issue-id ID` 只返回目标问题及自身历史。已有 `novel review snapshot --project-id ID` 保留，单问题读取不加载其他问题的正文。
- `novel review-round save --project-id ID --payload JSON` 和 `novel review-issue save --project-id ID --payload JSON` 使用 `{id?,expectedRevision?,draft:{...}}`。创建省略 ID/版本，更新必须同时提供两者；draft 沿用既有完整表单字段，拒绝未知字段。大载荷可用 `--payload-file PATH`。
- 问题保存/删除推进自身及所属轮次的聚合版本；轮次草稿须使用开始编辑时的版本。问题不能跨轮次移动，状态变化必须有原因，非人工来源必须有说明；实际写入身份由服务端记录。范围收窄不能遗留范围外的已定位问题，无关范围 ID 会清空。
- 删除分别先执行 `novel review-round delete-impact --project-id ID --round-id ID` 或 `novel review-issue delete-impact --project-id ID --issue-id ID`，再执行对应 `delete --project-id ID --payload JSON`，载荷为 `{id,expectedRevision,previewHash,confirm:true}`，版本取预览 `target.revision`。
- 删除指纹覆盖完整持久字段与状态历史，同时间戳变更也会使确认失效，不依赖当前正文。轮次删除级联问题/历史，问题删除只清理自身历史；正文和快照保留。业务、共享版本、Operation 和完整幂等响应同事务，注册 Agent 重复请求只重放原结果。
- 删除快照、场景、章节或卷时，引用置空仍保留审校证据、状态与历史，并更新相关问题版本；同一次删除每个父轮次最多推进一次。只查询受影响引用，实际 CLI/UI 主体传入版本服务，外层失败时整体回滚。
- 界面固定编辑/确认的 ID 和版本，外部更新不覆盖草稿，外部删除后保留可复制内容并禁写，不能把更新降级为新建。项目 A→B→A、卸载、归档及重复提交有守卫；表单接入模块离开保护并复用外部 Operation 刷新。

后端新增专项 12 项、隔离小说完整回归 179 项、Agent Access 完整回归 455 项通过；后两组各有 1 项默认忽略的真实进程专项，重建 CLI 后已显式执行 1 项通过。真实进程覆盖两组创建/更新、版本冲突、UI 删除章节后的引用联动、问题与轮次删除、级联及跨进程冻结重放。

独立前端五文件 31 项及全量 TypeScript、工作树 MSVC `cargo check --lib`、38 个相关源码规模检查通过。工作树全量 TypeScript 仍被其他任务 `NavIcons.test.tsx` 未使用变量阻断，未计为通过。共享 IPC/时间线根模块仅冻结本任务补丁。冻结清单、最终日志与根因见[开发记录](../development/novel-review-cli.md)及 [ADR-NOVEL-010 D5.1](ADR-NOVEL-010-正文快照、diff与修订审校模型.md#d51-审校-cli聚合版本与引用联动2026-12-02)。Breaking Change: No；无新表、迁移或依赖；本批原生桌面联动未执行。

### 连续性检查（2026-12-02，CLI 已验证，原生联动待验）

新增六项 CLI-only 操作 `novel.continuity.run/ai_import` 与 `novel.continuity_finding.get/update/delete_impact/delete`，源码定义共72项小说操作。补齐四项既有业务，累计 **53/79，仍有26项待接通**；详情和删除预览不额外计数。旧读取入口补充复验、通用项目/事项/关联/设置联合验收与原生桌面联动仍须完成，不据此宣称完整链路全部打通。

- `timeline.hard_order_violation` v2 按[两端登记精度](target-v1.1/12-故事连续性与逻辑检查.md#事件先后硬约束)核对顺序。沿用关系证据 `relation`（`before` 或 `after`）和事件证据 `from_event`、`to_event`（开始时间原文）。按角色与 ID 读取，勿依赖标题或顺序。v2 未再命中时可保留 v1 证据，运行版本以基线为准。Breaking Change: No。
- 区间倒置规则 ID 沿用 `timeline.interval_end_before_start`。v2 将同一事件的原文分别放入 `role=interval_start` 和 `role=interval_end` 的两条 `timeline_event` 证据；v1 冻结观察仍保留原合并摘录。重检时同一问题沿用 Finding ID。规则的精度与历法口径见[故事连续性与逻辑检查](target-v1.1/12-故事连续性与逻辑检查.md#时间区间倒置)。IPC/CLI 命令及数据模型兼容，Breaking Change: No。
- `novel continuity snapshot --project-id ID` 保留，新增聚合 `revision` 和各 Finding 的 `revision`；一致读取规则、结果、证据/历史和最近运行。`novel continuity-finding get --project-id ID --finding-id ID` 定向读取单条，不读取其他 Finding 或章节正文。
- `novel continuity run --project-id ID --payload JSON` 使用 `{expectedRevision,scopeKind,scopeId?,ruleIds?}`，版本取快照顶层 `revision`。全书 `book` 不接受非空 scopeId，章/场景必须提供本项目有效 ID；空 ruleIds 表示全部现有规则。运行只产生 Finding，不改正文、人物、设定或时间线。
- `novel continuity ai-import --project-id ID --payload JSON` 使用 `{expectedRevision,candidates:[...]}`，版本同样取快照顶层。候选沿用既有 title/explanation/severity/confidence/targetType/targetId 与可选范围/evidence 字段，拒绝未知字段及跨项目目标/证据；来源由服务端固定为 ai_suggestion，不接受伪造来源或状态，不调用模型。
- 单批最多20条 AI 建议，CLI 导入上限2 MiB；大载荷用 `--payload-file PATH`。指纹基于规范化后的目标和标题，同批同指纹保留最后一项，容量和结果按唯一 Finding 计算，避免空白变体绕过去重或重复项误占500条预算。
- `novel continuity-finding update --project-id ID --payload JSON` 使用 `{id,expectedRevision,status,reason}`，版本取单条 Finding。状态流转与必填原因沿用原规则；已修复是终态，重新检出不自动回退人工结论。运行/导入刷新证据、失效/重新检出会推进相应 Finding 和聚合版本；人工处理也使旧运行请求失效。
- 删除先 `novel continuity-finding delete-impact --project-id ID --finding-id ID`，再 `delete --project-id ID --payload JSON`，载荷为 `{id,expectedRevision,previewHash,confirm:true}`，版本取预览 `target.revision`。只允许 dismissed/fixed/stale；指纹覆盖完整持久字段、证据和历史，同时间戳变更也须重新确认。删除只清理该 Finding/证据/历史，正式对象保留。
- 业务、共享版本、运行记录裁剪、Operation 和冻结响应同事务，失败整体回滚；注册 Agent 重复请求不再次运行、导入或删除，旧成功响应不能替代当前快照。全书携带矛盾范围 ID 提前返回参数错误，不静默扩大范围。
- 卷/章/场景删除导致范围置空时保留判断、证据和历史，更新受影响 Finding 的版本，一次删除只推进一次聚合版本。界面固定原因和确认的版本，刷新/外部删除/终态变化不丢草稿；复用 Operation 刷新与模块离开保护，项目代次和写会话保护 A→B→A、归档、卸载与重复提交。

新增后端专项13项、隔离小说完整回归192项、Agent Access 完整回归468项通过；后两组各有1项默认忽略的真实进程专项，重建 CLI 后显式执行1项通过。真实进程覆盖超过256 KiB且超过 Windows argv 长度的20条×9条不同角色证据导入、跨进程重放、状态冲突、连接内 UI impl 处理后的 CLI 回读、完整指纹删除、撤权拒绝重放，并确认正文未改写；不将 UI impl 调用冒充原生交互。

独立前端五文件28项、全量 TypeScript、当前工作树 MSVC `cargo check --lib`、38个相关源码规模检查通过。全仓 TypeScript 仍被其他任务 `NavIcons.test.tsx` 未使用变量阻断，未计为通过。连续性根入口和 IPC 只冻结本任务补丁，保留其他未提交拆分及概览改动。既有59项 CLI-only 声明的权限/版本/请求要求已静态核对，7项多接口声明保留，未扩展 MCP/REST。证据和后续范围见[开发记录](../development/novel-continuity-cli.md)及 [ADR-NOVEL-011 D4.1](ADR-NOVEL-011-连续性检查Finding与证据模型.md#d41-cli共享版本与原子响应2026-12-02)。Breaking Change: No；无表、迁移或依赖变化；原生、联合验收和大数据 UI 压力未执行。

## 企划读写 CLI（2026-12-02）

新增 CLI-only 操作 `novel.story_brief.get/save`；不扩展 MCP/REST/import。既有企划保存是完整替换，CLI 使用 `{expectedRevision,draft}`，draft 沿用 IPC 字段；至少提供 `title` 与 `status`，省略的可选字段恢复为空/默认值，不是局部补丁。未知字段拒绝。

- `novel planning snapshot --project-id ID` 新增顶层 `briefRevision`，无企划时也可读取稳定版本0；不要把重复请求返回的旧版本当作当前快照。
- `novel brief get --project-id ID` 定向读取已保存企划与 `revision`，不会加载大纲树；无企划时使用 planning snapshot 获取创建基线。
- `novel brief save --project-id ID --payload JSON --request-id ID` 完整保存，必须携带从 snapshot/get 读取的版本。可使用 `--payload-file`，最大1 MiB，梗概仍按既有业务限制最多100000字；不写章节正文或目标字数。
- 资源类型 `novel.story_brief`，resourceId 为项目ID；CLI 与 UI 共用业务事务，所有保存均推进版本，同时间戳也可发现冲突。写入、版本、Operation 与冻结响应同事务；重复 requestId 不重新保存，撤权后不能读取或重放。
- UI 保留编辑起始版本和草稿，外部 Operation 更新后不重置草稿；旧稿不能覆盖新版，可保留草稿重新读取并显式取消后编辑最新版本。未保存/保存中的企划先保存或取消再切内部页签，防止共用离开守卫被其他页签覆盖；归档后草稿仍受离开保护。

新增两项操作，源码定义共74项；本批新增一项既有业务覆盖，累计 **54/79，仍有25项待接通**。定向后端6项、隔离全小说198项、Agent Access 474项、显式真实进程专项1项及前端六文件36项通过；独立TypeScript通过。大纲/剧情线的其余8项、时间线、场景、删除和引用写入继续开发；通用联合、旧读取正例补充与原生桌面联动尚未完成。

Breaking Change: No。新增CLI与快照字段、可选IPC版本参数；无迁移、新依赖或部署变化。旧内部 impl 可省略版本，当前 UI 缺少版本时禁止编辑。背景与验证边界见[开发记录](../development/novel-story-planning-cli.md)，取舍见 [ADR-NOVEL-007](ADR-NOVEL-007-大纲节点模型与章节弱引用.md)。

### 企划摘录来源（v143）

1. `novel brief source-notes --project-id ID [--limit N --offset N]` 列出当前可读的项目笔记，返回 `linkId`、`noteId`、标题与版本。`novel brief source-note --project-id ID --link-id ID` 读取关联笔记的当前正文与版本。
2. 读取 `brief get` 的企划版本后，运行 `novel brief save-with-adoptions --project-id ID --payload-file PATH --request-id ID`。统一载荷为 `{expectedRevision,draft,adoptions}`，每条来源填写 `{linkId,noteId,noteRevision,field,sourceExcerpts,appliedText}`。字段可为 `audience`、`premise`、`synopsis`。`sourceExcerpts` 可空以记录作者自己的结论，`appliedText` 应确实写入对应企划字段。支持 `--payload`，文件和内联载荷上限均为 4 MiB。
3. `novel brief adoptions --project-id ID [--limit N --offset N]` 查询有权限的历史记录。`novel brief adoption-note --project-id ID --adoption-id ID` 才会读取仍经原关联可访问的笔记当前正文。单条历史保存的是当时实际选中的片段。

采纳保存同时校验企划版本、本书原关联、笔记读取权限、笔记版本和原文选区，成功时在同一事务推进企划并登记历史及响应。旧笔记版本或任一来源失效会回滚整个保存。相同请求重复提交只在仍有权限时返回初次响应。解除关联不删除已保存的来源历史，原笔记回查需要原关联持续有效。此组入口为 CLI-only，现有 `brief get/save` 契约兼容。

### 人物调研来源（v144）

- `novel character save-with-adoptions --project-id ID --payload-file PATH [--request-id ID]` 保存完整人物字段及其来源。载荷为 `{id?,expectedRevision,draft,adoptions}`，创建时版本为 `0`，更新需使用当前人物版本。支持 `--payload`，载荷上限 4 MiB。
- 每条来源包含 `{linkId,noteId,noteRevision,field,sourceExcerpts,appliedText}`。字段为 `intro`、`appearance`、`background`、`motivation`、`faction` 或 `notes`，来源可复用 `novel brief source-notes/source-note`。保存同时校验项目、人物、笔记、原关联和实际字段文字。写入、版本和响应留痕在同一事务，重复请求原样重放且再次核验权限。
- `novel character adoptions --project-id ID [--character-id ID] [--limit N --offset N]` 查询可访问历史；`novel character adoption-note --project-id ID --adoption-id ID` 读取原关联仍有效的笔记当前版本。按笔记授权过滤后再分页。现有 `novel character save` 保持兼容。本组 CLI 入口无破坏性变更。

### 正文调研来源（v145）

- `novel chapter content --project-id ID --chapter-id ID` 新增 `contentSha256`，用于读取写入基线。`novel chapter research-save --project-id ID --payload-file PATH [--request-id ID]` 接受 `{chapterId,expectedContentSha256,source,anchor}`，也可用 `--payload`，上限 1 MiB。`source` 为 `{linkId,noteId,noteRevision,sourceExcerpts,appliedText}`。`anchor` 可为 `null`（整章）或 `{start,end,text}`（UTF-16 半开区间，正文先统一为 LF）。可选 `--chapter-id` 应与载荷一致。
- `novel chapter research-list --project-id ID [--chapter-id ID] [--limit N --offset N]` 按项目或章节返回已授权的历史，附 `locationCurrent`、`chapterAvailable` 与 `sourceAvailable`。`novel chapter research-note --project-id ID --record-id ID` 回查原关联仍有效的当前笔记。
- 保存同时验证章节正文哈希、原笔记版本与关联，成功后追加来源记录，并在同一事务持久化响应与 Operation。重复请求原样重放并重新核验权限。正文内容与版本号由正文保存链路维护。本组新增入口和 `chapter content` 追加字段无破坏性变更。

### 世界观设定、事件和场景调研来源（v146）

- `novel research save --project-id ID --payload-file PATH [--request-id ID]` 追加一条历史记录，支持 `--payload`。载荷为 `{targetKind,targetId,source:{linkId,noteId,noteRevision,sourceExcerpts,appliedText}}`，其中 `targetKind` 可为 `worldview`、`timeline_event` 或 `scene`。来源可用 `novel brief source-notes/source-note` 查询，原笔记及目标资料各自沿用现有数据。
- `novel research list --project-id ID [--target-kind KIND [--target-id ID]] [--limit N --offset N]` 按整书、对象类型或单个对象分页。笔记授权过滤先于分页；结果标明原对象及原笔记是否还可访问。`novel research note --project-id ID --record-id ID` 读取仍经原关联开放的当前笔记。
- 保存、Operation 和冻结响应在同一事务，重复请求重新核验权限。旧版删除确认在影响到的调研记录变化后失效；包括直接删对象与章卷级联删场景。新增 CLI 入口和删除影响字段为兼容扩展。

## 剧情线 CLI（2026-12-02）

新增 CLI-only 操作 `novel.plotline.get/save/delete_impact/delete/reorder`；五个辅助/写入口对应既有保存、删除、排序三项业务，不额外扩展 MCP/REST/import。本批三项既有业务经真实进程验证，累计 **57/79，仍有22项待接通**；源码Operation定义共79项，与业务基准不是同一计数口径。

- `novel planning snapshot --project-id ID` 返回 `plotlineRevision`；`novel plotline get --project-id ID --plotline-id ID` 定向读取剧情线，并以 `revision` 返回同一个项目级版本。不同剧情线不持有独立并发版本。
- `novel plotline save --project-id ID --payload JSON` 输入 `{id?,expectedRevision,draft}`。draft 完整替换，必填 name/kind/status/sortOrder；coreQuestion/summary 省略会清空，不是局部补丁。sortOrder=0 沿用既有语义：创建自动追加，编辑保留原顺序；明确排到第一位请使用 reorder。
- `novel plotline reorder --project-id ID --payload JSON` 输入 `{expectedRevision,orderedIds}`，必须提交本项目完整、无重复的剧情线ID列表；缺项、重复、外项目或并发变化整批拒绝。返回 `{projectId,plotlines,revision}`。
- `novel plotline delete-impact --project-id ID --plotline-id ID` 返回 target、previewHash 和两类影响：删除的节点关联、保留并标失效的伏笔弱引用。节点、正文、伏笔实体与原始关联证据保留。
- `novel plotline delete --project-id ID --payload JSON` 输入 `{id,expectedRevision,previewHash,confirm:true}`。指纹覆盖完整剧情线、节点关联与伏笔弱引用的持久化字段；即使时间戳不变、聚合版本尚未变，关联变化也须重新预览确认。

写入均需要 requestId；save/delete 载荷上限256 KiB，reorder 上限1 MiB，支持 `--payload-file`。保存、排序、删除、版本、Operation和冻结响应同事务；注册Agent重复请求返回原响应，不重新执行。本机人类CLI沿用公共管线，不提供注册Agent的跨进程冻结重放；旧版本重试按冲突拒绝，不自动重试。Operation 指针均为 `novel.plotlines/<projectId>`，revision为本次提交的聚合版本；具体剧情线ID由保存/删除响应及幂等结果保留，不把项目聚合版本误记成单条资源版本。

版本存于现有 `agent_resource_revisions`，资源 `novel.plotlines/<projectId>`。当前UI与CLI的剧情线写入、节点关联替换，以及大纲级联删除造成关联减少均推进版本。代价是同项目其他剧情线的改动也可能产生冲突，需重新读取；企划版本独立。保留的伏笔弱引用不被隐式编辑，也不因目标删除推进伏笔业务版本。

UI持有草稿起始版本，外部刷新/删除保留可复制草稿；缺版本、旧版本禁止写入，显式放弃才采用新基线。有未保存内容或写入中先保存/放弃再切内部页签或选择其他剧情线。删除先读取完整预览再确认，外部刷新关闭旧确认。规划快照及删除预览在同一个SQLite读事务内读取，避免内容和版本来自不同提交。

Breaking Change: No。默认IPC响应与旧impl保留；save/reorder增加可选expectedRevision；既有 `novel_plotline_delete` 增加可选 `expectedRevision/previewHash`，仍返回 `{ok:true}`；只读 `novel_story_planning_snapshot` 增加可选 `plotlineDeleteId` 返回定向删除预览，不传时保持原快照形状。无新IPC登记、数据库迁移或依赖。实现与证据见[开发记录](../development/novel-story-planning-cli.md)，取舍更新既有 [ADR-NOVEL-007](ADR-NOVEL-007-大纲节点模型与章节弱引用.md)。

本批最终验证：后端定向10项、隔离全小说208项、Agent Access 484项、显式真实CLI专项1项、前端十文件63项与独立TypeScript通过；当前工作树Rust检查通过。另以本机CLI验证保存/创建/排序/删除四条Operation的聚合指针、项目归属与提交版本，以及只读拒绝无版本变化。本机人类旧请求按冲突拒绝，注册Agent跨进程重放单独通过。全仓TypeScript仍有其他任务NavIcons.test.tsx未使用变量阻断，原生桌面、旧读取补充与通用联合验收尚未完成。证据范围及后续大纲用例见[开发记录](../development/novel-story-planning-cli.md)。

## 大纲 CLI 与跨模块引用（2026-12-02）

新增 CLI-only `novel.outline_node.get/save/move/plotlines_set/delete_impact/delete` 和 `novel.outline.reorder`，对应既有五项写业务；Operation 定义共86项。本批五项业务经真实CLI进程验证，累计 **62/79，仍有17项待接通**；不额外开放 MCP/REST/import。

- `novel planning snapshot --project-id ID` 增加 `outlineRevision`；`novel outline get --project-id ID --node-id ID` 返回单节点、`plotlineIds` 及同一个项目级 `revision`。
- `novel outline save --project-id ID --payload JSON` 输入 `{id?,expectedRevision,draft,plotlineIds?}`，draft 使用现有节点完整字段；省略关联保留原集合，数组为完整替换，空数组清空。内容与关联同事务，不需要再调用第二次保存。
- `novel outline move` 输入 `{id,expectedRevision,parentId?,sortOrder}`；`novel outline reorder` 输入 `{expectedRevision,parentId?,orderedIds}`，要求该父级下完整、无重复的同级集合。空集合也校验父级归属。移动返回单节点详情；排序只返回项目、父级、ID顺序与版本，不把整棵树放入冻结响应。
- `novel outline plotlines-set` 输入 `{id,expectedRevision,plotlineIds}`，单独完整替换关联集合；与节点保存共享大纲版本，同时推进剧情线聚合版本。
- `novel outline delete-impact --project-id ID --node-id ID` 返回子树、将移除的剧情线关联、将解除的弧光引用及确认指纹；`novel outline delete` 输入 `{id,expectedRevision,previewHash,confirm:true,cascadeChildren?}`。有后代必须额外明确 `cascadeChildren:true`。指纹覆盖子树完整字段、关联持久化行、弧光引用与版本，即使时间戳未变化也能检测影响变化。

五类写入需要 requestId；reorder 最大1 MiB，其他写入256 KiB，支持 `--payload-file`。授权、归档、业务、聚合版本、Operation及完整响应缓存同事务；注册Agent支持跨进程冻结重放，本机人类CLI沿用公共管线的冲突语义。Operation 指针固定为 `novel.outline/<projectId>`，失败记录也不再误用节点ID作为聚合资源ID。

大纲采用项目级版本以保护整树父链和完整同级重排，代价是不同节点的并发写也可能冲突。章节/卷删除清空目标章节引用、剧情线删除移除节点关联时也推进大纲版本。大纲删除解除弧光引用时，弧光节点版本各推进一次，同一父弧光只推进一次；章节正文与弧光文字保留。UI订阅相关Operation刷新，外部变化保留未保存草稿，只有显式放弃才换基线；仅修改关联也参与离开保护。写入中、缺版本及旧版本禁止覆盖，删除确认在快照变化后失效。

Breaking Change: No。旧impl保持兼容，IPC增加可选版本/指纹参数，保存结果追加 `revision/plotlineIds`；只读快照增加可选 `outlineDeleteId` 定向预览，与 `plotlineDeleteId` 互斥，不传时仍返回规划快照。旧后端忽略新参数也只会读取，前端校验预览形状后才允许确认。无数据库迁移、新依赖或部署变化。验证边界见[开发记录](../development/novel-story-planning-cli.md)，取舍见 [ADR-NOVEL-007](ADR-NOVEL-007-大纲节点模型与章节弱引用.md)。

本批验证：后端定向12项、隔离全小说220项、Agent Access496项、显式真实CLI进程专项1项、前端十一文件69项与独立TypeScript通过；当前工作树Rust检查通过。本机CLI补验五类写Operation的聚合指针、提交版本及只读拒绝无变更。全仓TypeScript仍受其他任务NavIcons测试未使用变量阻断；文档链接/命令严格检查通过，完整治理检查受迁移解析器阻断。原生、通用联合及旧读取补充尚未完成，证据见[开发记录](../development/novel-story-planning-cli.md)。

### 从章节引用创建正文（桌面 IPC）

`novel_outline_chapter_create({projectId,nodeId,expectedRevision,volumeId?})` 返回 `{chapter,node,created}`。`chapter` 是章节摘要，`node` 含当前大纲版本和剧情线关联。未绑定的已保存 `chapter_ref` 要求最新大纲版本，服务在一个事务里以节点标题创建空章、更新目标章节并推进大纲版本。传卷 ID 时追加到同项目卷末，省略时追加到未分卷末尾。

对已绑定节点重试返回已有章和 `created=false`。归档写入、跨项目、错误节点类型和未绑定节点的过期请求被拒绝。桌面通过已有章节读取路径打开已关联正文，归档时可查看。沿用现有表与版本资源。Breaking Change: No。

## 时间线 CLI、共享版本与删除确认（2026-12-03）

新增CLI-only `novel.timeline_event.get/save/links_set/delete_impact/delete`、`novel.timeline_relation.get/save/delete_impact/delete`、`novel.event_presentation.get/save/delete_impact/delete`。共13个Operation定义，覆盖七项既有写业务；累计 **69/79，仍有10项待接通**。运行时 `domain ops` 小说定义共99项，与79业务基准分开统计，不默认扩展MCP/REST/import。

- `novel timeline snapshot --project-id ID --character-id ID [--limit 1-200] [--offset N]` 按已保存的参与关系返回 `{characterId,total,events}`。每行包含事件、参与关联 ID、角色、备注及相对时间锚点标题。按事件更新时间、创建时间降序及 ID 排序。桌面 `novel_timeline_snapshot` 提供可选 `characterId` 和 `offset`，每页 25 条，与删除预览互斥。Breaking Change: No。
- `novel timeline snapshot --project-id ID` 增加项目级 `timelineRevision`；`novel timeline-event get --project-id ID --event-id ID` 返回单事件、完整links与同一 `revision`。关系get使用 `timeline-relation --relation-id`，呈现get使用 `event-presentation --presentation-id`，均为定向读取。
- `novel timeline-event save --project-id ID --payload JSON` 输入 `{id?,expectedRevision,draft,links?}`。draft为现有完整时间事件字段；省略links保留原集合，数组完整替换，空数组清空。节点内容与角色/备注关联同事务，最多50条关联，不出现两次保存的半成功。
- `novel timeline-relation save`、`novel event-presentation save` 输入 `{id?,expectedRevision,draft}`，字段沿用各自模型；前者更新时排除被替换的旧边再做硬环检测，后者验证同项目章节/场景归属，不改写事件世界时间。
- `novel timeline-event links-set` 输入 `{id,expectedRevision,links}`。三类资源的save/delete与links-set都使用 `novel.timeline/<projectId>` 版本；所有写入需要requestId，载荷上限256 KiB，可用 `--payload-file` 提交Windows长载荷。
- 三组资源均支持 `delete-impact`，分别使用 `--event-id/--relation-id/--presentation-id`，返回 `target.revision/previewHash/impact/blockedByAnchors`；`delete` 输入 `{id,expectedRevision,previewHash,confirm:true}`。事件有锚点依赖时拒绝删除；删除指纹绑定级联关系/呈现/事件关联、跨模块引用版本与将保留的弱关联，变化后必须重新预览。

事件删除解除弧光节点、关系阶段和状态历史的位置引用，去重推进对应子/父资源版本，保留成长文字、变更原因与历史证据；场景/伏笔多态弱关联保留，目标可能失效。章节/卷删除呈现、场景删除解除呈现场景引用时，也推进时间线版本。所有业务、版本、Operation与完整响应缓存同事务，注册Agent跨进程重放返回原始完整响应；本机人类CLI沿用公共冲突语义，旧版本重试不提供冻结重放。Operation含正确的项目聚合指针与本次提交版本。

四类UI表单维护草稿起始版本；外部刷新/删除保留可复制内容，显式放弃才换基线，统一模块守卫覆盖关联和子表单。未保存或写入中不能绕过内部页签、事件选择和新建保护。子表单提交后若刷新失败，其他表单也等待最新快照再写。确认框先取只读预览、列明影响；快照刷新关闭旧确认，旧后端忽略新预览参数仍只返回普通快照，前端校验失败即禁止删除。

Breaking Change: No。旧impl兼容，IPC增加可选版本/指纹与事件links参数，save结果追加revision，事件另含完整links；只读 `novel_timeline_snapshot` 增加可选 `deleteKind/deleteId`，不传仍为原快照加timelineRevision。无数据库迁移、新依赖或启动/部署变化。取舍见 [ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)，实现与证据见[开发记录](../development/novel-story-planning-cli.md)。

本批后端定向12项、全小说232项、Agent Access508项、真实CLI进程专项1项、隔离前端十文件75项与独立TypeScript通过；当前工作树Rust检查、三界面文件41项通过。本机CLI另验七类写入、八条Operation、只读拒绝无变更与99项能力发现。全仓TypeScript仍受其他任务NavIcons测试未使用变量阻断；文档链接/命令检查通过，完整治理仍受迁移解析器阻断。原生、通用联合、旧读取补充以及其余10项写入仍待完成。

## 场景四类写入接入（2026-12-03）

新增CLI-only `novel.scene.get/save/delete_impact/delete/reorder/links_set`，覆盖四项既有场景业务；累计 **73/79，剩余6项**：人物/设定删除2项、出场引用增改删及排序4项。运行时小说Operation定义105项，与业务基准分开计数；原生和联合验收仍未完成。

- `novel scene snapshot --project-id ID` 返回scenes、links及sceneRevision；`scene get --scene-id ID` 返回完整目标、关联和同一项目版本revision，不读取正文。
- `scene save` 输入 `{id?,expectedRevision,draft,links?}`，可选的 `draft.preconditions` 保存场景开始前必须成立的事实，最多 2000 个 Unicode 字符，保留内部换行。创建时省略为空，更新时省略或传 `null` 保留已有值，传 `""` 清空。详情和快照均返回字符串。Breaking Change: No。
- 加 `--worldview-id ID` 可从 `scene snapshot` 反查某条设定的使用场景，支持 `--limit`（1–200）和 `--offset`。桌面同一命令传 `worldviewId` 和可选 `offset`，每页 25 条。返回 `{scenes,total}`，按卷、章及场景排序。行中 `primaryLocation` 与 `linked` 分别表示主地点和显式引用，同一场景只计一次。
- 大纲节点使用 `novel scene snapshot --project-id ID --outline-node-id NODE_ID`，通过 `--limit` 与 `--offset` 翻页。桌面 `novel_scene_planning_snapshot` 传 `projectId`、`outlineNodeId` 和可选 `offset`，每页 25 条。响应 `{outlineNodeId,scenes,total}` 回显已核对的节点，仅列直接关联，含卷章、角色与备注。设定与大纲筛选互斥。Breaking Change: No。
- `links` 支持 `entityType: "worldview"` 和同项目真实设定 ID。省略保留、数组完整替换、空数组清空。字段和关联单次原子保存。独立 `scene links-set` 输入 `{id,expectedRevision,links}`。
- 移动已有场景至另一章末尾时，`scene save` 传原 `id`、`expectedRevision` 和目标 `draft.chapterId`，并设 `draft.appendToChapter: true`。省略 `links` 保留原关联。后端在同一事务内确定末位，目标章已满 300 个场景或提交版本过期时拒绝。旧格式继续使用显式 `draft.sortOrder`。旧程序识别不了新增字段时会拒绝该请求。Breaking Change: No。
- `scene reorder` 输入 `{chapterId,expectedRevision,orderedIds}`，要求最多300项的完整、无重复同章集合；只返回项目、章节、顺序ID与版本。
- `scene delete-impact --scene-id ID` 返回目标、影响及previewHash；`scene delete` 输入 `{id,expectedRevision,previewHash,confirm:true}`。引用变化后必须重新预览，只删计划及关联，保留正文与历史文字。

四类写入共享 `novel.scene/<projectId>` 版本并要求requestId；reorder载荷上限1 MiB，其他256 KiB，支持 `--payload-file`。授权、归档、业务、跨模块引用调整、所有版本、Operation及完整响应缓存同事务。注册Agent删除后可跨进程恢复创建时完整响应；本机人类CLI沿用公共冲突语义，旧版本重试退出5，不提供冻结重放；只读模式拒绝写入且无业务变更。

移章遵循[ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)：呈现和当前弧光/关系阶段位置跟随，审校/连续性保留历史范围；失配由scopeValid/locationState或Finding.scopeValid提示重新绑定/重查，不改历史或作者状态。目标章满300时拒绝移入。UI稳定保存版本与草稿基线，外部更新/删除保留可复制内容，显式放弃后才换基线，删除先取后端预览。

Breaking Change: No。旧impl兼容；IPC追加可选expectedRevision、保存links和删除previewHash，save结果追加revision/links，快照追加sceneRevision；只读快照可选sceneDeleteId返回删除预览。旧后端忽略参数仍只读取，前端拒绝用普通快照确认删除。连续性读取新增派生scopeValid。无迁移、新依赖或启动方式变化；实际验证与未覆盖项见[开发记录](../development/novel-story-planning-cli.md)。


### 人物/设定删除与出场引用（2026-12-03，原生整合待验）

新增CLI-only：`novel.character.delete_impact/delete`、`novel.worldview.delete_impact/delete`、`novel.ref.snapshot/get/delete_impact/add/update/delete/reorder`。业务累计79/79，操作定义116项；数字口径独立。后端定向11项、全小说254项、Agent Access530项、真实注册Agent进程专项1项通过；本机六类写入、12个旧读取正例及通用项目/事项/关联/元数据设置CLI联合通过，原生设置页不在此证据范围。

- 引用使用项目聚合`novel.entity_refs/<projectId>`；`ref snapshot --chapter-id`返回完整本章资料与refsRevision，空集合也返回版本。增改/完整分组重排必须传expectedRevision。删除须传id、expectedRevision、previewHash和confirm=true；解绑保留实体和章节，人物出现类型与500码点备注限制保持原规则，单次重排最多500项。
- 人物/设定删除预览分别使用`character delete-impact --character-id`和`worldview delete-impact --entry-id`；删除载荷与引用相同，expectedRevision取target.revision。指纹覆盖受影响完整行和资源版本。强引用清理、地点/POV置空、聚合版本及Operation/冻结响应同事务；弱证据保留。
- 原IPC增加可选版本/删除指纹，默认调用兼容；人物/设定get可选projectId与deletePreview=true读取完整预览，旧后端普通响应不能用于确认。列表行带同查询revision；引用列表返回同快照refsRevision。kind变化造成分组变化也推进引用版本，地点/历史事件绑定须先解绑再改变类型。

Breaking Change: No，无迁移。三个共享界面写入归属待确认，未整合部分不计为原生通过；全工作空间仍须完成辅助投影/上下文、章节移卷范围和原生联合验收。详细根因、证据与边界见[开发记录](../development/novel-story-planning-cli.md)。


### 章节移卷的审校范围修复（2026-12-03）

审校问题新建或更换章、场景、快照前，写入核心在事务中核对轮次范围。删除范围卷后，其空 ID 不会匹配未分卷章；删除章、场景或场景改到别章同样拒绝建立新关联。作者保留原定位或只解除关联时，仍可补说明、修改状态或完成已有问题，原版本与并发检查继续生效。接口签名和数据结构沿用原定义。

移卷导致历史问题超出原轮次范围时，保留原roundId、章节/场景定位、证据、作者状态和历史，读取派生locationState=stale；轮次本身仍指向存在的卷时scopeValid保持true。问题及去重父轮次版本在卷章原事务推进；普通改名不推进范围版本，移回恢复派生有效状态，失败完整回滚。UI和CLI共用连接内核心，既有审校界面订阅章节Operation并显示定位失效。无新增操作、公共字段或迁移，Breaking Change: No。

定向3项、全小说257项、Agent公共层533项、真实CLI进程专项1项、审校组件10项、隔离TypeScript和工作树MSVC检查通过；本机前后复现与实际历史表对比通过。详细证据及未覆盖原生边界见[开发记录](../development/novel-story-planning-cli.md)。此前“章节移卷范围待审计”的这条缺陷已解决，三个增量辅助读和共享界面/原生联合验收仍须继续。


### 增量辅助读取投影（2026-12-03）

固定基准79项之外的三个现有IPC已补齐CLI-only入口；运行时操作定义119项，已发布小说IPC覆盖82项，不改变79项历史统计分母。

| 增量读取 | 既有IPC | CLI与边界 |
|---|---|---|
| 最近章节 | `novel_chapter_recent_list` | `novel chapter recent --project-id ID [--limit N]`，按updatedAt/createdAt/id稳定排序，上限100，返回chapters/limit/truncated及每章revision，不读正文 |
| 规划摘要 | `novel_story_planning_summary` | `novel planning summary --project-id ID`，只读brief和大纲/剧情线计数，附briefRevision/outlineRevision/plotlineRevision，不加载节点、剧情线明细或关联 |
| 最近事件 | `novel_timeline_recent_events` | `novel timeline recent --project-id ID [--limit N]`，上限50，返回events/limit/timelineRevision，不加载事件关系、呈现或全场景 |

CLI使用公共limit入参（默认50），范围外值按各投影上限约束；原IPC默认20和响应形状保持不变。三个读取复用连接内核心和项目授权，归档/只读允许读取，未授权与撤权均拒绝；不新增写权限、MCP/REST/import承诺或数据表。多个SQL语句的计数/内容/版本共享读事务；原UI最近章节与规划摘要也补齐同快照读取。

定向4项、全小说261项、Agent公共层537项、真实CLI进程专项1项及工作树MSVC编译通过。本机显式只读调用三投影、Project Manifest/119项能力发现、100/50限额、正文不返回与读取不改变资源版本/Operation数量通过。异常正文、非窗口事件、节点/剧情线明细用BLOB夹具验证投影不会退回全量加载；两个独立文件数据库连接验证原UI与CLI摘要的一致快照。证据及原生未覆盖项见[开发记录](../development/novel-story-planning-cli.md)。Breaking Change: No。

### 桌面线索删除复用 CLI 影响预览（2026-12-05）

线索关联目标改名后，线索自身版本可以保持不变。桌面现在从同一业务核心读取影响及指纹，在确认框展示关联和状态历史的实际数量。确认删除时在同一写事务重算指纹，版本或影响已变化时拒绝旧确认。再次预览并确认后删除线索及其从属数据，保留关联目标和正文。

既有快照 IPC 增加可选 `deleteId`，既有删除 IPC 增加可选 `previewHash`。旧调用形状和 CLI 响应保持兼容，当前桌面只允许使用完整预览确认。无迁移，已发布操作数量保持 119 项。Breaking Change: No。

### 桌面稿件历史复用 CLI 影响预览（2026-12-05）

稿件历史的删除和恢复在桌面显示真实影响计数。删除校验绑定该快照的审校引用，恢复校验正文、历史与本章审校关联。再次确认时由写事务重算同一指纹，范围变化后须重新预览。恢复前自动保存当前正文，删除仅解除快照关联并保留审校文字和证据。

既有快照详情 IPC 增加可选 `previewAction` 供桌面读取 `restore` 或 `delete` 预览，两个写入 IPC 增加可选 `previewHash`。旧调用和 CLI 响应形状兼容，无迁移及新增操作。Breaking Change: No。

### 桌面卷章删除复用 CLI 影响预览（2026-12-05）

卷章删除确认绑定快照版本、影响指纹及项目归属。CLI 在确认前新增卷内章节时，原预览不可继续提交。章节删除区分永久级联、解除引用与弱引用失效，审校定位解除后保留原问题和证据。若作者在确认框先保存草稿，界面重新读取影响并等待新版确认。

外部卷章操作触发章节树后台刷新，可继续操作已打开的章节菜单。真实 WebView2 验证 CLI 新增另一章后，原菜单仍可打开删除预览。

既有影响读取 IPC 增加可选 `withConfirmation` 以返回完整预览，既有删除 IPC 增加可选 `confirmation`。旧调用形状和 CLI 保持兼容，无迁移及新增操作。Breaking Change: No。

### 桌面审校与连续性删除复用 CLI 影响预览（2026-12-05）

审校轮次确认显示会删除的问题及历史数，单条审校问题确认显示历史数。连续性问题确认显示证据和历史数，保持仅已驳回、已修复及需复核的状态可删。桌面和 CLI 在同一事务核心校验预览版本与指纹，目标或从属记录变动后重新确认。正文、正式设定和版本快照保留。

审校快照 IPC 增加可选 `deletePreview`，连续性快照 IPC 增加可选 `deleteFindingId`，对应写入增加可选 `previewHash`。旧调用形状及发布 CLI 兼容，无迁移、新增 IPC 或 CLI 操作。Breaking Change: No。

### 桌面弧光、节点与关系阶段删除复用 CLI 影响预览（2026-12-05）

弧光确认显示会随之删除的节点数。节点及关系阶段确认展示归属关系会保留。新增或变更子节点时，写事务根据最新影响拒绝旧确认。既有快照增加可选 `deletePreview`，三个删除 IPC 增加可选 `previewHash`。保持旧调用形状与发布 CLI 兼容，无迁移或新增操作。Breaking Change: No。

### 桌面解除人物关系复用 CLI 影响预览（2026-12-05）

解除人物关系前显示会删除的关系阶段数及保留的人物。确认后的写事务校验原预览的关系版本和影响指纹。关系列表 IPC 增加可选 `deleteId`，解除 IPC 增加可选 `projectId`、`previewHash`，旧调用形状和发布 CLI 继续兼容。无迁移或新增操作。Breaking Change: No。

### 公共写作事项的额外链路（2026-12-04）

已发布小说专业IPC的82项覆盖与119项操作清单，另有公共项目服务的写作事项、普通任务关联和设置。公共 `project item list|get|save|delete-impact|delete --project-id ID` 支持小说及其他项目类型，沿用事项原生业务核心、身份权限、版本与幂等。Development 专用别名限定开发项目。本组不扩充小说领域计数，MCP/REST/文件入口范围保持。参数与兼容边界见[共用事项CLI规范](../agent-workspace/development-items-acceptance.md#10-共用事项-cli-与小说写作事项2026-12-04)。

原生已验证概览接收 CLI 企划修改、人物草稿冲突与删除、世界观双向版本流及地点删除、写作事项双向刷新与级联确认、CLI 关联任务后从界面解除、本章资料备注冲突与双向保存。新版真实 CLI 复验旧列表及正文读写，运行时发现 119 个小说操作。其他场景的证据见[开发记录](../development/novel-story-planning-cli.md)。Breaking Change: No。

原生项目设置已验证 CLI 改名、描述、项目目标和目标日期自动刷新。基础信息和目标资料的旧草稿均被拒且无写入，采用新版后从桌面保存，CLI 可回读最新项目根资料。[联合验收脚本与证据](../development/novel-story-planning-cli.md#可复跑的桌面联合验收)。

已打开的工作台在收到已提交的项目根 Operation 后刷新项目选择器。真实 WebView2 验证了 CLI 新建的小说直接出现在已打开的下拉列表中。列表并发读取时以最后发起的请求更新界面。此修复复用已有 Operation 同步，无 API 或数据库变化。

## 小说候选的桌面接口（v138）

三个新增接口仅面向桌面 UI，不自动注册 CLI、MCP 或 REST：

| IPC | 参数 / 结果 |
| --- | --- |
| `novel_candidate_get` | `{noteId}`；返回 null 或候选记录 |
| `novel_candidate_save` | `{noteId,sample,researchNoteIds,status,reason,expectedRevision}`；`status` 只接受 `candidate/shelved`，搁置原因去空白后必填；首次保存传入 `expectedRevision: 0` |
| `novel_candidate_adopt` | `{noteId,projectName,reason,expectedRevision}`；立项原因必填，使用该候选最新已保存的非空样稿和调研，返回完整候选 |

候选结构为 `{noteId,sample,researchNoteIds,status,reason,projectId,revision,history}`；`history` 保存 `{status:'shelved'|'adopted',reason}`，进入搁置、修改搁置原因或正式立项时追加，恢复候选和修改样稿不清除旧决策。相同内容保存、成功立项请求重放均不重复追加。

`novel_candidates` 由独立迁移 v138 建立，样稿最多 8 MiB，调研最多 100 条，原因最多 4000 字符。原灵感笔记 ID 是候选身份；笔记、项目和调研均为稳定弱引用，没有删除级联。新候选要求原笔记存在，新加调研要求笔记存在；已有候选的样稿、已保存调研 ID 和决策在笔记丢失后仍可读取。正式立项通过 `workspace_resource_links(kind='note')` 挂载原笔记及调研，目标丢失时保留关联并返回 `targetExists=false`，不补造笔记、不改笔记原文或原归属。

立项在同一写事务内调用统一 `creation::create_with_conn`，同时写入项目根和初始计划、首章原样稿、基础 draft 企划、资源关联及 adopted 候选。新项目采用 metadata-only，不创建外部目录；企划只建立作品名与可编辑空骨架，不自动复制或推测笔记内容。首章之后的编辑不会回写候选原样稿。

候选保存与立项均检查 `expectedRevision`，跨窗口旧版本返回冲突。立项以原 noteId、项目名、原因和已读版本形成稳定请求摘要；同一成功请求重放只返回原候选，参数变化或再次立项拒绝。任一步失败回滚全链路，重试无需补造项目或清理孤儿数据。v138 将候选表登记到现有 core 备份与恢复顺序，旧备份没有候选段时不生成候选；不修改已发布迁移和 manifest 版本。

Breaking Change: No。聚焦用例位于 `src-tauri/src/commands/novel_candidates/tests.rs`，覆盖版本冲突、原因校验、历史保留、首章与原样稿分离、弱引用、失败重试及跨窗口重复立项。实际执行结果见[立项与重开验收](13-测试验收与质量门禁.md#8-立项前试写与重开)。

## v142 与 v143 增量接口

TXT 导出 `novel export create` 可在原确认载荷中可选传入 `chapterIds`，导出范围固定记录为全书或选章。企划新增 `source-notes`、`source-note`、`save-with-adoptions`、`adoptions` 和 `adoption-note`，按本书关联与主体笔记权限读取来源，保存时同时检查企划及笔记版本。桌面通过三个 `novel_story_brief_*adoption*` 命令保存与回查同一历史。Breaking Change 为 No，原导出和企划保存接口继续支持原调用。

### 连续性发现转审校（v152）

1. `taskdock novel continuity-finding review-preview --project-id ID --finding-id ID --review-round-id ID` 返回发现和审校轮次版本、证据、正文基线方案与 `previewHash`。
2. `taskdock novel continuity-finding review-convert --project-id ID --payload-file PATH --request-id ID` 接受 `{findingId,reviewRoundId,expectedFindingRevision,expectedRoundRevision,previewHash,confirm:true}`。也可用 `--payload JSON`。范围、版本或预览变化时重新预览再确认。重复请求可重放，已转入的发现只返回原问题及凭证 ID。
3. `taskdock novel continuity-finding review-source --project-id ID (--issue-id ID | --finding-id ID)` 按一端查回冻结来源。一端被删除后，另一端仍能读取快照；有原发现时可继续定位当前发现。

桌面 IPC 为 `novel_continuity_review_preview`、`novel_continuity_review_convert`、`novel_continuity_review_source`。MCP 对应 `taskdock_novel_preview_continuity_review`、`taskdock_novel_convert_continuity_review` 和 `taskdock_novel_get_continuity_review_source`。MCP 参数使用 snake_case，既有请求键为 `requestId`。转换在同一事务内保存审校问题、来源，以及需要时的正文基线。目录、正文、发现状态和原证据保持原样。旧 API 继续可用。详见 [ADR-NOVEL-011](ADR-NOVEL-011-连续性检查Finding与证据模型.md#8-显式转入审校2026-12-08v152)。

### 大纲计划与实际写作进度

`novel_outline_progress_read(projectId)` 是新增的只读桌面 IPC。按同一项目的 SQLite 读快照返回 `projectId`、`outlineRevision`、实际卷 `volumes`、实际章摘要 `chapters` 和大纲节点 `nodes`。章条目含卷 ID、卷名、章名、正式正文字数与排序字段，按作品卷章顺序返回，未分卷章在末尾。大纲条目保留作者状态、层级和目标章 ID，以便区分有效计划和已搁置计划。归档项目可查阅。此读取不载入正文全文，无新增数据表，既有接口兼容。

### 大纲采用企划字段（v155）

- `novel_outline_brief_refs_list(projectId, nodeId?, chapterId?)` 读取项目、节点或章节范围的采用关系。返回企划版本、节点采用关系版本、当时的条件与当前值。仅已采用字段的当前值与原值不同才标记待复核。单个节点读取包含尚未采用的版本 `0`。
- `novel_outline_brief_refs_save(projectId, nodeId, fields, expectedBriefRevision, expectedRefsVersion)` 按已选字段完整保存。保存时重新读取同一项目的企划，将字段当前值取证为采用依据。空列表清空关系，仍保留递增的关系版本；旧窗口提交会被拒绝。归档项目可查阅，写入要求进行中。
- 本次新增桌面 IPC，既有公开命令签名兼容。正文与审校按实际关联章节复用读取。

### 修订及复查历史（v153–v154）

| 通道 | 入口及参数 |
| --- | --- |
| 桌面读取审校 | `novel_review_workflow_snapshot`、`novel_review_workflow_evidence`，均接收 `{projectId,issueId}` |
| 桌面处理 | `novel_review_workflow_start`、`novel_review_workflow_review`、`novel_review_workflow_reopen` 接收 `{projectId,input}` |
| 桌面读取连续性 | `novel_continuity_observations_list` 接收 `{projectId,findingId,limit?,offset?}`，`novel_continuity_observation_get` 接收 `{projectId,observationId}` |
| CLI | `taskdock novel review-issue workflow --project-id ID --issue-id ID`，`taskdock novel continuity-finding observations --project-id ID --finding-id ID [--limit N] [--offset N]`，`taskdock novel continuity-finding observation --project-id ID --observation-id ID` |
| MCP | `taskdock_novel_get_review_workflow`、`taskdock_novel_list_continuity_observations`、`taskdock_novel_get_continuity_observation`，参数使用 snake_case |

连续性观察列表与单条读取增加可空的 `runScopeName`，返回原运行保存的范围名称，不受快照最近 20 次运行的限制。仅在项目、运行和基线范围一致时提供。原运行已裁剪、名称为空或范围失配时返回 `null`，旧端可能缺少该字段。`runAvailable` 仍只表示原运行是否存在。无迁移，Breaking Change: No。

桌面写入要求明确确认和 `requestId`，并验证 `expectedIssueRevision`。开始与复核还需实际章节 ID、`expectedChapterRevision`、`expectedContentSha256`。人工复核明确提交当前周期、通过或未通过，以及核对依据。桌面人工复核可选传 `input.observationId`。选择历史记录时，在保存事务内核验其结构规则来源；再次使用同一请求 ID 改选凭证会被拒绝。工作流历史通过可选 `context.continuityObservation` 返回当时引用。CLI/MCP 延用只读权限。旧调用及历史记录兼容（Breaking Change: No）。复查分页按序号倒序，默认每页 20 条、起点为 0，返回 `total` 和 `hasMore`。原 Finding 结果可附带 `latestObservation` 摘要。旧状态和删除接口保留，兼容变更。

### 正文批注 CLI 直读

用户可直接让 AI 通过已使用的 TaskDock CLI 查阅指定章节的人工批注，无需额外调度器、AI 执行服务或批注取证授权弹窗。

```powershell
taskdock novel chapter annotations --project-id PROJECT_ID --chapter-id CHAPTER_ID --limit 50 --offset 0 --json
taskdock novel chapter content --project-id PROJECT_ID --chapter-id CHAPTER_ID --json
```

- 操作 `novel.chapter.annotations.read` 仅通过 CLI 开放，复用本机 CLI 或已注册 Agent 的既有 `projects.read` 和项目授权。要求明确项目、有效目录中的章节；不跨章/项目扫描，不开放 MCP、REST 或文件导入，不读取本机未保存稿，也不修改批注、正文或运行 AI。同步尚未到达桌面库的移动端批注不会出现在本次查询。
- `data` 是未删除批注数组，按 `revision,id` 稳定排列；每页默认 50，上限 50，按 `meta.pagination.next_offset` 继续，`has_more=false` 结束。多页读取期间若章节版本不同，重新读取；分页不是跨次调用的冻结快照。
- 条目提供 `projectId/chapterId/annotationId/annotationRevision`、`currentChapterRevision/currentChapterSha256`、`paragraphIndex/quote/note/anchorHash/chapterHash`、`recordKind/quality/reason/evidence`。`recordKind=excerpt` 为无有效人工意见的摘录，仅作参考；`annotation` 为有意见的批注，异常为 `unknown`。摘录仍返回引用内容，`quality=unverified/reason=reference_only/evidence=null`，不会成为 AI 修改任务。`chapterHash` 是批注所记录的原始基线，并非当前正文哈希；损坏或范围不匹配的条目不返回正文片段与意见。
- `verified_current`：唯一原文定位及批注/章节指纹均经同一实际取证逻辑核验；`evidence` 含 `packageId` 与 `byteStart/byteEnd`（原正文 UTF-8 半开字节区间，不是字符索引）。`stale`：源已变化；`unverified`：缺少基线/有效意见、无法确认定位或项目只读；`invalid`：记录异常。后三种 `evidence=null`，不得猜测锚点、临时替换哈希、假装仍在原段落，或把批注当成已处理。

AI 处理规则：先读批注与同版正文，核对章节版本和哈希。默认输出建议供作者审阅；对于 `verified_current` 可返回既有严格四字段 JSON `{"packageId":"实际 evidence.packageId","before":"实际 evidence.quote","after":"建议替换文本","reason":"修改理由"}`，交给作者的批注建议预览和采纳流程。该 JSON 不声明 AI 已被应用内调用或已写入正文；已有注册 Agent 私有交付链仍按原权限运行，不是 CLI 阅读的前置条件。

若作者明确授权 AI 直接修改指定章节，仍可使用原有 `novel chapter update-content --project-id PROJECT_ID --chapter-id CHAPTER_ID --expected-revision READ_REVISION --file REVIEWED_UTF8_FILE --request-id REQUEST_ID --json`，要求既有项目写权限、完整正文和刚核对的正文版本，冲突后重新读批注与正文再判断，不自动重放旧方案或标记批注已解决。该普通正文写入不等价于专用批注采纳凭证；需要明确采纳记录时走作者审阅入口。

本增量为 CLI-only 只读源码接线及合成测试新增；本轮尚未运行编译、真实 CLI 或用户库，不宣称原生验收已通过。无数据库迁移、AI 服务接入或新授权模式。

### 小说创作规范 CLI

小说空间内作者维护的创作规范是项目级写作约定，作用类似本项目的 AGENTS.md，但不替代正文事实、世界观资料、原始证据或访问权限。AI 进入任何新小说项目、续写、修订、审校或处理批注前，先读取当前项目的最新创作规范。

```powershell
taskdock novel rules get --project-id PROJECT_ID --json
```

`list` 是同一完整聚合快照的等价读法，不分多页（避免遗漏）。操作 `novel.rules.get` 仅 CLI，复用既有 `projects.read` 和小说项目授权；归档小说可读，两个读取命令都不改动规则。两条命令调用与作者桌面视图完全相同的实际存储读取函数，不生成默认规则，不把未授权 AI 输出、故事事实、项目外文件或其他作品猜测成规范。

统一 JSON 信封 `data` 包含 `projectId/schemaVersion/revision/versionToken/updatedAt/rules/effectiveMarkdown`；`rules` 按 `sortOrder` 稳定排列，包括已禁用项及服务端记录的来源 `source=author|cli|agent`（桌面作者、使用本机 CLI 的身份、已注册 Agent；不能由提交方伪造），每条含 ID、category、title、body、enabled、sortOrder。类别为 `authority`（权威与优先级）、`forbidden`（禁止事项）、`style`（文风与叙事）、`ai_execution`（AI 执行）。实际执行仅采纳 `enabled=true` 的条目，以 `effectiveMarkdown` 为完整有效规则文本；无任何已启用项时该字段为空字符串，不代表生成了默认规范。`revision=0`、`rules=[]`、`updatedAt=null` 表示作者尚未保存规则。版本令牌也绑定恢复代次；切换项目、继续新写作任务或发现正文/规则变化时重新读取，不把旧规则当成当前版本。

### 创作规范授权编辑

作者可在桌面编辑，也可让已有项目写权限的 AI 直接编辑，无须额外弹窗或另行配置执行器。读取和写入共享 v183 真实模型与有效 Markdown，不另存一套规则。

```powershell
taskdock novel rules get --project-id PROJECT_ID --json
taskdock novel rules save --project-id PROJECT_ID --payload-file rules-edit.json --request-id REQUEST_ID --json
```

`rules-edit.json` 必须是 `{ "expectedRevision": <刚读取的 data.revision>, "expectedVersionToken": "<刚读取的 data.versionToken>", "rules": [ ... ] }`。每条 draft 仅 `{id,category,title,body,enabled,sortOrder}`；保留本次不修改的规则和原 UUID，新增规则使用新 UUID，不传 `source`、项目 ID 或其他只读字段。整个规则文档替换，省略旧规则即移除，清空文档须显式 `rules:[]`；顺序、唯一性和字段大小通过同一模型校验（最多 80 条、文档 64 KiB，CLI 载荷 70 KiB）。也支持 `--payload JSON`，不可同时传两者。

`novel.rules.save` 仅 CLI，要求明确用户授权、现有 `projects.write`、对应 active 小说项目，以及当前版本及恢复感知令牌同时匹配。读取或作品内规则本身不授予写权限。旧版本不能覆盖新版本；冲突后先重新读取并核对差异，不能自动把旧整份文档重新提交。已注册 Agent 的相同 requestId/精确输入只恢复本次成功的原响应，不重写后续版本；权限撤销后仍拒绝重放。重放响应是历史结果，不证明当前规则仍未变化；继续编辑前重新 `get`。操作来源由真实 CLI 身份推导；未修改的规则保留原来源，改变或新增的规则记录 `cli` 或 `agent`，桌面作者编辑记录 `author`。作者后续审阅、禁用或移除仍使用同一规则文档。不得将 AI 编辑规则当成正式创作设定已确认。

CLI 阅读不改变规则、正文、批注、规范版本或正式设定；授权保存只改创作规范，不自动执行 AI 或改写正文。既有正文写入权限、人工批注取证及作者采纳流程均保持原边界。不同小说规则不得混用，也不能把规范文字误当作已发生剧情。

当前实现为 v183 存储与 CLI 增量源码接线，专项测试已写入但未运行；不宣称新增数据库迁移或 CLI 已通过真实进程验收。
