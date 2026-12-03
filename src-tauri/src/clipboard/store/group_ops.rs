//! 剪贴板持久化：group_ops 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub fn close_group(db: &Db, group_id: &str) -> AppResult<ClipboardGroup> {
    db.with_conn(|conn| {
        close_group_conn(conn, group_id)?;
        Ok(())
    })?;
    get_group(db, group_id)
}

pub(crate) fn placeholders(n: usize) -> String {
    vec!["?"; n].join(",")
}

pub(crate) fn collect_asset_paths(conn: &Connection, ids: &[String]) -> AppResult<Vec<String>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT path FROM clipboard_assets WHERE item_id IN ({})",
        placeholders(ids.len())
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(ids.iter()), |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 删除条目（显式操作）：级联清掉分组条目与任务关联；空分组一并清理。
pub(crate) fn delete_items_conn(
    conn: &Connection,
    ids: &[String],
) -> AppResult<(i64, Vec<String>)> {
    if ids.is_empty() {
        return Ok((0, Vec::new()));
    }
    let ph = placeholders(ids.len());
    let paths = collect_asset_paths(conn, ids)?;
    conn.execute(
        &format!(
            "DELETE FROM clipboard_task_links WHERE target_type = 'item' AND target_id IN ({ph})"
        ),
        params_from_iter(ids.iter()),
    )?;
    let deleted = conn.execute(
        &format!("DELETE FROM clipboard_items WHERE id IN ({ph})"),
        params_from_iter(ids.iter()),
    )? as i64;
    conn.execute(
        &format!("DELETE FROM clipboard_snapshot_links WHERE target_type = 'item' AND target_id IN ({ph})"),
        params_from_iter(ids.iter()),
    )?;
    // 被删条目所在的分组若已空，分组与关联一起清理
    let empty_groups: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT g.id FROM clipboard_groups g WHERE NOT EXISTS
             (SELECT 1 FROM clipboard_group_items gi WHERE gi.group_id = g.id)",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r?);
        }
        v
    };
    for gid in &empty_groups {
        conn.execute(
            "DELETE FROM clipboard_snapshot_links WHERE target_type = 'group' AND target_id = ?1",
            params![gid],
        )?;
        conn.execute(
            "DELETE FROM clipboard_task_links WHERE target_type = 'group' AND target_id = ?1",
            params![gid],
        )?;
        conn.execute("DELETE FROM clipboard_groups WHERE id = ?1", params![gid])?;
    }
    // 候选条目被删除后不再续用，避免下一条相关内容并入已不存在的内容。
    if let Some(cand) = read_candidate(conn)? {
        if ids.iter().any(|id| id == &cand.item_id) {
            clear_candidate(conn)?;
        }
    }
    Ok((deleted, paths))
}

pub(crate) fn remove_files_unreferenced(db: &Db, root: &Path, paths: Vec<String>) -> i64 {
    let mut freed = 0i64;
    let mut seen = HashSet::new();
    for rel in paths {
        if !seen.insert(rel.clone()) {
            continue;
        }
        let still: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM clipboard_assets WHERE path = ?1",
                    params![rel],
                    |r| r.get(0),
                )?)
            })
            .unwrap_or(1);
        if still > 0 {
            continue;
        }
        if let Ok(abs) = asset_abs(root, &rel) {
            if let Ok(meta) = std::fs::metadata(&abs) {
                if std::fs::remove_file(&abs).is_ok() {
                    freed += meta.len() as i64;
                }
            }
        }
        // 该条目不再被引用时，同步清掉为其解出的明文派生缓存（批次 2 过渡接口）。
        if let Some(stem) = rel
            .strip_prefix("images/")
            .and_then(|name| name.strip_suffix(".png"))
        {
            let _ = std::fs::remove_file(root.join("transient").join(format!("{stem}-image.png")));
        }
    }
    freed
}

