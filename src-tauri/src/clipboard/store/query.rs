//! 剪贴板持久化：query 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 行映射内的字段解密：失败转换成 rusqlite 错误，让查询整体 fail-closed，
/// 绝不把密文当正文返回给界面。AAD 绑定条目 UUID 与字段名。
pub(crate) fn decrypt_item_field(item_id: &str, field: &str, raw: String) -> rusqlite::Result<String> {
    decrypt_item_field_app(item_id, field, raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Text,
            Box::new(e),
        )
    })
}

/// 非行映射路径（自动分组、来源聚合、关联标签）使用的同源解密。
pub(crate) fn decrypt_item_field_app(item_id: &str, field: &str, raw: String) -> AppResult<String> {
    secure::decrypt_if_encrypted(&secure::item_field_aad(item_id, field), &raw)
}

pub(crate) fn map_item(row: &Row<'_>) -> rusqlite::Result<ClipboardItem> {
    let id: String = row.get(0)?;
    // 正文、HTML 与可检索元数据可能是密文（ADR-0012）：按条目 UUID 绑定的 AAD 解密；
    // 迁移前的明文没有前缀，原样返回。`preview` 已随本批加密，列表与搜索都走解密结果。
    let text = decrypt_item_field(&id, "text", row.get::<_, String>(2)?)?;
    let html = decrypt_item_field(&id, "html", row.get::<_, String>(3)?)?;
    let raw_paths: String = decrypt_item_field(&id, "file_paths", row.get(12)?)?;
    Ok(ClipboardItem {
        id: id.clone(),
        kind: row.get(1)?,
        text,
        html,
        preview: decrypt_item_field(&id, "preview", row.get(4)?)?,
        title: decrypt_item_field(&id, "title", row.get(5)?)?,
        title_source: row.get(6)?,
        byte_size: row.get(7)?,
        source_app: decrypt_item_field(&id, "source_app", row.get(8)?)?,
        source_title: decrypt_item_field(&id, "source_title", row.get(9)?)?,
        image_width: row.get::<_, Option<i64>>(10)?.map(|v| v.max(0) as u32),
        image_height: row.get::<_, Option<i64>>(11)?.map(|v| v.max(0) as u32),
        file_paths: serde_json::from_str(&raw_paths).unwrap_or_default(),
        favorite: row.get::<_, i64>(13)? != 0,
        pinned: row.get::<_, i64>(14)? != 0,
        copy_count: row.get(15)?,
        created_at: row.get(16)?,
        last_seen_at: row.get(17)?,
        has_image: row.get::<_, i64>(18)? != 0,
        has_thumb: row.get::<_, i64>(19)? != 0,
        source_kind: row.get(20)?,
    })
}

pub(crate) fn map_page_item(row: &Row<'_>) -> rusqlite::Result<ClipboardItem> {
    map_page_item_at(row, 0)
}

/// `offset` 用于在查询前额外选择分组 id 等列（封面查询）。
pub(crate) fn map_page_item_at(row: &Row<'_>, offset: usize) -> rusqlite::Result<ClipboardItem> {
    let id: String = row.get(offset)?;
    let kind: String = row.get(offset + 1)?;
    let preview: String = decrypt_item_field(&id, "preview", row.get(offset + 2)?)?;
    let raw_paths: String = decrypt_item_field(&id, "file_paths", row.get(offset + 10)?)?;
    // 分页不读正文：文本类回填 preview（与列表接口同一压缩协议）；
    // 图片的 preview 只是尺寸描述（「图片 1476×1198」），不是文字正文，
    // 写进 text 会凭空造出一条假正文。分页路径没有正文可回填，图片保持空串。
    let text = if kind == KIND_IMAGE {
        String::new()
    } else {
        preview.clone()
    };
    Ok(ClipboardItem {
        id: id.clone(),
        kind,
        text,
        html: String::new(),
        preview,
        title: decrypt_item_field(&id, "title", row.get(offset + 3)?)?,
        title_source: row.get(offset + 4)?,
        byte_size: row.get(offset + 5)?,
        source_app: decrypt_item_field(&id, "source_app", row.get(offset + 6)?)?,
        source_title: decrypt_item_field(&id, "source_title", row.get(offset + 7)?)?,
        image_width: row
            .get::<_, Option<i64>>(offset + 8)?
            .map(|v| v.max(0) as u32),
        image_height: row
            .get::<_, Option<i64>>(offset + 9)?
            .map(|v| v.max(0) as u32),
        file_paths: serde_json::from_str(&raw_paths).unwrap_or_default(),
        favorite: row.get::<_, i64>(offset + 11)? != 0,
        pinned: row.get::<_, i64>(offset + 12)? != 0,
        copy_count: row.get(offset + 13)?,
        created_at: row.get(offset + 14)?,
        last_seen_at: row.get(offset + 15)?,
        has_image: row.get::<_, i64>(offset + 16)? != 0,
        has_thumb: row.get::<_, i64>(offset + 17)? != 0,
        source_kind: row.get(offset + 18)?,
    })
}

