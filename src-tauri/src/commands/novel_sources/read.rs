//! 数据库行 → DTO 映射（列表/扫描/文件/冲突共用）。

use rusqlite::Row;

use super::types::{NovelImportConflict, NovelSourceFile, NovelSourceRoot, NovelSourceScanRun};

pub fn root_from_row(row: &Row<'_>) -> rusqlite::Result<NovelSourceRoot> {
    Ok(NovelSourceRoot {
        id: row.get(0)?,
        project_id: row.get(1)?,
        folder_path: row.get(2)?,
        source_kind: row.get(3)?,
        role: row.get(4)?,
        enabled: row.get::<_, i64>(5)? != 0,
        recursive: row.get::<_, i64>(6)? != 0,
        max_depth: row.get(7)?,
        include_hidden: row.get::<_, i64>(8)? != 0,
        include_extensions: serde_json::from_str(&row.get::<_, String>(9)?).unwrap_or_default(),
        exclude_patterns: serde_json::from_str(&row.get::<_, String>(10)?).unwrap_or_default(),
        status: row.get(11)?,
        last_scan_at: row.get(12)?,
        last_scan_id: row.get(13)?,
        file_count: row.get(14)?,
        ready_count: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

pub fn scan_from_row(row: &Row<'_>) -> rusqlite::Result<NovelSourceScanRun> {
    Ok(NovelSourceScanRun {
        id: row.get(0)?,
        project_id: row.get(1)?,
        root_id: row.get(2)?,
        mode: row.get(3)?,
        status: row.get(4)?,
        started_at: row.get(5)?,
        finished_at: row.get(6)?,
        files_seen: row.get(7)?,
        files_parsed: row.get(8)?,
        files_skipped: row.get(9)?,
        files_failed: row.get(10)?,
        files_new: row.get(11)?,
        files_changed: row.get(12)?,
        files_unchanged: row.get(13)?,
        files_missing: row.get(14)?,
        files_duplicate: row.get(15)?,
        bytes_read: row.get(16)?,
        budget_exceeded: row.get::<_, i64>(17)? != 0,
        error_code: row.get(18)?,
        error_message: row.get(19)?,
    })
}

pub fn file_from_row(row: &Row<'_>) -> rusqlite::Result<NovelSourceFile> {
    let candidate_kind: Option<String> = row.get(15)?;
    let manual_kind: Option<String> = row.get(17)?;
    let material_kind = manual_kind
        .clone()
        .or_else(|| candidate_kind.clone())
        .unwrap_or_else(|| "unknown".into());
    let material_source = if manual_kind.is_some() {
        "manual"
    } else if candidate_kind
        .as_deref()
        .is_some_and(|kind| kind != "unknown")
    {
        "auto"
    } else {
        "unknown"
    };
    Ok(NovelSourceFile {
        id: row.get(0)?,
        project_id: row.get(1)?,
        root_id: row.get(2)?,
        relative_path: row.get(3)?,
        file_name: row.get(4)?,
        ext: row.get(5)?,
        size_bytes: row.get(6)?,
        modified_ms: row.get(7)?,
        content_hash: row.get(8)?,
        parse_status: row.get(9)?,
        section_count: row.get(10)?,
        imported_chapter_count: row.get(11)?,
        last_scan_id: row.get(12)?,
        last_seen_at: row.get(13)?,
        error_code: row.get(14)?,
        material_kind: material_kind.into(),
        material_source: material_source.into(),
        candidate_kind: candidate_kind.unwrap_or_else(|| "unknown".into()),
        candidate_reason: row.get(16)?,
        manual_kind,
    })
}

pub fn conflict_from_row(row: &Row<'_>) -> rusqlite::Result<NovelImportConflict> {
    Ok(NovelImportConflict {
        id: row.get(0)?,
        project_id: row.get(1)?,
        chapter_id: row.get(2)?,
        chapter_title: row.get(3)?,
        provenance_id: row.get(4)?,
        relative_path: row.get(5)?,
        section_key: row.get(6)?,
        kind: row.get(7)?,
        status: row.get(8)?,
        resolution: row.get(9)?,
        source_hash: row.get(10)?,
        local_hash: row.get(11)?,
        base_source_hash: row.get(12)?,
        base_local_hash: row.get(13)?,
        detail: row.get(14)?,
        detected_at: row.get(15)?,
        resolved_at: row.get(16)?,
    })
}
