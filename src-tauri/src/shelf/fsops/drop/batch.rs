//! 批量移动、复制与报告。

use super::*;

pub(crate) fn move_one(
    db: &Db,
    root: &Path,
    item: &ShelfItem,
    target_dir: &Path,
    strategy: ConflictStrategy,
    seen_sources: &mut HashSet<String>,
) -> ShelfOpEntry {
    let mut entry = ShelfOpEntry {
        id: item.id.clone(),
        display_name: item.display_name.clone(),
        source: None,
        target: None,
        status: "failed".into(),
        reason: None,
        recovery: None,
        residual_source: None,
    };
    if item.storage_mode == MODE_MANAGED {
        entry.reason = Some("托管副本不支持移动，请使用「导出副本到…」".into());
        return entry;
    }
    let src = match op_source(root, item) {
        Ok(p) => p,
        Err(e) => {
            entry.reason = Some(e.to_string());
            return entry;
        }
    };
    entry.source = Some(src.to_string_lossy().into_owned());
    if overlaps_shelf_root(&src, root) {
        entry.reason = Some(
            "不能移动 Task Dock 暂存架数据目录或其上级/内部目录，否则会破坏托管文件引用".into(),
        );
        return entry;
    }
    if !seen_sources.insert(src.to_string_lossy().to_lowercase()) {
        entry.status = "skipped".into();
        entry.reason = Some("同批次存在指向同一文件的重复记录，已跳过".into());
        return entry;
    }
    let name = match source_name(&src) {
        Ok(n) => n,
        Err(e) => {
            entry.reason = Some(e.to_string());
            return entry;
        }
    };
    let outcome = move_path_core(
        db,
        &item.id,
        &src,
        &name,
        target_dir,
        strategy,
        &|old, new| rewrite_after_move(db, old, new),
    );
    entry.status = outcome.status.into();
    entry.target = outcome.target.map(|p| p.to_string_lossy().into_owned());
    entry.reason = outcome.reason;
    entry.recovery = outcome.recovery;
    entry.residual_source = outcome
        .residual_source
        .map(|p| p.to_string_lossy().into_owned());
    entry
}

// ── 批量入口 ────────────────────────────────────────────────

pub(crate) fn finish_report(
    db: &Db,
    root: &Path,
    dir: &Path,
    mut entries: Vec<ShelfOpEntry>,
    remove_after: bool,
) -> AppResult<ShelfOpReport> {
    let success_ids: Vec<String> = entries
        .iter()
        .filter(|e| e.status == "ok")
        .map(|e| e.id.clone())
        .collect();
    let mut removed = 0i64;
    let mut remove_failed_files = 0i64;
    let mut record_cleanup_failed = 0i64;
    let mut record_cleanup_error = None;
    if remove_after && !success_ids.is_empty() {
        let result = {
            #[cfg(test)]
            {
                if test_support::take("record_delete_fail") {
                    Err(AppError::Conflict("注入故障：移除暂存记录失败".into()))
                } else {
                    delete_items(db, root, &success_ids, true)
                }
            }
            #[cfg(not(test))]
            {
                delete_items(db, root, &success_ids, true)
            }
        };
        match result {
            Ok(report) => {
                removed = report.deleted;
                remove_failed_files = report.failed_files;
            }
            Err(e) => {
                // 文件操作已成功，不能因为记录清理失败把整批报告为失败。
                record_cleanup_failed = success_ids.len() as i64;
                record_cleanup_error = Some(e.to_string());
                for entry in entries.iter_mut().filter(|e| e.status == "ok") {
                    entry.reason = Some(format!(
                        "文件操作成功，但移除暂存记录失败，可稍后重试移除以完成清理: {e}"
                    ));
                }
            }
        }
    }
    let success = entries.iter().filter(|e| e.status == "ok").count() as i64;
    let skipped = entries.iter().filter(|e| e.status == "skipped").count() as i64;
    let failed = entries.iter().filter(|e| e.status == "failed").count() as i64;
    let partial = entries.iter().filter(|e| e.status == "partial").count() as i64;
    if success > 0 {
        // 最近目录只在真实成功使用后记录；失败/取消/部分完成不改动排序。
        if let Err(e) = touch_recent_dir(db, &dir.to_string_lossy()) {
            tracing::warn!("记录最近使用目录失败（不影响操作结果）: {e}");
        }
    }
    Ok(ShelfOpReport {
        success,
        skipped,
        failed,
        partial,
        removed,
        remove_failed_files,
        record_cleanup_failed,
        record_cleanup_error,
        entries,
    })
}

