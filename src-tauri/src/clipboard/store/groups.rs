//! 剪贴板持久化：groups 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub fn list_groups(db: &Db, filter: &ClipboardFilter) -> AppResult<Vec<ClipboardGroup>> {
    list_groups_with_scan(db, filter, None)
}

/// 分组列表；搜索时名称在 Rust 内匹配，成员条目使用已解密扫描结果，
/// 避免对密文 `preview`/`text` 执行必然失败的 SQL LIKE。
pub(crate) fn list_groups_with_scan(
    db: &Db,
    filter: &ClipboardFilter,
    scanned: Option<&[ClipboardItem]>,
) -> AppResult<Vec<ClipboardGroup>> {
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty());
    let owned_scan = if search.is_some() && scanned.is_none() {
        Some(scan_filtered_items(db, filter)?)
    } else {
        None
    };
    let matched = scanned.or(owned_scan.as_deref());
    let mut sql = format!("SELECT {GROUP_FIELDS} FROM clipboard_groups g WHERE 1=1");
    let mut args: Vec<Value> = Vec::new();
    if filter.favorite {
        sql.push_str(" AND g.favorite = 1");
    }
    if let Some(task) = filter.task_id.as_deref().filter(|t| !t.is_empty()) {
        sql.push_str(" AND EXISTS(SELECT 1 FROM clipboard_task_links lt WHERE lt.task_id = ? AND lt.target_type = 'group' AND lt.target_id = g.id)");
        args.push(Value::Text(task.into()));
    }
    if let Some(project) = filter.project_id.as_deref().filter(|p| !p.is_empty()) {
        // 分组级筛选只看分组自身的关联；条目级关联由条目列表负责，两者不互相冒充。
        sql.push_str(" AND EXISTS(SELECT 1 FROM clipboard_group_project_links lg WHERE lg.project_id = ? AND lg.group_id = g.id)");
        args.push(Value::Text(project.into()));
    } else if filter.project_unlinked {
        sql.push_str(" AND NOT EXISTS(SELECT 1 FROM clipboard_group_project_links lg WHERE lg.group_id = g.id)");
    }
    if let Some(group) = filter.group_id.as_deref().filter(|g| !g.is_empty()) {
        sql.push_str(" AND g.id = ?");
        args.push(Value::Text(group.into()));
    }
    sql.push_str(" ORDER BY g.pinned DESC, g.updated_at DESC LIMIT ?");
    args.push(Value::Integer(if search.is_some() {
        GROUP_SEARCH_SCAN_LIMIT
    } else {
        filter.limit.unwrap_or(100).clamp(1, 200)
    }));
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), map_group)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        if let (Some(q), Some(items)) = (search, matched) {
            let needle = q.to_lowercase();
            let ids: HashSet<&str> = items.iter().map(|i| i.id.as_str()).collect();
            let mut member_of_match: HashSet<String> = HashSet::new();
            let mut stmt =
                conn.prepare("SELECT group_id, item_id FROM clipboard_group_items")?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (group_id, item_id) = row?;
                if ids.contains(item_id.as_str()) {
                    member_of_match.insert(group_id);
                }
            }
            out.retain(|g| g.name.to_lowercase().contains(&needle) || member_of_match.contains(&g.id));
            out.truncate(filter.limit.unwrap_or(100).clamp(1, 200) as usize);
        }
        enrich_groups(conn, &mut out)?;
        Ok(out)
    })
}

pub fn get_group(db: &Db, group_id: &str) -> AppResult<ClipboardGroup> {
    db.with_conn(|conn| {
        let mut group = conn
            .query_row(
                &format!("SELECT {GROUP_FIELDS} FROM clipboard_groups g WHERE g.id = ?1"),
                params![group_id],
                map_group,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("分组不存在".into()))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {ITEM_FIELDS} FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
             WHERE gi.group_id = ?1 ORDER BY gi.position"
        ))?;
        let rows = stmt.query_map(params![group_id], map_item)?;
        for r in rows {
            let item: ClipboardItem = r?;
            group.kind_counts.add(&item.kind);
            if item.kind == KIND_IMAGE && group.cover_items.len() < 3 {
                // 封面同样不制造假正文：只保留采集时真实存在的附带文本，
                // preview（尺寸描述）留在 preview 字段里独立保存。
                group.cover_items.push(engine::compact_item(&item));
            }
            group.items.push(item);
        }
        Ok(group)
    })
}

