//! 流式分块备份（JSONL bundle）与完整性校验。
//!
//! 格式（每行一个 JSON，最后一行是完整性校验行）：
//! - header：格式版本、备份类型（quick/full）、是否部分、导出时间、各表行数；
//! - section：`rows` 分块（默认 500 行/块），事件/通知可达到十万级而不占满内存；
//! - archive：事件归档 JSONL 按 1 MiB 文本块写入，导入时先落暂存目录并校验 SHA-256；
//! - clipboard_sealed：剪贴板段的 BEK 信封密文（可选，需备份口令才能恢复，见
//!   `crate::clipboard::backup_crypto`）；同表的行合并为单个记录，不再逐表写 section；
//! - asset_sealed：密封备份中的剪贴板图片资产分块（BEK 逐块 AEAD，读取时解密后按原
//!   分块校验 SHA-256 暂存，语义与 `asset` 一致；未密封备份仍写明文 `asset`）；
//! - integrity：对所有前序行（含换行）的 SHA-256，缺行/截断/篡改一律拒绝。
//!
//! 可靠性：
//! - 先写临时文件，完成后原子替换；目标已存在时先轮换为 `.previous`，
//!   替换失败会恢复旧文件，失败绝不覆盖有效备份；
//! - 快速备份始终标记 partial=true（不含完整事件/通知/归档），完整备份缺任何数据即报错；
//! - 导入先校验完整性、结构与引用，再自动备份当前数据、单事务替换，归档暂存后提交。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use chrono::SecondsFormat;
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::clipboard::{backup_crypto, secure};
use crate::commands::data::{self, EventRow, RunRow, TaskRow};
use crate::db::Db;
use crate::error::{AppError, AppResult};

pub const BUNDLE_FORMAT: &str = "taskdock-bundle";
pub const BUNDLE_VERSION: i64 = 1;
pub const MANIFEST_VERSION: i64 = 3;
const CHUNK_ROWS: usize = 500;
const ARCHIVE_CHUNK_BYTES: usize = 1024 * 1024;
const ASSET_CHUNK_BYTES: usize = 512 * 1024;
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

pub const QUICK_EVENT_LIMIT: i64 = 20_000;
pub const QUICK_NOTIFICATION_LIMIT: i64 = 500;
pub const QUICK_NAV_LOG_LIMIT: i64 = 500;
pub const QUICK_CLIPBOARD_ITEM_LIMIT: i64 = 2_000;
pub const QUICK_CLIPBOARD_PASTE_LIMIT: i64 = 500;
/// 工作流运行历史：快速备份保留最近 20 次运行（与库内 50 条/工作流的保留策略独立，
/// 备份取更保守值）；工作流定义与步骤在快速备份中全量保存。
pub const QUICK_WORKFLOW_RUN_LIMIT: i64 = 20;
const QUICK_EXTENDED_LOG_LIMIT: i64 = 500;

/// 恢复提交标记：与业务数据同事务写入，用于崩溃恢复判定。
pub const RESTORE_COMMIT_KEY: &str = "restore_commit_id";
/// 剪贴板段加密记录类型名（需备份口令才能恢复）。
pub const CLIPBOARD_SEALED_RECORD: &str = "clipboard_sealed";
/// 本机安全项与恢复内部标记：绝不进入任何导出文件。
/// - `http_token`：本机服务凭据；
/// - `restore_commit_id`：恢复内部标记；
/// - `clipboard_crypto_envelope`：DPAPI 封装的剪贴板 CEK 只对当前 Windows 用户可用，
///   带进备份既不能跨机解密，还会在恢复时覆盖本机密钥。剪贴板数据已随备份解密/重加密，
///   恢复必须保留本机现有信封（没有则按开关新建）。
pub const EXCLUDED_SETTINGS: &[&str] = &[
    "http_token",
    RESTORE_COMMIT_KEY,
    "clipboard_crypto_envelope",
];
/// 本机隐私偏好：备份里可以带，但导入/恢复时一律不写回本机。
///
/// 剪贴板记录开关（是否记录、是否暂停）必须留在用户当前的选择上：
/// 备份里存的是「备份那一刻」的值，用户后来关闭或暂停了记录，
/// 恢复一份旧备份若把它写回去，就会在用户不知情时重新打开剪贴板采集。
/// 缺省即开启的语义在这里尤其危险。
pub const LOCAL_PRIVACY_SETTINGS: &[&str] = &[
    "clipboard_enabled",
    "clipboard_paused",
    // 授权记录是「本机当前用户被告知并同意」的证明，绝不能被另一台机器/另一个用户的
    // 备份静默带入；恢复后必须仍由本机用户自己确认。备份可以包含它，但不写回。
    "clipboard_consent",
    // 采集范围与授权记录绑定：恢复备份不得把图片/文件/HTML 范围打开到本机未授权的程度。
    "clipboard_capture_images",
    "clipboard_capture_files",
    "clipboard_capture_html",
    // 历史加密开关同样是本机隐私选择：恢复旧备份不能悄悄关掉（或打开）静态加密，
    // 否则新采集数据的落盘形态会与用户当前预期不符。
    "clipboard_encrypt_history",
    // 恢复材料标记只对生成它的本机/本用户有意义：别的机器的「已生成」不能替代本机确认。
    "clipboard_backup_recovery_issued_at",
    "clipboard_crypto_recovery_risk_ack_at",
    // 导出清理策略属于本机文件删除偏好：恢复旧备份不得开启自动清理，
    // 也不得把保留天数改短后在下一次启动删除本机仍需保留的导出包。
    "clipboard_export_retention_days",
    "clipboard_export_auto_purge",
];
/// 设备相关设置：允许导出，但恢复后仍需按本机窗口/自启动状态重新校验。
pub const DEVICE_SPECIFIC_SETTINGS: &[&str] = &[
    "window_rect",
    "snap_state",
    "nav_window_memory",
    "autostart",
];

/// 全量用户业务表（迁移新增用户数据表必须在此声明，schema 覆盖测试会强制失败）。
pub const EXTENDED_TABLES: &[&str] = &[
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
    // 一键工作流（v0.9）：定义 → 步骤 → 运行 → 回执（外键依赖序）。
    "workflows",
    "workflow_steps",
    "workflow_runs",
    "workflow_run_steps",
    // 快速笔记：长期记录；与任务 / 工作现场为弱关联（ON DELETE SET NULL）。
    "notes",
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
    // 项目工作空间（v49）：项目 → 实例/事项 → 任务关联（外键依赖序）。
    "workspace_projects",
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
    "workspace_resource_links",
    // 小说卷/章（v58）：卷 → 章；章正文是用户创作内容，快速备份也全量保存。
    "novel_volumes",
    "novel_chapters",
    // 小说 B2（v59）：人物档案、人物关系、世界观设定、实体→章节引用。
    "novel_characters",
    "novel_character_relations",
    "novel_worldview_entries",
    "novel_entity_refs",
    // 小说项目级设置（v97）：全书目标字数，属于用户创作目标。
    "novel_project_settings",
    // 小说 Phase 1（v102）：企划 → 大纲节点 → 剧情线 → 节点/剧情线关联。
    // 大纲节点自引用父链使用延迟外键，恢复顺序仍排在其依赖的章节之后。
    "novel_story_briefs",
    "novel_outline_nodes",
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
    // 小说 Phase 4（v107）：正文快照；审校轮次 → 问题 → 问题状态历史。
    "novel_manuscript_revisions",
    "novel_review_rounds",
    "novel_review_issues",
    "novel_review_issue_history",
    // 小说 Phase 5（v112）：连续性运行 → Finding → 证据/状态历史；只含检查结果，
    // 不复制正文。Finding 依赖章节/场景/项目，恢复顺序排在其依赖之后。
    "novel_continuity_runs",
    "novel_continuity_findings",
    "novel_continuity_finding_evidence",
    "novel_continuity_finding_history",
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
    "knowledge_documents",
    "knowledge_chunks",
    "knowledge_links",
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
    "collab_evidence",
    "collab_ai_jobs",
    "collab_audit",
    "project_capabilities",
    "project_goals",
    "project_capability_requirements",
    "capability_resource_links",
    "capability_gap_resolutions",
    "project_deliverables",
    "plan_versions",
    "project_events",
    "plan_dependencies",
    "task_plan_links",
    "task_capability_links",
    // 全局跨 Tab 联动（v79）：规则已声明 extended=true，必须同时登记到本表，
    // 否则写侧不产出 section、读侧却按 registry 计数校验，整包被判定“缺少扩展数据表”。
    "transfer_contents",
    "transfer_items",
    "transfer_batches",
    "entity_links",
    // Agent 操作可视化（v86/v87）：短期运行状态，见 is_local_transient_table。
    "agent_operations",
];

/// 引入规划中心之前的扩展表集合（v0.7 前的备份没有 registry 头时按此校验完整性，
/// 保证旧备份在升级后的应用上仍可恢复，不因新表缺失被误判为「模块不完整」）。
pub const PRE_PLANNING_EXTENDED_TABLES: &[&str] = &[
    "clipboard_items",
    "clipboard_assets",
    "clipboard_groups",
    "clipboard_group_items",
    "clipboard_task_links",
    "clipboard_paste_jobs",
    "workspace_snapshots",
    "workspace_snapshot_items",
    "action_acks",
    "clipboard_snapshot_links",
];

/// 备份分类：决定快速备份策略与恢复顺序。
#[derive(Debug, Clone, Copy, Serialize)]
pub struct BackupTableRule {
    pub table: &'static str,
    pub class: &'static str,
    /// all = 全量；recent = 按上限截断；protected = 最近 + 受保护行
    pub quick_policy: &'static str,
    /// 恢复写入顺序（小的先写，满足外键依赖）
    pub restore_order: u32,
    pub depends_on: &'static [&'static str],
    /// true = 使用通用行格式（扩展模块）
    pub extended: bool,
}

macro_rules! rule {
    ($table:expr, $class:expr, $quick:expr, $order:expr, $dep:expr, $ext:expr) => {
        BackupTableRule {
            table: $table,
            class: $class,
            quick_policy: $quick,
            restore_order: $order,
            depends_on: $dep,
            extended: $ext,
        }
    };
}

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
    rule!("navigation_targets", "navigation", "all", 120, &[], false),
    rule!(
        "task_navigation_targets",
        "navigation",
        "all",
        130,
        &["tasks", "navigation_targets"],
        false
    ),
    rule!("navigation_log", "navigation", "recent", 140, &[], false),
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
    // 快速笔记（v0.9）：用户长期内容，快速备份也全量保存；
    // 与任务 / 工作现场为弱关联，恢复顺序晚于 tasks 与 workspace_snapshots。
    rule!(
        "notes",
        "core",
        "all",
        340,
        &["tasks", "workspace_snapshots"],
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
        &["mcp_agents", "planning_projects"],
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
    rule!("workspace_projects", "core", "all", 435, &[], true),
    // 幂等请求归属（v92）：随项目根一起备份/恢复，保证备份往返后创建重试仍幂等。
    rule!("project_create_requests", "core", "all", 436, &["workspace_projects"], true),
    // 目录注册表（v111）：用户级目录与项目级绑定分表。
    // file_workspace_folders 无外键，先恢复；project_folders 依赖 workspace_projects。
    rule!("file_workspace_folders", "core", "all", 437, &[], true),
    rule!("project_folders", "core", "all", 438, &["workspace_projects"], true),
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
        "workspace_task_links",
        "core",
        "all",
        450,
        &["workspace_projects", "tasks"],
        true
    ),
    // 项目级资源弱关联（v69）：目标仍由原模块/外部目录持有，恢复只依赖项目。
    rule!("workspace_resource_links", "core", "all", 451, &["workspace_projects"], true),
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
        &["workspace_projects"],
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
        614,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_entity_refs",
        "core",
        "all",
        618,
        &["novel_characters", "novel_worldview_entries", "novel_chapters"],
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
    // 小说 Phase 1（v102）：企划、大纲树、剧情线、节点关联。
    // 大纲节点父子是同一张表的延迟外键，恢复在单事务提交时统一校验；
    // 章节弱引用要求 novel_chapters 已先插入。
    rule!(
        "novel_story_briefs",
        "core",
        "all",
        620,
        &["workspace_projects"],
        true
    ),
    rule!(
        "novel_outline_nodes",
        "core",
        "all",
        621,
        &["workspace_projects", "novel_chapters"],
        true
    ),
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
    // 小说 Phase 4（v107）：快照依赖章节正文表；审校轮次依赖项目与可选范围对象；
    // 问题依赖轮次/章节/场景/快照，历史最后恢复。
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
    // 小说 Phase 5（v112）：运行记录只依赖项目；Finding 依赖项目/章节/场景；
    // 证据与历史依赖 Finding。顺序与 EXTENDED_TABLES 一致。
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
        &[
            "workspace_projects",
            "novel_chapters",
            "novel_scene_plans"
        ],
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
    rule!(
        "game_project_facts",
        "core",
        "all",
        630,
        &["workspace_projects"],
        true
    ),
    rule!(
        "game_assets",
        "core",
        "all",
        632,
        &["workspace_projects"],
        true
    ),
    rule!(
        "game_builds",
        "core",
        "all",
        634,
        &["workspace_projects"],
        true
    ),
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
        &["comic_shots", "comic_characters", "comic_scenes", "comic_generation_runs"],
        true
    ),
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
        642,
        &["workspace_projects"],
        true
    ),
    rule!(
        "comic_prompt_versions",
        "core",
        "all",
        644,
        &["comic_prompt_templates"],
        true
    ),
    rule!(
        "comic_skill_snapshots",
        "core",
        "all",
        646,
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
    rule!("dws_workspace_probes", "devwork", "all", 702, &[], true),
    // 回收站索引（v68）：本机缓存，可从真实回收站重建；登记以满足 schema 覆盖，
    // 导出时按 is_local_transient_table 只写空 section，不进入任何备份。
    rule!("recycle_index", "cache", "none", 9000, &[], true),
    rule!("recycle_restored_metadata", "cache", "none", 9002, &[], true),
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
    rule!("agent_context_access_logs", "core", "recent", 758, &[], true),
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
    rule!("collab_issues", "core", "all", 770, &["planning_projects"], true),
    rule!("collab_issue_links", "core", "all", 772, &["collab_issues"], true),
    rule!("collab_plans", "core", "all", 774, &["collab_issues"], true),
    rule!("collab_plan_links", "core", "all", 776, &["collab_plans"], true),
    rule!("collab_visual_docs", "core", "all", 778, &["collab_plans"], true),
    rule!("collab_visual_versions", "core", "all", 780, &["collab_visual_docs"], true),
    rule!("collab_visual_assets", "core", "all", 781, &["collab_visual_docs"], true),
    rule!("collab_evidence", "core", "all", 782, &[], true),
    rule!("collab_ai_jobs", "core", "recent", 784, &["collab_plans", "collab_visual_docs"], true),
    rule!("collab_audit", "core", "recent", 786, &[], true),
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
    rule!("project_deliverables", "core", "all", 795, &["workspace_projects"], true),
    rule!("plan_versions", "core", "all", 796, &["workspace_projects"], true),
    rule!("project_events", "core", "all", 797, &["workspace_projects"], true),
    // Agent 操作生命周期（v86）：短期运行状态，跨机恢复无意义（租约/进程绑定本机）。
    // 导出为空 section、恢复时忽略；恢复后不会留下永远无法收敛的 running 行。
    rule!("agent_operations", "cache", "none", 9012, &[], true),
    rule!("plan_dependencies", "core", "all", 798, &["workspace_projects"], true),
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
    rule!("transfer_items", "core", "all", 803, &["transfer_contents"], true),
    rule!("transfer_batches", "core", "recent", 804, &["transfer_items"], true),
    rule!("entity_links", "core", "all", 805, &[], true),
];

pub fn table_rule(table: &str) -> Option<&'static BackupTableRule> {
    BACKUP_TABLES.iter().find(|r| r.table == table)
}

pub fn is_extended_table(table: &str) -> bool {
    EXTENDED_TABLES.contains(&table)
}

/// 设备本地瞬时状态：只服务本机未完成操作恢复，绝不进入跨设备备份，
/// 恢复旧备份时也一律忽略，防止用他机绝对路径删除/改写本机文件。
pub fn is_local_transient_table(table: &str) -> bool {
    // mobile_devices：令牌哈希是设备本地信任状态，随备份迁移到另一台机器会把
    // 「已配对」关系一起带走；按本机瞬时状态处理，恢复旧备份时也不写回。
    // sync_changes / sync_ops：同步游标与幂等日志与来源库绑定，同样不迁移。
    // mobile_files：记录指向 data_dir/mobile_files 下的文件，随备份迁移会留下
    // 指向不存在路径的记录；按本机瞬时状态处理。
    matches!(
        table,
        "shelf_file_ops"
            | "shelf_trash"
            | "mobile_devices"
            | "sync_changes"
            | "sync_ops"
            | "mobile_files"
            // 回收站索引是本机缓存：真实数据在系统回收站，绝不需要跨机迁移。
            | "recycle_index"
            | "recycle_volume_state"
            | "recycle_restored_metadata"
            // Agent 操作是短期过程状态：租约与执行进程绑定本机，恢复他机备份后
            // 旧 running 行永远等不到心跳，只会变成假「运行中」。
            | "agent_operations"
    )
}

/// 备份来源目录：归档、剪贴板资产、暂存架托管文件、语音包资产与用户配置。
#[derive(Debug, Clone, Copy, Default)]
pub struct BackupSources<'a> {
    pub archive_dir: Option<&'a Path>,
    pub clipboard_dir: Option<&'a Path>,
    /// 文件暂存架托管根目录（data_dir/shelf）；None = 不打包托管副本
    pub shelf_dir: Option<&'a Path>,
    /// 应用数据目录：读取 `preferences.json` / `hotkeys.json` 写入可选 config 记录，
    /// 并据此定位 `collab-assets/`（协作中心图片资产）。
    /// None = 不打包用户配置与协作资产（旧调用方/单元测试保持原有行为）。
    pub data_dir: Option<&'a Path>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupKind {
    Quick,
    Full,
}

impl BackupKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Quick => "quick",
            Self::Full => "full",
        }
    }

    pub fn from_full_flag(full: Option<bool>) -> Self {
        if full.unwrap_or(false) {
            Self::Full
        } else {
            Self::Quick
        }
    }

    pub fn is_full(self) -> bool {
        matches!(self, Self::Full)
    }
}

#[derive(Debug, Clone)]
pub struct BackupWriteResult {
    pub path: PathBuf,
    pub kind: &'static str,
    pub partial: bool,
    pub bytes: u64,
    pub sha256: String,
    pub counts: serde_json::Value,
    /// 是否打包含快捷键/语言/微件布局的可选 config 记录。
    pub config_included: bool,
    /// 配置读取/归一化警告（未知动作、损坏文件等）；不影响数据备份成功。
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct StagedArchive {
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct StagedAsset {
    /// 相对剪贴板根目录的路径（images/... 或 thumbs/...）
    pub rel: String,
    pub path: PathBuf,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug)]
pub struct ReadBackup {
    /// 仅元信息与设置（不含业务表行）：行数据按表落到 `rows_dir`，避免整包 JSON 树常驻。
    pub data: serde_json::Value,
    /// 每张表一个 JSONL 文件（`<table>.jsonl`）；空表也保留文件以表达「显式存在」。
    pub rows_dir: PathBuf,
    pub kind: String,
    pub partial: bool,
    pub counts: serde_json::Value,
    pub archives: Vec<StagedArchive>,
    pub assets: Vec<StagedAsset>,
    /// 新格式 bundle 明确携带扩展模块（剪贴板/工作现场/行动中心）。
    pub extended: bool,
    /// 来源备份是否已对剪贴板段做 BEK 加密；false 表示旧明文/本机 CEK 形态，
    /// 导入加密库时必须走 `normalize_clipboard_for_restore` 的一次性迁移。
    pub clipboard_sealed: bool,
    pub manifest_version: i64,
    /// header 内可选的用户配置（快捷键/语言/微件）；旧备份为 None。
    pub config: Option<crate::user_preferences::BundleConfig>,
    /// 配置解析/归一化警告（不阻断恢复）。
    pub warnings: Vec<String>,
}

fn sha_hex(hasher: Sha256) -> String {
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// 原子替换：目标存在先轮换，替换失败恢复旧文件；旧文件永不先删。
pub(crate) fn commit_file(tmp: &Path, target: &Path) -> AppResult<()> {
    if !target.exists() {
        std::fs::rename(tmp, target)?;
        return Ok(());
    }
    // 目标是目录时绝不能轮换：否则用户的目录会被改名让位给备份文件。
    if target.is_dir() {
        return Err(AppError::Validation(format!(
            "备份目标是已存在的目录，拒绝覆盖: {}",
            target.display()
        )));
    }
    let backup = target.with_extension(format!(
        "previous-{}",
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    std::fs::rename(target, &backup)?;
    if let Err(e) = std::fs::rename(tmp, target) {
        let _ = std::fs::rename(&backup, target);
        return Err(e.into());
    }
    let _ = std::fs::remove_file(&backup);
    Ok(())
}

struct BundleWriter {
    path: PathBuf,
    file: BufWriter<File>,
    hasher: Sha256,
    bytes: u64,
}

impl BundleWriter {
    fn create(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = File::create(path)?;
        Ok(Self {
            path: path.to_path_buf(),
            file: BufWriter::new(file),
            hasher: Sha256::new(),
            bytes: 0,
        })
    }

    fn line<T: Serialize>(&mut self, value: &T) -> AppResult<()> {
        let mut buf = serde_json::to_vec(value)?;
        buf.push(b'\n');
        if buf.len() > MAX_LINE_BYTES {
            return Err(AppError::Validation(format!(
                "备份记录行超过 {} 字节上限",
                MAX_LINE_BYTES
            )));
        }
        self.hasher.update(&buf);
        self.file.write_all(&buf)?;
        self.bytes += buf.len() as u64;
        Ok(())
    }

    fn finish(mut self, footer: &serde_json::Value, sha256: &str) -> AppResult<(u64, String)> {
        let mut value = footer.clone();
        if let Some(obj) = value.as_object_mut() {
            obj.insert("sha256".into(), serde_json::Value::String(sha256.into()));
            obj.insert(
                "algorithm".into(),
                serde_json::Value::String("sha256".into()),
            );
        }
        let mut buf = serde_json::to_vec(&value)?;
        buf.push(b'\n');
        self.file.write_all(&buf)?;
        self.file.flush()?;
        self.file.get_ref().sync_all()?;
        Ok((self.bytes, sha256.to_string()))
    }

    fn abort(self) {
        drop(self.file);
        let _ = std::fs::remove_file(&self.path);
    }
}

fn count(conn: &Connection, table: &str) -> AppResult<i64> {
    conn.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
        .map_err(AppError::from)
}

fn table_counts(conn: &Connection) -> AppResult<BTreeMap<String, i64>> {
    let mut out = BTreeMap::new();
    for rule in BACKUP_TABLES {
        out.insert(rule.table.to_string(), count(conn, rule.table)?);
    }
    Ok(out)
}

/// SQLite 值 → JSON。BLOB 使用带标记的 Base64 对象，读取时无损还原。
fn value_to_json(value: ValueRef<'_>) -> serde_json::Value {
    match value {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(i) => serde_json::Value::from(i),
        ValueRef::Real(f) => serde_json::Value::from(f),
        ValueRef::Text(t) => serde_json::Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => serde_json::json!({
            "$blob_b64": base64::engine::general_purpose::STANDARD.encode(b)
        }),
    }
}

fn quick_item_sql() -> String {
    format!(
        "SELECT id FROM clipboard_items WHERE favorite = 1 OR pinned = 1 OR id IN (SELECT id FROM clipboard_items ORDER BY last_seen_at DESC, id DESC LIMIT {})",
        QUICK_CLIPBOARD_ITEM_LIMIT
    )
}

fn generic_sql(table: &str, kind: BackupKind) -> AppResult<String> {
    if kind.is_full() {
        return Ok(format!("SELECT * FROM {} ORDER BY rowid", table));
    }
    let items = quick_item_sql();
    let sql = match table {
        "clipboard_items" => format!(
            "SELECT * FROM clipboard_items WHERE favorite = 1 OR pinned = 1 OR id IN (SELECT id FROM clipboard_items ORDER BY last_seen_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_ITEM_LIMIT
        ),
        "clipboard_assets" => format!(
            "SELECT * FROM clipboard_assets WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_group_items" => format!(
            "SELECT * FROM clipboard_group_items WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_task_links" => format!(
            "SELECT * FROM clipboard_task_links WHERE (target_type = 'group' AND target_id IN (SELECT id FROM clipboard_groups)) OR (target_type = 'item' AND target_id IN ({})) ORDER BY rowid",
            items
        ),
        "clipboard_item_project_links" => format!(
            "SELECT * FROM clipboard_item_project_links WHERE item_id IN ({}) ORDER BY rowid",
            items
        ),
        "clipboard_group_project_links" => {
            "SELECT * FROM clipboard_group_project_links WHERE group_id IN (SELECT id FROM clipboard_groups) ORDER BY rowid".to_string()
        }
        "clipboard_paste_jobs" => format!(
            "SELECT * FROM clipboard_paste_jobs WHERE id IN (SELECT id FROM clipboard_paste_jobs ORDER BY started_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_PASTE_LIMIT
        ),
        "clipboard_paste_items" => format!(
            "SELECT * FROM clipboard_paste_items WHERE job_id IN (SELECT id FROM clipboard_paste_jobs ORDER BY started_at DESC, id DESC LIMIT {}) ORDER BY rowid",
            QUICK_CLIPBOARD_PASTE_LIMIT
        ),
        // 运行历史：快速备份保留最近 20 次运行（回执按运行子集过滤，保证引用完整）
        "workflow_runs" => format!(
            "SELECT * FROM workflow_runs WHERE id IN (SELECT id FROM workflow_runs ORDER BY started_at DESC, rowid DESC LIMIT {}) ORDER BY rowid",
            QUICK_WORKFLOW_RUN_LIMIT
        ),
        "workflow_run_steps" => format!(
            "SELECT * FROM workflow_run_steps WHERE run_id IN (SELECT id FROM workflow_runs ORDER BY started_at DESC, rowid DESC LIMIT {}) ORDER BY rowid",
            QUICK_WORKFLOW_RUN_LIMIT
        ),
        "clipboard_snapshot_links" => format!(
            "SELECT * FROM clipboard_snapshot_links WHERE (target_type = 'group' AND target_id IN (SELECT id FROM clipboard_groups)) OR (target_type = 'item' AND target_id IN ({})) ORDER BY rowid",
            items
        ),
        "external_mcp_calls"
        | "agent_activity_logs"
        | "agent_sync_events"
        | "agent_context_access_logs"
        | "agent_request_cache"
        | "collab_audit"
        | "collab_ai_jobs" => format!(
            "SELECT * FROM {table} ORDER BY created_at DESC, rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
        ),
        "capability_recipe_runs" => format!(
            "SELECT * FROM {table} ORDER BY started_at DESC, rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
        ),
        other if table_rule(other).is_some_and(|rule| rule.quick_policy == "all") => {
            format!("SELECT * FROM {other} ORDER BY rowid")
        }
        // 声明了 recent 策略的扩展表：快速备份只保留最近若干行，避免整表进包。
        other if table_rule(other).is_some_and(|rule| rule.quick_policy == "recent") => {
            format!(
                "SELECT * FROM {other} ORDER BY rowid DESC LIMIT {QUICK_EXTENDED_LOG_LIMIT}"
            )
        }
        other => {
            return Err(AppError::Validation(format!(
                "扩展表缺少备份策略: {}",
                other
            )))
        }
    };
    Ok(sql)
}

/// 流式写通用表；返回导出行数。
fn write_generic_table(
    writer: &mut BundleWriter,
    conn: &Connection,
    table: &str,
    kind: BackupKind,
) -> AppResult<usize> {
    let sql = generic_sql(table, kind)?;
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query([])?;
    let mut buf: Vec<serde_json::Value> = Vec::with_capacity(CHUNK_ROWS);
    let mut total = 0usize;
    while let Some(row) = rows.next()? {
        let mut map = serde_json::Map::with_capacity(names.len());
        for (i, name) in names.iter().enumerate() {
            map.insert(name.clone(), value_to_json(row.get_ref(i)?));
        }
        buf.push(serde_json::Value::Object(map));
        if buf.len() >= CHUNK_ROWS {
            writer.line(&Section {
                record: "section",
                table,
                rows: &buf,
            })?;
            total += buf.len();
            buf.clear();
        }
    }
    if !buf.is_empty() {
        writer.line(&Section {
            record: "section",
            table,
            rows: &buf,
        })?;
        total += buf.len();
    } else if total == 0 {
        // 扩展表即使为空也显式写 section：新格式必须能区分「空表」与「缺表」。
        writer.line(&Section {
            record: "section",
            table,
            rows: &[] as &[serde_json::Value],
        })?;
    }
    Ok(total)
}

fn write_rows<T, I>(
    writer: &mut BundleWriter,
    table: &str,
    rows: I,
    chunk: usize,
) -> AppResult<usize>
where
    T: Serialize,
    I: Iterator<Item = AppResult<T>>,
{
    let mut buf: Vec<T> = Vec::with_capacity(chunk);
    let mut total = 0usize;
    for row in rows {
        buf.push(row?);
        if buf.len() >= chunk {
            writer.line(&Section {
                record: "section",
                table,
                rows: &buf,
            })?;
            total += buf.len();
            buf.clear();
        }
    }
    if !buf.is_empty() {
        writer.line(&Section {
            record: "section",
            table,
            rows: &buf,
        })?;
        total += buf.len();
    }
    Ok(total)
}

#[derive(Serialize)]
struct Section<'a, T> {
    record: &'static str,
    table: &'a str,
    rows: &'a [T],
}

/// 加密剪贴板段的载荷：按表聚合的行（表名与行内容一并封在同一条密文里）。
#[derive(Serialize, Deserialize)]
struct SealedClipboardPayload {
    tables: Vec<SealedClipboardTable>,
}

#[derive(Serialize, Deserialize)]
struct SealedClipboardTable {
    table: String,
    rows: Vec<serde_json::Value>,
}

#[derive(Serialize)]
struct ClipboardSealedRecord<'a> {
    record: &'static str,
    envelope: &'a backup_crypto::BackupKeyEnvelope,
    payload: &'a backup_crypto::SealedSection,
}

#[derive(Deserialize)]
struct ClipboardSealedIn {
    envelope: backup_crypto::BackupKeyEnvelope,
    payload: backup_crypto::SealedSection,
}

/// 读出一张扩展表的全部行（与 `write_generic_table` 同一条 SQL 与取值规则）。
fn collect_table_rows(
    conn: &Connection,
    table: &str,
    kind: BackupKind,
) -> AppResult<Vec<serde_json::Value>> {
    let sql = generic_sql(table, kind)?;
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut map = serde_json::Map::with_capacity(names.len());
        for (i, name) in names.iter().enumerate() {
            map.insert(name.clone(), value_to_json(row.get_ref(i)?));
        }
        out.push(serde_json::Value::Object(map));
    }
    Ok(out)
}

fn write_small_sections(writer: &mut BundleWriter, tx: &Connection) -> AppResult<()> {
    {
        let mut stmt = tx.prepare("SELECT id, title, description, priority, status, category, tags, due_at, remind_at, advance_minutes, recurrence_rule_id, created_at, updated_at, completed_at FROM tasks ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(TaskRow {
                id: r.get(0)?,
                title: r.get(1)?,
                description: r.get(2)?,
                priority: r.get(3)?,
                status: r.get(4)?,
                category: r.get(5)?,
                tags: r.get(6)?,
                due_at: r.get(7)?,
                remind_at: r.get(8)?,
                advance_minutes: r.get(9)?,
                recurrence_rule_id: r.get(10)?,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
                completed_at: r.get(13)?,
            })
        })?;
        write_rows(
            writer,
            "tasks",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, freq, interval, by_weekday, by_monthday, by_setpos, until, anchor, created_at FROM recurrence_rules ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::RuleRow {
                id: r.get(0)?,
                freq: r.get(1)?,
                interval: r.get(2)?,
                by_weekday: r.get(3)?,
                by_monthday: r.get(4)?,
                by_setpos: r.get(5)?,
                until: r.get(6)?,
                anchor: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "recurrence_rules",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, remind_at, occurrence, kind, fired, fired_at FROM task_reminders ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::ReminderRow {
                id: r.get(0)?,
                task_id: r.get(1)?,
                remind_at: r.get(2)?,
                occurrence: r.get(3)?,
                kind: r.get(4)?,
                fired: r.get::<_, i64>(5)? != 0,
                fired_at: r.get(6)?,
            })
        })?;
        write_rows(
            writer,
            "task_reminders",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, source_id, session_external_id, run_external_id, created_at, origin FROM task_agent_links ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::LinkRow {
                id: r.get(0)?,
                task_id: r.get(1)?,
                source_id: r.get(2)?,
                session_external_id: r.get(3)?,
                run_external_id: r.get(4)?,
                created_at: r.get(5)?,
                origin: r.get(6)?,
            })
        })?;
        write_rows(
            writer,
            "task_agent_links",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare(
            "SELECT id, name, color, sort_order, created_at FROM task_categories ORDER BY id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(data::CategoryRow {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                sort_order: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        write_rows(
            writer,
            "task_categories",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, display_name, kind, enabled, verified, transport_verified, homepage, note, config, adapter, icon, hidden, last_event_at, category, created_at, updated_at FROM agent_sources ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::SourceRow {
                id: r.get(0)?,
                display_name: r.get(1)?,
                kind: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                verified: r.get::<_, i64>(4)? != 0,
                transport_verified: r.get::<_, i64>(5)? != 0,
                homepage: r.get(6)?,
                note: r.get(7)?,
                config: r.get(8)?,
                adapter: r.get(9)?,
                icon: r.get(10)?,
                hidden: r.get::<_, i64>(11)? != 0,
                last_event_at: r.get(12)?,
                category: r.get(13)?,
                created_at: r.get(14)?,
                updated_at: r.get(15)?,
            })
        })?;
        write_rows(
            writer,
            "agent_sources",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, meta, origin FROM agent_instances ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::InstanceRow {
                id: r.get(0)?,
                source_id: r.get(1)?,
                instance_key: r.get(2)?,
                display_name: r.get(3)?,
                exe_path: r.get(4)?,
                first_seen_at: r.get(5)?,
                last_seen_at: r.get(6)?,
                meta: r.get(7)?,
                origin: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "agent_instances",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin FROM agent_sessions ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::SessionRow {
                id: r.get(0)?,
                source_id: r.get(1)?,
                external_id: r.get(2)?,
                title: r.get(3)?,
                status: r.get(4)?,
                first_seen_at: r.get(5)?,
                last_seen_at: r.get(6)?,
                last_run_id: r.get(7)?,
                instance_id: r.get(8)?,
                origin: r.get(9)?,
            })
        })?;
        write_rows(
            writer,
            "agent_sessions",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin FROM agent_runs ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(RunRow {
                id: r.get(0)?,
                session_id: r.get(1)?,
                source_id: r.get(2)?,
                external_run_id: r.get(3)?,
                task_title: r.get(4)?,
                status: r.get(5)?,
                started_at: r.get(6)?,
                updated_at: r.get(7)?,
                ended_at: r.get(8)?,
                pending_items: r.get(9)?,
                meta: r.get(10)?,
                instance_id: r.get(11)?,
                parent_run_id: r.get(12)?,
                last_ingest_seq: r.get(13)?,
                last_event_at: r.get(14)?,
                origin: r.get(15)?,
            })
        })?;
        write_rows(
            writer,
            "agent_runs",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, display_name, target_type, app_key, exe_path, launch_args, working_dir, app_user_model_id, url, path, agent_source_id, agent_session_id, window_title_hint, icon, category, favorite, hidden, last_used_at, use_count, created_at, updated_at FROM navigation_targets ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::NavTargetRowData {
                id: r.get(0)?,
                display_name: r.get(1)?,
                target_type: r.get(2)?,
                app_key: r.get(3)?,
                exe_path: r.get(4)?,
                launch_args: r.get(5)?,
                working_dir: r.get(6)?,
                app_user_model_id: r.get(7)?,
                url: r.get(8)?,
                path: r.get(9)?,
                agent_source_id: r.get(10)?,
                agent_session_id: r.get(11)?,
                window_title_hint: r.get(12)?,
                icon: r.get(13)?,
                category: r.get(14)?,
                favorite: r.get::<_, i64>(15)? != 0,
                hidden: r.get::<_, i64>(16)? != 0,
                last_used_at: r.get(17)?,
                use_count: r.get(18)?,
                created_at: r.get(19)?,
                updated_at: r.get(20)?,
            })
        })?;
        write_rows(
            writer,
            "navigation_targets",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, task_id, target_id, display_order, is_default, launch_behavior, created_at, window_identity, window_fallback FROM task_navigation_targets ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(data::TaskNavTargetRowData {
                id: r.get(0)?,
                task_id: r.get(1)?,
                target_id: r.get(2)?,
                display_order: r.get(3)?,
                is_default: r.get::<_, i64>(4)? != 0,
                launch_behavior: r.get(5)?,
                created_at: r.get(6)?,
                window_identity: r.get(7)?,
                window_fallback: r.get(8)?,
            })
        })?;
        write_rows(
            writer,
            "task_navigation_targets",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )?;
    }
    Ok(())
}

