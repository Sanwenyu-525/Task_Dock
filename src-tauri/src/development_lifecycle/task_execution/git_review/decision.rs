//! 人工结论绑定已核对的代码范围。任务和交接报告的入口共享同一仓库、集成任务的整改链。
use super::*;
use crate::collab::util::{now_iso, validate_text};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

const DECISION: &str = "task_code_decision";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewKey {
    pub target: GitReviewTarget,
    pub receipt_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub key: ReviewKey,
    pub operation_id: String,
    pub verdict: String,
    pub note: String,
    pub expected_digest: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub receipt_id: String,
    pub task_id: String,
    pub dev_project_id: String,
    pub integration_task_id: String,
    pub from_commit: String,
    pub to_commit: String,
    pub verdict: String,
    pub note: String,
    pub actor: String,
    pub at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub decision: Option<Decision>,
    pub correction: Option<Decision>,
    pub current: bool,
    pub patch: Option<String>,
    pub digest: Option<String>,
    pub reason: Option<String>,
}

fn decision(conn: &Connection, root: &str, id: &str) -> AppResult<Option<Decision>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT result_json FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.receiptId')=?3",
            params![root, DECISION, id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
}

fn latest(conn: &Connection, s: &GitReviewSnapshot) -> AppResult<String> {
    Ok(conn.query_row(
        "SELECT operation_id FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND action=?2 AND actor_id=?3
          AND json_extract(result_json,'$.snapshot.target.taskId')=?4
          AND json_extract(result_json,'$.snapshot.repository.devProjectId')=?5
          AND json_extract(result_json,'$.snapshot.candidate.integrationTaskId')=?6
        ORDER BY created_at DESC,rowid DESC LIMIT 1",
        params![
            s.target.workspace_project_id,
            ACTION,
            Actor::ui().id,
            s.target.task_id,
            s.repository.dev_project_id,
            s.candidate.integration_task_id
        ],
        |r| r.get(0),
    )?)
}

fn load(conn: &Connection, key: &ReviewKey) -> AppResult<GitReviewSnapshot> {
    storage::context(conn, &key.target)?;
    let raw: String = conn
        .query_row(
            "SELECT result_json FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND actor_id=?2 AND action=?3 AND operation_id=?4",
            params![
                key.target.workspace_project_id,
                Actor::ui().id,
                ACTION,
                key.receipt_id
            ],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("未找到代码核对记录".into()))?;
    let row: GitReviewReceipt = serde_json::from_str(&raw)?;
    if row.operation_id != key.receipt_id || row.snapshot.target != key.target {
        return Err(stale());
    }
    Ok(row.snapshot)
}

fn verify(s: &GitReviewSnapshot) -> AppResult<()> {
    let (current, files, truncated) =
        source::verify(&s.repository, &s.candidate.integration_task_id)?;
    if current.from_commit != s.candidate.from_commit
        || current.to_commit != s.candidate.to_commit
        || request_digest(&files)? != request_digest(&s.files)?
        || truncated != s.files_truncated
    {
        return Err(AppError::Conflict(
            "提交范围已变化，请重新核对并登记最新提交".into(),
        ));
    }
    Ok(())
}

fn bound(conn: &Connection, s: &GitReviewSnapshot) -> AppResult<()> {
    if !storage::repositories(conn, &s.target)?.contains(&s.repository) {
        return Err(AppError::Conflict("代码仓库关联已变化，请重新核对".into()));
    }
    Ok(())
}

pub fn read(db: &Db, key: &ReviewKey) -> AppResult<Detail> {
    let root = &key.target.workspace_project_id;
    let (s,mut detail)=db.with_read(|conn|{
        let tx=conn.unchecked_transaction()?;
        let s=load(&tx,key)?;
        let decision=decision(&tx,root,&key.receipt_id)?;
        let current=latest(&tx,&s)?==key.receipt_id;
        let raw:Option<String>=tx.query_row("SELECT result_json FROM development_lifecycle_operations
            WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.taskId')=?3
            AND json_extract(result_json,'$.devProjectId')=?4 AND json_extract(result_json,'$.integrationTaskId')=?5
            AND json_extract(result_json,'$.receiptId')<>?6 ORDER BY created_at DESC,rowid DESC LIMIT 1",
            params![root,DECISION,s.target.task_id,s.repository.dev_project_id,s.candidate.integration_task_id,key.receipt_id],|r|r.get(0)).optional()?;
        let correction=raw.map(|r|serde_json::from_str::<Decision>(&r)).transpose()?.filter(|d|d.verdict=="changes_requested" && current);
        let reason=bound(&tx,&s).err().map(|e|e.to_string());
        tx.commit()?;
        Ok((s,Detail{decision,correction,current,reason,patch:None,digest:None}))
    })?;
    if detail.current && detail.reason.is_none() {
        match verify(&s).and_then(|_| source::patch(&s)) {
            Ok(patch) => {
                detail.digest = Some(request_digest(&(&s, &patch))?);
                detail.patch = Some(patch);
            }
            Err(err) => detail.reason = Some(err.to_string()),
        }
    }
    Ok(detail)
}

