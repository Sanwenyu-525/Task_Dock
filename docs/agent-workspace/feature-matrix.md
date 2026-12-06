# 功能矩阵（模块 × 接口）

状态标记：**已实现** = 代码完成且有测试；**部分** = 已实现但有限制；**未实现** = 仅有文档或空壳。

| 模块 | CLI | MCP | REST | 文件 | 说明 |
|---|---|---|---|---|---|
| 项目查询 | 已实现 | 已实现（`taskdock_list_projects`） | 已实现 | 已实现（投影） | 规划项目 + 项目工作空间 |
| 项目状态 | 已实现 | 已实现（`taskdock_get_project_status`） | 已实现 | 已实现 | 进度/功能计数/风险 |
| 任务查询 | 已实现（含项目分页） | 已实现（`taskdock_list_tasks`，含项目分页） | 已实现（含项目分页） | 已实现 | 项目与任务授权交集先于分页 |
| 创建任务 | 已实现（可关联项目） | 已实现（`taskdock_create_task`，可关联项目） | 已实现（可关联项目） | 受控导入 | 创建与项目关联同事务 |
| 已有任务关联/解绑 | 已实现 | 已实现 | 已实现 | 未开放 | 双重授权，重复设置关系幂等 |
| 修改任务 | 已实现 | 已实现（`taskdock_update_task`） | 已实现（PATCH） | 受控导入 | 必须带 `base_revision` |
| 完成任务 | 已实现 | 已实现（`taskdock_complete_task`） | 已实现 | 受控导入 | 走 `update_task_inner`，保留完成事件 |
| 规划查询 | 已实现 | 已实现（`taskdock_list_plans` 等） | 已实现 | 已实现 | 里程碑/功能/步骤/活动 |
| 计划管理、里程碑编辑 | 仅项目创建时带初始计划 | 已实现 | 仅项目创建与计划执行状态更新 | 未开放 | MCP 可新增、激活、归档、恢复计划，创建和修改里程碑 |
| 项目结项检查与归档 | 可修改归档状态 | 已实现（带结项检查） | 可修改归档状态 | 未开放 | MCP 在同一事务复查阻塞后归档 |
| 知识检索 | 已实现 | 已实现（`taskdock_search_knowledge`） | 已实现 | 已实现 | 复用分块检索 |
| 知识写入 | 已实现 | 已实现（`taskdock_create_knowledge`） | 已实现 | 受控导入 | 需 `knowledge.write` |
| 决策记录 | 已实现 | 已实现（`taskdock_create_decision` 等） | 已实现 | 已实现 + 导入 | 新表 `agent_decisions` |
| Skill 查询 | 已实现 | 已实现（`taskdock_list_skills`） | 已实现 | 已实现（索引） | 只读 |
| 上下文获取 | 已实现 | 已实现（3 个 context 工具） | 已实现 | 已实现 | Context Engine |
| Agent 工作记录 | 已实现 | 已实现（活动由工具自动记录） | 已实现（`/agents/activity`） | 已实现（registry/sessions） | 只读为主 |
| 交接 | 已实现 | 已实现（创建、读取、流转、报告） | 已实现 | 已实现 + 导入 | 状态机见 handoff 文档 |
| 版本历史 | 已实现 | 已实现（`revision` 字段 + 冲突错误） | 已实现 | 已实现（导出） | 单表计数器 + updated_at 双校验 |
| 搜索 | 已实现 | 已实现（`taskdock_search`） | 已实现 | 已实现 | 跨任务/知识/决策 |
| 同步状态 | 已实现 | 未开放（MCP 不暴露同步写） | 已实现（`/sync/*`） | 已实现 | 文件接口需要明确动作 |
| 小说章节正文 | 已实现 | 已实现（`taskdock_novel_update_chapter_content`） | 已实现（`PUT .../novel/chapters/{id}/content`） | 受控导入（`novel.chapter.content.update`） | 必须带 `base_revision` |
| 漫剧素材元信息/采用 | 已实现 | 已实现（`taskdock_comic_save_media_version` / `..._adopt_media_version`） | 已实现（`PUT .../media-versions/{id}`、`POST .../adopt`） | 受控导入（`comic.media.update` / `comic.media.adopt`） | 采用时被替换版本同事务推进 revision |
| 共用事项列表/详情 | 已实现（`project item list|get`） | 仅原 Development 别名 | 仅原 Development 路由 | 未开放 | 支持五类项目，小说页的写作事项也用同一 `workspace_items` |
| 共用事项创建/更新 | 已实现（`project item save`） | 仅原 Development 别名 | 仅原 Development 路由 | 未开放 | 更新强制 `expected_revision`；共用身份、权限、幂等和版本核心 |
| 开发事项列表 | 已实现（`development item list`） | 已实现（`taskdock_development_list_items`） | 已实现（`GET .../development/items`） | 未开放 | 共享 `workspace_items`；支持父级/阶段/状态/分页 |
| 开发事项详情 | 已实现（`development item get`） | 已实现（`taskdock_development_get_item`） | 已实现（`GET .../development/items/{id}`） | 未开放 | 不存在与跨项目统一为资源不可访问 |
| 创建开发事项 | 已实现（`development item save`） | 已实现（`taskdock_development_save_item`） | 已实现（`POST .../development/items`） | 未开放 | 创建省略 `id/expected_revision` |
| 更新开发事项 | 已实现 | 已实现 | 已实现（`PUT .../development/items/{id}`） | 未开放 | 必须带 `expected_revision`；缺省字段保留 |
| 共用事项删除与影响预览 | 已实现（`project item delete-impact|delete`） | 未开放 | 未开放 | 未开放 | 支持五类项目；须确认预览版本与指纹，有子项须明确允许级联 |
| 删除 | **未实现（默认关闭）** | 未实现 | 未实现 | 未实现 | 破坏性能力不在本轮开放 |
| 远程访问 | 未实现 | 未实现 | 未实现（设置项仅展示为未开放） | 未实现 | 只在 loopback |

