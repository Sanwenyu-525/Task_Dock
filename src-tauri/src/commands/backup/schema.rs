//! 备份表策略事实：表清单、快速备份限额与恢复顺序（数据文件，改动需同步 schema 覆盖测试）。

#[macro_use]
mod rules;
mod limits;
mod legacy;
mod lookup;
mod settings;
mod transient;
pub use {legacy::PRE_PLANNING_EXTENDED_TABLES, limits::*, lookup::*, rules::BackupTableRule, settings::*, transient::is_local_transient_table};

/// 全量用户业务表（迁移新增用户数据表必须在此声明，schema 覆盖测试会强制失败）。
pub const EXTENDED_TABLES: &[&str] = &[
    // 共同父表：剪贴板项目关联、MCP 项目授权和规划任务关系均有此硬外键。
    "workspace_projects",
    "clipboard_items",
    "clipboard_assets",
    "clipboard_groups",
    "clipboard_group_items",
    "clipboard_task_links",
    "clipboard_paste_jobs",
    // 逐项粘贴状态（v55）：任务 → 每项的状态机事实，恢复时晚于 jobs。
    "clipboard_paste_items",
    "workspace_snapshots",
    "workspace_snapshot_items",
    "action_acks",
    "clipboard_snapshot_links",
    // 项目关联（v98）：条目/分组 ↔ 项目根，只存引用；恢复晚于条目、分组与项目根。
    "clipboard_item_project_links",
    "clipboard_group_project_links",
    // 规划中心（v0.7）：导入按此顺序插入（满足外键依赖），清除按逆序。
    "planning_projects",
    "planning_milestones",
    "planning_features",
    "planning_feature_steps",
    "planning_activity",
    // 文件暂存架（v0.8）：分组 → 条目 → 任务关联（外键依赖序）。
    "shelf_groups",
    "shelf_items",
    "shelf_task_links",
    // 暂存条目标签（v52）：只存关系，恢复晚于 shelf_items。
    "shelf_tags",
    // 暂存回收站（v53）：删除撤销的短期快照，属于本机瞬时状态。
    "shelf_trash",
    // 暂存架文件操作增强（v0.14）：最近目标目录与未完成的移动日志。
    "shelf_recent_dirs",
    "shelf_file_ops",
    // 收集箱文件投递（v35）：用户命名的快捷投递目标目录配置。
    "shelf_drop_targets",
    // 收集箱 → 分区投递幂等记录（v121）：依赖 quick_capture_items 与 shelf_groups。
    "capture_shelf_deliveries",
    // 一键工作流（v0.9）：定义 → 步骤 → 运行 → 回执（外键依赖序）。
    "workflows",
    "workflow_steps",
    "workflow_runs",
    "workflow_run_steps",
    // 笔记分类（v121）：必须先于 notes 恢复，notes.category_id 才能在导入时解析。
    "note_categories",
    // 快速笔记：长期记录；与任务 / 工作现场为弱关联（ON DELETE SET NULL）。
    "notes",
    // 笔记标签 / 收集来源 / 暂存弱引用（v121）：均在 notes 之后恢复。
    "note_tags",
    "note_capture_sources",
    "note_shelf_links",
    // 任务完成事件：派生的完成事实（FK → tasks ON DELETE CASCADE）。
    "task_completion_events",
    // 专注与休息：会话历史与日聚合（无外键依赖）。
    "focus_sessions",
    "focus_daily_stats",
    // Agent MCP Server（v37）：Agent 身份 → 授权/审计 → 功能会话关联（FK 依赖序）。
    "mcp_agents",
    "mcp_agent_grants",
    // v64 资源能力授权：能力/笔记归属/文件工作区根目录都挂在 Agent 上。
    // 2026-11-17 验收修复：此前三张表建了但漏登记备份，恢复后能力授权、笔记归属
    // 与工作区根目录会整体丢失（不报错，属于静默数据缺失）。
    "mcp_agent_capabilities",
    "mcp_note_ownership",
    "mcp_workspace_roots",
    "mcp_audit_log",
    // 安全审计日志（v82）：配对/鉴权/撤销与 MCP 高风险事件的追加式审计，
    // 不含配对码/token/指纹值等敏感内容（subject 为库内 UUID 或最小化网段）。
    "security_audit_log",
    "feature_agent_links",
    // 场景工作区（v38）：软引用 workflow 与现场快照，必须排在两者之后。
    "scenarios",
    // 自定义语音包（v39）：声明顺序满足外键插入依赖。
    "voice_packs",
    "voice_assets",
    "voice_pack_assets",
    "voice_bindings",
    // 任务提醒联动（v41）：外键只指向 tasks，场景/现场是软引用目标。
    "task_reminder_links",
    // 手机配对设备（v42）：设备授权记录。注意：该表虽在备份 registry 中登记，
    // 但属于「设备本地信任状态」，实际写备份时按空 section 处理（见
    // `is_local_transient_table`），不把令牌哈希迁移到其他机器。
    "mobile_devices",
    // 手机同步 v1（v43）：本机变更游标与 push 幂等日志，按瞬时状态处理。
    "sync_changes",
    "sync_ops",
    // 手机文件互传（v45）：记录指向 data_dir/mobile_files，跨机恢复无意义。
    "mobile_files",
    // 开发工作台（v48）：项目 → 交接文档 → 验收记录；均为弱关联用户数据，
    // 无外键依赖，追加在末尾即可。
    "dev_projects",
    "dev_handoff_packs",
    "dev_acceptance_records",
    // 项目工作空间子表（v49）：项目根已在表首恢复。
    // 幂等请求归属（v92）：project_id 是 ON DELETE CASCADE 外键，指向
    // workspace_projects，必须排在父表之后。
    "project_create_requests",
    // 文件工作区目录注册表（v111）：用户级目录无外键；项目绑定挂在
    // workspace_projects 之后，恢复时父行必须先存在。
    "file_workspace_folders",
    "project_folders",
    // 暂存架↔项目关联：`shelf_project_links.project_id` 是 NOT NULL + ON DELETE
    // CASCADE 外键，指向 workspace_projects，恢复时父行必须先存在。2026-11-17
    // 集成修复：原先排在 shelf 段（远早于本表），带 project 关联的备份会在恢复
    // 阶段触发外键失败；现有 shelf 夹具无该表数据，所以此前未暴露。
    "shelf_project_links",
    "workspace_instances",
    "workspace_items",
    "workspace_task_links",
    // v124：工作空间项目、规划功能和核心 tasks 都已恢复。
    "planning_feature_task_links",
    "workspace_resource_links",
    // 小说卷/章（v58）：卷 → 章；章正文是用户创作内容，快速备份也全量保存。
    "novel_volumes",
    "novel_chapters",
    // 手机小说草稿待接收收件箱（v171）：用户创作草稿快照，快速备份也全量保存；
    // 无硬外键，恢复顺序排在项目与章节之后。
    "novel_draft_inbox",
    // 桌面推送给手机的小说设定/审校快照（v172）：整包 JSON，随项目备份；
    // 无硬外键，恢复顺序排在收件箱之后。
    "novel_mobile_snapshots",
    // 第三批 I/K（v173）：阅读接力、手机进度、每日目标与每日字数聚合。
    // 均为项目级弱关联数据，无硬外键，恢复顺序紧随手机快照。
    "novel_handoff_progress",
    "novel_mobile_progress",
    "novel_daily_goals",
    "novel_daily_writing",
    // 手机小说批注待处理收件表（v175）：手机上留下的摘录与想法，快速备份也全量
    // 保存；无硬外键，恢复顺序排在项目与章节之后。
    "novel_mobile_intake",
    // 批注提交的所有权映射（v175）：只对本机回执查询有意义，备份只写空 section。
    "novel_mobile_submission_owners",
    "novel_annotations",
    "novel_annotation_receipts",
    // 小说 B2（v59）：人物档案、人物关系、世界观设定、实体→章节引用。
    "novel_worldview_entries",
    "novel_characters",
    "novel_character_relations",
    "novel_entity_refs",
    // 小说项目级设置（v97）：全书目标字数，属于用户创作目标。
    "novel_project_settings",
    "novel_creative_rules",
    // 先恢复章节，再恢复企划与大纲节点；大纲父链由延迟外键校验。
    "novel_story_briefs",
    "novel_outline_nodes",
    "novel_outline_brief_ref_versions",
    "novel_outline_brief_refs",
    "novel_plotlines",
    "novel_outline_node_plotlines",
    // 小说 Phase 2（v103）：场景规划 → 场景关联 → 时间线事件 → 事件关联/关系/呈现。
    // 时间事件的自引用锚点使用延迟外键，恢复时整表插入后统一校验。
    "novel_scene_plans",
    "novel_scene_links",
    "novel_timeline_events",
    "novel_timeline_event_links",
    "novel_timeline_event_relations",
    "novel_event_presentations",
    // 小说 Phase 3（v106）：人物弧光 → 弧光节点；关系阶段；Story Thread → 关联/状态历史。
    "novel_character_arcs",
    "novel_character_arc_nodes",
    "novel_relation_stages",
    "novel_story_threads",
    "novel_story_thread_links",
    "novel_story_thread_status_history",
    "novel_manuscript_recovery_drafts",
    "novel_pending_origin",
    "novel_pending_operations",
    "novel_manuscript_revisions",
    "novel_review_rounds",
    "novel_review_issues",
    "novel_review_issue_history",
    "novel_material_evidence_reviews",
    "novel_material_proposal_imports",
    "novel_material_proposal_reviews",
    // v137：保留交付批次和章节版本清单；外部 TXT 本身不随 SQLite 数据段打包。
    "novel_exports",
    "novel_export_chapters",
    // v138：灵感/调研为弱引用，删除原笔记或项目仍保留候选样稿及决策。
    "novel_candidates",
    // v141：保存作者登记的已发出试读稿本、原反馈与审校来源。
    "novel_beta_read_rounds",
    "novel_beta_read_feedback",
    "novel_brief_adoptions",
    "novel_character_adoptions",
    "novel_chapter_research",
    "novel_file_research_notes",
    "novel_object_research",
    "novel_writing_activity_settings",
    "novel_writing_activity_events",
    "novel_writing_activity_cli_requests",
    "novel_continuity_review_links",
    "novel_continuity_runs",
    "novel_continuity_findings",
    "novel_continuity_finding_evidence",
    "novel_continuity_finding_history",
    "novel_continuity_check_baselines",
    "novel_continuity_observations",
    // 小说外部资料（v127）：溯源与冲突随正文备份；路径/扫描/分节表为本机瞬时。
    "novel_chapter_source_provenance",
    "novel_import_conflicts",
    "novel_source_root_settings",
    "novel_source_scan_runs",
    "novel_source_files",
    "novel_source_file_sections",
    "novel_source_cli_requests",
    "novel_chapter_merges",
    // 游戏 G1（v60）：引擎识别事实、资源关联、构建记录、测试记录。
    "game_project_facts",
    "game_assets",
    "game_builds",
    "game_tests",
    // 游戏内容对象 M0（v101）：注册表先于扩展表与关系表（复合外键依赖）。
    "game_content_objects",
    "game_systems",
    "game_mechanics",
    "game_levels",
    "game_characters",
    "game_content_edges",
    // 游戏内容对象 W1（v104）：对象↔公共事项 / 已登记资源；目标删除只级联删关联。
    "game_content_item_links",
    "game_content_asset_links",
    // 游戏内容对象 W2（v105）：机制结构化参数；父对象与机制行在前，恢复后插。
    "game_mechanic_parameters",
    // 游戏内容对象 W4a（v108）：设计版本快照；依赖 workspace_projects 与 game_content_objects。
    "game_design_versions",
    // 游戏内容对象 W4b（v109）：试玩会话 → 会话对象 → 观察；按外键依赖顺序登记。
    "game_playtest_sessions",
    "game_playtest_session_objects",
    "game_playtest_observations",
    // 游戏内容对象 W5a（v113）：用例 → 运行；运行保存用例快照并依赖用例行。
    "game_test_cases",
    "game_test_runs",
    // 游戏内容 W5b（v114）：验收决定保存完整门禁快照；阻断/豁免是门禁标注层；
    // 发布引用外键依赖 decisions，必须排在 decisions 之后。
    "game_acceptance_decisions",
    "game_acceptance_blockers",
    "game_acceptance_waivers",
    "game_release_refs",
    // 游戏内容 W6（v115）：交接包 → 成果回执 → 独立核验；按外键依赖顺序登记。
    // 交接引用对象，回执引用交接与对象，核验引用回执与交接。
    "game_handoffs",
    "game_delivery_reports",
    "game_delivery_verifications",
    // 项目级生命周期：先恢复证据，后恢复引用证据的活动和审核快照。
    "game_lifecycle_evidence",
    "game_lifecycle_activity",
    "game_cli_local_requests",
    "game_requirements",
    "game_requirement_links",
    "game_release_scopes",
    "game_release_scope_plan_bindings",
    "game_test_run_origins",
    "game_test_execution_requests",
    "game_test_execution_receipts",
    // AI 漫剧 C1（v61）：剧集、角色、场景、分镜、素材版本。
    // 顺序即恢复插入顺序（data.rs 正向插、清理时逆序删），必须满足外键依赖：
    // comic_shots 同时引用 comic_episodes 与 comic_scenes(scene_id)，因此 shots 必须
    // 排在 scenes 之后。2026-11-17 集成修复：此前 shots(161) 在 scenes(163) 之前，
    // 恢复时镜头行先插入而场景父行尚不存在，触发外键即时校验
    // `FOREIGN KEY constraint failed (787)`（漫剧 Full/Quick 往返用例实测命中）。
    "comic_episodes",
    "comic_characters",
    "comic_scenes",
    // 漫剧第三阶段（v96）：每集形象覆盖依赖剧集 + 角色，必须在两者之后。
    "comic_episode_character_overrides",
    // 提示词模板 → 版本（版本依赖模板）；Skill 快照与生成记录按外键依赖顺序排在镜头之后。
    "comic_prompt_templates",
    "comic_prompt_versions",
    "comic_skill_snapshots",
    "comic_shots",
    "comic_generation_runs",
    "comic_media_versions",
    "comic_workflows",
    // 通用 U1（v62）：里程碑、项目资料关联。
    "general_milestones",
    "general_materials",
    // 开发 D1（v63）：开发任务接续关联、Git/Worktree 探测快照。
    "dws_task_links",
    "dws_workspace_probes",
    // 生活效率 v1（v65–v67）：商品 → 事件 → 明细 → 票据关联。使用通用行格式，
    // 避免漏写新增字段（如 amount_scale / remote_ref）；顺序满足外键依赖。
    "life_items",
    "life_events",
    "life_event_items",
    "life_document_links",
    // Windows 回收站索引（v68）：可从真实回收站重建的本机缓存，
    // 备份只保留空 section（is_local_transient_table 跳过），避免 10 万级
    // 索引把快速备份撑大；恢复后由后台同步自动重建。
    "recycle_index",
    "recycle_volume_state",
    "recycle_restored_metadata",
    // 知识与 AI 能力中心（v72）：知识库 → 文档 → 分块/关联，Skill，外部 MCP，
    // 上下文与配方（依赖顺序：父表在前）。
    "knowledge_bases",
    // v157：独立 Wiki 页面；知识库先恢复，清理时先删除页面。
    "knowledge_pages",
    "knowledge_documents",
    "knowledge_chunks",
    "knowledge_links",
    // v140：本机删除意图只写空 section；本机恢复点另存队列供失败回滚。
    "knowledge_managed_delete_jobs",
    "capability_skills",
    "external_mcp_servers",
    "external_mcp_confirmed_tools",
    "external_mcp_calls",
    "capability_contexts",
    "capability_recipes",
    "capability_recipe_runs",
    // Agent 共享工作空间（v76）：工作空间注册 → 文件索引 → 版本/决策/交接/报告/日志。
    // 依赖顺序：agent_workspaces 在 agent_workspace_files / agent_sync_conflicts 之前。
    "agent_workspaces",
    "agent_workspace_files",
    "agent_resource_revisions",
    "agent_decisions",
    "agent_handoffs",
    "novel_annotation_revision_requests",
    "novel_annotation_revision_responses",
    "novel_annotation_revision_applies",
    "agent_work_reports",
    "agent_activity_logs",
    "agent_sync_events",
    "agent_sync_conflicts",
    "agent_context_access_logs",
    "agent_request_cache",
    // 导入幂等认领（v82 补齐）：workspace_row_id 是 CASCADE 外键，排在 agent_workspaces 之后。
    "agent_import_claims",
    "agent_import_policies",
    "agent_import_requests",
    // v77–v78：按外键顺序导出，恢复时沿用此顺序。
    "collab_issues",
    "collab_issue_links",
    "collab_plans",
    "collab_plan_links",
    "collab_visual_docs",
    "collab_visual_versions",
    "collab_visual_assets",
    "collab_visual_links",
    "collab_evidence",
    "collab_ai_jobs",
    "collab_audit",
    "project_capabilities",
    "project_goals",
    "project_goal_links",
    "project_plan_goal_links",
    "project_capability_requirements",
    "capability_resource_links",
    "capability_gap_resolutions",
    "project_deliverables",
    "plan_versions",
    "project_events",
    "plan_dependencies",
    "task_plan_links",
    "task_capability_links",
    // 研发生命周期。导入器使用本数组的实际顺序，强引用端点与版本父项先恢复。
    "collab_issue_feature_links",
    "collab_issue_task_links",
    "collab_issue_item_links",
    "collab_issue_capability_links",
    "development_lifecycle_operations",
    "development_lifecycle_import_items",
    "development_feature_reviews",
    "development_item_reviews",
    "development_schedules",
    "development_dependencies",
    "development_releases",
    "development_release_events",
    "development_release_retros",
    // 全局跨 Tab 联动（v79）：规则已声明 extended=true，必须同时登记到本表，
    // 否则写侧不产出 section、读侧却按 registry 计数校验，整包被判定“缺少扩展数据表”。
    "transfer_contents",
    "transfer_items",
    "transfer_batches",
    "entity_links",
    // Agent 操作可视化（v86/v87）：短期运行状态，见 is_local_transient_table。
    "agent_operations",
    "capability_context_task_bindings",
    "component_sources",
    "component_entries",
    "component_usage_edges",
    "component_dependency_edges",
    "component_tokens",
    "component_scan_runs",
    "capability_skill_files",
    "capability_skill_custom_roots",
    "capability_skill_scan_runs",
    "external_mcp_confirmations",
    "capture_ingest_counter",
];

