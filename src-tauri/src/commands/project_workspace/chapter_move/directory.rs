//! 沿用正式目录的稳定排序，统一位置计算与资源版本批查。
use super::*;

pub(super) fn read_bucket(
    conn: &Connection,
    project: &str,
    volume: Option<&str>,
) -> AppResult<Vec<NovelChapterSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id,project_id,volume_id,title,word_count,sort_order,created_at,updated_at,content_sha256,
                target_words,goal_revision
         FROM novel_active_chapters WHERE project_id=?1 AND volume_id IS ?2
         ORDER BY sort_order,created_at,id",
    )?;
    let rows = stmt.query_map(params![project, volume], row_to_chapter_summary)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(super) fn volume_title(
    conn: &Connection,
    project: &str,
    volume: Option<&str>,
) -> AppResult<String> {
    match volume {
        Some(id) => Ok(read_volume_in_project(conn, project, id)?.title),
        None => Ok("未分卷".into()),
    }
}

pub(super) fn location(
    rows: &[NovelChapterSummary],
    index: usize,
    volume: Option<String>,
    title: String,
) -> NovelChapterMoveLocation {
    NovelChapterMoveLocation {
        volume_id: volume,
        volume_title: title,
        position: index + 1,
        previous_title: index.checked_sub(1).map(|i| rows[i].title.clone()),
        next_title: rows.get(index + 1).map(|row| row.title.clone()),
    }
}

pub(super) fn insertion_index(
    rows: &[NovelChapterSummary],
    placement: &NovelChapterMovePlacement,
) -> AppResult<usize> {
    match placement {
        NovelChapterMovePlacement::Start {} => Ok(0),
        NovelChapterMovePlacement::End {} => Ok(rows.len()),
        NovelChapterMovePlacement::Before { chapter_id }
        | NovelChapterMovePlacement::After { chapter_id } => {
            let index = rows
                .iter()
                .position(|row| row.id == *chapter_id)
                .ok_or_else(|| {
                    AppError::Validation("参照章节不存在或不在目标卷中，请重新选择位置".into())
                })?;
            Ok(index + usize::from(matches!(placement, NovelChapterMovePlacement::After { .. })))
        }
    }
}

pub(super) fn placements(
    rows: &[NovelChapterSummary],
    volume: Option<&str>,
    renumber: bool,
) -> Vec<NovelChapterPlacement> {
    rows.iter()
        .enumerate()
        .map(|(index, row)| NovelChapterPlacement {
            id: row.id.clone(),
            volume_id: volume.map(str::to_string),
            sort_order: if renumber {
                index as i64
            } else {
                row.sort_order
            },
        })
        .collect()
}

pub(super) fn read_versions(
    conn: &Connection,
    project: &str,
    source: Option<&str>,
    destination: Option<&str>,
) -> AppResult<Vec<(String, i64, String)>> {
    let mut stmt = conn.prepare(
        "SELECT c.id,COALESCE(r.revision,0),COALESCE(r.updated_at,'')
         FROM novel_active_chapters c LEFT JOIN agent_resource_revisions r
           ON r.resource_kind='novel.chapter' AND r.resource_id=c.id
         WHERE c.project_id=?1 AND (c.volume_id IS ?2 OR c.volume_id IS ?3)
         ORDER BY c.id",
    )?;
    let rows = stmt.query_map(params![project, source, destination], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
