# 10｜Agent / CLI / MCP / REST 接入规范

## 1. 架构原则

小说 Agent 接入复用公共 Agent Access Layer，不创建第二套小说 Agent 身份、权限、会话或审计系统。领域适配器位于 `src-tauri/src/agent_access/domains/novel.rs`；MCP 定义在 `domain_mcp.rs`；导入路径在 `domain_import.rs`；底层复用 `novel_workspace.rs` 和 `project_workspace.rs` 的领域函数。

## 2. 已观察到的 operation/tool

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

## 6. 完整 CLI 接通任务（2026-11-29 启动，进行中）

目标：桌面现有小说业务全部具备可发现、可授权、可验证的 CLI 链路，不以部分基础读写作为完成条件。
基准为当前 79 个已注册小说 IPC；下表用于逐项追踪业务覆盖，CLI 与 IPC 不要求一对一同名。
通用项目/事项/关联/设置复用已有公共 CLI，后续须共同验证；未实现的出版导出、写作日历、AI 辅助不伪装成现有能力。

写入验收统一要求：项目授权与归属、归档只读、版本前置条件、requestId 幂等、Operation 与业务同事务、UI 修改后冲突检测、失败回滚；删除/恢复/覆盖还须明确确认与影响预览。
真实 CLI 隔离数据调用与回读、注册 Agent 权限负例、并发与重放均通过后才标为已验证。

| 既有业务入口 | CLI 对应 / 当前进度 |
|---|---|
| `novel_character_arc_snapshot` | 待接通 |
| `novel_character_arc_save` | 待接通 |
| `novel_character_arc_delete` | 待接通 |
| `novel_character_arc_node_save` | 待接通 |
| `novel_character_arc_node_delete` | 待接通 |
| `novel_relation_stage_save` | 待接通 |
| `novel_relation_stage_delete` | 待接通 |
| `novel_story_thread_snapshot` | 待接通 |
| `novel_story_thread_save` | 待接通 |
| `novel_story_thread_delete` | 待接通 |
| `novel_story_thread_links_set` | 待接通 |
| `novel_continuity_snapshot` | 待接通 |
| `novel_continuity_run` | 待接通 |
| `novel_continuity_finding_update` | 待接通 |
| `novel_continuity_finding_delete` | 待接通 |
| `novel_continuity_ai_import` | 待接通 |
| `novel_chapter_delete_impact` | 待接通 |
| `novel_volume_delete_impact` | 待接通 |
| `novel_manuscript_revision_list` | 待接通 |
| `novel_manuscript_revision_get` | 待接通 |
| `novel_manuscript_revision_create` | 待接通 |
| `novel_manuscript_revision_diff` | 待接通 |
| `novel_manuscript_revision_restore` | 待接通 |
| `novel_manuscript_revision_delete` | 待接通 |
| `novel_review_snapshot` | 待接通 |
| `novel_review_round_save` | 待接通 |
| `novel_review_round_delete` | 待接通 |
| `novel_review_issue_save` | 待接通 |
| `novel_review_issue_delete` | 待接通 |
| `novel_story_planning_snapshot` | 待接通 |
| `novel_story_brief_save` | 待接通 |
| `novel_outline_node_save` | 待接通 |
| `novel_outline_node_delete` | 待接通 |
| `novel_outline_node_move` | 待接通 |
| `novel_outline_reorder` | 待接通 |
| `novel_plotline_save` | 待接通 |
| `novel_plotline_delete` | 待接通 |
| `novel_plotline_reorder` | 待接通 |
| `novel_outline_node_plotlines_set` | 待接通 |
| `novel_timeline_snapshot` | 待接通 |
| `novel_timeline_event_save` | 待接通 |
| `novel_timeline_event_delete` | 待接通 |
| `novel_timeline_relation_save` | 待接通 |
| `novel_timeline_relation_delete` | 待接通 |
| `novel_timeline_event_links_set` | 待接通 |
| `novel_event_presentation_save` | 待接通 |
| `novel_event_presentation_delete` | 待接通 |
| `novel_scene_planning_snapshot` | 待接通 |
| `novel_scene_save` | 待接通 |
| `novel_scene_delete` | 待接通 |
| `novel_scene_reorder` | 待接通 |
| `novel_scene_links_set` | 待接通 |
| `novel_scene_chapter_impact` | 待接通 |
| `novel_character_list` | 已有入口：`character list`（本轮未复验） |
| `novel_character_get` | 新增 `character get`；分发/项目隔离/注册 Agent 权限及真实外部进程回读通过 |
| `novel_character_save` | `character save --payload JSON`；创建/局部更新、版本/幂等/真实进程及组件刷新通过，原生联动待验 |
| `novel_character_delete` | 待接通 |
| `novel_character_relation_list` | 待接通 |
| `novel_character_relation_save` | 待接通 |
| `novel_character_relation_delete` | 待接通 |
| `novel_worldview_list` | 已有入口：`worldview list`（本轮未复验） |
| `novel_worldview_get` | 新增 `worldview get`；分发/项目隔离/注册 Agent 权限及真实外部进程回读通过 |
| `novel_worldview_save` | `worldview save --payload JSON`；创建/局部更新、版本/幂等/真实进程及组件刷新通过，原生联动待验 |
| `novel_worldview_delete` | 待接通 |
| `novel_entity_ref_list` | 已有入口：`ref list`（本轮未复验） |
| `novel_entity_ref_add` | 待接通 |
| `novel_entity_ref_update` | 待接通 |
| `novel_entity_ref_delete` | 待接通 |
| `novel_entity_ref_reorder` | 待接通 |
| `novel_overview_stats` | 待接通 |
| `novel_project_goal_save` | 待接通 |
| `novel_volume_list` | 待接通 |
| `novel_volume_save` | 待接通 |
| `novel_volume_delete` | 待接通 |
| `novel_chapter_list` | 已有入口：`chapter list`（本轮未复验） |
| `novel_chapter_get` | 已有入口：`chapter get / content`（本轮未复验） |
| `novel_chapter_save` | 待接通 |
| `novel_chapter_save_content` | 已有入口：`chapter update-content`（本轮未复验） |
| `novel_chapter_delete` | 待接通 |

