//! 开发工作空间的返回模型、台账与风险 DTO。

use super::*;

// ── 常量与校验上限 ─────────────────────────────────────────────────────

pub const MAX_NOTE_CHARS: usize = 500;
/// 单次探测返回的改动文件上限（超出截断并如实标记 truncated）。
pub const CHANGED_FILE_CAP: usize = 50;
/// 构建追溯一次合并的任务数上限。
pub const TRACE_TASK_CAP: usize = 20;
/// 构建追溯一次返回的人工验收记录上限。
pub const TRACE_ACCEPTANCE_CAP: usize = 100;
/// 每个项目保留的探测快照条数上限（超出按时间倒序回收旧快照，避免表无界增长）。
pub const PROBE_SNAPSHOT_KEEP: i64 = 20;
/// 探测历史一次返回的条数上限（仅用于核对，不是验收历史）。
pub const PROBE_HISTORY_LIMIT: i64 = 5;

/// 公共文件清单（对照 AGENTS.md §4 与 docs/INTEGRATION_BUILD.md）：
/// 改动落在这些路径上属于跨任务共享枢纽，必须串行协调，不能并行覆盖。
/// 路径按正斜杠、小写匹配。
pub const PUBLIC_FILE_PATHS: &[&str] = &[
    "src/lib/bridge.ts",
    "src/lib/navigation.ts",
    "src/lib/navigationregistry.ts",
    "src/lib/featurecatalog.ts",
    "src/store/useuistore.ts",
    "src-tauri/src/lib.rs",
    "src-tauri/src/commands/mod.rs",
    "src-tauri/src/db/mod.rs",
    "src-tauri/src/commands/backup.rs",
    "package.json",
    "src-tauri/cargo.toml",
    "src/styles-themes.css",
    "src/styles-ui.css",
    "src/styles-ui",
];

// ── 返回模型 ─────────────────────────────────────────────────────────

/// 关联到本开发项目的一个开发仓库（dev_projects 弱引用 / 手工关联）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsDevProjectRef {
    pub dev_project_id: String,
    pub name: String,
    pub root_path: String,
    /// 读时计算：目录当前是否存在（不落库；false = 失效，前端如实降级）。
    pub exists: bool,
    pub note: String,
    /// weak_ref = workspace_projects.dev_project_id 既有弱引用；manual = 本表手工关联。
    pub link_origin: String,
    pub git: DevGitInfo,
}

/// 关联到本开发项目的一个既有任务（弱引用 tasks，不复制任务内容）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsTaskRef {
    pub task_id: String,
    pub title: String,
    pub status: String,
    pub priority: i64,
    pub due_at: Option<String>,
    /// 兼容字段：首个来源。plan / workspace_link / manual。
    pub link_origin: String,
    /// 全部真实来源，按 plan → workspace_link → manual 排序；同一 taskId 只出现一次。
    pub link_origins: Vec<String>,
    /// `task_plan_links.phase_id` 的首个非空值；不伪造阶段。
    pub plan_phase_id: Option<String>,
    /// 该阶段是否属于当前 active plan（旧计划阶段保留可见但为 false）。
    pub plan_phase_current: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsDevelopmentSummary {
    pub project_id: String,
    pub project_name: String,
    pub kind: String,
    pub archived: bool,
    /// workspace_projects.dev_project_id 原始弱引用 ID（目标删除后仍保留）。
    pub weak_dev_project_id: Option<String>,
    pub dev_projects: Vec<DwsDevProjectRef>,
    pub tasks: Vec<DwsTaskRef>,
}

