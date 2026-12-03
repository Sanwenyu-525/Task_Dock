//! 可视化资源目录与固定版本模板创建的 IPC 入口。
use crate::collab::actor::Actor;
use crate::db::Db;
use std::sync::Arc;
use tauri::State;

use super::create::{TemplateCanvasInput, TemplateCanvasResult};
use super::style_apply::{ApplyStyleInput, ApplyStyleResult};

use crate::error::AppResult;

use super::{VisualResource, VisualResourceSummary};

#[tauri::command]
pub fn collab_visual_workspace_create_from_template(
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    input: TemplateCanvasInput,
) -> AppResult<TemplateCanvasResult> {
    db.with_transaction(|conn| {
        super::create::create_from_template(conn, &Actor::ui(), &workspace_project_id, &input)
    })
}

#[tauri::command]
pub fn collab_visual_apply_style(
    db: State<'_, Arc<Db>>,
    document_id: String,
    input: ApplyStyleInput,
) -> AppResult<ApplyStyleResult> {
    db.with_transaction(|conn| {
        super::style_apply::apply_style(conn, &Actor::ui(), &document_id, &input)
    })
}

#[tauri::command]
pub fn collab_visual_resources_list(
    kind: Option<String>,
    compatible_kind: Option<String>,
    query: Option<String>,
    scope: Option<String>,
) -> AppResult<Vec<VisualResourceSummary>> {
    super::list(
        kind.as_deref(),
        compatible_kind.as_deref(),
        query.as_deref(),
        scope.as_deref(),
    )
}

#[tauri::command]
pub fn collab_visual_resource_get(
    id: String,
    version: Option<String>,
) -> AppResult<VisualResource> {
    super::get(&id, version.as_deref())
}
