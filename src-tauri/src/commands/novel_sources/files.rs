//! 文件列表、严格预览与分节持久化。

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::gate::ensure_project_readable;
use super::read::file_from_row;
use super::splitter::{parse_source, SectionDraft};
use super::types::{
    NovelSourceFile, NovelSourceFileList, NovelSourceFilePreview, NovelSourceSection,
    MAX_SOURCE_FILE_BYTES,
};

pub const FILE_SELECT: &str = "
SELECT id, project_id, root_id, relative_path, file_name, ext, size_bytes, modified_ms,
       content_hash, parse_status, section_count, imported_chapter_count, last_scan_id,
       last_seen_at, error_code
FROM novel_source_files
";

#[derive(Debug, Clone)]
pub struct FileRecord {
    pub file: NovelSourceFile,
    pub absolute_path: String,
}

#[derive(Debug, Clone)]
pub struct FileContent {
    pub text: String,
    pub hash: String,
    pub encoding: String,
    pub has_bom: bool,
    pub byte_len: usize,
}

pub fn list_files_impl(
    db: &Db,
    project_id: &str,
    root_id: Option<&str>,
    status: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelSourceFileList> {
    if let Some(status) = status {
        if !matches!(
            status,
            "pending"
                | "parsed"
                | "unsupported"
                | "too_large"
                | "unreadable"
                | "missing"
                | "duplicate"
        ) {
            return Err(AppError::Validation("文件状态筛选值非法".into()));
        }
    }
    let limit = limit.unwrap_or(200).clamp(1, 500) as i64;
    let offset = offset.unwrap_or(0) as i64;
    db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        let where_sql = "
            WHERE project_id = ?1
              AND (?2 IS NULL OR root_id = ?2)
              AND (?3 IS NULL OR parse_status = ?3)
              AND (?4 IS NULL OR relative_path LIKE '%' || ?4 || '%')
        ";
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM novel_source_files {where_sql}"),
            params![project_id, root_id, status, query],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{FILE_SELECT} {where_sql} ORDER BY relative_path COLLATE NOCASE ASC LIMIT ?5 OFFSET ?6"
        ))?;
        let rows = stmt.query_map(
            params![project_id, root_id, status, query, limit, offset],
            file_from_row,
        )?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(NovelSourceFileList {
            items,
            total,
            truncated: offset + limit < total,
        })
    })
}

pub fn read_file_record(
    conn: &Connection,
    project_id: &str,
    file_id: &str,
) -> AppResult<FileRecord> {
    let absolute_path: Option<String> = conn
        .query_row(
            "SELECT absolute_path FROM novel_source_files WHERE id = ?1 AND project_id = ?2",
            params![file_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(absolute_path) = absolute_path else {
        return Err(AppError::NotFound("来源文件不存在或已被删除".into()));
    };
    let file = conn.query_row(
        &format!("{FILE_SELECT} WHERE id = ?1 AND project_id = ?2"),
        params![file_id, project_id],
        file_from_row,
    )?;
    Ok(FileRecord {
        file,
        absolute_path,
    })
}

pub fn read_file_content(
    absolute_path: &str,
    expected_hash: Option<&str>,
) -> AppResult<FileContent> {
    let path = Path::new(absolute_path);
    let metadata = fs::metadata(path)
        .map_err(|_| AppError::Validation("source_file_missing: 源文件不存在或不可访问".into()))?;
    if metadata.len() > MAX_SOURCE_FILE_BYTES {
        return Err(AppError::Validation(format!(
            "source_too_large: 文件超过 {} MiB，Phase 1 不导入",
            MAX_SOURCE_FILE_BYTES / 1024 / 1024
        )));
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(MAX_SOURCE_FILE_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| AppError::Validation("source_file_unreadable: 源文件读取失败".into()))?;
    if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
        return Err(AppError::Validation(
            "source_too_large: 文件超过 5 MiB，Phase 1 不导入".into(),
        ));
    }
    let decoded = super::decode::decode_source(&bytes)?;
    let mut hasher = Sha256::new();
    hasher.update(decoded.text.as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    if let Some(expected) = expected_hash {
        if expected != hash {
            return Err(AppError::Conflict(
                "source_file_stale: 文件内容已变化，请重新扫描后再预览".into(),
            ));
        }
    }
    Ok(FileContent {
        text: decoded.text,
        hash,
        encoding: decoded.encoding.to_string(),
        has_bom: decoded.has_bom,
        byte_len: bytes.len(),
    })
}

pub fn preview_file_impl(
    db: &Db,
    project_id: &str,
    file_id: &str,
) -> AppResult<NovelSourceFilePreview> {
    preview_file(db, project_id, file_id, true)
}

pub(crate) fn preview_file_readonly(
    db: &Db,
    project_id: &str,
    file_id: &str,
) -> AppResult<NovelSourceFilePreview> {
    preview_file(db, project_id, file_id, false)
}

fn preview_file(
    db: &Db,
    project_id: &str,
    file_id: &str,
    cache_sections: bool,
) -> AppResult<NovelSourceFilePreview> {
    let record = db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        read_file_record(conn, project_id, file_id)
    })?;
    if matches!(
        record.file.parse_status.as_str(),
        "missing" | "too_large" | "unreadable" | "unsupported"
    ) {
        return Err(AppError::Validation(format!(
            "source_file_unavailable: 文件状态为 {}，无法预览",
            record.file.parse_status
        )));
    }
    let content = read_file_content(&record.absolute_path, record.file.content_hash.as_deref())?;
    let parsed = parse_source(&content.text)?;

    let active = db.with_read(|conn| {
        conn.query_row(
            "SELECT status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .map(|status| status == "active")
        .ok_or_else(|| AppError::NotFound("工作空间项目不存在".into()))
    })?;
    if cache_sections && active && !parsed.sections.is_empty() {
        persist_sections(db, project_id, file_id, &parsed.sections)?;
    }

    let file = db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        read_file_record(conn, project_id, file_id).map(|record| record.file)
    })?;
    let utf16 = utf16_offsets(&content.text, &parsed.sections);
    let sections = parsed
        .sections
        .iter()
        .zip(utf16)
        .map(|(section, (start_utf16, end_utf16))| NovelSourceSection {
            key: section.key.clone(),
            title: section.title.clone(),
            level: section.level,
            ordinal: section.ordinal,
            start_scalar: section.start_scalar as i64,
            end_scalar: section.end_scalar as i64,
            start_utf16,
            end_utf16,
            start_line: section.start_line,
            end_line: section.end_line,
            char_count: section.char_count as i64,
            content_hash: section.content_hash.clone(),
            excerpt: section.excerpt.clone(),
            confidence: section.confidence,
        })
        .collect::<Vec<_>>();

    let text_preview: String = content.text.chars().take(2_000).collect();
    let truncated = content.text.chars().count() > 2_000;
    Ok(NovelSourceFilePreview {
        file,
        encoding: content.encoding,
        has_bom: content.has_bom,
        char_count: content.text.chars().count() as i64,
        line_count: parsed.line_count,
        split_method: parsed.split_method,
        sections,
        text_preview,
        truncated,
    })
}

