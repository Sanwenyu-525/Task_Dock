//! 预览指纹与全书章序影响。正文保存与目录调整各自独立。
use super::*;
use std::collections::HashMap;

#[derive(Serialize)]
pub(super) struct ChapterPosition {
    id: String,
    volume_id: Option<String>,
    sort_order: i64,
}

#[derive(Serialize)]
pub(super) struct DirectoryFacts {
    pub chapters: Vec<ChapterPosition>,
    pub exports: Vec<(String, String, i64, String)>,
    volume_versions: Vec<(String, i64, String)>,
}

pub(super) fn read_facts(conn: &Connection, project: &str) -> AppResult<DirectoryFacts> {
    let mut chapter_stmt = conn.prepare(
        "SELECT id,volume_id,sort_order
         FROM novel_active_chapters WHERE project_id=?1 ORDER BY id",
    )?;
    let chapters = chapter_stmt
        .query_map([project], |row| {
            Ok(ChapterPosition {
                id: row.get(0)?,
                volume_id: row.get(1)?,
                sort_order: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut export_stmt = conn.prepare(
        "SELECT id,content_sha256,chapter_count,created_at FROM novel_exports
         WHERE project_id=?1 ORDER BY id",
    )?;
    let exports = export_stmt
        .query_map([project], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut version_stmt = conn.prepare(
        "SELECT v.id,COALESCE(r.revision,0),COALESCE(r.updated_at,'')
         FROM novel_volumes v LEFT JOIN agent_resource_revisions r
           ON r.resource_kind='novel.volume' AND r.resource_id=v.id
         WHERE v.project_id=?1 ORDER BY v.id",
    )?;
    let volume_versions = version_stmt
        .query_map([project], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(DirectoryFacts {
        chapters,
        exports,
        volume_versions,
    })
}

pub(super) fn impact(
    original: &[NovelVolume],
    target: &[NovelVolume],
    chapters: &[ChapterPosition],
) -> (usize, usize) {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for chapter in chapters {
        if let Some(volume) = chapter.volume_id.as_deref() {
            *counts.entry(volume).or_default() += 1;
        }
    }
    let mut original_positions = HashMap::new();
    let mut offset = 0;
    for (index, volume) in original.iter().enumerate() {
        original_positions.insert(volume.id.as_str(), (index, offset));
        offset += counts.get(volume.id.as_str()).copied().unwrap_or(0);
    }
    let mut affected_volumes = 0;
    let mut affected_chapters = 0;
    offset = 0;
    for (index, volume) in target.iter().enumerate() {
        let count = counts.get(volume.id.as_str()).copied().unwrap_or(0);
        if let Some(&(old_index, old_offset)) = original_positions.get(volume.id.as_str()) {
            affected_volumes += usize::from(index != old_index);
            // 卷内章序不变，只有全书起点改变时该卷章节的全书序位才会改变。
            if offset != old_offset {
                affected_chapters += count;
            }
        }
        offset += count;
    }
    (affected_volumes, affected_chapters)
}
