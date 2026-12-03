//! 剪贴板持久化：items 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 「最近采集时间」只应由 `record_capture`（真实剪贴板事件）推进。
///
/// 记录一次显式复制（使用次数）。
/// 只累加 `copy_count`，**不更新 `last_seen_at`**：列表按 `last_seen_at` 排序，
/// 复制旧条目若同时刷新时间，会让它立刻跳到列表顶部，用户正在浏览的位置随之丢失。
pub fn bump_copy(db: &Db, item_id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE clipboard_items SET copy_count = copy_count + 1 WHERE id = ?1",
            params![item_id],
        )?;
        Ok(())
    })
}

/// 手动编辑标题：`title` 非空时设为 manual（此后自动规则与去重都不再覆盖）；
/// 传空串表示清除手动标题，按现有内容重新生成 auto 标题。
pub fn rename_item(db: &Db, item_id: &str, title: &str) -> AppResult<ClipboardItem> {
    let trimmed = title.trim();
    let (new_title, source) = if trimmed.is_empty() {
        let item = get_item(db, item_id)?;
        // 与采集入库一致：标题只从净化后的 HTML 提取，避免把 <script>/样式
        // 文本当成正文标题。
        let safe_html = engine::sanitize_html(&item.html);
        let regen = engine::make_title(
            &item.kind,
            &item.text,
            &safe_html,
            &item.file_paths,
            item.image_width,
            item.image_height,
        );
        (regen, "auto")
    } else {
        (engine::truncate_chars(trimmed, 80), "manual")
    };
    let stored_title = secure::encrypt_for_write(
        db,
        Settings::load_clipboard(db)
            .settings
            .clipboard_encrypt_history,
        &secure::item_field_aad(item_id, "title"),
        &new_title,
    )?;
    let n = db.with_conn(|conn| {
        Ok(conn.execute(
            "UPDATE clipboard_items SET title = ?1, title_source = ?2 WHERE id = ?3",
            params![stored_title, source, item_id],
        )?)
    })?;
    if n == 0 {
        return Err(AppError::NotFound("剪贴板条目不存在".into()));
    }
    get_item(db, item_id)
}

/// 按传入顺序批量读取条目（多选批量复制/粘贴用）；不存在的 id 跳过。
pub fn get_items_by_ids(db: &Db, ids: &[String]) -> AppResult<Vec<ClipboardItem>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    // 去重保持首次顺序，避免同一条目重复写入剪贴板
    let mut unique: Vec<&String> = Vec::new();
    for id in ids {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    let ph = placeholders(unique.len());
    let sql = format!("SELECT {ITEM_FIELDS} FROM clipboard_items i WHERE i.id IN ({ph})");
    let map: std::collections::HashMap<String, ClipboardItem> = db.with_conn(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params_from_iter(unique.iter().map(|s| s.to_string())),
            map_item,
        )?;
        let mut m = std::collections::HashMap::new();
        for r in rows {
            let item = r?;
            m.insert(item.id.clone(), item);
        }
        Ok(m)
    })?;
    Ok(unique
        .into_iter()
        .filter_map(|id| map.get(id.as_str()).cloned())
        .collect())
}

/// 固定多选粘贴计划的顺序和总数：失效项仍入计划，由执行器记录 skipped，不能静默裁剪。
pub fn prepare_paste_selection(db: &Db, ids: &[String]) -> AppResult<Vec<String>> {
    if ids.is_empty() || ids.len() > 1000 || ids.iter().any(|id| id.is_empty() || id.len() > 128) {
        return Err(AppError::Validation(
            "逐项粘贴需要 1–1000 个有效条目标识".into(),
        ));
    }
    let mut seen = HashSet::new();
    let selected: Vec<String> = ids
        .iter()
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect();
    if get_items_by_ids(db, &selected)?.is_empty() {
        return Err(AppError::Validation("所选条目不存在或已删除".into()));
    }
    Ok(selected)
}

pub fn toggle_item_flag(db: &Db, item_id: &str, flag: &str) -> AppResult<ClipboardItem> {
    let column = match flag {
        "favorite" => "favorite",
        "pinned" => "pinned",
        _ => return Err(AppError::Validation("未知标记".into())),
    };
    db.with_conn(|conn| {
        conn.execute(
            &format!("UPDATE clipboard_items SET {column} = 1 - {column} WHERE id = ?1"),
            params![item_id],
        )?;
        Ok(())
    })?;
    get_item(db, item_id)
}

pub fn toggle_group_flag(db: &Db, group_id: &str, flag: &str) -> AppResult<ClipboardGroup> {
    let column = match flag {
        "favorite" => "favorite",
        "pinned" => "pinned",
        _ => return Err(AppError::Validation("未知标记".into())),
    };
    db.with_conn(|conn| {
        conn.execute(
            &format!("UPDATE clipboard_groups SET {column} = 1 - {column}, updated_at = ?1 WHERE id = ?2"),
            params![crate::agents::now_iso(), group_id],
        )?;
        Ok(())
    })?;
    get_group(db, group_id)
}