/// Lite 分组分页的 limit 上限与默认值（单次读取与 IPC 载荷有界）。
pub const GROUP_PAGE_MAX_LIMIT: i64 = 50;
pub const GROUP_PAGE_DEFAULT_LIMIT: i64 = 20;

/// 组内容版本（计数 + 组更新时间 + 组内最近加入/最近出现时间）。
///
/// `get_group_page` 与 `get_group_item_position` 共用同一公式，保证两个接口返回的
/// revision 不漂移（前端用 revision 对比判断「定位期间内容是否又变了」）。
/// 公式与字段顺序是前端缓存键的一部分，不得改动；只做一次有界聚合，不引入新表。
pub(crate) fn group_revision(
    conn: &Connection,
    group_id: &str,
    item_count: i64,
    image_count: i64,
    updated_at: &str,
) -> AppResult<String> {
    let (max_added, max_seen): (String, String) = conn.query_row(
        "SELECT COALESCE(MAX(gi.added_at), ''), COALESCE(MAX(i.last_seen_at), '')
         FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
         WHERE gi.group_id = ?1",
        params![group_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(format!(
        "{}:{}:{}:{}:{}",
        item_count, image_count, updated_at, max_added, max_seen
    ))
}

/// 有界分组分页：SQL 阶段按 `position` 排序、可选只取图片、再 LIMIT/OFFSET。
///
/// 与 `get_group` 的差异：
/// - 不读取 `text`/`html`，条目只带列表/缩略图字段；
/// - `total_count`/`image_count` 用分组聚合列，不受 LIMIT 影响；
/// - `limit` 超过 `GROUP_PAGE_MAX_LIMIT` 时截断（不报错），并返回实际生效值；
/// - 新增 `revision` 供前端按「组 + 分页 + imagesOnly + 内容版本」组成缓存键。
///
/// 兼容性：`get_group` 与整组复制（`clipboard_copy_group_rich` / `..._files` 走 `get_group`）
/// 保持原样，不受这里的 LIMIT 影响；复制路径不经过本函数。
pub fn get_group_page(
    db: &Db,
    group_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    images_only: bool,
) -> AppResult<ClipboardGroupPage> {
    let limit = limit
        .unwrap_or(GROUP_PAGE_DEFAULT_LIMIT)
        .clamp(1, GROUP_PAGE_MAX_LIMIT);
    let offset = offset.unwrap_or(0).max(0);
    db.with_conn(|conn| {
        let group = conn
            .query_row(
                &format!("SELECT {GROUP_FIELDS} FROM clipboard_groups g WHERE g.id = ?1"),
                params![group_id],
                map_group,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("分组不存在".into()))?;
        let mut sql = format!(
            "SELECT {PAGE_ITEM_FIELDS} FROM clipboard_group_items gi
             JOIN clipboard_items i ON i.id = gi.item_id
             WHERE gi.group_id = ?1"
        );
        if images_only {
            sql.push_str(" AND i.kind = 'image'");
        }
        // 顺序与 get_group 完全一致，分页不得打乱组内位置。
        sql.push_str(" ORDER BY gi.position LIMIT ?2 OFFSET ?3");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![group_id, limit, offset], map_page_item)?;
        let mut items = Vec::with_capacity(limit as usize);
        for r in rows {
            items.push(r?);
        }
        // 版本号：与 get_group_item_position 共用同一公式，避免两处 revision 漂移。
        let revision = group_revision(
            conn,
            group_id,
            group.item_count,
            group.image_count,
            &group.updated_at,
        )?;
        Ok(ClipboardGroupPage {
            group_id: group.id.clone(),
            items,
            total_count: group.item_count,
            image_count: group.image_count,
            offset,
            limit,
            revision,
        })
    })
}

/// 组内条目定位：返回指定条目在组内「图片条目」中的 0-based 序位。
///
/// 供 Lite 原图预览在组内容变化后按图片 ID 恢复身份（而不是按旧序号回退显示另一张图）：
/// - 组不存在 → `AppError::NotFound`，与 `get_group_page` 一致（前端据此退出预览）；
/// - 条目不在组内或不是图片 → `found=false, index=None`，不报错；
/// - 定位只做两条有界查询（序位 + 前序图片计数），不加载整组；
/// - `revision` 与 `get_group_page` 共用同一公式。
pub fn get_group_item_position(
    db: &Db,
    group_id: &str,
    item_id: &str,
) -> AppResult<ClipboardGroupItemPosition> {
    db.with_conn(|conn| {
        let group = conn
            .query_row(
                &format!("SELECT {GROUP_FIELDS} FROM clipboard_groups g WHERE g.id = ?1"),
                params![group_id],
                map_group,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("分组不存在".into()))?;
        // 该条目在组内的 position；kind='image' 过滤保证只对图片条目给出序位。
        let position: Option<i64> = conn
            .query_row(
                "SELECT gi.position FROM clipboard_group_items gi
                 JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = ?1 AND gi.item_id = ?2 AND i.kind = 'image'",
                params![group_id, item_id],
                |r| r.get(0),
            )
            .optional()?;
        let index = match position {
            // 图片序位 = 组内排在它前面的图片条目数，与 get_group_page 的
            // imagesOnly 过滤 + position 排序完全一致。
            Some(pos) => {
                let before: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM clipboard_group_items gj
                     JOIN clipboard_items j ON j.id = gj.item_id
                     WHERE gj.group_id = ?1 AND j.kind = 'image' AND gj.position < ?2",
                    params![group_id, pos],
                    |r| r.get(0),
                )?;
                Some(before)
            }
            None => None,
        };
        let revision = group_revision(
            conn,
            group_id,
            group.item_count,
            group.image_count,
            &group.updated_at,
        )?;
        Ok(ClipboardGroupItemPosition {
            found: index.is_some(),
            index,
            image_count: group.image_count,
            total_count: group.item_count,
            revision,
        })
    })
}

