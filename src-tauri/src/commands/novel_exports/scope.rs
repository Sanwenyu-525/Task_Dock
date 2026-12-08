//! 交付范围校验和定向正文读取；调用顺序不能改变作品本身的卷章顺序。
use rusqlite::{params, Connection};

use crate::error::{AppError, AppResult};

use super::types::{NovelExportDetail, MAX_EXPORT_BYTES, MAX_SELECTION_BYTES};

pub(super) struct Chapter {
    pub id: String,
    pub title: String,
    pub volume_id: Option<String>,
    pub volume_title: String,
    pub content: String,
}

/// 保持 None 的旧载荷不变；选择集合排序后用于请求指纹及历史范围核对。
pub fn normalize_chapter_ids(ids: Option<&[String]>) -> AppResult<Option<Vec<String>>> {
    let Some(ids) = ids else { return Ok(None) };
    if ids.is_empty() {
        return Err(AppError::Validation("请选择至少一章再导出".into()));
    }
    if ids
        .iter()
        .any(|id| id.trim().is_empty() || id.len() > 200 || id.chars().any(char::is_control))
    {
        return Err(AppError::Validation("选择的章节 ID 非法".into()));
    }
    let encoded =
        serde_json::to_string(ids).map_err(|_| AppError::Validation("章节选择无法编码".into()))?;
    if encoded.len() > MAX_SELECTION_BYTES {
        return Err(AppError::Validation("章节选择超出 256 KiB 载荷上限".into()));
    }
    let mut sorted = ids.to_vec();
    sorted.sort();
    if sorted.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(AppError::Validation("章节选择不能包含重复 ID".into()));
    }
    Ok(Some(sorted))
}

pub(super) fn scope_kind(ids: Option<&[String]>) -> &'static str {
    if ids.is_some() {
        "selection"
    } else {
        "book"
    }
}

pub(super) fn check_replay_scope(
    record: &NovelExportDetail,
    ids: Option<&[String]>,
) -> AppResult<()> {
    let same_scope = record.record.scope_kind == scope_kind(ids);
    let same_chapters = ids.is_none_or(|ids| {
        let mut recorded = record
            .chapters
            .iter()
            .map(|c| c.chapter_id.as_str())
            .collect::<Vec<_>>();
        recorded.sort();
        recorded.iter().copied().eq(ids.iter().map(String::as_str))
    });
    if !same_scope || !same_chapters {
        return Err(AppError::Conflict(
            "同一导出请求 ID 不能更换导出范围或章节集合".into(),
        ));
    }
    Ok(())
}

pub(super) fn read_chapters(
    conn: &Connection,
    project: &str,
    title: &str,
    ids: Option<&[String]>,
) -> AppResult<Vec<Chapter>> {
    let selection = ids
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| AppError::Validation("章节选择无法编码".into()))?;
    // 预检和正文读取都在 SQL 内限制范围，排除的章节不会载入正文或生成版本。
    let (count, chapter_bytes): (i64, i64) = conn.query_row(
        "SELECT COUNT(*),COALESCE(SUM(
        length(CAST(content AS BLOB))+length(CAST(title AS BLOB))+4),0)
        FROM novel_active_chapters WHERE project_id=?1
        AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))",
        params![project, selection],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if ids.is_some_and(|ids| count != ids.len() as i64) {
        return Err(AppError::Validation(
            "选择的章节不存在或不属于当前作品".into(),
        ));
    }
    if count == 0 {
        return Err(AppError::Validation("作品还没有章节，无法导出".into()));
    }
    let volume_bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(length(CAST(v.title AS BLOB))+2),0)
        FROM novel_volumes v WHERE v.project_id=?1 AND EXISTS (
        SELECT 1 FROM novel_active_chapters c WHERE c.project_id=v.project_id AND c.volume_id=v.id
        AND (?2 IS NULL OR c.id IN (SELECT value FROM json_each(?2))))",
        params![project, selection],
        |r| r.get(0),
    )?;
    if chapter_bytes + volume_bytes + title.len() as i64 + 2 > MAX_EXPORT_BYTES as i64 {
        return Err(AppError::Validation("交付稿超出 64 MiB 导出上限".into()));
    }
    let mut stmt = conn.prepare("SELECT c.id,c.title,c.volume_id,COALESCE(v.title,''),c.content
        FROM novel_active_chapters c LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=c.project_id
        WHERE c.project_id=?1 AND (?2 IS NULL OR c.id IN (SELECT value FROM json_each(?2)))
        ORDER BY c.volume_id IS NULL,v.sort_order,v.created_at,v.id,c.sort_order,c.created_at,c.id")?;
    let chapters = stmt
        .query_map(params![project, selection], |r| {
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