pub fn move_items(
    db: &Db,
    root: &Path,
    ids: &[String],
    target_dir_raw: &str,
    strategy: ConflictStrategy,
    remove_after: bool,
) -> AppResult<ShelfOpReport> {
    let ids = dedup_ids(ids)?;
    let _claim = claim_ids(&ids)?;
    let dir = normalize_target_dir(target_dir_raw, root)?;
    let items = load_items(db, &ids)?;

    // 先按物理路径排序（父目录优先），再识别父子关系，避免子项被重复移动。
    let mut order: Vec<(String, Option<PathBuf>)> = ids
        .iter()
        .map(|id| {
            let src = items.get(id).and_then(|it| op_source(root, it).ok());
            (id.clone(), src)
        })
        .collect();
    let claim_targets: Vec<PathBuf> = order.iter().filter_map(|(_, src)| src.clone()).collect();
    // 移动会改变源（独占）；目标目录只要求保持原位（同目录并发复制安全）。
    let _path_claim = claim_batch(&claim_targets, ClaimMode::Exclusive, &dir)?;
    order.sort_by_key(|(_, src)| src.as_ref().map(|p| path_depth(p)).unwrap_or(usize::MAX));

    let mut completed: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let mut by_id: HashMap<String, ShelfOpEntry> = HashMap::new();
    let mut seen_sources = HashSet::new();
    for (id, planned_src) in order {
        // 每条重新读库：前一刀可能已把同一路径的其他记录改写为目标路径。
        let item = get_item(db, &id).ok();
        let Some(item) = item else {
            by_id.insert(
                id.clone(),
                ShelfOpEntry {
                    id,
                    display_name: String::new(),
                    source: None,
                    target: None,
                    status: "failed".into(),
                    reason: Some("条目不存在或已被删除".into()),
                    recovery: None,
                    residual_source: None,
                },
            );
            continue;
        };
        let current_src = op_source(root, &item).ok();
        let relevant = planned_src.as_deref().or(current_src.as_deref());
        let under_completed = relevant
            .map(|p| {
                completed.iter().any(|(old, target)| {
                    is_strict_descendant(p, old)
                        || target
                            .as_deref()
                            .map(|t| is_strict_descendant(p, t))
                            .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if under_completed {
            by_id.insert(
                id.clone(),
                ShelfOpEntry {
                    id: id.clone(),
                    display_name: item.display_name.clone(),
                    source: current_src.map(|p| p.to_string_lossy().into_owned()),
                    target: None,
                    status: "skipped".into(),
                    reason: Some(
                        "父目录已在本批次中移动，子项随父目录处理（保留原暂存记录）".into(),
                    ),
                    recovery: None,
                    residual_source: None,
                },
            );
            continue;
        }
        let entry = move_one(db, root, &item, &dir, strategy, &mut seen_sources);
        if entry.status == "ok" || entry.status == "partial" {
            let moved_from = planned_src.clone().or_else(|| current_src.clone());
            if let Some(old) = moved_from {
                let new = entry.target.as_ref().map(PathBuf::from);
                completed.push((old, new));
            }
        }
        by_id.insert(id, entry);
    }
    let entries: Vec<ShelfOpEntry> = ids
        .iter()
        .map(|id| {
            by_id.remove(id).unwrap_or(ShelfOpEntry {
                id: id.clone(),
                display_name: String::new(),
                source: None,
                target: None,
                status: "failed".into(),
                reason: Some("条目不存在或已被删除".into()),
                recovery: None,
                residual_source: None,
            })
        })
        .collect();
    finish_report(db, root, &dir, entries, remove_after)
}

pub fn copy_items(
    db: &Db,
    root: &Path,
    ids: &[String],
    target_dir_raw: &str,
    strategy: ConflictStrategy,
    remove_after: bool,
) -> AppResult<ShelfOpReport> {
    let ids = dedup_ids(ids)?;
    let _claim = claim_ids(&ids)?;
    let dir = normalize_target_dir(target_dir_raw, root)?;
    let items = load_items(db, &ids)?;

    let mut order: Vec<(String, Option<PathBuf>)> = ids
        .iter()
        .map(|id| {
            let src = items.get(id).and_then(|it| op_source(root, it).ok());
            (id.clone(), src)
        })
        .collect();
    let claim_targets: Vec<PathBuf> = order.iter().filter_map(|(_, src)| src.clone()).collect();
    // 复制只读取源（共享，可与其他复制并行）；目标目录同样只要求保持原位。
    let _path_claim = claim_batch(&claim_targets, ClaimMode::Shared, &dir)?;
    order.sort_by_key(|(_, src)| src.as_ref().map(|p| path_depth(p)).unwrap_or(usize::MAX));

    let mut completed: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let mut by_id: HashMap<String, ShelfOpEntry> = HashMap::new();
    let mut seen_sources = HashSet::new();
    for (id, planned_src) in order {
        let Some(item) = get_item(db, &id).ok() else {
            by_id.insert(
                id.clone(),
                ShelfOpEntry {
                    id,
                    display_name: String::new(),
                    source: None,
                    target: None,
                    status: "failed".into(),
                    reason: Some("条目不存在或已被删除".into()),
                    recovery: None,
                    residual_source: None,
                },
            );
            continue;
        };
        let current_src = op_source(root, &item).ok();
        let relevant = planned_src.as_deref().or(current_src.as_deref());
        let under_completed = relevant
            .map(|p| {
                completed.iter().any(|(old, target)| {
                    is_strict_descendant(p, old)
                        || target
                            .as_deref()
                            .map(|t| is_strict_descendant(p, t))
                            .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if under_completed {
            by_id.insert(
                id.clone(),
                ShelfOpEntry {
                    id: id.clone(),
                    display_name: item.display_name.clone(),
                    source: current_src.map(|p| p.to_string_lossy().into_owned()),
                    target: None,
                    status: "skipped".into(),
                    reason: Some(
                        "父目录已在本批次中复制，子项随父目录处理（保留原暂存记录）".into(),
                    ),
                    recovery: None,
                    residual_source: None,
                },
            );
            continue;
        }
        let entry = copy_one(db, root, &item, &dir, strategy, &mut seen_sources);
        if entry.status == "ok" {
            if let Some(old) = planned_src.clone().or_else(|| current_src.clone()) {
                let new = entry.target.as_ref().map(PathBuf::from);
                completed.push((old, new));
            }
        }
        by_id.insert(id, entry);
    }
    let entries: Vec<ShelfOpEntry> = ids
        .iter()
        .map(|id| {
            by_id.remove(id).unwrap_or(ShelfOpEntry {
                id: id.clone(),
                display_name: String::new(),
                source: None,
                target: None,
                status: "failed".into(),
                reason: Some("条目不存在或已被删除".into()),
                recovery: None,
                residual_source: None,
            })
        })
        .collect();
    finish_report(db, root, &dir, entries, remove_after)
}
