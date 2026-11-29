//! 剪贴板持久化：capture 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;


/// 识别方式是否是有效快照：只有 `owner`（系统记录的剪贴板所有者）与
/// `foreground`（前台窗口推断）能作为来源写入；`unknown`/空串不构成一次可信采集。
pub(crate) fn source_kind_is_known(kind: &str) -> bool {
    matches!(kind.trim(), "owner" | "foreground")
}

/// 重复内容再次采集时如何更新来源三字段。
///
/// `source_app` / `source_title` / `source_kind` 是**同一次采集的完整快照**：
/// - 新快照可识别（应用已识别且识别方式有效）→ 三字段全部替换为新采集的值，
///   新标题为空时也写入空串，绝不保留与新应用无关的旧标题；
/// - 新快照不可识别（空串或 `unknown`，或识别方式缺失）→ 整体保留旧快照，
///   不用 `unknown` 覆盖已识别应用，也不拼出“新应用 + 旧标题”的混合来源。
pub(crate) fn reconcile_source_snapshot(
    prev: (&str, &str, &str),
    next: (&str, &str, &str),
) -> (String, String, String) {
    let (new_app, new_title, new_kind) = next;
    if source_app_is_known(new_app) && source_kind_is_known(new_kind) {
        return (
            new_app.to_string(),
            new_title.to_string(),
            new_kind.to_string(),
        );
    }
    (prev.0.to_string(), prev.1.to_string(), prev.2.to_string())
}

pub(crate) fn find_by_hash(db: &Db, hash: &str) -> AppResult<Option<ClipboardItem>> {
    db.with_conn(|conn| {
        Ok(conn
            .query_row(
                &format!("SELECT {ITEM_FIELDS} FROM clipboard_items i WHERE i.content_hash = ?1"),
                params![hash],
                map_item,
            )
            .optional()?)
    })
}

pub(crate) struct OpenGroup {
    pub(crate) id: String,
    pub(crate) family: CollectFamily,
    pub(crate) has_image: bool,
    pub(crate) last_at: Option<DateTime<Utc>>,
    pub(crate) item_count: usize,
    pub(crate) last_source_app: Option<String>,
    pub(crate) last_source_known: bool,
    pub(crate) last_image_source_app: Option<String>,
    pub(crate) last_image_source_known: bool,
    pub(crate) name_source: String,
}

/// 当前收集中的自动分组：家族、最后一条内容（任意类型）时间与来源、组内条数。
pub(crate) fn open_group(conn: &Connection) -> AppResult<Option<OpenGroup>> {
    let row: Option<(
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    )> = conn
        .query_row(
            "SELECT g.id,
                (SELECT i.created_at FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id ORDER BY gi.position DESC LIMIT 1) AS last_at,
                (SELECT i.kind FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id ORDER BY gi.position DESC LIMIT 1) AS last_kind,
                (SELECT i.source_app FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id ORDER BY gi.position DESC LIMIT 1) AS last_source,
                (SELECT i.id FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id ORDER BY gi.position DESC LIMIT 1) AS last_source_id,
                (SELECT COUNT(*) FROM clipboard_group_items gi WHERE gi.group_id = g.id) AS cnt,
                (SELECT i.source_app FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id AND i.kind = 'image' ORDER BY gi.position DESC LIMIT 1) AS image_source,
                (SELECT i.id FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id AND i.kind = 'image' ORDER BY gi.position DESC LIMIT 1) AS image_source_id,
                (SELECT i.source_kind FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id ORDER BY gi.position DESC LIMIT 1) AS last_source_kind,
                (SELECT i.source_kind FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                 WHERE gi.group_id = g.id AND i.kind = 'image' ORDER BY gi.position DESC LIMIT 1) AS image_source_kind,
                g.name_source
             FROM clipboard_groups g WHERE g.status = 'collecting'
             ORDER BY g.updated_at DESC LIMIT 1",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                ))
            },
        )
        .optional()?;
    let Some((
        id,
        last_at,
        last_kind,
        last_source,
        last_source_id,
        cnt,
        image_source,
        image_source_id,
        last_source_kind,
        image_source_kind,
        name_source,
    )) = row
    else {
        return Ok(None);
    };
    let last_source = match (last_source_id.as_deref(), last_source) {
        (Some(item_id), Some(raw)) => {
            Some(decrypt_item_field_app(item_id, "source_app", raw)?)
        }
        _ => None,
    };
    let image_source = match (image_source_id.as_deref(), image_source) {
        (Some(item_id), Some(raw)) => {
            Some(decrypt_item_field_app(item_id, "source_app", raw)?)
        }
        _ => None,
    };
    let last_family = last_kind
        .as_deref()
        .map(CollectFamily::of_kind)
        .unwrap_or(CollectFamily::Text);
    let has_image = image_source.is_some();
    // 家族按「组内是否已有该类内容」判定，用于命名与兼容比较；图片优先，
    // 其次文件，再次文本，最后链接。
    let family_sql: (bool, bool) = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                    WHERE gi.group_id = ?1 AND i.kind IN ('text','html')),
                EXISTS(SELECT 1 FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
                    WHERE gi.group_id = ?1 AND i.kind = 'files')",
        params![id],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, i64>(1)? != 0)),
    )?;
    let family = if has_image {
        CollectFamily::Image
    } else if family_sql.1 {
        CollectFamily::File
    } else if family_sql.0 {
        CollectFamily::Text
    } else if last_family == CollectFamily::Text {
        CollectFamily::Link
    } else {
        last_family
    };
    Ok(Some(OpenGroup {
        id,
        family,
        has_image,
        last_at: last_at.as_deref().and_then(parse_iso),
        item_count: cnt.max(0) as usize,
        last_source_known: source_app_is_known(last_source.as_deref().unwrap_or(""))
            && source_kind_is_known(last_source_kind.as_deref().unwrap_or("")),
        last_source_app: last_source,
        last_image_source_known: source_app_is_known(image_source.as_deref().unwrap_or(""))
            && source_kind_is_known(image_source_kind.as_deref().unwrap_or("")),
        last_image_source_app: image_source,
        name_source,
    }))
}