pub const BACKUP_TABLES: &[BackupTableRule] = &[
    rule!("task_categories", "core", "all", 10, &[], false),
    rule!("recurrence_rules", "core", "all", 20, &[], false),
    rule!("tasks", "core", "all", 30, &["recurrence_rules"], false),
    rule!("task_reminders", "core", "all", 40, &["tasks"], false),
    // 全局快速捕获（v0.7）：收集箱与草稿。items 的 task_id 软引用 tasks，
    // 无外键约束，但恢复时先于 draft、后于 tasks 更符合阅读顺序。
    rule!("quick_capture_items", "core", "all", 45, &["tasks"], false),
    rule!("quick_capture_draft", "core", "all", 46, &[], false),
    // 快速捕获图片附件（v80）：只备份元数据行；图片文件在附件目录，不进入 bundle。
    rule!(
        "quick_capture_attachments",
        "core",
        "all",
        47,
        &["quick_capture_items"],
        false
    ),
    rule!("agent_sources", "agent", "all", 50, &[], false),
    rule!(
        "agent_instances",
        "agent",
        "all",
        60,
        &["agent_sources"],
        false
    ),
    rule!(
        "agent_sessions",
        "agent",
        "all",
        70,
        &["agent_sources", "agent_instances"],
        false
    ),
    rule!(
        "agent_runs",
        "agent",
        "all",
        80,
        &["agent_sessions", "agent_sources"],
        false
    ),
    rule!("agent_events", "agent", "protected", 90, &[], false),
    rule!("task_agent_links", "core", "all", 100, &["tasks"], false),
    rule!("notification_history", "agent", "recent", 110, &[], false),
    // v128 浏览器分区：基础表，先于 navigation_targets 恢复（网址行有真实外键）。
    rule!("browser_groups", "navigation", "all", 118, &[], false),
    rule!(
        "navigation_targets",
        "navigation",
        "all",
        120,
        &["browser_groups"],
        false
    ),
    rule!(
        "task_navigation_targets",
        "navigation",
        "all",
        130,
        &["tasks", "navigation_targets"],
        false
    ),
    rule!("navigation_log", "navigation", "recent", 140, &[], false),
    // 项目根无硬外键；早于剪贴板项目关联、MCP 授权及其他项目子表。
    rule!("workspace_projects", "core", "all", 145, &[], true),
    rule!("clipboard_items", "clipboard", "recent", 150, &[], true),
    rule!(
        "clipboard_assets",
        "clipboard",
        "recent",
        160,
        &["clipboard_items"],
        true
    ),
    rule!("clipboard_groups", "clipboard", "all", 170, &[], true),
    rule!(
        "clipboard_group_items",
        "clipboard",
        "recent",
        180,
        &["clipboard_groups", "clipboard_items"],
        true
    ),
    rule!(
        "clipboard_task_links",
        "clipboard",
        "recent",
        190,
        &["tasks", "clipboard_items", "clipboard_groups"],
        true
    ),
    // 项目关联（v98）：与条目/分组同属剪贴板模块，restore 顺序介于任务关联与粘贴任务之间；
    // 快速备份按「本次实际导出的条目/分组」截断，避免恢复时指向未导出的父行。
    rule!(
        "clipboard_item_project_links",
        "clipboard",
        "recent",
        191,
        &["workspace_projects", "clipboard_items"],
        true
    ),
    rule!(
        "clipboard_group_project_links",
        "clipboard",
        "recent",
        192,
        &["workspace_projects", "clipboard_groups"],
        true
    ),
    rule!(
        "clipboard_paste_jobs",
        "clipboard",
        "recent",
        200,
        &["clipboard_groups"],
        true
    ),
    rule!(
        "clipboard_paste_items",
        "clipboard",
        "recent",
        205,
        &["clipboard_paste_jobs"],
        true
    ),
    rule!(
        "workspace_snapshots",
        "workspace",
        "all",
        210,
        &["tasks"],
        true
    ),
    rule!(
        "workspace_snapshot_items",
        "workspace",
        "all",
        220,
        &["workspace_snapshots"],
        true
    ),
    rule!(
        "clipboard_snapshot_links",
        "workspace",
        "recent",
        230,
        &["workspace_snapshots", "clipboard_items", "clipboard_groups"],
        true
    ),
    rule!("action_acks", "action", "all", 240, &[], true),
    rule!("application_settings", "settings", "all", 250, &[], false),
    // 生活效率系统 v1（2026-11-16）：商品主数据 → 事件 → 事件明细 → 票据关联。
    // 关联表与主表一起备份/恢复，恢复后校验关联一致性；票据只存引用，不含图片字节。
    rule!("life_items", "life", "all", 251, &[], true),
    rule!("life_events", "life", "all", 252, &[], true),
    rule!(
        "life_event_items",
        "life",
        "all",
        253,
        &["life_events", "life_items"],
        true
    ),
    rule!(
        "life_document_links",
        "life",
        "all",
        254,
        &["life_events", "life_items"],
        true
    ),
    // 规划中心（v0.7）：用户项目数据，快速备份也全量保存（用户规划不截断）。
    // 依赖序：项目 → 里程碑 → 功能 → 步骤/历史。
    rule!("planning_projects", "planning", "all", 260, &[], true),
    rule!(
        "planning_milestones",
        "planning",
        "all",
        265,
        &["planning_projects"],
        true
    ),
    rule!(
        "planning_features",
        "planning",
        "all",
        270,
        &["planning_projects", "planning_milestones"],
        true
    ),
    rule!(
        "planning_feature_steps",
        "planning",
        "all",
        275,
        &["planning_features"],
        true
    ),
    rule!(
        "planning_activity",
        "planning",
        "all",
        280,
        &["planning_projects", "planning_features"],
        true
    ),
    // 文件暂存架（v0.8）：用户主动收纳的条目不截断（快速备份也全量保存元数据）；
    // 托管副本全部打包（见 write_bundle 的 shelf 资产段），避免恢复出「有记录无文件」
    // 的失效条目；占用受 shelf_max_storage_mb 配额约束。
    // 依赖序：分组 → 条目 → 任务关联。
    rule!("shelf_groups", "shelf", "all", 290, &[], true),
    rule!("shelf_items", "shelf", "all", 300, &["shelf_groups"], true),
    rule!(
        "shelf_task_links",
        "shelf",
        "all",
        310,
        &["tasks", "shelf_items"],
        true
    ),
    // 暂存架文件操作增强：最近目录是轻量用户偏好；操作日志只保留未完成项，
    // 正常完成即删除，恢复时由启动恢复逻辑消费，不承载用户业务数据。
    rule!("shelf_recent_dirs", "shelf", "all", 315, &[], true),
    rule!(
        "shelf_file_ops",
        "shelf",
        "all",
        316,
        &["shelf_items"],
        true
    ),
    // 快捷投递目标：用户显式配置的命名目录（别名/排序/显示开关/默认模式），
    // 属于可迁移的用户配置，快速备份全量保存；不含任何文件内容或路径以外的隐私数据。
    rule!("shelf_drop_targets", "shelf", "all", 317, &[], true),
    // 收集箱 → 分区投递记录：幂等键与投递次数属于用户操作事实，
    // 依赖收集箱条目与暂存分区，恢复晚于两者。
    rule!(
        "capture_shelf_deliveries",
        "shelf",
        "all",
        318,
        &["quick_capture_items", "shelf_groups", "shelf_items"],
        true
    ),
    // 一键工作流（v0.9）：定义与步骤是用户配置，快速备份全量保存；
    // 运行记录与回执是历史数据，快速备份按最近 20 次运行截断。
    // 依赖序：工作流 → 步骤 → 运行 → 回执。
    rule!("workflows", "workflow", "all", 320, &[], true),
    rule!(
        "workflow_steps",
        "workflow",
        "all",
        325,
        &["workflows"],
        true
    ),
    rule!(
        "workflow_runs",
        "workflow",
        "recent",
        330,
        &["workflows"],
        true
    ),
    rule!(
        "workflow_run_steps",
        "workflow",
        "recent",
        335,
        &["workflow_runs"],
        true
    ),
    // 任务完成事件（v0.9 统计）：派生的完成事实，恢复顺序晚于 tasks。
    // 用通用行格式（extended=true）：旧备份没有该段时按「缺表即跳过」，
    // 新备份必须显式声明该段，避免空表与缺表混淆。
    rule!(
        "task_completion_events",
        "core",
        "all",
        35,
        &["tasks"],
        true
    ),
    // 笔记分类（v121）：用户配置，必须先于 notes 恢复，供 category_id 解析。
    rule!("note_categories", "core", "all", 338, &[], true),
    // 快速笔记（v0.9）：用户长期内容，快速备份也全量保存；
    // 与任务 / 工作现场为弱关联，恢复顺序晚于 tasks 与 workspace_snapshots。
    rule!(
        "notes",
        "core",
        "all",
        340,
        &["tasks", "workspace_snapshots", "note_categories"],
        true
    ),
    // 笔记标签 / 来源关系 / 暂存弱引用（v121）：恢复晚于 notes；
    // 暂存弱引用在 shelf_items 之后，来源关系不依赖 quick_capture_items（可保留失效来源）。
    rule!("note_tags", "core", "all", 341, &["notes"], true),
    rule!("note_capture_sources", "core", "all", 342, &["notes"], true),
    rule!(
        "note_shelf_links",
        "core",
        "all",
        343,
        &["notes", "shelf_items"],
        true
    ),
    // 专注与休息（v0.10）：会话历史与日聚合都是用户数据，快速备份也全量保存。
    // 无外键：task_id 只作弱引用，任务删除后历史仍保留标题快照。
    rule!("focus_sessions", "focus", "all", 350, &[], true),
    rule!("focus_daily_stats", "focus", "all", 355, &[], true),
    // Agent MCP Server（v37）：Agent 身份/授权/会话关联/审计。
    // token 只存哈希，表内无凭据明文；审计 detail/result_json 均不含凭据与路径。
    // 快速备份全量保存（行数小）；恢复顺序：Agent 身份 → 授权/审计 → 会话关联。
    rule!("mcp_agents", "agent", "all", 360, &[], true),
    rule!(
        "mcp_agent_grants",
        "agent",
        "all",
        365,
        &["mcp_agents", "workspace_projects", "planning_projects"],
        true
    ),
    // v64：能力 × 资源授权、笔记归属、工作区根目录。行小且属于用户配置，
    // 快速备份全量保存；恢复顺序必须在 mcp_agents 之后。
    rule!(
        "mcp_agent_capabilities",
        "agent",
        "all",
        366,
        &["mcp_agents"],
        true
    ),
    rule!(
        "mcp_note_ownership",
        "agent",
        "all",
        367,
        &["mcp_agents"],
        true
    ),
    rule!(
        "mcp_workspace_roots",
        "agent",
        "all",
        368,
        &["mcp_agents"],
        true
    ),
    rule!("mcp_audit_log", "agent", "all", 370, &["mcp_agents"], true),
    // 安全审计日志（v82）：跨模块安全事件（mobile_sync 配对/鉴权、MCP 高风险），
    // 行小且只追加，快速备份全量保存；无外键依赖。
    rule!("security_audit_log", "agent", "all", 371, &[], true),
    rule!(
        "feature_agent_links",
        "agent",
        "all",
        375,
        &["planning_features"],
        true
    ),
    // 场景工作区（v38）：静态清单，软引用 workflow 与现场快照。
    // 归入 workflow 家族（不新增 class 取值）：它的两个外键目标都由 workflow/现场恢复提供。
    rule!(
        "scenarios",
        "workflow",
        "all",
        380,
        &["workflows", "workspace_snapshots"],
        true
    ),
    // 自定义语音包（v39）：包 → 内容资产 → 包资源关联 → 事件绑定。
    rule!("voice_packs", "audio", "all", 390, &[], true),
    rule!("voice_assets", "audio", "all", 395, &[], true),
    rule!(
        "voice_pack_assets",
        "audio",
        "all",
        400,
        &["voice_packs", "voice_assets"],
        true
    ),
    rule!(
        "voice_bindings",
        "audio",
        "all",
        405,
        &["voice_pack_assets"],
        true
    ),
    // 任务提醒联动（v41）：任务 → 场景/工作现场 的显式关联，行数小、属用户意图，
    // 快速备份全量保存。外键只指向 tasks（级联删除）；场景/现场目标是软引用，
    // 恢复顺序仍排在它们之后（410 > scenarios 380 > workspace_snapshots 210），
    // 旧备份缺该段时按「缺表即跳过」，新备份必须显式声明。
    rule!(
        "task_reminder_links",
        "core",
        "all",
        410,
        &["tasks", "scenarios", "workspace_snapshots"],
        true
    ),
    // 手机配对设备（v42）：设备本地信任状态，备份只写空 section（不迁移令牌哈希）。
    rule!("mobile_devices", "mobile", "all", 415, &[], true),
    // 手机同步 v1（v43）：seq 游标与 op_id 幂等记录只对本机有效，跨机恢复无意义
    // （seq 与来源库不一致），按瞬时表处理，只写空 section。
    rule!("sync_changes", "mobile", "all", 416, &[], true),
    rule!("sync_ops", "mobile", "all", 417, &[], true),
    // 手机文件互传（v45）：stored_path 指向本机文件，备份只写空 section。
    rule!("mobile_files", "mobile", "all", 418, &[], true),
    // 开发工作台（v48）：项目登记与交接文档是用户工作产物，验收记录是追加式
    // 历史，行数小且不含文件内容（root_path 是用户自填的本地路径，明文保存
    // 与工作现场快照同口径），快速备份全量保存。
    // 恢复顺序：项目 → 交接文档 → 验收记录；task_id / subject_id 为弱引用，
    // 无外键约束，不依赖 tasks/planning 先恢复。
    rule!("dev_projects", "devwork", "all", 420, &[], true),
    rule!("dev_handoff_packs", "devwork", "all", 425, &[], true),
    rule!("dev_acceptance_records", "devwork", "all", 430, &[], true),
    // 项目工作空间（v49）：项目登记、窗口实例、通用事项、任务关联。根目录与
    // dev_project_id 都是弱引用/路径引用，表内不含外部文件内容；删除工作空间
    // 只删除本地元数据。恢复顺序：项目 → 实例/事项 → 任务关联。
    // 幂等请求归属（v92）：随项目根一起备份/恢复，保证备份往返后创建重试仍幂等。
    rule!(
        "project_create_requests",
        "core",
        "all",
        436,
        &["workspace_projects"],
        true
    ),
    // 目录注册表（v111）：用户级目录与项目级绑定分表。
    // file_workspace_folders 无外键，先恢复；project_folders 依赖 workspace_projects。
    rule!("file_workspace_folders", "core", "all", 437, &[], true),
    rule!(
        "project_folders",
        "core",
        "all",
        438,
        &["workspace_projects"],
        true
    ),
    rule!(
        "workspace_instances",
        "core",
        "all",
        440,
        &["workspace_projects"],
        true
    ),
    rule!(
        "workspace_items",
        "core",
        "all",
        445,
        &["workspace_projects"],
        true
    ),
    // 小说卷/章（v58）：用户创作内容（标题 + 正文），快速备份全量保存。
    // 恢复顺序：项目 → 卷 → 章；章节的 volume_id 可为空（未分卷）。
    rule!(
        "novel_volumes",
        "core",
        "all",
        447,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_chapters",
        "core",
        "all",
        448,
        &["workspace_projects", "novel_volumes"],
        true
    ),
    rule!(
        "novel_draft_inbox",
        "core",
        "all",
        449,
        &["workspace_projects", "novel_chapters"],
        true
    ),
    // v172：手机端只读设定快照；project_id 为弱关联（表本身无外键），
    // 恢复顺序晚于项目与章节，避免项目行缺失。
    rule!(
        "novel_mobile_snapshots",
        "core",
        "all",
        4491,
        &["workspace_projects"],
        true
    ),
    // v173：阅读接力与每日写作目标；无硬外键，顺序紧随手机快照。
    rule!(
        "novel_handoff_progress",
        "core",
        "all",
        4492,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_mobile_progress",
        "core",
        "all",
        4493,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_daily_goals",
        "core",
        "all",
        4494,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_daily_writing",
        "core",
        "all",
        4495,
        &["workspace_projects"],
        true
    ),
    // v175：手机批注待处理收件表与提交所有权映射。收件表是用户内容，全量保存；
    // 所有权映射绑定本机设备授权，按瞬时表处理（只写空 section）。
    rule!(
        "novel_mobile_intake",
        "core",
        "all",
        4496,
        &["workspace_projects", "novel_chapters"],
        true
    ),
    rule!("novel_mobile_submission_owners", "mobile", "all", 419, &[], true),
    rule!("novel_annotations", "core", "all", 4497, &["workspace_projects", "novel_chapters"], true),
    rule!("novel_annotation_receipts", "mobile", "all", 4191, &[], true),
    rule!(
        "workspace_task_links",
        "core",
        "all",
        450,
        &["workspace_projects", "tasks"],
        true
    ),
    // v124：关系必须晚于实际 FK 父表；快速备份也全量记录。
    rule!(
        "planning_feature_task_links",
        "planning",
        "all",
        452,
        &["workspace_projects", "planning_features", "tasks"],
        true
    ),
    // 项目级资源弱关联（v69）：目标仍由原模块/外部目录持有，恢复只依赖项目。
    rule!(
        "workspace_resource_links",
        "core",
        "all",
        451,
        &["workspace_projects"],
        true
    ),
    // 暂存条目 ↔ 项目关联（v51）：恢复必须晚于 workspace_projects 与 shelf_items。
    rule!(
        "shelf_project_links",
        "shelf",
        "all",
        455,
        &["workspace_projects", "shelf_items"],
        true
    ),
    // 暂存条目标签（v52）：挂在 shelf_items 上，恢复顺序在其后。
    rule!("shelf_tags", "shelf", "all", 456, &["shelf_items"], true),
    // 暂存回收站（v53）：短期撤销快照，按本机瞬时状态处理（写空 section）。
    rule!("shelf_trash", "shelf", "all", 457, &["shelf_items"], true),
    // ── 创作工作台五线（v59–v63，2026-11-16）────────────────────────────────
    // 五个专业领域共用同一条备份线：都是用户创作内容，quick 也全量保存，
    // 恢复顺序按「项目 → 领域内主表 → 关系表」排列；restore_order 分段分配
    // （小说 610+ / 游戏 630+ / 漫剧 650+ / 通用 680+ / 开发 700+），
    // 新增表必须先在此登记，否则 schema 覆盖测试会直接失败。
    rule!(
        "novel_characters",
        "core",
        "all",
        610,
        &["workspace_projects", "novel_worldview_entries"],
        true
    ),
    rule!(
        "novel_character_relations",
        "core",
        "all",
        612,
        &["novel_characters"],
        true
    ),
    rule!(
        "novel_worldview_entries",
        "core",
        "all",
        609,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_entity_refs",
        "core",
        "all",
        618,
        &[
            "novel_characters",
            "novel_worldview_entries",
            "novel_chapters"
        ],
        true
    ),
    // 小说项目级设置（v97）：目前只存「全书目标字数」，属于用户创作目标，quick 也保存。
    rule!(
        "novel_project_settings",
        "core",
        "all",
        619,
        &["workspace_projects"],
        true
    ),
    // 大纲树在章节之后恢复，父链由延迟外键在事务提交时校验。
    rule!("novel_story_briefs", "core", "all", 620, &["workspace_projects"], true),
    rule!(
        "novel_outline_nodes",
        "core",
        "all",
        621,
        &["workspace_projects", "novel_chapters"],
        true
    ),
    rule!("novel_outline_brief_ref_versions", "core", "all", 1966, &["novel_outline_nodes", "novel_story_briefs"], true),
    rule!("novel_outline_brief_refs", "core", "all", 1967, &["novel_outline_brief_ref_versions"], true),
    rule!(
        "novel_plotlines",
        "core",
        "all",
        622,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_outline_node_plotlines",
        "core",
        "all",
        623,
        &["novel_outline_nodes", "novel_plotlines"],
        true
    ),
    // 小说 Phase 2（v103）：场景在前，事件在后；呈现同时依赖事件、章节与场景。
    rule!(
        "novel_scene_plans",
        "core",
        "all",
        624,
        &[
            "workspace_projects",
            "novel_chapters",
            "novel_characters",
            "novel_worldview_entries"
        ],
        true
    ),
    rule!(
        "novel_scene_links",
        "core",
        "all",
        625,
        &[
            "novel_scene_plans",
            "novel_characters",
            "novel_plotlines",
            "novel_outline_nodes"
        ],
        true
    ),
    rule!(
        "novel_timeline_events",
        "core",
        "all",
        626,
        &["workspace_projects", "novel_worldview_entries"],
        true
    ),
    rule!(
        "novel_timeline_event_links",
        "core",
        "all",
        627,
        &[
            "novel_timeline_events",
            "novel_characters",
            "novel_worldview_entries",
            "novel_plotlines",
            "novel_outline_nodes"
        ],
        true
    ),
    rule!(
        "novel_timeline_event_relations",
        "core",
        "all",
        628,
        &["novel_timeline_events"],
        true
    ),
    rule!(
        "novel_event_presentations",
        "core",
        "all",
        629,
        &[
            "novel_timeline_events",
            "novel_chapters",
            "novel_scene_plans"
        ],
        true
    ),
    // 小说 Phase 3（v106）：弧光前缀人物；节点依赖弧光与章节/场景/事件/大纲。
    rule!(
        "novel_character_arcs",
        "core",
        "all",
        670,
        &["workspace_projects", "novel_characters"],
        true
    ),
    rule!(
        "novel_character_arc_nodes",
        "core",
        "all",
        671,
        &[
            "novel_character_arcs",
            "novel_chapters",
            "novel_scene_plans",
            "novel_timeline_events",
            "novel_outline_nodes"
        ],
        true
    ),
    rule!(
        "novel_relation_stages",
        "core",
        "all",
        672,
        &[
            "novel_character_relations",
            "novel_chapters",
            "novel_scene_plans",
            "novel_timeline_events"
        ],
        true
    ),
    // Story Thread：状态历史与关联都依赖 thread；关联为多态弱引用，目标存在性另行校验。
    rule!(
        "novel_story_threads",
        "core",
        "all",
        673,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_story_thread_links",
        "core",
        "all",
        674,
        &[
            "novel_story_threads",
            "novel_chapters",
            "novel_scene_plans",
            "novel_characters",
            "novel_plotlines",
            "novel_timeline_events"
        ],
        true
    ),
    rule!(
        "novel_story_thread_status_history",
        "core",
        "all",
        675,
        &[
            "novel_story_threads",
            "novel_chapters",
            "novel_scene_plans",
            "novel_timeline_events"
        ],
        true
    ),
    // 正文快照随章节备份，本机恢复草稿排除。按范围对象、审校轮次、问题（引用章节/场景/快照）、历史顺序恢复。
    rule!(
        "novel_manuscript_revisions",
        "core",
        "all",
        676,
        &["workspace_projects", "novel_chapters"],
        true
    ),
    rule!(
        "novel_review_rounds",
        "core",
        "all",
        677,
        &[
            "workspace_projects",
            "novel_volumes",
            "novel_chapters",
            "novel_scene_plans"
        ],
        true
    ),
    rule!(
        "novel_review_issues",
        "core",
        "all",
        678,
        &[
            "novel_review_rounds",
            "novel_chapters",
            "novel_scene_plans",
            "novel_manuscript_revisions"
        ],
        true
    ),
    rule!(
        "novel_review_issue_history",
        "core",
        "all",
        679,
        &["novel_review_issues"],
        true
    ),
    rule!("novel_material_evidence_reviews", "core", "all", 6791, &["workspace_projects", "novel_manuscript_revisions"], true),
    rule!("novel_material_proposal_imports", "core", "all", 6796, &["workspace_projects", "novel_manuscript_revisions"], true),
    rule!("novel_material_proposal_reviews", "core", "all", 6797, &["novel_material_proposal_imports"], true),
    rule!("novel_creative_rules", "core", "all", 6798, &["workspace_projects"], true),
    rule!("novel_annotation_revision_requests", "core", "all", 6792, &["workspace_projects", "novel_annotations", "agent_handoffs"], true),
    rule!("novel_annotation_revision_responses", "cache", "none", 6794, &["workspace_projects"], true),
    rule!("novel_annotation_revision_applies", "core", "all", 6795, &["workspace_projects", "novel_manuscript_revisions"], true),
    rule!("novel_exports", "core", "all", 1950, &["workspace_projects"], true),
    rule!("novel_export_chapters", "core", "all", 1951, &["novel_exports"], true),
    rule!("novel_candidates", "core", "all", 1952, &[], true),
    rule!("novel_beta_read_rounds", "core", "all", 1953, &["workspace_projects"], true),
    rule!("novel_beta_read_feedback", "core", "all", 1954, &["workspace_projects", "novel_beta_read_rounds"], true),
    rule!("novel_brief_adoptions", "core", "all", 1955, &["workspace_projects"], true),
    rule!("novel_character_adoptions", "core", "all", 1956, &["workspace_projects"], true),
    rule!("novel_chapter_research", "core", "all", 1957, &["workspace_projects"], true),
    rule!("novel_object_research", "core", "all", 1958, &["workspace_projects"], true),
    rule!("novel_writing_activity_settings", "core", "all", 1959, &["workspace_projects"], true),
    rule!("novel_writing_activity_events", "core", "all", 1960, &["workspace_projects"], true),
    rule!("novel_writing_activity_cli_requests", "cache", "none", 1961, &["workspace_projects"], true),
    rule!("novel_pending_origin", "local", "none", 2201, &[], true),
    rule!("novel_pending_operations", "local", "none", 2202, &["workspace_projects"], true),
    rule!("novel_manuscript_recovery_drafts", "cache", "none", 1969, &["workspace_projects", "novel_chapters"], true),
    rule!("novel_file_research_notes", "core", "all", 1962, &["workspace_projects"], true),
    rule!("novel_continuity_review_links", "core", "all", 1963, &["workspace_projects"], true),
    rule!("novel_continuity_check_baselines", "core", "all", 1964, &["workspace_projects"], true),
    rule!("novel_continuity_observations", "core", "all", 1965, &["workspace_projects", "novel_continuity_check_baselines"], true),
    rule!(
        "novel_continuity_runs",
        "core",
        "all",
        685,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_continuity_findings",
        "core",
        "all",
        686,
        &["workspace_projects", "novel_chapters", "novel_scene_plans"],
        true
    ),
    rule!(
        "novel_continuity_finding_evidence",
        "core",
        "all",
        687,
        &["novel_continuity_findings"],
        true
    ),
    rule!(
        "novel_continuity_finding_history",
        "core",
        "all",
        688,
        &["novel_continuity_findings"],
        true
    ),
    // 小说外部资料（v127）：溯源与冲突是路径无关的用户创作元数据，正常备份；
    // 四张路径/扫描表登记但写空 section（见 is_local_transient_table）。
    rule!(
        "novel_chapter_source_provenance",
        "core",
        "all",
        698,
        &["workspace_projects", "novel_chapters"],
        true
    ),
    rule!(
        "novel_import_conflicts",
        "core",
        "all",
        699,
        &[
            "workspace_projects",
            "novel_chapters",
            "novel_chapter_source_provenance"
        ],
        true
    ),
    rule!("novel_source_root_settings", "core", "all", 701, &["workspace_projects"], true),
    rule!(
        "novel_source_scan_runs",
        "core",
        "all",
        702,
        &["novel_source_root_settings"],
        true
    ),
    rule!(
        "novel_source_files",
        "core",
        "all",
        703,
        &["novel_source_root_settings"],
        true
    ),
    rule!(
        "novel_source_file_sections",
        "core",
        "all",
        704,
        &["novel_source_files"],
        true
    ),
    rule!("novel_source_cli_requests", "core", "all", 705, &["workspace_projects"], true),
    rule!(
        "novel_chapter_merges",
        "core",
        "all",
        1968,
        &[
            "workspace_projects",
            "novel_chapters",
            "novel_manuscript_revisions",
            "novel_chapter_source_provenance"
        ],
        true
    ),
    rule!("game_project_facts", "core", "all", 630, &["workspace_projects"], true),
    rule!("game_assets", "core", "all", 632, &["workspace_projects"], true),
    rule!("game_builds", "core", "all", 634, &["workspace_projects"], true),
    rule!(
        "game_tests",
        "core",
        "all",
        636,
        &["workspace_projects", "game_builds"],
        true
    ),
    // 游戏内容对象 M0（v101）：注册表 → 扩展表 → 关系表（关系引用注册表复合键）。
    rule!(
        "game_content_objects",
        "core",
        "all",
        640,
        &["workspace_projects"],
        true
    ),
    rule!(
        "game_systems",
        "core",
        "all",
        642,
        &["game_content_objects"],
        true
    ),
    rule!(
        "game_mechanics",
        "core",
        "all",
        644,
        &["game_content_objects"],
        true
    ),
    rule!(
        "game_levels",
        "core",
        "all",
        646,
        &["game_content_objects"],
        true
    ),
    rule!(
        "game_content_edges",
        "core",
        "all",
        648,
        &["game_content_objects"],
        true
    ),
    // 游戏内容对象 W1（v104）：对象↔事项 / 对象↔已登记资源；
    // 目标表已在前，恢复时先插入关联父行再插关联。
    rule!(
        "game_content_item_links",
        "core",
        "all",
        662,
        &[
            "workspace_projects",
            "game_content_objects",
            "workspace_items"
        ],
        true
    ),
    rule!(
        "game_content_asset_links",
        "core",
        "all",
        664,
        &["workspace_projects", "game_content_objects", "game_assets"],
        true
    ),
    rule!(
        "game_mechanic_parameters",
        "core",
        "all",
        666,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_mechanics"
        ],
        true
    ),
    rule!(
        "game_design_versions",
        "core",
        "all",
        668,
        &["workspace_projects", "game_content_objects"],
        true
    ),
    // W4b：会话可弱绑定构建；对象绑定会话/对象/可选设计版本；观察再依赖资源与事项。
    rule!(
        "game_playtest_sessions",
        "core",
        "all",
        669,
        &["workspace_projects", "game_builds"],
        true
    ),
    rule!(
        "game_playtest_session_objects",
        "core",
        "all",
        683,
        &[
            "workspace_projects",
            "game_playtest_sessions",
            "game_content_objects",
            "game_design_versions"
        ],
        true
    ),
    rule!(
        "game_playtest_observations",
        "core",
        "all",
        684,
        &[
            "workspace_projects",
            "game_playtest_sessions",
            "game_content_objects",
            "game_assets",
            "workspace_items"
        ],
        true
    ),
    // W5a：用例绑定对象与可选设计版本；运行再用例，并弱绑定构建/证据/事项。
    rule!(
        "game_test_cases",
        "core",
        "all",
        689,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_design_versions"
        ],
        true
    ),
    rule!(
        "game_test_runs",
        "core",
        "all",
        690,
        &[
            "workspace_projects",
            "game_test_cases",
            "game_builds",
            "game_assets",
            "workspace_items"
        ],
        true
    ),
    // W5b：决定按对象/设计版本/构建保存；阻断项弱关联事项；豁免关联用例或阻断项；
    // 发布引用只依赖已批准决定。
    rule!(
        "game_acceptance_decisions",
        "core",
        "all",
        691,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_design_versions",
            "game_builds"
        ],
        true
    ),
    rule!(
        "game_acceptance_blockers",
        "core",
        "all",
        692,
        &[
            "workspace_projects",
            "game_content_objects",
            "workspace_items"
        ],
        true
    ),
    rule!(
        "game_acceptance_waivers",
        "core",
        "all",
        693,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_test_cases",
            "game_acceptance_blockers"
        ],
        true
    ),
    rule!(
        "game_release_refs",
        "core",
        "all",
        694,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_acceptance_decisions"
        ],
        true
    ),
    rule!(
        "game_handoffs",
        "core",
        "all",
        695,
        &["workspace_projects", "game_content_objects"],
        true
    ),
    rule!(
        "game_delivery_reports",
        "core",
        "all",
        696,
        &[
            "workspace_projects",
            "game_content_objects",
            "game_handoffs"
        ],
        true
    ),
    rule!(
        "game_delivery_verifications",
        "core",
        "all",
        697,
        &[
            "workspace_projects",
            "game_handoffs",
            "game_delivery_reports"
        ],
        true
    ),
    rule!(
        "game_lifecycle_evidence",
        "core",
        "all",
        806,
        &["workspace_projects"],
        true
    ),
    rule!(
        "game_lifecycle_activity",
        "core",
        "all",
        807,
        &["workspace_projects", "game_lifecycle_evidence"],
        true
    ),
    rule!("game_cli_local_requests", "cache", "none", 808, &["workspace_projects"], true),
    rule!("game_requirements", "core", "all", 825, &["workspace_projects"], true),
    rule!("game_requirement_links", "core", "all", 826, &["workspace_projects", "game_requirements"], true),
    rule!("game_release_scopes", "core", "all", 850, &["workspace_projects"], true),
    rule!("game_characters", "core", "all", 855, &["game_content_objects"], true),
    rule!(
        "game_release_scope_plan_bindings", "core", "all", 851,
        &["game_lifecycle_evidence", "game_release_scopes"], true
    ),
    rule!("game_test_run_origins", "core", "all", 852, &["workspace_projects", "game_test_runs"], true),
    rule!("game_test_execution_requests", "core", "all", 853, &["workspace_projects", "game_test_cases"], true),
    rule!(
        "game_test_execution_receipts", "core", "all", 854,
        &["workspace_projects", "game_test_execution_requests", "game_test_runs"], true
    ),
    rule!(
        "comic_episodes",
        "core",
        "all",
        650,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_shots",
        "core",
        "all",
        658,
        &["comic_episodes", "comic_scenes"],
        true
    ),
    rule!(
        "comic_characters",
        "core",
        "all",
        654,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_scenes",
        "core",
        "all",
        656,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_media_versions",
        "core",
        "all",
        660,
        &[
            "comic_shots",
            "comic_characters",
            "comic_scenes",
            "comic_generation_runs"
        ],
        true
    ),
    rule!("comic_workflows", "core", "all", 661, &["workspace_projects"], true),
    // 漫剧第三阶段（v96）：每集形象覆盖、提示词版本、Skill 快照、外部生成记录。
    // 顺序满足外键依赖：模板 → 版本；剧集/角色 → 覆盖；镜头/版本/快照 → 生成记录 → 素材。
    rule!(
        "comic_episode_character_overrides",
        "core",
        "all",
        655,
        &["comic_episodes", "comic_characters"],
        true
    ),
    rule!(
        "comic_prompt_templates",
        "core",
        "all",
        651,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_prompt_versions",
        "core",
        "all",
        652,
        &["comic_prompt_templates"],
        true
    ),
    rule!(
        "comic_skill_snapshots",
        "core",
        "all",
        653,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_generation_runs",
        "core",
        "all",
        659,
        &[
            "workspace_projects",
            "comic_episodes",
            "comic_shots",
            "comic_prompt_versions",
            "comic_skill_snapshots"
        ],
        true
    ),
    rule!(
        "general_milestones",
        "core",
        "all",
        680,
        &["workspace_projects"],
        true
    ),
    rule!(
        "general_materials",
        "core",
        "all",
        682,
        &["workspace_projects"],
        true
    ),
    rule!(
        "dws_task_links",
        "core",
        "all",
        700,
        &["workspace_projects", "dev_projects"],
        true
    ),
    // 探测快照是本机瞬时事实（分支 / dirty / worktree），跨机恢复无意义，
    // 但仍在 registry 中登记以满足 schema 覆盖测试。
    rule!("dws_workspace_probes", "devwork", "all", 706, &[], true),
    // 回收站索引（v68）：本机缓存，可从真实回收站重建；登记以满足 schema 覆盖，
    // 导出时按 is_local_transient_table 只写空 section，不进入任何备份。
    rule!("recycle_index", "cache", "none", 9000, &[], true),
    rule!(
        "recycle_restored_metadata",
        "cache",
        "none",
        9002,
        &[],
        true
    ),
    rule!(
        "recycle_volume_state",
        "cache",
        "none",
        9010,
        &["recycle_index"],
        true
    ),
    // 知识与 AI 能力中心（v72）。知识正文与分块属于用户资料，全量备份；
    // 外部 MCP 环境变量以 DPAPI 密文存储，恢复后仅当前用户可解密。
    rule!(
        "knowledge_bases",
        "core",
        "all",
        720,
        &["workspace_projects"],
        true
    ),
    rule!(
        "knowledge_pages",
        "core",
        "all",
        721,
        &["knowledge_bases"],
        true
    ),
    rule!(
        "knowledge_documents",
        "core",
        "all",
        722,
        &["knowledge_bases"],
        true
    ),
    rule!(
        "knowledge_chunks",
        "core",
        "all",
        724,
        &["knowledge_documents"],
        true
    ),
    rule!(
        "knowledge_links",
        "core",
        "all",
        726,
        &["knowledge_documents"],
        true
    ),
    rule!("knowledge_managed_delete_jobs", "cache", "none", 727, &[], true),
    rule!(
        "capability_skills",
        "core",
        "all",
        728,
        &["workspace_projects"],
        true
    ),
    rule!("external_mcp_servers", "core", "all", 730, &[], true),
    rule!(
        "external_mcp_confirmed_tools",
        "core",
        "all",
        731,
        &["external_mcp_servers"],
        true
    ),
    rule!(
        "external_mcp_calls",
        "core",
        "recent",
        732,
        &["external_mcp_servers"],
        true
    ),
    rule!(
        "capability_contexts",
        "core",
        "all",
        734,
        &["workspace_projects"],
        true
    ),
    rule!(
        "capability_recipes",
        "core",
        "all",
        736,
        &["workspace_projects"],
        true
    ),
    rule!(
        "capability_recipe_runs",
        "core",
        "recent",
        738,
        &["capability_recipes"],
        true
    ),
    // Agent 共享工作空间（v76）。运行期日志类按 recent 保留，配置与内容类按 all。
    rule!("agent_workspaces", "core", "all", 740, &[], true),
    rule!(
        "agent_workspace_files",
        "core",
        "all",
        742,
        &["agent_workspaces"],
        true
    ),
    rule!("agent_resource_revisions", "core", "all", 744, &[], true),
    rule!("agent_decisions", "core", "all", 746, &[], true),
    rule!("agent_handoffs", "core", "all", 748, &[], true),
    rule!(
        "agent_work_reports",
        "core",
        "all",
        750,
        &["agent_handoffs"],
        true
    ),
    rule!("agent_activity_logs", "core", "recent", 752, &[], true),
    rule!(
        "agent_sync_events",
        "core",
        "recent",
        754,
        &["agent_workspaces"],
        true
    ),
    rule!(
        "agent_sync_conflicts",
        "core",
        "all",
        756,
        &["agent_workspaces"],
        true
    ),
    rule!(
        "agent_context_access_logs",
        "core",
        "recent",
        758,
        &[],
        true
    ),
    rule!("agent_request_cache", "core", "recent", 760, &[], true),
    // 导入幂等认领（v82）：随工作空间走 recent 策略（过程状态，无需全量历史）。
    rule!(
        "agent_import_claims",
        "core",
        "recent",
        762,
        &["agent_workspaces"],
        true
    ),
    // 导入目录策略（v81）：用户显式配置的授权，随工作空间全量备份。
    rule!(
        "agent_import_policies",
        "core",
        "all",
        764,
        &["agent_workspaces"],
        true
    ),
    // 待审核导入队列（v82）：只存元数据与摘要，随工作空间全量备份。
    rule!(
        "agent_import_requests",
        "core",
        "all",
        766,
        &["agent_workspaces"],
        true
    ),
    // 协作中心（v77）：需求/Bug/方案/可视化/证据/审计。
    rule!(
        "collab_issues",
        "core",
        "all",
        770,
        &["planning_projects"],
        true
    ),
    rule!(
        "collab_issue_links",
        "core",
        "all",
        772,
        &["collab_issues"],
        true
    ),
    rule!("collab_plans", "core", "all", 774, &["collab_issues"], true),
    rule!(
        "collab_plan_links",
        "core",
        "all",
        776,
        &["collab_plans"],
        true
    ),
    rule!(
        "collab_visual_docs",
        "core",
        "all",
        778,
        &["collab_plans"],
        true
    ),
    rule!(
        "collab_visual_versions",
        "core",
        "all",
        780,
        &["collab_visual_docs"],
        true
    ),
    rule!(
        "collab_visual_assets",
        "core",
        "all",
        781,
        &["collab_visual_docs"],
        true
    ),
    rule!("collab_evidence", "core", "all", 782, &[], true),
    rule!(
        "collab_ai_jobs",
        "core",
        "recent",
        784,
        &["collab_plans", "collab_visual_docs"],
        true
    ),
    rule!("collab_audit", "core", "recent", 786, &[], true),
    rule!(
        "collab_visual_links",
        "core",
        "all",
        788,
        &["collab_visual_docs"],
        true
    ),
    // 项目中枢（v78）：能力库全局，其余均以 workspace_projects 为项目根。
    // 恢复顺序：能力库 → 项目子表 → 任务关联；阶段/计划 ID 均为弱引用，不阻塞恢复。
    rule!("project_capabilities", "core", "all", 790, &[], true),
    rule!("project_goals", "core", "all", 791, &["workspace_projects"], true),
    rule!(
        "project_capability_requirements",
        "core",
        "all",
        792,
        &["workspace_projects", "project_capabilities"],
        true
    ),
    rule!(
        "capability_resource_links",
        "core",
        "all",
        793,
        &["project_capabilities"],
        true
    ),
    rule!(
        "capability_gap_resolutions",
        "core",
        "all",
        794,
        &["workspace_projects", "project_capabilities"],
        true
    ),
    rule!(
        "project_deliverables",
        "core",
        "all",
        795,
        &["workspace_projects"],
        true
    ),
    rule!(
        "plan_versions",
        "core",
        "all",
        796,
        &["workspace_projects"],
        true
    ),
    rule!(
        "project_events",
        "core",
        "all",
        797,
        &["workspace_projects"],
        true
    ),
    // Agent 操作生命周期（v86）：短期运行状态，跨机恢复无意义（租约/进程绑定本机）。
    // 导出为空 section、恢复时忽略；恢复后不会留下永远无法收敛的 running 行。
    rule!("agent_operations", "cache", "none", 9012, &[], true),
    rule!(
        "plan_dependencies",
        "core",
        "all",
        798,
        &["workspace_projects"],
        true
    ),
    rule!(
        "task_plan_links",
        "core",
        "all",
        799,
        &["workspace_projects", "tasks"],
        true
    ),
    rule!(
        "task_capability_links",
        "core",
        "all",
        800,
        &["tasks", "project_capabilities"],
        true
    ),
    // 全局跨 Tab 联动（v79）：工作篮是临时内容，备份恢复后仍可用；
    // 批次是近期发送历史（quick 截断），实体关联是弱引用、不阻塞恢复。
    rule!("transfer_contents", "core", "all", 802, &[], true),
    rule!(
        "transfer_items",
        "core",
        "all",
        803,
        &["transfer_contents"],
        true
    ),
    rule!(
        "transfer_batches",
        "core",
        "recent",
        804,
        &["transfer_items"],
        true
    ),
    rule!("entity_links", "core", "all", 805, &[], true),
    rule!("collab_issue_feature_links", "core", "all", 810, &["workspace_projects","collab_issues","planning_features"], true),
    rule!("collab_issue_task_links", "core", "all", 811, &["workspace_projects","collab_issues","tasks"], true),
    rule!("collab_issue_item_links", "core", "all", 820, &["workspace_projects","collab_issues","workspace_items"], true),
    rule!("collab_issue_capability_links", "core", "all", 821, &["workspace_projects","collab_issues","project_capability_requirements"], true),
    rule!("development_lifecycle_operations", "core", "all", 812, &["workspace_projects"], true),
    rule!("development_lifecycle_import_items", "core", "all", 813, &["workspace_projects","collab_issues"], true),
    rule!("development_feature_reviews", "core", "all", 814, &["workspace_projects","planning_features"], true),
    rule!("development_item_reviews", "core", "all", 822, &["workspace_projects","workspace_items"], true),
    rule!("development_schedules", "core", "all", 823, &["workspace_projects","planning_features","tasks"], true),
    rule!("development_dependencies", "core", "all", 824, &["development_schedules"], true),
    rule!("development_releases", "core", "all", 815, &["workspace_projects"], true),
    rule!("development_release_events", "core", "all", 816, &["development_releases"], true),
    rule!("development_release_retros", "core", "all", 817, &["development_releases","collab_issues","planning_projects"], true),
    // v164/v165：来源及计划是弱引用，项目根和目标先恢复。
    rule!("project_goal_links", "core", "all", 818, &["workspace_projects", "project_goals"], true),
    rule!("project_plan_goal_links", "core", "all", 819, &["workspace_projects", "project_goals"], true),
    rule!("capability_context_task_bindings", "core", "all", 830, &["tasks", "workspace_task_links", "capability_contexts"], true),
    rule!("component_sources", "core", "all", 831, &["workspace_projects"], true),
    rule!("component_entries", "core", "all", 832, &["component_sources"], true),
    rule!("component_usage_edges", "local", "none", 833, &["component_entries"], true),
    rule!("component_dependency_edges", "local", "none", 834, &["component_entries"], true),
    rule!("component_tokens", "local", "none", 835, &["component_sources"], true),
    rule!("component_scan_runs", "local", "none", 836, &["component_sources"], true),
    rule!("capability_skill_files", "local", "none", 837, &["capability_skills"], true),
    rule!("capability_skill_custom_roots", "local", "none", 838, &[], true),
    rule!("capability_skill_scan_runs", "local", "none", 839, &[], true),
    rule!("external_mcp_confirmations", "local", "none", 840, &["external_mcp_servers"], true),
    rule!("capture_ingest_counter", "local", "none", 841, &[], true),
];
