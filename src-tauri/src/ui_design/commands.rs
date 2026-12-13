//! Desktop-only design import. The local workbench represents the local owner;
//! no Agent, CLI, HTTP route or caller-provided actor/ACL enters this boundary.
use std::sync::Arc;
use tauri::{Runtime, State, WebviewWindow};

use super::proposal::{Action, DesignProposalService, Query, Response};
use super::{authorize_project, DesignMetadata, DesignPreview, DesignStore, ImportInput};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};

fn require_workbench(label: &str) -> AppResult<()> {
    if !matches!(label, "main" | "workspace") {
        return Err(AppError::Forbidden("设计方案仅供本机工作台使用".into()));
    }
    Ok(())
}

fn worker_error(_: impl std::fmt::Display) -> AppError {
    AppError::Unavailable("无法完成设计方案读取或导入，请重试".into())
}

#[tauri::command]
pub(crate) async fn ui_design_list<R: Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    store: State<'_, Arc<DesignStore>>,
    project_id: Option<String>,
    offset: Option<u32>,
) -> AppResult<Vec<DesignMetadata>> {
    require_workbench(window.label())?;
    let db = Arc::clone(db.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = project_id.as_deref() {
            db.with_conn(|conn| authorize_project(conn, id, false))?;
        }
        store.list(project_id.as_deref(), None, offset)
    })
    .await
    .map_err(worker_error)?
}

#[tauri::command]
pub(crate) async fn ui_design_read_preview<R: Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    store: State<'_, Arc<DesignStore>>,
    project_id: Option<String>,
    id: String,
) -> AppResult<DesignPreview> {
    require_workbench(window.label())?;
    let db = Arc::clone(db.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(project) = project_id.as_deref() {
            db.with_conn(|conn| authorize_project(conn, project, false))?;
        }
        store.read_preview(project_id.as_deref(), &id)
    })
    .await
    .map_err(worker_error)?
}

#[tauri::command]
pub(crate) async fn ui_design_stage_preview<R: Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    store: State<'_, Arc<DesignStore>>,
    project_id: Option<String>,
    session_id: String,
    upload_id: String,
    input: ImportInput,
) -> AppResult<DesignMetadata> {
    require_workbench(window.label())?;
    let db = Arc::clone(db.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let result =
            store.stage_preview(&db, project_id.as_deref(), &session_id, &upload_id, input);
        store.maintain_existing_previews();
        result
    })
    .await
    .map_err(worker_error)?
}

#[tauri::command]
pub(crate) async fn ui_design_proposal_read<R: Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    store: State<'_, Arc<DesignStore>>,
    project_id: Option<String>,
    query: Query,
) -> AppResult<Response> {
    require_workbench(window.label())?;
    let db = Arc::clone(db.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let result = DesignProposalService::new(&db, &store).read(project_id.as_deref(), query);
        if result.is_ok() {
            store.maintain_existing_previews();
        }
        result
    })
    .await
    .map_err(worker_error)?
}

#[tauri::command]
pub(crate) async fn ui_design_proposal_write<R: Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, Arc<Db>>,
    store: State<'_, Arc<DesignStore>>,
    project_id: Option<String>,
    action: Action,
    request_id: Option<String>,
) -> AppResult<Response> {
    require_workbench(window.label())?;
    let db = Arc::clone(db.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let result = DesignProposalService::new(&db, &store).write_with_receipt(
            project_id.as_deref(),
            request_id.as_deref(),
            action,
        );
        if result.is_ok() {
            store.maintain_existing_previews();
        }
        result
    })
    .await
    .map_err(worker_error)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_workbench_labels_are_admitted() {
        for label in ["main", "workspace"] {
            require_workbench(label).unwrap();
        }
        for label in ["", "quick-capture", "browser", "workspace-preview", "agent"] {
            assert!(matches!(
                require_workbench(label),
                Err(AppError::Forbidden(_))
            ));
        }
    }
}
