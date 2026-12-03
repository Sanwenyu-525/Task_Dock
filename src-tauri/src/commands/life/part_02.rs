use super::*;

/// 事件详情里的关联票据 = 事件级关联 + **事件内商品**的商品级关联。
///
/// 与移动端 `getEventDetail` 使用同一语义：商品级票据属于商品，但因为该商品出现在
/// 这次购买里，查看事件时也必须能看到；否则「先给商品挂票据、再记一笔购买」在桌面端
/// 会表现为票据凭空消失。两条路径都不跨事件复用：只看当前事件包含的商品。
pub fn load_event_detail_links(
    conn: &Connection,
    event_id: &str,
) -> AppResult<Vec<LifeDocumentLink>> {
    let mut stmt = conn.prepare(
        "SELECT id, owner_type, owner_id, document_ref, document_source, document_name,
                mime, byte_size, remote_ref, remote_source, transfer_state, created_at, updated_at
         FROM life_document_links
         WHERE deleted_at IS NULL
           AND ((owner_type = 'event' AND owner_id = ?1)
             OR (owner_type = 'item' AND owner_id IN (
                   SELECT item_id FROM life_event_items
                    WHERE event_id = ?1 AND item_id IS NOT NULL)))
         ORDER BY created_at DESC, id DESC
         LIMIT 200",
    )?;
    let rows = stmt
        .query_map(params![event_id], map_link_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn load_event_detail(conn: &Connection, event_id: &str) -> AppResult<LifeEventDetail> {
    let event = load_event(conn, event_id)?
        .ok_or_else(|| AppError::NotFound("生活记录不存在或已删除".into()))?;
    let items = load_event_items(conn, event_id)?;
    let links = load_event_detail_links(conn, event_id)?;
    Ok(LifeEventDetail {
        event,
        items,
        links,
    })
}

pub fn list_purchases_for_item(
    conn: &Connection,
    item_id: &str,
    limit: i64,
) -> AppResult<Vec<LifePurchase>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, ei.id, e.occurred_at, ei.item_name_snapshot, ei.quantity_value,
                ei.quantity_unit, ei.unit_price_minor, ei.total_price_minor, ei.currency,
                ei.amount_scale, e.merchant, ei.note, e.description, e.created_at
         FROM life_event_items ei
         JOIN life_events e ON e.id = ei.event_id
         WHERE ei.item_id = ?1 AND e.event_type = 'purchase' AND e.deleted_at IS NULL
         ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
         LIMIT ?2",
    )?;
    let rows = stmt
        .query_map(params![item_id, limit], |row| {
            Ok(LifePurchase {
                event_id: row.get(0)?,
                item_row_id: row.get(1)?,
                occurred_at: row.get(2)?,
                item_name: row.get(3)?,
                quantity_value: row.get(4)?,
                quantity_unit: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                unit_price_minor: row.get(6)?,
                total_price_minor: row.get(7)?,
                currency: row.get(8)?,
                amount_scale: row.get(9)?,
                merchant: row.get(10)?,
                note: row.get(11)?,
                event_note: row.get(12)?,
                created_at: row.get(13)?,
                links: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 为购买列表补齐事件级票据关联（一次查询，不做 N+1）。
pub fn attach_event_links(conn: &Connection, purchases: &mut [LifePurchase]) -> AppResult<()> {
    if purchases.is_empty() {
        return Ok(());
    }
    let mut stmt = conn.prepare(
        "SELECT id, owner_type, owner_id, document_ref, document_source, document_name,
                mime, byte_size, remote_ref, remote_source, transfer_state, created_at, updated_at
         FROM life_document_links
         WHERE deleted_at IS NULL AND owner_type = 'event'
         ORDER BY created_at DESC, id DESC
         LIMIT 1000",
    )?;
    let rows = stmt
        .query_map([], map_link_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut by_owner: HashMap<String, Vec<LifeDocumentLink>> = HashMap::new();
    for link in rows {
        by_owner
            .entry(link.owner_id.clone())
            .or_default()
            .push(link);
    }
    for purchase in purchases.iter_mut() {
        if let Some(links) = by_owner.remove(&purchase.event_id) {
            purchase.links = links;
        }
    }
    Ok(())
}

/// 解析/复用商品：优先显式 item_id，其次同名归一复用，最后新建。
pub fn resolve_item_in_tx(
    conn: &Connection,
    input: &LifeItemInput,
    now: &str,
) -> AppResult<(String, String)> {
    if let Some(item_id) = input
        .item_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let existing: Option<String> = conn
            .query_row(
                "SELECT name FROM life_items WHERE id = ?1 AND deleted_at IS NULL",
                params![item_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(name) = existing else {
            return Err(AppError::NotFound("关联商品不存在或已删除".into()));
        };
        return Ok((item_id.to_string(), name));
    }
    let raw_name = input.name.as_deref().unwrap_or("").trim();
    if raw_name.is_empty() {
        return Err(AppError::Validation("商品名称不能为空".into()));
    }
    if raw_name.chars().count() > 80 {
        return Err(AppError::Validation("商品名称超过 80 字符".into()));
    }
    let normalized = normalize_name(raw_name);
    if normalized.is_empty() {
        return Err(AppError::Validation("商品名称不合法".into()));
    }
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, name FROM life_items
             WHERE normalized_name = ?1 AND deleted_at IS NULL",
            params![normalized],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((id, name)) = existing {
        // 用户显式补充别名/分类时更新主数据；不覆盖既有名称。
        let mut aliases: Vec<String> = Vec::new();
        if let Some(input_aliases) = input.aliases.as_ref() {
            for alias in input_aliases {
                let trimmed = alias.trim();
                if trimmed.is_empty() || trimmed.chars().count() > 40 {
                    continue;
                }
                let normalized_alias = normalize_name(trimmed);
                if normalized_alias.is_empty()
                    || aliases
                        .iter()
                        .any(|a| normalize_name(a) == normalized_alias)
                {
                    continue;
                }
                aliases.push(trimmed.to_string());
                if aliases.len() >= 8 {
                    break;
                }
            }
        }
        if !aliases.is_empty() {
            let aliases_json = serde_json::to_string(&aliases)?;
            conn.execute(
                "UPDATE life_items SET aliases = ?1, updated_at = ?2 WHERE id = ?3",
                params![aliases_json, now, id],
            )?;
        }
        return Ok((id, name));
    }
    let id = format!("li_{}", Uuid::new_v4());
    let category = input.category.as_deref().unwrap_or("").trim().to_string();
    validate_text(&category, "分类", 40)?;
    let note = input.note.as_deref().unwrap_or("").trim().to_string();
    validate_text(&note, "备注", 500)?;
    let mut aliases: Vec<String> = Vec::new();
    if let Some(input_aliases) = input.aliases.as_ref() {
        for alias in input_aliases {
            let trimmed = alias.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 40 {
                continue;
            }
            if aliases
                .iter()
                .any(|a| normalize_name(a) == normalize_name(trimmed))
            {
                continue;
            }
            aliases.push(trimmed.to_string());
            if aliases.len() >= 8 {
                break;
            }
        }
    }
    let aliases_json = serde_json::to_string(&aliases)?;
    conn.execute(
        "INSERT INTO life_items (id, name, normalized_name, category, aliases, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![id, raw_name, normalized, category, aliases_json, note, now, now],
    )?;
    Ok((id, raw_name.to_string()))
}

pub fn resolve_currency(
    db: &Db,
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
    let fallback = crate::db::Settings::load(db)
        .map(|s| s.life_default_currency.trim().to_uppercase())
        .unwrap_or_default();
    if fallback.is_empty() {
        return Err(AppError::Validation(
            "请选择货币：未配置默认货币时不自动假设人民币".into(),
        ));
    }
    normalize_currency(Some(fallback.as_str()))
}

pub fn build_event_item_values(
    db: &Db,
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
    let currency = resolve_currency(db, input.currency.as_deref(), has_amount)?;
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

pub fn display_date(iso: &str) -> String {
    DateTime::parse_from_rfc3339(iso)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| iso.to_string())
}

/// 从「上次什么时候买的大米？」这类确定性口语句子里提取商品关键词。
///
/// 规则只做前缀/后缀剥离，不猜测同义词；剥离后为空则返回空串。
pub fn extract_query_keyword(text: &str) -> String {
    let mut value = text.trim();
    let trim_chars = [' ', '?', '？', '。', '！', '!', '，', ','];
    value = value.trim_matches(|c: char| trim_chars.contains(&c));
    const PREFIXES: [&str; 14] = [
        "上次什么时候买的",
        "上次什么时候买",
        "上一次什么时候买的",
        "最近一次什么时候买的",
        "上次买",
        "上一次买",
        "最近一次买",
        "最近买",
        "什么时候买的",
        "什么时候买",
        "何时买的",
        "买过",
        "买了",
        "查询",
    ];
    const SUFFIXES: [&str; 16] = [
        "的购买记录",
        "购买记录",
        "的购买历史",
        "购买历史",
        "什么时候买的",
        "什么时候买",
        "上次买的",
        "上一次买的",
        "最近一次买的",
        "买了什么",
        "买过什么",
        "的购买",
        "的记录",
        "记录",
        "历史",
        "吗",
    ];
    let mut changed = true;
    while changed {
        changed = false;
        for prefix in PREFIXES {
            if let Some(rest) = value.strip_prefix(prefix) {
                value = rest.trim();
                changed = true;
            }
        }
        for suffix in SUFFIXES {
            if let Some(rest) = value.strip_suffix(suffix) {
                value = rest.trim();
                changed = true;
            }
        }
        if let Some(rest) = value.strip_prefix('买') {
            // 单独的「买」前缀（「买大米」）；「买过」已被上表覆盖。
            if !rest.is_empty() {
                value = rest.trim();
                changed = true;
            }
        }
    }
    // 「上次什么时候买的大米」在剥掉「上次什么时候买」后仍留一个「的」。
    while let Some(rest) = value.strip_prefix('的') {
        value = rest.trim();
    }
    while let Some(rest) = value.strip_suffix('的') {
        value = rest.trim();
    }
    value.to_string()
}

/// owner 存在性校验：禁止产生悬空关联（删除的业主对象也不再接受新关联）。
pub fn owner_exists(conn: &Connection, owner_type: &str, owner_id: &str) -> AppResult<bool> {
    let exists = match owner_type {
        "event" => conn
            .query_row(
                "SELECT 1 FROM life_events WHERE id = ?1 AND deleted_at IS NULL",
                params![owner_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some(),
        "item" => conn
            .query_row(
                "SELECT 1 FROM life_items WHERE id = ?1 AND deleted_at IS NULL",
                params![owner_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some(),
        _ => false,
    };
    Ok(exists)
}

/// 票据引用格式校验。
///
/// - 任何来源都不接受控制字符（换行/制表符等会把日志与路径搞乱）；
/// - `shelf_item` 是暂存架条目 ID，必须存在且不含空白；
/// - `file` 必须是绝对路径（盘符或 UNC），否则桌面端无法定位；
/// - `capture_asset` / `attachment` 由另一端或其它模块持有，桌面端只校验格式，
///   不要求本机存在记录（原有手机采集素材语义保持不变）。
pub fn validate_document_ref(reference: &str, source: &str) -> AppResult<()> {
    if reference.is_empty() {
        return Err(AppError::Validation("票据引用不能为空".into()));
    }
    if reference.chars().any(char::is_control) {
        return Err(AppError::Validation("票据引用包含非法控制字符".into()));
    }
    match source {
        "shelf_item" => {
            if reference.chars().any(char::is_whitespace) {
                return Err(AppError::Validation(
                    "暂存架票据引用不能包含空白字符".into(),
                ));
            }
        }
        "file" => {
            let bytes = reference.as_bytes();
            let has_drive = bytes.len() >= 3
                && bytes[0].is_ascii_alphabetic()
                && bytes[1] == b':'
                && (bytes[2] == b'\\' || bytes[2] == b'/');
            let unc = reference.starts_with("\\\\") || reference.starts_with("//");
            let posix = reference.starts_with('/');
            if !(has_drive || unc || posix) {
                return Err(AppError::Validation("本地文件票据必须使用绝对路径".into()));
            }
        }
        _ => {}
    }
    Ok(())
}

pub fn shelf_item_exists(conn: &Connection, item_id: &str) -> AppResult<bool> {
    let exists = conn
        .query_row(
            "SELECT 1 FROM shelf_items WHERE id = ?1",
            params![item_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    Ok(exists)
}

/// 在已开启的事务里创建票据关联，返回**最终生效**的关联 ID。
///
/// 幂等：同一 `owner_type + owner_id + document_ref + document_source` 重复提交时
/// 返回已有行 ID（不是新生成的 ID），调用方必须使用返回值查询，否则会 NotFound。
pub fn create_document_link_tx(
    conn: &Connection,
    input: &LifeDocumentLinkInput,
    now: &str,
) -> AppResult<String> {
    let owner_type = input.owner_type.trim();
    if !matches!(owner_type, "event" | "item") {
        return Err(AppError::Validation(
            "owner_type 只能是 event 或 item".into(),
        ));
    }
    let owner_id = input.owner_id.trim();
    if owner_id.is_empty() {
        return Err(AppError::Validation("owner_id 不能为空".into()));
    }
    let source = input.document_source.trim();
    if !matches!(
        source,
        "capture_asset" | "shelf_item" | "attachment" | "file"
    ) {
        return Err(AppError::Validation("document_source 非法".into()));
    }
    let reference = input.document_ref.trim();
    validate_document_ref(reference, source)?;
    validate_text(reference, "票据引用", 500)?;
    // 已传输必须由「手机上传文件 → 桌面收到 → 回写 remote_ref」产生；
    // 裸创建无法提供远端引用，允许它会造出永远打不开的“已传输”票据。
    let state = match input.transfer_state.as_deref() {
        None | Some("") => "local",
        Some("transferred") => {
            return Err(AppError::Validation(
                "不能直接创建“已传输”票据：远端引用必须由文件互传写入后同步".into(),
            ))
        }
        Some("local") | Some("metadata_only") | Some("missing") => {
            input.transfer_state.as_deref().unwrap()
        }
        Some(_) => return Err(AppError::Validation("transfer_state 非法".into())),
    };
    if let Some(size) = input.byte_size {
        if size < 0 {
            return Err(AppError::Validation("byte_size 不能为负数".into()));
        }
    }
    let name = input.document_name.trim().to_string();
    validate_text(&name, "票据名称", 200)?;
    let mime = input.mime.trim().to_string();
    validate_text(&mime, "MIME", 100)?;

    // owner 必须存在：禁止悬空关联（已软删的对象同样拒绝）。
    if !owner_exists(conn, owner_type, owner_id)? {
        return Err(AppError::NotFound("关联对象不存在或已删除".into()));
    }
    // 暂存架来源必须真实存在：选中后被删除的条目不能留下打不开的关联。
    if source == "shelf_item" && !shelf_item_exists(conn, reference)? {
        return Err(AppError::NotFound(
            "票据文件已不在文件暂存中，请重新选择".into(),
        ));
    }

    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM life_document_links
             WHERE deleted_at IS NULL AND owner_type = ?1 AND owner_id = ?2
               AND document_ref = ?3 AND document_source = ?4",
            params![owner_type, owner_id, reference, source],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }

    let link_id = format!("ldl_{}", Uuid::new_v4());
    conn.execute(
        "INSERT INTO life_document_links
         (id, owner_type, owner_id, document_ref, document_source, document_name, mime,
          byte_size, transfer_state, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            link_id,
            owner_type,
            owner_id,
            reference,
            source,
            name,
            mime,
            input.byte_size,
            state,
            now
        ],
    )?;
    Ok(link_id)
}

/// 软删除票据关联；已删除（或不存在）再次删除视为成功，保持幂等。
/// 只写 `deleted_at`：暂存架条目、采集素材与本地文件都不动。
pub fn delete_document_link_tx(conn: &Connection, link_id: &str, now: &str) -> AppResult<()> {
    let exists: Option<String> = conn
        .query_row(
            "SELECT id FROM life_document_links WHERE id = ?1 AND deleted_at IS NULL",
            params![link_id],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(());
    }
    conn.execute(
        "UPDATE life_document_links SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, link_id],
    )?;
    Ok(())
}
