//! 人物关系解除：完整阶段指纹预览、确认与响应原子提交。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::bump_revision_from,
};
use super::relations::KIND;
use crate::agent_access::{store::WriteGuard, Principal};
use crate::commands::novel_workspace as business;
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn preview(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let relation =
        business::read_relation_in_project(conn, project, id).map_err(hide_missing_resource)?;
    let mut stmt = conn.prepare("SELECT id,label,relation_type,change_reason,chapter_id,scene_id,
        start_event_id,end_event_id,effective_from,effective_to,is_current,sort_order,created_at,updated_at
        FROM novel_relation_stages WHERE project_id=?1 AND relation_id=?2 ORDER BY id")?;
    let rows = stmt.query_map(params![project,id], |r| Ok(json!({
        "id":r.get::<_,String>(0)?, "label":r.get::<_,String>(1)?, "relationType":r.get::<_,String>(2)?,
        "changeReason":r.get::<_,String>(3)?, "chapterId":r.get::<_,Option<String>>(4)?,
        "sceneId":r.get::<_,Option<String>>(5)?, "startEventId":r.get::<_,Option<String>>(6)?,
        "endEventId":r.get::<_,Option<String>>(7)?, "effectiveFrom":r.get::<_,String>(8)?,
        "effectiveTo":r.get::<_,String>(9)?, "isCurrent":r.get::<_,bool>(10)?,
        "sortOrder":r.get::<_,i64>(11)?, "createdAt":r.get::<_,String>(12)?, "updatedAt":r.get::<_,String>(13)?
    })))?;
    let stages = rows.collect::<Result<Vec<_>, _>>()?;
    let target = json!(relation);
    let hash = idempotency::fingerprint(
        "novel.character_relation.delete",
        &json!({"projectId":project,"target":target,"stages":stages}),
    );
    let summaries: Vec<Value> = stages
        .iter()
        .map(|r| {
            json!({"id":r["id"],"label":r["label"],
        "relationType":r["relationType"],"isCurrent":r["isCurrent"],"updatedAt":r["updatedAt"]})
        })
        .collect();
    Ok(
        json!({"projectId":project,"target":target,"relationStages":summaries,
        "impact":{"relationStages":stages.len(),"charactersDeleted":0},"previewHash":hash}),
    )
}

pub fn preview_relation_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview(conn, &project, id)
    })
}

pub fn delete_relation(
    db: &Db,
    p: &Principal,
    project: &str,
    input: super::DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.character_relation.delete",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("删除结果必须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("解除关系必须明确 confirm=true".into()));
            }
            let current = preview(conn, &project, &input.id)?;
            if current["target"]["revision"].as_i64() != Some(input.expected_revision)
                || current["previewHash"].as_str() != Some(input.preview_hash.as_str())
            {
                return Err(AppError::Conflict(
                    "关系或阶段已变化，请重新预览并确认".into(),
                ));
            }
            business::delete_relation_in_project(conn, &project, &input.id)?;
            let revision = bump_revision_from(
                conn,
                KIND,
                &input.id,
                Some(input.expected_revision),
                p,
                current["target"]["updatedAt"].as_str().unwrap(),
                &crate::agents::now_iso(),
                "",
            )?;
            stacked.record_operation(conn, KIND, &input.id)?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":revision,
                "impact":current["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
