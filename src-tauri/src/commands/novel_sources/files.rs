//! 文件列表、严格预览与分节持久化。

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::classify::{classify_section, classify_text, MaterialCandidate};
use super::gate::{ensure_project_readable, read_source_snapshot};
use super::material_kind::{load_section_manual_kinds_in_conn, persist_sections_in_conn};
use super::read::file_from_row;
use super::splitter::{parse_source, SectionDraft};
use super::types::{
    NovelSourceFile, NovelSourceFileList, NovelSourceFilePreview, NovelSourceSection,
    MAX_SOURCE_FILE_BYTES,
};

pub const FILE_SELECT: &str = "
SELECT id, project_id, root_id, relative_path, file_name, ext, size_bytes, modified_ms,
       content_hash, parse_status, section_count, imported_chapter_count, last_scan_id,
       last_seen_at, error_code, candidate_kind, candidate_reason, manual_kind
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
    list_files_kind_impl(db, project_id, root_id, status, None, query, limit, offset)
}

#[allow(clippy::too_many_arguments)]
pub fn list_files_kind_impl(
    db: &Db,
    project_id: &str,
    root_id: Option<&str>,
    status: Option<&str>,
    kind: Option<&str>,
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
    let kind = match kind.map(str::trim).filter(|value| !value.is_empty()) {
        None => None,
        Some("chapter" | "setting" | "outline" | "other" | "unknown") => kind,
        Some(_) => return Err(AppError::Validation("资料类型筛选值非法".into())),
    };
    let limit = limit.unwrap_or(200).clamp(1, 500) as i64;
    let offset = offset.unwrap_or(0) as i64;
    read_source_snapshot(db, |conn| {
        ensure_project_readable(conn, project_id)?;
        let where_sql = "
            WHERE project_id = ?1
              AND (?2 IS NULL OR root_id = ?2)
              AND (?3 IS NULL OR parse_status = ?3)
              AND (?4 IS NULL OR relative_path LIKE '%' || ?4 || '%')
              AND (?5 IS NULL OR COALESCE(manual_kind, candidate_kind, 'unknown') = ?5)
        ";
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM novel_source_files {where_sql}"),
            params![project_id, root_id, status, query, kind],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{FILE_SELECT} {where_sql} ORDER BY relative_path COLLATE NOCASE ASC, root_id ASC, id ASC LIMIT ?6 OFFSET ?7"
        ))?;
        let rows = stmt.query_map(
            params![project_id, root_id, status, query, kind, limit, offset],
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
    let record = read_source_snapshot(db, |conn| {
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
    let file_candidate = classify_text(&content.text);
    let section_candidates = parsed
        .sections
        .iter()
        .map(|section| classify_section(&section.title, &section.content))
        .collect::<Vec<_>>();
    // 完成预览时重新核对扫描身份；缓存写与最终返回元数据在同一快照中确定。
    let finish = |conn: &Connection| finalize_preview_in_conn(
        conn, project_id, &record, &file_candidate, &parsed.sections, &section_candidates, cache_sections,
    );
    let (mut file, manual_sections) = if cache_sections {
        db.with_transaction(finish)?
    } else {
        read_source_snapshot(db, finish)?
    };
    file.section_count = parsed.sections.len() as i64;
    let file_manual = file.manual_kind.clone();

    let utf16 = utf16_offsets(&content.text, &parsed.sections);
    let sections = parsed
        .sections
        .iter()
        .zip(utf16)
        .enumerate()
        .map(|(index, (section, (start_utf16, end_utf16)))| {
            let candidate = section_candidates.get(index);
            let candidate_kind = candidate
                .map(|value| value.kind)
                .unwrap_or(super::classify::MATERIAL_KIND_UNKNOWN)
                .to_string();
            let candidate_reason = candidate
                .map(|value| value.reason.clone())
                .unwrap_or_else(|| "内容过短，暂不判断资料类型".into());
            let manual_kind = manual_sections.get(&section.key).cloned();
            let material_kind = manual_kind
                .clone()
                .or_else(|| file_manual.clone())
                .unwrap_or_else(|| candidate_kind.clone());
            let material_source = if manual_kind.is_some() || file_manual.is_some() {
                "manual"
            } else if candidate_kind != "unknown" {
                "auto"
            } else {
                "unknown"
            };
            NovelSourceSection {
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
                material_kind,
                material_source: material_source.into(),
                candidate_kind,
                candidate_reason,
                manual_kind,
            }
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


/// 来源扫描、归档或手动改判可能发生在磁盘解析期间。只绑定确认过的记录，不把旧分节写入新扫描。
pub(super) fn finalize_preview_in_conn(
    conn: &Connection,
    project_id: &str,
    original: &FileRecord,
    file_candidate: &MaterialCandidate,
    sections: &[SectionDraft],
    section_candidates: &[MaterialCandidate],
    cache_sections: bool,
) -> AppResult<(NovelSourceFile, HashMap<String, String>)> {
    ensure_project_readable(conn, project_id)?;
    let file_id = &original.file.id;
    let current = read_file_record(conn, project_id, file_id)?;
    if current.absolute_path != original.absolute_path
        || current.file.root_id != original.file.root_id
        || current.file.relative_path != original.file.relative_path
        || current.file.content_hash != original.file.content_hash
        || current.file.last_scan_id != original.file.last_scan_id
        || current.file.size_bytes != original.file.size_bytes
        || current.file.modified_ms != original.file.modified_ms
        || !matches!(current.file.parse_status.as_str(), "pending" | "parsed" | "duplicate")
    {
        return Err(AppError::Conflict("source_file_stale: 预览期间来源扫描已变化，请重新预览".into()));
    }
    let active: bool = conn.query_row(
        "SELECT status='active' FROM workspace_projects WHERE id=?1", [project_id], |row| row.get(0),
    )?;
    let can_write = cache_sections && active;
    let mut file = current.file;
    if can_write {
        if conn.is_autocommit() {
            return Err(AppError::Validation("来源预览缓存必须在事务中保存".into()));
        }
        if file.candidate_kind != file_candidate.kind || file.candidate_reason != file_candidate.reason {
            conn.execute(
                "UPDATE novel_source_files SET candidate_kind=?3,candidate_reason=?4,updated_at=?5
                 WHERE id=?1 AND project_id=?2",
                params![file_id, project_id, file_candidate.kind, file_candidate.reason, now_iso()],
            )?;
        }
        if !sections.is_empty() {
            persist_sections_in_conn(conn, project_id, file_id, sections, section_candidates)?;
        }
        file = read_file_record(conn, project_id, file_id)?.file;
    } else {
        // 归档与显式只读预览只投影分类，不写数据库或修改用户手动类型。
        file.candidate_kind = file_candidate.kind.to_string();
        file.candidate_reason = file_candidate.reason.clone();
        file.material_kind = file.manual_kind.clone().unwrap_or_else(|| file_candidate.kind.to_string());
        file.material_source = if file.manual_kind.is_some() {
            "manual"
        } else if file_candidate.kind != "unknown" {
            "auto"
        } else {
            "unknown"
        }.into();
    }
    let manual_sections = load_section_manual_kinds_in_conn(conn, project_id, file_id)?;
    Ok((file, manual_sections))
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
