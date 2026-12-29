//! 功能设计评审记录使用生命周期操作回执，方案与当时的文档版本一起保留。
//! 功能排期、优先级和状态流转不改变评审对象。
use super::*;
use crate::collab::util::now_iso;

const REVIEW: &str = "feature_design_review";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub link_id: String,
    pub document_id: String,
    pub title: String,
    pub version: i64,
    pub revision: i64,
    pub kind: String,
    pub status: String,
    pub plan_id: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Subject {
    pub title: String,
    pub description: String,
    pub criteria: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub subject: Subject,
    pub feature_id: String,
    pub planning_project_id: String,
    pub sequence: i64,
    pub state: String,
    pub scope_version: String,
    pub solution: String,
    pub note: String,
    pub documents: Vec<Material>,
    pub actor: String,
    pub at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPage {
    pub subject: Subject,
    pub state: String,
    pub scope_version: String,
    pub sequence: i64,
    pub documents: Vec<Material>,
    pub read_only: bool,
    pub history: Vec<Record>,
    pub truncated: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub scope: DesignScope,
    pub operation_id: String,
    pub expected_sequence: i64,
    pub scope_version: String,
    pub action: String,
    #[serde(default)]
    pub solution: String,
    #[serde(default)]
    pub note: String,
}

fn materials(
    conn: &Connection,
    scope: &DesignScope,
) -> AppResult<(String, Subject, Vec<Material>)> {
    let feature = conn.query_row(
        "SELECT title,description,acceptance_criteria FROM planning_features WHERE id=?1 AND project_id=?2",
        params![scope.feature_id,scope.planning_project_id],
        |r| Ok(Subject {title:r.get(0)?,description:r.get(1)?,criteria:r.get(2)?}),
    )?;
    let mut stmt = conn.prepare(
        "SELECT l.id,d.id,d.title,d.version,d.revision,d.kind,d.status,d.project_id
        FROM collab_visual_links l
        JOIN collab_visual_docs d ON d.id=l.document_id AND d.workspace_project_id IN ('',?1)
        JOIN planning_projects p ON p.id=d.project_id AND p.workspace_project_id=?1
        WHERE l.workspace_project_id=?1 AND l.target_kind='planning_feature'
        AND l.target_id=?2 AND l.relation='illustrates' ORDER BY l.id LIMIT 101",
    )?;
    let docs = stmt
        .query_map(params![scope.workspace_project_id, scope.feature_id], |r| {
            Ok(Material {
                link_id: r.get(0)?,
                document_id: r.get(1)?,
                title: r.get(2)?,
                version: r.get(3)?,
                revision: r.get(4)?,
                kind: r.get(5)?,
                status: r.get(6)?,
                plan_id: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if docs.len() > 100 {
        return Err(AppError::Validation(
            "关联设计超过 100 项，请拆分功能后再评审".into(),
        ));
    }
    Ok((request_digest(&(scope, &feature, &docs))?, feature, docs))
}

pub(super) fn page(conn: &Connection, scope: &DesignScope, limit: usize) -> AppResult<ReviewPage> {
    let (_, read_only) = scope.feature_state(conn, &Actor::ui())?;
    let (scope_version, subject, documents) = materials(conn, scope)?;
    let mut stmt = conn.prepare(
        "SELECT result_json FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.featureId')=?3
        ORDER BY json_extract(result_json,'$.sequence') DESC LIMIT ?4",
    )?;
    let mut history = stmt
        .query_map(
            params![
                scope.workspace_project_id,
                REVIEW,
                scope.feature_id,
                limit + 1
            ],
            |r| r.get::<_, String>(0),
        )?
        .map(|raw| Ok(serde_json::from_str::<Record>(&raw?)?))
        .collect::<AppResult<Vec<_>>>()?;
    let truncated = history.len() > limit;
    history.truncate(limit);
    let state = match history.first() {
        None if documents.is_empty() => "optional",
        None => "unsubmitted",
        Some(last) if last.scope_version != scope_version => "stale",
        Some(last) => last.state.as_str(),
    }
    .to_string();
    let sequence = history.first().map_or(0, |r| r.sequence);
    Ok(ReviewPage {
        subject,
        state,
        sequence,
        scope_version,
        documents,
        read_only,
        history,
        truncated,
    })
}

pub fn read(db: &Db, scope: &DesignScope) -> AppResult<ReviewPage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = page(&tx, scope, 20)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn write(db: &Db, request: &Request) -> AppResult<Record> {
    let actor = Actor::ui();
    actor.require_review()?;
    db.with_transaction(|conn| write_in_conn(conn, &actor, request))
}

fn write_in_conn(conn: &Connection, actor: &Actor, request: &Request) -> AppResult<Record> {
    let scope = &request.scope;
    let root = &scope.workspace_project_id;
    let digest = request_digest(request)?;
    let current = page(conn, scope, 1)?;
    if current.read_only {
        return Err(AppError::Forbidden(
            "已归档项目或计划只能查看设计评审".into(),
        ));
    }
    if let Some(saved) =
        operation_replay(conn, actor, root, &request.operation_id, REVIEW, &digest)?
    {
        return Ok(saved);
    }
    if current.sequence != request.expected_sequence
        || request.scope_version != current.scope_version
    {
        return Err(AppError::Conflict(
            "设计、功能内容或评审状态已变化，请重新核对".into(),
        ));
    }
    let last = current.history.first();
    let (state, solution, summary) = match request.action.as_str() {
        "submit" if current.state != "pending" => {
            let text = validate_text(&request.solution, "技术方案", 12000, true)?;
            if current.state != "stale" && last.is_some_and(|r| r.solution == text) {
                return Err(AppError::Validation(
                    "请修改技术方案或设计后重新提交".into(),
                ));
            }
            ("pending", text, "已提交设计与技术方案评审")
        }
        "approve" | "reject" if current.state == "pending" => {
            if !request.solution.is_empty() {
                return Err(AppError::Validation("评审时不能修改已提交的方案".into()));
            }
            let text = last
                .ok_or_else(|| AppError::Conflict("请先提交方案".into()))?
                .solution
                .clone();
            if request.action == "approve" {
                ("approved", text, "设计与技术方案评审通过")
            } else {
                ("changes_requested", text, "设计与技术方案已退回修改")
            }
        }
        _ => {
            return Err(AppError::Conflict(
                "当前评审状态不允许该操作，请刷新".into(),
            ))
        }
    };
    let note = validate_text(&request.note, "评审意见", 3000, request.action == "reject")?;
    let record = Record {
        subject: current.subject,
        feature_id: scope.feature_id.clone(),
        planning_project_id: scope.planning_project_id.clone(),
        sequence: current.sequence + 1,
        state: state.into(),
        scope_version: current.scope_version,
        solution,
        note,
        documents: current.documents,
        actor: actor.id.clone(),
        at: now_iso(),
    };
    record_operation(
        conn,
        actor,
        root,
        &request.operation_id,
        REVIEW,
        &digest,
        &record,
    )?;
    crate::project_hub::service::append_project_event(
        conn,
        root,
        REVIEW,
        summary,
        serde_json::json!({"featureId":scope.feature_id,"planningProjectId":scope.planning_project_id,
                "sequence":record.sequence,"state":record.state,"operationId":request.operation_id}),
    )?;
    Ok(record)
}

pub(crate) fn ensure_approved(conn: &Connection, root: &str, feature: &str) -> AppResult<bool> {
    let required: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM collab_visual_links WHERE workspace_project_id=?1
            AND target_kind='planning_feature' AND target_id=?2 AND relation='illustrates')
         OR EXISTS(SELECT 1 FROM development_lifecycle_operations WHERE workspace_project_id=?1
            AND action=?3 AND json_extract(result_json,'$.featureId')=?2)",
        params![root, feature, REVIEW],
        |r| r.get(0),
    )?;
    if !required {
        return Ok(false);
    }
    let plan: Option<String> = conn
        .query_row(
            "SELECT f.project_id FROM planning_features f
        JOIN planning_projects p ON p.id=f.project_id WHERE f.id=?1 AND p.workspace_project_id=?2",
            params![feature, root],
            |r| r.get(0),
        )
        .optional()?;
    let Some(plan) = plan else {
        return Err(AppError::NotFound("功能不属于当前开发项目".into()));
    };
    let scope = DesignScope {
        workspace_project_id: root.into(),
        planning_project_id: plan,
        feature_id: feature.into(),
    };
    match page(conn, &scope, 1)?.state.as_str() {
        "optional" => Err(AppError::Conflict("设计关联已失效，请重新核对".into())),
        "approved" => Ok(true),
        "stale" => Err(AppError::Conflict(
            "设计或需求已变化，请在关联设计中重新提交评审".into(),
        )),
        "changes_requested" => Err(AppError::Validation(
            "设计评审已退回，请修改后重新提交".into(),
        )),
        _ => Err(AppError::Validation(
            "请先在关联设计中提交技术方案并通过人工评审".into(),
        )),
    }
}

#[tauri::command]
pub fn development_design_review(
    db: State<'_, Arc<Db>>,
    scope: DesignScope,
) -> AppResult<ReviewPage> {
    read(&db, &scope)
}
#[tauri::command]
pub fn development_design_review_write<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    request: Request,
) -> AppResult<Record> {
    if !matches!(window.label(), "main" | "workspace") {
        return Err(AppError::Forbidden("请在本机工作空间评审".into()));
    }
    write(&db, &request)
}
