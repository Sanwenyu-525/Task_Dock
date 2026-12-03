//! 可视化资源 Catalog 的 IPC 入口（P1）。
//!
//! 只读、无数据库依赖；`workspace_project_id` 预留给后续项目级自定义资源过滤。

use crate::error::AppResult;

use super::{VisualResource, VisualResourceSummary};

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