pub fn delete_items(db: &Db, root: &Path, ids: &[String]) -> AppResult<DeleteReport> {
    if ids.is_empty() {
        return Ok(DeleteReport {
            deleted: 0,
            freed_bytes: 0,
            retained_shared: 0,
            groups_deleted: 0,
            cache_removed: 0,
            cache_failed: 0,
        });
    }
    let (deleted, paths) = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let (n, p) = delete_items_conn(&tx, ids)?;
        tx.commit()?;
        Ok((n, p))
    })?;
    let freed = remove_files_unreferenced(db, root, paths);
    remove_transient_for(root, ids);
    // 预览缓存不在 clipboard_assets 引用集合内：必须在删除路径同步清掉，
    // 否则删除图片条目后 thumbs/<id>-preview-640.png 仍作为有效文件留在盘上。
    let (cache_removed, cache_failed) = remove_preview_caches(root, ids);
    Ok(DeleteReport {
        deleted,
        freed_bytes: freed,
        retained_shared: 0,
        groups_deleted: 0,
        cache_removed,
        cache_failed,
    })
}

/// 删除分组：默认保留内容；`also_delete_items` 时只删除不再被其他分组/任务/工作现场引用、
/// 且未收藏/置顶的条目（引用安全）。
pub fn delete_group(
    db: &Db,
    root: &Path,
    group_id: &str,
    also_delete_items: bool,
) -> AppResult<DeleteReport> {
    let (report, paths, candidates) = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let total: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM clipboard_group_items WHERE group_id = ?1",
                params![group_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let candidates: Vec<String> = if also_delete_items {
            let mut stmt = tx.prepare(
                "SELECT gi.item_id FROM clipboard_group_items gi
                 WHERE gi.group_id = ?1
                   AND NOT EXISTS (SELECT 1 FROM clipboard_group_items other
                                   WHERE other.item_id = gi.item_id AND other.group_id <> ?1)
                   AND NOT EXISTS (SELECT 1 FROM clipboard_task_links lt
                                   WHERE lt.target_type = 'item' AND lt.target_id = gi.item_id)
                   AND NOT EXISTS (SELECT 1 FROM clipboard_snapshot_links ls
                                   WHERE ls.target_type = 'item' AND ls.target_id = gi.item_id)
                   AND NOT EXISTS (SELECT 1 FROM clipboard_items i
                                   WHERE i.id = gi.item_id AND (i.favorite = 1 OR i.pinned = 1))",
            )?;
            let rows = stmt.query_map(params![group_id], |r| r.get::<_, String>(0))?;
            let mut v = Vec::new();
            for r in rows {
                v.push(r?);
            }
            v
        } else {
            Vec::new()
        };
        tx.execute(
            "DELETE FROM clipboard_task_links WHERE target_type = 'group' AND target_id = ?1",
            params![group_id],
        )?;
        tx.execute(
            "DELETE FROM clipboard_snapshot_links WHERE target_type = 'group' AND target_id = ?1",
            params![group_id],
        )?;
        // rows affected：0 说明分组本来就不存在，不能让前端当成删除成功
        let groups_deleted = tx.execute(
            "DELETE FROM clipboard_groups WHERE id = ?1",
            params![group_id],
        )? as i64;
        let (deleted, paths) = delete_items_conn(&tx, &candidates)?;
        tx.commit()?;
        let retained = if also_delete_items {
            (total - deleted).max(0)
        } else {
            0
        };
        Ok((
            DeleteReport {
                deleted,
                freed_bytes: 0,
                retained_shared: retained,
                groups_deleted,
                cache_removed: 0,
                cache_failed: 0,
            },
            paths,
            candidates,
        ))
    })?;
    let mut report = report;
    report.freed_bytes = remove_files_unreferenced(db, root, paths);
    // 分组连带删除的条目同样要立即清掉派生预览缓存（共享条目不会被删，
    // 因此这里的 candidates 只包含真正被删除的条目）。
    let (removed, failed) = remove_preview_caches(root, &candidates);
    report.cache_removed = removed;
    report.cache_failed = failed;
    remove_transient_for(root, &candidates);
    Ok(report)
}

