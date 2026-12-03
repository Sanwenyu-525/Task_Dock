use super::*;

/// 操作状态。**取值域固定为五个**，不随功能增加新状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OperationStatus {
    Running,
    Committed,
    Failed,
    Conflict,
    Interrupted,
}

impl OperationStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Committed => "committed",
            Self::Failed => "failed",
            Self::Conflict => "conflict",
            Self::Interrupted => "interrupted",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "running" => Self::Running,
            "committed" => Self::Committed,
            "failed" => Self::Failed,
            "conflict" => Self::Conflict,
            "interrupted" => Self::Interrupted,
            _ => return None,
        })
    }

    pub fn is_terminal(self) -> bool {
        !matches!(self, Self::Running)
    }
}

/// 可验证的执行阶段。**没有百分比**：阶段由入口在真实节点推进，
/// 不能用来伪造进度。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OperationPhase {
    /// 已受理、尚未开始写业务数据。
    Started,
    /// 正在写业务数据（已进入业务事务）。
    Writing,
    /// 业务已提交、正在收尾（归档、事件、响应）。
    Finalizing,
    /// 操作已结束（终态）。
    Done,
}

impl OperationPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Writing => "writing",
            Self::Finalizing => "finalizing",
            Self::Done => "done",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "started" => Self::Started,
            "writing" => Self::Writing,
            "finalizing" => Self::Finalizing,
            "done" => Self::Done,
            _ => return None,
        })
    }
}

/// 对外契约：camelCase，只含元数据（无正文、无凭据、无绝对路径）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOperation {
    pub id: String,
    pub agent_id: String,
    pub actor_kind: String,
    pub interface: String,
    pub action: String,
    pub resource_kind: String,
    pub resource_id: String,
    pub project_id: String,
    pub status: OperationStatus,
    pub phase: OperationPhase,
    /// 状态版本：每次**真实状态变更**（状态/阶段/资源绑定）单调 +1，心跳不推进。
    /// 前端用它优先于时间戳判断先后，避免同一时间戳或时钟回拨造成终态回退。
    pub state_revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<i64>,
    pub request_id: String,
    pub started_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lease_expires_at: Option<String>,
    pub error_code: String,
    pub detail: String,
}

/// 开始一次操作所需的元数据。
#[derive(Clone, Debug, Default)]
pub struct OperationInput<'a> {
    /// 稳定动作名，如 `task.update` / `feature.create`。
    pub action: &'a str,
    /// 资源类型；新建时尚无 ID，但类型已知。
    pub resource_kind: &'a str,
    /// 资源 ID；新建时为空，提交后再绑定。
    pub resource_id: &'a str,
    pub project_id: &'a str,
    pub request_id: &'a str,
    pub detail: &'a str,
}

impl<'a> OperationInput<'a> {
    pub fn new(action: &'a str, resource_kind: &'a str) -> Self {
        Self {
            action,
            resource_kind,
            ..Default::default()
        }
    }

    pub fn resource(mut self, kind: &'a str, id: &'a str) -> Self {
        self.resource_kind = kind;
        self.resource_id = id;
        self
    }

    pub fn project(mut self, project_id: &'a str) -> Self {
        self.project_id = project_id;
        self
    }

    pub fn request(mut self, request_id: &'a str) -> Self {
        self.request_id = request_id;
        self
    }

    pub fn detail(mut self, detail: &'a str) -> Self {
        self.detail = detail;
        self
    }
}

/// 目标变更：用于「新建时尚无 ID」「提交后绑定真实 ID」。
#[derive(Clone, Debug, Default)]
pub struct OperationTarget {
    pub resource_kind: Option<String>,
    pub resource_id: Option<String>,
    pub project_id: Option<String>,
}

impl OperationTarget {
    pub fn resource(kind: impl Into<String>, id: impl Into<String>) -> Self {
        Self {
            resource_kind: Some(kind.into()),
            resource_id: Some(id.into()),
            project_id: None,
        }
    }

