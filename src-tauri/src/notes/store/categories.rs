//! 快速笔记数据层：categories 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 分类 / 标签 ─────────────────────────────────────────────

pub(crate) const CATEGORY_ICONS: &[&str] = &["tag", "folder", "book", "star", "idea", "work"];
pub(crate) const CATEGORY_COLORS: &[&str] = &["neutral", "accent", "green", "amber", "red", "blue"];

pub(crate) fn validate_category_visuals(icon_key: &str, color_token: &str) -> AppResult<(String, String)> {
    let icon = icon_key.trim();
    let color = color_token.trim();
    if !CATEGORY_ICONS.contains(&icon) {
        return Err(AppError::Validation(format!("未知的分类图标: {icon}")));
    }
    if !CATEGORY_COLORS.contains(&color) {
        return Err(AppError::Validation(format!("未知的分类颜色: {color}")));
    }
    Ok((icon.to_string(), color.to_string()))
}

pub(crate) fn validate_category_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_CATEGORY_NAME {
        return Err(AppError::Validation(format!(
            "分类名需为 1~{MAX_CATEGORY_NAME} 字符"
        )));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::Validation("分类名含非法控制字符".into()));
    }
    Ok(trimmed.to_string())
}

pub fn list_categories(db: &Db) -> AppResult<Vec<NoteCategory>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.color_token, c.icon_key, c.sort_order, \
                    (SELECT COUNT(*) FROM notes n WHERE n.category_id = c.id) \
             FROM note_categories c ORDER BY c.sort_order ASC, c.created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(NoteCategory {
                id: r.get(0)?,
                name: r.get(1)?,
                color_token: r.get(2)?,
                icon_key: r.get(3)?,
                sort_order: r.get(4)?,
                note_count: r.get(5)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

pub fn create_category(
    db: &Db,
    name: &str,
    icon_key: &str,
    color_token: &str,
) -> AppResult<NoteCategory> {
    let name = validate_category_name(name)?;
    let (icon, color) = validate_category_visuals(icon_key, color_token)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM note_categories WHERE name = ?1 COLLATE NOCASE",
            [&name],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分类已存在: {name}")));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let sort: i64 = tx.query_row(
            "SELECT COALESCE(MAX(sort_order),0)+1 FROM note_categories",
            [],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO note_categories \
             (id, name, color_token, icon_key, sort_order, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, color, icon, sort, now_iso()],
        )?;
        tx.commit()?;
        Ok(NoteCategory {
            id,
            name,
            color_token: color,
            icon_key: icon,
            sort_order: sort,
            note_count: 0,
        })
    })
}

pub fn update_category(
    db: &Db,
    id: &str,
    name: &str,
    icon_key: &str,
    color_token: &str,
) -> AppResult<()> {
    let name = validate_category_name(name)?;
    let (icon, color) = validate_category_visuals(icon_key, color_token)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM note_categories WHERE name = ?1 COLLATE NOCASE AND id <> ?2",
            params![name, id],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分类已存在: {name}")));
        }
        let n = tx.execute(
            "UPDATE note_categories SET name = ?1, icon_key = ?2, color_token = ?3 WHERE id = ?4",
            params![name, icon, color, id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("笔记分类不存在".into()));
        }
        tx.commit()?;
        Ok(())
    })
}

/// 删除分类：笔记留在原处并变为「未分类」，不删笔记正文。
pub fn delete_category(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx.execute("DELETE FROM note_categories WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(AppError::NotFound("笔记分类不存在".into()));
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn reorder_categories(db: &Db, ordered_ids: &[String]) -> AppResult<()> {
    if ordered_ids.is_empty() {
        return Err(AppError::Validation("分类排序列表不能为空".into()));
    }
    let mut seen = std::collections::HashSet::with_capacity(ordered_ids.len());
    for id in ordered_ids {
        if !seen.insert(id.as_str()) {
            return Err(AppError::Validation("分类排序列表含重复 id".into()));
        }
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let existing: Vec<String> = {
            let mut stmt = tx.prepare("SELECT id FROM note_categories")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if existing.len() != ordered_ids.len()
            || !existing
                .iter()
                .all(|id| ordered_ids.iter().any(|ordered| ordered == id))
        {
            return Err(AppError::Validation(
                "分类排序必须提交当前全部分类 id".into(),
            ));
        }
        for (index, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE note_categories SET sort_order = ?1 WHERE id = ?2",
                params![(index as i64) + 1, id],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
}

/// 设置笔记分类（单选）。元数据更新，不递增正文 revision、不改 updated_at。
pub fn set_note_category(db: &Db, note_id: &str, category_id: Option<String>) -> AppResult<Note> {
    db.with_conn(|conn| {
        let category = normalize_category_id(conn, category_id.as_deref())?;
        let changed = conn.execute(
            "UPDATE notes SET category_id = ?2 WHERE id = ?1",
            params![note_id, category],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        get_in_conn(conn, note_id)
    })
}

pub(crate) fn normalize_tags(tags: &[String]) -> AppResult<Vec<String>> {
    if tags.len() > MAX_TAGS_PER_NOTE {
        return Err(AppError::Validation(format!(
            "每条笔记最多 {MAX_TAGS_PER_NOTE} 个标签"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(tags.len());
    let mut out = Vec::with_capacity(tags.len());
    for raw in tags {
        let tag = raw.trim();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_CHARS {
            return Err(AppError::Validation(format!(
                "单个标签最多 {MAX_TAG_CHARS} 字符"
            )));
        }
        if tag.chars().any(char::is_control) {
            return Err(AppError::Validation("标签含非法控制字符".into()));
        }
        if seen.insert(tag.to_lowercase()) {
            out.push(tag.to_string());
        }
    }
    if out.len() > MAX_TAGS_PER_NOTE {
        return Err(AppError::Validation(format!(
            "每条笔记最多 {MAX_TAGS_PER_NOTE} 个标签"
        )));
    }
    Ok(out)
}

/// 替换笔记标签；忽略大小写去重，空标签自动丢弃。不递增 revision。
pub fn set_note_tags(db: &Db, note_id: &str, tags: &[String]) -> AppResult<Note> {
    let normalized = normalize_tags(tags)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let exists: i64 =
            tx.query_row("SELECT COUNT(*) FROM notes WHERE id = ?1", [note_id], |r| {
                r.get(0)
            })?;
        if exists == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", [note_id])?;
        let now = now_iso();
        for tag in &normalized {
            tx.execute(
                "INSERT INTO note_tags (note_id, tag, created_at) VALUES (?1, ?2, ?3)",
                params![note_id, tag, now],
            )?;
        }
        tx.commit()?;
        get_in_conn(conn, note_id)
    })
}

pub fn list_tags(db: &Db) -> AppResult<Vec<NoteTagCount>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT tag, COUNT(DISTINCT note_id) AS n FROM note_tags \
             GROUP BY tag ORDER BY n DESC, tag COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(NoteTagCount {
                tag: r.get(0)?,
                note_count: r.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

/// 命令层搜索入口（同一查询语义，供前端 / 插件复用）。
pub fn search(db: &Db, query: &str, limit: Option<u32>) -> AppResult<Vec<NoteSummary>> {
    let filter = ListFilter {
        query: Some(query.to_string()),
        limit,
        ..Default::default()
    };
    list(db, &filter)
}

pub fn get(db: &Db, id: &str) -> AppResult<Note> {
    db.with_read(|conn| get_in_conn(conn, id))
}