## 权限矩阵（能力 → 接口）

| 能力 | CLI | MCP | REST | 文件导入 |
|---|---|---|---|---|
| `projects.read` | ✓ | ✓ | ✓ | ✓ |
| `projects.write` | ✓ | ✓（领域写操作） | ✓ | 写需 write（领域导入） |
| `tasks.read` / `tasks.write` | ✓ | ✓ | ✓ | 写需 write |
| `plans.read` | ✓ | ✓ | ✓ | ✓ |
| `knowledge.read` / `knowledge.write` | ✓ | ✓ | ✓ | 写需 write |
| `decisions.read` / `decisions.write` | ✓ | ✓ | ✓ | 写需 write |
| `context.read` | ✓ | ✓ | ✓ | ✓ |
| `handoffs.read` / `handoffs.write` | ✓ | ✓ | ✓ | 写需 write |
| `skills.read` | ✓ | ✓ | ✓ | ✓ |

默认新建 Agent 为 `disabled` + 无能力；UI 逐个授予。CLI 由本机用户直接执行时视为 `local`
（等价 UI 权限），仍写审计；设置 `TASKDOCK_CLI_READONLY=1` 可强制只读。

## 增强能力评估（第十九节）

| 能力 | 结论 | 理由 |
|---|---|---|
| Agent 自动发现 Workspace | 已实现（文件 + manifest） | manifest 携带 protocol/端口/CLI 路径，足够发现 |
| 自动生成接入说明 | 已实现 | manifest 的 `interfaces` + UI 复制接入说明 |
| 多 Agent 共享工作记忆 | 部分 | 交接 + 上下文 + 活动记录；不做实时消息总线 |
| Agent 间消息传递 | 未实现 | 需要长连接/推送，超出本轮，交接轮询已够用 |
| 成果自动归档 | 部分 | 工作报告 + 导出目录；不做自动清理 |
| 任务变更通知 | 未实现（计划） | 需要事件订阅；当前用 `planning-changed` 到 UI |
| Agent 订阅项目事件 | 未实现 | 同上，避免引入长连接 |
| 任务认领与锁定 | 未实现 | 需要租约与超时回收；先靠 revision + 交接归属 |
| 上下文快照 | 已实现 | `context/current.md` + `exports/` |
| 关键决策自动提取 | 未实现 | 需要模型判断，易把推测当事实，不做 |
| 知识贡献质量评分 | 未实现 | 无客观口径 |
| 过期知识提醒 | 未实现 | 可在后续用 `updated_at` 阈值做只读提示 |
| 重复知识检测 | 部分 | 写入时按 `content_hash` 判重并返回已存在文档 |
| Agent 成果版本比较 | 部分 | 交接/报告有 revision 与历史行；无 diff 视图 |
| 跨项目知识复用 | 已实现 | 知识库可跨项目检索（`kb_ids` 过滤） |
| 通用 Workspace 协议 | 已实现 | `manifest` + 协议版本 + 文件布局，其他软件可只读接入 |

