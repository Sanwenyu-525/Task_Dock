use super::*;
use crate::agent_access::{domains::novel, store::NoGuard, Principal, Source};
use novel::ArcResourceKind;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArcDeletionPreviewRequest {
    kind: String,
    id: String,
}

#[tauri::command]
pub fn novel_character_arc_snapshot(
    db: State<'_, Arc<Db>>,
    project_id: String,
    delete_preview: Option<ArcDeletionPreviewRequest>,
) -> AppResult<serde_json::Value> {
    let Some(preview) = delete_preview else {
        return Ok(serde_json::json!(character_arc_snapshot_impl(
            &db,
            &project_id
        )?));
    };
    let kind = ArcResourceKind::from_cli(&preview.kind)
        .ok_or_else(|| AppError::Validation("无效的弧光删除预览类型".into()))?;
    novel::preview_arc_resource_deletion(
        &db,
        &Principal::local(Source::Ui),
        &project_id,
        kind,
        &preview.id,
    )
}

fn delete_with_preview(
    db: &Db,
    project_id: &str,
    kind: ArcResourceKind,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelArcOk> {
    if let Some(preview_hash) = preview_hash {
        let expected_revision =
            expected_revision.ok_or_else(|| AppError::Validation("弧光删除预览需要版本".into()))?;
        novel::delete_arc_resource(
            db,
            &Principal::local(Source::Ui),
            project_id,
            kind,
            novel::DeleteInput {
                id,
                expected_revision,
                preview_hash,
                confirm: true,
            },
            &uuid::Uuid::new_v4().to_string(),
            &NoGuard,
        )?;
    } else {
        match kind {
            ArcResourceKind::Arc => {
                character_arc_delete_checked_impl(db, project_id, &id, expected_revision)
            }
            ArcResourceKind::Node => {
                character_arc_node_delete_checked_impl(db, project_id, &id, expected_revision)
            }
            ArcResourceKind::Stage => {
                relation_stage_delete_checked_impl(db, project_id, &id, expected_revision)
            }
        }?;
    }
    Ok(NovelArcOk { ok: true })
}

#[tauri::command]
pub fn novel_character_arc_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelArcOk> {
    delete_with_preview(
        &db,
        &project_id,
        ArcResourceKind::Arc,
        id,
        expected_revision,
        preview_hash,
    )
}

#[tauri::command]
pub fn novel_character_arc_node_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelArcOk> {
    delete_with_preview(
        &db,
        &project_id,
        ArcResourceKind::Node,
        id,
        expected_revision,
        preview_hash,
    )
}

#[tauri::command]
pub fn novel_relation_stage_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    id: String,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<NovelArcOk> {
    delete_with_preview(
        &db,
        &project_id,
        ArcResourceKind::Stage,
        id,
        expected_revision,
        preview_hash,
    )
}
