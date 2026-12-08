use rusqlite::{params, OptionalExtension};

use crate::agents::now_iso;
use crate::error::{AppError, AppResult};

use super::super::gate::ensure_root_exists;
use super::super::types::NovelImportPlan;
use super::{CachedFile, CachedSection, ChapterRow, ProvenanceRow};

mod duplicates;
pub(super) use duplicates::load_content_matches;

pub(super) fn verify_plan_against_db(
    conn: &rusqlite::Connection,
    project_id: &str,
    plan: &NovelImportPlan,
) -> AppResult<()> {
    if let Some(volume_id) = plan.target_volume_id.as_deref() {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM novel_volumes WHERE id = ?1 AND project_id = ?2",
                params![volume_id, project_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::Conflict(
                "import_plan_stale: 目标卷已被删除".into(),
            ));
        }
    }
    let existing_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    if existing_count + plan.summary.create
        > crate::commands::project_workspace::MAX_NOVEL_CHAPTER_ROWS
    {
        return Err(AppError::Conflict(format!(
            "chapter_limit: 项目章节数将超过 {}，请先归档/清理旧章",
            crate::commands::project_workspace::MAX_NOVEL_CHAPTER_ROWS
        )));
    }
    for item in &plan.items {
        match item.action.as_str() {
            "create" => {
                let exists: Option<i64> = conn
                    .query_row(
                        "SELECT 1 FROM novel_chapter_source_provenance
                         WHERE project_id = ?1 AND source_file_id = ?2 AND section_key = ?3",
                        params![project_id, item.file_id, item.section_key],
                        |row| row.get(0),
                    )
                    .optional()?;
                if exists.is_some() {
                    return Err(AppError::Conflict(
                        "import_plan_stale: 该分节已有溯源记录，请重新预览".into(),
                    ));
                }
                let same_title: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_active_chapters WHERE project_id = ?1 AND title = ?2
                     AND (?3 = 0 OR volume_id IS ?4)",
                    params![
                        project_id,
                        item.title,
                        plan.mode == super::chapter_files::MODE,
                        plan.target_volume_id
                    ],
                    |row| row.get(0),
                )?;
                if same_title > 0 {
                    return Err(AppError::Conflict(
                        "import_plan_stale: 同名章节在预览后出现，请重新预览".into(),
                    ));
                }
            }
            "update" | "link" => {
                let chapter_id = item.chapter_id.as_deref().unwrap_or_default();
                ensure_source_sync_allowed(conn, project_id, chapter_id)?;
                let chapter = conn
                    .query_row(
                        "SELECT content_sha256, CASE WHEN content_sha256 IS NULL THEN content END
                         FROM novel_chapters
                         WHERE id = ?1 AND project_id = ?2",
                        params![item.chapter_id, project_id],
                        |row| chapter_hash(row, 0, 1),
                    )
                    .optional()?;
                let expected = item.local_hash.as_deref().unwrap_or_default();
                if chapter.as_deref() != Some(expected) {
                    return Err(AppError::Conflict(
                        "import_plan_stale: 章节在预览后已被修改，请重新预览".into(),
                    ));
                }
                if item.action == "link"
                    && has_other_current_source(
                        conn,
                        project_id,
                        chapter_id,
                        &item.file_id,
                        &item.section_key,
                    )?
                {
                    return Err(AppError::Conflict(
                        "import_plan_stale: 章节已绑定其他有效来源，请重新预览".into(),
                    ));
                }
                if item.action == "update" {
                    let provenance = query_provenance_hashes(
                        conn,
                        project_id,
                        &item.file_id,
                        &item.section_key,
                    )?;
                    let Some((base_source, base_chapter)) = provenance else {
                        return Err(AppError::Conflict(
                            "import_plan_stale: 来源溯源已变化，请重新预览".into(),
                        ));
                    };
                    if Some(&base_source) != item.base_source_hash.as_ref()
                        || Some(&base_chapter) != item.base_local_hash.as_ref()
                    {
                        return Err(AppError::Conflict(
                            "import_plan_stale: 来源溯源已变化，请重新预览".into(),
                        ));
                    }
                }
            }
            "conflict" => {
                let chapter_hash = if let Some(chapter_id) = item.chapter_id.as_deref() {
                    conn.query_row(
                        "SELECT content_sha256, CASE WHEN content_sha256 IS NULL THEN content END
                         FROM novel_chapters
                         WHERE id = ?1 AND project_id = ?2",
                        params![chapter_id, project_id],
                        |row| chapter_hash(row, 0, 1),
                    )
                    .optional()?
                } else {
                    None
                };
                if chapter_hash.as_deref() != item.local_hash.as_deref() {
                    return Err(AppError::Conflict(
                        "import_plan_stale: 章节在预览后已被修改，请重新预览".into(),
                    ));
                }
            }
            "skip" => {}
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn has_other_current_source(
    conn: &rusqlite::Connection,
    project_id: &str,
    chapter_id: &str,
    file_id: &str,
    section_key: &str,
) -> AppResult<bool> {
    // 临时不可读/停用不转移来源权威；只有本机身份失效后才能按同内容重新关联。
    conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM novel_chapter_source_provenance p
             JOIN novel_source_files f ON f.id=p.source_file_id AND f.project_id=p.project_id
             JOIN novel_source_root_settings r ON r.id=f.root_id AND r.project_id=p.project_id
             WHERE p.project_id=?1 AND p.chapter_id=?2 AND p.sync_enabled=1
               AND (p.source_file_id<>?3 OR p.section_key<>?4)
         )",
        params![project_id, chapter_id, file_id, section_key],
        |row| row.get(0),
    )
    .map_err(AppError::from)
}