    pub fn project(project_id: impl Into<String>) -> Self {
        Self {
            project_id: Some(project_id.into()),
            ..Default::default()
        }
    }
}

/// 完成一次操作的真实结果（全部来自业务提交后的数据）。
#[derive(Clone, Debug, Default)]
pub struct OperationResult {
    pub resource_kind: Option<String>,
    pub resource_id: Option<String>,
    pub project_id: Option<String>,
    pub revision: Option<i64>,
    pub detail: Option<String>,
}

impl OperationResult {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn resource(mut self, kind: impl Into<String>, id: impl Into<String>) -> Self {
        self.resource_kind = Some(kind.into());
        self.resource_id = Some(id.into());
        self
    }

    pub fn project(mut self, project_id: impl Into<String>) -> Self {
        self.project_id = Some(project_id.into());
        self
    }

    pub fn revision(mut self, revision: Option<i64>) -> Self {
        self.revision = revision;
        self
    }

    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// 从业务返回值（含 `id` / `revision`）提取真实资源指针。
    pub fn from_value(kind: &str, value: &serde_json::Value) -> Self {
        let pick = |key: &str| {
            value
                .get(key)
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .filter(|v| !v.is_empty())
        };
        // 统一创建服务的返回形状：`project.id` 是项目根，`activePlan.id` 是计划。
        // 绝不能把 planId 当成 projectId。
        let nested_project_id = value
            .get("project")
            .and_then(|project| project.get("id"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .filter(|v| !v.is_empty());
        let project_id = pick("projectId")
            .or_else(|| pick("project_id"))
            .or_else(|| match kind {
                "project" => nested_project_id.clone(),
                // 计划结果带所属项目根（PlanningProject.workspace_project_id）；
                // resource_id 仍是 PlanId，绝不把 PlanId 当 ProjectId。
                "plan" => pick("workspace_project_id").or_else(|| pick("workspaceProjectId")),
                _ => None,
            });
        // 项目创建结果没有顶层 `id`：资源 ID 直接取项目根，不能用标题或计划 ID 顶替。
        let id = pick("id")
            .or_else(|| project_id.clone())
            .unwrap_or_default();
        let revision = value.get("revision").and_then(|v| v.as_i64()).or_else(|| {
            value
                .get("activePlan")
                .and_then(|plan| plan.get("revision"))
                .and_then(|v| v.as_i64())
        });
        Self {
            resource_kind: Some(kind.to_string()),
            resource_id: if id.is_empty() { None } else { Some(id) },
            project_id: project_id.or_else(|| (kind == "project").then(|| pick("id")).flatten()),
            revision,
            detail: None,
        }
    }
}

/// 活动查询过滤。
#[derive(Clone, Debug, Default)]
pub struct ActiveFilter {
    pub project_id: Option<String>,
    pub resource_kind: Option<String>,
    pub resource_id: Option<String>,
    pub limit: u32,
}

/// 历史查询（分页 + 筛选）。
#[derive(Clone, Debug, Default)]
pub struct OperationQuery {
    pub agent_id: Option<String>,
    pub resource_kind: Option<String>,
    pub status: Option<String>,
    pub since: Option<String>,
    pub until: Option<String>,
    pub limit: u32,
    pub offset: u32,
}

/// 游标：`(updated_at, id)` 复合键，保证同一时间戳下不跳行、不重复。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OperationCursor {
    pub updated_at: String,
    pub id: String,
}

/// 增量同步结果：前端只保存一个游标，不重复读取历史。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationSync {
    pub operations: Vec<AgentOperation>,
    pub cursor: Option<OperationCursor>,
    pub active_count: u32,
    pub has_more: bool,
}

pub type OperationEmitter = Arc<dyn Fn(AgentOperation) + Send + Sync>;

pub fn emitter_slot() -> &'static RwLock<Option<OperationEmitter>> {
    EMITTER.get_or_init(|| RwLock::new(None))
}

