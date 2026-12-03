//! 更新、删除与过期清理。

use super::*;

// ── 更新 ────────────────────────────────────────────────────

#[derive(Debug, Default, Clone)]
pub struct UpdatePatch {
    pub display_name: Option<String>,
    pub favorite: Option<bool>,
    pub pinned: Option<bool>,
    pub group_id: Option<Option<String>>,
    pub note: Option<String>,
    /// None=不修改；Some(None)=清除过期时间
    pub expire_at: Option<Option<String>>,
}

pub fn update(db: &Db, id: &str, patch: &UpdatePatch) -> AppResult<ShelfItem> {
    let mut sets: Vec<&str> = Vec::new();
    let mut values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    if let Some(name) = &patch.display_name {
        sets.push("display_name = ?");
        values.push(Box::new(validate_add_name(name)?));
    }
    if let Some(v) = patch.favorite {
        sets.push("favorite = ?");
        values.push(Box::new(v as i64));
    }
    if let Some(v) = patch.pinned {
        sets.push("pinned = ?");
        values.push(Box::new(v as i64));
    }
    if let Some(gid) = &patch.group_id {
        let resolved = resolve_group_id(db, Some(gid.as_deref().unwrap_or("none")))?;
        sets.push("group_id = ?");
        values.push(Box::new(resolved));
    }
    if let Some(note) = &patch.note {
        if note.chars().count() > 2000 {
            return Err(AppError::Validation("备注超过 2000 字符".into()));
        }
        sets.push("note = ?");
        values.push(Box::new(note.trim().to_string()));
    }
    if let Some(exp) = &patch.expire_at {
        if let Some(iso) = exp {
            chrono::DateTime::parse_from_rfc3339(iso)
                .map_err(|_| AppError::Validation("expire_at 必须是 ISO8601 时间字符串".into()))?;
        }
        sets.push("expire_at = ?");
        values.push(Box::new(exp.clone()));
    }
    if sets.is_empty() {
        return get_item(db, id);
    }
    sets.push("updated_at = ?");
    values.push(Box::new(now_iso()));
    values.push(Box::new(id.to_string()));
    let placeholders_sql = sets.join(", ");
    let sql = format!("UPDATE shelf_items SET {placeholders_sql} WHERE id = ?");
    let refs: Vec<&dyn rusqlite::types::ToSql> = values.iter().map(|b| b.as_ref()).collect();
    let n = db.with_conn(|conn| conn.execute(&sql, refs.as_slice()).map_err(AppError::from))?;
    if n == 0 {
        return Err(AppError::NotFound(format!("暂存条目不存在: {id}")));
    }
    get_item(db, id)
}

// ── 删除 / 清空 / 过期清理 ──────────────────────────────────

pub struct PendingFile {
    id: String,
    managed_path: Option<String>,
    size: i64,
}

/// 删除条目：先事务删行（关联随外键级联），提交后删除 Task Dock 拥有的
/// 托管文件与缩略图。原文件（引用模式）绝不触碰。
pub fn delete_items(
    db: &Db,
    root: &Path,
    ids: &[String],
    include_protected: bool,
) -> AppResult<ShelfDeleteReport> {
    if ids.is_empty() {
        return Ok(ShelfDeleteReport {
            deleted: 0,
            skipped: 0,
            freed_bytes: 0,
            failed_files: 0,
        });
    }
    delete_matching(db, root, Some(ids), include_protected)
}

pub fn clear(db: &Db, root: &Path, include_protected: bool) -> AppResult<ShelfDeleteReport> {
    delete_matching(db, root, None, include_protected)
}