pub(crate) fn map_group(row: &Row<'_>) -> rusqlite::Result<ClipboardGroup> {
    let preview_item_id: String = row.get(12)?;
    let raw_preview: String = row.get(11)?;
    let preview = if preview_item_id.is_empty() {
        raw_preview
    } else {
        decrypt_item_field(&preview_item_id, "preview", raw_preview)?
    };
    Ok(ClipboardGroup {
        id: row.get(0)?,
        name: row.get(1)?,
        mode: row.get(2)?,
        status: row.get(3)?,
        favorite: row.get::<_, i64>(4)? != 0,
        pinned: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        closed_at: row.get(8)?,
        item_count: row.get(9)?,
        image_count: row.get(10)?,
        preview,
        kind_counts: GroupKindCounts::default(),
        cover_items: Vec::new(),
        items: Vec::new(),
    })
}

/// 为分组列表批量补充类型计数与封面（两次批量查询，避免 N+1）。
///
/// 只读取轻量元数据：封面最多每组 3 张图片，且不读取正文与原图字节。
pub(crate) fn enrich_groups(conn: &Connection, groups: &mut [ClipboardGroup]) -> AppResult<()> {
    if groups.is_empty() {
        return Ok(());
    }
    let ids: Vec<String> = groups.iter().map(|g| g.id.clone()).collect();
    let placeholders = std::iter::repeat("?")
        .take(ids.len())
        .collect::<Vec<_>>()
        .join(",");
    let args: Vec<Value> = ids.iter().cloned().map(Value::Text).collect();

    let mut stmt = conn.prepare(&format!(
        "SELECT gi.group_id, i.kind, COUNT(*) FROM clipboard_group_items gi
         JOIN clipboard_items i ON i.id = gi.item_id
         WHERE gi.group_id IN ({placeholders}) GROUP BY gi.group_id, i.kind"
    ))?;
    let rows = stmt.query_map(params_from_iter(args.iter()), |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;
    let mut counts: std::collections::HashMap<String, GroupKindCounts> = Default::default();
    for r in rows {
        let (gid, kind, n) = r?;
        let entry = counts.entry(gid).or_default();
        match kind.as_str() {
            KIND_IMAGE => entry.image = n,
            "html" => entry.html = n,
            KIND_URL => entry.url = n,
            KIND_FILES => entry.files = n,
            _ => entry.text += n,
        }
    }
    for g in groups.iter_mut() {
        if let Some(c) = counts.remove(&g.id) {
            g.kind_counts = c;
        }
    }

    // 每组最多 3 张封面：窗口函数在 SQL 阶段限制，避免把大组的所有图片元数据带回来。
    // 外层显式按 group_id + position 排序：封面数组按查询返回顺序累积，
    // 不依赖 SQLite 的扫描/窗口计划恰好返回有序行。
    let mut stmt = conn.prepare(&format!(
        "SELECT x.group_id, {PAGE_ITEM_FIELDS} FROM (
           SELECT gi.group_id, gi.item_id, gi.position,
             ROW_NUMBER() OVER (PARTITION BY gi.group_id ORDER BY gi.position) AS rn
           FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
           WHERE gi.group_id IN ({placeholders}) AND i.kind = 'image'
         ) x JOIN clipboard_items i ON i.id = x.item_id
         WHERE x.rn <= 3
         ORDER BY x.group_id, x.position, x.rn"
    ))?;
    let rows = stmt.query_map(params_from_iter(args.iter()), |r| {
        Ok((r.get::<_, String>(0)?, map_page_item_at(r, 1)?))
    })?;
    let mut covers: std::collections::HashMap<String, Vec<ClipboardItem>> = Default::default();
    for r in rows {
        let (gid, item) = r?;
        covers.entry(gid).or_default().push(item);
    }
    for g in groups.iter_mut() {
        if let Some(c) = covers.remove(&g.id) {
            g.cover_items = c;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFilter {
    pub kind: Option<String>,
    pub search: Option<String>,
    pub favorite: bool,
    pub group_id: Option<String>,
    pub task_id: Option<String>,
    /// 项目关联筛选：`Some(id)` 只返回直接关联该项目、或属于该项目关联分组的条目。
    /// 关联只表示「项目引用了这份内容」，不改变归属，也不构成访问授权。
    #[serde(default)]
    pub project_id: Option<String>,
    /// true = 只返回未关联任何项目的条目/分组；与 `project_id` 同时传时以前者为准。
    #[serde(default)]
    pub project_unlinked: bool,
    /// 精确匹配 `source_app`（保留原始进程标识，展示名由前端换算）。
    pub source_app: Option<String>,
    /// 最近 N 天；0/None 表示不限。用 `last_seen_at` 判定，不扫描正文。
    pub recent_days: Option<i64>,
    /// `recent`（默认，按采集/最近记录时间）或 `most_used`（按使用次数）。
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub(crate) fn item_filters(filter: &ClipboardFilter) -> (String, Vec<Value>) {
    let mut sql = String::from(" WHERE 1=1");
    let mut args: Vec<Value> = Vec::new();    if let Some(kind) = filter
        .kind
        .as_deref()
        .filter(|k| !k.is_empty() && *k != "all")
    {
        sql.push_str(" AND i.kind = ?");
        args.push(Value::Text(kind.into()));
    }
    if filter.favorite {
        sql.push_str(" AND i.favorite = 1");
    }
    if let Some(days) = filter.recent_days.filter(|d| *d > 0) {
        // `last_seen_at` 统一为 RFC3339；边界用与写入相同的时间格式，
        // 避免 SQLite 的 `datetime('now')`（空格分隔）与存储格式不可比。
        let cutoff = (Utc::now() - Duration::days(days.min(3650))).to_rfc3339();
        sql.push_str(" AND i.last_seen_at >= ?");
        args.push(Value::Text(cutoff));
    }
    if let Some(group) = filter.group_id.as_deref().filter(|g| !g.is_empty()) {
        sql.push_str(" AND EXISTS(SELECT 1 FROM clipboard_group_items gi WHERE gi.group_id = ? AND gi.item_id = i.id)");
        args.push(Value::Text(group.into()));
    }
    if let Some(task) = filter.task_id.as_deref().filter(|t| !t.is_empty()) {
        sql.push_str(
            " AND (EXISTS(SELECT 1 FROM clipboard_task_links lt WHERE lt.task_id = ? AND lt.target_type = 'item' AND lt.target_id = i.id)
                OR EXISTS(SELECT 1 FROM clipboard_task_links lt JOIN clipboard_group_items gi ON gi.group_id = lt.target_id
                          WHERE lt.task_id = ? AND lt.target_type = 'group' AND gi.item_id = i.id))",
        );
        args.push(Value::Text(task.into()));
        args.push(Value::Text(task.into()));
    }
    if let Some(project) = filter.project_id.as_deref().filter(|p| !p.is_empty()) {
        // 直接关联条目，或属于已关联该项目的分组：EXISTS 子查询不会放大行数，天然去重。
        sql.push_str(
            " AND (EXISTS(SELECT 1 FROM clipboard_item_project_links lp WHERE lp.project_id = ? AND lp.item_id = i.id)
                OR EXISTS(SELECT 1 FROM clipboard_group_project_links lg JOIN clipboard_group_items gi ON gi.group_id = lg.group_id
                          WHERE lg.project_id = ? AND gi.item_id = i.id))",
        );
        args.push(Value::Text(project.into()));
        args.push(Value::Text(project.into()));
    } else if filter.project_unlinked {
        sql.push_str(
            " AND NOT EXISTS(SELECT 1 FROM clipboard_item_project_links lp WHERE lp.item_id = i.id)
                AND NOT EXISTS(SELECT 1 FROM clipboard_group_project_links lg JOIN clipboard_group_items gi ON gi.group_id = lg.group_id
                          WHERE gi.item_id = i.id)",
        );
    }
    (sql, args)
}

/// 搜索/来源筛选在 SQL 侧失效（字段已加密）后，最多一次扫描的条目上限。
/// 固定 5000 条（按当前排序取最新/最常用），兼顾 50k 上限配置下的交互延迟；
/// 超出部分不参与解密搜索，该边界在 ADR §14 明确登记。
pub(crate) const POST_FILTER_SCAN_LIMIT: i64 = 5000;
/// 分组搜索时参与筛选的组上限（分组数量远小于条目上限）。
pub(crate) const GROUP_SEARCH_SCAN_LIMIT: i64 = 500;

/// 搜索与来源筛选都需要解密后才能比较；其余筛选仍由 SQL 先缩小范围。
pub(crate) fn has_post_filter(filter: &ClipboardFilter) -> bool {
    filter
        .search
        .as_deref()
        .map(str::trim)
        .is_some_and(|q| !q.is_empty())
        || filter
            .source_app
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

pub(crate) fn item_order(filter: &ClipboardFilter) -> &'static str {
    if filter.sort.as_deref() == Some("most_used") {
        // 置顶永远优先；其余按使用次数，同次数再用最近记录稳定排序。
        "i.pinned DESC, i.copy_count DESC, i.last_seen_at DESC"
    } else {
        "i.pinned DESC, i.last_seen_at DESC"
    }
}

/// 解密后比较：只读取分页字段（preview/title/source_*/file_paths），不加载大正文。
pub(crate) fn item_matches_search(item: &ClipboardItem, needle: &str) -> bool {
    let lower = needle.to_lowercase();
    item.preview.to_lowercase().contains(&lower)
        || item.title.to_lowercase().contains(&lower)
        || item.source_app.to_lowercase().contains(&lower)
        || item.source_title.to_lowercase().contains(&lower)
        || item
            .file_paths
            .iter()
            .any(|path| path.to_lowercase().contains(&lower))
}

/// 按 SQL 的既有排序读取候选页字段，再在 Rust 内解密过滤来源与搜索词。
pub(crate) fn scan_filtered_items(db: &Db, filter: &ClipboardFilter) -> AppResult<Vec<ClipboardItem>> {
    let mut base = filter.clone();
    base.search = None;
    base.source_app = None;
    let (where_sql, args) = item_filters(&base);
    let sql = format!(
        "SELECT {PAGE_ITEM_FIELDS} FROM clipboard_items i{where_sql}
         ORDER BY {} LIMIT {POST_FILTER_SCAN_LIMIT}",
        item_order(filter)
    );
    let mut items = db.with_conn(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), map_page_item)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })?;
    if let Some(source) = filter
        .source_app
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        items.retain(|item| item.source_app.eq_ignore_ascii_case(source));
    }
    if let Some(q) = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
    {
        items.retain(|item| item_matches_search(item, q));
    }
    Ok(items)
}

