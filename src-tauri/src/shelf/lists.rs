//! 列表、统计与分组。

use std::collections::HashMap;

use super::*;

// 分区名称 / 图标 / 颜色校验已提取到中立模块 `crate::grouping`（浏览器分区共用）。
// 这里保留同名导出，既有调用点（`shelf::state`、命令层）无需改动。
pub use crate::grouping::{
    validate_group_name, validate_group_visuals, GROUP_COLORS, GROUP_ICONS,
};

// ── 列表 / 统计 ─────────────────────────────────────────────

#[derive(Debug, Default, Clone)]
pub struct ListFilter {
    pub search: Option<String>,
    /// "all" | kind 值
    pub kind: String,
    /// "all" | 分组 id | "none"
    pub group_id: String,
    pub favorite_only: bool,
    pub limit: i64,
    pub offset: i64,
    /// ""/"default" = 置顶优先（完整暂存架）；"recent" = 纯按创建时间倒序（胶囊最近暂存）
    pub sort: String,
}

pub fn list(db: &Db, filter: &ListFilter) -> AppResult<ShelfPage> {
    let mut wheres: Vec<String> = Vec::new();
    let mut bind_values: Vec<String> = Vec::new();
    if let Some(term) = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        wheres.push(
            "(display_name LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')"
                .into(),
        );
        let pat = escape_like(term);
        bind_values.push(pat.clone());
        bind_values.push(pat.clone());
        bind_values.push(pat);
    }
    if filter.kind != "all" && !filter.kind.is_empty() {
        // "files" 语义：非文件夹条目（文件 / 图片 / 链接 / 文本）；文件夹固定走固定文件夹区。
        match filter.kind.as_str() {
            "files" => wheres.push("kind <> 'folder'".into()),
            other => {
                wheres.push("kind = ?".into());
                bind_values.push(other.to_string());
            }
        }
    }
    match filter.group_id.as_str() {
        "all" | "" => {}
        "none" => wheres.push("group_id IS NULL".into()),
        gid => {
            wheres.push("group_id = ?".into());
            bind_values.push(gid.to_string());
        }
    }
    if filter.favorite_only {
        wheres.push("favorite = 1".into());
    }
    let where_sql = if wheres.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", wheres.join(" AND "))
    };
    let limit = filter.limit.clamp(1, 500);
    let offset = filter.offset.max(0);
    // 排序是显式契约：默认保持完整暂存架「置顶优先」；
    // recent 只按创建时间，置顶不能把刚添加的普通条目挤出最近列表。
    let order_sql = match filter.sort.as_str() {
        "" | "default" => "pinned DESC, created_at DESC, id DESC",
        "recent" => "created_at DESC, id DESC",
        other => {
            return Err(AppError::Validation(format!("未知的暂存列表排序: {other}")));
        }
    };

    // content 参与 LIKE 但不返回列表（大文本不进前端内存）
    let sql = format!(
        "SELECT {ITEM_COLS} FROM shelf_items {where_sql} \
         ORDER BY {order_sql} LIMIT {limit} OFFSET {offset}"
    );
    let count_sql = format!("SELECT COUNT(*) FROM shelf_items {where_sql}");
    db.with_read(|conn| {
        let total: i64 = {
            let mut stmt = conn.prepare(&count_sql)?;
            stmt.query_row(rusqlite::params_from_iter(bind_values.iter()), |r| r.get(0))?
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(bind_values.iter()), |row| {
            item_from_row(row)
        })?;
        let mut items = Vec::new();
        for r in rows {
            items.push(r?);
        }
        Ok(ShelfPage { items, total })
    })
}

pub fn stats(db: &Db, root: &Path) -> AppResult<ShelfStats> {
    let settings = Settings::load(db).unwrap_or_default();
    db.with_read(|conn| {
        let (total, file_count, image_count, folder_count, link_count, text_count, managed_bytes) =
            conn.query_row(
                "SELECT COUNT(*), \
                        SUM(kind='file'), SUM(kind='image'), SUM(kind='folder'), \
                        SUM(kind='link'), SUM(kind='text'), \
                        COALESCE(SUM(CASE WHEN storage_mode='managed' THEN byte_size ELSE 0 END),0) \
                 FROM shelf_items",
                [],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                        r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                        r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                        r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                        r.get::<_, i64>(6)?,
                    ))
                },
            )?;
        Ok(ShelfStats {
            total,
            file_count,
            image_count,
            folder_count,
            link_count,
            text_count,
            managed_bytes,
            disk_bytes: dir_size(root),
            quota_mb: settings.shelf_max_storage_mb as i64,
        })
    })
}