## 统一项目创建（2026-11-21）

| 能力 | 状态 | 说明 |
|---|---|---|
| 项目列表按项目根去重 | 已实现 | 同一项目不再返回「planning + workspace」两行 |
| 项目详情接受计划 ID | 已实现 | 返回 `projectId` / `planId` / `plans`，授权按项目根 |
| 计划列表独立 | 已实现 | `GET /plans` 条目带 `projectId`、`isActive` |
| 四入口共用创建服务 | 已实现 | UI IPC / CLI / MCP / REST 同一事务与幂等 |
| `projects.create` 独立授权 | 已实现 | 无该能力时 `project_rw` 也不能创建 |
| 目录三模式 + 补偿 | 已实现 | `create_new` 仅本机人类：UI 弹窗与未带 token 的 CLI；Agent 在 CLI/MCP/REST 一律拒绝（v92 统一门禁） |
| Agent 文件协议按项目根 | 已实现 | `projects/{projectId}/plans/{planId}/plan.md` |

## 统一授权与幂等归属（2026-11-22，v92）

| 能力 | 状态 | 说明 |
|---|---|---|
| 幂等请求归属隔离 | 已实现 | `project_create_requests`（v92）：同主体重试返回原项目，跨主体相同 requestId 独立创建，无跨 Agent 授权 |
| 授权判定统一 | 已实现 | `require` 四层（身份→scope→capability→grant），CLI/MCP/REST 同规则；`taskdock_update_project` 需 `projects.write` 能力 |
| 项目列表授权过滤 | 已实现 | 全局能力返回全部；项目级授权返回被授权项目；无授权 FORBIDDEN |
| `projects.write` 更新链路 | 已实现 | MCP + REST PATCH + CLI `project update`（第五轮起 `--base-revision` 必填）同走项目根服务（expectedRevision→409） |
| MCP 设置 UI 项目根授权 | 已实现 | 数据源改项目根列表，授权按根 ID 匹配名称；能力清单补齐项目族 |

## Project/Plan 双聚合（2026-11-22，第三轮）

| 能力 | 状态 | 实现锚点 |
|---|---|---|
| 项目根 revision（乐观并发） | 已实现 | `workspace_projects.revision`（v93）+ `update_project_fields_tx` 同事务读→比对→+1；`check_expected_revision_tx` 唯一实现 |
| REST 双聚合端点 | 已实现 | `PATCH /api/v1/projects/{id}`（根聚合，返回 ProjectSummary）+ `PATCH /api/v1/plans/{planId}`（计划聚合，只含执行状态/排序，严格 PlanId，返回 PlanningProject）；旧执行状态传项目端点 → 400 指路 |
| MCP 根读模型 + 计划工具 | 已实现 | `taskdock_list_projects/get_project/update_project` 按项目根（根 revision、activePlanId、plans）；新增 `taskdock_get_plan`/`taskdock_update_plan`；`project_id` 接受旧计划 ID 归一根 |
| CLI project update | 已实现 | `taskdock project update <id> --name/--description/--goal/--status active\|archived/--target-date/--base-revision`；共享项目根校验；操作记录 `project.update` |
| 创建授权单事务 | 已实现 | `agent_access::project_creation::create_for_agent(_in_conn)`：MCP/CLI/REST 三入口共用；授权失败整体回滚；**仅 created=true 授权**，重放不恢复已撤销授权 |
| 幂等 fail-closed | 已实现 | 缺行 ID Agent 创建拒绝；Agent 永不进人类历史兜底；actor/principal 记真实主体 |
| 双 revision 独立性 | 已测试 | 改根只动根 revision；计划只改执行状态只动计划 revision；各自过期分别 409/Conflict |
| 计划 PATCH 边界（第五轮） | 已实现 | 计划更新只接受执行状态/排序；name/description/targetDate 属项目根，REST schema 不接收、MCP 明确拒绝；没有跨聚合写入路径 |
| 版本令牌必填（第五轮） | 已实现 | REST/MCP/CLI/IPC 通用更新入口缺 revision → Validation；空 PATCH → Validation 且 revision 不变 |
| MCP 计划资源身份（第五轮） | 已实现 | `taskdock_update_plan` 审计/操作记录 `resource_kind=plan`、`resource_id=PlanId`、`project_id=根`；`planning-changed` 带 `kind:plan` + `planId` |

