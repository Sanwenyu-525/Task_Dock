use super::*;

pub(super) fn update_life_event(
    db: &Db,
    event_id: String,
    input: LifeEventInput,
) -> AppResult<LifeEventDetail> {
    let now = now_iso();
    db.with_transaction(|conn| {
        let existing = load_event(conn, &event_id)?
            .ok_or_else(|| AppError::NotFound("生活记录不存在或已删除".into()))?;
        let event_type = match input.event_type.as_deref() {
            Some("maintenance") => "maintenance",
            Some("general") => "general",
            Some("purchase") => "purchase",
            None => existing.event_type.as_str(),
            Some(other) => {
                return Err(AppError::Validation(format!("不支持的事件类型：{}", other)))
            }
        };
        let occurred_at = match input
            .occurred_at
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            Some(raw) => parse_occurred_at(raw)?,
            None => existing.occurred_at.clone(),
        };
        let title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(existing.title.as_str())
            .to_string();
        validate_text(&title, "标题", 120)?;
        let description = input
            .description
            .as_deref()
            .map(str::trim)
            .unwrap_or(existing.description.as_str())
            .to_string();
        validate_text(&description, "描述", 2000)?;
        let merchant = input
            .merchant
            .as_deref()
            .map(str::trim)
            .unwrap_or(existing.merchant.as_str())
            .to_string();
        validate_text(&merchant, "商家", 80)?;
        conn.execute(
            "UPDATE life_events
             SET event_type = ?1, title = ?2, description = ?3, occurred_at = ?4,
                 merchant = ?5, updated_at = ?6
             WHERE id = ?7 AND deleted_at IS NULL",
            params![
                event_type,
                title,
                description,
                occurred_at,
                merchant,
                now,
                event_id
            ],
        )?;

        if let Some(new_items) = input.items.as_ref() {
            if event_type == "purchase" && new_items.is_empty() {
                return Err(AppError::Validation("购买记录至少需要一个商品".into()));
            }
            let current = load_event_items(conn, &event_id)?;
            let shared = current.len().min(new_items.len());
            for index in 0..shared {
                let item = &new_items[index];
                let row = &current[index];
                let (item_id, snapshot) = match item
                    .item_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(id) => {
                        let name: Option<String> = conn
                            .query_row(
                                "SELECT name FROM life_items WHERE id = ?1 AND deleted_at IS NULL",
                                params![id],
                                |r| r.get(0),
                            )
                            .optional()?;
                        match name {
                            Some(name) => (
                                Some(id.to_string()),
                                if row.item_id.as_deref() == Some(id) {
                                    row.item_name_snapshot.clone()
                                } else {
                                    name
                                },
                            ),
                            None => {
                                // 显式 ID 失效：只有调用方同时给了新名称时才重建商品，
                                // 否则如实报错，不静默回退到旧快照。
                                if item
                                    .name
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .is_some()
                                {
                                    let mut replacement = item.clone();
                                    replacement.item_id = None;
                                    let (new_id, snapshot) =
                                        resolve_item_in_tx(conn, &replacement, &now)?;
                                    (Some(new_id), snapshot)
                                } else {
                                    return Err(AppError::NotFound(
                                        "关联商品不存在或已删除".into(),
                                    ));
                                }
                            }
                        }
                    }
                    None => {
                        let (new_id, snapshot) = resolve_item_in_tx(conn, item, &now)?;
                        (Some(new_id), snapshot)
                    }
                };
                let (quantity, unit, unit_price, total_price, currency, amount_scale, note) =
                    build_event_item_values(conn, item)?;
                conn.execute(
                    "UPDATE life_event_items
                     SET item_id = ?1, item_name_snapshot = ?2, quantity_value = ?3,
                         quantity_unit = ?4, unit_price_minor = ?5, total_price_minor = ?6,
                         currency = ?7, amount_scale = ?8, note = ?9, updated_at = ?10
                     WHERE id = ?11",
                    params![
                        item_id,
                        snapshot,
                        quantity,
                        unit,
                        unit_price,
                        total_price,
                        currency,
                        amount_scale,
                        note,
                        now,
                        row.id
                    ],
                )?;
            }
            for item in new_items.iter().skip(shared) {
                let (item_id, snapshot) = resolve_item_in_tx(conn, item, &now)?;
                let (quantity, unit, unit_price, total_price, currency, amount_scale, note) =
                    build_event_item_values(conn, item)?;
                conn.execute(
                    "INSERT INTO life_event_items
                     (id, event_id, item_id, item_name_snapshot, quantity_value, quantity_unit,
                      unit_price_minor, total_price_minor, currency, amount_scale, note,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                    params![
                        format!("lei_{}", Uuid::new_v4()),
                        event_id,
                        item_id,
                        snapshot,
                        quantity,
                        unit,
                        unit_price,
                        total_price,
                        currency,
                        amount_scale,
                        note,
                        now
                    ],
                )?;
            }
            // 用户显式提交的 items 是完整列表：多余旧行按删除处理（触发器写墓碑）。
            for row in current.iter().skip(shared) {
                conn.execute(
                    "DELETE FROM life_event_items WHERE id = ?1",
                    params![row.id],
                )?;
            }
        }
        Ok(())
    })?;
    db.with_read(|conn| load_event_detail(conn, &event_id))
}

pub fn resolve_currency(
    conn: &Connection,
    input_currency: Option<&str>,
    has_amount: bool,
) -> AppResult<String> {
    let explicit = normalize_currency(input_currency)?;
    if !explicit.is_empty() {
        return Ok(explicit);
    }
    if !has_amount {
        return Ok(String::new());
    }
    // 调用方已持有事务写锁，直接读取当前连接，不能再次经 Db 取同一把锁。
    let fallback: Option<String> = conn
        .query_row(
            "SELECT value FROM application_settings WHERE key = 'life_default_currency'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let fallback = fallback
        .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
        .unwrap_or_default();
    if fallback.trim().is_empty() {
        return Err(AppError::Validation(
            "请选择货币：未配置默认货币时不自动假设人民币".into(),
        ));
    }
    normalize_currency(Some(fallback.as_str()))
}

pub fn build_event_item_values(
    conn: &Connection,
    input: &LifeItemInput,
) -> AppResult<(
    Option<String>,
    String,
    Option<i64>,
    Option<i64>,
    String,
    i64,
    String,
)> {
    let quantity = match input.quantity_value.as_deref() {
        Some(raw) => canonical_quantity(raw)?,
        None => None,
    };
    let unit = input
        .quantity_unit
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_string();
    validate_text(&unit, "单位", 16)?;
    let has_amount = input
        .unit_price
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
        || input
            .total_price
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
    let currency = resolve_currency(conn, input.currency.as_deref(), has_amount)?;
    let scale = resolve_amount_scale(&currency, input.amount_scale)?;
    let unit_price = match input
        .unit_price
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(parse_minor(raw, scale)?),
        None => None,
    };
    let total_price = match input
        .total_price
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(parse_minor(raw, scale)?),
        None => None,
    };
    let note = input.note.as_deref().unwrap_or("").trim().to_string();
    validate_text(&note, "备注", 500)?;
    Ok((
        quantity,
        unit,
        unit_price,
        total_price,
        currency,
        scale,
        note,
    ))
}