/// 未分组区域真实统计：group_id 为 NULL 的全部条目，按是否文件夹拆分计数。
/// 前端未分组看板独立分页，不能从全局第一页 `fileItems` 过滤推算。
pub fn ungrouped_stats(db: &Db) -> AppResult<ShelfGroupCounts> {
    db.with_read(|conn| {
        let (total, file_count, folder_count) = conn.query_row(
            "SELECT COUNT(*), \
                    SUM(kind <> 'folder'), \
                    SUM(kind = 'folder') \
             FROM shelf_items WHERE group_id IS NULL",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                    r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                ))
            },
        )?;
        Ok(ShelfGroupCounts {
            total,
            file_count,
            folder_count,
        })
    })
}

pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            total += dir_size(&entry.path());
        } else {
            total += meta.len();
        }
    }
    total
}

// ── 分组 ────────────────────────────────────────────────────

pub fn list_groups(db: &Db) -> AppResult<Vec<ShelfGroup>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT g.id, g.name, g.builtin, g.sort_order, \
                    (SELECT COUNT(*) FROM shelf_items i WHERE i.group_id = g.id), \
                    g.icon_key, g.color_token, \
                    (SELECT COUNT(*) FROM shelf_items i \
                       WHERE i.group_id = g.id AND i.kind <> 'folder'), \
                    (SELECT COUNT(*) FROM shelf_items i \
                       WHERE i.group_id = g.id AND i.kind = 'folder') \
             FROM shelf_groups g ORDER BY g.sort_order ASC, g.created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ShelfGroup {
                id: r.get(0)?,
                name: r.get(1)?,
                builtin: r.get::<_, i64>(2)? != 0,
                sort_order: r.get(3)?,
                item_count: r.get(4)?,
                icon_key: r.get(5)?,
                color_token: r.get(6)?,
                file_count: r.get(7)?,
                folder_count: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn group_create(db: &Db, name: &str) -> AppResult<ShelfGroup> {
    let name = validate_group_name(name)?;
    let id = uuid::Uuid::new_v4().to_string();
    let created = now_iso();
    // 重名检查 + 位次分配 + 插入放在同一 IMMEDIATE 事务内，避免两个并发创建在各自读
    // 到不重名后各自插入造成重名分区（v121 明确：应用层约束，不建唯一索引）。
    db.with_transaction(|conn| {
        let dup: i64 = conn.query_row(
            "SELECT COUNT(*) FROM shelf_groups WHERE name = ?1 COLLATE NOCASE",
            params![&name],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分组已存在: {name}")));
        }
        let sort: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order),0)+1 FROM shelf_groups",
            [],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT INTO shelf_groups (id, name, builtin, sort_order, icon_key, color_token, created_at) \
             VALUES (?1, ?2, 0, ?3, 'folder', 'neutral', ?4)",
            params![&id, &name, sort, &created],
        )?;
        Ok(ShelfGroup {
            id,
            name,
            builtin: false,
            sort_order: sort,
            item_count: 0,
            icon_key: "folder".into(),
            color_token: "neutral".into(),
            file_count: 0,
            folder_count: 0,
        })
    })
}

pub fn group_rename(db: &Db, id: &str, name: &str) -> AppResult<()> {
    let name = validate_group_name(name)?;
    // 重名检查（排除自身）+ 更新同事务完成，避免检查与写入之间被并发改名绕过。
    db.with_transaction(|conn| {
        let dup: i64 = conn.query_row(
            "SELECT COUNT(*) FROM shelf_groups WHERE name = ?1 COLLATE NOCASE AND id <> ?2",
            params![&name, id],
            |r| r.get(0),
        )?;
        if dup > 0 {
            return Err(AppError::Conflict(format!("分组已存在: {name}")));
        }
        let n = conn.execute(
            "UPDATE shelf_groups SET name = ?1 WHERE id = ?2",
            params![&name, id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("分组不存在: {id}")));
        }
        Ok(())
    })
}

/// 单次批量归组上限：超过时明确拒绝，不静默截断。
pub const MAX_GROUP_ASSIGN: usize = 200;

/// 更新分区外观；不改变名称、位次与条目归属。
pub fn group_update_appearance(
    db: &Db,
    id: &str,
    icon_key: &str,
    color_token: &str,
) -> AppResult<()> {
    let (icon, color) = validate_group_visuals(icon_key, color_token)?;
    let n = db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_groups SET icon_key = ?1, color_token = ?2 WHERE id = ?3",
            params![icon, color, id],
        )
        .map_err(AppError::from)
    })?;
    if n == 0 {
        return Err(AppError::NotFound(format!("分组不存在: {id}")));
    }
    Ok(())
}