## 专业领域 Phase 1（Novel + Comic，2026-11-23）

状态口径：**已实现** = 四入口代码 + 本轮测试；**未开放** = 未注册操作，Manifest 不展示。
本节记录小说与漫剧的首阶段能力。其余三个领域见下节。

### Novel（7 个操作）

| 操作 | 类型 | MCP 工具 | REST | CLI | 文件导入 |
|---|---|---|---|---|---|
| `novel.chapter.list` | 读（分页） | `taskdock_novel_list_chapters` | `GET .../novel/chapters` | `novel chapter list` | 不适用 |
| `novel.chapter.get` | 读（仅元信息） | `taskdock_novel_get_chapter` | `GET .../novel/chapters/{id}` | `novel chapter get` | 不适用 |
| `novel.chapter.content.read` | 读（正文） | `taskdock_novel_get_chapter_content` | `GET .../novel/chapters/{id}/content` | `novel chapter content` | 不适用 |
| `novel.chapter.content.update` | 写（expectedRevision） | `taskdock_novel_update_chapter_content` | `PUT .../novel/chapters/{id}/content` | `novel chapter update-content` | 支持 |
| `novel.character.list` | 读（分页） | `taskdock_novel_list_characters` | `GET .../novel/characters` | `novel character list` | 不适用 |
| `novel.worldview.list` | 读（分页） | `taskdock_novel_list_worldview` | `GET .../novel/worldview` | `novel worldview list` | 不适用 |
| `novel.ref.list` | 读（分页） | `taskdock_novel_list_entity_refs` | `GET .../novel/refs` | `novel ref list` | 不适用 |

### Comic（20 个操作，2026-11-28）

| 操作 | 类型 | MCP 工具 | REST | CLI | 文件导入 |
|---|---|---|---|---|---|
| `comic.episode.list` | 读（分页，不含 script） | `taskdock_comic_list_episodes` | `GET .../comic/episodes` | `comic episode list` | 不适用 |
| `comic.episode.get` | 读（详情，不含 script） | `taskdock_comic_get_episode` | `GET .../comic/episodes/{id}` | `comic episode get` | 不适用 |
| `comic.episode.script.read` | 读（UTF-8 字节分页） | `taskdock_comic_get_episode_script` | `GET .../comic/episodes/{id}/script` | `comic episode script` | 不适用 |
| `comic.episode.script.update` | 写（全文替换，expectedRevision） | `taskdock_comic_update_episode_script` | `PUT .../comic/episodes/{id}/script` | `comic episode update-script` | 不纳入 |
| `comic.prompt.list` | 读（分页，不含正文） | `taskdock_comic_list_prompts` | `GET .../comic/prompts` | `comic prompt list` | 不适用 |
| `comic.prompt.get` | 读（版本正文，≤240 KiB） | `taskdock_comic_get_prompt_version` | `GET .../comic/prompts/{id}` | `comic prompt get` | 不适用 |
| `comic.skill.list` | 读（分页，不含正文/清单 JSON） | `taskdock_comic_list_skill_snapshots` | `GET .../comic/skill-snapshots` | `comic skill list` | 不适用 |
| `comic.skill.get` | 读（快照正文，≤240 KiB） | `taskdock_comic_get_skill_snapshot` | `GET .../comic/skill-snapshots/{id}` | `comic skill get` | 不适用 |
| `comic.generation.list` | 读（分页，不含实际提示词/上下文/参数） | `taskdock_comic_list_generation_runs` | `GET .../comic/generation-runs` | `comic generation list` | 不适用 |
| `comic.generation.create` | 写（登记外部生成事实，requestId） | `taskdock_comic_create_generation_run` | `POST .../comic/generation-runs` | `comic generation create` | 不纳入 |
| `comic.shot.list` | 读（分页，含 revision，不含历史 assetRefs） | `taskdock_comic_list_shots` | `GET .../comic/shots` | `comic shot list` | 不适用 |
| `comic.media.list` | 读（分页） | `taskdock_comic_list_media_versions` | `GET .../comic/media-versions` | `comic media list` | 不适用 |
| `comic.media.get` | 读（详情 + revision） | `taskdock_comic_get_media_version` | `GET .../comic/media-versions/{id}` | `comic media get` | 不适用 |
| `comic.character.list` | 读（分页） | `taskdock_comic_list_characters` | `GET .../comic/characters` | `comic character list` | 不适用 |
| `comic.character.get` | 读（详情） | `taskdock_comic_get_character` | `GET .../comic/characters/{id}` | `comic character get` | 不适用 |
| `comic.scene.list` | 读（分页） | `taskdock_comic_list_scenes` | `GET .../comic/scenes` | `comic scene list` | 不适用 |
| `comic.scene.get` | 读（详情） | `taskdock_comic_get_scene` | `GET .../comic/scenes/{id}` | `comic scene get` | 不适用 |
| `comic.media.update` | 写（expectedRevision） | `taskdock_comic_save_media_version` | `PUT .../comic/media-versions/{id}` | `comic media update` | 支持 |
| `comic.media.adopt` | 写（expectedRevision） | `taskdock_comic_adopt_media_version` | `POST .../comic/media-versions/{id}/adopt` | `comic media adopt` | 支持 |
| `comic.shot.update` | 写（局部字段，expectedRevision） | `taskdock_comic_update_shot` | `PUT .../comic/shots/{id}` | `comic shot update` | 不适用 |

