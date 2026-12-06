use super::*;

pub(super) fn recent_events(
    conn: &Connection,
    limit: i64,
    event_type: Option<String>,
) -> AppResult<Vec<LifeEventSummary>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.event_type, e.title, e.description, e.occurred_at, e.merchant,
                (SELECT json_group_array(ei.item_name_snapshot)
                   FROM life_event_items ei WHERE ei.event_id = e.id),
                (SELECT COUNT(*) FROM life_document_links l
                   WHERE l.owner_type = 'event' AND l.owner_id = e.id AND l.deleted_at IS NULL)
         FROM life_events e
         WHERE e.deleted_at IS NULL AND (?1 IS NULL OR e.event_type = ?1)
         ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
         LIMIT ?2",
    )?;
    let mut rows = stmt
        .query_map(params![event_type, limit], |row| {
            let names: Option<String> = row.get(6)?;
            Ok(LifeEventSummary {
                id: row.get(0)?,
                event_type: row.get(1)?,
                title: row.get(2)?,
                description: row.get(3)?,
                occurred_at: row.get(4)?,
                merchant: row.get(5)?,
                item_names: names
                    .and_then(|raw| serde_json::from_str(&raw).ok())
                    .unwrap_or_default(),
                total_price_minor: None,
                currency: String::new(),
                amount_scale: 2,
                totals: Vec::new(),
                link_count: row.get::<_, Option<i64>>(7)?.unwrap_or(0),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    // 金额按币种在 Rust 侧分组，不在 SQL 里 SUM/MAX：SQL 无法表达「不同货币不可相加」。
    // 事件上限 100，逐事件读取明细是本地小查询，换取规则可测试、可解释。
    let mut items_stmt = conn.prepare(
        "SELECT total_price_minor, currency, amount_scale
           FROM life_event_items WHERE event_id = ?1",
    )?;
    for summary in &mut rows {
        let entries = items_stmt
            .query_map(params![summary.id], |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    row.get::<_, Option<i64>>(2)?.unwrap_or(2),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        summary.totals = group_currency_totals(&entries)?;
        if summary.totals.len() == 1 {
            let only = &summary.totals[0];
            summary.total_price_minor = Some(only.total_price_minor);
            summary.currency = only.currency.clone();
            summary.amount_scale = only.amount_scale;
        }
    }
    Ok(rows)
}

pub const LINK_COLUMNS: &str = "id, owner_type, owner_id, document_ref, document_source,
    document_name, mime, byte_size, remote_ref, remote_source, transfer_state, created_at, updated_at,
    CASE WHEN remote_source = 'file' THEN EXISTS (
      SELECT 1 FROM mobile_files mf
      WHERE mf.id = life_document_links.remote_ref AND mf.direction = 'to_desktop'
        AND mf.status = 'ready' AND mf.stored_path <> ''
    ) ELSE NULL END";

pub fn load_links(
    conn: &Connection,
    owner_type: Option<&str>,
    owner_id: Option<&str>,
) -> AppResult<Vec<LifeDocumentLink>> {
    load_links_page(conn, owner_type, owner_id, 0, 200)
}

pub fn load_links_page(
    conn: &Connection,
    owner_type: Option<&str>,
    owner_id: Option<&str>,
    offset: i64,
    limit: i64,
) -> AppResult<Vec<LifeDocumentLink>> {
    let owner_type_clause = if owner_type.is_some() {
        " AND owner_type = ?1"
    } else {
        ""
    };
    let owner_id_clause = if owner_id.is_some() {
        " AND owner_id = ?2"
    } else {
        ""
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT {LINK_COLUMNS}
         FROM life_document_links WHERE deleted_at IS NULL
           {owner_type_clause}{owner_id_clause}
         ORDER BY created_at DESC, id DESC LIMIT ?4 OFFSET ?3",
    ))?;
    let rows = stmt
        .query_map(
            params![owner_type, owner_id, offset.max(0), limit.clamp(1, 200)],
            map_link_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn map_link_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LifeDocumentLink> {
    Ok(LifeDocumentLink {
        id: row.get(0)?,
        owner_type: row.get(1)?,
        owner_id: row.get(2)?,
        document_ref: row.get(3)?,
        document_source: row.get(4)?,
        document_name: row.get(5)?,
        mime: row.get(6)?,
        byte_size: row.get(7)?,
        remote_ref: row.get(8)?,
        remote_source: row.get(9)?,
        transfer_state: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        local_file_available: row.get(13)?,
    })
}

pub fn load_link(conn: &Connection, link_id: &str) -> AppResult<Option<LifeDocumentLink>> {
    let link = conn
        .query_row(
            &format!(
                "SELECT {LINK_COLUMNS}
             FROM life_document_links WHERE id = ?1 AND deleted_at IS NULL"
            ),
            params![link_id],
            map_link_row,
        )
        .optional()?;
    Ok(link)
}