pub(super) fn upsert_provenance(
    conn: &rusqlite::Connection,
    project_id: &str,
    chapter_id: &str,
    file: &CachedFile,
    section: &CachedSection,
    chapter_hash: &str,
) -> AppResult<()> {
    ensure_source_sync_allowed(conn, project_id, chapter_id)?;
    let now = now_iso();
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM novel_chapter_source_provenance
             WHERE chapter_id = ?1 AND provenance_kind = 'source_section'",
            params![chapter_id],
            |row| row.get(0),
        )
        .optional()?;
    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE novel_chapter_source_provenance
                 SET project_id = ?2, source_label = ?3, source_file_id = ?4,
                     relative_path = ?5, source_file_name = ?6, section_key = ?7,
                     parser_id = 'novel_source_v1', parser_version = '1',
                     last_imported_source_hash = ?8, last_synced_chapter_hash = ?9,
                     imported_at = ?10, sync_enabled = 1, updated_at = ?10
                 WHERE id = ?1",
                params![
                    id,
                    project_id,
                    file.source_label,
                    file.file_id,
                    file.relative_path,
                    file.file_name,
                    section.key,
                    section.content_hash,
                    chapter_hash,
                    now
                ],
            )?;
        }
        None => {
            conn.execute(
                "INSERT INTO novel_chapter_source_provenance
                 (id, project_id, chapter_id, provenance_kind, source_label, source_file_id,
                  relative_path, source_file_name, section_key, parser_id, parser_version,
                  last_imported_source_hash, last_synced_chapter_hash, imported_at,
                  sync_enabled, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'source_section', ?4, ?5, ?6, ?7, ?8,
                         'novel_source_v1', '1', ?9, ?10, ?11, 1, ?11, ?11)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    chapter_id,
                    file.source_label,
                    file.file_id,
                    file.relative_path,
                    file.file_name,
                    section.key,
                    section.content_hash,
                    chapter_hash,
                    now
                ],
            )?;
        }
    }
    Ok(())
}

pub(super) fn query_provenance_id(
    conn: &rusqlite::Connection,
    project_id: &str,
    file_id: &str,
    section_key: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT id FROM novel_chapter_source_provenance
         WHERE project_id = ?1 AND source_file_id = ?2 AND section_key = ?3",
        params![project_id, file_id, section_key],
        |row| row.get(0),
    )
    .optional()
    .map_err(AppError::from)
}