pub fn write(db: &Db, input: &Request) -> AppResult<Decision> {
    let actor = Actor::ui();
    actor.require_review()?;
    let key = &input.key;
    let root = &key.target.workspace_project_id;
    let digest = request_digest(input)?;
    let replay = |conn: &Connection| -> AppResult<Option<Decision>> {
        if storage::context(conn, &key.target)?.task.read_only {
            return Err(AppError::Forbidden("归档项目或任务只能查看代码评审".into()));
        }
        operation_replay(conn, &actor, root, &input.operation_id, DECISION, &digest)
    };
    if let Some(old) = db.with_read(replay)? {
        return Ok(old);
    }
    if !matches!(input.verdict.as_str(), "approve" | "changes_requested") {
        return Err(AppError::Validation("请选择通过或退回修改".into()));
    }
    let note = validate_text(
        &input.note,
        "评审意见",
        3000,
        input.verdict == "changes_requested",
    )?;
    let detail = read(db, key)?;
    if !detail.current
        || detail.decision.is_some()
        || detail.digest.as_deref() != Some(input.expected_digest.as_str())
    {
        return Err(AppError::Conflict(
            "核对记录或变更内容已变化，请重新读取".into(),
        ));
    }
    db.with_transaction(|conn|{
        if let Some(old)=replay(conn)? {return Ok(old);}
        let s=load(conn,key)?;
        bound(conn,&s)?;
        if latest(conn,&s)?!=key.receipt_id || decision(conn,root,&key.receipt_id)?.is_some()
            || request_digest(&(&s,detail.patch.as_deref().unwrap_or_default()))?!=input.expected_digest {return Err(stale());}
        let c=&s.candidate;
        if input.verdict=="approve" {
            let rejected:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
                WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.taskId')=?3
                AND json_extract(result_json,'$.devProjectId')=?4 AND json_extract(result_json,'$.toCommit')=?5
                AND json_extract(result_json,'$.verdict')='changes_requested')",
                params![root,DECISION,s.target.task_id,s.repository.dev_project_id,c.to_commit],|r|r.get(0))?;
            if rejected {return Err(AppError::Validation("该提交已被退回，请保存新的修复提交后再评审".into()));}
        }
        let saved=Decision{receipt_id:key.receipt_id.clone(),task_id:key.target.task_id.clone(),
            dev_project_id:s.repository.dev_project_id,integration_task_id:c.integration_task_id.clone(),
            from_commit:c.from_commit.clone(),to_commit:c.to_commit.clone(),verdict:input.verdict.clone(),note,actor:actor.id.clone(),at:now_iso()};
        record_operation(conn,&actor,root,&input.operation_id,DECISION,&digest,&saved)?;
        crate::project_hub::service::append_project_event(conn,root,DECISION,
            if input.verdict=="approve" {"代码评审通过"}else{"代码评审退回修改"},
            serde_json::json!({"receiptId":key.receipt_id,"taskId":key.target.task_id,"commit":c.to_commit,"operationId":input.operation_id}))?;
        Ok(saved)
    })
}

pub(crate) fn approved(
    conn: &Connection,
    root: &str,
    feature: &str,
) -> AppResult<Vec<GitReviewSnapshot>> {
    let mut stmt=conn.prepare("WITH ranked AS (SELECT o.operation_id,o.result_json,
        ROW_NUMBER() OVER(PARTITION BY l.task_id,json_extract(o.result_json,'$.snapshot.repository.devProjectId'),
        json_extract(o.result_json,'$.snapshot.candidate.integrationTaskId') ORDER BY o.created_at DESC,o.rowid DESC) AS rn
        FROM development_lifecycle_operations o JOIN planning_feature_task_links l
        ON l.workspace_project_id=o.workspace_project_id AND l.task_id=json_extract(o.result_json,'$.snapshot.target.taskId')
        WHERE o.workspace_project_id=?1 AND l.feature_id=?2 AND o.action=?3 AND o.actor_id=?4)
        SELECT operation_id,result_json FROM ranked WHERE rn=1 LIMIT 101")?;
    let mut rows = stmt.query(params![root, feature, ACTION, Actor::ui().id])?;
    let mut snapshots = Vec::new();
    while let Some(r) = rows.next()? {
        if snapshots.len() >= 100 {
            return Err(AppError::Validation(
                "代码评审范围超过 100 项，请拆分功能".into(),
            ));
        }
        let id: String = r.get(0)?;
        let s = serde_json::from_str::<GitReviewReceipt>(&r.get::<_, String>(1)?)?.snapshot;
        let c = &s.candidate;
        if !decision(conn, root, &id)?.is_some_and(|d| {
            d.verdict == "approve"
                && d.to_commit == c.to_commit
                && d.from_commit == c.from_commit
                && d.dev_project_id == s.repository.dev_project_id
                && d.task_id == s.target.task_id
                && d.integration_task_id == c.integration_task_id
        }) {
            return Err(AppError::Validation(format!(
                "任务「{}」的 {} 尚未通过代码评审，请核对最新提交",
                s.task_title, c.integration_task_id
            )));
        }
        bound(conn, &s)?;
        snapshots.push(s);
    }
    Ok(snapshots)
}

pub(crate) fn recheck(db: &Db, root: &str, feature: &str) -> AppResult<()> {
    for s in db.with_read(|conn| approved(conn, root, feature))? {
        verify(&s)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn development_code_review<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    key: ReviewKey,
) -> AppResult<Detail> {
    desktop(webview, db, move |db| read(db, &key)).await
}
#[tauri::command]
pub async fn development_code_decide<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: State<'_, Arc<Db>>,
    input: Request,
) -> AppResult<Decision> {
    desktop(webview, db, move |db| write(db, &input)).await
}
