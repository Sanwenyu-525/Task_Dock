//! 项目工作空间命令层（v49）。
//!
//! 语义约定：
//! - Project Workspace 是跨工具的长期工作容器，不替代 `dev_projects`（单仓库登记）、
//!   `scenarios`（启动清单）或 `workspace_snapshots`（现场快照）；
//! - `dev_project_id`、`root_path` 都是引用：本层只登记与读取，**绝不移动、覆盖或
//!   删除外部文件/领域数据**；目标消失时由读侧如实返回失效状态；
//! - `workspace_items` 是通用事项/阶段节点（集数、镜头、角色、构建、测试、问题…），
//!   不引入第二套任务系统；跨工具关联仍由 `workspace_task_links` 指向现有任务；
//! - 所有写入先做命令层校验，数据库 CHECK/外键做最后兜底；错误信息面向用户可读。

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use sha2::{Digest, Sha256};
pub(crate) use std::path::Path;
pub(crate) use std::sync::Arc;
pub(crate) use tauri::State;

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};

/// 合法的工作空间类型（与迁移 v57 的 CHECK 约束保持一致；
/// v57 在 v49 的四类基础上追加 `novel`，历史迁移本身不改）。
pub const PROJECT_KINDS: &[&str] = &["development", "game", "ai_comic", "general", "novel"];
/// 项目状态：归档只影响列表展示与默认排序，不删除任何数据。
pub const PROJECT_STATUSES: &[&str] = &["active", "archived"];
/// 通用事项状态（与迁移 v49 的 CHECK 约束保持一致）。
pub const ITEM_STATUSES: &[&str] = &["todo", "doing", "blocked", "done", "archived"];

const MAX_NAME_CHARS: usize = 120;
const MAX_NOTE_CHARS: usize = 4000;
const MAX_PATH_CHARS: usize = 4096;
const MAX_MODULE_CHARS: usize = 64;
const MAX_STAGE_CHARS: usize = 64;
const MAX_ITEM_TITLE_CHARS: usize = 240;
const MAX_LAYOUT_BYTES: usize = 256 * 1024;
const MAX_METADATA_BYTES: usize = 64 * 1024;

pub mod item_deletion;
mod items;
mod novel;
mod chapter_directory;
mod current_chapter;
mod projects;
mod types;
mod validation;

pub(crate) use item_deletion::{item_delete_in_conn, item_delete_preview_in_conn};
pub use item_deletion::{ItemDeleteInput, ItemDeletePreview, ItemDeleteResult};
pub use items::*;
pub use novel::*;
pub use chapter_directory::novel_chapter_list_page_impl;
pub use projects::*;
pub use types::*;
pub use validation::*;

mod novel_volumes;
pub use novel_volumes::{novel_volume_list_impl, novel_volume_save_impl};
pub(crate) use novel_volumes::{
    novel_volume_list_page_in_conn, novel_volume_save_in_conn, read_volume_in_project,
};

mod novel_delete;
pub use novel_delete::{novel_chapter_delete_impl, novel_volume_delete_impl, NovelStructureDeletionConfirmation};
pub(crate) use novel_delete::{novel_chapter_delete_in_conn, novel_volume_delete_in_conn};

// ── Tauri 命令 ──────────────────────────────────────────────────────

#[tauri::command(async)]
pub fn workspace_project_list(
    db: State<'_, Arc<Db>>,
    status: Option<String>,
) -> AppResult<WorkspaceProjectList> {
    Ok(WorkspaceProjectList {
        projects: workspace_project_list_impl(&db, status)?,
    })
}

#[tauri::command(async)]
pub fn workspace_project_get(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<WorkspaceProjectSaved> {
    Ok(WorkspaceProjectSaved {
        project: workspace_project_get_impl(&db, &id)?,
    })
}

#[tauri::command(async)]
pub fn workspace_project_progress(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<WorkspaceProjectProgress> {
    workspace_project_progress_impl(&db, &project_id)
}

#[tauri::command(async)]
pub fn workspace_project_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    name: String,
    kind: String,
    root_path: Option<String>,
    dev_project_id: Option<String>,
    note: Option<String>,
    expected_project_revision: Option<i64>,
) -> AppResult<WorkspaceProjectSaved> {
    Ok(WorkspaceProjectSaved {
        project: workspace_project_save_checked_impl(
            &db,
            id,
            name,
            kind,
            root_path,
            dev_project_id,
            note,
            expected_project_revision,
        )?,
    })
}

#[tauri::command(async)]
pub fn workspace_project_set_status(
    db: State<'_, Arc<Db>>,
    id: String,
    status: String,
) -> AppResult<WorkspaceProjectSaved> {
    Ok(WorkspaceProjectSaved {
        project: workspace_project_set_status_impl(&db, &id, status)?,
    })
}

#[tauri::command(async)]
pub fn workspace_project_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<WorkspaceOk> {
    workspace_project_delete_impl(&db, &id)?;
    Ok(WorkspaceOk { ok: true })
}

#[tauri::command(async)]
pub fn workspace_set_active_project(
    db: State<'_, Arc<Db>>,
    project_id: Option<String>,
) -> AppResult<WorkspaceActiveProject> {
    Ok(WorkspaceActiveProject {
        project_id: workspace_set_active_project_impl(&db, project_id)?,
    })
}

#[tauri::command(async)]
pub fn workspace_instance_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<WorkspaceInstanceGot> {
    Ok(WorkspaceInstanceGot {
        instance: workspace_instance_get_impl(&db, &project_id)?,
    })
}

#[tauri::command(async)]
pub fn workspace_instance_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    active_module: String,
    layout_json: Option<String>,
) -> AppResult<WorkspaceInstanceGot> {
    Ok(WorkspaceInstanceGot {
        instance: workspace_instance_save_impl(&db, &project_id, active_module, layout_json)?,
    })
}