fn write_settings(writer: &mut BundleWriter, tx: &Connection) -> AppResult<usize> {
    let mut map = serde_json::Map::new();
    let sql = format!(
        "SELECT key, value FROM application_settings WHERE key NOT IN ({}) ORDER BY key",
        EXCLUDED_SETTINGS
            .iter()
            .map(|k| format!("'{}'", k))
            .collect::<Vec<_>>()
            .join(",")
    );
    let mut stmt = tx.prepare(&sql)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (k, v) = row?;
        map.insert(
            k,
            serde_json::from_str(&v).unwrap_or(serde_json::Value::Null),
        );
    }
    let keys = map.len();
    writer.line(&serde_json::json!({
        "record": "section",
        "table": "settings",
        "value": map,
    }))?;
    Ok(keys)
}

fn write_events(writer: &mut BundleWriter, tx: &Connection, limit: i64) -> AppResult<usize> {
    // 快速备份：最近 N 条 + 全部受保护的未结束事件（running/waiting），
    // 避免「轮次还在进行，但它的早期事件已被时间窗口截掉」。
    let sql = if limit > 0 {
        "SELECT id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin FROM agent_events
         WHERE id IN (
             SELECT id FROM (
                 SELECT id FROM agent_events ORDER BY received_at DESC, id DESC LIMIT ?1
             )
             UNION
             SELECT id FROM agent_events WHERE state IN ('running','waiting')
         )
         ORDER BY received_at ASC, id ASC"
    } else {
        "SELECT id, source_id, session_external_id, run_external_id, event_type, state, message, received_at, schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin FROM agent_events ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(EventRow {
            id: r.get(0)?,
            source_id: r.get(1)?,
            session_external_id: r.get(2)?,
            run_external_id: r.get(3)?,
            event_type: r.get(4)?,
            state: r.get(5)?,
            message: r.get(6)?,
            received_at: r.get(7)?,
            schema_version: r.get::<_, i64>(8)? as u32,
            event_id: r.get(9)?,
            instance_id: r.get(10)?,
            parent_run_id: r.get(11)?,
            occurred_at: r.get(12)?,
            transport: r.get(13)?,
            evidence_type: r.get(14)?,
            confidence: r.get(15)?,
            dedupe_key: r.get(16)?,
            ingest_seq: r.get(17)?,
            origin: r.get(18)?,
        })
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "agent_events",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "agent_events",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}

fn write_notifications(writer: &mut BundleWriter, tx: &Connection, limit: i64) -> AppResult<usize> {
    let sql = if limit > 0 {
        "SELECT id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin FROM notification_history ORDER BY created_at DESC, id DESC LIMIT ?1"
    } else {
        "SELECT id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin FROM notification_history ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(data::NotificationRowData {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            body: r.get(3)?,
            ref_type: r.get(4)?,
            ref_id: r.get(5)?,
            occurrence: r.get(6)?,
            is_read: r.get::<_, i64>(7)? != 0,
            created_at: r.get(8)?,
            agent_origin: r.get(9)?,
        })
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "notification_history",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "notification_history",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}

fn write_nav_logs(writer: &mut BundleWriter, tx: &Connection, limit: i64) -> AppResult<usize> {
    let sql = if limit > 0 {
        "SELECT id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at FROM navigation_log ORDER BY created_at DESC, id DESC LIMIT ?1"
    } else {
        "SELECT id, target_id, target_name, requested_action, actual_action, success, fallback_used, reason, verification_level, created_at FROM navigation_log ORDER BY id"
    };
    let mut stmt = tx.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| {
        Ok(data::NavLogRowData {
            id: r.get(0)?,
            target_id: r.get(1)?,
            target_name: r.get(2)?,
            requested_action: r.get(3)?,
            actual_action: r.get(4)?,
            success: r.get::<_, i64>(5)? != 0,
            fallback_used: r.get::<_, i64>(6)? != 0,
            reason: r.get(7)?,
            verification_level: r.get(8)?,
            created_at: r.get(9)?,
        })
    };
    if limit > 0 {
        let rows = stmt.query_map(rusqlite::params![limit], map)?;
        write_rows(
            writer,
            "navigation_log",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    } else {
        let rows = stmt.query_map([], map)?;
        write_rows(
            writer,
            "navigation_log",
            rows.map(|r| r.map_err(AppError::from)),
            CHUNK_ROWS,
        )
    }
}

fn hash_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buf = vec![0u8; ARCHIVE_CHUNK_BYTES];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((size, sha_hex(hasher)))
}

#[derive(Serialize)]
struct ArchiveChunk<'a> {
    record: &'static str,
    name: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    data: &'a str,
}

fn write_archive(writer: &mut BundleWriter, path: &Path, name: &str) -> AppResult<u64> {
    let (size, sha) = hash_file(path)?;
    let mut file = File::open(path)?;
    let mut chunk = 0u32;
    let mut pending: Vec<u8> = Vec::new();
    let mut emitted_any = false;
    loop {
        let mut buf = vec![0u8; ARCHIVE_CHUNK_BYTES];
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        pending.extend_from_slice(&buf[..n]);
        let valid = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            Err(e) => e.valid_up_to(),
        };
        if valid > 0 {
            let text = std::str::from_utf8(&pending[..valid])
                .map_err(|_| AppError::Validation("归档文件不是合法 UTF-8".into()))?;
            writer.line(&ArchiveChunk {
                record: "archive",
                name,
                size,
                sha256: &sha,
                chunk,
                data: text,
            })?;
            chunk += 1;
            emitted_any = true;
            pending.drain(..valid);
        }
        if pending.len() > MAX_LINE_BYTES {
            return Err(AppError::Validation("归档内容无法按 UTF-8 分块".into()));
        }
    }
    if !pending.is_empty() {
        let text = std::str::from_utf8(&pending)
            .map_err(|_| AppError::Validation("归档文件不是合法 UTF-8".into()))?;
        writer.line(&ArchiveChunk {
            record: "archive",
            name,
            size,
            sha256: &sha,
            chunk,
            data: text,
        })?;
        emitted_any = true;
    }
    if !emitted_any {
        writer.line(&ArchiveChunk {
            record: "archive",
            name,
            size,
            sha256: &sha,
            chunk: 0,
            data: "",
        })?;
    }
    Ok(size)
}

/// 剪贴板资产相对路径校验：仅允许 `images/<name>.png` 与 `thumbs/<name>.png`；
/// 暂存架托管文件（v0.8）额外允许 `shelf/<files|images|thumbs>/<name>` 命名空间。
pub(crate) fn safe_asset_rel(rel: &str) -> AppResult<&Path> {
    if rel.is_empty() || rel.contains(['\\', '\0']) {
        return Err(AppError::Validation("资产路径为空或包含非法字符".into()));
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err(AppError::Validation("资产路径不得为绝对路径".into()));
    }
    let comps: Vec<Component<'_>> = path.components().collect();
    let all_normal = comps.iter().all(|c| matches!(c, Component::Normal(_)));
    if all_normal && comps.len() == 2 && comps[0].as_os_str() == "voice" {
        let name = comps[1].as_os_str().to_string_lossy();
        let Some((sha, ext)) = name.rsplit_once('.') else {
            return Err(AppError::Validation("语音资产文件名非法".into()));
        };
        if sha.len() != 64
            || !sha
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || (ext != "mp3" && ext != "wav")
        {
            return Err(AppError::Validation("语音资产路径格式非法".into()));
        }
        return Ok(path);
    }
    if all_normal && comps.len() == 3 && comps[0].as_os_str() == "shelf" {
        // 暂存架托管文件：shelf/<files|images|thumbs>/<name>
        let dir = comps[1].as_os_str().to_string_lossy();
        if dir != "files" && dir != "images" && dir != "thumbs" {
            return Err(AppError::Validation(format!("托管路径目录非法: {}", rel)));
        }
        let name = comps[2].as_os_str().to_string_lossy();
        if name.is_empty() || name == "." || name == ".." || name.len() > 128 {
            return Err(AppError::Validation(format!("托管文件名非法: {}", rel)));
        }
        return Ok(path);
    }
    if all_normal && comps.len() == 3 && comps[0].as_os_str() == "collab" {
        // 协作中心可视化资产：collab/<project>/<name>
        for part in &comps[1..] {
            let text = part.as_os_str().to_string_lossy();
            if text.is_empty() || text == "." || text == ".." || text.len() > 128 {
                return Err(AppError::Validation(format!(
                    "协作资产路径结构非法: {rel}"
                )));
            }
        }
        return Ok(path);
    }
    if comps.len() != 2 || !all_normal {
        return Err(AppError::Validation(format!("资产路径结构非法: {}", rel)));
    }
    let dir = comps[0].as_os_str().to_string_lossy();
    if dir != "images" && dir != "thumbs" {
        return Err(AppError::Validation(format!("资产路径目录非法: {}", rel)));
    }
    if !rel.ends_with(".png") {
        return Err(AppError::Validation(format!("资产不是 PNG: {}", rel)));
    }
    Ok(path)
}

/// 暂存架托管相对路径校验（不含 shelf/ 前缀的裸形式，写侧使用）：
/// `files/<name>` / `images/<name>` / `thumbs/<name>`。
pub(crate) fn safe_shelf_rel(rel: &str) -> AppResult<PathBuf> {
    if rel.is_empty() || rel.contains(['\\', '\0']) {
        return Err(AppError::Validation("托管路径为空或包含非法字符".into()));
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err(AppError::Validation("托管路径不得为绝对路径".into()));
    }
    let comps: Vec<Component<'_>> = path.components().collect();
    if comps.len() != 2 || !comps.iter().all(|c| matches!(c, Component::Normal(_))) {
        return Err(AppError::Validation(format!("托管路径结构非法: {}", rel)));
    }
    let dir = comps[0].as_os_str().to_string_lossy();
    if dir != "files" && dir != "images" && dir != "thumbs" {
        return Err(AppError::Validation(format!("托管路径目录非法: {}", rel)));
    }
    let name = comps[1].as_os_str().to_string_lossy();
    if name.is_empty() || name == "." || name == ".." || name.len() > 128 {
        return Err(AppError::Validation(format!("托管文件名非法: {}", rel)));
    }
    Ok(path.to_path_buf())
}

/// 密封备份的资产分块：明文大小/摘要用于恢复后校验，内容以 BEK + AEAD 加密。
#[derive(Serialize)]
struct SealedAssetChunk<'a> {
    record: &'static str,
    path: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    sealed: &'a backup_crypto::SealedSection,
}

/// 资产分块的 AAD：绑定备份 ID、文件路径与分块序号，防止跨文件/换序拼接。
fn sealed_asset_aad(backup_id: &str, rel: &str, chunk: u32) -> String {
    backup_crypto::section_aad(backup_id, &format!("asset|{rel}|{chunk}"))
}

/// 密封备份承载的是可移植明文：把行里的 CEK 密文解回明文；解不开就失败，
/// 不能让「用口令加密的备份」仍然只在原机可读。
fn plaintext_item_fields(row: &mut serde_json::Value) -> AppResult<()> {
    let id = row
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    for field in [
        "text",
        "html",
        "preview",
        "title",
        "source_app",
        "source_title",
        "file_paths",
    ] {
        let stored = row
            .get(field)
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let aad = secure::item_field_aad(&id, field);
        let plain = secure::decrypt_if_encrypted(&aad, &stored).map_err(|e| {
            AppError::Validation(format!(
                "剪贴板条目 {} 的 {} 无法解密为可移植备份：{}",
                id, field, e
            ))
        })?;
        row[field] = serde_json::Value::String(plain);
    }
    Ok(())
}

#[derive(Serialize)]
struct AssetChunk<'a> {
    record: &'static str,
    path: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    data: &'a str,
}

/// 把单个资产文件分块（Base64）写入 bundle；返回字节数。
fn write_asset(writer: &mut BundleWriter, root: &Path, rel: &str) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    write_asset_unchecked(writer, root, rel, rel)
}

/// 同 write_asset，但路径校验由调用方完成：`rel` 是相对 `root` 的裸路径，
/// `record_path` 是 bundle 内的记录路径（暂存架文件带 `shelf/` 前缀命名空间）。
fn write_asset_unchecked(
    writer: &mut BundleWriter,
    root: &Path,
    rel: &str,
    record_path: &str,
) -> AppResult<u64> {
    let abs = root.join(rel);
    let (size, sha) = hash_file(&abs)?;
    let mut file = File::open(&abs)?;
    let mut chunk = 0u32;
    let mut emitted = false;
    loop {
        let mut buf = vec![0u8; ASSET_CHUNK_BYTES];
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        buf.truncate(n);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&buf);
        writer.line(&AssetChunk {
            record: "asset",
            path: record_path,
            size,
            sha256: &sha,
            chunk,
            data: &encoded,
        })?;
        chunk += 1;
        emitted = true;
    }
    if !emitted {
        writer.line(&AssetChunk {
            record: "asset",
            path: record_path,
            size,
            sha256: &sha,
            chunk: 0,
            data: "",
        })?;
    }
    Ok(size)
}

/// 密封版本：对明文资产逐块用 BEK 做 AEAD 后写入 `asset_sealed`；文件名、明文大小与
/// SHA-256 仍随记录保存，供恢复时校验解密结果，密钥错误或分块被替换一律拒绝。
fn write_asset_sealed(
    writer: &mut BundleWriter,
    rel: &str,
    plain: &[u8],
    bek: &[u8; 32],
    backup_id: &str,
) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    let size = plain.len() as u64;
    let mut hasher = Sha256::new();
    hasher.update(plain);
    let sha = sha_hex(hasher);
    let mut chunks = plain.chunks(ASSET_CHUNK_BYTES).enumerate();
    let mut emitted = false;
    for (chunk, buf) in chunks.by_ref() {
        let aad = sealed_asset_aad(backup_id, rel, chunk as u32);
        let sealed = backup_crypto::seal_section(bek, &aad, buf)?;
        writer.line(&SealedAssetChunk {
            record: "asset_sealed",
            path: rel,
            size,
            sha256: &sha,
            chunk: chunk as u32,
            sealed: &sealed,
        })?;
        emitted = true;
    }
    if !emitted {
        let aad = sealed_asset_aad(backup_id, rel, 0);
        let sealed = backup_crypto::seal_section(bek, &aad, &[])?;
        writer.line(&SealedAssetChunk {
            record: "asset_sealed",
            path: rel,
            size,
            sha256: &sha,
            chunk: 0,
            sealed: &sealed,
        })?;
    }
    Ok(size)
}

fn canonical_voice_root(root: &Path) -> AppResult<PathBuf> {
    let metadata = std::fs::symlink_metadata(root)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(AppError::Validation("语音资源目录不可用".into()));
    }
    let app_data = root
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| AppError::Validation("语音资源目录层级非法".into()))?;
    let canonical_app_data = std::fs::canonicalize(app_data)?;
    let expected = canonical_app_data.join("audio").join("voice-packs");
    let canonical_root = std::fs::canonicalize(root)?;
    if canonical_root != expected {
        return Err(AppError::Validation(
            "语音资源目录解析后超出应用数据目录".into(),
        ));
    }
    Ok(canonical_root)
}

fn write_voice_asset(
    writer: &mut BundleWriter,
    root: &Path,
    rel: &str,
    expected_size: u64,
    expected_sha: &str,
) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    let canonical_root = canonical_voice_root(root)?;
    let filename = rel.strip_prefix("voice/").expect("已校验 voice 前缀");
    let abs = canonical_root.join(filename);
    let metadata = std::fs::symlink_metadata(&abs)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(AppError::Validation("语音资源文件不可用".into()));
    }
    let (size, sha) = hash_file(&abs)?;
    if size != expected_size || sha != expected_sha {
        return Err(AppError::Validation("语音资源与数据库摘要不一致".into()));
    }
    write_asset_unchecked(writer, &canonical_root, filename, rel)
}

fn list_archive_files(dir: &Path) -> AppResult<Vec<(String, PathBuf)>> {
    let mut out = Vec::new();
    if !dir.exists() {
        return Ok(out);
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.metadata()?.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".jsonl") {
            out.push((name, entry.path()));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

/// 写备份（quick/full）。返回实际文件大小与 SHA-256。
pub fn write_bundle(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
) -> AppResult<BackupWriteResult> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    Ok(write_bundle_inner(db, sources, target, kind, None, false)?.0)
}

/// 写带口令加密剪贴板段的备份：剪贴板类表合并为单条 `clipboard_sealed` 记录，
/// 其余表仍按原有分块格式写入；恢复时必须提供同一口令。
pub fn write_bundle_sealed(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    passphrase: &str,
) -> AppResult<BackupWriteResult> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    Ok(write_bundle_inner(db, sources, target, kind, Some(passphrase), false)?.0)
}

/// 同上，并额外生成一次性恢复密钥（返回文本仅此一次可见，用于口令丢失后的恢复）。
pub fn write_bundle_sealed_with_recovery(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    passphrase: &str,
) -> AppResult<(BackupWriteResult, Option<String>)> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    write_bundle_inner(db, sources, target, kind, Some(passphrase), true)
}

/// 恢复流程已持有语音资产写门禁时使用，避免恢复点备份再次获取读锁而死锁。
pub(crate) fn write_bundle_without_voice_gate(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
) -> AppResult<BackupWriteResult> {
    Ok(write_bundle_inner(db, sources, target, kind, None, false)?.0)
}