pub fn create_manual_group(db: &Db, name: &str, item_ids: &[String]) -> AppResult<ClipboardGroup> {
    let name = normalize_group_name(name, "手动分组");
    let now = crate::agents::now_iso();
    let group_id = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let gid = create_group_row(&tx, &name, "manual", "manual", "closed", &now)?;
        let mut added = 0;
        for id in item_ids {
            let exists: i64 = tx.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if exists > 0 && append_group_item(&tx, &gid, id, "manual", &now)? {
                added += 1;
            }
        }
        if added == 0 {
            let _ = tx.rollback();
            return Err(AppError::Validation("未选择有效条目".into()));
        }
        tx.commit()?;
        Ok(gid)
    })?;
    get_group(db, &group_id)
}

pub(crate) fn normalize_group_name(name: &str, fallback: &str) -> String {
    let n = name.trim();
    let n = if n.is_empty() { fallback } else { n };
    engine::truncate_chars(n, 80)
}

pub fn rename_group(db: &Db, group_id: &str, name: &str) -> AppResult<ClipboardGroup> {
    let name = normalize_group_name(name, "未命名分组");
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE clipboard_groups SET name = ?1, name_source = 'manual', updated_at = ?2 WHERE id = ?3",
            params![name, crate::agents::now_iso(), group_id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("分组不存在".into()));
        }
        Ok(())
    })?;
    get_group(db, group_id)
}

pub fn add_to_group(db: &Db, group_id: &str, item_ids: &[String]) -> AppResult<ClipboardGroup> {
    let now = crate::agents::now_iso();
    db.with_conn(|conn| {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM clipboard_groups WHERE id = ?1",
            params![group_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::NotFound("分组不存在".into()));
        }
        let tx = conn.unchecked_transaction()?;
        for id in item_ids {
            let ok: i64 = tx.query_row(
                "SELECT COUNT(*) FROM clipboard_items WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if ok > 0 {
                append_group_item(&tx, group_id, id, "manual", &now)?;
            }
        }
        tx.commit()?;
        Ok(())
    })?;
    get_group(db, group_id)
}

pub(crate) fn reindex_group(conn: &Connection, group_id: &str) -> AppResult<()> {
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT item_id FROM clipboard_group_items WHERE group_id = ?1 ORDER BY position, added_at",
        )?;
        let rows = stmt.query_map(params![group_id], |r| r.get::<_, String>(0))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r?);
        }
        v
    };
    for (i, id) in ids.iter().enumerate() {
        conn.execute(
            "UPDATE clipboard_group_items SET position = ?1 WHERE group_id = ?2 AND item_id = ?3",
            params![i as i64, group_id, id],
        )?;
    }
    Ok(())
}

pub fn remove_group_item(db: &Db, group_id: &str, item_id: &str) -> AppResult<ClipboardGroup> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM clipboard_group_items WHERE group_id = ?1 AND item_id = ?2",
            params![group_id, item_id],
        )?;
        reindex_group(&tx, group_id)?;
        tx.execute(
            "UPDATE clipboard_groups SET updated_at = ?1 WHERE id = ?2",
            params![crate::agents::now_iso(), group_id],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    get_group(db, group_id)
}

