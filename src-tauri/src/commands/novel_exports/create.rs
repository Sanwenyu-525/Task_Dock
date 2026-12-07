use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::agent_access::{Identity, Principal};
use crate::agents::now_iso;
use crate::commands::novel_revisions::{content_hash, insert_revision_record};
use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::files::{output_names, ExportFileGuard};
use super::scope::{check_replay_scope, normalize_chapter_ids, read_chapters, scope_kind, Chapter};
use super::store::{database_path, get_export_in_conn, insert_chapter, insert_record};
use super::types::{NovelExportChapter, NovelExportDetail, NovelExportRecord, MAX_EXPORT_BYTES};

pub fn create_export_impl(
    db: &Db,
    project: &str,
    actor: &Principal,
) -> AppResult<NovelExportDetail> {
    create_export_scoped_impl(db, project, actor, None)
}

pub fn create_export_scoped_impl(
    db: &Db,
    project: &str,
    actor: &Principal,
    chapter_ids: Option<&[String]>,
) -> AppResult<NovelExportDetail> {
    let path = database_path(db)?;
    let mut files = ExportFileGuard::default();
    let result = db.with_transaction(|conn| {
        create_export_scoped_in_conn(conn, path, project, actor, None, chapter_ids, &mut files)
    })?;
    files.commit();
    Ok(result)
}

/// 调用方必须持有最外层写事务；其提交成功后才能 commit 文件守卫。
/// 外部主体的权限/只读校验在 Agent 管线内完成，不能以此核心代替授权。
pub fn create_export_in_conn(
    conn: &Connection,
    db_path: &Path,
    project: &str,
    actor: &Principal,
    request_id: Option<&str>,
    files: &mut ExportFileGuard,
) -> AppResult<NovelExportDetail> {
    create_export_scoped_in_conn(conn, db_path, project, actor, request_id, None, files)
}

/// 与全书入口共享事务与文件守卫；选章范围仅影响本次读取和快照。
pub fn create_export_scoped_in_conn(
    conn: &Connection,
    db_path: &Path,
    project: &str,
    actor: &Principal,
    request_id: Option<&str>,
    chapter_ids: Option<&[String]>,
    files: &mut ExportFileGuard,
) -> AppResult<NovelExportDetail> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("导出必须在写事务内执行".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能创建导出".into()));
    }
    ensure_novel_project(conn, project, true)?;
    let chapter_ids = normalize_chapter_ids(chapter_ids)?;
    let request = request_id.unwrap_or_default().trim();
    if request.len() > 200 || request.chars().any(char::is_control) {
        return Err(AppError::Validation("导出请求 ID 非法".into()));
    }
    let request_actor = match actor.identity {
        Identity::RegisteredAgent => format!(
            "agent:{}",
            actor.agent_row_id.as_deref().unwrap_or_default()
        ),
        Identity::LocalHuman => "local".into(),
        Identity::SystemInternal => "system".into(),
        Identity::FileImport => return Err(AppError::Forbidden("文件导入入口不能导出作品".into())),
    };
    if !request.is_empty() {
        let previous: Option<String> = conn.query_row("SELECT id FROM novel_exports WHERE project_id=?1 AND request_actor=?2 AND request_id=?3",
            params![project,request_actor,request], |r| r.get(0)).optional()?;
        if let Some(id) = previous {
            let record = get_export_in_conn(conn, db_path, project, &id)?;
            check_replay_scope(&record, chapter_ids.as_deref())?;
            return Ok(record);
        }
    }
    let title: String = conn.query_row(
        "SELECT name FROM workspace_projects WHERE id=?1",
        [project],
        |r| r.get(0),
    )?;
    let chapters = read_chapters(conn, project, &title, chapter_ids.as_deref())?;
    let note = if chapter_ids.is_some() {
        "选章 TXT 导出"
    } else {
        "全书 TXT 导出"
    };
    let (text, manifest) = render_and_snapshot(conn, project, &title, chapters, actor, note)?;
    let id = uuid::Uuid::new_v4().to_string();
    let (file_name, relative_path) = output_names(project, &id, &title);
    let record = NovelExportRecord {
        id,
        project_id: project.into(),
        project_name: title,
        relative_path,
        file_name,
        format: "txt".into(),
        encoding: "utf-8".into(),
        scope_kind: scope_kind(chapter_ids.as_deref()).into(),
        content_sha256: content_hash(&text),
        byte_count: text.len() as i64,
        word_count: manifest.iter().map(|c| c.word_count).sum(),
        chapter_count: manifest.len() as i64,
        created_by: actor.label(),
        created_at: now_iso(),
        file_path: String::new(),
        file_exists: false,
    };
    insert_record(conn, &record, request, &request_actor)?;
    for chapter in &manifest {
        insert_chapter(conn, &record, chapter)?;
    }
    files.write(db_path, &record.relative_path, text.as_bytes())?;
    get_export_in_conn(conn, db_path, project, &record.id)
}

fn render_and_snapshot(
    conn: &Connection,
    project: &str,
    title: &str,
    chapters: Vec<Chapter>,
    actor: &Principal,
    note: &str,
) -> AppResult<(String, Vec<NovelExportChapter>)> {
    let mut text = format!("{title}\n\n");
    let mut previous_volume = None;
    let mut manifest = Vec::with_capacity(chapters.len());
    for chapter in chapters {
        if chapter.volume_id.is_some() && previous_volume != chapter.volume_id {
            text.push_str(&chapter.volume_title);
            text.push_str("\n\n");
        }
        previous_volume = chapter.volume_id.clone();
        text.push_str(&chapter.title);
        text.push_str("\n\n");
        text.push_str(&chapter.content);
        text.push_str("\n\n");
        if text.len() > MAX_EXPORT_BYTES {
            return Err(AppError::Validation("交付稿超出 64 MiB 导出上限".into()));
        }
        let hash = content_hash(&chapter.content);
        let existing = conn.query_row("SELECT id,revision_no,word_count,char_count FROM novel_manuscript_revisions
            WHERE project_id=?1 AND chapter_id=?2 AND content_sha256=?3 AND content=?4 ORDER BY revision_no DESC LIMIT 1",
            params![project,chapter.id,hash,chapter.content], |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?))).optional()?;
        let (revision_id, revision_no, word_count, char_count) = match existing {
            Some(version) => version,
            None => {
                let revision = insert_revision_record(
                    conn,
                    project,
                    &chapter.id,
                    &chapter.content,
                    "export",
                    note,
                    true,
                    actor,
                )?;
                (
                    revision.id,
                    revision.revision_no,
                    revision.word_count,
                    revision.char_count,
                )
            }
        };
        manifest.push(NovelExportChapter {
            position: manifest.len() as i64,
            chapter_id: chapter.id,
            chapter_title: chapter.title,
            volume_id: chapter.volume_id,
            volume_title: chapter.volume_title,
            revision_id,
            revision_no,
            content_sha256: hash,
            word_count,
            char_count,
        });
    }
    Ok((text, manifest))
}
