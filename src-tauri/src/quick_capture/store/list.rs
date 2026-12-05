//! 快速捕获：list 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 列出收集箱：status 为 None/"all" 时返回全部，否则按状态过滤；
/// kind 为 None/"all" 时不限类型；query 对正文/URL/备注做字面量 LIKE。
pub fn list(
    db: &Db,
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<CaptureItem>> {
    let status = match status.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(s) if is_status(s) => Some(s.to_string()),
        Some(_) => return Err(AppError::Validation("未知的收集箱状态".into())),
    };
    let kind = match kind.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(k) if is_kind(k) => Some(k.to_string()),
        Some(_) => return Err(AppError::Validation("未知的捕获类型".into())),
    };
    let query = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| {
            if q.chars().count() > MAX_SEARCH_CHARS {
                Err(AppError::Validation(format!(
                    "搜索词超过 {} 字符",
                    MAX_SEARCH_CHARS
                )))
            } else {
                Ok(like_pattern(q))
            }
        })
        .transpose()?;
    let limit = limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT) as i64;
    let offset = offset.unwrap_or(0) as i64;
    db.with_read(|conn| {
        let mut sql = format!(
            "SELECT {ITEM_COLUMNS} FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
             ORDER BY created_at DESC, id DESC
             LIMIT ?4 OFFSET ?5"
        );
        // SQL 固定，参数按位置传入；搜索词已在上面转义为字面量模式。
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![status, kind, query, limit, offset],
            row_to_item,
        )?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        // 整页附件一次查完（避免每行一次查询）
        let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
        let mut grouped = attachments::list_for_items(conn, &ids)?;
        for item in &mut items {
            if let Some(list) = grouped.remove(&item.id) {
                item.attachments = list;
            }
        }
        Ok(items)
    })
}

/// 按 ID 读单条捕获（全局搜索越页定位用；不伪造列表上下文）。
pub fn get(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_read(|conn| {
        find_by_id(conn, id)?.ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))
    })
}

pub(crate) fn focus_filters(
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<(Option<String>, Option<String>, Option<String>)> {
    let status = match status.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(s) if is_status(s) => Some(s.to_string()),
        Some(_) => return Err(AppError::Validation("未知的收集箱状态".into())),
    };
    let kind = match kind.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(k) if is_kind(k) => Some(k.to_string()),
        Some(_) => return Err(AppError::Validation("未知的捕获类型".into())),
    };
    let pattern = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| {
            if q.chars().count() > MAX_SEARCH_CHARS {
                Err(AppError::Validation(format!(
                    "搜索词超过 {} 字符",
                    MAX_SEARCH_CHARS
                )))
            } else {
                Ok(like_pattern(q))
            }
        })
        .transpose()?;
    Ok((status, kind, pattern))
}

pub(crate) fn encode_focus_cursor(item: &CaptureItem) -> String {
    format!("{}\u{1f}{}", item.created_at, item.id)
}

pub(crate) fn parse_focus_cursor(cursor: &str) -> AppResult<(String, String)> {
    let (created_at, id) = cursor
        .split_once('\u{1f}')
        .ok_or_else(|| AppError::Validation("收集箱分页游标无效".into()))?;
    if created_at.trim().is_empty() || id.trim().is_empty() {
        return Err(AppError::Validation("收集箱分页游标无效".into()));
    }
    Ok((created_at.to_string(), id.to_string()))
}

pub(crate) fn parse_focus_session_token(token: &str) -> AppResult<i64> {
    // v1 基于可复用的 rowid 高水位，已废弃；只接受 v2（ingest_seq 高水位）。
    let raw = token
        .strip_prefix("v2:")
        .ok_or_else(|| AppError::Validation("收集箱会话已失效，请重新开始会话".into()))?;
    raw.parse::<i64>()
        .map_err(|_| AppError::Validation("收集箱会话 token 无效".into()))
}

/// 专注处理页：按 `(created_at DESC, id DESC)` keyset 分页。
///
/// 首次调用记录 `ingest_seq` 上界（高水位，只增不减、删除后不复用）并写入
/// session token；后续请求只读取 `ingest_seq <= 上界` 的行，因此会话期间新
/// 加入的捕获不会插入队列，初始总数也不会跳动。游标只负责在同一条时间线上
/// 向更早的记录推进。
pub fn focus_page(
    db: &Db,
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    cursor: Option<&str>,
    session_token: Option<&str>,
) -> AppResult<CaptureFocusPage> {
    let (status, kind, query) = focus_filters(status, kind, query)?;
    let limit = limit.unwrap_or(30).clamp(1, MAX_FOCUS_LIMIT) as i64;
    let cursor = cursor
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(parse_focus_cursor)
        .transpose()?;
    let provided_upper = session_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(parse_focus_session_token)
        .transpose()?;

    db.with_read(|conn| {
        let upper = match provided_upper {
            Some(upper) => upper,
            None => conn.query_row(
                "SELECT COALESCE(MAX(ingest_seq), 0) FROM quick_capture_items",
                [],
                |r| r.get::<_, i64>(0),
            )?,
        };
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
               AND ingest_seq <= ?4",
            params![status, kind, query, upper],
            |r| r.get::<_, i64>(0).map(|n| n.max(0) as u32),
        )?;

        let mut sql = format!(
            "SELECT {ITEM_COLUMNS} FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
               AND ingest_seq <= ?4
               AND (?5 IS NULL OR created_at < ?5 OR (created_at = ?5 AND id < ?6))
             ORDER BY created_at DESC, id DESC
             LIMIT ?7"
        );
        let (cursor_at, cursor_id) = match &cursor {
            Some((at, id)) => (Some(at.clone()), Some(id.clone())),
            None => (None, None),
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![status, kind, query, upper, cursor_at, cursor_id, limit + 1],
            row_to_item,
        )?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        let has_more = items.len() as i64 > limit;
        if has_more {
            items.truncate(limit as usize);
        }
        let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
        let mut grouped = attachments::list_for_items(conn, &ids)?;
        for item in &mut items {
            if let Some(list) = grouped.remove(&item.id) {
                item.attachments = list;
            }
        }
        let next_cursor = if has_more {
            items.last().map(encode_focus_cursor)
        } else {
            None
        };
        Ok(CaptureFocusPage {
            items,
            total,
            next_cursor,
            has_more,
            session_token: format!("v2:{upper}"),
        })
    })
}
