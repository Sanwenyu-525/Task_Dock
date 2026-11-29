//! 剪贴板持久化：cleanup 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn now_cutoff(days: u32) -> String {
    (Utc::now() - Duration::days(days.max(1) as i64)).to_rfc3339()
}

pub fn cleanup(db: &Db, root: &Path, settings: &Settings) -> AppResult<CleanupReport> {
    let mut report = CleanupReport {
        items_deleted: 0,
        groups_closed: 0,
        bytes_freed: 0,
        orphan_files_removed: 0,
    };
    // 1) 关闭过期的自动收集会话（最后一条内容早于分组窗口，任意内容类型）
    let closed = db.with_conn(|conn| {
        let cutoff = (Utc::now()
            - Duration::seconds(settings.clipboard_group_window_secs.max(1) as i64))
        .to_rfc3339();
        let n = conn.execute(
            "UPDATE clipboard_groups SET status = 'closed', closed_at = ?1, updated_at = ?1
             WHERE status = 'collecting' AND COALESCE(
               (SELECT MAX(i.created_at) FROM clipboard_group_items gi
                JOIN clipboard_items i ON i.id = gi.item_id
                WHERE gi.group_id = clipboard_groups.id), updated_at) < ?2",
            params![crate::agents::now_iso(), cutoff],
        )?;
        Ok(n as i64)
    })?;
    report.groups_closed = closed;
    // 过期候选不会在下次采集时续用；这里顺手清理，避免长期占用设置表。
    db.with_conn(|conn| {
        let cutoff = (Utc::now()
            - Duration::seconds(settings.clipboard_group_window_secs.max(1) as i64))
        .to_rfc3339();
        if let Some(cand) = read_candidate(conn)? {
            let expired = parse_iso(&cand.at)
                .map(|at| at.to_rfc3339() < cutoff)
                .unwrap_or(true);
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM clipboard_items WHERE id = ?1)",
                params![cand.item_id],
                |r| Ok(r.get::<_, i64>(0)? != 0),
            )?;
            if expired || !exists || cand.boot != boot_id() {
                clear_candidate(conn)?;
            }
        }
        Ok(())
    })?;

    // 2) 保留期 + 条数上限 + 资产容量（收藏/置顶不参与）
    let (ids, freed, asset_paths, deleted_ids) = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT i.id, i.last_seen_at, i.kind, i.byte_size,
                COALESCE((SELECT SUM(a.byte_size) FROM clipboard_assets a WHERE a.item_id = i.id), 0) AS asset_bytes
             FROM clipboard_items i WHERE i.favorite = 0 AND i.pinned = 0
             ORDER BY i.last_seen_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?;
        let mut rows_v = Vec::new();
        for r in rows {
            rows_v.push(r?);
        }
        let mut to_delete: HashSet<String> = HashSet::new();
        let mut freed = 0i64;
        let cutoff = now_cutoff(settings.clipboard_retention_days);
        for (id, last, _kind, _size, _asset) in &rows_v {
            if *last < cutoff {
                to_delete.insert(id.clone());
            }
        }
        // 条数上限：仅统计未被保留期命中的条目，删除最旧的超额部分
        let mut alive: Vec<&(String, String, String, i64, i64)> =
            rows_v.iter().filter(|r| !to_delete.contains(&r.0)).collect();
        let max = settings.clipboard_max_items.max(20) as usize;
        if alive.len() > max {
            for r in alive.drain(..alive.len() - max) {
                to_delete.insert(r.0.clone());
            }
        }
        // 存储上限：按最旧优先释放资产
        let total_assets: i64 = conn.query_row(
            "SELECT COALESCE(SUM(byte_size), 0) FROM clipboard_assets",
            [],
            |r| r.get(0),
        )?;
        let cap = settings.clipboard_max_storage_mb as i64 * 1024 * 1024;
        if total_assets > cap {
            let mut remaining = total_assets;
            let mut candidates: Vec<&(String, String, String, i64, i64)> = rows_v
                .iter()
                .filter(|r| !to_delete.contains(&r.0) && r.4 > 0)
                .collect();
            candidates.sort_by(|a, b| a.1.cmp(&b.1));
            for r in candidates {
                if remaining <= cap {
                    break;
                }
                remaining -= r.4;
                to_delete.insert(r.0.clone());
            }
        }
        for (id, _last, kind, size, asset) in &rows_v {
            if to_delete.contains(id) {
                freed += if kind == KIND_FILES { 0 } else { size + asset };
            }
        }
        let ids: Vec<String> = to_delete.into_iter().collect();
        let (deleted, paths) = delete_items_conn(conn, &ids)?;
        Ok((deleted, freed, paths, ids))
    })?;
    report.items_deleted = ids;
    report.bytes_freed = freed + remove_files_unreferenced(db, root, asset_paths);
    // 保留期/条数/容量淘汰的条目：先按 id 立即删掉派生预览缓存，再做孤儿扫描兜底。
    let (preview_removed, preview_failed) = remove_preview_caches(root, &deleted_ids);
    report.orphan_files_removed += preview_removed;
    if preview_failed > 0 {
        tracing::warn!(
            "清理时有 {} 个预览缓存删除失败，孤儿扫描将重试",
            preview_failed
        );
    }

    // 3) 孤儿文件（应用崩溃/手工改库留下的无引用资产）
    report.orphan_files_removed += cleanup_orphan_files(db, root)?;
    Ok(report)
}

