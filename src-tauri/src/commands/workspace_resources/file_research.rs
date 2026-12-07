//! 本地资料形成调研笔记：原件只读，作者确认的摘录和结论使用公共笔记保存。
use super::{read_link, WorkspaceResourceLink};
use crate::commands::novel_workspace::ensure_novel_project;
use crate::commands::project_workspace::content_sha256;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc};
use tauri::{AppHandle, State};

mod read;
mod write;

#[cfg(test)]
mod tests;

pub const SCHEMA: &str = include_str!("file_research/schema.sql");
pub const PREVIEW_BYTES: usize = 512 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResearchPreview {
    pub title: String,
    pub text: String,
    pub sha256: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileResearchNoteInput {
    pub request_id: String,
    pub title: String,
    pub excerpt: String,
    pub observation: String,
    pub expected_sha256: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResearchNoteCreated {
    pub note_id: String,
    pub note_link_id: String,
    pub title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResearchNoteSource {
    pub source_label: String,
    pub source_link: Option<WorkspaceResourceLink>,
}

fn source_link(conn: &Connection, project: &str, id: &str) -> AppResult<WorkspaceResourceLink> {
    let link = read_link(conn, id)?;
    if link.project_id != project || link.kind != "artifact" {
        return Err(AppError::NotFound("本书中不存在这条本地资料关联".into()));
    }
    Ok(link)
}

pub fn preview_impl(
    db: &Db,
    project: &str,
    source_id: &str,
    protected: &[PathBuf],
) -> AppResult<FileResearchPreview> {
    let link = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        ensure_novel_project(&tx, project, false)?;
        source_link(&tx, project, source_id)
    })?;
    read::preview(&link, protected)
}

pub fn create_impl(
    db: &Db,
    project: &str,
    source_id: &str,
    input: FileResearchNoteInput,
    protected: &[PathBuf],
) -> AppResult<FileResearchNoteCreated> {
    write::create(db, project, source_id, input, protected)
}

pub fn note_source_impl(
    db: &Db,
    project: &str,
    note_id: &str,
) -> AppResult<Option<FileResearchNoteSource>> {
    let mut source = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let conn = &tx;
        ensure_novel_project(conn, project, false)?;
        let saved: Option<(String, String, String)> = conn
            .query_row(
                "SELECT source_label,source_link_id,source_target_sha256
             FROM novel_file_research_notes WHERE project_id=?1 AND note_id=?2",
                params![project, note_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((source_label, source_id, target_hash)) = saved else {
            return Ok(None);
        };
        let exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM workspace_resource_links
             WHERE id=?1 AND project_id=?2 AND kind='artifact')",
            params![source_id, project],
            |row| row.get::<_, bool>(0),
        )?;
        let source_link = if exists {
            let link = read_link(conn, &source_id)?;
            (content_sha256(&link.target) == target_hash).then_some(link)
        } else {
            None
        };
        Ok(Some(FileResearchNoteSource {
            source_label,
            source_link,
        }))
    })?;
    if let Some(link) = source.as_mut().and_then(|value| value.source_link.as_mut()) {
        link.target_exists = std::path::Path::new(&link.target).is_file();
    }
    Ok(source)
}

#[tauri::command]
pub fn novel_file_research_preview(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    source_link_id: String,
) -> AppResult<FileResearchPreview> {
    preview_impl(
        &db,
        &project_id,
        &source_link_id,
        &crate::commands::file_workspace::protected_dirs(&app),
    )
}

#[tauri::command]
pub fn novel_file_research_note_create(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    source_link_id: String,
    input: FileResearchNoteInput,
) -> AppResult<FileResearchNoteCreated> {
    create_impl(
        &db,
        &project_id,
        &source_link_id,
        input,
        &crate::commands::file_workspace::protected_dirs(&app),
    )
}

#[tauri::command]
pub fn novel_file_research_note_source(
    db: State<'_, Arc<Db>>,
    project_id: String,
    note_id: String,
) -> AppResult<Option<FileResearchNoteSource>> {
    note_source_impl(&db, &project_id, &note_id)
}