pub(crate) fn parse_iso(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

/// 时间兜底命名的组在关闭收集时补上数量；用户改名的组（manual）不参与。
pub(crate) fn finalize_auto_group_name(conn: &Connection, group_id: &str) -> AppResult<()> {
    let name: Option<(String, String)> = conn
        .query_row(
            "SELECT name, name_source FROM clipboard_groups WHERE id = ?1",
            params![group_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((name, source)) = name else {
        return Ok(());
    };
    if source != "auto_time" {
        return Ok(());
    }
    let (images, files, total): (i64, i64, i64) = conn.query_row(
        "SELECT
           COALESCE(SUM(CASE WHEN i.kind = 'image' THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN i.kind = 'files' THEN 1 ELSE 0 END), 0),
           COUNT(*)
         FROM clipboard_group_items gi JOIN clipboard_items i ON i.id = gi.item_id
         WHERE gi.group_id = ?1",
        params![group_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    // 数量单位随内容类型变化：截图组「张」、文件组「个文件」、其余「项」。
    let (count, unit) = if images > 0 {
        (images, "张")
    } else if files > 0 {
        (files, "个文件")
    } else {
        (total, "项")
    };
    let count = count.max(0) as usize;
    if count == 0 {
        return Ok(());
    }
    let finalized = engine::finalize_time_group_name(&name, count, unit);
    conn.execute(
        "UPDATE clipboard_groups SET name = ?1, updated_at = ?2 WHERE id = ?3 AND name_source = 'auto_time'",
        params![finalized, crate::agents::now_iso(), group_id],
    )?;
    Ok(())
}

pub(crate) fn close_group_conn(conn: &Connection, group_id: &str) -> AppResult<()> {
    let now = crate::agents::now_iso();
    finalize_auto_group_name(conn, group_id)?;
    conn.execute(
        "UPDATE clipboard_groups SET status = 'closed', closed_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'collecting'",
        params![now, group_id],
    )?;
    Ok(())
}

pub(crate) fn close_all_collecting(conn: &Connection) -> AppResult<()> {
    let now = crate::agents::now_iso();
    let ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM clipboard_groups WHERE status = 'collecting' AND name_source = 'auto_time'",
        )?;
        let mapped = stmt.query_map([], |r| r.get::<_, String>(0))?;
        mapped.collect::<Result<Vec<_>, _>>()?
    };
    for id in ids {
        finalize_auto_group_name(conn, &id)?;
    }
    conn.execute(
        "UPDATE clipboard_groups SET status = 'closed', closed_at = ?1, updated_at = ?1 WHERE status = 'collecting'",
        params![now],
    )?;
    Ok(())
}

// ── 连续收集候选（轻量元数据，不持有正文/图片）────────────────

pub(crate) const CANDIDATE_KEY: &str = "clipboard_group_candidate";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CandidateRow {
    pub(crate) item_id: String,
    /// image | text | link | file
    pub(crate) family: String,
    pub(crate) at: String,
    pub(crate) source_app: String,
    pub(crate) source_known: bool,
    /// 写入候选的进程标识：重启后旧候选不再续用。
    pub(crate) boot: String,
}

/// 进程级启动标识：跨重启的候选一律失效（与自动收集会话重启后关闭保持一致）。
pub(crate) fn boot_id() -> &'static str {
    static BOOT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BOOT.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

pub(crate) fn family_code(family: CollectFamily) -> &'static str {
    match family {
        CollectFamily::Image => "image",
        CollectFamily::Text => "text",
        CollectFamily::Link => "link",
        CollectFamily::File => "file",
    }
}

pub(crate) fn family_from_code(code: &str) -> CollectFamily {
    match code {
        "image" => CollectFamily::Image,
        "link" => CollectFamily::Link,
        "file" => CollectFamily::File,
        _ => CollectFamily::Text,
    }
}

pub(crate) fn read_candidate(conn: &Connection) -> AppResult<Option<CandidateRow>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            params![CANDIDATE_KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|s| serde_json::from_str::<CandidateRow>(&s).ok()))
}

