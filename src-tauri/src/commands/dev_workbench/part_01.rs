use super::*;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DevProject {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    /// 读时计算：root_path 当前是否存在且为目录（不落库）。
    /// false = 目录被移动/删除，前端如实展示失效状态，不由后端联动清理。
    pub exists: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DevHandoffPack {
    pub id: String,
    pub task_id: Option<String>,
    pub title: String,
    pub version: i64,
    pub content_md: String,
    /// 来源摘要（JSON 对象字符串），原样保存，由前端解释。
    pub source_summary: String,
    /// 敏感扫描结果（JSON 对象字符串），原样保存，由前端解释。
    pub secret_scan: String,
    pub created_at: String,
    /// v50：该交接包要交给哪个 Agent 会话执行（与 task_agent_links 同一身份口径）。
    pub agent_source_id: Option<String>,
    pub agent_session_external_id: Option<String>,
    /// 读时派生：会话标题（会话被删除时为 None，不落库、不猜测）。
    pub agent_session_title: Option<String>,
    /// 读时派生：该 (source, session_external_id) 当前是否仍存在。
    pub agent_session_available: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DevAcceptanceRecord {
    pub id: String,
    pub subject_kind: String,
    pub subject_id: String,
    pub verdict: String,
    pub summary: String,
    /// 证据路径列表（库内为 JSON 数组字符串，读时解析；损坏行降级为空数组）。
    pub evidence: Vec<String>,
    pub created_at: String,
    /// v50：本记录针对哪个 Agent 轮次（人工登记时可选标注；历史记录为 None）。
    pub agent_source_id: Option<String>,
    pub agent_session_external_id: Option<String>,
    pub agent_run_external_id: Option<String>,
}

/// 一个「Agent 已完成、可人工验收」的轮次候选（读时派生，不落库）。
///
/// 只从真实关联链取数：任务 → task_agent_links → agent_sessions → agent_runs。
/// `accepted_*` 有值表示该任务已针对这一轮次登记过验收记录（仍然可以再次登记，
/// 例如返工后复验；记录只追加）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DevAgentRunCandidate {
    pub source_id: String,
    pub session_external_id: String,
    /// agent_sessions.id（行 ID，供前端按会话继续查轮次）。
    pub session_id: String,
    pub session_title: String,
    pub session_status: String,
    /// 关联来源：user（手工关联）| auto（导航目标影子关联）。
    pub link_origin: String,
    pub run_external_id: String,
    pub run_task_title: Option<String>,
    pub run_status: String,
    pub ended_at: Option<String>,
    pub updated_at: String,
    pub accepted_record_id: Option<String>,
    pub accepted_verdict: Option<String>,
    pub accepted_at: Option<String>,
}

#[derive(Serialize)]
pub struct DevProjectList {
    pub projects: Vec<DevProject>,
}

#[derive(Serialize)]
pub struct DevProjectSaved {
    pub project: DevProject,
}

#[derive(Serialize)]
pub struct DevOk {
    pub ok: bool,
}

#[derive(Serialize)]
pub struct DevHandoffSaved {
    pub pack: DevHandoffPack,
}

#[derive(Serialize)]
pub struct DevHandoffList {
    pub packs: Vec<DevHandoffPack>,
}

#[derive(Serialize)]
pub struct DevHandoffGot {
    pub pack: DevHandoffPack,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevSecretScan {
    pub findings: Vec<SecretFinding>,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct DevAcceptanceSaved {
    pub record: DevAcceptanceRecord,
}

#[derive(Serialize)]
pub struct DevAcceptanceList {
    pub records: Vec<DevAcceptanceRecord>,
}

#[derive(Serialize, Debug)]
pub struct DevAgentRunCandidates {
    pub runs: Vec<DevAgentRunCandidate>,
    /// 超出 limit 时为 true：前端如实提示「还有更多」，不静默截断。
    pub truncated: bool,
}

pub(crate) fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<DevProject> {
    let root_path: String = row.get("root_path")?;
    Ok(DevProject {
        id: row.get("id")?,
        name: row.get("name")?,
        exists: Path::new(&root_path).is_dir(),
        root_path,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub(crate) fn row_to_handoff(row: &rusqlite::Row<'_>) -> rusqlite::Result<DevHandoffPack> {
    Ok(DevHandoffPack {
        id: row.get("id")?,
        task_id: row.get("task_id")?,
        title: row.get("title")?,
        version: row.get("version")?,
        content_md: row.get("content_md")?,
        source_summary: row.get("source_summary")?,
        secret_scan: row.get("secret_scan")?,
        created_at: row.get("created_at")?,
        agent_source_id: row.get("agent_source_id")?,
        agent_session_external_id: row.get("agent_session_external_id")?,
        agent_session_title: row.get("agent_session_title")?,
        agent_session_available: row.get::<_, i64>("agent_session_available")? != 0,
    })
}

pub(crate) fn row_to_acceptance(row: &rusqlite::Row<'_>) -> rusqlite::Result<DevAcceptanceRecord> {
    let evidence_raw: String = row.get("evidence")?;
    // 损坏行（非 JSON 数组）降级为空数组：历史记录读取永远不能 500。
    let evidence: Vec<String> = serde_json::from_str(&evidence_raw).unwrap_or_default();
    Ok(DevAcceptanceRecord {
        id: row.get("id")?,
        subject_kind: row.get("subject_kind")?,
        subject_id: row.get("subject_id")?,
        verdict: row.get("verdict")?,
        summary: row.get("summary")?,
        evidence,
        created_at: row.get("created_at")?,
        agent_source_id: row.get("agent_source_id")?,
        agent_session_external_id: row.get("agent_session_external_id")?,
        agent_run_external_id: row.get("agent_run_external_id")?,
    })
}

/// Agent 弱引用三元组归一：全空 → 全 None；只给一部分 → Validation。
///
/// `require_run=false` 用于交接包（只关联会话，不绑定轮次）。
/// 这里只做形状校验；「是否真实存在」由各命令按自己的语义再查。
pub(crate) fn normalize_agent_refs(
    source_id: Option<String>,
    session_external_id: Option<String>,
    run_external_id: Option<String>,
    require_run: bool,
) -> AppResult<(Option<String>, Option<String>, Option<String>)> {
    let norm = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let source = norm(source_id);
    let session = norm(session_external_id);
    let run = norm(run_external_id);
    if source.is_none() && session.is_none() && run.is_none() {
        return Ok((None, None, None));
    }
    let pair_missing = source.is_none() || session.is_none();
    let run_missing = require_run && run.is_none();
    if pair_missing || run_missing {
        return Err(AppError::Validation(if require_run {
            "Agent 轮次关联必须同时提供 agentSourceId / agentSessionExternalId / agentRunExternalId"
                .into()
        } else {
            "Agent 会话关联必须同时提供 agentSourceId / agentSessionExternalId".into()
        }));
    }
    if !require_run && run.is_some() {
        return Err(AppError::Validation(
            "交接包只关联会话，不接受单一轮次字段".into(),
        ));
    }
    Ok((source, session, run))
}

/// 唯一索引冲突 → Conflict：dev_projects 的 root_path 唯一。
pub(crate) fn map_unique_conflict(err: rusqlite::Error) -> AppError {
    match &err {
        rusqlite::Error::SqliteFailure(e, _)
            if e.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            AppError::Conflict("该目录已登记为其他开发项目".into())
        }
        _ => AppError::from(err),
    }
}

/// source_summary / secret_scan 归一：空缺补 "{}"，非空必须是 JSON 对象。
/// 前端把扫描结果序列化后传回，这里守住列的 JSON 契约（坏值在写入前报错，
/// 不静默落库让读侧解析失败）。
pub(crate) fn normalize_json_object(raw: Option<String>, field: &str) -> AppResult<String> {
    match raw {
        None => Ok("{}".to_string()),
        Some(s) => {
            let s = s.trim();
            if s.is_empty() {
                return Ok("{}".to_string());
            }
            let value: serde_json::Value = serde_json::from_str(s)
                .map_err(|_| AppError::Validation(format!("{field} 必须是合法 JSON")))?;
            if !value.is_object() {
                return Err(AppError::Validation(format!("{field} 必须是 JSON 对象")));
            }
            Ok(s.to_string())
        }
    }
}

/// 项目列表：按 name 排序；exists 为读时计算的目录存在性。
pub fn dev_project_list_impl(db: &Db) -> AppResult<Vec<DevProject>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, root_path, note, created_at, updated_at
             FROM dev_projects ORDER BY name",
        )?;
        let rows = stmt.query_map([], row_to_project)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

// Resolve physical directory identity instead of relying on the spelling stored
// in the text UNIQUE index. Keep the user-visible path unchanged.
fn repo_path_conflicts(
    registered: &[(String, String)],
    current_id: Option<&str>,
    root_path: &str,
) -> AppResult<bool> {
    if registered
        .iter()
        .any(|(id, path)| Some(id.as_str()) == current_id && path == root_path)
    {
        // Legacy duplicates remain editable without rewriting or merging their IDs.
        return Ok(false);
    }
    let canonical = std::fs::canonicalize(root_path)
        .map_err(|e| AppError::Validation(format!("无法确认项目目录的实际路径：{e}")))?;
    for (id, path) in registered {
        if Some(id.as_str()) == current_id || !Path::new(path).is_absolute() {
            continue;
        }
        // Old missing/inaccessible paths cannot prove directory identity. Retain
        // those records; the existing SQL UNIQUE index still guards exact text.
        if std::fs::canonicalize(path)
            .ok()
            .is_some_and(|existing| existing == canonical)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn registered_repo_roots(conn: &rusqlite::Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT id,root_path FROM dev_projects ORDER BY id")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// 保存项目：id 空 = 新建（保留各自 created_at），否则按 id 更新。
/// root_path 必须是存在的绝对路径目录；root_path 唯一，冲突报 Conflict。
pub fn dev_project_save_impl(
    db: &Db,
    id: Option<String>,
    name: String,
    root_path: String,
    note: Option<String>,
) -> AppResult<DevProject> {
    let name = name.trim();
    let root_path = root_path.trim();
    if name.is_empty() {
        return Err(AppError::Validation("项目名称不能为空".into()));
    }
    if root_path.is_empty() {
        return Err(AppError::Validation("项目路径不能为空".into()));
    }
    let path = Path::new(root_path);
    if !path.is_absolute() {
        return Err(AppError::Validation("项目路径必须是绝对路径".into()));
    }
    if !path.is_dir() {
        return Err(AppError::Validation("项目路径不存在或不是目录".into()));
    }
    let note = note.unwrap_or_default();
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let registered = db.with_read(registered_repo_roots)?;
    if let Some(ref id) = id {
        if !registered.iter().any(|(existing_id, _)| existing_id == id) {
            return Err(AppError::NotFound(format!("开发项目不存在: {id}")));
        }
    }
    // Filesystem access can block (especially on mounted drives); do not hold
    // the database's writer lock while resolving directory aliases.
    if repo_path_conflicts(&registered, id.as_deref(), root_path)? {
        return Err(AppError::Conflict("该目录已登记为其他开发项目".into()));
    }
    let id = db.with_transaction(|conn| {
        // Compare the same path registry inside the serialized write transaction.
        // A concurrent registration/path change must be checked again by the caller.
        if registered_repo_roots(conn)? != registered {
            return Err(AppError::Conflict("开发项目目录登记已变化，请重试".into()));
        }
        let now = now_iso();
        match id {
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![id, name, root_path, note, now],
                )
                .map_err(map_unique_conflict)?;
                Ok(id)
            }
            Some(id) => {
                let updated = conn
                    .execute(
                        "UPDATE dev_projects SET name = ?1, root_path = ?2, note = ?3, updated_at = ?4
                         WHERE id = ?5",
                        params![name, root_path, note, now, id],
                    )
                    .map_err(map_unique_conflict)?;
                if updated == 0 {
                    return Err(AppError::NotFound(format!("开发项目不存在: {id}")));
                }
                Ok(id)
            }
        }
    })?;
    dev_project_get_impl(db, &id)
}

pub fn dev_project_get_impl(db: &Db, id: &str) -> AppResult<DevProject> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT id, name, root_path, note, created_at, updated_at
             FROM dev_projects WHERE id = ?1",
            params![id],
            row_to_project,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("开发项目不存在: {id}")))
    })
}

