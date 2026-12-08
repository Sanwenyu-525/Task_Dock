use std::collections::HashMap;

use crate::error::AppResult;

use super::{chapter_hash, ChapterRow};

pub(in super::super) fn load_content_matches(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> AppResult<HashMap<String, (ChapterRow, &'static str)>> {
    // 包含合章保留的原章与冻结来源；只用于防止新增副本，不授予同步权威。
    let mut stmt = conn.prepare(
        "SELECT c.id,c.title,c.content_sha256,c.updated_at,c.volume_id,
                p.last_imported_source_hash,
                CASE WHEN c.content_sha256 IS NULL THEN c.content END,
                EXISTS(SELECT 1 FROM novel_chapter_merges m
                       WHERE m.project_id=c.project_id AND m.source_chapter_id=c.id),
                COALESCE(p.sync_block_reason='chapter_merge',0)
         FROM novel_chapters c LEFT JOIN novel_chapter_source_provenance p
           ON p.chapter_id=c.id AND p.project_id=c.project_id
         WHERE c.project_id=?1
         ORDER BY c.sort_order,c.created_at,c.id,p.id",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok((
            ChapterRow {
                id: row.get(0)?,
                title: row.get(1)?,
                content_hash: chapter_hash(row, 2, 6)?,
                updated_at: row.get(3)?,
                volume_id: row.get(4)?,
            },
            row.get::<_, Option<String>>(5)?,
            row.get::<_, bool>(7)?,
            row.get::<_, bool>(8)?,
        ))
    })?;
    let empty_hash = crate::commands::project_workspace::content_sha256("");
    let mut matches: HashMap<String, (ChapterRow, &'static str)> = HashMap::new();
    for row in rows {
        let (chapter, source_hash, merged_source, frozen_source) = row?;
        for (hash, origin) in [
            (
                Some(chapter.content_hash.clone()),
                if merged_source {
                    "合章冻结原稿"
                } else {
                    "当前正文"
                },
            ),
            (
                source_hash,
                if frozen_source {
                    "合章冻结原稿"
                } else {
                    "已导入原稿"
                },
            ),
        ] {
            let Some(hash) = hash.filter(|hash| !hash.is_empty() && *hash != empty_hash) else {
                continue;
            };
            let replace = matches
                .get(&hash)
                .is_none_or(|(_, previous)| origin == "当前正文" && *previous != "当前正文");
            if replace {
                matches.insert(hash, (chapter.clone(), origin));
            }
        }
    }
    Ok(matches)
}
