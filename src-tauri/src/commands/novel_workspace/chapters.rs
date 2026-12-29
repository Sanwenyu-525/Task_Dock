//! 章节引用与出现记录。

use super::*;

// ── 章节引用 ─────────────────────────────────────────────────────────

pub fn row_to_ref(row: &rusqlite::Row) -> rusqlite::Result<NovelEntityRef> {
    Ok(NovelEntityRef {
        revision: row.get("refs_revision")?,
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        entity_type: row.get("entity_type")?,
        entity_id: row.get("entity_id")?,
        entity_name: row
            .get::<_, Option<String>>("entity_name")?
            .unwrap_or_default(),
        entity_kind: row
            .get::<_, Option<String>>("entity_kind")?
            .unwrap_or_default(),
        chapter_id: row.get("chapter_id")?,
        chapter_title: row
            .get::<_, Option<String>>("chapter_title")?
            .unwrap_or_default(),
        volume_title: row
            .get::<_, Option<String>>("volume_title")?
            .unwrap_or_default(),
        appearance_type: row.get("appearance_type")?,
        sort_order: row.get("sort_order")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        volume_id: row.get("volume_id")?,
        volume_sort_order: row.get("volume_sort_order")?,
        chapter_sort_order: row.get("chapter_sort_order")?,
        chapter_created_at: row.get("chapter_created_at")?,
        volume_created_at: row.get("volume_created_at")?,
        chapter_exists: row.get::<_, i64>("chapter_exists")? != 0,
        chapter_available: row.get::<_, bool>("chapter_available")?,
    })
}

pub const REF_SELECT: &str = "
    SELECT COALESCE((SELECT revision FROM agent_resource_revisions WHERE resource_kind='novel.entity_refs' AND resource_id=r.project_id),0) AS refs_revision, r.id, r.project_id, r.entity_type, r.entity_id, r.chapter_id, r.note, r.created_at,
           r.appearance_type, r.sort_order,
           c.title AS chapter_title,
           v.title AS volume_title,
           v.id AS volume_id,
           v.sort_order AS volume_sort_order,
           v.created_at AS volume_created_at,
           c.sort_order AS chapter_sort_order,
           c.created_at AS chapter_created_at,
           CASE WHEN c.id IS NOT NULL THEN 1 ELSE 0 END AS chapter_exists,
           EXISTS(SELECT 1 FROM novel_active_chapters a
                  WHERE a.id = r.chapter_id AND a.project_id = r.project_id) AS chapter_available,
           COALESCE(
             (SELECT name FROM novel_characters WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'character'),
             (SELECT name FROM novel_worldview_entries WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'worldview')
           ) AS entity_name,
           (SELECT kind FROM novel_worldview_entries WHERE id = r.entity_id AND project_id = r.project_id AND r.entity_type = 'worldview') AS entity_kind
    FROM novel_entity_refs r
    LEFT JOIN novel_chapters c ON c.id = r.chapter_id AND c.project_id = r.project_id
    LEFT JOIN novel_volumes v ON v.id = c.volume_id AND v.project_id = r.project_id";

/// 人物出现类型归一化：世界观引用只能为空串；人物引用缺省为实际出场。
pub fn normalize_appearance_type(entity_type: &str, value: Option<&str>) -> AppResult<String> {
    let raw = value.map(|v| v.trim()).unwrap_or("");
    if entity_type == "worldview" {
        if raw.is_empty() {
            return Ok(String::new());
        }
        return Err(AppError::Validation("世界观引用不使用人物出现类型".into()));
    }
    if raw.is_empty() {
        return Ok(DEFAULT_APPEARANCE.to_string());
    }
    validate_enum(raw, "人物出现类型", APPEARANCE_TYPES)
}

pub fn validate_ref_sort_order(value: i64) -> AppResult<i64> {
    if !(0..=MAX_REF_SORT_ORDER).contains(&value) {
        return Err(AppError::Validation(format!(
            "关联排序必须在 0 到 {MAX_REF_SORT_ORDER} 之间"
        )));
    }
    Ok(value)
}

