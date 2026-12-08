use rusqlite::{params, Connection, OptionalExtension};

use crate::commands::novel_revisions::content_hash;
use crate::commands::project_workspace::MAX_NOVEL_TITLE_CHARS;
use crate::error::{AppError, AppResult};

use super::types::ExportChapter;

pub(super) fn text(value: &str, field: &str, max: usize, multiline: bool) -> AppResult<String> {
    let value = if multiline { value } else { value.trim() };
    if value.trim().is_empty() || value.chars().count() > max {
        return Err(AppError::Validation(format!("{field}须为 1 至 {max} 字符")));
    }
    if value
        .chars()
        .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
    {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

pub(super) fn id(value: &str) -> AppResult<String> {
    text(value, "记录标识", 200, false)
}

pub(super) fn ensure_export(conn: &Connection, project: &str, export: &str) -> AppResult<()> {
    let count = export_header(conn, project, export)?;
    let (actual, scoped): (i64, i64) = conn.query_row(
        "SELECT COUNT(*),COALESCE(SUM(project_id=?2),0)
         FROM novel_export_chapters WHERE export_id=?1",
        params![export, project],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if count != actual || scoped != actual {
        return Err(AppError::Validation(
            "原交付批次清单不完整，不能关联试读".into(),
        ));
    }
    Ok(())
}

pub(super) fn ensure_export_header(
    conn: &Connection,
    project: &str,
    export: &str,
) -> AppResult<()> {
    export_header(conn, project, export).map(|_| ())
}

fn export_header(conn: &Connection, project: &str, export: &str) -> AppResult<i64> {
    let row: Option<(i64, String, String, String)> = conn
        .query_row(
            "SELECT chapter_count,format,encoding,content_sha256 FROM novel_exports
             WHERE project_id=?1 AND id=?2",
            params![project, export],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((count, format, encoding, hash)) = row else {
        return Err(AppError::NotFound(
            "原交付批次不存在或不属于当前作品".into(),
        ));
    };
    if count <= 0 || format != "txt" || encoding != "utf-8" || !valid_hash(&hash) {
        return Err(AppError::Validation(
            "原交付批次清单不完整，不能关联试读".into(),
        ));
    }
    Ok(count)
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub(super) fn exported_chapter(
    conn: &Connection,
    project: &str,
    export: &str,
    chapter: &str,
) -> AppResult<ExportChapter> {
    let row = conn
        .query_row(
            "SELECT chapter_title,revision_id,revision_no,content_sha256
             FROM novel_export_chapters WHERE project_id=?1 AND export_id=?2 AND chapter_id=?3",
            params![project, export, chapter],
            |r| {
                Ok(ExportChapter {
                    title: r.get(0)?,
                    revision_id: r.get(1)?,
                    revision_no: r.get(2)?,
                    content_sha256: r.get(3)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Validation("该章节不在原交付批次中".into()))?;
    text(&row.title, "原章名", MAX_NOVEL_TITLE_CHARS, false)?;
    id(&row.revision_id)?;
    if row.revision_no < 1 || !valid_hash(&row.content_sha256) {
        return Err(AppError::Validation("原交付章节版本记录无效".into()));
    }
    Ok(row)
}

pub(super) fn ensure_live_revision(
    conn: &Connection,
    project: &str,
    chapter: &str,
    exported: &ExportChapter,
    verify_content: bool,
) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT r.content_sha256,CASE WHEN ?6 THEN r.content ELSE '' END
         FROM novel_manuscript_revisions r
         JOIN novel_active_chapters c ON c.id=r.chapter_id AND c.project_id=r.project_id
         WHERE r.project_id=?1 AND r.chapter_id=?2 AND r.id=?3 AND r.revision_no=?4
           AND r.content_sha256=?5",
            params![
                project,
                chapter,
                exported.revision_id,
                exported.revision_no,
                exported.content_sha256,
                verify_content
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((hash, content)) = row else {
        return Err(AppError::Validation(
            "原章节已删除、合章冻结或交付版本已失效；反馈保留，不能转为当前版本的问题".into(),
        ));
    };
    if verify_content && content_hash(&content) != hash {
        return Err(AppError::Validation(
            "原交付快照摘要不一致；反馈保留，暂不能转换".into(),
        ));
    }
    Ok(())
}

pub(super) fn source_available(
    conn: &Connection,
    project: &str,
    export: &str,
    chapter: Option<&str>,
) -> AppResult<bool> {
    let check = || -> AppResult<()> {
        ensure_export(conn, project, export)?;
        if let Some(chapter) = chapter {
            let original = exported_chapter(conn, project, export, chapter)?;
            ensure_live_revision(conn, project, chapter, &original, false)?;
        }
        Ok(())
    };
    match check() {
        Ok(()) => Ok(true),
        Err(AppError::NotFound(_) | AppError::Validation(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

pub(super) fn ensure_review_scope(
    conn: &Connection,
    project: &str,
    round: &str,
    chapter: Option<&str>,
) -> AppResult<()> {
    let row: Option<(
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    )> = conn
        .query_row(
            "SELECT scope_kind,scope_volume_id,scope_chapter_id,scope_scene_id,status
             FROM novel_review_rounds WHERE project_id=?1 AND id=?2",
            params![project, round],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((kind, volume_id, chapter_id, scene_id, status)) = row else {
        return Err(AppError::NotFound("审校轮次不存在或不属于当前作品".into()));
    };
    if !matches!(status.as_str(), "planned" | "active") {
        return Err(AppError::Validation("请选择尚未结束的审校轮次".into()));
    }
    let valid = match kind.as_str() {
        "book" => volume_id.is_none() && chapter_id.is_none() && scene_id.is_none(),
        "volume" if chapter.is_some() && chapter_id.is_none() && scene_id.is_none() => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM novel_chapters c JOIN novel_volumes v
                 ON v.id=c.volume_id AND v.project_id=c.project_id
                 WHERE c.project_id=?1 AND c.id=?2 AND v.id=?3)",
                params![project, chapter, volume_id],
                |r| r.get(0),
            )?,
        "chapter" => {
            chapter.is_some()
                && chapter == chapter_id.as_deref()
                && volume_id.is_none()
                && scene_id.is_none()
        }
        _ => false,
    };
    if !valid {
        return Err(AppError::Validation(
            "试读反馈与审校范围不匹配；全书反馈请选择全书轮次，章节反馈请选择包含该章的轮次".into(),
        ));
    }
    Ok(())
}