pub fn dev_project_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let deleted = db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM dev_projects WHERE id = ?1", params![id])?;
        Ok::<i64, AppError>(deleted as i64)
    })?;
    if deleted == 0 {
        return Err(AppError::NotFound(format!("开发项目不存在: {id}")));
    }
    Ok(())
}

/// 探测目录的 git 状态：转发 devwork::git::probe（只读，不落库）。
pub fn dev_project_probe_impl(root_path: String) -> DevGitInfo {
    git::probe(root_path.trim())
}

/// 保存交接文档（按版本追加）：version = 同键当前最大版本 + 1。
/// 版本键：task_id 有值用 task_id；为空用 title（task_id IS NULL AND title = ?）。
///
/// v50：可同时登记「交给哪个 Agent 会话」；会话必须真实存在（不以标题猜身份），
/// 身份口径与 task_agent_links 一致：`(source_id, agent_sessions.external_id)`。
pub fn dev_handoff_save_impl(
    db: &Db,
    task_id: Option<String>,
    title: String,
    content_md: String,
    source_summary: Option<String>,
    secret_scan: Option<String>,
    agent_source_id: Option<String>,
    agent_session_external_id: Option<String>,
) -> AppResult<DevHandoffPack> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::Validation("交接文档标题不能为空".into()));
    }
    // 空串按未关联处理，保持「task_id 为空 → 以 title 为键」的一致语义
    let task_id = task_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let source_summary = normalize_json_object(source_summary, "source_summary")?;
    let secret_scan = normalize_json_object(secret_scan, "secret_scan")?;
    let (agent_source_id, agent_session_external_id, _) =
        normalize_agent_refs(agent_source_id, agent_session_external_id, None, false)?;
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        // 版本号在写连接上查询 + 插入（同一互斥锁内串行），不存在并发重号
        let version: i64 = match &task_id {
            Some(tid) => conn.query_row(
                "SELECT COALESCE(MAX(version), 0) + 1 FROM dev_handoff_packs WHERE task_id = ?1",
                params![tid],
                |r| r.get(0),
            )?,
            None => conn.query_row(
                "SELECT COALESCE(MAX(version), 0) + 1 FROM dev_handoff_packs
                 WHERE task_id IS NULL AND title = ?1",
                params![title],
                |r| r.get(0),
            )?,
        };
        if let (Some(src), Some(ses)) = (&agent_source_id, &agent_session_external_id) {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2)",
                params![src, ses],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "Agent 会话不存在：{src}/{ses}"
                )));
            }
        }
        conn.execute(
            "INSERT INTO dev_handoff_packs
             (id, task_id, title, version, content_md, source_summary, secret_scan, created_at,
              agent_source_id, agent_session_external_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                task_id,
                title,
                version,
                content_md,
                source_summary,
                secret_scan,
                now,
                agent_source_id,
                agent_session_external_id
            ],
        )?;
        Ok(())
    })?;
    dev_handoff_get_impl(db, &id)
}