#[tauri::command(async)]
pub fn workspace_item_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<WorkspaceItemList> {
    Ok(WorkspaceItemList {
        items: workspace_item_list_impl(&db, &project_id)?,
    })
}

#[tauri::command(async)]
pub fn workspace_item_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    parent_id: Option<String>,
    title: String,
    stage: Option<String>,
    status: Option<String>,
    sort_order: Option<i64>,
    metadata_json: Option<String>,
    expected_revision: Option<i64>,
) -> AppResult<WorkspaceItemSaved> {
    Ok(WorkspaceItemSaved {
        item: workspace_item_save_checked_impl(
            &db,
            id,
            project_id,
            parent_id,
            title,
            stage,
            status,
            sort_order,
            metadata_json,
            expected_revision,
        )?,
    })
}

#[tauri::command(async)]
pub fn workspace_item_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<WorkspaceOk> {
    workspace_item_delete_legacy_ipc_impl(&db, &id)?;
    Ok(WorkspaceOk { ok: true })
}

#[tauri::command(async)]
pub fn workspace_task_link_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<WorkspaceTaskLinkList> {
    Ok(WorkspaceTaskLinkList {
        links: workspace_task_link_list_impl(&db, &project_id)?,
    })
}

#[tauri::command(async)]
pub fn workspace_task_link_add(
    db: State<'_, Arc<Db>>,
    project_id: String,
    task_id: String,
) -> AppResult<WorkspaceOk> {
    workspace_task_link_add_impl(&db, &project_id, &task_id)?;
    Ok(WorkspaceOk { ok: true })
}

#[tauri::command(async)]
pub fn workspace_task_unlink(
    db: State<'_, Arc<Db>>,
    project_id: String,
    task_id: String,
) -> AppResult<WorkspaceOk> {
    workspace_task_unlink_impl(&db, &project_id, &task_id)?;
    Ok(WorkspaceOk { ok: true })
}

// ── 小说卷/章命令（B1，v58）────────────────────────────────────────

#[tauri::command(async)]
pub fn novel_volume_list(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<NovelVolumeList> {
    Ok(NovelVolumeList {
        volumes: novel_volume_list_impl(&db, &project_id)?,
        truncated: false,
    })
}

#[tauri::command(async)]
pub fn novel_volume_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelVolumeSaved> {
    Ok(NovelVolumeSaved {
        volume: novel_volume_save_impl(&db, id, project_id, title, sort_order)?,
    })
}

#[tauri::command(async)]
pub fn novel_volume_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    confirmation: Option<NovelStructureDeletionConfirmation>,
) -> AppResult<WorkspaceOk> {
    if let Some(confirmation) = confirmation {
        novel_delete::delete_confirmed_novel_structure(&db, id, crate::agent_access::domains::novel::DeleteKind::Volume, confirmation)?;
    } else {
        novel_volume_delete_impl(&db, &id)?;
    }
    Ok(WorkspaceOk { ok: true })
}

#[tauri::command(async)]
pub fn novel_chapter_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<u32>,
    offset: Option<u32>,
    directory_snapshot: Option<bool>,
    expected_page_token: Option<String>,
) -> AppResult<NovelChapterList> {
    novel_chapter_list_page_impl(
        &db,
        &project_id,
        limit,
        offset,
        directory_snapshot.unwrap_or(false),
        expected_page_token.as_deref(),
    )
}

/// 概览轻量入口：按最近更新时间取章节摘要，不读正文。
#[tauri::command(async)]
pub fn novel_chapter_recent_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: Option<u32>,
) -> AppResult<NovelChapterList> {
    novel_chapter_recent_list_impl(&db, &project_id, limit)
}

#[tauri::command(async)]
pub fn novel_chapter_get(
    db: State<'_, Arc<Db>>,
    id: String,
    active_project_id: Option<String>,
) -> AppResult<NovelChapterGot> {
    current_chapter::get(&db, &id, active_project_id.as_deref())
}

#[tauri::command(async)]
pub fn novel_chapter_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    volume_id: Option<String>,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelChapterSaved> {
    Ok(NovelChapterSaved {
        chapter: novel_chapter_save_impl(&db, id, project_id, volume_id, title, sort_order)?,
    })
}

#[tauri::command(async)]
pub fn novel_chapter_save_content(
    db: State<'_, Arc<Db>>,
    id: String,
    content: String,
    expected_sha256: Option<String>,
    record_daily_progress: Option<bool>,
) -> AppResult<NovelChapterContentSaved> {
    novel_chapter_save_content_with_daily_progress_impl(&db, &id, content, expected_sha256, record_daily_progress.unwrap_or(false))
}

#[tauri::command(async)]
pub fn novel_chapter_delete(
    db: State<'_, Arc<Db>>,
    id: String,
    confirmation: Option<NovelStructureDeletionConfirmation>,
) -> AppResult<WorkspaceOk> {
    if let Some(confirmation) = confirmation {
        novel_delete::delete_confirmed_novel_structure(&db, id, crate::agent_access::domains::novel::DeleteKind::Chapter, confirmation)?;
    } else {
        novel_chapter_delete_impl(&db, &id)?;
    }
    Ok(WorkspaceOk { ok: true })
}

#[cfg(test)]
mod tests;

pub mod chapter_merge;
pub mod novel_chapter_goal;
pub mod chapter_move;
pub mod volume_reorder;
mod chapter_placement;
pub use chapter_placement::*;

mod recent_chapters;
pub use recent_chapters::*;