pub(super) fn query_provenance_hashes(
    conn: &rusqlite::Connection,
    project_id: &str,
    file_id: &str,
    section_key: &str,
) -> AppResult<Option<(String, String)>> {
    conn.query_row(
        "SELECT last_imported_source_hash, last_synced_chapter_hash
         FROM novel_chapter_source_provenance
         WHERE project_id = ?1 AND source_file_id = ?2 AND section_key = ?3",
        params![project_id, file_id, section_key],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(AppError::from)
}

fn ensure_source_sync_allowed(
    conn: &rusqlite::Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<()> {
    if !super::source_sync_allowed(conn, project_id, chapter_id)? {
        return Err(AppError::Conflict(
            "合章已暂停原文件同步，请保留现稿".into(),
        ));
    }
    Ok(())
}

pub(super) fn merged_source_sections(
    conn: &rusqlite::Connection,
    project_id: &str,
    file_id: &str,
    relative_path: &str,
) -> AppResult<std::collections::HashSet<String>> {
    let mut statement = conn.prepare_cached(
        "SELECT p.section_key FROM novel_chapter_source_provenance p
         WHERE p.project_id=?1 AND p.sync_block_reason='chapter_merge'
           AND (p.source_file_id=?2 OR (p.relative_path=?3 AND NOT EXISTS(
               SELECT 1 FROM novel_source_files f
               JOIN novel_source_root_settings r ON r.id=f.root_id AND r.project_id=p.project_id
               WHERE f.id=p.source_file_id AND f.project_id=p.project_id
           )))",
    )?;
    let sections = statement.query_map(params![project_id, file_id, relative_path], |row| {
        row.get(0)
    })?;
    Ok(sections.collect::<Result<_, _>>()?)
}

pub(super) fn load_chapters(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> AppResult<Vec<ChapterRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, content_sha256, updated_at, volume_id,
                CASE WHEN content_sha256 IS NULL THEN content END FROM novel_active_chapters
         WHERE project_id = ?1 ORDER BY sort_order ASC, created_at ASC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(ChapterRow {
            id: row.get(0)?,
            volume_id: row.get(4)?,
            title: row.get(1)?,
            content_hash: chapter_hash(row, 2, 5)?,
            updated_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn chapter_hash(
    row: &rusqlite::Row<'_>,
    hash: usize,
    legacy_content: usize,
) -> rusqlite::Result<String> {
    match row.get::<_, Option<String>>(hash)? {
        Some(hash) => Ok(hash),
        None => Ok(crate::commands::project_workspace::content_sha256(
            &row.get::<_, String>(legacy_content)?,
        )),
    }
}

pub(super) fn load_provenance(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> AppResult<Vec<((String, String), ProvenanceRow)>> {
    let mut stmt = conn.prepare(
        "SELECT id, chapter_id, source_file_id, section_key,
                last_imported_source_hash, last_synced_chapter_hash
         FROM novel_chapter_source_provenance
         WHERE project_id = ?1 AND sync_enabled = 1 AND source_file_id IS NOT NULL",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            ProvenanceRow {
                id: row.get(0)?,
                chapter_id: row.get(1)?,
                base_source_hash: row.get(4)?,
                base_chapter_hash: row.get(5)?,
            },
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (file_id, section_key, provenance) = row?;
        out.push(((file_id, section_key), provenance));
    }
    Ok(out)
}

pub(super) fn load_stale_provenance(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> AppResult<std::collections::HashMap<(String, String), Vec<ProvenanceRow>>> {
    let mut stmt = conn.prepare(
        "SELECT p.id,p.chapter_id,p.relative_path,p.section_key,
                p.last_imported_source_hash,p.last_synced_chapter_hash
         FROM novel_chapter_source_provenance p
         WHERE p.project_id=?1 AND p.sync_enabled=1 AND NOT EXISTS(
             SELECT 1 FROM novel_source_files f
             JOIN novel_source_root_settings r ON r.id=f.root_id AND r.project_id=p.project_id
             WHERE f.id=p.source_file_id AND f.project_id=p.project_id
         )",
    )?;
    let rows = stmt.query_map([project_id], |row| {
        Ok((
            (
                row.get::<_, String>(2)?.to_lowercase(),
                row.get::<_, String>(3)?,
            ),
            ProvenanceRow {
                id: row.get(0)?,
                chapter_id: row.get(1)?,
                base_source_hash: row.get(4)?,
                base_chapter_hash: row.get(5)?,
            },
        ))
    })?;
    let mut result = std::collections::HashMap::<_, Vec<_>>::new();
    for row in rows {
        let (key, provenance) = row?;
        result.entry(key).or_default().push(provenance);
    }
    Ok(result)
}

pub(super) fn ensure_root_exists_for_file(
    conn: &rusqlite::Connection,
    project_id: &str,
    file_id: &str,
) -> AppResult<()> {
    let exists: Option<String> = conn
        .query_row(
            "SELECT root_id FROM novel_source_files WHERE id = ?1 AND project_id = ?2",
            params![file_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match exists {
        Some(root_id) => ensure_root_exists(conn, project_id, &root_id),
        None => Err(AppError::NotFound("来源文件不存在或已被删除".into())),
    }
}

pub(super) fn file_root_label(
    conn: &rusqlite::Connection,
    project_id: &str,
    root_id: &str,
) -> AppResult<String> {
    conn.query_row(
        "SELECT folder_path FROM novel_source_root_settings
         WHERE id = ?1 AND project_id = ?2",
        params![root_id, project_id],
        |row| row.get::<_, String>(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("来源目录不存在".into()))
}
