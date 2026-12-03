//! 失效条目重定位与最近目录维护。

use super::*;

/// 引用条目重新指向用户选择的外部文件/文件夹；托管条目明确拒绝。
pub fn relocate_item(db: &Db, id: &str, raw: &str) -> AppResult<ShelfItem> {
    let item = get_item(db, id)?;
    if item.storage_mode == MODE_MANAGED {
        return Err(AppError::Validation(
            "托管副本丢失不能指向外部文件；请通过备份恢复，或删除记录后重新添加".into(),
        ));
    }
    match item.kind.as_str() {
        KIND_LINK | KIND_TEXT => {
            return Err(AppError::Validation("链接/文本条目无需重定位".into()))
        }
        _ => {}
    }
    let path = normalize_original_path(raw)?;
    let meta = std::fs::metadata(&path)
        .map_err(|e| AppError::NotFound(format!("所选路径不可访问: {}（{e}）", path.display())))?;
    let type_ok = if item.kind == KIND_FOLDER {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    if !type_ok {
        return Err(AppError::Validation("所选路径类型与条目类型不匹配".into()));
    }
    let ext = if meta.is_file() { ext_of(&path) } else { None };
    let size = if meta.is_file() {
        meta.len() as i64
    } else {
        item.byte_size
    };
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_items SET original_path = ?1, exists_state = 'ok', byte_size = ?2, \
             file_ext = ?3, updated_at = ?4 WHERE id = ?5",
            params![path.to_string_lossy(), size, ext, now, id],
        )?;
        Ok(())
    })?;
    get_item(db, id)
}

// ── 最近目录 ────────────────────────────────────────────────

pub(crate) fn normalize_recent_path(raw: &str) -> AppResult<PathBuf> {
    let p = normalize_original_path(raw)?;
    if !p.is_dir() {
        return Err(AppError::NotFound(format!(
            "目录不存在或不可访问: {}",
            p.display()
        )));
    }
    Ok(p)
}

pub fn list_recent_dirs(db: &Db) -> AppResult<Vec<ShelfRecentDir>> {
    let rows: Vec<(String, i64, String)> = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT path, pinned, last_used_at FROM shelf_recent_dirs \
             ORDER BY pinned DESC, last_used_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    Ok(rows
        .into_iter()
        .map(|(path, pinned, last_used_at)| ShelfRecentDir {
            available: Path::new(&path).is_dir(),
            path,
            pinned: pinned != 0,
            last_used_at,
        })
        .collect())
}

/// 成功使用后记录目录：去重、按最近使用排序、最多保留 8 个。
pub fn touch_recent_dir(db: &Db, raw: &str) -> AppResult<()> {
    let path = normalize_recent_path(raw)?;
    let key = path.to_string_lossy().into_owned();
    let now = now_iso();
    db.with_conn(|conn| {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM shelf_recent_dirs WHERE path = ?1)",
            params![key],
            |r| r.get::<_, i64>(0),
        )? != 0;
        if !exists {
            let total: i64 =
                conn.query_row("SELECT COUNT(*) FROM shelf_recent_dirs", [], |r| r.get(0))?;
            if total >= MAX_RECENT_DIRS as i64 {
                let oldest: Option<String> = conn
                    .query_row(
                        "SELECT path FROM shelf_recent_dirs WHERE pinned = 0 \
                         ORDER BY last_used_at ASC, rowid ASC LIMIT 1",
                        [],
                        |r| r.get(0),
                    )
                    .optional()?;
                match oldest {
                    Some(p) => {
                        conn.execute("DELETE FROM shelf_recent_dirs WHERE path = ?1", params![p])?;
                    }
                    None => {
                        return Err(AppError::Conflict(
                            "最近目录已满（8 个且均已固定），请先取消固定或移除一个".into(),
                        ))
                    }
                }
            }
        }
        conn.execute(
            "INSERT INTO shelf_recent_dirs (path, pinned, last_used_at, created_at) \
             VALUES (?1, 0, ?2, ?2) \
             ON CONFLICT(path) DO UPDATE SET last_used_at = excluded.last_used_at",
            params![key, now],
        )?;
        Ok(())
    })
}

pub fn set_recent_dir_pinned(db: &Db, raw: &str, pinned: bool) -> AppResult<()> {
    let path = normalize_original_path(raw)?;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_recent_dirs SET pinned = ?1 WHERE path = ?2",
            params![i64::from(pinned), path.to_string_lossy()],
        )?;
        Ok(())
    })
}

pub fn remove_recent_dir(db: &Db, raw: &str) -> AppResult<()> {
    let path = normalize_original_path(raw)?;
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM shelf_recent_dirs WHERE path = ?1",
            params![path.to_string_lossy()],
        )?;
        Ok(())
    })
}

pub fn clear_recent_dirs(db: &Db) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM shelf_recent_dirs", [])?;
        Ok(())
    })
}