pub(crate) fn paginate_items(items: Vec<ClipboardItem>, filter: &ClipboardFilter) -> Vec<ClipboardItem> {
    let offset = filter.offset.unwrap_or(0).max(0) as usize;
    let limit = filter.limit.unwrap_or(80).clamp(1, 200) as usize;
    items.into_iter().skip(offset).take(limit).collect()
}

pub fn list_items(db: &Db, filter: &ClipboardFilter) -> AppResult<Vec<ClipboardItem>> {
    if has_post_filter(filter) {
        return Ok(paginate_items(scan_filtered_items(db, filter)?, filter));
    }
    let (where_sql, mut args) = item_filters(filter);
    let sql = format!(
        "SELECT {ITEM_FIELDS} FROM clipboard_items i{where_sql} ORDER BY {} LIMIT ? OFFSET ?",
        item_order(filter)
    );
    args.push(Value::Integer(filter.limit.unwrap_or(80).clamp(1, 200)));
    args.push(Value::Integer(filter.offset.unwrap_or(0).max(0)));
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), map_item)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

pub fn count_items(db: &Db, filter: &ClipboardFilter) -> AppResult<i64> {
    if has_post_filter(filter) {
        return Ok(scan_filtered_items(db, filter)?.len() as i64);
    }
    let (where_sql, args) = item_filters(filter);
    let sql = format!("SELECT COUNT(*) FROM clipboard_items i{where_sql}");
    db.with_conn(|conn| {
        let n: i64 = conn.query_row(&sql, params_from_iter(args.iter()), |r| r.get(0))?;
        Ok(n)
    })
}