### 当前验证记录

2026-11-29：领域定向 8 项通过；注册 Agent CLI 详情读取权限定向 1 项通过（无项目授权、无 projects.read、授权成功）。均为隔离内存数据库测试，未替代真实外部 CLI 进程验收。小说操作注册现为 9 项，其中新增两项仅声明 CLI；MCP/REST 未扩展这两项。完整任务仍在进行中。

### 人物/世界观写入增量（2026-11-30，原生联动待验）

- 输入为 camelCase JSON，拒绝未知字段；创建人物需要 name，创建设定需要 kind/name；更新需 id 与 expectedRevision，未传字段保留原值。
- 详情读取新增 revision，供后续更新使用。UI 保存与 Agent 保存共享同一事务内业务核心，UI 也推进版本，避免时间戳未变化时漏检冲突。
- 注册 Agent 复用公共幂等封装、权限与 Operation 守卫；本机未注册身份沿用公共框架的本地事务语义，不能宣称支持跨进程幂等重放。
- 自动化：小说 Rust 回归 118 项通过；注册 Agent CLI 分发专项 2 项通过，覆盖创建/局部更新、重复请求、请求内容冲突、过期版本、归档禁写与 Operation 资源归属；真实 CLI 二进制构建及独立进程专项 1 项通过：注册令牌、创建/回读/更新、跨进程重放、冲突退出码 5、跨项目及撤权后退出码 6。
- 桌面人物/世界观面板复用 `useAgentOperationsStore` 的已提交记录合并刷新，不新增轮询；编辑或隐藏期间停订阅，恢复补读。人物仅回填干净草稿；世界观从最新详情建立编辑基线。组件与订阅回归 69 项通过，尚未替代原生桌面验收。
- 全项目类型检查尚未通过：本轮最终执行输出为文件列表模块 4 处错误（`MAX_TRAIL_GHOST` 未使用、3 处 `type-trail` 类型不匹配），均在其他任务正在修改的文件；本次小说相关文件未报类型错误。不能据此宣称全项目门禁通过。
- 证据日志：`tmp/acceptance/novel-cli-completion/` 下 `novel-rust-tests-20261130.log`、`novel-object-cli-tests-20261130.log`、`real-cli-process-tests-20261130.log`、`object-ui-tests-20261130.log`（本地临时证据，不提交数据库或令牌）。
- 尚未验收：原生桌面已打开面板的数据刷新、全部其他矩阵行。不能把这些写入入口标为完整链路通过。