### 明确未开放

| 能力 | 状态 | 说明 |
|---|---|---|
| 领域删除/批量写入 | 未开放 | 破坏性能力不在 Phase 1 |
| 小说卷/章创建、角色/世界观写入 | 未开放 | 当前只读 + 正文更新；写入仍走 UI |
| 漫剧剧集元数据/角色/场景编辑 | 未开放 | 剧本正文已有受控全文替换；剧集标题/状态/进度、角色/场景仍走 UI |
| 漫剧完整剧本单次读取 | 未开放 | 剧本正文只允许有界分页（`comic.episode.script.read`）；不提供一次返回完整剧本。全文替换需 `expectedRevision` + `requestId`，上限与边界见 [13 §11](../comic-workspace/13-Agent领域能力与安全契约.md) |
| 漫剧剧本历史版本/回滚 | 未开放 | 不新增剧本版本表；revision 是并发令牌，不是历史版本 |
| 漫剧 Skill 快照捕获/删除 | 未开放 | 当前只提供列表与正文读取；捕获仍走 UI 能力中心 |
| 漫剧 Agent 文件导入 | 评估完成 / 未开放 | P2-7 结论为条件式开放，需先补路径安全基线、revision 基线、目录策略与 File 契约测试；最小契约见 [13 §15](../comic-workspace/13-Agent领域能力与安全契约.md) |
| 漫剧生成任务状态机/模型调用 | 未开放 | `comic.generation.create` 只登记外部已发生的生成事实；不发起生成、不写输出素材、不提供任务取消/重试 |

## 游戏、通用、开发领域（2026-11-24）

REST 路径以 `/api/v1/projects/{id}/` 为前缀，CLI 命令使用 `taskdock` 前缀及
`--project-id ID`。列表默认 50 条、最多 200 条，支持 offset。