fn write_bundle_inner(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    clipboard_passphrase: Option<&str>,
    with_recovery: bool,
) -> AppResult<(BackupWriteResult, Option<String>)> {
    let voice_pack_dir = sources
        .data_dir
        .map(|data_dir| data_dir.join("audio").join("voice-packs"));
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let tmp = parent.join(format!(
        ".{}.tmp-{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("backup"),
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    let mut writer = BundleWriter::create(&tmp)?;
    // 用户配置在 header 内以可选 `config` 字段携带：旧版本读取器会忽略
    // header 未知字段，不会像未知 record 那样整体拒绝备份（双向兼容）。
    let collected = match sources.data_dir {
        Some(dir) => crate::user_preferences::collect_export_config(dir),
        None => crate::user_preferences::CollectedConfig::default(),
    };
    let config_included = collected.config.is_some();
    let config_value = match collected.config.as_ref() {
        Some(config) => Some(serde_json::to_value(config)?),
        None => None,
    };
    let config_warnings = collected.warnings;
    // 信封在进入读事务前创建：Argon2id 派生不必占着数据库读锁。
    let sealed_clipboard = match clipboard_passphrase {
        Some(pass) => Some(backup_crypto::create(Some(pass), with_recovery)?),
        None => None,
    };
    let result = db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            let totals = table_counts(&tx)?;
            let event_limit = if kind.is_full() { -1 } else { QUICK_EVENT_LIMIT };
            let notif_limit = if kind.is_full() {
                -1
            } else {
                QUICK_NOTIFICATION_LIMIT
            };
            let nav_limit = if kind.is_full() {
                -1
            } else {
                QUICK_NAV_LOG_LIMIT
            };
            let mut partial_reasons: Vec<String> = Vec::new();
            let mut truncated_tables: Vec<&'static str> = Vec::new();
            let partial = kind == BackupKind::Quick;
            if partial {
                partial_reasons.push(
                    "快速备份：事件/通知/导航流水与剪贴板历史按上限截断（running/waiting 事件全量保留），且不包含事件归档；文件暂存架条目与托管副本全量包含".into(),
                );
                for (table, limit) in [
                    ("agent_events", QUICK_EVENT_LIMIT),
                    ("notification_history", QUICK_NOTIFICATION_LIMIT),
                    ("navigation_log", QUICK_NAV_LOG_LIMIT),
                    ("clipboard_items", QUICK_CLIPBOARD_ITEM_LIMIT),
                    ("clipboard_paste_jobs", QUICK_CLIPBOARD_PASTE_LIMIT),
                    ("clipboard_paste_items", QUICK_CLIPBOARD_PASTE_LIMIT),
                ] {
                    let total = *totals.get(table).unwrap_or(&0);
                    if total > limit {
                        truncated_tables.push(table);
                        partial_reasons.push(format!(
                            "{} 共 {} 条，仅导出最近 {} 条",
                            table, total, limit
                        ));
                    }
                }
            }
            let exported_at = chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
            let mut header = serde_json::json!({
                "record": "header",
                "app": "task-dock",
                "format": BUNDLE_FORMAT,
                "bundle_version": BUNDLE_VERSION,
                "manifest_version": MANIFEST_VERSION,
                "extended_modules": true,
                "export_version": data::EXPORT_VERSION,
                "backup_kind": kind.as_str(),
                "partial": partial,
                "partial_reasons": partial_reasons,
                "exported_at": exported_at,
                "totals": totals,
                "truncated_tables": truncated_tables,
                "registry": BACKUP_TABLES,
                "excluded_settings": EXCLUDED_SETTINGS,
                "device_specific_settings": DEVICE_SPECIFIC_SETTINGS,
                // 列表/检查界面据此提示「此备份是否含用户配置」；
                // config 本体是可选字段，缺失即旧备份语义。
                "config_included": config_included,
                // true 表示剪贴板段已加密：恢复必须提供备份口令。
                "clipboard_sealed": sealed_clipboard.is_some(),
                // true 表示信封同时带恢复密钥槽位（口令丢失时可用密钥恢复）。
                "clipboard_recovery_slot": sealed_clipboard
                    .as_ref()
                    .map(|created| created.envelope.has_recovery())
                    .unwrap_or(false),
                // true 表示剪贴板图片资产也已按 BEK 加密（恢复时自动解密）。
                "clipboard_assets_sealed": sealed_clipboard.is_some(),
            });
            if let Some(config) = config_value.clone() {
                if let Some(obj) = header.as_object_mut() {
                    obj.insert("config".to_string(), config);
                }
            }
            writer.line(&header)?;

            write_small_sections(&mut writer, &tx)?;
            let events = write_events(&mut writer, &tx, event_limit)?;
            let notifications = write_notifications(&mut writer, &tx, notif_limit)?;
            let nav_logs = write_nav_logs(&mut writer, &tx, nav_limit)?;
            let settings = write_settings(&mut writer, &tx)?;

            let mut counts: BTreeMap<String, i64> = BTreeMap::new();
            for rule in BACKUP_TABLES {
                if rule.table == "application_settings" {
                    counts.insert(rule.table.to_string(), settings as i64);
                } else if is_extended_table(rule.table) {
                    // 扩展表稍后统一写入
                } else {
                    counts.insert(rule.table.to_string(), count(&tx, rule.table)?);
                }
            }
            counts.insert("agent_events".into(), events as i64);
            counts.insert("notification_history".into(), notifications as i64);
            counts.insert("navigation_log".into(), nav_logs as i64);

            let mut sealed_tables: Vec<SealedClipboardTable> = Vec::new();
            for table in EXTENDED_TABLES {
                // 加密剪贴板段开启时，剪贴板类表合并进单条密封记录，不再逐表写 section。
                let is_clipboard_class = table_rule(table)
                    .map(|rule| rule.class == "clipboard")
                    .unwrap_or(false);
                if sealed_clipboard.is_some() && is_clipboard_class {
                    let rows = if is_local_transient_table(table) {
                        Vec::new()
                    } else {
                        collect_table_rows(&tx, table, kind)?
                    };
                    counts.insert((*table).to_string(), rows.len() as i64);
                    sealed_tables.push(SealedClipboardTable {
                        table: (*table).to_string(),
                        rows,
                    });
                    continue;
                }
                if is_local_transient_table(table) {
                    // 即使为空也写 section 以保持新格式的「空表/缺表」区分，但不写任何本机路径。
                    writer.line(&Section {
                        record: "section",
                        table,
                        rows: &[] as &[serde_json::Value],
                    })?;
                    counts.insert((*table).to_string(), 0);
                    continue;
                }
                let n = write_generic_table(&mut writer, &tx, table, kind)?;
                counts.insert((*table).to_string(), n as i64);
            }

            if let Some(created) = sealed_clipboard.as_ref() {
                // 密封包要能换机恢复：正文/HTML 在封入 BEK 前必须先解掉本机 CEK。
                // 解不开（密钥缺失）时直接失败，绝不把不可移植的密文写进备份。
                for entry in &mut sealed_tables {
                    if entry.table == "clipboard_items" {
                        for row in &mut entry.rows {
                            plaintext_item_fields(row)?;
                        }
                    }
                }
                // 明文行只在内存里聚合，落盘前整体 AEAD 加密；AAD 绑定备份 ID 与段名。
                let payload = serde_json::to_vec(&SealedClipboardPayload {
                    tables: sealed_tables,
                })?;
                let aad = backup_crypto::section_aad(
                    &created.envelope.backup_id,
                    backup_crypto::SECTION_CLIPBOARD,
                );
                let sealed_payload = backup_crypto::seal_section(&created.bek, &aad, &payload)?;
                writer.line(&ClipboardSealedRecord {
                    record: CLIPBOARD_SEALED_RECORD,
                    envelope: &created.envelope,
                    payload: &sealed_payload,
                })?;
            }

            // 图片资产：完整备份必须包含所有被引用的原图/缩略图；
            // 快速备份只打包被导出条目引用的资产，绝不恢复出无文件的剪贴板行。
            let mut assets = 0usize;
            let mut asset_bytes = 0u64;
            let mut asset_rows: Vec<(String, String, String)> = Vec::new();
            {
                let sql = if kind.is_full() {
                    "SELECT item_id, role, path FROM clipboard_assets ORDER BY path".to_string()
                } else {
                    format!(
                        "SELECT item_id, role, path FROM clipboard_assets WHERE item_id IN ({}) ORDER BY path",
                        quick_item_sql()
                    )
                };
                let mut stmt = tx.prepare(&sql)?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?;
                for row in rows {
                    asset_rows.push(row?);
                }
            }
            if let Some(root) = sources.clipboard_dir {
                for (item_id, role, rel) in &asset_rows {
                    // 剪贴板段加密时，图片字节也必须在 BEK 下，且必须是可移植明文：
                    // 本机 CEK 容器先解出 PNG，再按 BEK 分块密封。
                    let written = match sealed_clipboard.as_ref() {
                        Some(created) => {
                            let abs = root.join(rel);
                            let stored = std::fs::read(&abs).map_err(|e| {
                                AppError::Validation(format!(
                                    "剪贴板资产缺失或不可读（{}）：{}",
                                    rel, e
                                ))
                            })?;
                            let aad = secure::item_asset_aad(item_id, role);
                            let plain = secure::decrypt_blob_if_encrypted(&aad, &stored)
                                .map_err(|e| {
                                    AppError::Validation(format!(
                                        "剪贴板资产 {} 无法解密为可移植备份: {}",
                                        rel, e
                                    ))
                                })?;
                            write_asset_sealed(
                                &mut writer,
                                rel,
                                &plain,
                                &created.bek,
                                &created.envelope.backup_id,
                            )
                        }
                        None => write_asset(&mut writer, root, rel),
                    };
                    match written {
                        Ok(size) => {
                            assets += 1;
                            asset_bytes += size;
                        }
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "剪贴板资产缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
            } else if !asset_rows.is_empty() {
                return Err(AppError::Validation(format!(
                    "备份缺少剪贴板资产目录，无法打包 {} 个图片文件",
                    asset_rows.len()
                )));
            }
            counts.insert("assets".into(), assets as i64);
            counts.insert("asset_bytes".into(), asset_bytes as i64);

            // 协作中心可视化资产（v85）：文档 JSON 只引用资产 ID，
            // 原图必须随备份打包，否则恢复后所有图片/标注/原型图片全部失效。
            // 完整与快速备份都要带：元数据行两种备份都全量导出，文件不能缺席。
            let mut collab_assets = 0usize;
            let mut collab_asset_bytes = 0u64;
            {
                let mut rows: Vec<(String, String)> = Vec::new();
                {
                    let mut stmt = tx.prepare(
                        "SELECT id, path FROM collab_visual_assets ORDER BY project_id, path",
                    )?;
                    let mapped = stmt.query_map([], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?;
                    for row in mapped {
                        rows.push(row?);
                    }
                }
                if !rows.is_empty() {
                    let root = sources
                        .data_dir
                        .map(|d| d.join("collab-assets"))
                        .ok_or_else(|| {
                            AppError::Validation(format!(
                                "备份缺少协作资产目录，无法打包 {} 个可视化图片",
                                rows.len()
                            ))
                        })?;
                    let canon_root = root.canonicalize().map_err(|_| {
                        AppError::Validation("协作资产目录不存在，无法打包图片".to_string())
                    })?;
                    let mut seen: BTreeSet<String> = BTreeSet::new();
                    for (id, path) in rows {
                        let canon = Path::new(&path).canonicalize().map_err(|_| {
                            AppError::Validation(format!(
                                "协作资产文件缺失或不可读（{id}）；完整备份不允许遗漏资产"
                            ))
                        })?;
                        let rel = canon.strip_prefix(&canon_root).map_err(|_| {
                            AppError::Validation(format!(
                                "协作资产路径超出受控目录（{id}），拒绝打包"
                            ))
                        })?;
                        let comps: Vec<String> = rel
                            .components()
                            .map(|c| c.as_os_str().to_string_lossy().to_string())
                            .collect();
                        if comps.len() != 2
                            || comps
                                .iter()
                                .any(|c| c.is_empty() || c == "." || c == "..")
                        {
                            return Err(AppError::Validation(format!(
                                "协作资产路径结构非法（{id}）"
                            )));
                        }
                        let record = format!("collab/{}/{}", comps[0], comps[1]);
                        if !seen.insert(record.clone()) {
                            continue;
                        }
                        let rel = format!("{}/{}", comps[0], comps[1]);
                        let size = write_asset_unchecked(
                            &mut writer, &canon_root, &rel, &record,
                        )?;
                        collab_assets += 1;
                        collab_asset_bytes += size;
                    }
                }
            }
            counts.insert("collab_assets".into(), collab_assets as i64);
            counts.insert("collab_asset_bytes".into(), collab_asset_bytes as i64);

            // 文件暂存架托管副本（v0.8）：元数据快速/完整备份都全量；
            // 托管文件与缩略图同样全量打包，绝不恢复出「有记录无文件」的失效托管条目。
            // 占用受 shelf_max_storage_mb 配额约束，不会无限膨胀。
            let mut shelf_count = 0usize;
            let mut shelf_bytes_total = 0u64;
            let mut shelf_managed_rels: Vec<String> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT managed_path FROM shelf_items \
                     WHERE storage_mode = 'managed' AND managed_path IS NOT NULL \
                     ORDER BY managed_path",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                for row in rows {
                    shelf_managed_rels.push(row?);
                }
            }
            let mut shelf_thumb_rels: Vec<String> = Vec::new();
            {
                let mut stmt =
                    tx.prepare("SELECT id FROM shelf_items WHERE kind = 'image' ORDER BY id")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                for row in rows {
                    shelf_thumb_rels.push(format!("thumbs/{}.png", row?));
                }
            }
            if let Some(root) = sources.shelf_dir {
                for rel in &shelf_managed_rels {
                    safe_shelf_rel(rel)?;
                    let record = format!("shelf/{rel}");
                    match write_asset_unchecked(&mut writer, root, rel, &record) {
                        Ok(size) => {
                            shelf_count += 1;
                            shelf_bytes_total += size;
                        }
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "暂存架托管文件缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
                // 缩略图是可再生装饰：存在才打包，缺失不阻断备份
                for rel in &shelf_thumb_rels {
                    if !root.join(rel).exists() {
                        continue;
                    }
                    safe_shelf_rel(rel)?;
                    let record = format!("shelf/{rel}");
                    let size = write_asset_unchecked(&mut writer, root, rel, &record)?;
                    shelf_count += 1;
                    shelf_bytes_total += size;
                }
            } else if !shelf_managed_rels.is_empty() {
                return Err(AppError::Validation(format!(
                    "备份缺少暂存架托管目录，无法打包 {} 个托管文件",
                    shelf_managed_rels.len()
                )));
            }
            counts.insert("shelf_assets".into(), shelf_count as i64);
            counts.insert("shelf_asset_bytes".into(), shelf_bytes_total as i64);

            // 用户语音资源不受 quick/full 区分影响；表行与所有去重后的托管音频必须一起备份。
            let mut voice_assets: Vec<(String, String, u64, String)> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT sha256, media_type, size_bytes, id FROM voice_assets ORDER BY sha256",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?.max(0) as u64,
                        r.get::<_, String>(3)?,
                    ))
                })?;
                for row in rows {
                    voice_assets.push(row?);
                }
            }
            let mut voice_bytes = 0u64;
            if !voice_assets.is_empty() {
                let root = voice_pack_dir.as_deref().ok_or_else(|| {
                    AppError::Validation(format!(
                        "备份缺少语音资源目录，无法打包 {} 个音频文件",
                        voice_assets.len()
                    ))
                })?;
                for (sha, media_type, size, _id) in &voice_assets {
                    let rel = crate::audio::voice_packs::voice_asset_rel(sha, media_type)?;
                    match write_voice_asset(&mut writer, root, &rel, *size, sha) {
                        Ok(actual) => voice_bytes += actual,
                        Err(e) => {
                            return Err(AppError::Validation(format!(
                                "语音资产缺失或不可读（{}）：{}",
                                rel, e
                            )));
                        }
                    }
                }
            }
            counts.insert("voice_assets".into(), voice_assets.len() as i64);
            counts.insert("voice_asset_bytes".into(), voice_bytes as i64);
            // 各命名空间分开计数：暂存架/语音/协作资产有自己的键，读取端按类别核对。
            counts.insert("assets".into(), assets as i64);
            counts.insert("asset_bytes".into(), asset_bytes as i64);

            let mut archives = 0usize;
            let mut archive_bytes = 0u64;
            if kind.is_full() {
                if let Some(dir) = sources.archive_dir {
                    for (name, path) in list_archive_files(dir)? {
                        archive_bytes += write_archive(&mut writer, &path, &name)?;
                        archives += 1;
                    }
                }
            }
            counts.insert("archives".into(), archives as i64);
            counts.insert("archive_bytes".into(), archive_bytes as i64);

            tx.commit()?;
            Ok((serde_json::to_value(&counts)?, partial))
    });
    let (counts, partial) = match result {
        Ok(v) => v,
        Err(e) => {
            writer.abort();
            return Err(e);
        }
    };
    let sha = sha_hex(writer.hasher.clone());
    let footer = serde_json::json!({
        "record": "integrity",
        "counts": counts,
    });
    let finished = writer.finish(&footer, &sha);
    let (bytes, sha256) = match finished {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    };
    if let Err(e) = commit_file(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // 恢复密钥只在本次响应里展示一次：这里只记录「已生成」时间戳，
    // 绝不持久化密钥文本。写入失败不影响备份本身的有效性（只影响状态展示）。
    let recovery_code = sealed_clipboard.and_then(|created| created.recovery_code);
    if recovery_code.is_some() {
        if let Err(e) = crate::clipboard::secure::mark_recovery_issued(db) {
            tracing::warn!("记录恢复材料生成状态失败（不影响备份结果）: {e}");
        }
    }
    Ok((
        BackupWriteResult {
            path: target.to_path_buf(),
            kind: kind.as_str(),
            partial,
            bytes,
            sha256,
            counts,
            config_included,
            warnings: config_warnings,
        },
        recovery_code,
    ))
}

// ── 读取 / 校验 ────────────────────────────────────────────

fn unsafe_archive_name(name: &str) -> bool {
    name.is_empty()
        || !name.ends_with(".jsonl")
        || name.contains(['/', '\\'])
        || name == "."
        || name == ".."
}

struct ArchiveSink {
    name: String,
    path: PathBuf,
    expected_size: u64,
    expected_sha: String,
    /// 只校验不落盘时为 None（回滚数据库不需要再复制一份归档）。
    file: Option<BufWriter<File>>,
    hasher: Sha256,
    next_chunk: u32,
    written: u64,
}

impl ArchiveSink {
    fn finish(mut self, staged: &mut Vec<StagedArchive>) -> AppResult<()> {
        if let Some(file) = self.file.as_mut() {
            file.flush()?;
            file.get_ref().sync_all()?;
        }
        let sha = sha_hex(self.hasher);
        if self.written != self.expected_size {
            return Err(AppError::Validation(format!(
                "归档 {} 大小不符：期望 {}，实际 {}",
                self.name, self.expected_size, self.written
            )));
        }
        if sha != self.expected_sha {
            return Err(AppError::Validation(format!(
                "归档 {} 校验失败（SHA-256 不一致）",
                self.name
            )));
        }
        staged.push(StagedArchive {
            name: self.name,
            path: self.path,
            size: self.written,
            sha256: sha,
        });
        Ok(())
    }
}

struct AssetSink {
    rel: String,
    path: PathBuf,
    expected_size: u64,
    expected_sha: String,
    file: Option<BufWriter<File>>,
    hasher: Sha256,
    next_chunk: u32,
    written: u64,
}

impl AssetSink {
    fn finish(mut self, staged: &mut Vec<StagedAsset>) -> AppResult<()> {
        if let Some(file) = self.file.as_mut() {
            file.flush()?;
            file.get_ref().sync_all()?;
        }
        let sha = sha_hex(self.hasher);
        if self.written != self.expected_size {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 大小不符：期望 {}，实际 {}",
                self.rel, self.expected_size, self.written
            )));
        }
        if sha != self.expected_sha {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 校验失败（SHA-256 不一致）",
                self.rel
            )));
        }
        staged.push(StagedAsset {
            rel: self.rel,
            path: self.path,
            size: self.written,
            sha256: sha,
        });
        Ok(())
    }
}

/// 明文与密封资产记录共用的分块写入：统一做顺序、大小与 SHA-256 校验，
/// 避免两条读取分支出现不同口径。
#[allow(clippy::too_many_arguments)]
fn ingest_asset_chunk(
    asset_sinks: &mut HashMap<String, AssetSink>,
    staged_assets: &mut Vec<StagedAsset>,
    staging_dir: &Path,
    materialize: bool,
    rel: &str,
    size: u64,
    sha: &str,
    chunk: u32,
    bytes: &[u8],
) -> AppResult<()> {
    let sink = match asset_sinks.get_mut(rel) {
        Some(s) if chunk == s.next_chunk => s,
        Some(_) => {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 分块顺序错误",
                rel
            )))
        }
        None => {
            if chunk != 0 || staged_assets.iter().any(|a| a.rel == rel) {
                return Err(AppError::Validation(format!(
                    "剪贴板资产 {} 缺少首块或路径重复",
                    rel
                )));
            }
            let (dest, file) = if materialize {
                let dest = staging_dir.join("assets").join(rel);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let f = File::create(&dest)?;
                (dest, Some(BufWriter::new(f)))
            } else {
                (PathBuf::new(), None)
            };
            asset_sinks.insert(
                rel.to_string(),
                AssetSink {
                    rel: rel.to_string(),
                    path: dest,
                    expected_size: size,
                    expected_sha: sha.to_string(),
                    file,
                    hasher: Sha256::new(),
                    next_chunk: 0,
                    written: 0,
                },
            );
            asset_sinks.get_mut(rel).expect("刚插入")
        }
    };
    if let Some(file) = sink.file.as_mut() {
        file.write_all(bytes)?;
    }
    sink.hasher.update(bytes);
    sink.written += bytes.len() as u64;
    sink.next_chunk += 1;
    if sink.written > sink.expected_size {
        return Err(AppError::Validation(format!(
            "剪贴板资产 {} 写入超过声明大小",
            sink.rel
        )));
    }
    if sink.written == sink.expected_size {
        let sink = asset_sinks.remove(rel).expect("存在");
        sink.finish(staged_assets)?;
    }
    Ok(())
}

/// 读取并校验备份；归档与剪贴板资产写入 `staging_dir`（只有对应记录时才创建），
/// 业务表行按表写入 `staging_dir/rows/`（JSONL），内存中只保留元信息与设置。
pub fn read_bundle(path: &Path, staging_dir: &Path) -> AppResult<ReadBackup> {
    read_bundle_impl(path, staging_dir, &staging_dir.join("rows"), true, None, None)
}

/// 带备份口令读取：备份含加密剪贴板段时必须使用；未加密的旧备份传 `None` 即可。
pub fn read_bundle_with_secret(
    path: &Path,
    staging_dir: &Path,
    secret: Option<&str>,
) -> AppResult<ReadBackup> {
    read_bundle_impl(
        path,
        staging_dir,
        &staging_dir.join("rows"),
        true,
        secret,
        None,
    )
}

/// 口令或恢复密钥二选一读取：`recovery` 为创建备份时展示的一次性恢复密钥文本。
pub fn read_bundle_with_secrets(
    path: &Path,
    staging_dir: &Path,
    secret: Option<&str>,
    recovery: Option<&str>,
) -> AppResult<ReadBackup> {
    read_bundle_impl(
        path,
        staging_dir,
        &staging_dir.join("rows"),
        true,
        secret,
        recovery,
    )
}

/// 只校验与解析，不把归档/资产落盘（回滚数据库时使用，避免磁盘被二次复制打满）；
/// 表行仍落到 `rows_dir`（由调用方指定并在会话清理时删除）。
pub(crate) fn read_bundle_data_only(path: &Path, rows_dir: &Path) -> AppResult<ReadBackup> {
    read_bundle_impl(path, Path::new(""), rows_dir, false, None, None)
}

/// 按行读取但先检查长度上限：超长行在分配前就被拒绝，避免恶意/损坏备份撑爆内存。
/// `buf` 由调用方复用，避免逐行重新分配；返回 true 表示读到了完整一行。
fn read_line_limited(
    reader: &mut impl BufRead,
    max: usize,
    line_no: usize,
    buf: &mut Vec<u8>,
) -> AppResult<bool> {
    buf.clear();
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            if buf.is_empty() {
                return Ok(false);
            }
            break;
        }
        let take = match chunk.iter().position(|&b| b == b'\n') {
            Some(i) => i + 1,
            None => chunk.len(),
        };
        if buf.len() + take > max {
            return Err(AppError::Validation(format!(
                "备份第 {} 行超过 {} 字节上限",
                line_no, max
            )));
        }
        buf.extend_from_slice(&chunk[..take]);
        reader.consume(take);
        if buf.last() == Some(&b'\n') {
            break;
        }
    }
    if std::str::from_utf8(buf).is_err() {
        return Err(AppError::Validation(format!(
            "备份第 {} 行不是合法 UTF-8",
            line_no
        )));
    }
    Ok(true)
}

/// 暂存行缓冲区的 UTF-8 解码（`read_line_limited` 已校验过合法性）。
fn line_str(buf: &[u8], line_no: usize) -> AppResult<&str> {
    std::str::from_utf8(buf)
        .map_err(|_| AppError::Validation(format!("备份第 {} 行不是合法 UTF-8", line_no)))
}

/// 顺序遍历某张表落到暂存目录的 JSONL 行（文件不存在视为空表）。
pub(crate) fn for_each_spilled_row(
    rows_dir: &Path,
    table: &str,
    mut f: impl FnMut(usize, serde_json::Value) -> AppResult<()>,
) -> AppResult<()> {
    let path = rows_dir.join(format!("{}.jsonl", table));
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    let mut line_no = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    while read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut buf)? {
        line_no += 1;
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let row: serde_json::Value =
            serde_json::from_str(line_str(&buf, line_no)?).map_err(|e| {
                AppError::Validation(format!(
                    "{} 表暂存第 {} 行不是合法 JSON: {}",
                    table, line_no, e
                ))
            })?;
        f(line_no - 1, row)?;
    }
    Ok(())
}

/// 顺序遍历某张表的 JSONL 行，直接反序列化为目标类型。
///
/// 与 `for_each_spilled_row` 的差别只在于中间表示：这里不构造
/// `serde_json::Value` 树，十万级行可少一次全量分配与一次字段遍历。
pub(crate) fn for_each_spilled_row_typed<T: serde::de::DeserializeOwned>(
    rows_dir: &Path,
    table: &str,
    mut f: impl FnMut(usize, T) -> AppResult<()>,
) -> AppResult<()> {
    let path = rows_dir.join(format!("{}.jsonl", table));
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    let mut line_no = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    while read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut buf)? {
        line_no += 1;
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let row: T = serde_json::from_str(line_str(&buf, line_no)?).map_err(|e| {
            AppError::Validation(format!(
                "{}[{}] 字段缺失或类型不合法: {}",
                table,
                line_no - 1,
                e
            ))
        })?;
        f(line_no - 1, row)?;
    }
    Ok(())
}

/// section 行的快速解析：行内容保留原始 JSON 文本（不构造中间 Value 树）。
///
/// 十万级行的 section 每行 500 条，逐行构造 Value 再重写是分块备份的主要开销；
/// 这里借 `RawValue` 直接借用原始文本，落盘时原样写出。
#[derive(serde::Deserialize)]
struct RawSectionLine<'a> {
    #[serde(borrow)]
    table: &'a str,
    #[serde(borrow)]
    rows: Vec<&'a serde_json::value::RawValue>,
}

/// 解析 section 行的快速路径；形状不标准时返回 None，由调用方回退到通用解析。
fn parse_raw_section(line: &str) -> Option<RawSectionLine<'_>> {
    serde_json::from_str::<RawSectionLine>(line).ok()
}