pub fn move_group_item(
    db: &Db,
    group_id: &str,
    item_id: &str,
    new_index: i64,
) -> AppResult<ClipboardGroup> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT item_id FROM clipboard_group_items WHERE group_id = ?1 ORDER BY position, added_at",
            )?;
            let rows = stmt.query_map(params![group_id], |r| r.get::<_, String>(0))?;
            let mut v = Vec::new();
            for r in rows {
                v.push(r?);
            }
            v
        };
        let from = ids
            .iter()
            .position(|x| x == item_id)
            .ok_or_else(|| AppError::NotFound("条目不在该分组中".into()))?;
        let moved = ids.remove(from);
        let idx = new_index.clamp(0, ids.len() as i64) as usize;
        ids.insert(idx, moved);
        for (i, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE clipboard_group_items SET position = ?1 WHERE group_id = ?2 AND item_id = ?3",
                params![i as i64, group_id, id],
            )?;
        }
        tx.execute(
            "UPDATE clipboard_groups SET updated_at = ?1 WHERE id = ?2",
            params![crate::agents::now_iso(), group_id],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    get_group(db, group_id)
}

pub fn split_group(
    db: &Db,
    group_id: &str,
    item_ids: &[String],
    name: &str,
) -> AppResult<ClipboardGroup> {
    let now = crate::agents::now_iso();
    let name = normalize_group_name(name, "拆分分组");
    let new_id = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut source: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT item_id FROM clipboard_group_items WHERE group_id = ?1 ORDER BY position, added_at",
            )?;
            let rows = stmt.query_map(params![group_id], |r| r.get::<_, String>(0))?;
            let mut v = Vec::new();
            for r in rows {
                v.push(r?);
            }
            v
        };
        let picked: HashSet<&String> = item_ids.iter().collect();
        let selected: Vec<String> = source
            .iter()
            .filter(|id| picked.contains(id))
            .cloned()
            .collect();
        if selected.is_empty() {
            let _ = tx.rollback();
            return Err(AppError::Validation("未选择属于该分组的条目".into()));
        }
        let gid = create_group_row(&tx, &name, "manual", "manual", "closed", &now)?;
        for id in &selected {
            append_group_item(&tx, &gid, id, "manual", &now)?;
            tx.execute(
                "DELETE FROM clipboard_group_items WHERE group_id = ?1 AND item_id = ?2",
                params![group_id, id],
            )?;
        }
        source.retain(|id| !picked.contains(id));
        reindex_group(&tx, group_id)?;
        if source.is_empty() {
            tx.execute(
                "DELETE FROM clipboard_snapshot_links WHERE target_type = 'group' AND target_id = ?1",
                params![group_id],
            )?;
            tx.execute(
                "DELETE FROM clipboard_task_links WHERE target_type = 'group' AND target_id = ?1",
                params![group_id],
            )?;
            tx.execute("DELETE FROM clipboard_groups WHERE id = ?1", params![group_id])?;
        } else {
            tx.execute(
                "UPDATE clipboard_groups SET updated_at = ?1 WHERE id = ?2",
                params![now, group_id],
            )?;
        }
        tx.commit()?;
        Ok(gid)
    })?;
    get_group(db, &new_id)
}

pub fn merge_groups(db: &Db, group_ids: &[String], name: &str) -> AppResult<ClipboardGroup> {
    if group_ids.len() < 2 {
        return Err(AppError::Validation("至少选择两个分组".into()));
    }
    let name = normalize_group_name(name, "合并分组");
    let now = crate::agents::now_iso();
    let new_id = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let gid = create_group_row(&tx, &name, "manual", "manual", "closed", &now)?;
        let mut seen = HashSet::new();
        for source in group_ids {
            let ids: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT item_id FROM clipboard_group_items WHERE group_id = ?1 ORDER BY position, added_at",
                )?;
                let rows = stmt.query_map(params![source], |r| r.get::<_, String>(0))?;
                let mut v = Vec::new();
                for r in rows {
                    v.push(r?);
                }
                v
            };
            for id in ids {
                if seen.insert(id.clone()) {
                    append_group_item(&tx, &gid, &id, "manual", &now)?;
                }
            }
        }
        if seen.is_empty() {
            let _ = tx.rollback();
            return Err(AppError::Validation("所选分组没有内容".into()));
        }
        tx.commit()?;
        Ok(gid)
    })?;
    get_group(db, &new_id)
}

// ── 任务关联 ────────────────────────────────────────────────