pub(crate) fn clear_candidate(conn: &Connection) -> AppResult<()> {
    conn.execute(
        "DELETE FROM application_settings WHERE key = ?1",
        params![CANDIDATE_KEY],
    )?;
    Ok(())
}

/// 读取可用候选：启动标识不匹配、条目已删除时自动清理。
pub(crate) fn load_candidate(conn: &Connection) -> AppResult<Option<CandidateRow>> {
    let Some(row) = read_candidate(conn)? else {
        return Ok(None);
    };
    if row.boot != boot_id() {
        clear_candidate(conn)?;
        return Ok(None);
    }
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM clipboard_items WHERE id = ?1)",
        params![row.item_id],
        |r| Ok(r.get::<_, i64>(0)? != 0),
    )?;
    if !exists {
        clear_candidate(conn)?;
        return Ok(None);
    }
    Ok(Some(row))
}

pub(crate) fn save_candidate(
    conn: &Connection,
    item_id: &str,
    family: CollectFamily,
    at: &str,
    source_app: &str,
    source_known: bool,
) -> AppResult<()> {
    let row = CandidateRow {
        item_id: item_id.to_string(),
        family: family_code(family).to_string(),
        at: at.to_string(),
        source_app: source_app.to_string(),
        source_known,
        boot: boot_id().to_string(),
    };
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![
            CANDIDATE_KEY,
            serde_json::to_string(&row)?,
            crate::agents::now_iso()
        ],
    )?;
    Ok(())
}

/// 候选条目是否已被归入任意分组（手动整理过就不要再并入自动组）。
pub(crate) fn item_grouped(conn: &Connection, item_id: &str) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM clipboard_group_items WHERE item_id = ?1)",
        params![item_id],
        |r| Ok(r.get::<_, i64>(0)? != 0),
    )?)
}

/// 候选条目中最可靠的来源主题（自动标题优先，其次来源窗口标题、摘要）。
pub(crate) fn candidate_topic(conn: &Connection, item_id: &str) -> AppResult<Option<String>> {
    let row: Option<(String, String, String)> = conn
        .query_row(
            "SELECT title, source_title, preview FROM clipboard_items WHERE id = ?1",
            params![item_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((title, source_title, preview)) = row else {
        return Ok(None);
    };
    // 三个字段都按条目 AAD 解密；任一解不开即失败，不能静默用兜底标题掩盖密钥问题。
    let decoded = [
        (title, "title"),
        (source_title, "source_title"),
        (preview, "preview"),
    ]
    .into_iter()
    .map(|(value, field)| secure::decrypt_if_encrypted(&secure::item_field_aad(item_id, field), &value))
    .collect::<AppResult<Vec<_>>>()?;
    Ok(decoded.into_iter().find_map(|s| engine::group_topic(&s)))
}

/// 两个内容家族合成一个组时的命名家族：图片优先，其次文件、链接、文本。
pub(crate) fn name_family(first: CollectFamily, second: CollectFamily) -> CollectFamily {
    if first == CollectFamily::Image || second == CollectFamily::Image {
        CollectFamily::Image
    } else if first == CollectFamily::File || second == CollectFamily::File {
        CollectFamily::File
    } else if first == CollectFamily::Link && second == CollectFamily::Link {
        CollectFamily::Link
    } else {
        CollectFamily::Text
    }
}

pub(crate) fn next_group_seq(conn: &Connection) -> AppResult<i64> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM application_settings WHERE key = 'clipboard_group_seq'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let n = raw
        .and_then(|s| serde_json::from_str::<i64>(&s).ok())
        .unwrap_or(0)
        + 1;
    let now = crate::agents::now_iso();
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES ('clipboard_group_seq', ?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![serde_json::to_string(&n)?, now],
    )?;
    Ok(n)
}

pub(crate) fn create_group_row(
    conn: &Connection,
    name: &str,
    name_source: &str,
    mode: &str,
    status: &str,
    now: &str,
) -> AppResult<String> {
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO clipboard_groups (id, name, name_source, mode, status, favorite, pinned, created_at, updated_at, closed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, ?6, ?6, ?7)",
        params![
            id,
            name,
            name_source,
            mode,
            status,
            now,
            if status == "closed" { Some(now) } else { None }
        ],
    )?;
    Ok(id)
}

pub(crate) fn append_group_item(
    conn: &Connection,
    group_id: &str,
    item_id: &str,
    origin: &str,
    now: &str,
) -> AppResult<bool> {
    let pos: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM clipboard_group_items WHERE group_id = ?1",
        params![group_id],
        |r| r.get(0),
    )?;
    let n = conn.execute(
        "INSERT OR IGNORE INTO clipboard_group_items (group_id, item_id, position, origin, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![group_id, item_id, pos, origin, now],
    )?;
    if n > 0 {
        conn.execute(
            "UPDATE clipboard_groups SET updated_at = ?1 WHERE id = ?2",
            params![now, group_id],
        )?;
    }
    Ok(n > 0)
}