pub fn set_emitter(emitter: OperationEmitter) {
    if let Ok(mut slot) = emitter_slot().write() {
        *slot = Some(emitter);
    }
}

pub fn clear_emitter() {
    if let Ok(mut slot) = emitter_slot().write() {
        *slot = None;
    }
}

/// 主进程启动时注册 Tauri 发射器（只注册一次）。
pub fn init_event_emitter(app: &tauri::AppHandle) {
    let app = app.clone();
    set_emitter(Arc::new(move |operation: AgentOperation| {
        let _ = tauri::Emitter::emit(&app, OPERATION_EVENT, &operation);
    }));
}

/// 推送一次操作状态。**best-effort**：事件失败绝不影响已提交的业务。
pub fn notify(operation: &AgentOperation) {
    let emitter = emitter_slot().read().ok().and_then(|slot| slot.clone());
    if let Some(emitter) = emitter {
        // 发射器内部已忽略错误；这里再包一层，防御第三方实现 panic 影响业务线程。
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| emitter(operation.clone())))
            .is_err()
        {
            tracing::warn!(operation_id = %operation.id, "Agent 操作事件发射器异常，已忽略");
        }
    }
}

#[derive(Debug)]
pub struct LeaseEntry {
    /// 连续失败次数（数据库锁竞争等可恢复错误）。
    pub(crate) errors: u32,
}

pub fn tracked() -> &'static Mutex<HashMap<String, LeaseEntry>> {
    TRACKED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 登记本进程拥有的操作（同一 ID 幂等）。运行期未启用时为空操作。
pub fn track(operation_id: &str) {
    if !RUNTIME_STARTED.load(Ordering::Relaxed) {
        return;
    }
    if let Ok(mut jobs) = tracked().lock() {
        jobs.entry(operation_id.to_string())
            .or_insert(LeaseEntry { errors: 0 });
    }
}

/// 注销（终态或失联）。幂等。
pub fn untrack(operation_id: &str) {
    if let Ok(mut jobs) = tracked().lock() {
        jobs.remove(operation_id);
    }
}

/// 当前进程正在续租的操作数（诊断/测试用）。
pub fn tracked_count() -> usize {
    tracked().lock().map(|jobs| jobs.len()).unwrap_or(0)
}

/// 一次续租扫描的统计。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LeaseTick {
    pub renewed: u32,
    /// 已不是 running（被完成/被中断/被删除）→ 注销。
    pub released: u32,
    /// 数据库暂时不可写（锁竞争）→ 保留，下一轮重试。
    pub deferred: u32,
}

/// 续租所有登记的操作。**可单测**：不依赖线程与真实时间。
pub fn tick_leases(db: &Db) -> LeaseTick {
    let ids: Vec<String> = tracked()
        .lock()
        .map(|jobs| jobs.keys().cloned().collect())
        .unwrap_or_default();
    let mut report = LeaseTick::default();
    for id in ids {
        match heartbeat_checked(db, &id) {
            Ok(true) => {
                report.renewed += 1;
                if let Ok(mut jobs) = tracked().lock() {
                    if let Some(entry) = jobs.get_mut(&id) {
                        entry.errors = 0;
                    }
                }
            }
            Ok(false) => {
                report.released += 1;
                untrack(&id);
            }
            Err(err) => {
                tracing::warn!(operation_id = %id, "Agent 操作续租失败（保留重试）: {}", err.user_message());
                let mut give_up = false;
                if let Ok(mut jobs) = tracked().lock() {
                    if let Some(entry) = jobs.get_mut(&id) {
                        entry.errors += 1;
                        give_up = entry.errors >= MAX_HEARTBEAT_ERRORS;
                    }
                }
                if give_up {
                    // 长时间拿不到写锁：放弃本进程续租，让租约自然过期（不伪造完成）。
                    untrack(&id);
                } else {
                    report.deferred += 1;
                }
            }
        }
    }
    report
}