/// 交接文档列表：created_at 倒序（同秒再按 version 倒序）。
/// limit 默认 20、上限 100；task_id 有值时只返回该任务的版本。
pub fn dev_handoff_list_impl(
    db: &Db,
    task_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<DevHandoffPack>> {
    // 0/负数按默认窗口处理，超上限收敛到 100（响应体积可控）
    let limit = limit.unwrap_or(20).clamp(1, 100);
    let task_id = task_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    db.with_read(|conn| {
        let filtered = task_id.is_some();
        let mut stmt = conn.prepare(&if filtered {
            format!(
                "{HANDOFF_SELECT} WHERE p.task_id = ?1
                 ORDER BY p.created_at DESC, p.version DESC LIMIT ?2"
            )
        } else {
            format!(
                "{HANDOFF_SELECT}
                 ORDER BY p.created_at DESC, p.version DESC LIMIT ?1"
            )
        })?;
        let rows = if let Some(tid) = task_id {
            stmt.query_map(params![tid, limit], row_to_handoff)?
        } else {
            stmt.query_map(params![limit], row_to_handoff)?
        };
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn dev_handoff_get_impl(db: &Db, id: &str) -> AppResult<DevHandoffPack> {
    db.with_read(|conn| {
        conn.query_row(
            &format!("{HANDOFF_SELECT} WHERE p.id = ?1"),
            params![id],
            row_to_handoff,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("交接文档不存在: {id}")))
    })
}

pub fn dev_handoff_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let deleted = db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM dev_handoff_packs WHERE id = ?1", params![id])?;
        Ok::<i64, AppError>(deleted as i64)
    })?;
    if deleted == 0 {
        return Err(AppError::NotFound(format!("交接文档不存在: {id}")));
    }
    Ok(())
}

