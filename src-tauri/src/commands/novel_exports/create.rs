use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::agent_access::{Identity, Principal};
use crate::agents::now_iso;
use crate::commands::novel_revisions::{content_hash, insert_revision_record};
use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::files::{output_names, ExportFileGuard};
use super::store::{database_path, get_export_in_conn, insert_chapter, insert_record};
use super::types::{NovelExportChapter, NovelExportDetail, NovelExportRecord, MAX_EXPORT_BYTES};

struct Chapter {
    id: String,
    title: String,
    volume_id: Option<String>,
    volume_title: String,
    content: String,
}

pub fn create_export_impl(
    db: &Db,
    project: &str,
    actor: &Principal,
) -> AppResult<NovelExportDetail> {
    let path = database_path(db)?;
    let mut files = ExportFileGuard::default();
    let result = db.with_transaction(|conn| {
        create_export_in_conn(conn, path, project, actor, None, &mut files)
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
    if conn.is_autocommit() {
        return Err(AppError::Validation("导出必须在写事务内执行".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能创建导出".into()));
    }
    ensure_novel_project(conn, project, true)?;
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
            return get_export_in_conn(conn, db_path, project, &id);
        }
    }
    let title: String = conn.query_row(
        "SELECT name FROM workspace_projects WHERE id=?1",
        [project],
        |r| r.get(0),
    )?;
    let chapters = read_chapters(conn, project, &title)?;
    let (text, manifest) = render_and_snapshot(conn, project, &title, chapters, actor)?;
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

fn read_chapters(conn: &Connection, project: &str, title: &str) -> AppResult<Vec<Chapter>> {
    // 精确计入章节分隔符与只输出一次的卷标题，不沿用界面列表的 5000 行分页上限。
    let (count, chapter_bytes): (i64, i64) = conn.query_row(
        "SELECT COUNT(*),COALESCE(SUM(
        length(CAST(content AS BLOB))+length(CAST(title AS BLOB))+4),0)
        FROM novel_chapters WHERE project_id=?1",
        [project],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if count == 0 {
        return Err(AppError::Validation("作品还没有章节，无法导出".into()));
    }
    let volume_bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(length(CAST(v.title AS BLOB))+2),0)
        FROM novel_volumes v WHERE v.project_id=?1 AND EXISTS (
        SELECT 1 FROM novel_chapters c WHERE c.project_id=v.project_id AND c.volume_id=v.id)",
        [project],
        |r| r.get(0),
    )?;
    if chapter_bytes + volume_bytes + title.len() as i64 + 2 > MAX_EXPORT_BYTES as i64 {
        return Err(AppError::Validation("全书超出 64 MiB 导出上限".into()));
    }
    let mut stmt = conn.prepare("SELECT c.id,c.title,c.volume_id,COALESCE(v.title,''),c.content
        FROM novel_chapters c LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=c.project_id
        WHERE c.project_id=?1 ORDER BY c.volume_id IS NULL,v.sort_order,v.created_at,v.id,c.sort_order,c.created_at,c.id")?;
    let chapters = stmt
        .query_map([project], |r| {
            Ok(Chapter {
                id: r.get(0)?,
                title: r.get(1)?,
                volume_id: r.get(2)?,
                volume_title: r.get(3)?,
                content: r.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(chapters)
}

fn render_and_snapshot(
    conn: &Connection,
    project: &str,
    title: &str,
    chapters: Vec<Chapter>,
    actor: &Principal,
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
            return Err(AppError::Validation("全书超出 64 MiB 导出上限".into()));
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
                    "全书 TXT 导出",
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