/// 读取保护状态并在同一写事务中删除，避免状态在预读与删除之间变化。
/// 指定 ID 分批绑定，避免批量操作超过 SQLite 的参数上限；清空直接按条件删除。
pub fn delete_matching(
    db: &Db,
    root: &Path,
    ids: Option<&[String]>,
    include_protected: bool,
) -> AppResult<ShelfDeleteReport> {
    const ID_BATCH_SIZE: usize = 500;

    let (deleted, skipped, pending) = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut skipped = 0i64;
        let mut pending = Vec::new();
        let mut deleted = 0i64;

        if let Some(ids) = ids {
            let mut seen = HashSet::with_capacity(ids.len());
            let unique_ids = ids
                .iter()
                .filter(|id| seen.insert(id.as_str()))
                .cloned()
                .collect::<Vec<_>>();

            for id_batch in unique_ids.chunks(ID_BATCH_SIZE) {
                let ph = placeholders(id_batch.len());
                let select_sql = format!(
                    "SELECT id, managed_path, byte_size, favorite, pinned, scene_id FROM shelf_items WHERE id IN ({ph})"
                );
                let mut batch_pending = {
                    let mut stmt = tx.prepare(&select_sql)?;
                    let rows = stmt.query_map(params_from_iter(id_batch.iter()), |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, Option<String>>(5)?,
                        ))
                    })?;
                    let mut batch_pending = Vec::new();
                    for row in rows {
                        let (id, managed_path, size, favorite, pinned, scene_id) = row?;
                        if !include_protected
                            && (favorite != 0 || pinned != 0 || scene_id.is_some())
                        {
                            skipped += 1;
                        } else {
                            batch_pending.push(PendingFile {
                                id,
                                managed_path,
                                size,
                            });
                        }
                    }
                    batch_pending
                };

                if batch_pending.is_empty() {
                    continue;
                }
                let delete_ids = batch_pending
                    .iter()
                    .map(|item| item.id.clone())
                    .collect::<Vec<_>>();
                let delete_ph = placeholders(delete_ids.len());
                let protected_clause = if include_protected {
                    ""
                } else {
                    " AND favorite = 0 AND pinned = 0 AND scene_id IS NULL"
                };
                deleted += tx.execute(
                    &format!(
                        "DELETE FROM shelf_items WHERE id IN ({delete_ph}){protected_clause}"
                    ),
                    params_from_iter(delete_ids.iter()),
                )? as i64;
                // 事务内复核：扫描后条目可能被改为收藏/置顶/关联场景，DELETE 会跳过它。
                // 这些行不能进入待删文件列表，否则会出现「数据库行还在、托管文件已删」。
                let survivors = {
                    let mut stmt = tx.prepare(&format!(
                        "SELECT id FROM shelf_items WHERE id IN ({delete_ph})"
                    ))?;
                    let rows = stmt.query_map(params_from_iter(delete_ids.iter()), |r| {
                        r.get::<_, String>(0)
                    })?;
                    rows.collect::<Result<HashSet<String>, _>>()?
                };
                if !survivors.is_empty() {
                    skipped += survivors.len() as i64;
                    batch_pending.retain(|p| !survivors.contains(&p.id));
                }
                // 删除成功（含收集后复核仍被删）的条目，必须在同一事务里清掉
                // mobile_files 的暂存架引用；否则手机端会一直显示「已入架」，
                // 而桌面上该 ShelfItem 已不存在。被保护/幸存的行不进入这里。
                if !batch_pending.is_empty() {
                    let ids = batch_pending
                        .iter()
                        .map(|item| item.id.clone())
                        .collect::<Vec<_>>();
                    clear_mobile_file_shelf_refs(&tx, &ids)?;
                }
                pending.extend(batch_pending);
            }
        } else {
            {
                let mut stmt = tx.prepare(
                    "SELECT id, managed_path, byte_size, favorite, pinned, scene_id FROM shelf_items",
                )?;
                let rows = stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                })?;
                for row in rows {
                    let (id, managed_path, size, favorite, pinned, scene_id) = row?;
                    if !include_protected
                        && (favorite != 0 || pinned != 0 || scene_id.is_some())
                    {
                        skipped += 1;
                    } else {
                        pending.push(PendingFile {
                            id,
                            managed_path,
                            size,
                        });
                    }
                }
            }
            let sql = if include_protected {
                "DELETE FROM shelf_items"
            } else {
                "DELETE FROM shelf_items WHERE favorite = 0 AND pinned = 0 AND scene_id IS NULL"
            };
            deleted = tx.execute(sql, [])? as i64;
            // 事务内复核：只有确认已从表中删除的行才允许进入待删文件列表。
            let remaining = {
                let mut stmt = tx.prepare("SELECT id FROM shelf_items")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<Result<HashSet<String>, _>>()?
            };
            let before = pending.len();
            pending.retain(|p| !remaining.contains(&p.id));
            skipped += (before - pending.len()) as i64;
            if !pending.is_empty() {
                let ids = pending.iter().map(|item| item.id.clone()).collect::<Vec<_>>();
                clear_mobile_file_shelf_refs(&tx, &ids)?;
            }
        }

        tx.commit()?;
        Ok((deleted, skipped, pending))
    })?;
    let (freed, failed) = remove_owned_files(root, &pending);
    Ok(ShelfDeleteReport {
        deleted,
        skipped,
        freed_bytes: freed,
        failed_files: failed,
    })
}

/// 清除已永久删除 ShelfItem 对应的手机传输引用。
///
/// 只清 `mobile_files` 的三个展示字段，不删除传输记录、inbox 文件或托管副本；
/// 对收藏/置顶/场景保护而幸存的行不调用本函数。
pub fn clear_mobile_file_shelf_refs(
    tx: &rusqlite::Transaction<'_>,
    item_ids: &[String],
) -> rusqlite::Result<()> {
    for batch in item_ids.chunks(500) {
        if batch.is_empty() {
            continue;
        }
        let ph = placeholders(batch.len());
        tx.execute(
            &format!(
                "UPDATE mobile_files
                    SET shelf_item_id = NULL,
                        shelf_imported_at = NULL,
                        shelf_group_id = NULL
                  WHERE shelf_item_id IN ({ph})"
            ),
            params_from_iter(batch.iter()),
        )?;
    }
    Ok(())
}