/// 对一组文本做敏感内容扫描：转发 devwork::secrets::scan。
/// 输出只含位置与类型，不含命中原文；truncated 表示某文本超行数上限。
pub fn dev_handoff_secret_scan_impl(texts: Vec<String>) -> DevSecretScan {
    let outcome = secrets::scan(&texts);
    DevSecretScan {
        findings: outcome.findings,
        truncated: outcome.truncated,
    }
}

/// 写入验收记录（只追加）：subject_kind/verdict 命令层先校验，CHECK 兜底。
/// 不校验任务/规划是否存在：弱关联，失效展示由前端负责。
///
/// v50：可标注本次人工验收针对哪个 Agent 轮次。给了三元组就必须真实存在
/// （来源 + 会话 + 轮次），避免前端拼错身份或伪造「某轮次已验收」。
/// 记录本身仍然只由用户显式选择结论后写入，Agent 完成事件不会自动落库。
pub fn dev_acceptance_record_create_impl(
    db: &Db,
    subject_kind: String,
    subject_id: String,
    verdict: String,
    summary: String,
    evidence: Option<Vec<String>>,
    agent_source_id: Option<String>,
    agent_session_external_id: Option<String>,
    agent_run_external_id: Option<String>,
) -> AppResult<DevAcceptanceRecord> {
    if !SUBJECT_KINDS.contains(&subject_kind.as_str()) {
        return Err(AppError::Validation(format!(
            "subject_kind 只允许 {} 之一，收到 {:?}",
            SUBJECT_KINDS.join(" | "),
            subject_kind
        )));
    }
    if !VERDICTS.contains(&verdict.as_str()) {
        return Err(AppError::Validation(format!(
            "verdict 只允许 {} 之一，收到 {:?}",
            VERDICTS.join(" | "),
            verdict
        )));
    }
    let subject_id = subject_id.trim();
    if subject_id.is_empty() {
        return Err(AppError::Validation("subject_id 不能为空".into()));
    }
    let (agent_source_id, agent_session_external_id, agent_run_external_id) = normalize_agent_refs(
        agent_source_id,
        agent_session_external_id,
        agent_run_external_id,
        true,
    )?;
    // 空缺补 '[]'，否则序列化为 JSON 数组字符串（列契约：合法 JSON）
    let evidence_json = match evidence {
        None => "[]".to_string(),
        Some(items) => serde_json::to_string(&items)?,
    };
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        if let (Some(src), Some(ses), Some(run)) = (
            &agent_source_id,
            &agent_session_external_id,
            &agent_run_external_id,
        ) {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM agent_runs r
                    JOIN agent_sessions s ON s.id = r.session_id
                    WHERE s.source_id = ?1 AND s.external_id = ?2
                      AND r.external_run_id = ?3 AND r.origin = 'real'
                 )",
                params![src, ses, run],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "Agent 轮次不存在：{src}/{ses}/{run}"
                )));
            }
        }
        conn.execute(
            "INSERT INTO dev_acceptance_records
             (id, subject_kind, subject_id, verdict, summary, evidence, created_at,
              agent_source_id, agent_session_external_id, agent_run_external_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                subject_kind,
                subject_id,
                verdict,
                summary,
                evidence_json,
                now,
                agent_source_id,
                agent_session_external_id,
                agent_run_external_id
            ],
        )?;
        Ok(())
    })?;
    Ok(DevAcceptanceRecord {
        id,
        subject_kind,
        subject_id: subject_id.to_string(),
        verdict,
        summary,
        evidence: serde_json::from_str(&evidence_json).unwrap_or_default(),
        created_at: now,
        agent_source_id,
        agent_session_external_id,
        agent_run_external_id,
    })
}

