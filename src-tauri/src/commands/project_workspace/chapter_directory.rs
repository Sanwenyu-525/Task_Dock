//! 桌面目录批次读取：首批固化轻量页令牌，后续页只核对本页，不重扫全书。
use super::*;

pub fn novel_chapter_list_page_impl(
    db: &Db,
    project_id: &str,
    limit: Option<u32>,
    offset: Option<u32>,
    directory_snapshot: bool,
    expected_page_token: Option<&str>,
) -> AppResult<NovelChapterList> {
    let offset_value = offset.unwrap_or_default();
    if directory_snapshot && (offset_value != 0 || expected_page_token.is_some()) {
        return Err(AppError::Validation(
            "目录快照必须从第一页开始，且不能同时传入分页令牌".into(),
        ));
    }
    if expected_page_token.is_some_and(|token| {
        token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return Err(AppError::Validation("目录分页令牌非法".into()));
    }
    let legacy =
        limit.is_none() && offset.is_none() && !directory_snapshot && expected_page_token.is_none();
    let limit = if legacy {
        MAX_NOVEL_CHAPTER_ROWS as u32
    } else {
        limit.unwrap_or(200).clamp(1, 1000)
    };
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let (chapters, total) =
            novel_chapter_list_page_in_conn(&tx, project_id, limit, offset_value)?;
        if let Some(expected) = expected_page_token {
            let mut hasher = page_hasher(project_id, limit, offset_value, total);
            for chapter in &chapters {
                hash_chapter(
                    &mut hasher,
                    &chapter.id,
                    chapter.volume_id.as_deref(),
                    &chapter.title,
                    chapter.sort_order,
                    &chapter.created_at,
                );
            }
            if finish_token(hasher) != expected {
                return Err(AppError::Conflict(
                    "directory_snapshot_stale: 章节目录已变化，请重新加载目录".into(),
                ));
            }
        }
        let truncated = offset_value.saturating_add(chapters.len() as u32) < total;
        let (volumes, page_tokens) = if directory_snapshot {
            let volumes = novel_volume_list_page_in_conn(&tx, project_id, u32::MAX, 0)?.0;
            let tokens = if truncated {
                remaining_page_tokens(&tx, project_id, limit, total)?
            } else {
                Vec::new()
            };
            (Some(volumes), Some(tokens))
        } else {
            (None, None)
        };
        let result = NovelChapterList {
            chapters,
            truncated,
            volumes,
            page_tokens,
        };
        tx.commit()?;
        Ok(result)
    })
}

fn page_hasher(project: &str, limit: u32, offset: u32, total: u32) -> Sha256 {
    let mut hasher = Sha256::new();
    hasher.update(b"taskdock:novel-directory-page:v1\0");
    hash_text(&mut hasher, project);
    hasher.update(limit.to_le_bytes());
    hasher.update(offset.to_le_bytes());
    hasher.update(total.to_le_bytes());
    hasher
}

fn hash_text(hasher: &mut Sha256, text: &str) {
    hasher.update((text.len() as u64).to_le_bytes());
    hasher.update(text.as_bytes());
}

fn hash_chapter(
    hasher: &mut Sha256,
    id: &str,
    volume: Option<&str>,
    title: &str,
    sort_order: i64,
    created_at: &str,
) {
    hash_text(hasher, id);
    hasher.update([u8::from(volume.is_some())]);
    if let Some(volume) = volume {
        hash_text(hasher, volume);
    }
    hash_text(hasher, title);
    hasher.update(sort_order.to_le_bytes());
    hash_text(hasher, created_at);
}

fn finish_token(hasher: Sha256) -> String {
    format!("{:x}", hasher.finalize())
}

fn remaining_page_tokens(
    conn: &Connection,
    project: &str,
    limit: u32,
    total: u32,
) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT c.id,c.volume_id,c.title,c.sort_order,c.created_at
         FROM novel_active_chapters c
         LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=c.project_id
         WHERE c.project_id=?1
         ORDER BY CASE WHEN v.id IS NULL THEN 1 ELSE 0 END,
                  v.sort_order,v.created_at,v.id,
                  c.sort_order,c.created_at,c.id
         LIMIT -1 OFFSET ?2",
    )?;
    let mut rows = stmt.query(params![project, limit])?;
    let mut tokens = Vec::new();
    let mut offset = limit;
    let mut count = 0;
    let mut hasher = page_hasher(project, limit, offset, total);
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let volume: Option<String> = row.get(1)?;
        let title: String = row.get(2)?;
        let sort_order = row.get(3)?;
        let created_at: String = row.get(4)?;
        hash_chapter(
            &mut hasher,
            &id,
            volume.as_deref(),
            &title,
            sort_order,
            &created_at,
        );
        count += 1;
        if count == limit {
            tokens.push(finish_token(hasher));
            offset = offset.saturating_add(limit);
            hasher = page_hasher(project, limit, offset, total);
            count = 0;
        }
    }
    if count != 0 {
        tokens.push(finish_token(hasher));
    }
    Ok(tokens)
}

#[cfg(test)]
mod tests;