/// 一条显式关联（开发项目 ↔ 仓库 / 任务 / 交接包 / 构建 / 验收记录）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsTaskLink {
    pub id: String,
    pub project_id: String,
    pub dev_project_id: Option<String>,
    pub dev_project_name: Option<String>,
    pub task_id: String,
    pub task_title: Option<String>,
    pub handoff_pack_id: String,
    pub handoff_title: Option<String>,
    pub build_id: String,
    pub acceptance_record_id: String,
    pub acceptance_verdict: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsTaskHandoff {
    pub task_id: String,
    pub task_title: Option<String>,
    pub task_status: Option<String>,
    pub packs: Vec<dev::DevHandoffPack>,
    pub agent_candidates: Vec<dev::DevAgentRunCandidate>,
    pub acceptance_records: Vec<dev::DevAcceptanceRecord>,
    pub links: Vec<DwsTaskLink>,
    /// 最新一条人工验收记录结论（无记录 = None）。**只有这里能代表验收结论**。
    pub latest_acceptance_verdict: Option<String>,
    pub acceptance_record_count: i64,
    /// 是否存在 Agent 自述完成的轮次（仅事实；不等于验收通过）。
    pub agent_self_reported_completed: bool,
}

// ── 构建追溯台账模型（只读解析 tmp/integration）─────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerCheck {
    pub cmd: String,
    pub exit_code: Option<i64>,
    pub at: String,
    pub log_path: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerTask {
    pub id: String,
    pub module: String,
    pub owner: String,
    pub status: String,
    pub paths: Vec<String>,
    pub snapshot: Option<String>,
    pub build_id: Option<String>,
    pub acceptance: Option<String>,
    pub notes: String,
    pub updated_at: String,
    pub checks: Vec<DwsLedgerCheck>,
    /// 记录来源仓库名（多仓库聚合时用于区分，不允许出现「来历不明」的记录）。
    pub repo_name: String,
    /// 记录来源仓库根目录（手工指定台账时为空）。
    pub repo_root: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerArtifact {
    pub name: String,
    pub kind: String,
    pub files: Option<i64>,
    pub bytes: Option<i64>,
    pub sha256: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerBuild {
    pub id: String,
    pub ledger_digest: Option<String>,
    pub snapshot: Option<String>,
    pub commit: Option<String>,
    pub short_commit: Option<String>,
    pub dirty: Option<bool>,
    pub platform: String,
    pub config: String,
    pub status: String,
    pub exit_code: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub duration_ms: Option<i64>,
    pub tasks: Vec<String>,
    pub log_path: Option<String>,
    pub artifacts: Vec<DwsLedgerArtifact>,
    pub host: String,
    pub repo_name: String,
    pub repo_root: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerSnapshot {
    pub id: String,
    pub branch: Option<String>,
    pub base: Option<String>,
    pub commit: Option<String>,
    pub tasks: Vec<String>,
    pub note: String,
    pub created_at: Option<String>,
    pub repo_name: String,
    pub repo_root: String,
}

/// 一个台账来源（一个关联仓库的 `tmp/integration`，或调用方显式指定的目录）。
///
/// 多仓库时每仓库各自解析、再按项目关联关系聚合；前端据此说明「这条记录来自
/// 哪个仓库」，而不是把所有仓库的台账混成一团。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsLedgerSource {
    pub dev_project_id: Option<String>,
    pub name: String,
    pub repo_root: String,
    pub ledger_dir: Option<String>,
    pub available: bool,
    /// 不可用原因，或「部分文件被跳过 / 记录被截断」的如实说明。
    pub reason: Option<String>,
    pub task_count: usize,
    pub snapshot_count: usize,
    pub build_count: usize,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsBuildTrace {
    pub ledger_available: bool,
    pub ledger_root: Option<String>,
    pub ledger_reason: Option<String>,
    pub tasks: Vec<DwsLedgerTask>,
    pub snapshots: Vec<DwsLedgerSnapshot>,
    pub builds: Vec<DwsLedgerBuild>,
    pub links: Vec<DwsTaskLink>,
    pub acceptance_records: Vec<dev::DevAcceptanceRecord>,
    /// 人工验收记录读取失败时的可识别原因；部分失败仍保留已读到的记录。
    pub acceptance_error: Option<String>,
    /// 人工验收记录是否因单任务读取上限或全局展示上限被截断（只影响展示，不改变构建台账）。
    pub acceptance_records_truncated: bool,
    /// 本次成功读取过验收记录的任务数（即使该任务没有记录也算已覆盖）。
    pub acceptance_tasks_covered: usize,
    /// 台账关联任务总数；可能大于 covered（任务上限截断或读取失败）。
    pub acceptance_tasks_total: usize,
    /// 本次参与解析的全部台账来源（可用与不可用都列出，便于排查「为什么没数据」）。
    pub sources: Vec<DwsLedgerSource>,
}

// ── Git 风险探测模型 ────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsChangedFile {
    pub path: String,
    pub status: String,
    /// 按顶层目录聚合的分组名（根目录文件为 "/"）。
    pub group: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsRiskFlag {
    /// 兼容字段：warn / info。新界面应优先读 severity。
    pub level: String,
    /// blocker / high / medium / low / info / unknown；由风险码稳定映射。
    pub severity: String,
    pub code: String,
    pub message: String,
    pub files: Vec<String>,
}

impl DwsRiskFlag {
    pub fn new(
        level: impl Into<String>,
        code: impl Into<String>,
        message: impl Into<String>,
        files: Vec<String>,
    ) -> Self {
        let code = code.into();
        let severity =
            crate::commands::development_workspace::risk::risk_severity_for_code(&code).to_string();
        Self {
            level: level.into(),
            severity,
            code,
            message: message.into(),
            files,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsRepoRisk {
    pub dev_project_id: Option<String>,
    pub name: String,
    pub root_path: String,
    pub exists: bool,
    pub git: DevGitInfo,
    pub changed_files: Vec<DwsChangedFile>,
    pub truncated: bool,
    /// 改动清单是否真的读到了。`false`（超时 / git 缺失 / 非仓库）时前端不得
    /// 把空清单当成「零改动」展示。
    pub changed_files_known: bool,
    pub risks: Vec<DwsRiskFlag>,
}

/// 一条本机探测快照的摘要（`dws_workspace_probes` 只保留最近 20 条）。
///
/// 定位：**本机瞬时观测数据**，用于核对「上次探测看到了什么」，不是跨机同步的
/// 历史记录，也不能作为验收依据。前端必须按此口径展示，不得宣称「完整历史」。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsProbeSnapshot {
    pub id: String,
    pub probed_at: String,
    pub git_status: String,
    pub branch: Option<String>,
    pub head_sha: Option<String>,
    pub dirty_count: Option<i64>,
    /// 快照收录的仓库数（v63 新写入格式才有；旧行回退为 0 = 未知）。
    pub repo_count: usize,
    /// 快照里是否有仓库的改动清单被截断。
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsGitRisk {
    pub repos: Vec<DwsRepoRisk>,
    pub risks: Vec<DwsRiskFlag>,
    pub advice: String,
    /// 本次结果是否写入了本机瞬时快照表（归档项目不落库）。
    pub persisted: bool,
    /// 最近的本机探测快照（最多 5 条，按时间倒序）；仅用于核对，不是验收历史。
    pub history: Vec<DwsProbeSnapshot>,
}

// ── 命令响应包装 ──────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct DwsSummaryOut {
    pub summary: DwsDevelopmentSummary,
}

#[derive(Serialize)]
pub struct DwsLinkSaved {
    pub link: DwsTaskLink,
}

#[derive(Serialize)]
pub struct DwsLinkList {
    pub links: Vec<DwsTaskLink>,
}

#[derive(Serialize)]
pub struct DwsOk {
    pub ok: bool,
}

#[derive(Serialize)]
pub struct DwsHandoffOut {
    pub handoff: DwsTaskHandoff,
}

#[derive(Serialize)]
pub struct DwsTraceOut {
    pub trace: DwsBuildTrace,
}

#[derive(Serialize)]
pub struct DwsRiskOut {
    pub risk: DwsGitRisk,
}