pub fn persist_sections(
    db: &Db,
    project_id: &str,
    file_id: &str,
    sections: &[SectionDraft],
) -> AppResult<()> {
    let now = now_iso();
    db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM novel_source_file_sections WHERE file_id = ?1",
            params![file_id],
        )?;
        for section in sections {
            conn.execute(
                "INSERT INTO novel_source_file_sections
                 (id, project_id, file_id, section_key, title, start_scalar, end_scalar,
                  start_line, end_line, content_hash, split_method, confidence, section_index,
                  created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    file_id,
                    section.key,
                    section.title,
                    section.start_scalar as i64,
                    section.end_scalar as i64,
                    section.start_line,
                    section.end_line,
                    section.content_hash,
                    section.split_method,
                    section.confidence,
                    section.ordinal,
                    now
                ],
            )?;
        }
        conn.execute(
            "UPDATE novel_source_files
             SET parse_status = CASE WHEN parse_status = 'duplicate' THEN 'duplicate' ELSE 'parsed' END,
                 section_count = ?2, updated_at = ?3
             WHERE id = ?1",
            params![file_id, sections.len() as i64, now],
        )?;
        Ok(())
    })
}

pub fn utf16_offsets(text: &str, sections: &[SectionDraft]) -> Vec<(i64, i64)> {
    if sections.is_empty() {
        return Vec::new();
    }
    let mut boundaries: HashMap<usize, i64> = HashMap::new();
    let wanted: std::collections::HashSet<usize> = sections
        .iter()
        .flat_map(|section| [section.start_scalar, section.end_scalar])
        .collect();
    let mut scalar = 0usize;
    let mut utf16 = 0i64;
    if wanted.contains(&0) {
        boundaries.insert(0, 0);
    }
    for ch in text.chars() {
        scalar += 1;
        utf16 += ch.len_utf16() as i64;
        if wanted.contains(&scalar) {
            boundaries.insert(scalar, utf16);
        }
    }
    if wanted.contains(&scalar) {
        boundaries.insert(scalar, utf16);
    }
    sections
        .iter()
        .map(|section| {
            (
                boundaries.get(&section.start_scalar).copied().unwrap_or(0),
                boundaries
                    .get(&section.end_scalar)
                    .copied()
                    .unwrap_or(utf16),
            )
        })
        .collect()
}

/// 按标量边界取片段内容；调用方必须已确认文件哈希未变。
pub fn section_content(
    text: &str,
    start_scalar: usize,
    end_scalar: usize,
    expected_hash: &str,
) -> AppResult<String> {
    let byte_at = |scalar: usize| -> usize {
        if scalar == 0 {
            0
        } else {
            text.char_indices()
                .nth(scalar)
                .map(|(byte, _)| byte)
                .unwrap_or(text.len())
        }
    };
    let start_byte = byte_at(start_scalar);
    let end_byte = byte_at(end_scalar);
    if start_byte > end_byte || end_byte > text.len() {
        return Err(AppError::Validation(
            "section_offset_invalid: 偏移越界".into(),
        ));
    }
    let content = text
        .get(start_byte..end_byte)
        .ok_or_else(|| AppError::Validation("section_offset_invalid: 偏移不在字符边界".into()))?
        .to_string();
    if crate::commands::project_workspace::content_sha256(&content) != expected_hash {
        return Err(AppError::Conflict(
            "section_hash_mismatch: 分节内容与预览哈希不一致，请重新预览".into(),
        ));
    }
    Ok(content)
}