| 操作 | MCP 工具 | REST | CLI |
|---|---|---|---|
| `game.facts.get` | `taskdock_game_get_facts` | `GET game/facts` | `game facts get` |
| `game.facts.confirm` | `taskdock_game_confirm_facts` | `POST game/facts` | `game facts confirm` |
| `game.asset.list` | `taskdock_game_list_assets` | `GET game/assets` | `game asset list` |
| `game.asset.save` | `taskdock_game_save_asset` | `POST game/assets` | `game asset save` |
| `game.build.list` | `taskdock_game_list_builds` | `GET game/builds` | `game build list` |
| `game.test.list` | `taskdock_game_list_tests` | `GET game/tests` | `game test list` |
| `general.milestone.list` | `taskdock_general_list_milestones` | `GET general/milestones` | `general milestone list` |
| `general.material.list` | `taskdock_general_list_materials` | `GET general/materials` | `general material list` |
| `general.material.read` | `taskdock_general_get_material` | `GET general/materials/{materialId}` | `general material get --material-id ID` |
| `general.material.save` | `taskdock_general_save_material` | `POST general/materials` | `general material save` |
| `general.stats.read` | `taskdock_general_get_stats` | `GET general/stats` | `general stats get` |
| `development.summary.get` | `taskdock_development_get_summary` | `GET development/summary` | `development summary get` |
| `development.git.snapshot.get` | `taskdock_development_get_git_snapshot` | `GET development/git-snapshot` | `development git-snapshot get` |
| `development.task_evidence.list` | `taskdock_development_list_task_evidence` | `GET development/task-evidence` | `development task-evidence list` |
| `development.build_trace.list` | `taskdock_development_list_build_trace` | `GET development/build-trace?task_id=ID` | `development build-trace list --task-id ID` |
| `game.build.create` | `taskdock_game_create_build` | `POST game/builds` | `game build create` |
| `game.test.create` | `taskdock_game_create_test` | `POST game/tests` | `game test create` |
| `game.lifecycle.get` | — | — | `game lifecycle get` |
| `game.lifecycle.history` | — | — | `game lifecycle history` |
| `game.lifecycle.record` | — | — | `game lifecycle record` |
| `game.lifecycle.review` | — | — | `game lifecycle review`（本机审批） |
| `game.lifecycle.iterate` | — | — | `game lifecycle iterate` |
| `game.requirement.list` | — | — | `game requirement list` |
| `game.requirement.get` | — | — | `game requirement get` |
| `game.requirement.targets` | — | — | `game requirement targets` |
| `game.requirement.create` | — | — | `game requirement create` |
| `game.requirement.update` | — | — | `game requirement update` |
| `game.requirement.link` | — | — | `game requirement link` |
| `game.requirement.unlink` | — | — | `game requirement unlink` |
| `game.content.object.list` | — | — | `game content list` |
| `game.content.object.get` | — | — | `game content get` |
| `game.content.object.save` | — | — | `game content save` |
| `game.design.version.list` | — | — | `game design list` |
| `game.design.version.create` | — | — | `game design create` |
| `game.design.version.approve` | — | — | `game design approve`（本机审批） |
| `general.milestone.save` | `taskdock_general_save_milestone` | `POST general/milestones` | `general milestone save` |
| `development.task_link.create` | `taskdock_development_create_task_link` | `POST development/task-links` | `development task-link create` |

- **游戏**返回已登记的引擎事实、资源、构建和测试。引擎确认要求 `projects.write`，仅接受手动指定的
  `unity/unreal/godot/custom` 与可选版本，不扫描项目、运行命令或接受证据。首次确认省略 `id` 与
  `expected_revision`；已有事实必须从查询取得真实 ID/版本后更新，包括旧桌面事实的 `revision=0`。
  保存返回事实摘要，与桌面写入共用 `game.facts` revision。构建与测试创建由服务端生成 ID，外部登记
  通过 `verificationStatus=unverified` 表明验证状态。提交测试时可关联当前项目的构建。
  资源保存只登记安全的项目相对引用，不读取文件，未知大小与修改时间返回 `sizeBytes=0`、
  `modifiedAt=""`；旧绝对路径登记仍由桌面管理。
  生命周期与策划命令按项目授权，覆盖阶段证据、审批、发布回执、反馈回流、对象和设计版本。参数见 [CLI 规范](cli-specification.md#游戏研发生命周期)。
  玩家需求命令管理独立需求与四类来源的显式追溯关联，读取与写入分别要求 `projects.read/write`，归档项目只读；参数见 [玩家需求 CLI](cli-specification.md#游戏玩家需求追溯)。
- **通用**保存 `general_milestones`。创建省略 `id` 与 `expected_revision`，更新提供两者。
  必填 `title`，可选 `target_date`、`status`、`note` 和 `sort_order`。更新省略字段时保留
  原值与既有任务、事项关联，空字符串可清除日期或备注。资料可新建无内嵌凭据的 HTTP(S) 链接，
  已有各类型资料可编辑标题/备注；详情、分页和保存返回 ID/revision，不返回 URL、文件路径或笔记绑定。
- **开发**查询最近一次已保存的 Git 快照，尚无记录时返回 `null`。任务证据操作需要 `task_id`，
  关联创建还需要 `handoff_pack_id` 或 `acceptance_record_id` 至少一项，可附 `note`。
  关联回读可核对 `linked`，人工验收结论来自既有记录。构建追溯按已关联任务分页读取已有构建关联，
  只返回台账白名单元数据；缺失、越界或不匹配的记录为 `null`，不能据此认定验收通过。

后续能力包括开发实时探测和 Agent 创建构建关联。

引擎确认、资源保存、构建/测试创建、通用里程碑/资料保存、开发任务关联这七个写操作也支持[受限 JSON 文件导入](synchronization.md)。其余操作的开放入口以表中登记为准。
2026-11-25 新增引擎确认、资源保存、资料详情/保存和构建追溯查询；Breaking Change: No，沿用旧表与桌面 IPC。