/// 启动共享租约调度（幂等）。
///
/// `sweep=true` 时同一个线程顺带周期收敛过期租约（主进程）；
/// 独立 CLI 传 `false`——它无权替其它进程判死。
pub fn start_runtime(db: Arc<Db>, sweep: bool) -> bool {
    let started = RUNTIME_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok();
    if !started {
        return false;
    }
    // 先写一次时间戳不重要的空扫描：确保线程创建失败时不会永久持有「已启动」标记。
    let spawn = std::thread::Builder::new()
        .name("agent-op-lease".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(HEARTBEAT_SECS));
            let tick = tick_leases(&db);
            if tick.renewed + tick.released + tick.deferred > 0 {
                tracing::debug!(
                    renewed = tick.renewed,
                    released = tick.released,
                    deferred = tick.deferred,
                    "Agent 操作租约续租"
                );
            }
            if sweep {
                match interrupt_stale(&db) {
                    Ok(0) => {}
                    Ok(n) => tracing::warn!("租约过期：{n} 个 Agent 操作已标记 interrupted"),
                    Err(err) => tracing::warn!("Agent 操作过期扫描失败: {err}"),
                }
            }
        });
    if let Err(err) = spawn {
        RUNTIME_STARTED.store(false, Ordering::SeqCst);
        tracing::warn!("Agent 操作租约调度线程创建失败: {err}");
        return false;
    }
    true
}

pub fn new_operation(principal: &Principal, input: &OperationInput<'_>) -> AgentOperation {
    let now = chrono::Utc::now();
    let started_at = now.to_rfc3339();
    AgentOperation {
        id: uuid::Uuid::new_v4().to_string(),
        agent_id: principal.label(),
        actor_kind: match principal.actor_kind {
            crate::agent_access::ActorKind::Human => "local".to_string(),
            crate::agent_access::ActorKind::Agent => "agent".to_string(),
            crate::agent_access::ActorKind::System => "system".to_string(),
        },
        interface: principal.source.as_str().to_string(),
        action: input.action.to_string(),
        resource_kind: input.resource_kind.to_string(),
        resource_id: input.resource_id.to_string(),
        project_id: input.project_id.to_string(),
        status: OperationStatus::Running,
        phase: OperationPhase::Started,
        state_revision: 1,
        revision: None,
        request_id: input.request_id.to_string(),
        started_at: started_at.clone(),
        updated_at: started_at,
        finished_at: None,
        lease_expires_at: Some(lease_deadline(now)),
        error_code: String::new(),
        detail: sanitize_detail(input.detail),
    }
}

pub fn lease_deadline(now: chrono::DateTime<chrono::Utc>) -> String {
    (now + chrono::Duration::seconds(LEASE_SECS)).to_rfc3339()
}

pub fn insert(conn: &Connection, operation: &AgentOperation) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_operations
           (id, agent_row_id, agent_id, actor_kind, interface, action, resource_kind,
            resource_id, project_id, status, phase, state_revision, revision, request_id,
            error_code, detail, started_at, updated_at, finished_at, lease_expires_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)",
        rusqlite::params![
            operation.id,
            // agent_row_id 只作弱引用：Agent 被删除后仍保留 agent_id 快照用于追溯。
            None::<String>,
            operation.agent_id,
            operation.actor_kind,
            operation.interface,
            operation.action,
            operation.resource_kind,
            operation.resource_id,
            operation.project_id,
            operation.status.as_str(),
            operation.phase.as_str(),
            operation.state_revision,
            operation.revision,
            operation.request_id,
            operation.error_code,
            operation.detail,
            operation.started_at,
            operation.updated_at,
            operation.finished_at,
            operation.lease_expires_at,
        ],
    )
    .map_err(AppError::from)?;
    Ok(())
}