/// 验收记录列表：created_at 倒序；subject_kind/subject_id 可选过滤；
/// limit 默认 50、上限 200。
pub fn dev_acceptance_record_list_impl(
    db: &Db,
    subject_kind: Option<String>,
    subject_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<DevAcceptanceRecord>> {
    let limit = limit.unwrap_or(50).clamp(1, 200);
    db.with_read(|conn| {
        // 过滤条件全部是字符串绑定，按出现顺序生成占位符
        let mut binds: Vec<String> = Vec::new();
        let mut sql = "SELECT id, subject_kind, subject_id, verdict, summary, evidence, created_at,
                              agent_source_id, agent_session_external_id, agent_run_external_id
                       FROM dev_acceptance_records"
            .to_string();
        if let Some(kind) = subject_kind.filter(|s| !s.trim().is_empty()) {
            binds.push(kind);
            sql.push_str(&format!(" WHERE subject_kind = ?{}", binds.len()));
        }
        if let Some(sid) = subject_id.filter(|s| !s.trim().is_empty()) {
            if binds.is_empty() {
                sql.push_str(" WHERE");
            } else {
                sql.push_str(" AND");
            }
            binds.push(sid);
            sql.push_str(&format!(" subject_id = ?{}", binds.len()));
        }
        sql.push_str(&format!(
            // created_at 相同（同一秒内追加多条）时必须有稳定的第二排序键，
            // 否则 LIMIT 边界行会随查询计划变化。id 升序是本查询的公共契约。
            " ORDER BY created_at DESC, id ASC LIMIT ?{}",
            binds.len() + 1
        ));
        binds.push(limit.to_string());
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(binds.iter()), row_to_acceptance)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

/// 列出「当前任务关联会话里已完成、尚未被同一任务验收记录引用」的 Agent 轮次。
///
/// 只读派生，不落库、不自动创建验收记录：
/// - 关联链：task_agent_links ∪ 本任务交接包绑定的会话（v50）→ agent_sessions
///   → agent_runs（origin='real'）；
/// - 只取 `status='completed'`（失败轮次属于问题排查，不进验收候选）；
/// - 已登记过的轮次仍返回，并带 `accepted_*`，供前端展示「已验收」而不是隐藏；
/// - 按结束时间倒序，limit 默认 10 / 上限 50，超限 `truncated=true`。
pub fn dev_acceptance_agent_runs_impl(
    db: &Db,
    task_id: String,
    limit: Option<i64>,
) -> AppResult<DevAgentRunCandidates> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(AppError::Validation("task_id 不能为空".into()));
    }
    let limit = limit.unwrap_or(10).clamp(1, 50);
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "WITH raw AS (
                SELECT source_id, session_external_id, MAX(origin) AS origin
                FROM task_agent_links
                WHERE task_id = ?1
                GROUP BY source_id, session_external_id
                UNION ALL
                -- v50：交接包已绑定的会话同样属于本任务的执行链（不要求再手工关联）
                SELECT agent_source_id, agent_session_external_id, 'handoff' AS origin
                FROM dev_handoff_packs
                WHERE task_id = ?1
                  AND agent_source_id IS NOT NULL
                  AND agent_session_external_id IS NOT NULL
             ),
             linked AS (
                SELECT source_id, session_external_id,
                       CASE WHEN MAX(origin) = 'user' THEN 'user'
                            WHEN MAX(origin) = 'handoff' THEN 'handoff'
                            ELSE 'auto' END AS link_origin
                FROM raw
                GROUP BY source_id, session_external_id
             )
             SELECT l.source_id, l.session_external_id, l.link_origin,
                    s.id AS session_id, s.title AS session_title, s.status AS session_status,
                    r.external_run_id, r.task_title AS run_task_title,
                    r.status AS run_status, r.ended_at, r.updated_at,
                    ar.id AS accepted_record_id, ar.verdict AS accepted_verdict,
                    ar.created_at AS accepted_at
             FROM linked l
             JOIN agent_sessions s
               ON s.source_id = l.source_id AND s.external_id = l.session_external_id
             JOIN agent_runs r
               ON r.session_id = s.id AND r.origin = 'real'
             LEFT JOIN dev_acceptance_records ar
               ON ar.subject_kind = 'task' AND ar.subject_id = ?1
              AND ar.agent_source_id = l.source_id
              AND ar.agent_session_external_id = l.session_external_id
              AND ar.agent_run_external_id = r.external_run_id
             WHERE s.origin = 'real'
               AND r.status = 'completed'
               AND r.external_run_id IS NOT NULL
             ORDER BY COALESCE(r.ended_at, r.updated_at) DESC, r.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![task_id, limit + 1], |r| {
            Ok(DevAgentRunCandidate {
                source_id: r.get(0)?,
                session_external_id: r.get(1)?,
                link_origin: r.get(2)?,
                session_id: r.get(3)?,
                session_title: r.get(4)?,
                session_status: r.get(5)?,
                run_external_id: r.get(6)?,
                run_task_title: r.get(7)?,
                run_status: r.get(8)?,
                ended_at: r.get(9)?,
                updated_at: r.get(10)?,
                accepted_record_id: r.get(11)?,
                accepted_verdict: r.get(12)?,
                accepted_at: r.get(13)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        let truncated = out.len() as i64 > limit;
        out.truncate(limit as usize);
        Ok(DevAgentRunCandidates {
            runs: out,
            truncated,
        })
    })
}