/// 完整重排分区：调用方必须提交当前全部分区 id（无重复、无遗漏）。
/// 后端单事务写入 sort_order，避免前端逐条 IPC 造成中间态。
///
/// 默认分区 `shelf-default` 必须固定在第一位：它是删除自定义分区后的条目兜底归属，
/// 拖离第一位属于非法状态，后端独立拒绝（不只靠前端 UI 锁定）。
pub fn group_reorder(db: &Db, ordered_ids: &[String]) -> AppResult<()> {
    db.with_transaction(|conn| {
        let existing: Vec<String> = {
            let mut stmt = conn.prepare("SELECT id FROM shelf_groups")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        crate::grouping::validate_group_order(
            &existing,
            ordered_ids,
            crate::grouping::FirstFixed::MustBe("shelf-default"),
        )?;
        for (index, id) in ordered_ids.iter().enumerate() {
            conn.execute(
                "UPDATE shelf_groups SET sort_order = ?1 WHERE id = ?2",
                params![(index as i64) + 1, id],
            )?;
        }
        Ok(())
    })
}

/// 批量归组（单事务，最多 200 条）。`group_id = None` 表示移到「未分组」。
///
/// 文件夹不参与归组，固定留在「固定文件夹」区；条目已不存在或类型不支持时进入
/// `rejected` 报告，而不是整批失败：混合选择必须明确给出被拒绝项及原因，既不整体
/// 回滚，也不静默忽略。普通文件/图片/链接/文本在单事务内一次性归属，不部分写入。
pub fn group_assign_many(
    db: &Db,
    item_ids: &[String],
    group_id: Option<&str>,
) -> AppResult<GroupAssignReport> {
    if item_ids.is_empty() {
        return Err(AppError::Validation("批量归组至少需要 1 条".into()));
    }
    if item_ids.len() > MAX_GROUP_ASSIGN {
        return Err(AppError::Validation(format!(
            "批量归组最多 {MAX_GROUP_ASSIGN} 条，请分批操作"
        )));
    }
    let mut seen = HashSet::with_capacity(item_ids.len());
    let unique_ids: Vec<String> = item_ids
        .iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .filter(|id| seen.insert(id.clone()))
        .collect();
    if unique_ids.is_empty() {
        return Err(AppError::Validation("批量归组至少需要 1 条".into()));
    }
    let target: Option<String> = match group_id {
        None | Some("") | Some("none") => None,
        Some(id) => {
            let exists: i64 = db.with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM shelf_groups WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })?;
            if exists == 0 {
                return Err(AppError::NotFound(format!("分组不存在: {id}")));
            }
            Some(id.to_string())
        }
    };

    // 先逐条分类：缺失 / 文件夹拒绝 / 可归组。分类结果不写库，写库只针对可归组项。
    let existing: HashMap<String, String> = db.with_read(|conn| {
        let ph = placeholders(unique_ids.len());
        let sql = format!("SELECT id, kind FROM shelf_items WHERE id IN ({ph})");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(unique_ids.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.collect::<rusqlite::Result<HashMap<_, _>>>()
            .map_err(AppError::from)
    })?;

    let mut rejected: Vec<GroupAssignRejection> = Vec::new();
    let mut assigned_ids: Vec<&str> = Vec::new();
    for id in &unique_ids {
        match existing.get(id) {
            None => rejected.push(GroupAssignRejection {
                id: id.clone(),
                reason: "条目不存在或已被删除".into(),
            }),
            Some(kind) if kind == KIND_FOLDER => rejected.push(GroupAssignRejection {
                id: id.clone(),
                reason: "文件夹不参与归组，固定显示在固定文件夹区".into(),
            }),
            Some(_) => assigned_ids.push(id.as_str()),
        }
    }

    let now = now_iso();
    db.with_transaction(|conn| {
        for chunk in assigned_ids.chunks(100) {
            let ph = placeholders(chunk.len());
            let sql =
                format!("UPDATE shelf_items SET group_id = ?1, updated_at = ?2 WHERE id IN ({ph})");
            let mut values: Vec<Box<dyn rusqlite::types::ToSql>> =
                vec![Box::new(target.clone()), Box::new(now.clone())];
            for id in chunk {
                values.push(Box::new((*id).to_string()));
            }
            conn.execute(&sql, params_from_iter(values.iter().map(|v| v.as_ref())))?;
        }
        Ok(())
    })?;

    Ok(GroupAssignReport {
        assigned: assigned_ids.len(),
        rejected,
    })
}

pub fn group_delete(db: &Db, group_id: &str) -> AppResult<()> {
    if group_id == "shelf-default" {
        return Err(AppError::Validation("默认分组不可删除".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let builtin: i64 = tx
            .query_row(
                "SELECT builtin FROM shelf_groups WHERE id = ?1",
                params![group_id],
                |r| r.get(0),
            )
            .map_err(|_| AppError::NotFound(format!("分组不存在: {group_id}")))?;
        if builtin != 0 {
            return Err(AppError::Validation("内置分组不可删除".into()));
        }
        tx.execute(
            "UPDATE shelf_items SET group_id = 'shelf-default' WHERE group_id = ?1",
            params![group_id],
        )?;
        tx.execute("DELETE FROM shelf_groups WHERE id = ?1", params![group_id])?;
        tx.commit()?;
        Ok(())
    })
}