/// 按原始文本判定记录类型。
///
/// 分块备份由本模块写出，`record` 永远是第一个字段且不含转义；
/// 判定不出来（外来文件、字段顺序不同）时返回 None，由调用方回退到通用解析。
fn peek_record(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("{\"record\":\"")?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn read_bundle_impl(
    path: &Path,
    staging_dir: &Path,
    rows_dir: &Path,
    materialize: bool,
    secret: Option<&str>,
    recovery: Option<&str>,
) -> AppResult<ReadBackup> {
    // 重试用同一行目录时必须先清空：残留的旧表文件会被误读成这次备份的行。
    if rows_dir.exists() {
        std::fs::remove_dir_all(rows_dir)?;
    }
    let file = File::open(path)?;
    let mut reader = BufReader::with_capacity(1024 * 1024, file);
    let mut hasher = Sha256::new();
    let mut header: Option<serde_json::Value> = None;
    let mut section_counts: HashMap<String, usize> = HashMap::new();
    let mut section_writers: HashMap<String, BufWriter<File>> = HashMap::new();
    let mut settings = serde_json::Map::new();
    let mut sinks: HashMap<String, ArchiveSink> = HashMap::new();
    let mut staged: Vec<StagedArchive> = Vec::new();
    let mut asset_sinks: HashMap<String, AssetSink> = HashMap::new();
    let mut staged_assets: Vec<StagedAsset> = Vec::new();
    let mut integrity: Option<serde_json::Value> = None;
    let mut sealed_seen = false;
    // 密封备份的 BEK 与 backup_id：`clipboard_sealed` 必须先于 `asset_sealed` 出现，
    // 后续资产分块复用同一把密钥，避免每个文件重复走 Argon2 解封。
    let mut sealed_bek: Option<Zeroizing<[u8; 32]>> = None;
    let mut sealed_backup_id: Option<String> = None;
    let mut line_no = 0usize;
    let mut line_buf: Vec<u8> = Vec::new();

    loop {
        if !read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut line_buf)? {
            break;
        }
        line_no += 1;
        if line_buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let line = line_str(&line_buf, line_no)?;
        if integrity.is_some() {
            return Err(AppError::Validation(
                "备份完整性校验行之后存在多余数据（文件可能被追加）".into(),
            ));
        }
        // 快路径：section 行的行内容按原始 JSON 文本捕获，
        // 省掉「整行 Value 树 + 每行重写」的一次全量分配与转义。
        // 记录类型按原始文本判定；判定不了或形状不标准时回退到通用解析。
        if peek_record(line) == Some("section") {
            if let Some(parsed) = parse_raw_section(line) {
                if parsed.table != "settings" {
                    if header.is_none() {
                        return Err(AppError::Validation("备份缺少头记录".into()));
                    }
                    if table_rule(parsed.table).is_none() {
                        return Err(AppError::Validation(format!(
                            "备份包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                            parsed.table
                        )));
                    }
                    hasher.update(line.as_bytes());
                    std::fs::create_dir_all(rows_dir)?;
                    if !section_writers.contains_key(parsed.table) {
                        // 空 section 也创建文件：完整扩展模块必须能区分「空表」与「缺表」
                        let file = File::create(rows_dir.join(format!("{}.jsonl", parsed.table)))?;
                        section_writers.insert(
                            parsed.table.to_string(),
                            BufWriter::with_capacity(1024 * 1024, file),
                        );
                    }
                    let sink = section_writers.get_mut(parsed.table).expect("刚插入");
                    for row in &parsed.rows {
                        sink.write_all(row.get().as_bytes())?;
                        sink.write_all(b"\n")?;
                    }
                    *section_counts.entry(parsed.table.to_string()).or_insert(0) +=
                        parsed.rows.len();
                    continue;
                }
            }
        }
        let value: serde_json::Value = serde_json::from_str(line.trim_end()).map_err(|e| {
            AppError::Validation(format!("备份第 {} 行不是合法 JSON: {}", line_no, e))
        })?;
        let record = value
            .get("record")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation(format!("备份第 {} 行缺少 record", line_no)))?
            .to_string();
        if record == "integrity" {
            let expect = value
                .get("sha256")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AppError::Validation("完整性行缺少 sha256".into()))?;
            let got = sha_hex(hasher.clone());
            if !expect.eq_ignore_ascii_case(&got) {
                return Err(AppError::Validation(
                    "备份完整性校验失败：内容哈希不一致（文件损坏或被修改）".into(),
                ));
            }
            integrity = Some(value);
            continue;
        }
        hasher.update(line.as_bytes());
        match record.as_str() {
            "header" => {
                if header.is_some() || line_no != 1 {
                    return Err(AppError::Validation("备份头必须且只能出现在第一行".into()));
                }
                if value.get("app").and_then(|v| v.as_str()) != Some("task-dock")
                    || value.get("format").and_then(|v| v.as_str()) != Some(BUNDLE_FORMAT)
                {
                    return Err(AppError::Validation("不是 Task Dock 分块备份文件".into()));
                }
                let bv = value
                    .get("bundle_version")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                if bv != BUNDLE_VERSION {
                    return Err(AppError::Validation(format!(
                        "不支持的备份容器版本: {}",
                        bv
                    )));
                }
                let ev = value
                    .get("export_version")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                if !(1..=data::EXPORT_VERSION).contains(&ev) {
                    return Err(AppError::Validation(format!("不支持的数据版本: {}", ev)));
                }
                header = Some(value);
            }
            "section" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let table = value
                    .get("table")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::Validation("section 缺少 table".into()))?;
                if table == "settings" {
                    if let Some(obj) = value.get("value").and_then(|v| v.as_object()) {
                        settings = obj.clone();
                    }
                    continue;
                }
                if table_rule(table).is_none() {
                    return Err(AppError::Validation(format!(
                        "备份包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                        table
                    )));
                }
                let rows = value
                    .get("rows")
                    .and_then(|v| v.as_array())
                    .ok_or_else(|| AppError::Validation(format!("{} section 缺少 rows", table)))?;
                std::fs::create_dir_all(rows_dir)?;
                if !section_writers.contains_key(table) {
                    // 空 section 也创建文件：完整扩展模块必须能区分「空表」与「缺表」
                    let file = File::create(rows_dir.join(format!("{}.jsonl", table)))?;
                    section_writers.insert(
                        table.to_string(),
                        BufWriter::with_capacity(1024 * 1024, file),
                    );
                }
                let sink = section_writers.get_mut(table).expect("刚插入");
                for row in rows {
                    serde_json::to_writer(&mut *sink, row).map_err(|e| {
                        AppError::Validation(format!(
                            "备份第 {} 行 {} 表数据无法写入暂存: {}",
                            line_no, table, e
                        ))
                    })?;
                    sink.write_all(b"\n")?;
                }
                *section_counts.entry(table.to_string()).or_insert(0) += rows.len();
            }
            "archive" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let name = value
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if unsafe_archive_name(name) {
                    return Err(AppError::Validation(format!("非法归档文件名: {}", name)));
                }
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let content = value.get("data").and_then(|v| v.as_str()).unwrap_or("");
                let sink = match sinks.get_mut(name) {
                    Some(s) if chunk == s.next_chunk => s,
                    Some(_) => {
                        return Err(AppError::Validation(format!("归档 {} 分块顺序错误", name)))
                    }
                    None => {
                        if chunk != 0 {
                            return Err(AppError::Validation(format!("归档 {} 缺少首块", name)));
                        }
                        if staged.iter().any(|a| a.name == name) {
                            return Err(AppError::Validation(format!(
                                "归档 {} 重复出现（文件名冲突）",
                                name
                            )));
                        }
                        let (dest, file) = if materialize {
                            std::fs::create_dir_all(staging_dir)?;
                            let dest = staging_dir.join(name);
                            let f = File::create(&dest)?;
                            (dest, Some(BufWriter::new(f)))
                        } else {
                            (PathBuf::new(), None)
                        };
                        sinks.insert(
                            name.to_string(),
                            ArchiveSink {
                                name: name.to_string(),
                                path: dest,
                                expected_size: size,
                                expected_sha: sha.to_string(),
                                file,
                                hasher: Sha256::new(),
                                next_chunk: 0,
                                written: 0,
                            },
                        );
                        sinks.get_mut(name).expect("刚插入")
                    }
                };
                if let Some(file) = sink.file.as_mut() {
                    file.write_all(content.as_bytes())?;
                }
                sink.hasher.update(content.as_bytes());
                sink.written += content.len() as u64;
                sink.next_chunk += 1;
                if sink.written > sink.expected_size {
                    return Err(AppError::Validation(format!(
                        "归档 {} 写入超过声明大小",
                        sink.name
                    )));
                }
                if sink.written == sink.expected_size {
                    let sink = sinks.remove(name).expect("存在");
                    sink.finish(&mut staged)?;
                }
            }
            "asset" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let rel = value
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                safe_asset_rel(rel)?;
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 缺少有效 SHA-256",
                        rel
                    )));
                }
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let content = value.get("data").and_then(|v| v.as_str()).unwrap_or("");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(content)
                    .map_err(|_| {
                        AppError::Validation(format!("剪贴板资产 {} 的 Base64 数据非法", rel))
                    })?;
                ingest_asset_chunk(
                    &mut asset_sinks,
                    &mut staged_assets,
                    staging_dir,
                    materialize,
                    rel,
                    size,
                    sha,
                    chunk,
                    &bytes,
                )?;
            }
            "asset_sealed" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let bek = sealed_bek.as_ref().ok_or_else(|| {
                    AppError::Validation("备份含加密剪贴板资产，但缺少剪贴板加密记录".into())
                })?;
                let backup_id = sealed_backup_id.as_deref().ok_or_else(|| {
                    AppError::Validation("备份缺少剪贴板加密记录，无法绑定资产密钥".into())
                })?;
                let rel = value
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                safe_asset_rel(rel)?;
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 缺少有效 SHA-256",
                        rel
                    )));
                }
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let sealed: backup_crypto::SealedSection =
                    serde_json::from_value(value.get("sealed").cloned().unwrap_or_default())
                        .map_err(|e| {
                            AppError::Validation(format!(
                                "剪贴板资产 {} 的加密分块损坏: {}",
                                rel, e
                            ))
                        })?;
                let aad = sealed_asset_aad(backup_id, rel, chunk);
                let plain = backup_crypto::open_section(&**bek, &aad, &sealed)?;
                ingest_asset_chunk(
                    &mut asset_sinks,
                    &mut staged_assets,
                    staging_dir,
                    materialize,
                    rel,
                    size,
                    sha,
                    chunk,
                    &plain,
                )?;
            }
            "clipboard_sealed" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                if sealed_seen {
                    return Err(AppError::Validation(
                        "备份含多条剪贴板加密记录（拒绝重复覆盖）".into(),
                    ));
                }
                sealed_seen = true;
                let sealed_in: ClipboardSealedIn = serde_json::from_value(value).map_err(|e| {
                    AppError::Validation(format!("剪贴板加密记录损坏: {}", e))
                })?;
                sealed_in.envelope.validate()?;
                let bek = match (secret, recovery) {
                    (Some(password), _) => {
                        backup_crypto::unwrap_with_password(&sealed_in.envelope, password)?
                    }
                    (None, Some(code)) => {
                        backup_crypto::unwrap_with_recovery(&sealed_in.envelope, code)?
                    }
                    (None, None) => {
                        return Err(AppError::PermissionRequired(
                            "该备份的剪贴板段已加密，需要输入备份口令或恢复密钥后才能恢复".into(),
                        ))
                    }
                };
                let aad = backup_crypto::section_aad(
                    &sealed_in.envelope.backup_id,
                    backup_crypto::SECTION_CLIPBOARD,
                );
                let plain = backup_crypto::open_section(&bek, &aad, &sealed_in.payload)?;
                let payload: SealedClipboardPayload =
                    serde_json::from_slice(&plain).map_err(|e| {
                        AppError::Validation(format!("剪贴板加密段解析失败: {}", e))
                    })?;
                sealed_backup_id = Some(sealed_in.envelope.backup_id.clone());
                sealed_bek = Some(bek);
                std::fs::create_dir_all(rows_dir)?;
                for entry in payload.tables {
                    let rule = table_rule(&entry.table).ok_or_else(|| {
                        AppError::Validation(format!(
                            "剪贴板加密段包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                            entry.table
                        ))
                    })?;
                    if rule.class != "clipboard" {
                        return Err(AppError::Validation(format!(
                            "剪贴板加密段包含非剪贴板数据表 {}",
                            entry.table
                        )));
                    }
                    if section_writers.contains_key(&entry.table) {
                        return Err(AppError::Validation(format!(
                            "数据表 {} 在备份中出现多次",
                            entry.table
                        )));
                    }
                    let file = File::create(rows_dir.join(format!("{}.jsonl", entry.table)))?;
                    let mut sink = BufWriter::with_capacity(1024 * 1024, file);
                    for row in &entry.rows {
                        serde_json::to_writer(&mut sink, row).map_err(|e| {
                            AppError::Validation(format!(
                                "剪贴板加密段 {} 表数据无法写入暂存: {}",
                                entry.table, e
                            ))
                        })?;
                        sink.write_all(b"\n")?;
                    }
                    let count = entry.rows.len();
                    section_counts.insert(entry.table.clone(), count);
                    section_writers.insert(entry.table, sink);
                }
            }
            other => return Err(AppError::Validation(format!("未知备份记录类型: {}", other))),
        }
    }

    for (table, writer) in section_writers.iter_mut() {
        writer
            .flush()
            .map_err(|e| AppError::Validation(format!("{} 表数据写入暂存失败: {}", table, e)))?;
    }
    section_writers.clear();

    let header = header.ok_or_else(|| AppError::Validation("备份文件为空".into()))?;
    let integrity = integrity
        .ok_or_else(|| AppError::Validation("备份文件不完整（缺少完整性校验行）".into()))?;
    if !sinks.is_empty() {
        return Err(AppError::Validation(format!(
            "备份不完整：{} 个归档分块缺失",
            sinks.len()
        )));
    }
    if !asset_sinks.is_empty() {
        return Err(AppError::Validation(format!(
            "备份不完整：{} 个剪贴板资产分块缺失",
            asset_sinks.len()
        )));
    }
    let manifest_version = header
        .get("manifest_version")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    if manifest_version > MANIFEST_VERSION {
        return Err(AppError::Validation(format!(
            "备份清单版本 {} 高于当前支持的 {}，请升级应用后再恢复",
            manifest_version, MANIFEST_VERSION
        )));
    }
    let extended = header
        .get("extended_modules")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    // 可选用户配置：旧备份没有该字段 → None（本机配置保持不变）。
    // 单字段损坏只跳过该部分并产生 warning，绝不因此拒绝整个备份。
    let (config, config_warnings) = match header.get("config") {
        None | Some(serde_json::Value::Null) => (None, Vec::new()),
        Some(value) => crate::user_preferences::parse_bundle_config(value),
    };
    // 行数与完整性行一致，防止“合法哈希 + 截断 section”的自洽文件
    let counts = integrity
        .get("counts")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    for rule in BACKUP_TABLES {
        let table = rule.table;
        if table == "application_settings" {
            if let Some(expect) = counts.get(table).and_then(|v| v.as_i64()) {
                if expect != settings.len() as i64 {
                    return Err(AppError::Validation(format!(
                        "设置项数与完整性记录不一致：期望 {}，实际 {}",
                        expect,
                        settings.len()
                    )));
                }
            }
            continue;
        }
        if rule.extended && !extended {
            continue;
        }
        if rule.extended && !section_counts.contains_key(table) && counts.get(table).is_some() {
            return Err(AppError::Validation(format!(
                "备份缺少扩展数据表 {}（新格式备份必须完整声明）",
                table
            )));
        }
        let actual = section_counts.get(table).copied().unwrap_or(0) as i64;
        let expect = counts.get(table).and_then(|v| v.as_i64()).unwrap_or(-1);
        if expect >= 0 && expect != actual {
            return Err(AppError::Validation(format!(
                "{} 行数与完整性记录不一致：期望 {}，实际 {}",
                table, expect, actual
            )));
        }
    }

    // 资产校验：每个数据库引用必须有同名文件且大小/哈希一致；也不接受未引用的多余文件。
    // 暂存架托管文件带 `shelf/` 命名空间前缀，与剪贴板资产分开校验。
    let mut clip_assets = Vec::new();
    let mut shelf_staged = Vec::new();
    let mut voice_staged = Vec::new();
    let mut collab_staged = Vec::new();
    for asset in &staged_assets {
        if asset.rel.starts_with("shelf/") {
            shelf_staged.push(asset);
        } else if asset.rel.starts_with("voice/") {
            voice_staged.push(asset);
        } else if asset.rel.starts_with("collab/") {
            collab_staged.push(asset);
        } else {
            clip_assets.push(asset);
        }
    }
    let mut asset_by_rel: HashMap<&str, &StagedAsset> = HashMap::new();
    for asset in &clip_assets {
        asset_by_rel.insert(asset.rel.as_str(), asset);
    }
    // 协作可视化资产：每行必须对应一个文件（大小/SHA-256 一致），也不接受多余文件。
    if !collab_staged.is_empty() {
        let mut by_rel: HashMap<String, &StagedAsset> = HashMap::new();
        for asset in &collab_staged {
            by_rel.insert(asset.rel.clone(), asset);
        }
        let mut seen: HashSet<String> = HashSet::new();
        for_each_spilled_row(rows_dir, "collab_visual_assets", |index, row| {
            let project = row
                .get("project_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "collab_visual_assets 第 {} 行缺少 project_id",
                        index + 1
                    ))
                })?;
            let path = row.get("path").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!(
                    "collab_visual_assets 第 {} 行缺少 path",
                    index + 1
                ))
            })?;
            let file = Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "collab_visual_assets 第 {} 行路径非法",
                        index + 1
                    ))
                })?;
            let rel = format!(
                "collab/{}/{}",
                crate::collab::util::sanitize_filename(project),
                file
            );
            let asset = by_rel.get(&rel).ok_or_else(|| {
                AppError::Validation(format!("备份缺少协作资产文件: {rel}"))
            })?;
            let expect_sha = row.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            if expect_sha != asset.sha256 {
                return Err(AppError::Validation(format!(
                    "协作资产 {rel} 的 SHA-256 与数据库记录不一致"
                )));
            }
            if let Some(expected) = row.get("size_bytes").and_then(|v| v.as_i64()) {
                if expected >= 0 && expected as u64 != asset.size {
                    return Err(AppError::Validation(format!(
                        "协作资产 {rel} 大小与数据库记录不一致：记录 {}，实际 {}",
                        expected, asset.size
                    )));
                }
            }
            seen.insert(rel);
            Ok(())
        })?;
        for asset in &collab_staged {
            if !seen.contains(&asset.rel) {
                return Err(AppError::Validation(format!(
                    "备份包含未被数据库引用的协作资产: {}",
                    asset.rel
                )));
            }
        }
    }
    let mut referenced: HashSet<String> = HashSet::new();
    if extended {
        for_each_spilled_row(rows_dir, "clipboard_assets", |index, row| {
            let raw = row.get("path").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!("clipboard_assets 第 {} 行缺少 path", index + 1))
            })?;
            safe_asset_rel(raw)?;
            let asset = asset_by_rel
                .get(raw)
                .ok_or_else(|| AppError::Validation(format!("备份缺少剪贴板资产文件: {}", raw)))?;
            if let Some(expected) = row.get("byte_size").and_then(|v| v.as_i64()) {
                if expected > 0 && expected as u64 != asset.size {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 大小与数据库记录不一致：记录 {}，实际 {}",
                        raw, expected, asset.size
                    )));
                }
            }
            referenced.insert(raw.to_string());
            Ok(())
        })?;
        for asset in &clip_assets {
            if !referenced.contains(&asset.rel) {
                return Err(AppError::Validation(format!(
                    "备份包含未被数据库引用的剪贴板资产: {}",
                    asset.rel
                )));
            }
        }
        // 暂存架托管文件：引用集合 = 全部 managed_path + 图片条目的确定性缩略图。
        let mut shelf_expected: HashMap<String, i64> = HashMap::new();
        for_each_spilled_row(rows_dir, "shelf_items", |index, row| {
            let id = row
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!("shelf_items 第 {} 行缺少 id", index + 1))
                })?
                .to_string();
            if let Some(mp) = row.get("managed_path").and_then(|v| v.as_str()) {
                if !mp.is_empty() {
                    safe_shelf_rel(mp)?;
                    let size = row.get("byte_size").and_then(|v| v.as_i64()).unwrap_or(0);
                    shelf_expected.insert(format!("shelf/{}", mp), size);
                }
            }
            let kind = row.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "image" {
                shelf_expected.insert(format!("shelf/thumbs/{}.png", id), 0);
            }
            Ok(())
        })?;
        for asset in &shelf_staged {
            let expected = *shelf_expected.get(asset.rel.as_str()).ok_or_else(|| {
                AppError::Validation(format!(
                    "备份包含未被数据库引用的暂存架托管文件: {}",
                    asset.rel
                ))
            })?;
            if expected > 0 && expected as u64 != asset.size {
                return Err(AppError::Validation(format!(
                    "暂存架托管文件 {} 大小与数据库记录不一致：记录 {}，实际 {}",
                    asset.rel, expected, asset.size
                )));
            }
        }
        let mut voice_expected: HashMap<String, (u64, String)> = HashMap::new();
        for_each_spilled_row(rows_dir, "voice_assets", |index, row| {
            let sha = row.get("sha256").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!("voice_assets 第 {} 行缺少 sha256", index + 1))
            })?;
            let media_type = row
                .get("media_type")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!("voice_assets 第 {} 行缺少 media_type", index + 1))
                })?;
            let rel = crate::audio::voice_packs::voice_asset_rel(sha, media_type)?;
            let size = row
                .get("size_bytes")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok()))
                })
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "voice_assets 第 {} 行 size_bytes 非法",
                        index + 1
                    ))
                })?;
            if voice_expected
                .insert(rel.clone(), (size, sha.to_string()))
                .is_some()
            {
                return Err(AppError::Validation(format!(
                    "voice_assets 存在重复文件摘要: {}",
                    rel
                )));
            }
            Ok(())
        })?;
        let mut seen_voice = HashSet::new();
        for asset in &voice_staged {
            let (expected_size, expected_sha) =
                voice_expected.get(&asset.rel).ok_or_else(|| {
                    AppError::Validation(format!("备份包含未被数据库登记的语音资产: {}", asset.rel))
                })?;
            let filename_sha = asset
                .rel
                .strip_prefix("voice/")
                .and_then(|name| name.rsplit_once('.').map(|(sha, _)| sha))
                .unwrap_or_default();
            if *expected_size != asset.size
                || expected_sha != filename_sha
                || asset.sha256 != expected_sha.as_str()
            {
                return Err(AppError::Validation(format!(
                    "语音资产 {} 与数据库摘要或大小不一致",
                    asset.rel
                )));
            }
            seen_voice.insert(asset.rel.as_str());
        }
        for rel in voice_expected.keys() {
            if !seen_voice.contains(rel.as_str()) {
                return Err(AppError::Validation(format!(
                    "备份缺少语音资产文件: {}",
                    rel
                )));
            }
        }
        // 计数只针对剪贴板资产：暂存架/语音/协作资产各有独立命名空间与独立计数键。
        // 旧版本写入端曾把三类资产合并进 `assets`/`asset_bytes`（读取端仍按分类核对），
        // 这里同时接受该历史口径，避免旧备份在升级后被判损坏。
        let advertised = counts.get("assets").and_then(|v| v.as_i64()).unwrap_or(-1);
        let all_asset_count = (clip_assets.len() + shelf_staged.len() + voice_staged.len()) as i64;
        if advertised >= 0 && advertised != clip_assets.len() as i64 && advertised != all_asset_count
        {
            return Err(AppError::Validation(format!(
                "资产数量与完整性记录不一致：期望 {}，实际 {}",
                advertised,
                clip_assets.len()
            )));
        }
        let advertised_bytes = counts
            .get("asset_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(u64::MAX);
        let actual_bytes: u64 = clip_assets.iter().map(|a| a.size).sum();
        let all_asset_bytes: u64 = staged_assets.iter().map(|a| a.size).sum();
        if advertised_bytes != u64::MAX
            && advertised_bytes != actual_bytes
            && advertised_bytes != all_asset_bytes
        {
            return Err(AppError::Validation(format!(
                "资产总字节与完整性记录不一致：期望 {}，实际 {}",
                advertised_bytes, actual_bytes
            )));
        }
        let advertised_collab = counts
            .get("collab_assets")
            .and_then(|v| v.as_i64())
            .unwrap_or(-1);
        if advertised_collab >= 0 && advertised_collab != collab_staged.len() as i64 {
            return Err(AppError::Validation(format!(
                "协作资产数量与完整性记录不一致：期望 {}，实际 {}",
                advertised_collab,
                collab_staged.len()
            )));
        }
        let advertised_collab_bytes = counts
            .get("collab_asset_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(u64::MAX);
        let actual_collab_bytes: u64 = collab_staged.iter().map(|a| a.size).sum();
        if advertised_collab_bytes != u64::MAX && advertised_collab_bytes != actual_collab_bytes {
            return Err(AppError::Validation(format!(
                "协作资产总字节与完整性记录不一致：期望 {}，实际 {}",
                advertised_collab_bytes, actual_collab_bytes
            )));
        }
    } else if !staged_assets.is_empty() {
        return Err(AppError::Validation(
            "旧格式备份不应包含剪贴板资产记录".into(),
        ));
    }

    // 内存中只保留元信息与设置；业务表行已按表落到 rows_dir。
    let data = serde_json::json!({
        "app": "task-dock",
        "version": header.get("export_version").and_then(|v| v.as_i64()).unwrap_or(0),
        "exported_at": header.get("exported_at").cloned().unwrap_or(serde_json::Value::Null),
        "backup_kind": header.get("backup_kind").cloned().unwrap_or(serde_json::Value::Null),
        "partial": header.get("partial").cloned().unwrap_or(serde_json::Value::Bool(true)),
        "manifest_version": manifest_version,
        "extended_modules": extended,
        "config_included": config.is_some(),
        // registry 头透传：导入侧以「导出时的表注册表」校验扩展模块完整性，
        // 旧备份（registry 无新表）不会因新版新增扩展表被误判为不完整。
        "registry": header.get("registry").cloned().unwrap_or(serde_json::Value::Null),
        "bundle_payload_sha256": integrity.get("sha256").cloned().unwrap_or(serde_json::Value::Null),
        "asset_manifest": serde_json::Value::Array(
            staged_assets
                .iter()
                .map(|a| {
                    serde_json::json!({
                        "path": a.rel,
                        "size": a.size,
                        "sha256": a.sha256,
                    })
                })
                .collect(),
        ),
        "settings": serde_json::Value::Object(settings),
    });
    Ok(ReadBackup {
        data,
        rows_dir: rows_dir.to_path_buf(),
        kind: header
            .get("backup_kind")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        partial: header
            .get("partial")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        counts,
        archives: staged,
        assets: staged_assets,
        extended,
        clipboard_sealed: header
            .get("clipboard_sealed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        manifest_version,
        config,
        warnings: config_warnings,
    })
}

/// 未密封的备份是否携带剪贴板行：需要提示用户这是一次性明文→本机密文迁移。
///
/// 只看头部的全库计数，不解析正文；计数为 0 或缺失时视为没有剪贴板数据，不做误导性提示。
fn clipboard_legacy_needs_migration(header: &serde_json::Value) -> bool {
    if header
        .get("clipboard_sealed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return false;
    }
    let Some(counts) = header.get("totals").and_then(|v| v.as_object()) else {
        return false;
    };
    BACKUP_TABLES
        .iter()
        .filter(|rule| rule.class == "clipboard")
        .any(|rule| {
            counts
                .get(rule.table)
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                > 0
        })
}

/// 读取首行元信息（备份列表展示用；不校验整个文件）。
pub fn bundle_meta(path: &Path) -> Option<serde_json::Value> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let value: serde_json::Value = serde_json::from_str(line.trim_end()).ok()?;
    if value.get("format").and_then(|v| v.as_str()) != Some(BUNDLE_FORMAT) {
        return None;
    }
    Some(serde_json::json!({
        "format": "bundle",
        "kind": value.get("backup_kind").cloned().unwrap_or(serde_json::Value::Null),
        "partial": value.get("partial").cloned().unwrap_or(serde_json::Value::Bool(true)),
        "partial_reasons": value.get("partial_reasons").cloned().unwrap_or(serde_json::Value::Null),
        "truncated_tables": value.get("truncated_tables").cloned().unwrap_or(serde_json::Value::Null),
        "counts": value.get("totals").cloned().unwrap_or(serde_json::Value::Null),
        "manifest_version": value.get("manifest_version").cloned().unwrap_or(serde_json::Value::Null),
        "extended_modules": value.get("extended_modules").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 可选用户配置（快捷键 / 语言 / 微件布局）；旧备份缺省即 false。
        "config_included": value.get("config_included").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 剪贴板段是否加密：true 时恢复必须输入备份口令。
        "clipboard_sealed": value.get("clipboard_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_recovery_slot": value.get("clipboard_recovery_slot").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_assets_sealed": value.get("clipboard_assets_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 未密封且确有剪贴板行：导入时需要一次性明文→本机密文迁移提示。
        "clipboard_migration_required": clipboard_legacy_needs_migration(&value),
        "exported_at": value.get("exported_at").cloned().unwrap_or(serde_json::Value::Null),
    }))
}

/// 流式计算文件大小与 SHA-256（恢复续跑时校验目标文件是否已是提交内容）。
pub(crate) fn sha256_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut size = 0u64;
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((size, sha_hex(hasher)))
}

pub fn is_bundle(path: &Path) -> AppResult<bool> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut first = String::new();
    reader.read_line(&mut first)?;
    if first.trim().is_empty() {
        return Ok(false);
    }
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(first.trim_end()) {
        return Ok(v.get("format").and_then(|x| x.as_str()) == Some(BUNDLE_FORMAT));
    }
    Ok(false)
}

/// 把校验过的归档从暂存目录提交到正式归档目录（逐个原子替换）。
pub fn commit_archives(staged: &[StagedArchive], target_dir: &Path) -> AppResult<usize> {
    std::fs::create_dir_all(target_dir)?;
    let mut moved = 0usize;
    for archive in staged {
        let dest = target_dir.join(&archive.name);
        commit_file(&archive.path, &dest)?;
        moved += 1;
    }
    Ok(moved)
}

