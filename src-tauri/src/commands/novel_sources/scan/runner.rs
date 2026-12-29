use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use rusqlite::params;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::super::scan_lifecycle::ScanAuthorization;
use super::super::types::{MAX_SOURCE_FILES, MAX_SOURCE_FILE_BYTES, MAX_TOTAL_BYTES};
use super::persist::{
    create_source_conflict, flush_rows, load_existing, load_root, mark_root_status, read_and_hash,
    rebind_moved_provenance,
};
use super::walk::walk;
use super::{
    error_code_for_read, is_cancel, Counters, ExistingFile, PendingRow, ScanCancellation,
    WalkedFile, FLUSH_EVERY, MAX_SCAN_DURATION,
};
pub(super) fn scan_inner(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    cancel: &AtomicBool,
    authorize: ScanAuthorization<'_>,
    read_directory: &dyn Fn(&Path) -> std::io::Result<fs::ReadDir>,
) -> AppResult<()> {
    let started = Instant::now();
    let cancellation = ScanCancellation::new(db, project_id, root_id, scan_id, cancel, authorize);
    cancellation.check_now()?;
    let mode: String = db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT mode FROM novel_source_scan_runs WHERE id = ?1 AND project_id = ?2",
            params![scan_id, project_id],
            |row| row.get(0),
        )?)
    })?;
    let root = load_root(db, project_id, root_id)?;
    if !root.enabled {
        return Err(AppError::Validation(
            "source_root_disabled: 来源根已停用".into(),
        ));
    }
    let root_path = PathBuf::from(&root.folder_path);
    if !root_path.is_dir() {
        mark_root_status(db, root_id, "missing", &cancellation)?;
        return Err(AppError::Validation(
            "source_root_missing: 来源目录不存在或不可访问".into(),
        ));
    }

    let existing = load_existing(db, root_id)?;
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut counters = Counters::default();
    let mut walked: Vec<WalkedFile> = Vec::new();

    walk(
        &root_path,
        &root,
        &cancellation,
        started,
        &mut counters,
        &mut walked,
        read_directory,
    )?;
    walked.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    let mut pending_rows: Vec<PendingRow> = Vec::new();
    let mut hash_seen: HashMap<String, String> = HashMap::new();

    for mut file in walked {
        cancellation.checkpoint()?;
        if counters.files_seen as usize >= MAX_SOURCE_FILES || started.elapsed() > MAX_SCAN_DURATION
        {
            counters.budget_exceeded = true;
            break;
        }
        counters.files_seen += 1;
        seen_paths.insert(file.relative_path.to_lowercase());
        let previous = existing.get(&file.relative_path.to_lowercase()).cloned();

        let mut parse_status = "pending".to_string();
        let mut error_code: Option<String> = None;
        let mut content_hash: Option<String> = None;
        let mut candidate_kind: Option<String> = None;
        let candidate_reason: String;

        // Even an incremental scan verifies the same open object. Legacy rows without
        // an identity are re-read on the next default scan, never silently trusted.
        let opened = super::super::guarded_read::open_source(&root_path, &file.relative_path);
        if let Ok(opened) = &opened {
            file.file_identity = Some(opened.identity.clone());
            file.size_bytes = opened.size;
            file.modified_ms = opened.modified_ms;
        }

        let unchanged = previous
            .as_ref()
            .map(|row| {
                row.size_bytes == file.size_bytes as i64
                    && row.modified_ms == file.modified_ms
                    && row.content_hash.is_some()
                    && row.file_identity.is_some()
                    && row.file_identity == file.file_identity
                    && row.candidate_kind.is_some()
            })
            .unwrap_or(false);

        if let Err(error) = &opened {
            parse_status = "unreadable".into();
            error_code = Some(error_code_for_read(error));
            candidate_reason = "文件无法读取，未判断资料类型".into();
            counters.files_failed += 1;
        } else if mode == "incremental" && unchanged {
            counters.files_unchanged += 1;
            let row = previous.as_ref().unwrap();
            content_hash = row.content_hash.clone();
            candidate_kind = row.candidate_kind.clone();
            candidate_reason = row.candidate_reason.clone();
            parse_status = if matches!(row.parse_status.as_str(), "missing" | "duplicate") {
                "pending".into()
            } else {
                row.parse_status.clone()
            };
        } else if file.size_bytes > MAX_SOURCE_FILE_BYTES {
            parse_status = "too_large".into();
            error_code = Some("source_too_large".into());
            candidate_reason = "文件超过 5 MiB，未判断资料类型".into();
            counters.files_failed += 1;
        } else {
            if counters.bytes_read as u64 + file.size_bytes > MAX_TOTAL_BYTES {
                counters.budget_exceeded = true;
                break;
            }
            match read_and_hash(opened.unwrap(), cancel, &mut counters.bytes_read) {
                Ok((hash, _encoding, candidate)) => {
                    content_hash = Some(hash.clone());
                    candidate_kind = Some(candidate.kind.to_string());
                    candidate_reason = candidate.reason;
                    if let Some(previous_hash) =
                        previous.as_ref().and_then(|row| row.content_hash.as_ref())
                    {
                        if previous_hash != &hash {
                            counters.files_changed += 1;
                        } else {
                            counters.files_unchanged += 1;
                        }
                    } else {
                        counters.files_new += 1;
                    }
                }
                Err(error) => {
                    if is_cancel(&error) {
                        return Err(error);
                    }
                    parse_status = "unreadable".into();
                    error_code = Some(error_code_for_read(&error));
                    candidate_reason = "文件无法解码，未判断资料类型".into();
                    counters.files_failed += 1;
                }
            }
        }

        if let Some(hash) = &content_hash {
            if let Some(first_path) = hash_seen.get(hash) {
                parse_status = "duplicate".into();
                error_code = Some(format!("duplicate_of:{first_path}"));
                counters.files_duplicate += 1;
            } else {
                hash_seen.insert(hash.clone(), file.relative_path.clone());
            }
        }

        if counters.bytes_read as u64 > MAX_TOTAL_BYTES {
            counters.budget_exceeded = true;
        }
        pending_rows.push(PendingRow {
            file,
            previous,
            parse_status,
            content_hash,
            error_code,
            candidate_kind,
            candidate_reason,
        });

        if pending_rows.len() >= FLUSH_EVERY {
            flush_rows(
                db,
                project_id,
                root_id,
                scan_id,
                &mut pending_rows,
                &counters,
                &cancellation,
            )?;
            cancellation.check_now()?;
        }
    }

    if !pending_rows.is_empty() {
        flush_rows(
            db,
            project_id,
            root_id,
            scan_id,
            &mut pending_rows,
            &counters,
            &cancellation,
        )?;
    }

    // 未出现的旧文件标 missing；若内容哈希在其他路径出现，则给来源溯源写 moved 冲突。
    let mut missing_rows: Vec<&ExistingFile> = existing
        .values()
        .filter(|row| {
            !counters.budget_exceeded
                && !counters.walk_incomplete
                && !seen_paths.contains(&row.relative_path.to_lowercase())
        })
        .collect();
    missing_rows.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    counters.files_missing = missing_rows.len() as i64;

    let hashes_now: HashMap<String, String> = hash_seen.clone();
    let now = now_iso();
    db.with_transaction(|conn| {
        cancellation.check_in_conn(conn)?;
        for row in &missing_rows {
            if row.parse_status != "missing" {
                conn.execute(
                    "UPDATE novel_source_files
                     SET parse_status = 'missing', error_code = 'source_missing', updated_at = ?2
                     WHERE id = ?1",
                    params![row.id, now],
                )?;
                if let Some(hash) = row.content_hash.as_ref() {
                    if let Some(new_path) = hashes_now.get(hash) {
                        // 同一内容只出现在一个新路径时才自动迁移溯源；多副本无法判断
                        // 哪一个是原作者，降级为 source_moved 冲突等待人工处理。
                        let rebound = rebind_moved_provenance(
                            conn, project_id, root_id, &row.id, new_path, hash, &now,
                        )?;
                        if !rebound {
                            create_source_conflict(
                                conn,
                                project_id,
                                &row.id,
                                "source_moved",
                                None,
                                None,
                                Some(hash),
                                &format!("文件移动到 {new_path}，章节未自动迁移"),
                                scan_id,
                            )?;
                            create_source_conflict(
                                conn,
                                project_id,
                                &row.id,
                                "source_missing",
                                None,
                                None,
                                Some(hash),
                                "源文件缺失，已导入章节保持不变",
                                scan_id,
                            )?;
                        }
                    } else {
                        create_source_conflict(
                            conn,
                            project_id,
                            &row.id,
                            "source_missing",
                            None,
                            None,
                            Some(hash),
                            "源文件缺失，已导入章节保持不变",
                            scan_id,
                        )?;
                    }
                }
            }
        }
        conn.execute(
            "UPDATE novel_source_scan_runs
             SET files_seen = ?2, files_skipped = ?3, files_failed = ?4,
                 files_new = ?5, files_changed = ?6, files_unchanged = ?7,
                 files_missing = ?8, files_duplicate = ?9, bytes_read = ?10,
                 budget_exceeded = ?11
             WHERE id = ?1",
            params![
                scan_id,
                counters.files_seen,
                counters.files_skipped,
                counters.files_failed,
                counters.files_new,
                counters.files_changed,
                counters.files_unchanged,
                counters.files_missing,
                counters.files_duplicate,
                counters.bytes_read,
                if counters.budget_exceeded { 1 } else { 0 }
            ],
        )?;
        conn.execute(
            "UPDATE novel_source_root_settings
             SET status = 'ready', last_scan_at = ?2, last_scan_id = ?3, updated_at = ?2
             WHERE id = ?1",
            params![root_id, now, scan_id],
        )?;
        Ok(())
    })?;
    if counters.walk_incomplete {
        return Err(AppError::Validation(
            "source_walk_incomplete: 部分目录或文件元数据无法读取，已保留未核实索引，请恢复访问后重新扫描".into(),
        ));
    }
    Ok(())
}
