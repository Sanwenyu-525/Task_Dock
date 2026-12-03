//! 通用工作空间专业后端（U1，2026-11-16）：项目模板 / 里程碑与阶段 / 项目资料 / 真实统计。
//!
//! ## 归属
//! 本文件由**通用线**独占编写；`commands/mod.rs`、`db/mod.rs`、`lib.rs`、`backup.rs`
//! 由集成负责人维护，本文件不得修改它们。
//!
//! ## 约定
//! - 命令命名前缀 `general_`，业务实现 `*_impl(db, ...)` 可单测，薄包装挂 `State<Arc<Db>>`。
//! - 写入门禁：`kind = general` 且 `status = active`；读取允许归档（只读）。
//! - 里程碑与事项/任务的关系都是**弱引用**：只存 ID，不复制事项/任务数据；
//!   关联事项引用 `workspace_items.id`，关联任务引用 `tasks.id`，不另建事项表。
//! - 资料只存路径 / 链接 / 笔记 ID 与元数据；删除关联**不得删除、移动、重命名原始文件**。
//! - 所有统计来自真实 SQLite 数据；没有数据的指标返回 0 / 空列表，不填充示例数字。

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use std::path::Path;
pub(crate) use std::sync::Arc;
pub(crate) use tauri::{AppHandle, State};

pub(crate) use crate::agents::now_iso;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::navigation::{validate_local_path, validate_url};

/// v62：里程碑 / 项目资料（通用 U1）。
///
/// 表名已在契约 §4 冻结；`project_id` 级联删除；事项/任务/笔记均为弱引用，
/// 不在本文件加外键（目标删除后保留原 ID，读侧派生 `exists` / `alive`）。
pub const MIGRATION_62: (i64, &'static str) = (
    62,
    r#"
-- v62（通用 U1）：项目阶段/里程碑与项目资料。
CREATE TABLE general_milestones (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','done','skipped')),
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  -- 弱引用 workspace_items.id / tasks.id；不加外键，目标消失后保留原 ID。
  linked_item_id TEXT,
  linked_task_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_general_milestones_project
  ON general_milestones(project_id, sort_order);

CREATE TABLE general_materials (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('file','folder','link','note')),
  title TEXT NOT NULL,
  -- file/folder：绝对路径；link：http(s) URL；note：notes.id；其余为空串。
  path TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_general_materials_project
  ON general_materials(project_id, kind, sort_order);
"#,
);

// ── 校验常量 ──────────────────────────────────────────────────────────

const MAX_TITLE_CHARS: usize = 240;
const MAX_STAGE_CHARS: usize = 120;
const MAX_NOTE_CHARS: usize = 4000;
const MAX_PATH_CHARS: usize = 4096;
const MAX_REF_ID_CHARS: usize = 64;
const MAX_STAGES: usize = 20;
const MAX_TEMPLATE_ITEMS: usize = 200;
const MAX_TEMPLATE_MILESTONES: usize = 50;
const MAX_LIST_ROWS: i64 = 200;
const MILESTONE_STATUSES: &[&str] = &["open", "done", "skipped"];
const MATERIAL_KINDS: &[&str] = &["file", "folder", "link", "note"];

mod material;
mod milestone;
mod stats;
mod template;
mod types;
mod validation;

pub(crate) use material::*;
pub(crate) use milestone::*;
pub(crate) use stats::*;
pub(crate) use template::*;
pub use types::*;
pub(crate) use validation::*;

// ── 薄包装（lib.rs 注册由集成负责人完成）────────────────────────────────

#[tauri::command]
pub fn general_apply_template(
    state: State<'_, Arc<Db>>,
    project_id: String,
    template_id: String,
    stages: Vec<TemplateStageInput>,
) -> AppResult<GeneralApplyTemplateResult> {
    general_apply_template_impl(state.inner(), project_id, template_id, stages)
}

#[tauri::command]
pub fn general_milestone_list(
    state: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GeneralMilestoneList> {
    general_milestone_list_impl(state.inner(), &project_id)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn general_milestone_save(
    state: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    title: String,
    target_date: Option<String>,
    status: Option<String>,
    note: Option<String>,
    linked_item_id: Option<String>,
    linked_task_id: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<GeneralMilestoneSaved> {
    general_milestone_save_impl(
        state.inner(),
        id,
        project_id,
        title,
        target_date,
        status,
        note,
        linked_item_id,
        linked_task_id,
        sort_order,
    )
}

#[tauri::command]
pub fn general_milestone_delete(state: State<'_, Arc<Db>>, id: String) -> AppResult<GeneralOk> {
    general_milestone_delete_impl(state.inner(), &id)
}

#[tauri::command]
pub fn general_material_list(
    state: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GeneralMaterialList> {
    general_material_list_impl(state.inner(), &project_id)
}

#[tauri::command]
pub fn general_material_save(
    state: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    kind: String,
    title: String,
    path: String,
    note: Option<String>,
) -> AppResult<GeneralMaterialSaved> {
    general_material_save_impl(state.inner(), id, project_id, kind, title, path, note)
}

#[tauri::command]
pub fn general_material_delete(state: State<'_, Arc<Db>>, id: String) -> AppResult<GeneralOk> {
    general_material_delete_impl(state.inner(), &id)
}

#[tauri::command]
pub fn general_material_open(
    app: AppHandle,
    state: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<GeneralMaterialOpened> {
    general_material_open_impl(&app, state.inner(), &id)
}

#[tauri::command]
pub fn general_stats(
    state: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<GeneralStatsReport> {
    general_stats_impl(state.inner(), &project_id)
}

#[cfg(test)]
mod tests;