pub fn get_item(db: &Db, item_id: &str) -> AppResult<ClipboardItem> {
    db.with_conn(|conn| {
        conn.query_row(
            &format!("SELECT {ITEM_FIELDS} FROM clipboard_items i WHERE i.id = ?1"),
            params![item_id],
            map_item,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("剪贴板条目不存在".into()))
    })
}

pub fn stats(db: &Db, settings: &Settings) -> AppResult<ClipboardStats> {
    db.with_conn(|conn| {
        let (items, images, files, favorites, protected_items, bytes): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = conn.query_row(
            "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN kind = 'image' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN kind = 'files' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(favorite), 0),
                COALESCE(SUM(CASE WHEN favorite = 1 OR pinned = 1 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(byte_size), 0)
             FROM clipboard_items",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )?;
        let groups: i64 =
            conn.query_row("SELECT COUNT(*) FROM clipboard_groups", [], |r| r.get(0))?;
        let asset_bytes: i64 = conn.query_row(
            "SELECT COALESCE(SUM(byte_size), 0) FROM clipboard_assets",
            [],
            |r| r.get(0),
        )?;
        Ok(ClipboardStats {
            items,
            groups,
            images,
            files,
            favorites,
            protected_items,
            bytes,
            asset_bytes,
            max_items: settings.clipboard_max_items as i64,
            max_storage_bytes: settings.clipboard_max_storage_mb as i64 * 1024 * 1024,
            enabled: settings.clipboard_enabled,
            paused: settings.clipboard_paused,
            auto_group: settings.clipboard_auto_group,
        })
    })
}

pub fn view(db: &Db, filter: &ClipboardFilter, settings: &Settings) -> AppResult<ClipboardView> {
    // 搜索/来源筛选只能解密后比较：一次扫描同时供条目分页、总数与分组搜索，
    // 避免同一请求重复扫描、重复解密。
    let scanned = if has_post_filter(filter) {
        Some(scan_filtered_items(db, filter)?)
    } else {
        None
    };
    let total_items = match &scanned {
        Some(items) => items.len() as i64,
        None => count_items(db, filter)?,
    };
    let groups = list_groups_with_scan(db, filter, scanned.as_deref())?;
    let items = match scanned {
        Some(items) => paginate_items(items, filter),
        None => list_items(db, filter)?,
    };
    Ok(ClipboardView {
        items,
        groups,
        stats: stats(db, settings)?,
        total_items,
    })
}

// ── 资产文件 ────────────────────────────────────────────────