/// 来源应用筛选的可选项：按条目数降序，排除空来源。
///
/// Windows 进程标识大小写不稳定（`explorer.exe` / `Explorer.exe`），这里按
/// `LOWER(TRIM(source_app))` 聚合，取一个原始拼写作为展示键；筛选端用
/// `COLLATE NOCASE` 精确匹配，避免下拉出现两个同名来源。
/// 这是 `source_app` 的小型聚合查询（最多 50 项），不把整库历史拉到前端；
/// 当前没有 `source_app` 索引，但剪贴板上限为 5000 条，分组聚合成本可控。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSourceOption {
    pub app: String,
    pub count: i64,
}

pub fn list_source_apps(db: &Db, limit: i64) -> AppResult<Vec<ClipboardSourceOption>> {
    let limit = limit.clamp(1, 50);
    // source_app 已加密，无法 SQL GROUP BY：读取 id+app 后按 AAD 解密再聚合。
    // 上限与历史总量一致；空来源在解密后排除。
    let rows: Vec<(String, String)> = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, source_app FROM clipboard_items
             ORDER BY last_seen_at DESC LIMIT 5000",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })?;
    let mut grouped: std::collections::HashMap<String, (String, i64)> = Default::default();
    for (id, raw) in rows {
        let app = decrypt_item_field_app(&id, "source_app", raw)?;
        let app = app.trim();
        if app.is_empty() {
            continue;
        }
        let key = app.to_lowercase();
        grouped
            .entry(key)
            .and_modify(|(_, n)| *n += 1)
            .or_insert_with(|| (app.to_string(), 1));
    }
    let mut out: Vec<ClipboardSourceOption> = grouped
        .into_values()
        .map(|(app, count)| ClipboardSourceOption { app, count })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.app.cmp(&b.app)));
    out.truncate(limit as usize);
    Ok(out)
}