/// 开始一次操作。返回完整记录（含唯一 ID）。
pub fn start(
    db: &Db,
    principal: &Principal,
    input: &OperationInput<'_>,
) -> AppResult<AgentOperation> {
    let operation = new_operation(principal, input);
    // agent_row_id：单独写入，避免把「身份行」混进通用列参数后漏传。
    db.with_conn(|conn| {
        insert(conn, &operation)?;
        if let Some(row_id) = principal.agent_row_id.as_deref() {
            conn.execute(
                "UPDATE agent_operations SET agent_row_id = ?2 WHERE id = ?1",
                rusqlite::params![operation.id, row_id],
            )
            .map_err(AppError::from)?;
        }
        Ok(())
    })?;
    // 只登记本进程启动的操作；长操作由共享调度器续租，短操作在首次 tick 前已结束。
    track(&operation.id);
    notify(&operation);
    Ok(operation)
}

/// 开始操作，失败只告警不阻断业务（操作可视化不得成为写入的单点故障）。
pub fn try_start(
    db: &Db,
    principal: &Principal,
    input: &OperationInput<'_>,
) -> Option<AgentOperation> {
    match start(db, principal, input) {
        Ok(operation) => Some(operation),
        Err(err) => {
            tracing::warn!(
                "Agent 操作记录创建失败（不影响业务写入）: {}",
                err.user_message()
            );
            None
        }
    }
}

/// 更新资源目标（新建时先关联项目，提交后再绑定真实 ID）。
pub fn update_target(
    db: &Db,
    operation_id: &str,
    target: &OperationTarget,
) -> AppResult<Option<AgentOperation>> {
    if operation_id.is_empty() {
        return Ok(None);
    }
    let now = chrono::Utc::now();
    let updated_at = now.to_rfc3339();
    let lease = lease_deadline(now);
    let changed = db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations
                SET resource_kind = COALESCE(?2, resource_kind),
                    resource_id   = COALESCE(?3, resource_id),
                    project_id    = COALESCE(?4, project_id),
                    updated_at = ?5,
                    state_revision = state_revision + 1,
                    lease_expires_at = ?6
              WHERE id = ?1 AND status = 'running'",
            rusqlite::params![
                operation_id,
                target.resource_kind,
                target.resource_id,
                target.project_id,
                updated_at,
                lease,
            ],
        )
        .map_err(AppError::from)
    })?;
    if changed == 0 {
        return Ok(None);
    }
    let operation = get(db, operation_id)?;
    if let Some(op) = &operation {
        notify(op);
    }
    Ok(operation)
}

/// 推进可验证阶段（同时续租）。
pub fn update_phase(
    db: &Db,
    operation_id: &str,
    phase: OperationPhase,
) -> AppResult<Option<AgentOperation>> {
    if operation_id.is_empty() {
        return Ok(None);
    }
    let now = chrono::Utc::now();
    let updated_at = now.to_rfc3339();
    let lease = lease_deadline(now);
    let changed = db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations
                SET phase = ?2, updated_at = ?3, state_revision = state_revision + 1,
                    lease_expires_at = ?4
              WHERE id = ?1 AND status = 'running'",
            rusqlite::params![operation_id, phase.as_str(), updated_at, lease],
        )
        .map_err(AppError::from)
    })?;
    if changed == 0 {
        return Ok(None);
    }
    let operation = get(db, operation_id)?;
    if let Some(op) = &operation {
        notify(op);
    }
    Ok(operation)
}

/// 心跳：只续租。
///
/// **不写 `updated_at` / `state_revision`**：心跳不是状态变更，不能推动游标、
/// 也不能让前端把「同一状态的新时间戳」当成新事件。
/// `status='running'` 是硬条件：已进入终态的操作不会被心跳复活。
pub fn heartbeat(db: &Db, operation_id: &str) -> bool {
    heartbeat_checked(db, operation_id).unwrap_or(false)
}