#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct FilePurge {
    pub(crate) removed: i64,
    pub(crate) freed_bytes: i64,
    pub(crate) failed: i64,
}

/// 删除剪贴板根目录下所有「数据库已不再引用」的内部缓存文件。
///
/// 删除失败必须计数：数据库已经清空时，文件残留不能谎报为清理成功；
/// 下次清理会再尝试。只处理 `images/`、`thumbs/` 下的普通文件，
/// 绝不触碰外部路径指向的原始文件。
pub(crate) fn purge_orphan_files(db: &Db, root: &Path) -> AppResult<FilePurge> {
    let referenced: HashSet<String> = db.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT path FROM clipboard_assets")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut set = HashSet::new();
        for r in rows {
            set.insert(r?);
        }
        Ok(set)
    })?;
    // 640 预览缓存不登记在 clipboard_assets，但「条目仍存在」时它是有效派生数据，
    // 孤儿扫描不能把它当无引用文件删掉（否则每次 5 分钟清理都会清空预览缓存）。
    let live_items: HashSet<String> = db.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT id FROM clipboard_items")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut set = HashSet::new();
        for r in rows {
            set.insert(r?);
        }
        Ok(set)
    })?;
    let mut report = FilePurge::default();
    for sub in ["images", "thumbs"] {
        let dir = root.join(sub);
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            // 目录不存在（从未写入过该类资产）是正常情况，不计失败。
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            // 权限不足、路径被非目录占用等真实 IO 故障：不能假装已清理干净。
            // 计入失败数让调用方如实报告，并保留文件供下次清理重试。
            Err(e) => {
                report.failed += 1;
                tracing::warn!("剪贴板缓存目录读取失败（{}）：{}", sub, e.kind());
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                // 枚举过程中目录项消失属正常竞态；其它读取错误必须计入失败。
                Err(e) => {
                    report.failed += 1;
                    tracing::warn!("剪贴板缓存目录项读取失败（{}）：{}", sub, e.kind());
                    continue;
                }
            };
            let path = entry.path();
            let meta = match entry.metadata() {
                Ok(meta) => meta,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => {
                    report.failed += 1;
                    tracing::warn!("剪贴板缓存文件元数据读取失败：{}", e.kind());
                    continue;
                }
            };
            if !meta.is_file() {
                continue;
            }
            let rel = format!("{sub}/{}", entry.file_name().to_string_lossy());
            if referenced.contains(&rel) {
                continue;
            }
            // 条目仍在时保留其派生预览缓存；条目删除/不存在才按孤儿清理。
            if sub == "thumbs" {
                if let Some(id) = entry
                    .file_name()
                    .to_string_lossy()
                    .strip_suffix(&format!("-preview-{PREVIEW_MAX_EDGE}.png"))
                {
                    if live_items.contains(id) {
                        continue;
                    }
                }
            }
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    report.removed += 1;
                    report.freed_bytes += meta.len() as i64;
                }
                // 文件已被其他维护动作删掉不算失败。
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    report.failed += 1;
                    tracing::warn!("剪贴板缓存文件删除失败：{}", e.kind());
                }
            }
        }
    }
    Ok(report)
}

pub(crate) fn cleanup_orphan_files(db: &Db, root: &Path) -> AppResult<i64> {
    Ok(purge_orphan_files(db, root)?.removed)
}

/// 清空剪贴板历史（用户显式操作，不可撤销）。
///
/// 与自动清理同一豁免：收藏（favorite）或置顶（pinned）的条目不会被清空删除，
/// 只删除普通条目，其资产、关联与分组归属原样保留；用户对单条内容的显式删除
/// 不受此豁免限制。被删条目走与单条删除相同的引用安全路径（级联组内关系/资产/
/// 项目关联，清空后变空的分组连同分组级关联一起删除）；数据库提交成功后才按
/// 实际引用关系清理内部缓存；系统剪贴板与外部原始文件完全不受影响。
pub fn clear_history(db: &Db, root: &Path) -> AppResult<ClearReport> {
    let (items, groups, retained) = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        // 与 cleanup 候选集同一豁免条件：收藏/置顶内容不参与主动清空。
        let ids: Vec<String> = {
            let mut stmt =
                tx.prepare("SELECT id FROM clipboard_items WHERE favorite = 0 AND pinned = 0")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let retained: i64 = tx.query_row(
            "SELECT COUNT(*) FROM clipboard_items WHERE favorite = 1 OR pinned = 1",
            [],
            |r| r.get(0),
        )?;
        let groups_before: i64 =
            tx.query_row("SELECT COUNT(*) FROM clipboard_groups", [], |r| r.get(0))?;
        let (items, _) = delete_items_conn(&tx, &ids)?;
        let groups_after: i64 =
            tx.query_row("SELECT COUNT(*) FROM clipboard_groups", [], |r| r.get(0))?;
        tx.commit()?;
        Ok((items, groups_before - groups_after, retained))
    })?;
    let purge = purge_orphan_files(db, root)?;
    // 清空历史后派生明文缓存必须一起消失，否则 OCR/另存留下的原图副本仍在盘上；
    // 保留条目的明文副本在下次读取时按需重建。
    purge_transient_assets(root);
    Ok(ClearReport {
        items,
        groups,
        freed_bytes: purge.freed_bytes,
        failed_files: purge.failed,
        items_retained: retained,
    })
}


