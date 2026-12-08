//! 卷/章删除：同快照预览、确认、版本前置条件、结果与业务同事务提交。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
    revision::{bump_revision_from, read_revision_snapshot},
};
use crate::agent_access::{store::WriteGuard, Principal};
use crate::commands::{novel_delete_impact as impact, project_workspace as business};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

fn chapter_research_fingerprint_rows(
    conn: &Connection,
    project: &str,
    kind: DeleteKind,
    id: &str,
) -> AppResult<Vec<Value>> {
    let scope = match kind {
        DeleteKind::Chapter => "chapter_id=?2",
        DeleteKind::Volume => {
            "chapter_id IN (SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)"
        }
    };
    let mut statement = conn.prepare(&format!(
        "SELECT * FROM novel_chapter_research WHERE project_id=?1 AND {scope} ORDER BY id"
    ))?;
    persistent_rows(&mut statement, project, id)
}

fn scene_research_fingerprint_rows(
    conn: &Connection,
    project: &str,
    kind: DeleteKind,
    id: &str,
) -> AppResult<Vec<Value>> {
    let chapters = match kind {
        DeleteKind::Chapter => "SELECT id FROM novel_chapters WHERE project_id=?1 AND id=?2",
        DeleteKind::Volume => "SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2",
    };
    let mut statement = conn.prepare(&format!(
        "SELECT * FROM novel_object_research WHERE project_id=?1 AND target_kind='scene'
         AND target_id IN (SELECT id FROM novel_scene_plans WHERE project_id=?1
             AND chapter_id IN ({chapters})) ORDER BY id"
    ))?;
    persistent_rows(&mut statement, project, id)
}

fn persistent_rows(
    statement: &mut rusqlite::Statement<'_>,
    project: &str,
    id: &str,
) -> AppResult<Vec<Value>> {
    let rows = statement.query_map(rusqlite::params![project, id], |row| {
        let mut object = serde_json::Map::new();
        for (index, name) in row.as_ref().column_names().iter().enumerate() {
            let value = match row.get::<_, rusqlite::types::Value>(index)? {
                rusqlite::types::Value::Null => Value::Null,
                rusqlite::types::Value::Integer(value) => json!(value),
                rusqlite::types::Value::Real(value) => json!(value),
                rusqlite::types::Value::Text(value) => json!(value),
                rusqlite::types::Value::Blob(value) => json!({"sqliteBlob":value}),
            };
            object.insert((*name).into(), value);
        }
        Ok(Value::Object(object))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[derive(Clone, Copy)]
pub enum DeleteKind {
    Chapter,
    Volume,
}
impl DeleteKind {
    fn resource(self) -> &'static str {
        match self {
            Self::Chapter => "novel.chapter",
            Self::Volume => "novel.volume",
        }
    }
    fn operation(self) -> &'static str {
        match self {
            Self::Chapter => "novel.chapter.delete",
            Self::Volume => "novel.volume.delete",
        }
    }
    fn target(self, id: &str) -> impact::ImpactTarget<'_> {
        match self {
            Self::Chapter => impact::ImpactTarget::Chapter(id),
            Self::Volume => impact::ImpactTarget::Volume(id),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteInput {
    pub id: String,
    pub expected_revision: i64,
    pub preview_hash: String,
    pub confirm: bool,
}

fn preview_in_conn(
    conn: &Connection,
    project: &str,
    kind: DeleteKind,
    id: &str,
) -> AppResult<Value> {
    let target = match kind {
        DeleteKind::Chapter => {
            let row = business::read_chapter_summary_in_project(conn, project, id)
                .map_err(hide_missing_resource)?;
            json!(super::chapter_dto(conn, row)?)
        }
        DeleteKind::Volume => {
            let row = business::read_volume_in_project(conn, project, id)
                .map_err(hide_missing_resource)?;
            let at = row.updated_at.clone();
            let revision = read_revision_snapshot(conn, kind.resource(), id, &at)?.revision;
            let mut target = json!(row);
            target["revision"] = json!(revision);
            target
        }
    };
    let mut chapters = Vec::new();
    if matches!(kind, DeleteKind::Volume) {
        let (rows, _) = business::novel_chapter_list_page_in_conn(conn, project, u32::MAX, 0)?;
        for row in rows
            .into_iter()
            .filter(|row| row.volume_id.as_deref() == Some(id))
        {
            chapters.push(json!(super::chapter_dto(conn, row)?));
        }
    }
    let counts = impact::compute_impact_in_conn(conn, project, kind.target(id))?;
    let mut preview =
        json!({ "projectId": project, "target": target, "chapters": chapters, "impact": counts });
    // 私有来源只参与指纹，不随项目删除预览返回，避免绕过 notes.read。
    let mut fingerprint_input = preview.clone();
    fingerprint_input["pendingBetaFeedbackIds"] = json!(counts.pending_beta_feedback_ids);
    fingerprint_input["chapterResearch"] =
        json!(chapter_research_fingerprint_rows(conn, project, kind, id)?);
    fingerprint_input["sceneResearch"] =
        json!(scene_research_fingerprint_rows(conn, project, kind, id)?);
    let hash = idempotency::fingerprint(kind.operation(), &fingerprint_input);
    preview["previewHash"] = json!(hash);
    Ok(preview)
}

pub fn preview_deletion(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: DeleteKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview_in_conn(conn, &project, kind, id)
    })
}

pub fn delete_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: DeleteKind,
    input: DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({ "projectId": project, "input": input });
    idempotency::execute_atomic(
        db,
        p,
        kind.operation(),
        project,
        request,
        &payload,
        guard,
        |_conn, _kind, _id| {
            Err(AppError::Conflict(
                "删除响应缺失，需要核对操作记录，禁止重复执行删除".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确 confirm=true".into()));
            }
            let preview = preview_in_conn(conn, &project, kind, &input.id)?;
            if preview["target"]["revision"].as_i64() != Some(input.expected_revision)
                || preview["previewHash"].as_str() != Some(input.preview_hash.as_str())
            {
                return Err(AppError::Conflict(
                    "删除预览或版本已变化，请重新预览并确认".into(),
                ));
            }
            let now = crate::agents::now_iso();
            // 卷级联章节也留下版本记录；业务行删除后仍可审计真实版本，ID 不复用。
            if let Some(chapters) = preview["chapters"].as_array() {
                for chapter in chapters {
                    bump_revision_from(
                        conn,
                        "novel.chapter",
                        chapter["id"].as_str().unwrap(),
                        chapter["revision"].as_i64(),
                        p,
                        chapter["updatedAt"].as_str().unwrap(),
                        &now,
                        "",
                    )?;
                }
            }
            let revision = bump_revision_from(
                conn,
                kind.resource(),
                &input.id,
                Some(input.expected_revision),
                p,
                preview["target"]["updatedAt"].as_str().unwrap(),
                &now,
                "",
            )?;
            match kind {
                DeleteKind::Chapter => business::novel_chapter_delete_in_conn(conn, &input.id, p)?,
                DeleteKind::Volume => business::novel_volume_delete_in_conn(conn, &input.id, p)?,
            }
            stacked.record_operation(conn, kind.resource(), &input.id)?;
            Ok(
                json!({ "id": input.id, "projectId": project, "deleted": true, "revision": revision,
                "impact": preview["impact"], "previewHash": input.preview_hash }),
            )
        },
    )
}