/// 把校验过的剪贴板资产从暂存目录提交到剪贴板根目录（逐个原子替换）。
pub fn commit_assets(staged: &[StagedAsset], target_root: &Path) -> AppResult<usize> {
    let mut moved = 0usize;
    for asset in staged {
        safe_asset_rel(&asset.rel)?;
        let dest = target_root.join(&asset.rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        commit_file(&asset.path, &dest)?;
        moved += 1;
    }
    Ok(moved)
}

/// 旧明文/本机 CEK 备份导入时的归一化结果：只含数量，不含正文。
#[derive(Debug, Default, Clone, Copy)]
pub struct ClipboardNormalizeReport {
    /// 已处理的剪贴板条目行数；字段值是否原本就是明文不影响计数。
    pub rows: usize,
    /// 已重写为 CEK 容器的剪贴板图片资产数。
    pub assets: usize,
    /// 本机是否开启剪贴板历史加密并实际执行了重加密。
    pub encrypted: bool,
}

/// 把备份里的剪贴板正文/图片归一到本机静态加密形态（恢复提交前调用）。
///
/// 本机开关开启时：正文/HTML 按条目 AAD 重新加密，图片重写为 CEK 容器并更新暂存记录的
/// 大小与 SHA-256，保证计划/日志校验的是最终落盘字节；备份里的旧容密文先按本机 CEK
/// 解密（跨机无密钥时 fail-closed，明确提示需重新生成可移植备份）。开关关闭时保持原样。
pub fn normalize_clipboard_for_restore(
    db: &Db,
    read: &mut ReadBackup,
) -> AppResult<ClipboardNormalizeReport> {
    let settings = crate::db::Settings::load(db)?;
    if !settings.clipboard_encrypt_history {
        return Ok(ClipboardNormalizeReport::default());
    }
    let key = secure::cek(db)?;
    let mut report = ClipboardNormalizeReport {
        encrypted: true,
        ..ClipboardNormalizeReport::default()
    };

    let items_path = read.rows_dir.join("clipboard_items.jsonl");
    if items_path.exists() {
        let tmp = read.rows_dir.join(".clipboard_items.normalized.jsonl");
        {
            let file = File::open(&items_path)?;
            let reader = BufReader::new(file);
            let mut out = BufWriter::new(File::create(&tmp)?);
            for line in reader.lines() {
                let line = line?;
                if line.trim().is_empty() {
                    continue;
                }
                let mut row: serde_json::Value = serde_json::from_str(&line).map_err(|e| {
                    AppError::Validation(format!("剪贴板条目暂存行损坏: {}", e))
                })?;
                report.rows += 1;
                let id = row
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                for field in [
                    "text",
                    "html",
                    "preview",
                    "title",
                    "source_app",
                    "source_title",
                    "file_paths",
                ] {
                    let stored = row
                        .get(field)
                        .and_then(|v| v.as_str())
                        .unwrap_or_default()
                        .to_string();
                    let aad = secure::item_field_aad(&id, field);
                    let plain = if secure::is_encrypted_field(&stored) {
                        secure::decrypt_field(&key, &aad, &stored).map_err(|e| {
                            AppError::Validation(format!(
                                "备份中剪贴板条目 {} 的 {} 使用其他设备的密钥加密，无法恢复：{}",
                                id, field, e
                            ))
                        })?
                    } else {
                        stored
                    };
                    row[field] = serde_json::Value::String(secure::encrypt_field(
                        &key, &aad, &plain,
                    )?);
                }
                serde_json::to_writer(&mut out, &row).map_err(|e| {
                    AppError::Validation(format!("剪贴板条目暂存行写回失败: {}", e))
                })?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
        }
        std::fs::remove_file(&items_path)?;
        std::fs::rename(&tmp, &items_path)?;
    }

    // 资产行给出 path → (item_id, role)，用于按 AAD 重加密暂存图片。
    let mut by_rel: HashMap<String, (String, String)> = HashMap::new();
    for_each_spilled_row(&read.rows_dir, "clipboard_assets", |_, row| {
        let path = row
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let item_id = row
            .get("item_id")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let role = row.get("role").and_then(|v| v.as_str()).unwrap_or_default();
        if !path.is_empty() && !item_id.is_empty() && !role.is_empty() {
            by_rel.insert(path.to_string(), (item_id.to_string(), role.to_string()));
        }
        Ok(())
    })?;

    for asset in &mut read.assets {
        if asset.path.as_os_str().is_empty()
            || asset.rel.starts_with("shelf/")
            || asset.rel.starts_with("voice/")
            || asset.rel.starts_with("collab/")
        {
            continue;
        }
        let Some((item_id, role)) = by_rel.get(&asset.rel) else {
            continue;
        };
        let stored = std::fs::read(&asset.path)?;
        let aad = secure::item_asset_aad(item_id, role);
        let plain = secure::decrypt_blob_if_encrypted(&aad, &stored).map_err(|e| {
            AppError::Validation(format!(
                "备份中剪贴板图片 {} 无法解密（可能来自其他设备）：{}",
                asset.rel, e
            ))
        })?;
        let cipher = secure::encrypt_bytes(&key, &aad, &plain)?;
        std::fs::write(&asset.path, &cipher)?;
        let mut hasher = Sha256::new();
        hasher.update(&cipher);
        asset.size = cipher.len() as u64;
        asset.sha256 = sha_hex(hasher);
        report.assets += 1;
    }
    Ok(report)
}

/// 把单个文件复制到目标（恢复前把将被覆盖的资产/归档留底）。
pub(crate) fn preserve_file(src: &Path, dest: &Path) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(src, dest)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::now_iso;
    use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};
    use serde_json::json;
    use rusqlite::params;
    use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
    use std::sync::Arc;
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-backup-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 导出清理策略不能随旧备份写回：否则恢复后可能自动删除本机导出包，
    /// 或把保留窗口改短。仅锁常量清单，导入路径统一在此清单处跳过。
    #[test]
    fn export_cleanup_settings_are_local_privacy() {
        for key in [
            "clipboard_export_retention_days",
            "clipboard_export_auto_purge",
        ] {
            assert!(
                LOCAL_PRIVACY_SETTINGS.contains(&key),
                "{key} 必须保留本机当前值，不得随备份恢复写回"
            );
        }
    }

    /// 授权记录与恢复材料标记必须留在本机：别的机器/用户的「已同意」「已生成备份」
    /// 不能在本机静默生效，否则恢复旧备份会绕过知情同意。
    #[test]
    fn consent_and_recovery_markers_are_local_privacy() {
        for key in [
            "clipboard_consent",
            "clipboard_capture_images",
            "clipboard_capture_files",
            "clipboard_capture_html",
            "clipboard_backup_recovery_issued_at",
            "clipboard_crypto_recovery_risk_ack_at",
        ] {
            assert!(
                LOCAL_PRIVACY_SETTINGS.contains(&key),
                "{key} 必须保留本机当前值，不得随备份恢复写回"
            );
        }
    }

    fn seed_minimal(db: &Db) {
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at) VALUES ('n1','task_due','提醒','',NULL,NULL,NULL,0,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    }

    fn write_then_read(db: &Db, kind: BackupKind) -> (PathBuf, ReadBackup, PathBuf) {
        let dir = temp_dir("roundtrip");
        let target = dir.join("backup.json");
        write_bundle(db, BackupSources::default(), &target, kind).unwrap();
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();
        (target, read, dir)
    }

    fn spilled_rows(read: &ReadBackup, table: &str) -> Vec<serde_json::Value> {
        let mut rows = Vec::new();
        for_each_spilled_row(&read.rows_dir, table, |_, row| {
            rows.push(row);
            Ok(())
        })
        .unwrap();
        rows
    }

    fn import_read(db: &Db, read: &ReadBackup) -> AppResult<()> {
        let parsed = data::validate_bundle(db, &read.data, &read.rows_dir)?;
        data::import_parsed_with(
            db,
            parsed,
            &data::ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
    }

    #[test]
    fn backup_excludes_device_local_shelf_file_ops() {
        let db = memdb();
        seed_minimal(&db);
        let other_device = temp_dir("other-device-path");
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO shelf_file_ops (id,item_id,op,phase,source,target,created_at) \
                 VALUES ('op1','item-x','move','copied',?1,?2,?3)",
                rusqlite::params![
                    other_device.join("源.txt").to_string_lossy(),
                    other_device.join("目标.txt").to_string_lossy(),
                    now_iso()
                ],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        assert_eq!(
            spilled_rows(&read, "shelf_file_ops").len(),
            0,
            "设备本地瞬时操作日志不得进入备份"
        );
        assert_eq!(read.counts["shelf_file_ops"], 0);

        // 恢复旧/新备份都不得把未完成操作日志搬进新设备。
        let dest = memdb();
        seed_minimal(&dest);
        import_read(&dest, &read).unwrap();
        let n: i64 = dest
            .with_read(|c| {
                c.query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(n, 0, "恢复后不得保留他机路径的操作日志");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bundle_roundtrip_restores_rows_and_integrity() {
        let db = memdb();
        seed_minimal(&db);
        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        assert_eq!(spilled_rows(&read, "tasks").len(), 1);
        assert_eq!(spilled_rows(&read, "notification_history").len(), 1);
        assert_eq!(read.counts["archives"], 0);
        assert_eq!(read.kind, "full");
        assert!(!read.partial);
        std::fs::remove_dir_all(dir).ok();
    }

    /// v64 三张表（能力授权/笔记归属/工作区根目录）必须进入备份并在恢复后保持一致。
    /// 之前只建表未登记，恢复后授权静默消失，用户不会收到任何提示。
    #[test]
    fn mcp_v64_authorization_tables_survive_backup_restore() {
        let db = memdb();
        seed_minimal(&db);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO mcp_agents (id, agent_id, display_name, token_hash, scope, created_at, updated_at)
                 VALUES ('agent-row-1', 'agent-1', '测试 Agent', 'hash', 'project_rw', ?1, ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_agent_capabilities (id, agent_row_id, capability, resource_id, created_at)
                 VALUES ('cap-1', 'agent-row-1', 'tasks.write', '', ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_note_ownership (note_id, agent_row_id, created_at)
                 VALUES ('note-owned-1', 'agent-row-1', ?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO mcp_workspace_roots (id, agent_row_id, root_path, created_at)
                 VALUES ('root-1', 'agent-row-1', 'D:\\Work\\(shared)', ?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            assert_eq!(
                spilled_rows(&read, "mcp_agent_capabilities").len(),
                1,
                "{kind:?} 备份缺少能力授权"
            );
            assert_eq!(
                spilled_rows(&read, "mcp_note_ownership").len(),
                1,
                "{kind:?} 备份缺少笔记归属"
            );
            assert_eq!(
                spilled_rows(&read, "mcp_workspace_roots").len(),
                1,
                "{kind:?} 备份缺少工作区根目录"
            );

            let dst = memdb();
            seed_minimal(&dst);
            import_read(&dst, &read).unwrap();
            dst.with_read(|c| {
                let caps: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mcp_agent_capabilities WHERE agent_row_id = 'agent-row-1'",
                    [],
                    |r| r.get(0),
                )?;
                let notes: i64 = c.query_row(
                    "SELECT COUNT(*) FROM mcp_note_ownership WHERE note_id = 'note-owned-1'",
                    [],
                    |r| r.get(0),
                )?;
                let root: String = c.query_row(
                    "SELECT root_path FROM mcp_workspace_roots WHERE id = 'root-1'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(caps, 1, "{kind:?} 恢复后能力授权丢失");
                assert_eq!(notes, 1, "{kind:?} 恢复后笔记归属丢失");
                assert_eq!(root, "D:\\Work\\(shared)", "{kind:?} 恢复后工作区路径改变");
                Ok::<_, crate::error::AppError>(())
            })
            .unwrap();
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 用户配置（快捷键/语言/微件）作为可选 header.config 打包：
    /// - 完整与快速备份都包含；
    /// - 旧备份（没有 config 字段）读取为「无配置」，不报错；
    /// - 损坏的 config 只跳过该部分并给出 warning，不拒绝整个备份。
    #[test]
    fn optional_user_config_is_packaged_and_old_bundles_stay_compatible() {
        use crate::hotkeys::model::{find_def, HotkeyBinding, HotkeyConfigFile, CONFIG_VERSION};
        use crate::user_preferences;

        let dir = temp_dir("user-config");
        let db = memdb();
        seed_minimal(&db);
        let widgets = user_preferences::normalize_widgets(&serde_json::json!([
            {"type":"today-tasks","enabled":true,"config":{"maxItems":8}},
            {"type":"unknown-widget","enabled":true}
        ]))
        .0;
        user_preferences::write_preferences(
            &dir,
            Some("en-US"),
            Some(&widgets),
            Some(&["__taskdock_app_add__".to_string(), "app-b".to_string()]),
        )
        .unwrap();
        let hotkeys = HotkeyConfigFile {
            version: CONFIG_VERSION,
            bindings: vec![HotkeyBinding {
                action: "quick_add_task".into(),
                scope: find_def("quick_add_task").unwrap().scope,
                accelerator: "Ctrl+Shift+K".into(),
                enabled: true,
            }],
        };
        std::fs::write(
            dir.join("hotkeys.json"),
            serde_json::to_string_pretty(&hotkeys).unwrap(),
        )
        .unwrap();

        let target = dir.join("with-config.json");
        let written = write_bundle(
            &db,
            BackupSources {
                data_dir: Some(&dir),
                ..Default::default()
            },
            &target,
            BackupKind::Quick,
        )
        .unwrap();
        assert!(written.config_included);
        assert_eq!(
            bundle_meta(&target).unwrap()["config_included"],
            true,
            "列表/恢复确认必须能从备份头判断是否携带用户配置"
        );
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        let config = read.config.expect("config 必须随备份携带");
        assert_eq!(config.locale.as_deref(), Some("en-US"));
        assert_eq!(config.widgets.as_ref().unwrap().len(), 6);
        assert!(config.widgets.as_ref().unwrap()[0].enabled);
        assert_eq!(
            config.app_grid_order.as_deref(),
            Some(&["__taskdock_app_add__".to_string(), "app-b".to_string()][..])
        );
        assert_eq!(
            config.hotkeys.as_ref().unwrap().bindings[0].accelerator,
            "Ctrl+Shift+K"
        );

        // 旧式备份（不传 data_dir）没有 config 字段，读取为 None 且不产生错误。
        let plain = dir.join("without-config.json");
        let written =
            write_bundle(&db, BackupSources::default(), &plain, BackupKind::Full).unwrap();
        assert!(!written.config_included);
        assert_eq!(
            bundle_meta(&plain).unwrap()["config_included"],
            false,
            "旧式无配置备份必须标记为未携带配置"
        );
        let read = read_bundle(&plain, &dir.join("staging-plain")).unwrap();
        assert!(read.config.is_none());
        assert!(read.warnings.is_empty());

        // 配置损坏：只跳过配置，备份其余部分仍可读取。
        let broken = dir.join("broken-config.json");
        rewrite_lines(&target, &broken, |lines| {
            lines[0]["config"] = serde_json::json!("not-an-object");
        });
        let read = read_bundle(&broken, &dir.join("staging-broken")).unwrap();
        assert!(read.config.is_none());
        assert!(read.warnings.iter().any(|w| w.contains("用户配置不是对象")));
        std::fs::remove_dir_all(dir).ok();
    }

    /// 规划中心（v0.7）：项目/功能/步骤/里程碑/历史必须进入完整与快速备份，
    /// 恢复后逐行还原（快速备份对规划数据不截断）。
    #[test]
    fn planning_tables_roundtrip_in_full_and_quick_backup() {
        let db = memdb();
        let p = crate::commands::planning::create_project_impl(
            &db,
            crate::commands::planning::ProjectInput {
                name: "备份验证项目".into(),
                description: "描述".into(),
                status: Some("in_progress".into()),
                target_date: Some("2026-12-31".into()),
            },
        )
        .unwrap();
        let m = crate::commands::planning::create_milestone_impl(
            &db,
            p.id.clone(),
            crate::commands::planning::MilestoneInput {
                name: "v0.1".into(),
                description: String::new(),
                target_date: None,
            },
        )
        .unwrap();
        let f = crate::commands::planning::create_feature_impl(
            &db,
            p.id.clone(),
            crate::commands::planning::FeatureInput {
                title: "备份功能".into(),
                description: String::new(),
                acceptance_criteria: String::new(),
                status: None,
                priority: None,
                milestone_id: Some(m.id.clone()),
                target_date: None,
            },
        )
        .unwrap();
        crate::commands::planning::add_step_impl(&db, f.id.clone(), "步骤一".into(), None).unwrap();
        crate::commands::planning::add_note_impl(&db, p.id.clone(), None, "开发日志".into())
            .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for table in [
                "planning_projects",
                "planning_milestones",
                "planning_features",
                "planning_feature_steps",
                "planning_activity",
            ] {
                assert!(
                    !spilled_rows(&read, table).is_empty(),
                    "{:?} 备份缺少规划表 {} 数据",
                    kind,
                    table
                );
            }
            // 恢复到全新库：规划数据逐行还原
            let dst = memdb();
            import_read(&dst, &read).unwrap();
            let restored = crate::commands::planning::list_projects_impl(&dst, None).unwrap();
            assert_eq!(restored.len(), 1, "{:?} 备份恢复后项目丢失", kind);
            assert_eq!(restored[0].name, "备份验证项目");
            assert_eq!(restored[0].stats.feature_total, 1);
            let feats = crate::commands::planning::list_features_impl(&dst, restored[0].id.clone())
                .unwrap();
            assert_eq!(feats[0].step_total, 1);
            let acts = crate::commands::planning::activity_page_impl(
                &dst,
                restored[0].id.clone(),
                None,
                None,
                None,
            )
            .unwrap();
            assert!(acts.items.len() >= 2, "{:?} 备份恢复后历史丢失", kind);
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 小说项目（v57 / 创作工作台 A 阶段）：`novel` 不得被备份过滤。
    #[test]
    fn backend_round2_workspace_resources_roundtrip_full_and_quick() {
        use crate::commands::{project_workspace as projects, workspace_resources as resources};
        let db = memdb();
        let project = projects::workspace_project_save_impl(&db, None, "resources".into(), "general".into(), None, None, None).unwrap();
        let link = resources::save_impl(&db, &project.id, "artifact", "C:\\resource-backup-fixture\\output.txt", "output", "reference only").unwrap();
        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            assert_eq!(spilled_rows(&read, "workspace_resource_links").len(), 1);
            let restored = memdb();
            import_read(&restored, &read).unwrap();
            let page = resources::list_impl(&restored, &project.id, None, 0, 50).unwrap();
            assert_eq!(page.total, 1);
            assert_eq!(page.links[0].id, link.id);
            assert_eq!(page.links[0].target, link.target);
            assert_eq!(page.links[0].note, "reference only");
            assert!(dir.starts_with(std::env::temp_dir()));
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    /// 完整与快速备份都必须包含项目、窗口实例、写作事项与任务关联；
    /// 恢复到全新库后类型仍是 novel，计数与布局原样还原。
    #[test]
    fn novel_workspace_project_roundtrips_in_full_and_quick_backup() {
        use crate::commands::novel_story_planning::{
            node_plotlines_set_impl, outline_node_save_impl, plotline_save_impl,
            story_brief_save_impl, story_planning_snapshot_impl, NovelOutlineNodeDraft,
            NovelPlotlineDraft, NovelStoryBriefDraft,
        };
        use crate::commands::novel_timeline_scene::{
            event_presentation_save_impl, scene_links_set_impl, scene_planning_snapshot_impl,
            scene_save_impl, timeline_event_links_set_impl, timeline_event_save_impl,
            timeline_relation_save_impl, timeline_snapshot_impl, NovelEventLinkDraft,
            NovelEventPresentationDraft, NovelSceneLinkDraft, NovelScenePlanDraft,
            NovelTimelineEventDraft, NovelTimelineRelationDraft,
        };
        use crate::commands::novel_arcs_threads::{
            character_arc_node_save_impl, character_arc_save_impl, character_arc_snapshot_impl,
            relation_stage_save_impl, story_thread_links_set_impl, story_thread_save_impl,
            story_thread_snapshot_impl, NovelCharacterArcDraft, NovelCharacterArcNodeDraft,
            NovelRelationStageDraft, NovelStoryThreadDraft, NovelStoryThreadLinkDraft,
        };
        use crate::commands::novel_revisions::{
            review_issue_save_impl, review_round_save_impl, revision_create_impl,
            NovelManuscriptRevisionDraft, NovelReviewIssueDraft, NovelReviewRoundDraft,
        };
        use crate::commands::novel_workspace::novel_character_relation_save_impl;
        use crate::commands::project_workspace::{
            novel_chapter_get_impl, novel_chapter_list_impl, novel_chapter_save_content_impl,
            novel_chapter_save_impl, novel_volume_list_impl, novel_volume_save_impl,
            workspace_instance_get_impl, workspace_instance_save_impl, workspace_item_list_impl,
            workspace_item_save_impl, workspace_project_list_impl, workspace_project_save_impl,
            workspace_task_link_add_impl, workspace_task_link_list_impl,
        };

        let db = memdb();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('t-novel','写第一章','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let project = workspace_project_save_impl(
            &db,
            None,
            "小说备份".into(),
            "novel".into(),
            Some("C:/novel".into()),
            None,
            Some("简介".into()),
        )
        .unwrap();
        workspace_instance_save_impl(
            &db,
            &project.id,
            "items".into(),
            Some(
                r#"{"version":1,"moduleOrder":["items","overview"],"hiddenModules":[],"activeModule":"items"}"#
                    .into(),
            ),
        )
        .unwrap();
        workspace_item_save_impl(
            &db,
            None,
            project.id.clone(),
            None,
            "第一章".into(),
            Some("chapter".into()),
            Some("doing".into()),
            Some(0),
            Some(r#"{"words":1200}"#.into()),
        )
        .unwrap();
        workspace_task_link_add_impl(&db, &project.id, "t-novel").unwrap();

        // B1（v58）：卷/章与正文也必须随备份完整往返。
        let volume = novel_volume_save_impl(
            &db,
            None,
            project.id.clone(),
            "第一卷".into(),
            None,
        )
        .unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            project.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let raw = "第一章正文\n第二段。";
        novel_chapter_save_content_impl(&db, &chapter.id, raw.to_string()).unwrap();

        // v102：企划、两层大纲、剧情线与节点关联也必须随备份往返，
        // 并验证节点父链与章节弱引用在恢复后仍然成立。
        story_brief_save_impl(
            &db,
            &project.id,
            NovelStoryBriefDraft {
                title: "长夜企划".into(),
                genre: vec!["奇幻".into()],
                audience: "青少年".into(),
                premise: "失忆少年寻找名字".into(),
                logline: String::new(),
                theme: String::new(),
                synopsis: String::new(),
                tone: String::new(),
                pov_strategy: String::new(),
                tense: String::new(),
                planned_deadline: Some("2027-06-30".into()),
                constraints: vec!["不写穿越".into()],
                status: "active".into(),
            },
        )
        .unwrap();
        let outline_root = outline_node_save_impl(
            &db,
            &project.id,
            None,
            NovelOutlineNodeDraft {
                parent_id: None,
                node_kind: "act".into(),
                title: "第一幕".into(),
                summary: String::new(),
                status: "planned".into(),
                target_chapter_id: None,
                sort_order: 0,
            },
        )
        .unwrap();
        let outline_child = outline_node_save_impl(
            &db,
            &project.id,
            None,
            NovelOutlineNodeDraft {
                parent_id: Some(outline_root.id.clone()),
                node_kind: "chapter_ref".into(),
                title: "第一章计划".into(),
                summary: "开场".into(),
                status: "drafting".into(),
                target_chapter_id: Some(chapter.id.clone()),
                sort_order: 0,
            },
        )
        .unwrap();
        let plotline = plotline_save_impl(
            &db,
            &project.id,
            None,
            NovelPlotlineDraft {
                name: "寻名主线".into(),
                kind: "main".into(),
                core_question: "他能找回名字吗？".into(),
                summary: String::new(),
                status: "active".into(),
                sort_order: 0,
            },
        )
        .unwrap();
        assert_eq!(
            node_plotlines_set_impl(
                &db,
                &project.id,
                &outline_child.id,
                vec![plotline.id.clone()],
            )
            .unwrap()
            .len(),
            1
        );

        // v103：时间线事件、锚点、硬关系、事件关联、叙事呈现与场景计划
        // 都必须随备份往返；恢复顺序必须保证章节先于场景、场景先于呈现。
        let event_absolute = timeline_event_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineEventDraft {
                title: "城门开战".into(),
                summary: "北门失守".into(),
                time_kind: "absolute".into(),
                start_value: "第一年冬".into(),
                end_value: String::new(),
                time_precision: "year".into(),
                calendar_ref: "北境历".into(),
                relative_anchor_event_id: None,
                relative_offset: String::new(),
                location_id: None,
                status: "confirmed".into(),
            },
        )
        .unwrap();
        let event_relative = timeline_event_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineEventDraft {
                title: "撤离渡口".into(),
                summary: "战后第三天".into(),
                time_kind: "relative".into(),
                start_value: String::new(),
                end_value: String::new(),
                time_precision: "day".into(),
                calendar_ref: String::new(),
                relative_anchor_event_id: Some(event_absolute.id.clone()),
                relative_offset: "三天后".into(),
                location_id: None,
                status: "planned".into(),
            },
        )
        .unwrap();
        timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: event_absolute.id.clone(),
                to_event_id: event_relative.id.clone(),
                relation_type: "before".into(),
                hard_constraint: true,
                note: "撤离发生在城破之后".into(),
            },
        )
        .unwrap();
        assert_eq!(
            timeline_event_links_set_impl(
                &db,
                &project.id,
                &event_absolute.id,
                vec![NovelEventLinkDraft {
                    entity_type: "plotline".into(),
                    entity_id: plotline.id.clone(),
                    role: "主线转折".into(),
                    note: String::new(),
                }],
            )
            .unwrap()
            .len(),
            1
        );
        let scene_one = scene_save_impl(
            &db,
            &project.id,
            None,
            NovelScenePlanDraft {
                chapter_id: chapter.id.clone(),
                title: "北门夜战".into(),
                summary: "守军溃散".into(),
                sort_order: 0,
                scene_goal: "让主角失去退路".into(),
                conflict: "守门与逃生".into(),
                outcome: "城门失守".into(),
                pov_character_id: None,
                location_id: None,
                story_time_ref: "第一年冬".into(),
                target_word_count: 1500,
                emotional_start: "紧张".into(),
                emotional_end: "绝望".into(),
                status: "drafting".into(),
            },
        )
        .unwrap();
        scene_save_impl(
            &db,
            &project.id,
            None,
            NovelScenePlanDraft {
                chapter_id: chapter.id.clone(),
                title: "渡口余波".into(),
                summary: "撤离后的沉默".into(),
                sort_order: 1,
                scene_goal: "埋下归乡动机".into(),
                conflict: "去与留".into(),
                outcome: "决定南下".into(),
                pov_character_id: None,
                location_id: None,
                story_time_ref: "城破三天后".into(),
                target_word_count: 1200,
                emotional_start: "麻木".into(),
                emotional_end: "决意".into(),
                status: "planned".into(),
            },
        )
        .unwrap();
        assert_eq!(
            scene_links_set_impl(
                &db,
                &project.id,
                &scene_one.id,
                vec![
                    NovelSceneLinkDraft {
                        entity_type: "plotline".into(),
                        entity_id: plotline.id.clone(),
                        role: "主场景".into(),
                        note: String::new(),
                    },
                    NovelSceneLinkDraft {
                        entity_type: "timeline_event".into(),
                        entity_id: event_absolute.id.clone(),
                        role: String::new(),
                        note: String::new(),
                    },
                ],
            )
            .unwrap()
            .len(),
            2
        );
        event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event_absolute.id.clone(),
                chapter_id: chapter.id.clone(),
                scene_id: Some(scene_one.id.clone()),
                presentation_order: 0,
                presentation_mode: "present".into(),
                disclosure_level: "full".into(),
                note: String::new(),
            },
        )
        .unwrap();
        event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event_relative.id.clone(),
                chapter_id: chapter.id.clone(),
                scene_id: None,
                presentation_order: 1,
                presentation_mode: "flashback".into(),
                disclosure_level: "hint".into(),
                note: "读者先看到余波".into(),
            },
        )
        .unwrap();

        // v106：人物弧光/节点、关系阶段、Story Thread/关联/状态历史。
        // 关系阶段依赖关系主表的新复合唯一键；恢复顺序必须人物/关系先于阶段。
        db.with_conn(|conn| {
            let now = now_iso();
            for (id, name) in [("char-backup-a", "沈砚"), ("char-backup-b", "陆青")] {
                conn.execute(
                    "INSERT INTO novel_characters
                        (id, project_id, name, aliases, intro, appearance, background, motivation,
                         faction, status, notes, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, '', '', '', '', '', '', 'active', '', '[]', 0, ?4, ?4)",
                    rusqlite::params![id, project.id, name, now],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let arc = character_arc_save_impl(
            &db,
            &project.id,
            None,
            NovelCharacterArcDraft {
                character_id: "char-backup-a".into(),
                title: "守城者".into(),
                premise: "从逃避到承担".into(),
                initial_belief: "不出头就能活".into(),
                initial_goal: "守住渡口".into(),
                inner_flaw: "把沉默当成安全".into(),
                key_challenge: "公开选择".into(),
                final_state: "主动守城".into(),
                status: "in_progress".into(),
                sort_order: 0,
            },
        )
        .unwrap();
        character_arc_node_save_impl(
            &db,
            &project.id,
            &arc.id,
            None,
            NovelCharacterArcNodeDraft {
                title: "拒绝出城".into(),
                node_kind: "turn".into(),
                description: "第一次选择".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                timeline_event_id: Some(event_absolute.id.clone()),
                outline_node_id: Some(outline_child.id.clone()),
                sort_order: 0,
            },
        )
        .unwrap();
        let relation = novel_character_relation_save_impl(
            &db,
            None,
            project.id.clone(),
            "char-backup-a".into(),
            "char-backup-b".into(),
            "friend".into(),
            "同乡".into(),
        )
        .unwrap();
        relation_stage_save_impl(
            &db,
            &project.id,
            &relation.id,
            None,
            NovelRelationStageDraft {
                label: "并肩守城".into(),
                relation_type: "friend".into(),
                change_reason: "共同守城".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                start_event_id: Some(event_absolute.id.clone()),
                end_event_id: None,
                effective_from: "第一年冬".into(),
                effective_to: String::new(),
                is_current: true,
                sort_order: 0,
            },
        )
        .unwrap();
        let thread = story_thread_save_impl(
            &db,
            &project.id,
            None,
            NovelStoryThreadDraft {
                thread_kind: "foreshadow".into(),
                title: "城门的断箭".into(),
                description: "第一章埋下".into(),
                status: "planted".into(),
                importance: 4,
                expected_payoff: "终章城门回收".into(),
                actual_payoff: String::new(),
                status_reason: String::new(),
            },
        )
        .unwrap();
        assert_eq!(
            story_thread_links_set_impl(
                &db,
                &project.id,
                &thread.id,
                vec![
                    NovelStoryThreadLinkDraft {
                        role: "setup".into(),
                        target_type: "chapter".into(),
                        target_id: chapter.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "expected_payoff".into(),
                        target_type: "chapter".into(),
                        target_id: chapter.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "actual_payoff".into(),
                        target_type: "scene".into(),
                        target_id: scene_one.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "related".into(),
                        target_type: "plotline".into(),
                        target_id: plotline.id.clone(),
                        note: String::new(),
                    },
                ],
            )
            .unwrap()
            .len(),
            4
        );
        story_thread_save_impl(
            &db,
            &project.id,
            Some(thread.id.clone()),
            NovelStoryThreadDraft {
                thread_kind: "foreshadow".into(),
                title: "城门的断箭".into(),
                description: "第一章埋下".into(),
                status: "partially_resolved".into(),
                importance: 4,
                expected_payoff: "终章城门回收".into(),
                actual_payoff: "只找到半截".into(),
                status_reason: "第二章找到断箭".into(),
            },
        )
        .unwrap();

        // v107：正文快照、审校轮次、问题与状态历史也必须随全量/快速备份往返。
        let revision = revision_create_impl(
            &db,
            &project.id,
            &chapter.id,
            NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: "第一章定稿".into(),
            },
        )
        .unwrap();
        let round = review_round_save_impl(
            &db,
            &project.id,
            None,
            NovelReviewRoundDraft {
                name: "备份审校轮".into(),
                goal: "检查连续性".into(),
                scope_kind: "chapter".into(),
                scope_volume_id: None,
                scope_chapter_id: Some(chapter.id.clone()),
                scope_scene_id: None,
                dimensions: vec!["结构".into()],
                status: "planned".into(),
            },
        )
        .unwrap();
        review_issue_save_impl(
            &db,
            &project.id,
            None,
            NovelReviewIssueDraft {
                round_id: round.id.clone(),
                issue_type: "continuity".into(),
                severity: "high".into(),
                title: "断箭位置前后不一致".into(),
                description: "第一章在城门，第二章变成渡口".into(),
                status: "open".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                revision_id: Some(revision.id.clone()),
                evidence: "第一章正文".into(),
                suggested_action: "统一为城门".into(),
                source: "human".into(),
                source_detail: String::new(),
                status_reason: String::new(),
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for (table, expected) in [
                ("workspace_projects", 1),
                ("workspace_instances", 1),
                ("workspace_items", 1),
                ("workspace_task_links", 1),
                ("novel_volumes", 1),
                ("novel_chapters", 1),
                ("novel_story_briefs", 1),
                ("novel_outline_nodes", 2),
                ("novel_plotlines", 1),
                ("novel_outline_node_plotlines", 1),
                ("novel_scene_plans", 2),
                ("novel_scene_links", 2),
                ("novel_timeline_events", 2),
                ("novel_timeline_event_links", 1),
                ("novel_timeline_event_relations", 1),
                ("novel_event_presentations", 2),
                ("novel_character_arcs", 1),
                ("novel_character_arc_nodes", 1),
                ("novel_relation_stages", 1),
                ("novel_story_threads", 1),
                ("novel_story_thread_links", 4),
                ("novel_story_thread_status_history", 2),
                ("novel_manuscript_revisions", 1),
                ("novel_review_rounds", 1),
                ("novel_review_issues", 1),
                ("novel_review_issue_history", 1),
            ] {
                assert_eq!(
                    spilled_rows(&read, table).len(),
                    expected,
                    "{:?} 备份缺少 novel 项目数据（{}）",
                    kind,
                    table
                );
            }

            let dst = memdb();
            import_read(&dst, &read).unwrap();
            let restored = workspace_project_list_impl(&dst, None).unwrap();
            assert_eq!(restored.len(), 1, "{:?} 恢复后项目丢失", kind);
            assert_eq!(restored[0].kind, "novel", "{:?} 恢复后类型必须仍是 novel", kind);
            assert_eq!(restored[0].name, "小说备份");
            assert_eq!(restored[0].note, "简介");
            assert_eq!(restored[0].item_count, 1);
            assert_eq!(restored[0].task_link_count, 1);

            let instance = workspace_instance_get_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(instance.active_module, "items", "布局与当前模块必须还原");
            assert_eq!(workspace_item_list_impl(&dst, &restored[0].id).unwrap().len(), 1);
            assert_eq!(
                workspace_task_link_list_impl(&dst, &restored[0].id).unwrap().len(),
                1,
                "{:?} 恢复后任务关联丢失",
                kind
            );

            // B1：卷/章 meta 与正文逐字还原（恢复顺序必须卷先于章）。
            let restored_volumes = novel_volume_list_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(restored_volumes.len(), 1, "{:?} 恢复后卷丢失", kind);
            assert_eq!(restored_volumes[0].title, "第一卷");
            let restored_chapters = novel_chapter_list_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(restored_chapters.len(), 1, "{:?} 恢复后章节丢失", kind);
            assert_eq!(restored_chapters[0].title, "第一章");
            assert_eq!(
                restored_chapters[0].volume_id.as_deref(),
                Some(restored_volumes[0].id.as_str()),
                "{:?} 恢复后章节与卷的关系丢失",
                kind
            );
            let restored_chapter = novel_chapter_get_impl(&dst, &restored_chapters[0].id).unwrap();
            assert_eq!(restored_chapter.content, raw, "{:?} 恢复后正文不得改变", kind);
            assert_eq!(restored_chapter.summary.word_count, 9, "{:?} 字数必须还原", kind);

            // v102：故事规划快照完整恢复，父子关系与章节弱引用不丢。
            let planning = story_planning_snapshot_impl(&dst, &restored[0].id).unwrap();
            let restored_brief = planning.brief.expect("恢复后企划丢失");
            assert_eq!(restored_brief.title, "长夜企划");
            assert_eq!(restored_brief.genre, vec!["奇幻"]);
            assert_eq!(
                restored_brief.planned_deadline.as_deref(),
                Some("2027-06-30")
            );
            assert_eq!(planning.nodes.len(), 2, "{:?} 恢复后大纲节点丢失", kind);
            let restored_root = planning
                .nodes
                .iter()
                .find(|node| node.title == "第一幕")
                .expect("恢复后顶层节点丢失");
            assert_eq!(restored_root.parent_id, None);
            let restored_child = planning
                .nodes
                .iter()
                .find(|node| node.title == "第一章计划")
                .expect("恢复后子节点丢失");
            assert_eq!(
                restored_child.parent_id.as_deref(),
                Some(restored_root.id.as_str()),
                "{:?} 恢复后大纲父链丢失",
                kind
            );
            assert_eq!(
                restored_child.target_chapter_id.as_deref(),
                Some(restored_chapters[0].id.as_str()),
                "{:?} 恢复后章节弱引用丢失",
                kind
            );
            assert_eq!(planning.plotlines.len(), 1, "{:?} 恢复后剧情线丢失", kind);
            assert_eq!(planning.plotlines[0].name, "寻名主线");
            assert_eq!(
                planning.node_plotlines.len(),
                1,
                "{:?} 恢复后节点/剧情线关联丢失",
                kind
            );
            assert_eq!(
                planning.node_plotlines[0].plotline_id.as_str(),
                planning.plotlines[0].id.as_str()
            );

            // v103：时间线锚点、硬关系、事件关联与叙事呈现逐项还原。
            let timeline = timeline_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(timeline.events.len(), 2, "{:?} 恢复后时间事件丢失", kind);
            let restored_absolute = timeline
                .events
                .iter()
                .find(|event| event.title == "城门开战")
                .expect("恢复后绝对时间事件丢失");
            assert_eq!(restored_absolute.start_value, "第一年冬");
            assert_eq!(restored_absolute.calendar_ref, "北境历");
            let restored_relative = timeline
                .events
                .iter()
                .find(|event| event.title == "撤离渡口")
                .expect("恢复后相对时间事件丢失");
            assert_eq!(
                restored_relative
                    .relative_anchor_event_id
                    .as_deref(),
                Some(restored_absolute.id.as_str()),
                "{:?} 恢复后相对锚点丢失",
                kind
            );
            assert_eq!(restored_relative.relative_offset, "三天后");
            assert_eq!(
                timeline.relations.len(),
                1,
                "{:?} 恢复后事件关系丢失",
                kind
            );
            assert_eq!(timeline.relations[0].relation_type, "before");
            assert!(timeline.relations[0].hard_constraint);
            assert_eq!(
                timeline.event_links.len(),
                1,
                "{:?} 恢复后事件关联丢失",
                kind
            );
            assert_eq!(timeline.event_links[0].entity_id, plotline.id);
            assert_eq!(
                timeline.presentations.len(),
                2,
                "{:?} 恢复后叙事呈现丢失",
                kind
            );
            // 故事时间与叙事顺序是独立字段：呈现顺序为 1 的事件仍可早于/晚于任意故事时间。
            let flashback = timeline
                .presentations
                .iter()
                .find(|item| item.presentation_order == 1)
                .expect("恢复后闪回呈现丢失");
            assert_eq!(flashback.presentation_mode, "flashback");
            assert_eq!(flashback.disclosure_level, "hint");

            let scenes = scene_planning_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(scenes.scenes.len(), 2, "{:?} 恢复后场景丢失", kind);
            assert_eq!(scenes.links.len(), 2, "{:?} 恢复后场景关联丢失", kind);
            let restored_scene = scenes
                .scenes
                .iter()
                .find(|scene| scene.title == "北门夜战")
                .expect("恢复后场景丢失");
            assert_eq!(restored_scene.sort_order, 0);
            assert_eq!(restored_scene.target_word_count, 1500);
            assert_eq!(
                restored_scene.chapter_id.as_str(),
                restored_chapters[0].id.as_str(),
                "{:?} 恢复后场景章节归属丢失",
                kind
            );
            let present = timeline
                .presentations
                .iter()
                .find(|item| item.presentation_order == 0)
                .expect("恢复后顺叙呈现丢失");
            assert_eq!(
                present.scene_id.as_deref(),
                Some(restored_scene.id.as_str()),
                "{:?} 恢复后呈现的场景引用丢失",
                kind
            );

            // v106：弧光/节点、关系阶段、Story Thread 关联与状态历史逐项还原。
            let arcs = character_arc_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(arcs.arcs.len(), 1, "{:?} 恢复后人物弧光丢失", kind);
            let restored_arc = &arcs.arcs[0];
            assert_eq!(restored_arc.title, "守城者");
            assert_eq!(restored_arc.character_name, "沈砚");
            assert_eq!(restored_arc.status, "in_progress");
            assert_eq!(arcs.nodes.len(), 1, "{:?} 恢复后弧光节点丢失", kind);
            let restored_node = &arcs.nodes[0];
            assert_eq!(restored_node.title, "拒绝出城");
            assert_eq!(
                restored_node.chapter_id.as_deref(),
                Some(restored_chapters[0].id.as_str()),
                "{:?} 恢复后弧光节点章节引用丢失",
                kind
            );
            assert_eq!(
                restored_node.scene_id.as_deref(),
                Some(restored_scene.id.as_str()),
                "{:?} 恢复后弧光节点场景引用丢失",
                kind
            );
            assert_eq!(arcs.relation_stages.len(), 1, "{:?} 恢复后关系阶段丢失", kind);
            let restored_stage = &arcs.relation_stages[0];
            assert_eq!(restored_stage.label, "并肩守城");
            assert_eq!(restored_stage.from_name, "沈砚");
            assert_eq!(restored_stage.to_name, "陆青");
            assert!(restored_stage.is_current);
            assert_eq!(
                restored_stage.start_event_id.as_deref(),
                Some(restored_absolute.id.as_str()),
                "{:?} 恢复后关系阶段事件引用丢失",
                kind
            );

            let threads = story_thread_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(threads.threads.len(), 1, "{:?} 恢复后 Story Thread 丢失", kind);
            let restored_thread = &threads.threads[0];
            assert_eq!(restored_thread.title, "城门的断箭");
            assert_eq!(restored_thread.status, "partially_resolved");
            assert_eq!(restored_thread.importance, 4);
            assert_eq!(threads.links.len(), 4, "{:?} 恢复后 Thread 关联丢失", kind);
            let actual = threads
                .links
                .iter()
                .find(|link| link.role == "actual_payoff")
                .expect("恢复后实际回收关联丢失");
            assert_eq!(actual.target_type, "scene");
            assert_eq!(actual.target_name, "北门夜战");
            assert!(!actual.invalid);
            assert_eq!(
                threads.status_history.len(),
                2,
                "{:?} 恢复后状态历史丢失",
                kind
            );
            let last_status = threads
                .status_history
                .iter()
                .max_by_key(|entry| entry.changed_at.clone())
                .expect("恢复后最新状态历史丢失");
            assert_eq!(last_status.from_status, "planted");
            assert_eq!(last_status.to_status, "partially_resolved");
            assert_eq!(last_status.reason, "第二章找到断箭");
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 提醒联动（v41）：完整与快速备份都必须包含 task_reminder_links，
    /// 恢复到全新库后联动与目标名称可还原（label 在读取时重新解析）。
    #[test]
    fn task_reminder_links_roundtrip_in_full_and_quick_backup() {
        let db = memdb();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('t1','联动任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
                 VALUES ('ws-1','任务现场','', 'manual', 0, ?1, ?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        crate::commands::tasks::reminder_link_set_inner(&db, "t1", "workspace", "ws-1").unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            assert!(
                !spilled_rows(&read, "task_reminder_links").is_empty(),
                "{:?} 备份缺少 task_reminder_links",
                kind
            );
            // 恢复到全新库：联动逐行还原且目标可解析
            let dst = memdb();
            import_read(&dst, &read).unwrap();
            let link = crate::commands::tasks::reminder_link_get_inner(&dst, "t1")
                .unwrap()
                .expect("{:?} 备份恢复后提醒联动丢失");
            assert_eq!(link.target_kind, "workspace");
            assert_eq!(link.target_id, "ws-1");
            assert_eq!(link.label, "任务现场");
            std::fs::remove_dir_all(dir).ok();
        }
    }

    /// 旧版本备份（registry 头没有规划中心表）在升级后的应用上仍可恢复，
    /// 不因「缺 planning_* section」被误判为扩展模块不完整。
    #[test]
    fn old_backup_without_planning_tables_still_imports() {
        let db = memdb();
        seed_minimal(&db);
        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        // 构造旧 registry：从文件头剔除规划中心表
        let mut header = read.data.clone();
        header["manifest_version"] = json!(2);
        // 旧 writer 登记了项目中枢和协作中心表，但没有输出对应 section。
        for &table in EXTENDED_TABLES {
            if table_rule(table).is_some_and(|rule| (770..=800).contains(&rule.restore_order)) {
                std::fs::remove_file(read.rows_dir.join(format!("{table}.jsonl"))).unwrap();
            }
        }
        let registry = header
            .get_mut("registry")
            .and_then(|v| v.as_array_mut())
            .expect("bundle 头应包含 registry");
        registry.retain(|r| {
            r.get("table")
                .and_then(|t| t.as_str())
                .map(|t| !t.starts_with("planning_"))
                .unwrap_or(true)
        });
        let dst = memdb();
        // 直接用改过 registry 的头 + 原始 section 走 bundle 校验导入
        let parsed = data::validate_bundle(&dst, &header, &read.rows_dir).unwrap();
        data::import_parsed_with(
            &dst,
            parsed,
            &data::ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();
        let tasks = spilled_count(&dst);
        assert!(tasks >= 1, "旧备份恢复后任务应保留");
        std::fs::remove_dir_all(dir).ok();
    }

    fn spilled_count(db: &Db) -> i64 {
        db.with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap()
    }

    #[test]
    fn quick_backup_is_explicitly_partial_and_truncates_events() {
        let db = memdb();
        seed_minimal(&db);
        db.with_conn(|c| {
            for i in 0..QUICK_EVENT_LIMIT + 5 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','completed',?2)",
                    rusqlite::params![
                        format!("e{:05}", i),
                        format!(
                            "2026-10-30T{:02}:{:02}:{:02}+00:00",
                            10 + i / 3600,
                            (i / 60) % 60,
                            i % 60
                        )
                    ],
                )?;
            }
            // 进行中的受保护事件：时间很旧，但仍必须完整进入快速备份
            for i in 0..3 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','running',?2)",
                    rusqlite::params![format!("live-{}", i), format!("2020-01-01T00:00:0{}+00:00", i)],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let (target, read, dir) = write_then_read(&db, BackupKind::Quick);
        let rows = spilled_rows(&read, "agent_events");
        assert_eq!(
            rows.len(),
            QUICK_EVENT_LIMIT as usize + 3,
            "最近 20000 条 + 全部 running 事件"
        );
        for i in 0..3 {
            assert!(
                rows.iter().any(|r| r["id"] == format!("live-{}", i)),
                "受保护的进行中事件不得被时间窗口截掉"
            );
        }
        assert!(read.partial, "快速备份必须标记为部分");
        assert_eq!(read.kind, "quick");
        let meta = bundle_meta(&target).unwrap();
        assert_eq!(meta["partial"], true);
        assert_eq!(
            meta["counts"]["agent_events"],
            QUICK_EVENT_LIMIT + 8,
            "元信息展示数据库总量，partial 表明导出已截断"
        );
        // 完整备份不截断
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn full_backup_includes_all_events_and_notifications() {
        let db = memdb();
        seed_minimal(&db);
        db.with_conn(|c| {
            for i in 0..1_500 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at) VALUES (?1,'codex','s','status','running',?2)",
                    rusqlite::params![format!("e{}", i), now_iso()],
                )?;
            }
            for i in 0..600 {
                c.execute(
                    "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at) VALUES (?1,'k','t','',NULL,NULL,NULL,0,?2)",
                    rusqlite::params![format!("x{}", i), now_iso()],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let (_, read, dir) = write_then_read(&db, BackupKind::Full);
        assert_eq!(spilled_rows(&read, "agent_events").len(), 1_500);
        assert_eq!(spilled_rows(&read, "notification_history").len(), 601);
        assert!(!read.partial);
        std::fs::remove_dir_all(dir).ok();
    }

    fn rewrite_lines(src: &Path, dst: &Path, mutate: impl Fn(&mut Vec<serde_json::Value>)) {
        let raw = std::fs::read_to_string(src).unwrap();
        let mut lines: Vec<serde_json::Value> = raw
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        // 完整性行（最后一行）也交给调用方改（例如行数），改完再重算哈希。
        mutate(&mut lines);
        let mut footer = lines.pop().unwrap();
        let mut hasher = Sha256::new();
        let mut out = String::new();
        for line in &lines {
            let s = serde_json::to_string(line).unwrap() + "\n";
            hasher.update(s.as_bytes());
            out.push_str(&s);
        }
        footer["sha256"] = serde_json::Value::String(sha_hex(hasher));
        out.push_str(&serde_json::to_string(&footer).unwrap());
        out.push('\n');
        std::fs::write(dst, out).unwrap();
    }

    #[test]
    fn truncated_bundle_is_rejected() {
        let db = memdb();
        seed_minimal(&db);
        let (target, _, dir) = write_then_read(&db, BackupKind::Full);
        let raw = std::fs::read_to_string(&target).unwrap();
        let mut lines: Vec<&str> = raw.lines().collect();
        lines.pop();
        std::fs::write(&target, lines.join("\n") + "\n").unwrap();
        let err = read_bundle(&target, &dir.join("staging")).unwrap_err();
        assert!(err.to_string().contains("完整性校验行"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tampered_bundle_is_rejected_before_restore() {
        let db = memdb();
        seed_minimal(&db);
        let (target, _, dir) = write_then_read(&db, BackupKind::Full);
        let raw = std::fs::read_to_string(&target).unwrap();
        let tampered = raw.replacen("\"任务\"", "\"被篡改\"", 1);
        std::fs::write(&target, tampered).unwrap();
        let err = read_bundle(&target, &dir.join("staging")).unwrap_err();
        assert!(err.to_string().contains("完整性校验失败"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn archives_are_chunked_restored_and_hash_checked() {
        let db = memdb();
        seed_minimal(&db);
        let dir = temp_dir("archives");
        let archive = dir.join("archive");
        std::fs::create_dir_all(&archive).unwrap();
        // >1 MiB 且含中文：必须跨多个块，且块边界不能切断 UTF-8 字符
        let body = (0..60_000)
            .map(|i| format!("{{\"id\":{},\"text\":\"事件归档\"}}\n", i))
            .collect::<String>();
        std::fs::write(archive.join("agent-events-1.jsonl"), &body).unwrap();
        std::fs::write(archive.join("agent-events-2.jsonl"), "").unwrap();
        std::fs::write(archive.join("ignored.txt"), "x").unwrap();
        let target = dir.join("backup.json");
        let result = write_bundle(
            &db,
            BackupSources {
                archive_dir: Some(&archive),
                clipboard_dir: None,
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
        )
        .unwrap();
        assert_eq!(result.counts["archives"], 2);
        let staging = dir.join("staging");
        let read = read_bundle(&target, &staging).unwrap();
        assert_eq!(read.archives.len(), 2);
        let restored = std::fs::read_to_string(staging.join("agent-events-1.jsonl")).unwrap();
        assert_eq!(restored, body);
        assert_eq!(
            std::fs::read_to_string(staging.join("agent-events-2.jsonl")).unwrap(),
            ""
        );
        let out = dir.join("archive-restored");
        assert_eq!(commit_archives(&read.archives, &out).unwrap(), 2);
        assert_eq!(
            std::fs::read_to_string(out.join("agent-events-1.jsonl")).unwrap(),
            body
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn corrupt_archive_is_rejected_even_with_valid_integrity_line() {
        let db = memdb();
        seed_minimal(&db);
        let dir = temp_dir("archive-corrupt");
        let archive = dir.join("archive");
        std::fs::create_dir_all(&archive).unwrap();
        std::fs::write(archive.join("a.jsonl"), "{\"id\":1}\n").unwrap();
        let target = dir.join("backup.json");
        write_bundle(
            &db,
            BackupSources {
                archive_dir: Some(&archive),
                clipboard_dir: None,
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
        )
        .unwrap();
        let bad = dir.join("bad.json");
        rewrite_lines(&target, &bad, |lines| {
            for line in lines.iter_mut() {
                if line.get("record").and_then(|v| v.as_str()) == Some("archive") {
                    line["data"] = json!("{\"id\":2}\n");
                    break;
                }
            }
        });
        let err = read_bundle(&bad, &dir.join("staging")).unwrap_err();
        assert!(
            err.to_string().contains("归档") && err.to_string().contains("校验"),
            "实际错误: {}",
            err
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn invalid_row_fails_validation_and_leaves_target_db_untouched() {
        let src = memdb();
        seed_minimal(&src);
        let (target, _, dir) = write_then_read(&src, BackupKind::Full);
        let bad = dir.join("bad.json");
        rewrite_lines(&target, &bad, |lines| {
            for line in lines.iter_mut() {
                if line.get("table").and_then(|v| v.as_str()) == Some("agent_runs") {
                    if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                        rows.clear();
                    }
                }
                if line.get("table").and_then(|v| v.as_str()) == Some("tasks") {
                    if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                        for row in rows {
                            row["recurrence_rule_id"] = json!("missing-rule");
                        }
                    }
                }
            }
        });
        let read = read_bundle(&bad, &dir.join("staging")).unwrap();
        let dst = memdb();
        dst.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('keep','保留','',0,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_iso()],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        assert!(data::validate_bundle(&dst, &read.data, &read.rows_dir).is_err());
        let kept: String = dst
            .with_conn(|c| {
                c.query_row("SELECT id FROM tasks", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(kept, "keep", "恢复失败不得改动原库");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn duplicate_event_ids_and_dedupe_keys_are_rejected_without_touching_target() {
        let src = memdb();
        seed_minimal(&src);
        let now = now_iso();
        src.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at,dedupe_key) VALUES ('ev-1','codex','s1','status','completed',?1,'dk-1')",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let (target, _, dir) = write_then_read(&src, BackupKind::Full);

        // 同一 id 出现两次：必须在写库阶段被拒绝，且目标库保持原样。
        let dup_id = dir.join("dup-id.json");
        rewrite_lines(&target, &dup_id, |lines| {
            for line in lines.iter_mut() {
                if line.get("table").and_then(|v| v.as_str()) == Some("agent_events") {
                    if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                        let first = rows[0].clone();
                        rows.push(first);
                    }
                }
                // 完整性行里的行数也要一起改，否则先被行数校验挡下（测不到重复检测）。
                if line.get("record").and_then(|v| v.as_str()) == Some("integrity") {
                    line["counts"]["agent_events"] = json!(2);
                }
            }
        });
        let read = read_bundle(&dup_id, &dir.join("staging")).unwrap();
        let dst = memdb();
        dst.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('keep','保留','',0,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_iso()],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let err = import_read(&dst, &read).unwrap_err();
        assert!(
            err.to_string().contains("重复 id"),
            "重复 id 必须被拒绝，实际错误: {}",
            err
        );
        let kept: String = dst
            .with_conn(|c| {
                c.query_row("SELECT id FROM tasks", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(kept, "keep", "拒绝重复事件不得改动原库");
        let events: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM agent_events", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(events, 0, "被拒绝的导入不得留下事件行");

        // dedupe_key 重复（id 不同）：同样必须被拒绝。
        let dup_key = dir.join("dup-key.json");
        rewrite_lines(&target, &dup_key, |lines| {
            for line in lines.iter_mut() {
                if line.get("table").and_then(|v| v.as_str()) == Some("agent_events") {
                    if let Some(rows) = line.get_mut("rows").and_then(|v| v.as_array_mut()) {
                        let mut second = rows[0].clone();
                        second["id"] = json!("ev-2");
                        rows.push(second);
                    }
                }
                if line.get("record").and_then(|v| v.as_str()) == Some("integrity") {
                    line["counts"]["agent_events"] = json!(2);
                }
            }
        });
        let read = read_bundle(&dup_key, &dir.join("staging")).unwrap();
        let err = import_read(&dst, &read).unwrap_err();
        assert!(
            err.to_string().contains("重复 dedupe_key"),
            "重复 dedupe_key 必须被拒绝，实际错误: {}",
            err
        );
        let events: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM agent_events", [], |r| r.get(0))
                    .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(events, 0, "被拒绝的导入不得留下事件行");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn failed_replace_never_destroys_existing_backup() {
        let dir = temp_dir("replace");
        let target = dir.join("backup.json");
        std::fs::write(&target, "old-valid").unwrap();
        let missing = dir.join("missing.tmp");
        assert!(commit_file(&missing, &target).is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "old-valid");
        std::fs::write(dir.join("new.tmp"), "new-valid").unwrap();
        commit_file(&dir.join("new.tmp"), &target).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new-valid");
        assert_eq!(
            std::fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().contains("previous"))
                .count(),
            0
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn directory_target_is_never_replaced_by_backup_file() {
        let dir = temp_dir("dirtarget");
        let target = dir.join("target-dir");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep.txt"), "user-data").unwrap();
        std::fs::write(dir.join("new.tmp"), "new-bundle").unwrap();
        let err = commit_file(&dir.join("new.tmp"), &target).unwrap_err();
        assert!(
            err.to_string().contains("目录"),
            "目标是目录时必须明确拒绝，实际错误: {}",
            err
        );
        assert!(target.is_dir(), "目录必须仍在原路径，不能被备份文件顶替");
        assert_eq!(
            std::fs::read_to_string(target.join("keep.txt")).unwrap(),
            "user-data",
            "目录内容不得被动过"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn export_import_export_is_consistent() {
        let src = memdb();
        seed_minimal(&src);
        src.with_conn(|c| {
            for i in 0..300 {
                c.execute(
                    "INSERT INTO agent_events (id,source_id,session_external_id,event_type,state,received_at,ingest_seq) VALUES (?1,'codex','s','status','completed',?2,?3)",
                    rusqlite::params![format!("e{}", i), now_iso(), i as i64 + 1],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let dir1 = temp_dir("rt1");
        let b1 = dir1.join("b1.json");
        write_bundle(&src, BackupSources::default(), &b1, BackupKind::Full).unwrap();
        let read1 = read_bundle(&b1, &dir1.join("staging")).unwrap();
        let dst = memdb();
        import_read(&dst, &read1).unwrap();
        let dir2 = temp_dir("rt2");
        let b2 = dir2.join("b2.json");
        write_bundle(&dst, BackupSources::default(), &b2, BackupKind::Full).unwrap();
        let read2 = read_bundle(&b2, &dir2.join("staging")).unwrap();
        assert_eq!(spilled_rows(&read1, "tasks"), spilled_rows(&read2, "tasks"));
        assert_eq!(
            spilled_rows(&read1, "agent_events"),
            spilled_rows(&read2, "agent_events")
        );
        assert_eq!(read2.counts["agent_events"], 300);
        std::fs::remove_dir_all(dir1).ok();
        std::fs::remove_dir_all(dir2).ok();
    }

    #[test]
    fn life_tables_and_document_links_survive_backup_restore() {
        let src = memdb();
        seed_minimal(&src);
        src.with_conn(|c| {
            c.execute(
                "INSERT INTO life_items (id,name,normalized_name,category,aliases,note,created_at,updated_at) \
                 VALUES ('li-1','大米','大米','粮油','[]','普通袋装','2026-09-01T00:00:00Z','2026-11-03T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_events (id,event_type,title,description,occurred_at,merchant,source,created_at,updated_at) \
                 VALUES ('le-1','purchase','大米','','2026-11-03T00:00:00Z','某超市','manual','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_event_items (id,event_id,item_id,item_name_snapshot,quantity_value,quantity_unit,total_price_minor,currency,amount_scale,created_at,updated_at) \
                 VALUES ('lei-1','le-1','li-1','大米','5','kg',4800,'CNY',2,'2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            c.execute(
                "INSERT INTO life_document_links (id,owner_type,owner_id,document_ref,document_source,document_name,mime,byte_size,transfer_state,remote_ref,remote_source,created_at,updated_at) \
                 VALUES ('ld-1','event','le-1','asset-1','capture_asset','大米小票.jpg','image/jpeg',1024,'transferred','shelf-1','shelf_item','2026-11-16T00:00:00Z','2026-11-16T00:00:00Z')",
                [],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let dir = temp_dir("life-backup");
        let bundle = dir.join("backup.json");
        write_bundle(&src, BackupSources::default(), &bundle, BackupKind::Full).unwrap();
        let read = read_bundle(&bundle, &dir.join("staging")).unwrap();
        assert_eq!(read.counts["life_items"], 1);
        assert_eq!(read.counts["life_events"], 1);
        assert_eq!(read.counts["life_event_items"], 1);
        assert_eq!(read.counts["life_document_links"], 1);

        let dst = memdb();
        import_read(&dst, &read).unwrap();
        dst.with_conn(|c| {
            let occurred_at: String = c.query_row(
                "SELECT occurred_at FROM life_events WHERE id = 'le-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(occurred_at, "2026-11-03T00:00:00Z", "实际购买日期不能被创建时间替代");
            let total: i64 = c.query_row(
                "SELECT total_price_minor FROM life_event_items WHERE id = 'lei-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(total, 4800);
            let amount_scale: i64 = c.query_row(
                "SELECT amount_scale FROM life_event_items WHERE id = 'lei-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(amount_scale, 2);
            let link: (String, String, String, String) = c.query_row(
                "SELECT owner_id, transfer_state, remote_ref, remote_source FROM life_document_links WHERE id = 'ld-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            assert_eq!(
                link,
                (
                    "le-1".to_string(),
                    "transferred".to_string(),
                    "shelf-1".to_string(),
                    "shelf_item".to_string()
                )
            );
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn drop_target_order_survives_backup_restore() {
        // 历史库/旧备份里可能带重复 sort_order：备份→恢复必须原样保留，
        // 且恢复后的上下移动仍然生效（否则界面点了没反应）。
        let src = memdb();
        seed_minimal(&src);
        let dir = temp_dir("drop-order");
        src.with_conn(|c| {
            for (id, name, created) in [
                ("a", "A", "2026-01-01T00:00:01Z"),
                ("b", "B", "2026-01-01T00:00:02Z"),
                ("c", "C", "2026-01-01T00:00:03Z"),
            ] {
                c.execute(
                    "INSERT INTO shelf_drop_targets \
                     (id,name,path,sort_order,show_in_capsule,op_mode,conflict,created_at,updated_at) \
                     VALUES (?1,?2,?3,5,1,'copy','rename',?4,?4)",
                    rusqlite::params![id, name, dir.join(id).to_string_lossy(), created],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let bundle = dir.join("backup.json");
        write_bundle(&src, BackupSources::default(), &bundle, BackupKind::Full).unwrap();
        let read = read_bundle(&bundle, &dir.join("staging")).unwrap();
        assert_eq!(spilled_rows(&read, "shelf_drop_targets").len(), 3);

        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let order = |db: &Db| -> Vec<String> {
            crate::shelf::drop_targets::list(db)
                .unwrap()
                .into_iter()
                .map(|t| t.id)
                .collect()
        };
        assert_eq!(order(&dst), vec!["a", "b", "c"], "恢复后顺序与备份一致");
        let moved = crate::shelf::drop_targets::reorder(&dst, "c", "up").unwrap();
        assert_eq!(
            moved.into_iter().map(|t| t.id).collect::<Vec<_>>(),
            vec!["a", "c", "b"],
            "重复排序值在恢复后仍可正确调整"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn runs_watermarks_survive_roundtrip() {
        let src = memdb();
        src.with_conn(|c| {
            let now = now_iso();
            c.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,verified,transport_verified,homepage,note,config,adapter,icon,hidden,created_at,updated_at) VALUES ('codex','Codex','cli',1,1,1,'','','','','',0,?1,?1) ON CONFLICT(id) DO NOTHING",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at) VALUES ('s1','codex','ext','','running',?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO agent_runs (id,session_id,source_id,external_run_id,task_title,status,started_at,updated_at,last_ingest_seq,last_event_at) VALUES ('r1','s1','codex','ext-r','','waiting',?1,?1,987654321,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let (_, read, dir) = write_then_read(&src, BackupKind::Full);
        assert_eq!(
            spilled_rows(&read, "agent_runs")[0]["last_ingest_seq"],
            987654321i64
        );
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let seq: i64 = dst
            .with_conn(|c| {
                c.query_row(
                    "SELECT last_ingest_seq FROM agent_runs WHERE id = 'r1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(crate::error::AppError::from)
            })
            .unwrap();
        assert_eq!(seq, 987654321);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn backup_registry_covers_every_schema_table() {
        let db = memdb();
        let tables: Vec<String> = db
            .with_conn(|c| {
                let mut stmt = c.prepare(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            })
            .unwrap();
        let mut seen = HashSet::new();
        for table in &tables {
            let rule = table_rule(table).unwrap_or_else(|| {
                panic!(
                    "数据库表 {} 未在 BACKUP_TABLES 登记：新增用户数据表必须声明备份策略",
                    table
                )
            });
            assert!(seen.insert(rule.table), "备份注册表重复登记 {}", table);
            assert_eq!(
                is_extended_table(table),
                rule.extended,
                "{} 的 extended 标记与注册表不一致",
                table
            );
        }
        db.with_conn(|conn| {
            for &table in EXTENDED_TABLES {
                if !is_local_transient_table(table) {
                    let sql = generic_sql(table, BackupKind::Quick)?;
                    conn.prepare(&sql)?;
                }
            }
            Ok(())
        }).unwrap();
        for rule in BACKUP_TABLES {
            assert!(
                tables.iter().any(|t| t == rule.table),
                "备份注册表登记了不存在的表 {}",
                rule.table
            );
        }
    }

    fn seed_clipboard(db: &Db, root: &Path) {
        std::fs::create_dir_all(root.join("images")).unwrap();
        std::fs::create_dir_all(root.join("thumbs")).unwrap();
        let img = b"\x89PNG\r\n\x1a\nimage-bytes-12345";
        let thumb = b"\x89PNG\r\n\x1a\nthumb";
        std::fs::write(root.join("images/i1.png"), img).unwrap();
        std::fs::write(root.join("thumbs/i1.png"), thumb).unwrap();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i1','image','','','','hash-1',?1,'','',10,10,'[]',0,0,1,?2,?2)",
                rusqlite::params![img.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at) VALUES ('a1','i1','image','images/i1.png',?1,10,10,?2)",
                rusqlite::params![img.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at) VALUES ('a2','i1','thumb','thumbs/i1.png',?1,10,10,?2)",
                rusqlite::params![thumb.len() as i64, now],
            )?;
            c.execute(
                "INSERT INTO clipboard_groups (id,name,mode,status,favorite,pinned,created_at,updated_at) VALUES ('g1','组','manual','collecting',0,0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_group_items (group_id,item_id,position,origin,added_at) VALUES ('g1','i1',0,'manual',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_task_links (id,task_id,target_type,target_id,created_at) VALUES ('cl1','t1','item','i1',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_paste_jobs (id,group_id,target_title,target_exe,status,total,sent,started_at,message,remaining_items,restored) VALUES ('pj1','g1','','','completed',1,1,?1,'','[]',0)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at) VALUES ('w1','t1','现场','','manual',1,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO workspace_snapshot_items (id,snapshot_id,display_order,item_kind,display_name,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,window_class,window_title,restore_note,last_result,last_verification)
                 VALUES ('wi1','w1',0,'file','文件','','','','','','','C:/tmp/a.txt','','','','','','','','')",
                [],
            )?;
            c.execute(
                "INSERT INTO action_acks (event_id,acked_at) VALUES ('ev-1',?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_snapshot_links (id,snapshot_id,target_type,target_id,created_at) VALUES ('csl1','w1','item','i1',?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn full_bundle_packages_and_restores_clipboard_assets_and_modules() {
        let dir = temp_dir("clipboard-full");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let target = dir.join("full.json");
        let written = write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
        )
        .unwrap();
        assert_eq!(written.counts["clipboard_items"], 1);
        assert_eq!(written.counts["assets"], 2);
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        assert_eq!(read.assets.len(), 2);
        assert!(read.extended);
        assert_eq!(spilled_rows(&read, "workspace_snapshots")[0]["id"], "w1");
        assert_eq!(spilled_rows(&read, "action_acks")[0]["event_id"], "ev-1");
        assert_eq!(
            spilled_rows(&read, "clipboard_group_items")[0]["item_id"],
            "i1"
        );
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let restored_root = dir.join("clipboard-restored");
        assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
        assert_eq!(
            std::fs::read(restored_root.join("images/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 1);
        let link_task: String = dst
            .with_conn(|c| {
                c.query_row(
                    "SELECT task_id FROM clipboard_task_links WHERE id='cl1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(link_task, "t1");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_clipboard_bundle_requires_passphrase_and_roundtrips() {
        let dir = temp_dir("sealed-clipboard");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i2','text','SECRET-CLIP-BODY','','SECRET-PREVIEW','hash-2',16,'','',0,0,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok(())
        })
        .unwrap();
        let target = dir.join("sealed.json");
        write_bundle_sealed(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();

        // 落盘文件不含剪贴板正文/预览/哈希明文
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains("SECRET-CLIP-BODY"), "剪贴板正文不应明文落盘");
        assert!(!raw.contains("SECRET-PREVIEW"), "剪贴板预览不应明文落盘");
        assert!(!raw.contains("hash-2"), "剪贴板内容哈希不应明文落盘");
        let img_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"\x89PNG\r\n\x1a\nimage-bytes-12345");
        let thumb_b64 =
            base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nthumb");
        assert!(!raw.contains(&img_b64), "剪贴板原图不应以明文 Base64 落盘");
        assert!(!raw.contains(&thumb_b64), "剪贴板缩略图不应以明文 Base64 落盘");
        assert_eq!(bundle_meta(&target).unwrap()["clipboard_sealed"], true);
        assert_eq!(
            bundle_meta(&target).unwrap()["clipboard_assets_sealed"],
            true
        );

        // 缺口令 → 明确要求口令；错误口令 → 解密失败
        let err = read_bundle(&target, &dir.join("no-secret")).unwrap_err();
        assert!(matches!(err, AppError::PermissionRequired(_)));
        assert!(read_bundle_with_secret(&target, &dir.join("wrong"), Some("wrong passphrase"))
            .is_err());

        let read = read_bundle_with_secret(
            &target,
            &dir.join("ok"),
            Some("correct horse battery"),
        )
        .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r["text"] == "SECRET-CLIP-BODY"));
        // 资产分块在内存解密后按明文 SHA-256 校验暂存，恢复提交得到原始 PNG 字节
        assert_eq!(read.assets.len(), 2);
        let restored_root = dir.join("clipboard-restored");
        assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
        assert_eq!(
            std::fs::read(restored_root.join("images/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        assert_eq!(
            std::fs::read(restored_root.join("thumbs/i1.png")).unwrap(),
            b"\x89PNG\r\n\x1a\nthumb"
        );
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 2);

        // 不传口令的备份仍是原明文分块格式，读取行为不变
        let plain = dir.join("plain.json");
        write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &plain,
            BackupKind::Full,
        )
        .unwrap();
        assert_eq!(bundle_meta(&plain).unwrap()["clipboard_sealed"], false);
        assert_eq!(
            bundle_meta(&plain).unwrap()["clipboard_assets_sealed"],
            false
        );
        assert!(read_bundle(&plain, &dir.join("plain-read")).is_ok());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_clipboard_bundle_recovery_slot_unlocks_without_passphrase() {
        let dir = temp_dir("sealed-recovery");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                 VALUES ('i2','text','RECOVERY-BODY','','RECOVERY-PREVIEW','hash-2',16,'','',0,0,'[]',0,0,1,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok(())
        })
        .unwrap();
        let target = dir.join("with-recovery.json");
        let (_written, recovery) = write_bundle_sealed_with_recovery(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();
        let recovery = recovery.expect("with_recovery 必须返回恢复密钥");
        assert!(!recovery.trim().is_empty());

        // 恢复密钥只存在于返回值，不写入备份文件
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains(&recovery), "恢复密钥不应落盘");
        assert!(!raw.contains("RECOVERY-BODY"), "剪贴板正文不应明文落盘");
        let meta = bundle_meta(&target).unwrap();
        assert_eq!(meta["clipboard_sealed"], true);
        assert_eq!(meta["clipboard_recovery_slot"], true);

        // 缺口令与密钥 → 明确要求二者之一
        let err = read_bundle_with_secrets(&target, &dir.join("none"), None, None).unwrap_err();
        assert!(matches!(err, AppError::PermissionRequired(_)));

        // 只有恢复密钥可用；错误密钥失败
        assert!(read_bundle_with_secrets(&target, &dir.join("wrong"), None, Some("BAD-KEY"))
            .is_err());
        let read =
            read_bundle_with_secrets(&target, &dir.join("recovered"), None, Some(&recovery))
                .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r["text"] == "RECOVERY-BODY"));
        let dst = memdb();
        import_read(&dst, &read).unwrap();
        let count: i64 = dst
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 2);

        // 口令通道同一备份仍然可用
        let read_pw = read_bundle_with_secrets(
            &target,
            &dir.join("by-pass"),
            Some("correct horse battery"),
            None,
        )
        .unwrap();
        assert_eq!(spilled_rows(&read_pw, "clipboard_items").len(), 2);

        // 未请求恢复密钥的 sealed 备份不产出 slot，且不能靠恢复密钥解锁
        let plain_sealed = dir.join("plain-sealed.json");
        write_bundle_sealed(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &plain_sealed,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();
        assert_eq!(bundle_meta(&plain_sealed).unwrap()["clipboard_recovery_slot"], false);
        assert!(read_bundle_with_secrets(&plain_sealed, &dir.join("no-rc"), None, Some(&recovery))
            .is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_bundle_exports_portable_plaintext_from_encrypted_source() {
        let dir = temp_dir("sealed-portable");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        db.set_setting("clipboard_encrypt_history", serde_json::json!(true))
            .unwrap();
        let key = secure::cek(&db).unwrap();
        db.with_conn(|c| {
            let text =
                secure::encrypt_field(&key, &secure::item_field_aad("i1", "text"), "PORTABLE-BODY")
                    .unwrap();
            c.execute(
                "UPDATE clipboard_items SET text=?1, html=?2 WHERE id='i1'",
                rusqlite::params![
                    text,
                    secure::encrypt_field(&key, &secure::item_field_aad("i1", "html"), "")
                        .unwrap()
                ],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        // 原图按真实存储形态写成 CEK 容器
        let png = b"\x89PNG\r\n\x1a\nimage-bytes-12345";
        let container =
            secure::encrypt_bytes(&key, &secure::item_asset_aad("i1", "image"), png).unwrap();
        std::fs::write(root.join("images/i1.png"), &container).unwrap();

        let target = dir.join("portable.json");
        write_bundle_sealed(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();
        let raw = std::fs::read_to_string(&target).unwrap();
        assert!(!raw.contains("tdcl1:"), "备份不应保留本机 CEK 字段密文");
        let container_b64 =
            base64::engine::general_purpose::STANDARD.encode(&container);
        assert!(
            !raw.contains(&container_b64),
            "备份不应保留本机图片容器密文"
        );
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(png);
        assert!(!raw.contains(&png_b64), "图片字节必须封在 BEK 密文内");

        let read = read_bundle_with_secret(
            &target,
            &dir.join("portable-read"),
            Some("correct horse battery"),
        )
        .unwrap();
        let rows = spilled_rows(&read, "clipboard_items");
        assert_eq!(rows[0]["text"], "PORTABLE-BODY");
        assert_eq!(read.assets.len(), 2);
        assert_eq!(
            std::fs::read(&read.assets[0].path).unwrap(),
            b"\x89PNG\r\n\x1a\nimage-bytes-12345"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sealed_bundle_restores_into_encrypted_target_with_local_reencryption() {
        let dir = temp_dir("sealed-encrypted-target");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        db.with_conn(|c| {
            c.execute(
                "UPDATE clipboard_items SET text='PLAIN-RESTORE', preview='preview-restore', \
                 title='title-restore', source_app='app-restore', source_title='window-restore', \
                 file_paths='[\"C:/a.txt\"]' WHERE id='i1'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let target = dir.join("portable.json");
        write_bundle_sealed(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
            "correct horse battery",
        )
        .unwrap();

        let dest = memdb();
        dest.set_setting("clipboard_encrypt_history", serde_json::json!(true))
            .unwrap();
        let mut read = read_bundle_with_secret(
            &target,
            &dir.join("dest-read"),
            Some("correct horse battery"),
        )
        .unwrap();
        assert!(read.clipboard_sealed, "密封备份必须被识别为 sealed");
        assert_eq!(
            bundle_meta(&target).unwrap()["clipboard_migration_required"],
            false
        );
        normalize_clipboard_for_restore(&dest, &mut read).unwrap();

        // 1) 暂存行已按目标机 CEK 重加密，且解密回原文
        let rows = spilled_rows(&read, "clipboard_items");
        let stored = rows[0]["text"].as_str().unwrap();
        assert!(secure::is_encrypted_field(stored), "恢复暂存行必须已加密");
        assert_eq!(
            secure::decrypt_if_encrypted(
                &secure::item_field_aad("i1", "text"),
                stored
            )
            .unwrap(),
            "PLAIN-RESTORE"
        );
        for (field, plain) in [
            ("preview", "preview-restore"),
            ("title", "title-restore"),
            ("source_app", "app-restore"),
            ("source_title", "window-restore"),
            ("file_paths", "[\"C:/a.txt\"]"),
        ] {
            let stored = rows[0][field].as_str().unwrap();
            assert!(
                secure::is_encrypted_field(stored),
                "恢复暂存行的 {field} 必须已加密"
            );
            assert_eq!(
                secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), stored).unwrap(),
                plain
            );
        }
        // 2) 暂存图片已重写为目标机容器，字节可解密回原图
        let image = read
            .assets
            .iter()
            .find(|a| a.rel == "images/i1.png")
            .unwrap();
        let bytes = std::fs::read(&image.path).unwrap();
        assert!(secure::is_encrypted_blob(&bytes), "恢复暂存图片必须已加密");
        let plain = secure::decrypt_blob_if_encrypted(
            &secure::item_asset_aad("i1", "image"),
            &bytes,
        )
        .unwrap();
        assert_eq!(&plain[..], b"\x89PNG\r\n\x1a\nimage-bytes-12345");

        // 3) 导入目标库后字段保持密文，读取侧可解
        import_read(&dest, &read).unwrap();
        for (field, plain) in [
            ("text", "PLAIN-RESTORE"),
            ("preview", "preview-restore"),
            ("title", "title-restore"),
            ("source_app", "app-restore"),
            ("source_title", "window-restore"),
            ("file_paths", "[\"C:/a.txt\"]"),
        ] {
            let stored: String = dest
                .with_conn(|c| {
                    c.query_row(
                        &format!("SELECT {field} FROM clipboard_items WHERE id='i1'"),
                        [],
                        |r| r.get(0),
                    )
                    .map_err(AppError::from)
                })
                .unwrap();
            assert!(secure::is_encrypted_field(&stored), "{field} 导入后必须保持密文");
            assert_eq!(
                secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), &stored).unwrap(),
                plain
            );
        }
        let restored_root = dir.join("clipboard-restored");
        assert_eq!(commit_assets(&read.assets, &restored_root).unwrap(), 2);
        let restored = std::fs::read(restored_root.join("images/i1.png")).unwrap();
        assert!(secure::is_encrypted_blob(&restored));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn unsealed_legacy_bundle_is_migrated_into_encrypted_target() {
        let dir = temp_dir("legacy-plain-encrypted-target");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        db.with_conn(|c| {
            c.execute(
                "UPDATE clipboard_items SET text='LEGACY-BODY', preview='legacy-preview', \
                 title='legacy-title', source_app='legacy-app', source_title='legacy-window', \
                 file_paths='[\"C:/legacy.txt\"]' WHERE id='i1'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let source = dir.join("legacy-plain.json");
        write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &source,
            BackupKind::Full,
        )
        .unwrap();
        let meta = bundle_meta(&source).unwrap();
        assert_eq!(meta["clipboard_sealed"], false);
        assert_eq!(meta["clipboard_migration_required"], true);

        let dest = memdb();
        dest.set_setting("clipboard_encrypt_history", serde_json::json!(true))
            .unwrap();
        let mut read = read_bundle(&source, &dir.join("dest-read")).unwrap();
        assert!(!read.clipboard_sealed, "旧包必须被识别为未密封");

        // 旧明文包导入加密目标：正文与图片在提交前完成一次性迁移。
        let report = normalize_clipboard_for_restore(&dest, &mut read).unwrap();
        assert!(report.encrypted);
        assert_eq!(report.rows, 1);
        assert_eq!(report.assets, 2);

        let rows = spilled_rows(&read, "clipboard_items");
        for (field, plain) in [
            ("text", "LEGACY-BODY"),
            ("preview", "legacy-preview"),
            ("title", "legacy-title"),
            ("source_app", "legacy-app"),
            ("source_title", "legacy-window"),
            ("file_paths", "[\"C:/legacy.txt\"]"),
        ] {
            let stored = rows[0][field].as_str().unwrap();
            assert!(
                secure::is_encrypted_field(stored),
                "旧明文包的 {field} 必须在导入前迁移为密文"
            );
            assert_eq!(
                secure::decrypt_if_encrypted(&secure::item_field_aad("i1", field), stored).unwrap(),
                plain
            );
        }

        let image = read
            .assets
            .iter()
            .find(|a| a.rel == "images/i1.png")
            .unwrap();
        let bytes = std::fs::read(&image.path).unwrap();
        assert!(secure::is_encrypted_blob(&bytes), "旧明文图片必须迁移为 CEK 容器");
        let plain = secure::decrypt_blob_if_encrypted(
            &secure::item_asset_aad("i1", "image"),
            &bytes,
        )
        .unwrap();
        assert_eq!(&plain[..], b"\x89PNG\r\n\x1a\nimage-bytes-12345");

        import_read(&dest, &read).unwrap();
        let stored: String = dest
            .with_conn(|c| {
                c.query_row("SELECT text FROM clipboard_items WHERE id='i1'", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)
            })
            .unwrap();
        assert!(secure::is_encrypted_field(&stored), "导入后正文必须保持密文");
        assert_eq!(
            secure::decrypt_if_encrypted(&secure::item_field_aad("i1", "text"), &stored).unwrap(),
            "LEGACY-BODY"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn quick_and_full_bundles_include_all_voice_tables_and_assets() {
        let dir = temp_dir("voice-assets");
        let data_dir = dir.join("appdata");
        let voice_root = data_dir.join("audio").join("voice-packs");
        std::fs::create_dir_all(&voice_root).unwrap();
        let bytes = b"self-contained voice asset bytes";
        let sha = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let rel = format!("{sha}.mp3");
        std::fs::write(voice_root.join(&rel), bytes).unwrap();

        let db = memdb();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('00000000-0000-0000-0000-000000000004','默认',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('asset-v',?1,'audio/mpeg',1000,?2,?3)",
                rusqlite::params![sha, bytes.len() as i64, now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('00000000-0000-0000-0000-000000000004','asset-v','done.mp3',?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('00000000-0000-0000-0000-000000000004','agent_done','asset-v')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        db.set_setting(
            "tts_voice_pack_id",
            serde_json::json!("00000000-0000-0000-0000-000000000004"),
        )
        .unwrap();
        db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
            .unwrap();
        db.set_setting("tts_voice_route", serde_json::json!("custom"))
            .unwrap();

        for kind in [BackupKind::Quick, BackupKind::Full] {
            let bundle = dir.join(format!("voice-{}.jsonl", kind.as_str()));
            let written = write_bundle(
                &db,
                BackupSources {
                    data_dir: Some(&data_dir),
                    ..Default::default()
                },
                &bundle,
                kind,
            )
            .unwrap();
            assert_eq!(written.counts["voice_assets"], 1);
            assert_eq!(written.counts["voice_asset_bytes"], bytes.len() as i64);
            let staging = dir.join(format!("staging-{}", kind.as_str()));
            let read = read_bundle(&bundle, &staging).unwrap();
            assert!(read
                .assets
                .iter()
                .any(|asset| asset.rel == format!("voice/{rel}")));
            assert_eq!(
                read.data["settings"]["tts_voice_pack_id"],
                "00000000-0000-0000-0000-000000000004"
            );
            assert_eq!(read.data["settings"]["tts_voice_pack_enabled"], true);
            assert_eq!(read.data["settings"]["tts_voice_route"], "custom");
            data::validate_bundle(&db, &read.data, &read.rows_dir).unwrap();
            let staged_voice = read
                .assets
                .iter()
                .find(|asset| asset.rel == format!("voice/{rel}"))
                .expect("备份应包含语音资产");
            assert_eq!(std::fs::read(&staged_voice.path).unwrap(), bytes);
        }

        assert!(safe_asset_rel(&format!("voice/{rel}")).is_ok());
        assert!(safe_asset_rel(&format!("voice/{}.MP3", "a".repeat(64))).is_err());
        assert!(safe_asset_rel(&format!("voice/{}.mp3/extra", "a".repeat(64))).is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn full_bundle_fails_when_referenced_asset_is_missing() {
        let dir = temp_dir("clipboard-missing");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        std::fs::remove_file(root.join("thumbs/i1.png")).unwrap();
        let target = dir.join("full.json");
        let err = write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("剪贴板资产缺失"),
            "实际错误: {}",
            err
        );
        assert!(!target.exists(), "失败不得留下不完整备份");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn tampered_asset_is_rejected_even_with_recomputed_integrity() {
        let dir = temp_dir("asset-tamper");
        let root = dir.join("clipboard");
        let db = memdb();
        seed_clipboard(&db, &root);
        let target = dir.join("full.json");
        write_bundle(
            &db,
            BackupSources {
                archive_dir: None,
                clipboard_dir: Some(&root),
                shelf_dir: None,
                data_dir: None,
            },
            &target,
            BackupKind::Full,
        )
        .unwrap();
        let bad = dir.join("bad.json");
        rewrite_lines(&target, &bad, |lines| {
            for line in lines.iter_mut() {
                if line.get("record").and_then(|v| v.as_str()) == Some("asset")
                    && line.get("path").and_then(|v| v.as_str()) == Some("images/i1.png")
                {
                    line["data"] = json!("AAAA");
                    break;
                }
            }
        });
        let err = read_bundle(&bad, &dir.join("staging")).unwrap_err();
        assert!(
            err.to_string().contains("剪贴板资产") && err.to_string().contains("校验"),
            "实际错误: {}",
            err
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn legacy_restore_preserves_clipboard_and_workspace_modules() {
        let db = memdb();
        let root = temp_dir("legacy-preserve");
        seed_clipboard(&db, &root);
        // 旧版 JSON：只有任务/Agent 等旧表，没有扩展模块键
        let data = json!({
            "app": "task-dock",
            "version": 5,
            "exported_at": now_iso(),
            "tasks": [{
                "id": "t1", "title": "任务-新", "description": "", "priority": 2,
                "status": "pending", "category": "", "tags": "[]", "due_at": null,
                "remind_at": null, "advance_minutes": 0, "recurrence_rule_id": null,
                "created_at": now_iso(), "updated_at": now_iso(), "completed_at": null
            }],
            "recurrence_rules": [], "task_reminders": [], "task_agent_links": [],
            "task_categories": [], "agent_sources": [], "agent_instances": [],
            "agent_sessions": [], "agent_runs": [], "agent_events": [],
            "notification_history": [], "navigation_targets": [],
            "task_navigation_targets": [], "navigation_log": [], "settings": {}
        });
        data::import_value(&db, &data).unwrap();
        let (items, links, snapshots, ws_task): (i64, i64, i64, Option<String>) = db
            .with_conn(|c| {
                Ok((
                    c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))?,
                    c.query_row("SELECT COUNT(*) FROM clipboard_task_links", [], |r| {
                        r.get(0)
                    })?,
                    c.query_row("SELECT COUNT(*) FROM workspace_snapshots", [], |r| r.get(0))?,
                    c.query_row(
                        "SELECT task_id FROM workspace_snapshots WHERE id='w1'",
                        [],
                        |r| r.get(0),
                    )?,
                ))
            })
            .unwrap();
        assert_eq!(items, 1, "旧备份恢复不得删除剪贴板历史");
        assert_eq!(links, 1, "任务仍存在时关联必须恢复");
        assert_eq!(snapshots, 1, "旧备份恢复不得删除工作现场");
        assert_eq!(ws_task.as_deref(), Some("t1"), "工作现场任务关联必须恢复");
        let title: String = db
            .with_conn(|c| {
                c.query_row("SELECT title FROM tasks WHERE id='t1'", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(title, "任务-新");
        std::fs::remove_dir_all(root).ok();
    }

    // ── 大规模端到端验收 ──────────────────────────────────────────────
    // 100k 事件 / 10k 通知 / 5k 剪贴板条目 / 250 张真实 PNG（500 个资产）/ 100 个工作现场/
    // 真实归档与完整设置；备份后通过 restore_bundle 做一次完整恢复并逐项比对。
    // 默认跳过（不拖慢常规测试门禁），仅在显式开启时真实执行（建议 Release，测量才有意义）：
    //   $env:TASK_DOCK_SCALE_TEST="1"
    //   cargo test --release --lib commands::backup::tests::full_backup_100k_events_10k_notifications_roundtrip -- --nocapture
    const SCALE_SOURCE: &str = "scale-agent";
    const SCALE_EVENTS: i64 = 100_000;
    const SCALE_NOTIFICATIONS: i64 = 10_000;
    const SCALE_CLIP_ITEMS: i64 = 5_000;
    const SCALE_IMAGES: usize = 250;
    const SCALE_WORKSPACES: i64 = 100;
    const SCALE_SECRET: &str = "SCALE-SECRET-TOKEN-DO-NOT-EXPORT-7f3a";
    const TARGET_LOCAL_TOKEN: &str = "TARGET-LOCAL-TOKEN-KEEP-ME";

    struct ScaleSeed {
        image_rels: Vec<String>,
        archive_names: Vec<String>,
        settings: Vec<(String, serde_json::Value)>,
    }

    fn seed_full_scale(db: &Db, clipboard_root: &Path, archive_root: &Path) -> ScaleSeed {
        std::fs::create_dir_all(clipboard_root.join("images")).unwrap();
        std::fs::create_dir_all(clipboard_root.join("thumbs")).unwrap();
        std::fs::create_dir_all(archive_root).unwrap();

        let mut image_rels = Vec::with_capacity(SCALE_IMAGES * 2);
        for i in 0..SCALE_IMAGES {
            let mut rgba = vec![0u8; 96 * 96 * 4];
            for (px, px4) in rgba.chunks_exact_mut(4).enumerate() {
                let x = (px % 96) as u8;
                let y = (px / 96) as u8;
                px4[0] = x.wrapping_mul(3).wrapping_add(i as u8);
                px4[1] = y.wrapping_mul(5).wrapping_add((i * 2) as u8);
                px4[2] = x ^ y;
                px4[3] = 255;
            }
            let png = crate::clipboard::image::encode_png(&rgba, 96, 96).unwrap();
            let img_rel = format!("images/img-{i:03}.png");
            std::fs::write(clipboard_root.join(&img_rel), &png).unwrap();

            let mut thumb_rgba = vec![0u8; 32 * 32 * 4];
            for (px, px4) in thumb_rgba.chunks_exact_mut(4).enumerate() {
                let x = (px % 32) as u8;
                let y = (px / 32) as u8;
                px4[0] = x.wrapping_add(i as u8);
                px4[1] = y;
                px4[2] = (x ^ y).wrapping_add(1);
                px4[3] = 255;
            }
            let thumb = crate::clipboard::image::encode_png(&thumb_rgba, 32, 32).unwrap();
            let thumb_rel = format!("thumbs/img-{i:03}.png");
            std::fs::write(clipboard_root.join(&thumb_rel), &thumb).unwrap();

            image_rels.push(img_rel);
            image_rels.push(thumb_rel);
        }

        let mut archive_names = Vec::new();
        for (a, day) in [(0usize, 29u32), (1usize, 28u32)] {
            let name = format!("events-2026-10-{day:02}.jsonl");
            let file = File::create(archive_root.join(&name)).unwrap();
            let mut out = BufWriter::new(file);
            for i in 0..40_000 {
                writeln!(
                    out,
                    "{{\"id\":\"arch-{a}-{i}\",\"state\":\"completed\",\"seq\":{i}}}"
                )
                .unwrap();
            }
            out.flush().unwrap();
            archive_names.push(name);
        }

        let settings: Vec<(String, serde_json::Value)> = vec![
            ("theme", json!("dark")),
            ("mode", json!("compact")),
            ("material", json!("solid")),
            ("auto_backup", json!(false)),
            ("backup_retain_days", json!(30)),
            ("clipboard_enabled", json!(true)),
            ("clipboard_retention_days", json!(90)),
            ("clipboard_max_items", json!(5_000)),
            ("clipboard_max_storage_mb", json!(1_024)),
            ("workspace_enabled", json!(true)),
            ("actions_enabled", json!(true)),
            ("notify_agent", json!(false)),
            ("http_port", json!(47_654)),
            ("nav_prefer_focus", json!(false)),
            (
                "window_rect",
                json!({"x": 10, "y": 20, "width": 1280, "height": 800}),
            ),
            ("snap_state", json!({"edge": "right", "offset": 12})),
            ("nav_window_memory", json!({"nav-000": {"x": 1, "y": 2}})),
            ("autostart", json!(true)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();

        db.with_conn(|c| {
            let now = now_iso();
            let tx = c.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO agent_sources (id,display_name,kind,enabled,verified,transport_verified,homepage,note,config,adapter,icon,hidden,last_event_at,created_at,updated_at)
                 VALUES (?1,?2,'transport',1,1,1,'','','{}','scale','',0,?3,?3,?3)",
                rusqlite::params![SCALE_SOURCE, "Scale Agent", now],
            )?;
            tx.execute(
                "INSERT INTO agent_instances (id,source_id,instance_key,display_name,exe_path,first_seen_at,last_seen_at,meta)
                 VALUES ('scale-inst',?1,'inst-key','Scale Instance','',?2,?2,'{}')",
                rusqlite::params![SCALE_SOURCE, now],
            )?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_sessions (id,source_id,external_id,title,status,first_seen_at,last_seen_at,last_run_id,instance_id)
                     VALUES (?1,?2,?3,?4,?5,?6,?6,NULL,'scale-inst')",
                )?;
                for i in 0..10i64 {
                    stmt.execute(rusqlite::params![
                        format!("s-{i}"),
                        SCALE_SOURCE,
                        format!("ext-s-{i}"),
                        format!("规模会话 {i}"),
                        if i == 0 { "running" } else { "idle" },
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_runs (id,session_id,source_id,external_run_id,task_title,status,started_at,updated_at,ended_at,pending_items,meta,instance_id,parent_run_id,last_ingest_seq,last_event_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?7,NULL,'[]','{}','scale-inst',NULL,?8,?7)",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("r-{i:03}"),
                        format!("s-{}", i % 10),
                        SCALE_SOURCE,
                        format!("ext-r-{i:03}"),
                        format!("规模轮次 {i}"),
                        if i == 99 { "running" } else { "completed" },
                        now,
                        (i + 1) * 1_000,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO agent_events (id,source_id,session_external_id,run_external_id,event_type,state,message,received_at,schema_version,event_id,instance_id,parent_run_id,occurred_at,transport,evidence_type,confidence,dedupe_key,ingest_seq)
                     VALUES (?1,'scale-agent',?2,?3,'status',?4,'progress',?5,2,?1,'scale-inst',NULL,?5,'http','observed',1.0,?1,?6)",
                )?;
                for i in 0..SCALE_EVENTS {
                    let seq = i + 1;
                    stmt.execute(rusqlite::params![
                        format!("ev-{i:06}"),
                        format!("ext-s-{}", i % 10),
                        format!("ext-r-{:03}", i % 100),
                        if seq % 3 == 0 { "completed" } else { "running" },
                        now,
                        seq,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO notification_history (id,kind,title,body,ref_type,ref_id,occurrence,is_read,created_at)
                     VALUES (?1,'scale','规模验收通知','',NULL,NULL,NULL,?2,?3)",
                )?;
                for i in 0..SCALE_NOTIFICATIONS {
                    stmt.execute(rusqlite::params![format!("nt-{i:05}"), i % 2, now])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_categories (id,name,color,sort_order,created_at)
                     VALUES (?1,?2,'#6366f1',?3,?4)",
                )?;
                for i in 0..10 {
                    stmt.execute(rusqlite::params![
                        format!("cat-{i}"),
                        format!("分类 {i}"),
                        i,
                        now
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO recurrence_rules (id,freq,interval,by_weekday,by_monthday,until,anchor,created_at)
                     VALUES (?1,'daily',1,'[]',NULL,NULL,'',?2)",
                )?;
                for i in 0..10 {
                    stmt.execute(rusqlite::params![format!("rr-{i}"), now])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO tasks (id,title,description,priority,status,category,tags,due_at,remind_at,advance_minutes,recurrence_rule_id,created_at,updated_at,completed_at)
                     VALUES (?1,?2,'',?3,?4,?5,'[]',?6,NULL,0,?7,?8,?8,?9)",
                )?;
                for i in 0..1_000i64 {
                    let completed = i % 10 == 0;
                    stmt.execute(rusqlite::params![
                        format!("t-{i:04}"),
                        format!("规模任务 {i}"),
                        i % 4,
                        if completed { "completed" } else { "pending" },
                        format!("cat-{}", i % 10),
                        format!("2026-11-{:02}T09:00:00+00:00", (i % 28) + 1),
                        format!("rr-{}", i % 10),
                        now,
                        if completed { Some(now.clone()) } else { None },
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_reminders (id,task_id,remind_at,occurrence,kind,fired,fired_at)
                     VALUES (?1,?2,?3,?4,'due',?5,?6)",
                )?;
                for i in 0..200i64 {
                    stmt.execute(rusqlite::params![
                        format!("rem-{i:03}"),
                        format!("t-{i:04}"),
                        format!("2026-11-{:02}T10:00:00+00:00", (i % 28) + 1),
                        format!("occ-{i}"),
                        i % 2,
                        if i % 2 == 0 { Some(now.clone()) } else { None },
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_agent_links (id,task_id,source_id,session_external_id,run_external_id,created_at,origin)
                     VALUES (?1,?2,'scale-agent',?3,?4,?5,'user')",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("tal-{i:03}"),
                        format!("t-{i:04}"),
                        format!("ext-s-{}", i % 10),
                        format!("ext-r-{i:03}"),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO navigation_targets (id,display_name,target_type,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,icon,category,favorite,hidden,last_used_at,use_count,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,'','','',?6,?7,?8,?9,'','','',0,0,?10,0,?10,?10)",
                )?;
                for i in 0..100i64 {
                    let (kind, app_key, exe, url, path, src, sess) = match i % 5 {
                        0 => (
                            "url",
                            format!("https://example.com/{i}"),
                            String::new(),
                            format!("https://example.com/{i}"),
                            String::new(),
                            String::new(),
                            String::new(),
                        ),
                        1 => (
                            "file",
                            format!("c:/scale/file-{i}.txt"),
                            String::new(),
                            String::new(),
                            format!("C:/scale/file-{i}.txt"),
                            String::new(),
                            String::new(),
                        ),
                        2 => (
                            "directory",
                            format!("c:/scale/dir-{i}"),
                            String::new(),
                            String::new(),
                            format!("C:/scale/dir-{i}"),
                            String::new(),
                            String::new(),
                        ),
                        3 => (
                            "application",
                            format!("c:/apps/app-{i}.exe"),
                            format!("C:/Apps/app-{i}.exe"),
                            String::new(),
                            String::new(),
                            String::new(),
                            String::new(),
                        ),
                        _ => (
                            "agent_session",
                            format!("scale-agent/ext-s-{}", i % 10),
                            String::new(),
                            String::new(),
                            String::new(),
                            SCALE_SOURCE.to_string(),
                            format!("ext-s-{}", i % 10),
                        ),
                    };
                    stmt.execute(rusqlite::params![
                        format!("nav-{i:03}"),
                        format!("目标 {i}"),
                        kind,
                        app_key,
                        exe,
                        url,
                        path,
                        src,
                        sess,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO task_navigation_targets (id,task_id,target_id,display_order,is_default,launch_behavior,created_at,window_identity,window_fallback)
                     VALUES (?1,?2,?3,0,?4,'default',?5,NULL,'reselect')",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("tnt-{i:03}"),
                        format!("t-{:04}", i + 100),
                        format!("nav-{i:03}"),
                        (i == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO navigation_log (id,target_id,target_name,requested_action,actual_action,success,fallback_used,reason,verification_level,created_at)
                     VALUES (?1,?2,?3,'launch','launch',1,0,'','observed',?4)",
                )?;
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![
                        format!("nl-{i:04}"),
                        format!("nav-{:03}", i % 100),
                        format!("目标 {}", i % 100),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,image_width,image_height,file_paths,favorite,pinned,copy_count,created_at,last_seen_at)
                     VALUES (?1,?2,?3,'',?4,?5,?6,'scale','Scale App',?7,?8,'[]',?9,?10,1,?11,?11)",
                )?;
                for i in 0..SCALE_CLIP_ITEMS {
                    let image = (i as usize) < SCALE_IMAGES;
                    let (kind, text, preview, width, height, byte_size) = if image {
                        let idx = i as usize;
                        let size = std::fs::metadata(
                            clipboard_root.join(format!("images/img-{idx:03}.png")),
                        )
                        .unwrap()
                        .len() as i64;
                        (
                            "image",
                            String::new(),
                            format!("[image {idx}]"),
                            Some(96i64),
                            Some(96i64),
                            size,
                        )
                    } else {
                        let text = format!(
                            "剪贴板文本 {i} 真实内容用于规模验收 {}",
                            "x".repeat(40)
                        );
                        let byte_size = text.len() as i64;
                        (
                            "text",
                            text.clone(),
                            text.chars().take(40).collect::<String>(),
                            None,
                            None,
                            byte_size,
                        )
                    };
                    stmt.execute(rusqlite::params![
                        format!("c-{i:04}"),
                        kind,
                        text,
                        preview,
                        format!("hash-{i:05}"),
                        byte_size,
                        width,
                        height,
                        (i % 100 == 0) as i64,
                        (i % 137 == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_assets (id,item_id,role,path,byte_size,width,height,created_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                )?;
                for idx in 0..SCALE_IMAGES {
                    let item = format!("c-{idx:04}");
                    let img_rel = format!("images/img-{idx:03}.png");
                    let thumb_rel = format!("thumbs/img-{idx:03}.png");
                    let img_size = std::fs::metadata(clipboard_root.join(&img_rel))
                        .unwrap()
                        .len() as i64;
                    let thumb_size = std::fs::metadata(clipboard_root.join(&thumb_rel))
                        .unwrap()
                        .len() as i64;
                    stmt.execute(rusqlite::params![
                        format!("ca-img-{idx:03}"),
                        &item,
                        "image",
                        &img_rel,
                        img_size,
                        96i64,
                        96i64,
                        now,
                    ])?;
                    stmt.execute(rusqlite::params![
                        format!("ca-thumb-{idx:03}"),
                        &item,
                        "thumb",
                        &thumb_rel,
                        thumb_size,
                        32i64,
                        32i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_groups (id,name,mode,status,favorite,pinned,created_at,updated_at,closed_at)
                     VALUES (?1,?2,'manual','closed',?3,0,?4,?4,?4)",
                )?;
                for i in 0..50i64 {
                    stmt.execute(rusqlite::params![
                        format!("g-{i:03}"),
                        format!("分组 {i}"),
                        (i % 5 == 0) as i64,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_group_items (group_id,item_id,position,origin,added_at)
                     VALUES (?1,?2,?3,'manual',?4)",
                )?;
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![
                        format!("g-{:03}", i / 10),
                        format!("c-{i:04}"),
                        i % 10,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_task_links (id,task_id,target_type,target_id,created_at)
                     VALUES (?1,?2,?3,?4,?5)",
                )?;
                for i in 0..100i64 {
                    let (target_type, target_id) = if i < 50 {
                        ("group", format!("g-{i:03}"))
                    } else {
                        ("item", format!("c-{:04}", i - 50))
                    };
                    stmt.execute(rusqlite::params![
                        format!("ctl-{i:03}"),
                        format!("t-{:04}", i + 200),
                        target_type,
                        target_id,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_paste_jobs (id,group_id,target_title,target_exe,status,total,sent,started_at,ended_at,message,remaining_items,restored)
                     VALUES (?1,?2,'目标窗口','target.exe','done',4,4,?3,?3,'','[]',0)",
                )?;
                for i in 0..100i64 {
                    stmt.execute(rusqlite::params![
                        format!("pj-{i:03}"),
                        format!("g-{:03}", i % 50),
                        now,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO workspace_snapshots (id,task_id,name,note,source,item_count,created_at,updated_at,last_restored_at,restore_count)
                     VALUES (?1,?2,?3,'','task',4,?4,?4,?4,?5)",
                )?;
                for i in 0..SCALE_WORKSPACES {
                    stmt.execute(rusqlite::params![
                        format!("ws-{i:03}"),
                        format!("t-{:04}", i + 300),
                        format!("工作现场 {i}"),
                        now,
                        i,
                    ])?;
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO workspace_snapshot_items (id,snapshot_id,display_order,item_kind,display_name,target_id,app_key,exe_path,launch_args,working_dir,app_user_model_id,url,path,agent_source_id,agent_session_id,window_title_hint,window_class,window_title,restore_note,last_result,last_verification,last_restored_at)
                     VALUES (?1,?2,?3,?4,?5,?6,'','','','','',?7,?8,'','','','','','','','observed',?9)",
                )?;
                for i in 0..SCALE_WORKSPACES {
                    for j in 0..4i64 {
                        let nav = format!("nav-{:03}", (i * 4 + j) % 100);
                        let (kind, url, path) = match j {
                            0 => ("application", String::new(), String::new()),
                            1 => ("url", format!("https://example.com/ws/{i}/{j}"), String::new()),
                            2 => (
                                "file",
                                String::new(),
                                format!("C:/scale/ws/{i}/file-{j}.txt"),
                            ),
                            _ => ("directory", String::new(), format!("C:/scale/ws/{i}/dir-{j}")),
                        };
                        stmt.execute(rusqlite::params![
                            format!("wsi-{i:03}-{j}"),
                            format!("ws-{i:03}"),
                            j,
                            kind,
                            format!("现场项 {i}-{j}"),
                            nav,
                            url,
                            path,
                            now,
                        ])?;
                    }
                }
            }
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO clipboard_snapshot_links (id,snapshot_id,target_type,target_id,created_at)
                     VALUES (?1,?2,?3,?4,?5)",
                )?;
                for i in 0..100i64 {
                    let (target_type, target_id) = if i < 50 {
                        ("item", format!("c-{i:04}"))
                    } else {
                        ("group", format!("g-{:03}", i - 50))
                    };
                    stmt.execute(rusqlite::params![
                        format!("csl-{i:03}"),
                        format!("ws-{i:03}"),
                        target_type,
                        target_id,
                        now,
                    ])?;
                }
            }
            {
                let mut stmt =
                    tx.prepare("INSERT INTO action_acks (event_id,acked_at) VALUES (?1,?2)")?;
                // 不与 agent_events 的 ev-* 撞 ID：导入后的 origin 回填会把事件级
                // ack 展开成 run: 级 ack，撞 ID 会让「恢复后行数一致」断言失真。
                for i in 0..500i64 {
                    stmt.execute(rusqlite::params![format!("ack-{i:06}"), now])?;
                }
            }
            for (k, v) in &settings {
                tx.execute(
                    "INSERT INTO application_settings (key,value,updated_at) VALUES (?1,?2,?3)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    rusqlite::params![k, serde_json::to_string(v).expect("设置序列化"), now],
                )?;
            }
            tx.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('http_token',?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![format!("\"{}\"", SCALE_SECRET), now],
            )?;
            tx.commit()?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        ScaleSeed {
            image_rels,
            archive_names,
            settings,
        }
    }

    fn seed_restore_target(db: &Db, clipboard_root: &Path) {
        std::fs::create_dir_all(clipboard_root.join("images")).unwrap();
        // 无资产表引用的旧文件：恢复提交时必须被同路径的新资产原子替换
        std::fs::write(clipboard_root.join("images/img-000.png"), b"STALE-IMAGE").unwrap();
        db.with_conn(|c| {
            let now = now_iso();
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('orig-task','原始任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO clipboard_items (id,kind,text,html,preview,content_hash,byte_size,source_app,source_title,file_paths,created_at,last_seen_at)
                 VALUES ('target-item','text','本机旧内容','','旧内容','target-hash',12,'','','[]',?1,?1)",
                rusqlite::params![now],
            )?;
            c.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('http_token',?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![format!("\"{}\"", TARGET_LOCAL_TOKEN), now],
            )?;
            c.execute(
                "INSERT INTO application_settings (key,value,updated_at) VALUES ('theme','\"light\"',?1)
                 ON CONFLICT(key) DO UPDATE SET value = '\"light\"', updated_at = excluded.updated_at",
                rusqlite::params![now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[derive(Default, Serialize, Clone)]
    struct LatencyStats {
        n: usize,
        p50_us: u64,
        p95_us: u64,
        p99_us: u64,
        max_us: u64,
        errors: usize,
    }

    struct MonitorOutput {
        stats: LatencyStats,
        max_ws: usize,
    }

    struct MonitorHandle {
        stop: Arc<AtomicBool>,
        handle: Option<JoinHandle<MonitorOutput>>,
    }

    fn percentile(sorted: &[u64], p: f64) -> u64 {
        if sorted.is_empty() {
            return 0;
        }
        let idx = (((sorted.len() - 1) as f64) * p).round() as usize;
        sorted[idx.min(sorted.len() - 1)]
    }

    fn mem_snapshot() -> (usize, usize) {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::ProcessStatus::{
                GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
            };
            use windows_sys::Win32::System::Threading::GetCurrentProcess;
            let mut counters = PROCESS_MEMORY_COUNTERS {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                ..Default::default()
            };
            if GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) != 0 {
                return (counters.WorkingSetSize, counters.PeakWorkingSetSize);
            }
            (0, 0)
        }
        #[cfg(not(windows))]
        {
            (0, 0)
        }
    }

    impl MonitorHandle {
        fn start(db: Arc<Db>) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let handle = std::thread::spawn(move || {
                let baseline_ws = mem_snapshot().0;
                let mut max_ws = baseline_ws;
                let mut samples: Vec<u64> = Vec::new();
                let mut errors = 0usize;
                while !flag.load(AtomicOrdering::Relaxed) {
                    let (ws, _) = mem_snapshot();
                    max_ws = max_ws.max(ws);
                    let started = Instant::now();
                    let query = db.with_read(|c| {
                        c.query_row(
                            "SELECT COUNT(*) FROM tasks WHERE status='pending'",
                            [],
                            |r| r.get::<_, i64>(0),
                        )
                        .map_err(AppError::from)
                    });
                    match query {
                        Ok(_) => samples.push(started.elapsed().as_micros() as u64),
                        Err(_) => errors += 1,
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let mut stats = LatencyStats {
                    n: samples.len(),
                    errors,
                    ..Default::default()
                };
                if !samples.is_empty() {
                    samples.sort_unstable();
                    stats.p50_us = percentile(&samples, 0.50);
                    stats.p95_us = percentile(&samples, 0.95);
                    stats.p99_us = percentile(&samples, 0.99);
                    stats.max_us = *samples.last().unwrap();
                }
                MonitorOutput { stats, max_ws }
            });
            Self {
                stop,
                handle: Some(handle),
            }
        }

        fn stop(mut self) -> MonitorOutput {
            self.stop.store(true, AtomicOrdering::Relaxed);
            self.handle.take().unwrap().join().unwrap()
        }
    }

    fn query_i64(db: &Db, sql: &str) -> i64 {
        db.with_read(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    fn expect_str0(db: &Db, sql: &str) -> String {
        db.with_read(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    fn expect_str1(db: &Db, sql: &str, p: &str) -> String {
        db.with_read(|c| c.query_row(sql, [p], |r| r.get(0)).map_err(AppError::from))
            .unwrap()
    }

    fn query_setting(db: &Db, key: &str) -> Option<serde_json::Value> {
        db.with_read(|c| {
            Ok(c.query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                [key],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok()))
        })
        .unwrap()
    }

    fn file_contains_line(path: &Path, needle: &str) -> bool {
        let file = File::open(path).expect("打开备份文件");
        BufReader::new(file)
            .lines()
            .any(|line| line.map(|l| l.contains(needle)).unwrap_or(false))
    }

    #[test]
    fn continuity_tables_roundtrip_full_and_quick() {
        use crate::commands::project_workspace::workspace_project_save_impl;

        let db = memdb();
        let project = workspace_project_save_impl(
            &db,
            None,
            "连续性备份".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap();
        let chapter = uuid::Uuid::new_v4().to_string();
        let run = uuid::Uuid::new_v4().to_string();
        let finding = uuid::Uuid::new_v4().to_string();
        let evidence = uuid::Uuid::new_v4().to_string();
        let history = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_chapters
                    (id, project_id, volume_id, title, content, word_count, sort_order,
                     created_at, updated_at)
                 VALUES (?1, ?2, NULL, '第一章', '', 0, 0, ?3, ?3)",
                params![chapter, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_runs
                    (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                     status, findings_total, new_count, stale_count, error, started_at,
                     ended_at, created_at)
                 VALUES (?1, ?2, 'book', NULL, '全书',
                         '[\"thread.resolved_without_actual\"]', 'deterministic', 'completed',
                         1, 1, 0, '', ?3, ?3, ?3)",
                params![run, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_findings
                    (id, project_id, rule_id, rule_version, rule_title, source, severity,
                     confidence, title, explanation, target_type, target_id, target_label,
                     scope_chapter_id, scope_scene_id, status, fingerprint, first_seen_at,
                     last_seen_at, status_reason, created_at, updated_at)
                 VALUES (?1, ?2, 'thread.resolved_without_actual', 1,
                         '已回收线索缺少实际位置', 'deterministic', 'high', 0.95,
                         '线索缺少实际位置', '规则检出', 'thread', 't1', '铜钥匙',
                         NULL, NULL, 'accepted', 'fp-backup', ?3, ?3, '作者确认', ?3, ?3)",
                params![finding, project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_finding_evidence
                    (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt,
                     created_at)
                 VALUES (?1, ?2, ?3, 'chapter', ?4, 'context', '第一章', '测试证据', ?5)",
                params![evidence, project.id, finding, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_finding_history
                    (id, project_id, finding_id, from_status, to_status, reason, changed_at)
                 VALUES (?1, ?2, ?3, 'new', 'accepted', '作者确认', ?4)",
                params![history, project.id, finding, now],
            )?;
            Ok(())
        })
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for (table, expected) in [
                ("novel_continuity_runs", 1),
                ("novel_continuity_findings", 1),
                ("novel_continuity_finding_evidence", 1),
                ("novel_continuity_finding_history", 1),
            ] {
                assert_eq!(
                    spilled_rows(&read, table).len(),
                    expected,
                    "{:?} 缺少 {table}",
                    kind
                );
            }
            let dst = memdb();
            import_read(&dst, &read).unwrap();
            dst.with_conn(|conn| {
                let finding_status: String = conn.query_row(
                    "SELECT status FROM novel_continuity_findings WHERE id = ?1",
                    params![finding],
                    |row| row.get(0),
                )?;
                assert_eq!(finding_status, "accepted");
                let evidence_excerpt: String = conn.query_row(
                    "SELECT excerpt FROM novel_continuity_finding_evidence WHERE id = ?1",
                    params![evidence],
                    |row| row.get(0),
                )?;
                assert_eq!(evidence_excerpt, "测试证据");
                let history_reason: String = conn.query_row(
                    "SELECT reason FROM novel_continuity_finding_history WHERE id = ?1",
                    params![history],
                    |row| row.get(0),
                )?;
                assert_eq!(history_reason, "作者确认");
                let run_scope: String = conn.query_row(
                    "SELECT scope_name FROM novel_continuity_runs WHERE id = ?1",
                    params![run],
                    |row| row.get(0),
                )?;
                assert_eq!(run_scope, "全书");
                Ok(())
            })
            .unwrap();
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn full_backup_100k_events_10k_notifications_roundtrip() {
        // 自动化用可控开关而非 #[ignore]：默认快速跳过，显式开启后执行完整断言。
        // 断言内容不随开关变化，避免「开关改变了被测语义」。
        if std::env::var("TASK_DOCK_SCALE_TEST").as_deref() != Ok("1") {
            eprintln!("跳过十万级备份验收：设置 TASK_DOCK_SCALE_TEST=1 后执行");
            return;
        }
        let src_root = temp_dir("scale-src");
        let dst_root = temp_dir("scale-dst");
        let src_clip = src_root.join("clipboard");
        let src_archive = src_root.join("archive");
        let dst_clip = dst_root.join("clipboard");

        let src_db = Arc::new(Db::open(&src_root.join("taskdock.db")).unwrap());
        let started = Instant::now();
        let seed = seed_full_scale(src_db.as_ref(), &src_clip, &src_archive);
        let seed_ms = started.elapsed().as_millis();
        let source_counts = src_db.with_read(table_counts).unwrap();
        let source_db_bytes = std::fs::metadata(src_root.join("taskdock.db"))
            .map(|m| m.len())
            .unwrap_or(0);

        let dst_db = Arc::new(Db::open(&dst_root.join("taskdock.db")).unwrap());
        seed_restore_target(dst_db.as_ref(), &dst_clip);

        let bundle = src_root.join("full-scale.json");
        let mem_baseline = mem_snapshot();
        let mon = MonitorHandle::start(src_db.clone());
        let started = Instant::now();
        let written = write_bundle(
            src_db.as_ref(),
            BackupSources {
                archive_dir: Some(&src_archive),
                clipboard_dir: Some(&src_clip),
                shelf_dir: None,
                data_dir: None,
            },
            &bundle,
            BackupKind::Full,
        )
        .unwrap();
        let backup_ms = started.elapsed().as_millis();
        let monitor_backup = mon.stop();
        let mem_after_backup = mem_snapshot();

        assert_eq!(written.kind, "full");
        assert!(!written.partial);
        assert_eq!(written.counts["agent_events"].as_i64(), Some(SCALE_EVENTS));
        assert_eq!(
            written.counts["notification_history"].as_i64(),
            Some(SCALE_NOTIFICATIONS)
        );
        assert_eq!(
            written.counts["clipboard_items"].as_i64(),
            Some(SCALE_CLIP_ITEMS)
        );
        assert_eq!(
            written.counts["clipboard_assets"].as_i64(),
            Some((SCALE_IMAGES * 2) as i64)
        );
        assert_eq!(
            written.counts["workspace_snapshots"].as_i64(),
            Some(SCALE_WORKSPACES)
        );
        assert_eq!(
            written.counts["workspace_snapshot_items"].as_i64(),
            Some(SCALE_WORKSPACES * 4)
        );
        assert_eq!(written.counts["action_acks"].as_i64(), Some(500));
        assert_eq!(
            written.counts["clipboard_snapshot_links"].as_i64(),
            Some(100)
        );
        assert_eq!(
            written.counts["assets"].as_i64(),
            Some((SCALE_IMAGES * 2) as i64)
        );
        assert_eq!(written.counts["archives"].as_i64(), Some(2));
        assert!(
            written.bytes > 20 * 1024 * 1024,
            "十万事件完整备份不应只有 {} 字节",
            written.bytes
        );
        assert!(
            !file_contains_line(&bundle, SCALE_SECRET),
            "http_token 等本机安全项绝不能被导出"
        );
        assert!(
            file_contains_line(&bundle, "window_rect") && file_contains_line(&bundle, "autostart"),
            "窗口/自启动等设备相关设置必须进入备份"
        );
        drop(src_db);

        let mem_before_restore = mem_snapshot();
        let mon = MonitorHandle::start(dst_db.clone());
        let started = Instant::now();
        let outcome = restore_bundle(
            &dst_root,
            dst_db.as_ref(),
            &bundle,
            &RestoreOptions::default(),
        )
        .unwrap();
        let restore_ms = started.elapsed().as_millis();
        let monitor_restore = mon.stop();
        let mem_after_restore = mem_snapshot();

        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(outcome.backup_kind, "full");
        assert!(!outcome.partial);
        assert!(!outcome.extended_preserved);
        assert_eq!(outcome.assets, SCALE_IMAGES * 2);
        assert_eq!(outcome.archives, 2);
        let pre_backup = outcome.pre_backup.clone().expect("必须生成恢复点");
        assert!(Path::new(&pre_backup).exists(), "恢复点必须保留");
        let pre_meta = bundle_meta(Path::new(&pre_backup)).expect("恢复点必须是合法分块备份");
        assert_eq!(pre_meta["kind"], "full");
        assert_eq!(
            pre_meta["counts"]["tasks"], 1,
            "恢复点必须包含被替换前的数据"
        );
        assert!(
            !dst_root.join("restore").exists(),
            "恢复完成后必须清理恢复日志与会话目录"
        );

        let dst_counts = dst_db.with_read(table_counts).unwrap();
        assert_eq!(dst_counts.len(), source_counts.len());
        for (table, expect) in &source_counts {
            assert_eq!(
                dst_counts.get(table).copied().unwrap_or(-1),
                *expect,
                "表 {table} 恢复后行数不一致"
            );
        }
        assert_eq!(
            query_i64(&dst_db, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
            0,
            "恢复后存在外键引用不一致"
        );
        assert_eq!(expect_str0(&dst_db, "PRAGMA integrity_check"), "ok");
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COALESCE(MAX(ingest_seq), 0) FROM agent_events"
            ),
            SCALE_EVENTS,
            "事件受理水位必须在恢复后保持"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COALESCE(MAX(last_ingest_seq), 0) FROM agent_runs"
            ),
            SCALE_EVENTS,
            "轮次水位必须在恢复后保持"
        );
        assert_eq!(
            query_i64(&dst_db, "SELECT COUNT(*) FROM tasks WHERE id = 'orig-task'"),
            0,
            "完整恢复必须整体替换旧任务"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_items WHERE id = 'target-item'"
            ),
            0,
            "完整恢复必须整体替换旧剪贴板数据"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT category FROM tasks WHERE id = ?1",
                "t-0000"
            ),
            "cat-0"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT recurrence_rule_id FROM tasks WHERE id = ?1",
                "t-0000"
            ),
            "rr-0"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM task_reminders WHERE id = ?1",
                "rem-000"
            ),
            "t-0000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM task_agent_links WHERE id = ?1",
                "tal-000"
            ),
            "t-0000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id || '|' || target_id FROM task_navigation_targets WHERE id = ?1",
                "tnt-000"
            ),
            "t-0100|nav-000"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_assets WHERE item_id = 'c-0000'"
            ),
            2
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM clipboard_group_items WHERE group_id = 'g-000'"
            ),
            10
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id || '|' || target_id FROM clipboard_task_links WHERE id = ?1",
                "ctl-000"
            ),
            "t-0200|g-000"
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT task_id FROM workspace_snapshots WHERE id = ?1",
                "ws-000"
            ),
            "t-0300"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM workspace_snapshot_items WHERE snapshot_id = 'ws-000'"
            ),
            4
        );
        assert_eq!(
            expect_str1(
                &dst_db,
                "SELECT target_id FROM clipboard_snapshot_links WHERE id = ?1",
                "csl-000"
            ),
            "c-0000"
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM action_acks WHERE event_id = 'ack-000499'"
            ),
            1
        );
        assert_eq!(
            query_i64(
                &dst_db,
                "SELECT COUNT(*) FROM notification_history WHERE id = 'nt-09999'"
            ),
            1
        );

        // 每个资产文件都要恢复为与来源逐字节一致（SHA-256 + 大小 + 数据库记录）。
        let mut asset_rows = 0usize;
        dst_db
            .with_read(|c| {
                let mut stmt =
                    c.prepare("SELECT path, byte_size FROM clipboard_assets ORDER BY path")?;
                let rows =
                    stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
                for row in rows {
                    let (rel, size) = row?;
                    asset_rows += 1;
                    let (src_size, src_sha) = sha256_file(&src_clip.join(&rel))?;
                    let dst_file = dst_clip.join(&rel);
                    assert!(dst_file.exists(), "恢复后缺少剪贴板资产文件: {rel}");
                    let (dst_size, dst_sha) = sha256_file(&dst_file)?;
                    assert_eq!(src_size, dst_size, "资产 {rel} 大小不一致");
                    assert_eq!(src_sha, dst_sha, "资产 {rel} SHA-256 不一致");
                    assert_eq!(size as u64, dst_size, "资产 {rel} 数据库大小不一致");
                }
                Ok::<_, AppError>(())
            })
            .unwrap();
        assert_eq!(asset_rows, SCALE_IMAGES * 2);
        for rel in &seed.image_rels {
            let (_, src_sha) = sha256_file(&src_clip.join(rel)).unwrap();
            let (_, dst_sha) = sha256_file(&dst_clip.join(rel)).unwrap();
            assert_eq!(src_sha, dst_sha, "资产文件 {rel} 未完整恢复");
        }

        let dst_archive = crate::agents::retention::archive_dir(&dst_root);
        for name in &seed.archive_names {
            let (src_size, src_sha) = sha256_file(&src_archive.join(name)).unwrap();
            let (dst_size, dst_sha) = sha256_file(&dst_archive.join(name)).unwrap();
            assert_eq!(src_size, dst_size, "归档 {name} 大小不一致");
            assert_eq!(src_sha, dst_sha, "归档 {name} SHA-256 不一致");
        }

        for (k, v) in &seed.settings {
            let restored =
                query_setting(&dst_db, k).unwrap_or_else(|| panic!("恢复后缺少设置 {k}"));
            assert_eq!(&restored, v, "设置 {k} 未按备份恢复");
        }
        assert_eq!(
            query_setting(&dst_db, "http_token"),
            Some(json!(TARGET_LOCAL_TOKEN)),
            "目标库本机令牌绝不能被备份覆盖"
        );
        assert_eq!(query_setting(&dst_db, "theme"), Some(json!("dark")));
        assert!(
            query_setting(&dst_db, RESTORE_COMMIT_KEY).is_none(),
            "恢复完成后必须清理提交标记"
        );

        let dst_db_bytes = std::fs::metadata(dst_root.join("taskdock.db"))
            .map(|m| m.len())
            .unwrap_or(0)
            + std::fs::metadata(dst_root.join("taskdock.db-wal"))
                .map(|m| m.len())
                .unwrap_or(0);
        let peak_ws = mem_after_restore
            .1
            .max(monitor_backup.max_ws)
            .max(monitor_restore.max_ws);

        let mb = |bytes: usize| (bytes as f64 / 1_048_576.0 * 10.0).round() / 10.0;
        let evidence = json!({
            "test": "full_backup_100k_events_10k_notifications_roundtrip",
            "generated_at": now_iso(),
            "seed": {
                "ms": seed_ms,
                "events": SCALE_EVENTS,
                "notifications": SCALE_NOTIFICATIONS,
                "clipboard_items": SCALE_CLIP_ITEMS,
                "clipboard_image_items": SCALE_IMAGES,
                "clipboard_assets": SCALE_IMAGES * 2,
                "workspaces": SCALE_WORKSPACES,
                "tasks": 1_000,
            },
            "backup": {
                "ms": backup_ms,
                "bytes": written.bytes,
                "sha256": written.sha256,
                "counts": written.counts.clone(),
                "sqlite_read_latency_us": monitor_backup.stats.clone(),
                "observed_max_ws_bytes": monitor_backup.max_ws,
            },
            "restore": {
                "ms": restore_ms,
                "state": outcome.state.as_str(),
                "assets": outcome.assets,
                "archives": outcome.archives,
                "partial": outcome.partial,
                "backup_kind": outcome.backup_kind,
                "pre_backup": outcome.pre_backup.clone(),
                "sqlite_read_latency_us": monitor_restore.stats.clone(),
                "observed_max_ws_bytes": monitor_restore.max_ws,
            },
            "memory_mb": {
                "baseline": mb(mem_baseline.0),
                "after_backup": mb(mem_after_backup.0),
                "before_restore": mb(mem_before_restore.0),
                "after_restore": mb(mem_after_restore.0),
                "observed_peak": mb(peak_ws),
            },
            "sizes": {
                "source_db_bytes": source_db_bytes,
                "dst_db_bytes": dst_db_bytes,
                "bundle_bytes": written.bytes,
            },
        });
        let evidence_json = serde_json::to_string_pretty(&evidence).unwrap();
        let evidence_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("acceptance");
        std::fs::create_dir_all(&evidence_dir).unwrap();
        let evidence_path = evidence_dir.join("v05-scale-100k.json");
        std::fs::write(&evidence_path, &evidence_json).unwrap();

        eprintln!(
            "SCALE backup: bytes={} ms={} assets={} archives={} sha256={}",
            written.bytes, backup_ms, outcome.assets, outcome.archives, written.sha256
        );
        eprintln!(
            "SCALE restore: ms={} state={} pre_backup={}",
            restore_ms,
            outcome.state.as_str(),
            pre_backup
        );
        eprintln!(
            "SCALE memory_mb: baseline={} after_backup={} before_restore={} after_restore={} observed_peak={}",
            mb(mem_baseline.0),
            mb(mem_after_backup.0),
            mb(mem_before_restore.0),
            mb(mem_after_restore.0),
            mb(peak_ws)
        );
        eprintln!(
            "SCALE sqlite_latency_us backup: n={} p50={} p95={} p99={} max={} errors={}",
            monitor_backup.stats.n,
            monitor_backup.stats.p50_us,
            monitor_backup.stats.p95_us,
            monitor_backup.stats.p99_us,
            monitor_backup.stats.max_us,
            monitor_backup.stats.errors
        );
        eprintln!(
            "SCALE sqlite_latency_us restore: n={} p50={} p95={} p99={} max={} errors={}",
            monitor_restore.stats.n,
            monitor_restore.stats.p50_us,
            monitor_restore.stats.p95_us,
            monitor_restore.stats.p99_us,
            monitor_restore.stats.max_us,
            monitor_restore.stats.errors
        );
        eprintln!("SCALE_EVIDENCE_FILE {}", evidence_path.display());
        eprintln!(
            "SCALE_EVIDENCE {}",
            serde_json::to_string(&evidence).unwrap()
        );

        drop(dst_db);
        std::fs::remove_dir_all(&src_root).ok();
        std::fs::remove_dir_all(&dst_root).ok();
    }
}