/// 文件删除失败只计数不谎报；数据库行已删，残留文件由下次清理的孤儿扫描兜底。
pub fn remove_owned_files(root: &Path, pending: &[PendingFile]) -> (i64, i64) {
    let mut freed = 0i64;
    let mut failed = 0i64;
    for p in pending {
        if let Some(rel) = &p.managed_path {
            match safe_managed_rel(rel) {
                Ok(path) => {
                    let abs = root.join(path);
                    match std::fs::symlink_metadata(&abs) {
                        Ok(_) if is_within_root(root, &abs) => match std::fs::remove_file(&abs) {
                            Ok(()) => freed += p.size,
                            Err(_) => failed += 1,
                        },
                        Ok(_) => failed += 1,
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(_) => failed += 1,
                    }
                }
                Err(_) => failed += 1,
            }
        }
        let thumb = root.join(format!("thumbs/{}.png", p.id));
        match std::fs::symlink_metadata(&thumb) {
            Ok(_) if is_within_root(root, &thumb) => {
                if std::fs::remove_file(&thumb).is_err() {
                    failed += 1;
                }
            }
            Ok(_) => failed += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => failed += 1,
        }
    }
    (freed, failed)
}

/// 单条目的有效过期时间：显式 expire_at，否则 created_at + retention_days。
/// favorite / pinned 永远豁免（除非用户显式确认包含）。
pub fn effective_expire_at(
    expire_at: Option<&str>,
    created_at: &str,
    retention_days: u32,
) -> Option<chrono::DateTime<Utc>> {
    let explicit = expire_at.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok());
    if let Some(t) = explicit {
        return Some(t.with_timezone(&Utc));
    }
    let created = chrono::DateTime::parse_from_rfc3339(created_at)
        .ok()?
        .with_timezone(&Utc);
    Some(created + Duration::days(retention_days as i64))
}

pub fn cleanup_expired(
    db: &Db,
    root: &Path,
    settings: &Settings,
    dry_run: bool,
    include_protected: bool,
) -> AppResult<ShelfCleanupReport> {
    let now = Utc::now();
    struct Cand {
        id: String,
        managed_path: Option<String>,
        size: i64,
    }
    let mut candidates: Vec<Cand> = Vec::new();
    let mut skipped_protected = 0i64;
    {
        let sql = "SELECT id, managed_path, byte_size, favorite, pinned, expire_at, created_at, scene_id \
                   FROM shelf_items";
        db.with_read(|conn| {
            let mut stmt = conn.prepare(sql)?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                ))
            })?;
            for r in rows {
                let (id, managed, size, fav, pin, expire_at, created_at, scene_id) = r?;
                // 收藏 / 置顶 / 已被场景引用 的条目都不参与自动过期清理：
                // 场景仍在使用这些文件时清掉会静默破坏场景，且用户无从得知。
                let is_protected = fav != 0 || pin != 0 || scene_id.is_some();
                if is_protected && !include_protected {
                    // 收藏/置顶不参与过期判定（也不计入 skipped_protected：
                    // 它们根本不是候选；此字段只统计「过期但被保护」的条目）
                    if effective_expire_at(
                        expire_at.as_deref(),
                        &created_at,
                        settings.shelf_retention_days,
                    )
                    .is_some_and(|t| t <= now)
                    {
                        skipped_protected += 1;
                    }
                    continue;
                }
                if let Some(t) = effective_expire_at(
                    expire_at.as_deref(),
                    &created_at,
                    settings.shelf_retention_days,
                ) {
                    if t <= now {
                        candidates.push(Cand {
                            id,
                            managed_path: managed,
                            size,
                        });
                    }
                }
            }
            Ok(())
        })?;
    }
    let freed_bytes: i64 = candidates
        .iter()
        .filter(|c| c.managed_path.is_some())
        .map(|c| c.size)
        .sum();
    if dry_run || candidates.is_empty() {
        return Ok(ShelfCleanupReport {
            dry_run,
            candidates: candidates.len() as i64,
            skipped_protected,
            temporary_files_skipped: 0,
            freed_bytes,
            failed_files: 0,
            orphan_files_removed: 0,
        });
    }
    let ids: Vec<String> = candidates.iter().map(|c| c.id.clone()).collect();
    let del = delete_items(db, root, &ids, true)?;
    let orphans = purge_orphan_files(db, root)?;
    Ok(ShelfCleanupReport {
        dry_run: false,
        candidates: del.deleted,
        skipped_protected,
        temporary_files_skipped: orphans.skipped_temporary_files,
        freed_bytes: del.freed_bytes,
        failed_files: del.failed_files + orphans.failed_files,
        orphan_files_removed: orphans.removed_files,
    })
}