/// 章节引用的排序分组（**前后端唯一口径**，第三轮统一）：
///
/// - `character`：按「章节 + entity_type」分组；
/// - `worldview`：再按世界观条目的 `kind` 细分（location / faction / event / item / ability / custom）。
///
/// 为什么必须带 kind：右侧检查器把地点、势力、事件…分成互相独立的小组，
/// 每组各自「上移 / 下移」。若后端仍按 `entity_type` 一个计数器追加，
/// 地点组的 sort_order 会被势力组占位（0、1、3…），前端出现的“顺序跳跃”
/// 会让重排请求的连续性校验和用户看到的顺序对不上。
pub fn next_ref_sort_order(
    conn: &Connection,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
) -> AppResult<i64> {
    let max: i64 = match entity_kind {
        // 世界观引用：kind 存在 novel_worldview_entries，不在引用行上冗余存储。
        Some(kind) => conn.query_row(
            "SELECT COALESCE(MAX(r.sort_order), -1) FROM novel_entity_refs r
             JOIN novel_worldview_entries w ON w.id = r.entity_id AND w.project_id = r.project_id
             WHERE r.project_id = (SELECT project_id FROM novel_chapters WHERE id = ?1) AND r.chapter_id = ?1 AND r.entity_type = ?2 AND w.kind = ?3",
            params![chapter_id, entity_type, kind],
            |row| row.get(0),
        )?,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) FROM novel_entity_refs
             WHERE project_id = (SELECT project_id FROM novel_chapters WHERE id = ?1) AND chapter_id = ?1 AND entity_type = ?2",
            params![chapter_id, entity_type],
            |row| row.get(0),
        )?,
    };
    Ok(max.saturating_add(1))
}

/// 读取世界观条目的 kind（排序分组与重排校验都要用）。
pub fn kind_of_worldview(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT kind FROM novel_worldview_entries WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("设定不存在或已被删除".into()))
}

/// 读取引用行并校验它确实属于 `project_id`（跨项目操作一律拒绝）。
pub fn ref_scope(conn: &Connection, id: &str) -> AppResult<(String, String, String, String)> {
    conn.query_row(
        "SELECT project_id, entity_type, entity_id, chapter_id
         FROM novel_entity_refs WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("引用不存在或已被删除".into()))
}

pub fn novel_entity_ref_list_impl(
    db: &Db,
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    chapter_id: Option<&str>,
) -> AppResult<Vec<NovelEntityRef>> {
    db.with_read(|conn| {
        entity_ref_list_in_conn(conn, project_id, entity_type, entity_id, chapter_id)
    })
}

pub fn novel_ref_query(
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
) -> AppResult<(String, Vec<String>)> {
    let entity_type = match entity_type {
        Some(value) => Some(validate_enum(value, "实体类型", ENTITY_TYPES)?),
        None => None,
    };
    let mut sql = format!("{REF_SELECT} WHERE r.project_id = ?1");
    let mut values: Vec<String> = vec![project_id.to_string()];
    if let Some(et) = &entity_type {
        values.push(et.clone());
        let idx = values.len();
        sql.push_str(&format!(" AND r.entity_type = ?{idx}"));
    }
    if let Some(eid) = entity_id {
        let eid = eid.trim();
        if !eid.is_empty() {
            values.push(eid.to_string());
            let idx = values.len();
            sql.push_str(&format!(" AND r.entity_id = ?{idx}"));
        }
    }
    Ok((sql, values))
}

pub fn novel_entity_ref_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    window: (u32, u32),
) -> AppResult<(Vec<NovelEntityRef>, u32)> {
    let (sql, values) = novel_ref_query(project_id, entity_type, entity_id)?;
    novel_list_page(
        conn,
        &sql,
        "ORDER BY r.created_at, r.id",
        &values,
        window,
        row_to_ref,
    )
}

