//! 按交付身份读原稿；不向现行章转绑，也不重建已删除的快照。
use rusqlite::{params, OptionalExtension};

use crate::commands::novel_exports::{get_export_in_conn, read_export_file, NovelExportDetail};
use crate::commands::novel_revisions::content_hash;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{gate, store, BetaReadOriginal};

pub fn original_get_impl(
    db: &Db,
    project: &str,
    round: &str,
    chapter: &str,
) -> AppResult<BetaReadOriginal> {
    let round = gate::id(round)?;
    let chapter = gate::id(chapter)?;
    let mut result = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        ensure_novel_project(&tx, project, false)?;
        let source = store::read_round(&tx, project, &round)?;
        gate::ensure_export_header(&tx, project, &source.export_id)?;
        let original = gate::exported_chapter(&tx, project, &source.export_id, &chapter)?;
        let current: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT c.title,m.target_chapter_id FROM novel_chapters c
                 LEFT JOIN novel_chapter_merges m ON m.source_chapter_id=c.id AND m.project_id=c.project_id
                 WHERE c.project_id=?1 AND c.id=?2",
                params![project, chapter],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let snapshot: Option<String> = tx
            .query_row(
                "SELECT content FROM novel_manuscript_revisions
                 WHERE project_id=?1 AND chapter_id=?2 AND id=?3 AND revision_no=?4 AND content_sha256=?5",
                params![project, chapter, original.revision_id, original.revision_no, original.content_sha256],
                |r| r.get(0),
            )
            .optional()?;
        let content = snapshot.filter(|content| content_hash(content) == original.content_sha256);
        let result = BetaReadOriginal {
            round_id: round.clone(),
            export_id: source.export_id,
            chapter_id: chapter.clone(),
            chapter_title: original.title,
            revision_id: original.revision_id,
            revision_no: original.revision_no,
            content_sha256: original.content_sha256,
            chapter_state: match &current {
                None => "deleted",
                Some((_, Some(_))) => "merged",
                _ => "active",
            }.into(),
            current_chapter_title: current.as_ref().map(|c| c.0.clone()),
            merged_target_chapter_id: current.and_then(|c| c.1),
            read_from: content.as_ref().map(|_| "snapshot".into()),
            content,
            unavailable_reason: None,
        };
        tx.commit()?;
        Ok(result)
    })?;
    if result.content.is_none() {
        // 文件读取在数据库读事务之外；失败不影响原交付身份和反馈的留存。
        match read_fallback(db, project, &result) {
            Ok(content) => {
                result.content = Some(content);
                result.read_from = Some("export_file".into());
            }
            Err(error @ AppError::Db(_)) => return Err(error),
            Err(_) => result.unavailable_reason = Some(
                "原正文快照已删除或校验失败，原交付文件也不可用或校验失败；交付清单与反馈保留，无法读取当时正文。".into(),
            ),
        }
    }
    Ok(result)
}

fn read_fallback(db: &Db, project: &str, original: &BetaReadOriginal) -> AppResult<String> {
    let path = db
        .path()
        .ok_or_else(|| AppError::Validation("原交付读取需要文件数据库".into()))?;
    let detail = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        ensure_novel_project(&tx, project, false)?;
        gate::ensure_export(&tx, project, &original.export_id)?;
        let detail = get_export_in_conn(&tx, path, project, &original.export_id)?;
        tx.commit()?;
        Ok(detail)
    })?;
    // 两次读事务之间如发生恢复，不把新清单的内容冠以原先读到的身份。
    let selected = detail
        .chapters
        .iter()
        .find(|item| item.chapter_id == original.chapter_id)
        .ok_or_else(invalid_file)?;
    if selected.revision_id != original.revision_id
        || selected.revision_no != original.revision_no
        || selected.content_sha256 != original.content_sha256
        || selected.chapter_title != original.chapter_title
    {
        return Err(invalid_file());
    }
    let bytes = read_export_file(&detail.record)?;
    extract_chapter(&detail, &original.chapter_id, bytes)
}

fn invalid_file() -> AppError {
    AppError::Validation("原交付文件与章节清单不一致，不能作为历史正文读取".into())
}

/// 生成器以 Unicode scalar 统计 char_count；依长度消费，正文中的同名标题不影响边界。
fn extract_chapter(detail: &NovelExportDetail, chapter: &str, bytes: Vec<u8>) -> AppResult<String> {
    let text = String::from_utf8(bytes).map_err(|_| invalid_file())?;
    let mut remaining = text
        .strip_prefix(&format!("{}\n\n", detail.record.project_name))
        .ok_or_else(invalid_file)?;
    let mut previous_volume = None;
    let mut selected = None;
    for (position, item) in detail.chapters.iter().enumerate() {
        if item.position != position as i64 || item.char_count < 0 {
            return Err(invalid_file());
        }
        if item.volume_id.is_some() && previous_volume != item.volume_id {
            remaining = remaining
                .strip_prefix(&format!("{}\n\n", item.volume_title))
                .ok_or_else(invalid_file)?;
        }
        previous_volume = item.volume_id.clone();
        remaining = remaining
            .strip_prefix(&format!("{}\n\n", item.chapter_title))
            .ok_or_else(invalid_file)?;
        let count = usize::try_from(item.char_count).map_err(|_| invalid_file())?;
        let end = remaining
            .char_indices()
            .nth(count)
            .map(|(offset, _)| offset)
            .ok_or_else(invalid_file)?;
        let (content, rest) = remaining.split_at(end);
        if content_hash(content) != item.content_sha256 {
            return Err(invalid_file());
        }
        remaining = rest.strip_prefix("\n\n").ok_or_else(invalid_file)?;
        if item.chapter_id == chapter {
            if selected.is_some() {
                return Err(invalid_file());
            }
            selected = Some(content.to_string());
        }
    }
    if !remaining.is_empty() {
        return Err(invalid_file());
    }
    selected.ok_or_else(invalid_file)
}