/// 心跳（保留错误类型，供调度器区分「锁竞争」与「已终态」）。
pub fn heartbeat_checked(db: &Db, operation_id: &str) -> AppResult<bool> {
    if operation_id.is_empty() {
        return Ok(false);
    }
    let lease = lease_deadline(chrono::Utc::now());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations SET lease_expires_at = ?2
              WHERE id = ?1 AND status = 'running'",
            rusqlite::params![operation_id, lease],
        )
        .map_err(AppError::from)
    })
    .map(|n| n > 0)
}

/// **在业务写事务内**把操作置为 committed，并写入真实资源 ID / revision / 完成时间。
///
/// 与业务数据同事务提交：业务回滚时本更新一并回滚，绝不会出现「业务失败但显示成功」。
/// 这是消解「业务已提交、操作记录未完成」窗口的首选方式：两者要么同时生效，
/// 要么同时回滚，不存在需要事后猜测的第三种状态。
///
/// 允许从 `interrupted` 恢复为 committed：业务确实提交了，租约误判不能改写事实；
/// 这类恢复会在 detail 里留痕（`业务提交后恢复`），便于审计区分。
pub fn complete_tx(
    conn: &Connection,
    operation_id: &str,
    result: &OperationResult,
) -> AppResult<Option<AgentOperation>> {
    if operation_id.is_empty() {
        return Ok(None);
    }
    let prior: Option<(String, String)> = conn
        .query_row(
            "SELECT status, detail FROM agent_operations WHERE id = ?1",
            rusqlite::params![operation_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(AppError::from)?;
    let (prior_status, prior_detail) = match prior {
        Some(row) => row,
        None => return Ok(None),
    };
    // 终态不可回退：只有 running（正常完成）与 interrupted（真实恢复）能进入 committed。
    if !matches!(prior_status.as_str(), "running" | "interrupted") {
        return Ok(None);
    }
    let recovered = prior_status == "interrupted";
    let mut detail = result
        .detail
        .clone()
        .map(|d| sanitize_detail(&d))
        .filter(|d| !d.is_empty())
        .unwrap_or(prior_detail);
    if recovered {
        let note = "业务提交后恢复（曾被租约判定中断）";
        detail = if detail.is_empty() {
            note.to_string()
        } else {
            truncate_detail(format!("{detail}｜{note}"))
        };
    }
    let now = crate::agents::now_iso();
    let changed = conn
        .execute(
            "UPDATE agent_operations
                SET status = 'committed',
                    phase = 'done',
                    resource_kind = COALESCE(NULLIF(?2, ''), resource_kind),
                    resource_id   = COALESCE(NULLIF(?3, ''), resource_id),
                    project_id    = COALESCE(NULLIF(?4, ''), project_id),
                    revision      = COALESCE(?5, revision),
                    detail        = ?6,
                    error_code    = '',
                    finished_at   = ?7,
                    updated_at    = ?7,
                    state_revision = state_revision + 1,
                    lease_expires_at = NULL
              WHERE id = ?1 AND status IN ('running','interrupted')",
            rusqlite::params![
                operation_id,
                result.resource_kind.clone().unwrap_or_default(),
                result.resource_id.clone().unwrap_or_default(),
                result.project_id.clone().unwrap_or_default(),
                result.revision,
                detail,
                now,
            ],
        )
        .map_err(AppError::from)?;
    if changed == 0 {
        return Ok(None);
    }
    read_operation(conn, operation_id)
}

/// 事务外完成（CLI / REST / 文件导入：业务已单独提交）。
///
/// 业务提交成功但本更新失败时保持 running，租约到期后收敛为 interrupted；
/// 绝不反过来伪造 committed。
pub fn complete(
    db: &Db,
    operation_id: &str,
    result: &OperationResult,
) -> AppResult<Option<AgentOperation>> {
    let operation = db.with_conn(|conn| complete_tx(conn, operation_id, result))?;
    // 事务外完成：无论是否命中（可能已在业务事务内完成），本进程都不再需要续租。
    untrack(operation_id);
    if let Some(op) = &operation {
        notify(op);
    }
    Ok(operation)
}

/// 读取当前记录并广播一次（事务内已完成时，提交后用它补发事件）。
pub fn notify_current(db: &Db, operation_id: &str) {
    if let Ok(Some(op)) = get(db, operation_id) {
        notify(&op);
    }
}

/// 只追加详情，不改状态（文件归档失败等「业务已提交、收尾有异常」）。
///
/// 状态与完成时间保持不变；`state_revision` 递增，前端会把它当成同一终态的新版本。
pub fn append_detail(
    db: &Db,
    operation_id: &str,
    extra: &str,
) -> AppResult<Option<AgentOperation>> {
    if operation_id.is_empty() || extra.trim().is_empty() {
        return Ok(None);
    }
    let now = crate::agents::now_iso();
    let changed = db.with_conn(|conn| {
        let prior: Option<String> = conn
            .query_row(
                "SELECT detail FROM agent_operations WHERE id = ?1 AND status <> 'running'",
                rusqlite::params![operation_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(AppError::from)?;
        let Some(prior) = prior else {
            return Ok(0usize);
        };
        let detail = if prior.is_empty() {
            sanitize_detail(extra)
        } else {
            truncate_detail(format!("{prior}｜{}", sanitize_detail(extra)))
        };
        conn.execute(
            "UPDATE agent_operations
                SET detail = ?2, updated_at = ?3, state_revision = state_revision + 1
              WHERE id = ?1 AND status <> 'running'",
            rusqlite::params![operation_id, detail, now],
        )
        .map_err(AppError::from)
    })?;
    if changed == 0 {
        return Ok(None);
    }
    let operation = get(db, operation_id)?;
    if let Some(op) = &operation {
        notify(op);
    }
    Ok(operation)
}

/// 把一次业务写入的真实结果（资源 + revision）与状态提交绑定在同一事务。
///
/// 收尾是 **best-effort**：操作可视化的任何问题都不得让已成功的业务写入回滚
/// （契约 §四.8）。真正需要严格校验的是业务守卫（幂等占位/导入租约），
/// 它们在 `CompositeGuard` 里先执行。
pub struct OperationGuard {
    operation_id: String,
    captured: Mutex<Option<(String, String, i64)>>,
}

impl OperationGuard {
    pub fn new(operation_id: impl Into<String>) -> Self {
        Self {
            operation_id: operation_id.into(),
            captured: Mutex::new(None),
        }
    }

    pub fn operation_id(&self) -> &str {
        &self.operation_id
    }

    /// 事务内已经写入的终态（提交后供入口补发事件）。
    fn result(&self) -> OperationResult {
        match self.captured.lock().ok().and_then(|slot| slot.clone()) {
            Some((kind, id, revision)) => OperationResult::new()
                .resource(kind, id)
                .revision(Some(revision)),
            None => OperationResult::new(),
        }
    }
}

impl crate::agent_access::store::WriteGuard for OperationGuard {
    fn check(&self, _conn: &Connection) -> AppResult<()> {
        // 执行权由业务守卫负责；这里不做额外校验，避免把可视化变成写入前置条件。
        Ok(())
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        if self.operation_id.is_empty() {
            return Ok(());
        }
        // 与 `bump_revision` 同事务、且在其之后调用：读到的就是本次写入产生的版本。
        let (revision, _, _) = crate::agent_access::store::read_revision(conn, kind, id)?;
        if let Ok(mut slot) = self.captured.lock() {
            *slot = Some((kind.to_string(), id.to_string(), revision));
        }
        Ok(())
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        let result = self.result();
        match complete_tx(conn, &self.operation_id, &result) {
            Ok(_) => Ok(()),
            Err(err) => {
                tracing::warn!(
                    operation_id = %self.operation_id,
                    "事务内写入 Agent 操作终态失败（不影响业务提交）: {}",
                    err.user_message()
                );
                Ok(())
            }
        }
    }
}