pub fn novel_entity_ref_add_impl(
    db: &Db,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    db.with_transaction(|conn| {
        entity_ref_add_in_conn(
            conn,
            project_id,
            entity_type,
            entity_id,
            chapter_id,
            note,
            appearance_type,
            sort_order,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

/// 修改引用行：章节专属备注 / 人物出现类型 / 章节内排序。
///
/// 三个参数都是 `Option`：`None` = 保持原值，避免前端为了改备注而回传全部字段。
/// 每次写入都重新校验项目、章节、实体归属与归档状态（不信任前端传入的 projectId）。
#[allow(clippy::too_many_arguments)]
pub fn novel_entity_ref_update_impl(
    db: &Db,
    id: &str,
    project_id: &str,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    db.with_transaction(|conn| {
        entity_ref_update_in_conn(
            conn,
            id,
            project_id,
            note,
            appearance_type,
            sort_order,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn novel_entity_ref_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project = ref_scope(conn, id)?.0;
        entity_ref_delete_in_conn(
            conn,
            &project,
            id,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

/// 读取某个排序分组内的全部引用（按 sort_order 升序）。
///
/// 「分组」定义与 [`next_ref_sort_order`] 完全一致：人物按 entity_type，
/// 世界观条目再按 kind 细分。查询、追加、重排三处共用同一口径，避免前端看到的
/// 顺序与后端校验的分组不一致。
pub fn read_ref_group(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
) -> AppResult<Vec<NovelEntityRef>> {
    let mut sql = format!(
        "{REF_SELECT} WHERE r.project_id = ?1 AND r.chapter_id = ?2 AND r.entity_type = ?3"
    );
    let mut values: Vec<String> = vec![
        project_id.to_string(),
        chapter_id.to_string(),
        entity_type.to_string(),
    ];
    if let Some(kind) = entity_kind {
        values.push(kind.to_string());
        let idx = values.len();
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM novel_worldview_entries w
                 WHERE w.id = r.entity_id AND w.project_id = r.project_id AND w.kind = ?{idx})"
        ));
    }
    sql.push_str(" ORDER BY r.sort_order, r.created_at, r.id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), row_to_ref)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 排序分组的类型描述，用于错误文案（校验失败时必须说明是哪一个分组）。
pub fn ref_group_label(entity_type: &str, entity_kind: Option<&str>) -> String {
    match (entity_type, entity_kind) {
        ("character", _) => "本章人物".to_string(),
        ("worldview", Some(kind)) => {
            let label = match kind {
                "location" => "本章地点",
                "faction" => "本章势力",
                "event" => "本章事件",
                "item" => "本章道具",
                "ability" => "本章规则体系",
                _ => "本章其他设定",
            };
            label.to_string()
        }
        _ => "本章资料".to_string(),
    }
}

/// 章节资料重排（第三轮）：**单个事务**一次性写入整个分组的连续 `sort_order`。
///
/// 为什么不再用两次 `update` 交换：前端交换 A/B 需要两个独立事务，第二个失败时
/// 只写了一半，`sort_order` 出现重复值；界面重读后顺序与用户操作不一致，且无法
/// 判断是哪一步失败。整组提交把「排序」变成一个原子事实。
///
/// 校验（任何一项失败都整体回滚，不写入任何行）：
/// 1. 项目必须是 `kind = novel` 且 `status = active`（归档只读）；
/// 2. 章节必须属于该项目；
/// 3. 每个 ID 都必须存在，且属于同一项目、同一章节、同一实体类型；
/// 4. 世界观引用还要求 `kind` 一致（地点组不能提交势力 ID）；
/// 5. 拒绝重复 ID，拒绝缺少或多出分组成员的请求（顺序必须覆盖整组）。
#[allow(clippy::too_many_arguments)]
pub fn novel_entity_ref_reorder_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
    ordered_ref_ids: &[String],
) -> AppResult<Vec<NovelEntityRef>> {
    db.with_transaction(|conn| {
        entity_ref_reorder_in_conn(
            conn,
            project_id,
            chapter_id,
            entity_type,
            entity_kind,
            ordered_ref_ids,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
