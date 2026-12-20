//! 来源资料类型的手动改判、分节分类持久化与默认正文分节推导。
//! 自动候选规则在 classify.rs；本模块负责落库、保留用户改判与读取默认值。

use std::collections::HashMap;

use rusqlite::{params, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::classify::{classify_section, MaterialCandidate, MATERIAL_KIND_UNKNOWN};
use super::files::{read_file_content, read_file_record};
use super::gate::{ensure_project_readable, ensure_project_writable};
use super::splitter::{parse_source, SectionDraft};
use super::types::{
    NovelSourceDefaultSections, NovelSourceFile, NovelSourceSectionKindResult, MAX_IMPORT_FILES,
};

pub(super) fn load_section_manual_kinds(
    db: &Db,
    project_id: &str,
    file_id: &str,
) -> AppResult<HashMap<String, String>> {
    db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        let mut stmt = conn.prepare(
            "SELECT section_key, manual_kind FROM novel_source_file_sections
             WHERE file_id = ?1 AND manual_kind IS NOT NULL",
        )?;
        let rows = stmt.query_map(params![file_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = HashMap::new();
        for row in rows {
            let (key, kind) = row?;
            out.insert(key, kind);
        }
        Ok(out)
    })
}

pub(super) fn persist_sections(
    db: &Db,
    project_id: &str,
    file_id: &str,
    sections: &[SectionDraft],
    candidates: &[MaterialCandidate],
) -> AppResult<()> {
    let now = now_iso();
    db.with_transaction(|conn| {
        // 重新预览会重建分节行；先保留用户手动改判的类型（按 section_key 对齐）。
        let mut manual: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = conn.prepare(
                "SELECT section_key, manual_kind FROM novel_source_file_sections
                 WHERE file_id = ?1 AND manual_kind IS NOT NULL",
            )?;
            let rows = stmt.query_map(params![file_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (key, kind) = row?;
                manual.insert(key, kind);
            }
        }
        conn.execute(
            "DELETE FROM novel_source_file_sections WHERE file_id = ?1",
            params![file_id],
        )?;
        for (index, section) in sections.iter().enumerate() {
            let fallback;
            let candidate = match candidates.get(index) {
                Some(value) => value,
                None => {
                    fallback = MaterialCandidate {
                        kind: MATERIAL_KIND_UNKNOWN,
                        reason: "内容过短，暂不判断资料类型".into(),
                    };
                    &fallback
                }
            };
            conn.execute(
                "INSERT INTO novel_source_file_sections
                 (id, project_id, file_id, section_key, title, start_scalar, end_scalar,
                  start_line, end_line, content_hash, split_method, confidence, section_index,
                  created_at, updated_at, candidate_kind, candidate_reason, manual_kind)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14,
                         ?15, ?16, ?17)",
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
                    now,
                    candidate.kind,
                    candidate.reason,
                    manual.get(&section.key)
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

fn normalize_manual_kind(kind: Option<&str>) -> AppResult<Option<&'static str>> {
    match kind.map(str::trim) {
        None | Some("") => Ok(None),
        Some("chapter") => Ok(Some("chapter")),
        Some("setting") => Ok(Some("setting")),
        Some("outline") => Ok(Some("outline")),
        Some("other") => Ok(Some("other")),
        Some(_) => Err(AppError::Validation("资料类型取值非法".into())),
    }
}

/// 手动改判文件资料类型；kind 为 None/空串时恢复自动候选。
pub fn set_file_kind_impl(
    db: &Db,
    project_id: &str,
    file_id: &str,
    kind: Option<&str>,
) -> AppResult<NovelSourceFile> {
    let normalized = normalize_manual_kind(kind)?;
    db.with_transaction(|conn| {
        ensure_project_writable(conn, project_id)?;
        let updated = conn.execute(
            "UPDATE novel_source_files
             SET manual_kind = ?3, updated_at = ?4
             WHERE id = ?1 AND project_id = ?2",
            params![file_id, project_id, normalized, now_iso()],
        )?;
        if updated == 0 {
            return Err(AppError::NotFound("来源文件不存在或已被删除".into()));
        }
        read_file_record(conn, project_id, file_id).map(|record| record.file)
    })
}

/// 手动改判单个分节的资料类型；kind 为 None/空串时恢复跟随文件/自动候选。
pub fn set_section_kind_impl(
    db: &Db,
    project_id: &str,
    file_id: &str,
    section_key: &str,
    kind: Option<&str>,
) -> AppResult<NovelSourceSectionKindResult> {
    let normalized = normalize_manual_kind(kind)?;
    db.with_transaction(|conn| {
        ensure_project_writable(conn, project_id)?;
        let file_manual: Option<String> = conn
            .query_row(
                "SELECT manual_kind FROM novel_source_files WHERE id = ?1 AND project_id = ?2",
                params![file_id, project_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("来源文件不存在或已被删除".into()))?;
        let candidate_kind: Option<String> = conn
            .query_row(
                "SELECT candidate_kind FROM novel_source_file_sections
                 WHERE file_id = ?1 AND section_key = ?2",
                params![file_id, section_key],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("来源分节不存在，请重新预览".into()))?;
        conn.execute(
            "UPDATE novel_source_file_sections
             SET manual_kind = ?3, updated_at = ?4
             WHERE file_id = ?1 AND section_key = ?2",
            params![file_id, section_key, normalized, now_iso()],
        )?;
        let candidate_kind = candidate_kind.unwrap_or_else(|| "unknown".into());
        let material_kind = normalized
            .map(str::to_string)
            .or_else(|| file_manual.clone())
            .unwrap_or_else(|| candidate_kind.clone());
        let material_source = if normalized.is_some() || file_manual.is_some() {
            "manual"
        } else if candidate_kind != "unknown" {
            "auto"
        } else {
            "unknown"
        };
        Ok(NovelSourceSectionKindResult {
            file_id: file_id.to_string(),
            section_key: section_key.to_string(),
            manual_kind: normalized.map(str::to_string),
            material_kind,
            material_source: material_source.into(),
        })
    })
}

/// 为尚未预览/未改判的已选文件推导默认正文候选分节键（只读，不写缓存）。
pub fn default_chapter_sections_impl(
    db: &Db,
    project_id: &str,
    file_ids: &[String],
) -> AppResult<Vec<NovelSourceDefaultSections>> {
    if file_ids.len() > MAX_IMPORT_FILES {
        return Err(AppError::Validation(format!(
            "一次最多解析 {MAX_IMPORT_FILES} 个文件的默认分节"
        )));
    }
    let records = db.with_read(|conn| {
        ensure_project_readable(conn, project_id)?;
        let mut out = Vec::with_capacity(file_ids.len());
        for file_id in file_ids {
            out.push(read_file_record(conn, project_id, file_id)?);
        }
        Ok(out)
    })?;
    let mut results = Vec::with_capacity(records.len());
    for record in records {
        let file = &record.file;
        if matches!(
            file.parse_status.as_str(),
            "missing" | "too_large" | "unreadable" | "unsupported"
        ) {
            return Err(AppError::Validation(format!(
                "source_file_unavailable: {} 的状态为 {}，请重新扫描或换一个文件",
                file.relative_path, file.parse_status
            )));
        }
        let content = read_file_content(&record.absolute_path, file.content_hash.as_deref())?;
        let parsed = parse_source(&content.text)?;
        let manual_sections = load_section_manual_kinds(db, project_id, &file.id)?;
        let mut keys = Vec::new();
        for section in &parsed.sections {
            let candidate = classify_section(&section.title, &section.content);
            let manual = manual_sections.get(&section.key).cloned();
            let effective = manual
                .or_else(|| file.manual_kind.clone())
                .unwrap_or_else(|| candidate.kind.to_string());
            if effective == "chapter" {
                keys.push(section.key.clone());
            }
        }
        results.push(NovelSourceDefaultSections {
            file_id: file.id.clone(),
            keys,
            total: parsed.sections.len() as i64,
        });
    }
    Ok(results)
}