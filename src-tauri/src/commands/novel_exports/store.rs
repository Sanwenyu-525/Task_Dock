use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::files::hydrate_file;
use super::types::{NovelExportChapter, NovelExportDetail, NovelExportList, NovelExportRecord};

const SELECT: &str = "SELECT id,project_id,project_name,relative_path,file_name,format,encoding,
    content_sha256,byte_count,word_count,chapter_count,created_by,created_at,scope_kind FROM novel_exports";

pub(super) fn database_path(db: &Db) -> AppResult<&Path> {
    db.path()
        .ok_or_else(|| AppError::Validation("TXT 导出需要文件数据库的数据目录".into()))
}

fn record_from_row(row: &Row<'_>) -> rusqlite::Result<NovelExportRecord> {
    Ok(NovelExportRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        project_name: row.get(2)?,
        relative_path: row.get(3)?,
        file_name: row.get(4)?,
        format: row.get(5)?,
        encoding: row.get(6)?,
        content_sha256: row.get(7)?,
        byte_count: row.get(8)?,
        word_count: row.get(9)?,
        chapter_count: row.get(10)?,
        created_by: row.get(11)?,
        created_at: row.get(12)?,
        scope_kind: row.get(13)?,
        file_path: String::new(),
        file_exists: false,
    })
}

/// Desktop readers use one SQLite read transaction for project ownership, count,
/// history rows and the immutable chapter manifest. The read pool itself only
/// serializes calls per connection; it does not establish a transaction.
/// Connection-level cores remain transaction-neutral for Agent and writer callers.
pub(super) fn read_export_snapshot<T>(
    db: &Db,
    read: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = read(&tx)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn list_exports_impl(
    db: &Db,
    project: &str,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelExportList> {
    let path = database_path(db)?;
    read_export_snapshot(db, |conn| list_exports_in_conn(conn, path, project, limit, offset))
}

pub fn list_exports_in_conn(
    conn: &Connection,
    db_path: &Path,
    project: &str,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelExportList> {
    ensure_novel_project(conn, project, false)?;
    let limit = i64::from(limit.unwrap_or(50).clamp(1, 100));
    let offset = i64::from(offset.unwrap_or(0));
    let total = conn.query_row(
        "SELECT COUNT(*) FROM novel_exports WHERE project_id=?1",
        [project],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE project_id=?1 ORDER BY created_at DESC,id DESC LIMIT ?2 OFFSET ?3"
    ))?;
    let mut items = stmt
        .query_map(params![project, limit, offset], record_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    for record in &mut items {
        hydrate_file(db_path, record);
    }
    Ok(NovelExportList {
        items,
        total,
        truncated: offset + limit < total,
        supports_chapter_selection: true,
    })
}

pub fn get_export_impl(db: &Db, project: &str, id: &str) -> AppResult<NovelExportDetail> {
    let path = database_path(db)?;
    read_export_snapshot(db, |conn| get_export_in_conn(conn, path, project, id))
}

pub fn get_export_in_conn(
    conn: &Connection,
    db_path: &Path,
    project: &str,
    id: &str,
) -> AppResult<NovelExportDetail> {
    ensure_novel_project(conn, project, false)?;
    let mut record = conn
        .query_row(
            &format!("{SELECT} WHERE project_id=?1 AND id=?2"),
            params![project, id],
            record_from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("导出记录不存在或已被删除".into()))?;
    hydrate_file(db_path, &mut record);
    let mut stmt = conn.prepare(
        "SELECT position,chapter_id,chapter_title,volume_id,volume_title,
        revision_id,revision_no,content_sha256,word_count,char_count FROM novel_export_chapters
        WHERE project_id=?1 AND export_id=?2 ORDER BY position",
    )?;
    let chapters = stmt
        .query_map(params![project, id], |row| {
            Ok(NovelExportChapter {
                position: row.get(0)?,
                chapter_id: row.get(1)?,
                chapter_title: row.get(2)?,
                volume_id: row.get(3)?,
                volume_title: row.get(4)?,
                revision_id: row.get(5)?,
                revision_no: row.get(6)?,
                content_sha256: row.get(7)?,
                word_count: row.get(8)?,
                char_count: row.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(NovelExportDetail { record, chapters })
}

pub(super) fn insert_record(
    conn: &Connection,
    record: &NovelExportRecord,
    request: &str,
    request_actor: &str,
) -> AppResult<()> {
    conn.execute("INSERT INTO novel_exports (id,project_id,project_name,relative_path,file_name,
        format,encoding,content_sha256,byte_count,word_count,chapter_count,created_by,created_at,request_id,request_actor,scope_kind)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![record.id,record.project_id,record.project_name,record.relative_path,record.file_name,
            record.format,record.encoding,record.content_sha256,record.byte_count,record.word_count,
            record.chapter_count,record.created_by,record.created_at,request,request_actor,record.scope_kind])?;
    Ok(())
}

pub(super) fn insert_chapter(
    conn: &Connection,
    record: &NovelExportRecord,
    chapter: &NovelExportChapter,
) -> AppResult<()> {
    conn.execute("INSERT INTO novel_export_chapters (export_id,project_id,position,chapter_id,
        chapter_title,volume_id,volume_title,revision_id,revision_no,content_sha256,word_count,char_count)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params![record.id,record.project_id,chapter.position,chapter.chapter_id,chapter.chapter_title,
            chapter.volume_id,chapter.volume_title,chapter.revision_id,chapter.revision_no,
            chapter.content_sha256,chapter.word_count,chapter.char_count])?;
    Ok(())
}
