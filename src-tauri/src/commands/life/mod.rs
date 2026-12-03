//! 生活效率系统 v1：生活记录、商品购买历史、票据关联。
//!
//! 边界（对应任务书第二～五、七、十节）：
//! - 只新增 `life_*` 四张表，**不复制任务系统**：生活待办仍走 `tasks`，生活页只按
//!   `category = '生活'` 读取既有任务；
//! - 金额一律用最小货币单位的整数（`*_minor`）存储与累计，解析入口只接受十进制字符串，
//!   不允许浮点数进入累计路径；
//! - `quantity_value` 用规范化十进制文本（最多 3 位小数），支持小数且跨端逐字一致；
//! - 购买日期 `life_events.occurred_at` 与实际发生时间一致，绝不拿 `created_at` 代替；
//! - 票据只存引用（`life_document_links.document_ref`），不复制图片字节；删除关联不等于
//!   删除原文件；
//! - 同步走既有 `sync_changes` 日志：本迁移为四张表建立触发器，同步实体名见
//!   `life_sync_entity_names`（`life_item` / `life_event` / `life_event_item` /
//!   `life_document_link`）。
//!
//! 字段契约是跨端唯一标准：移动端 `apps/mobile/src/db/life.ts` 与桌面前端
//! `src/lib/lifeBridge.ts` 必须逐字段对齐，不得各自发明字段名。

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};

use rusqlite::{params, Connection, OptionalExtension};

use serde::{Deserialize, Serialize};

use std::collections::HashMap;

use std::sync::Arc;

use tauri::State;

use uuid::Uuid;

use crate::db::Db;

use crate::error::{AppError, AppResult};

/// v65：生活效率系统四张核心表（life_items / life_events / life_event_items /
/// life_document_links）+ 同步变更触发器。append-only：不改动 v1–v64。
pub const MIGRATION_65: (i64, &str) = (
    65,
    r#"
-- 商品/物品主数据：同一 normalized_name 只允许一条有效记录。
CREATE TABLE life_items (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  aliases TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX idx_life_items_normalized
  ON life_items(normalized_name) WHERE deleted_at IS NULL;
CREATE INDEX idx_life_items_name ON life_items(name);

-- 实际发生的生活事件。occurred_at 是真实发生日期，created_at 是录入时间。
CREATE TABLE life_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL DEFAULT 'purchase'
    CHECK (event_type IN ('purchase','maintenance','general')),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL,
  merchant TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','capture')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_life_events_occurred
  ON life_events(event_type, occurred_at DESC, created_at DESC, id DESC);
CREATE INDEX idx_life_events_deleted ON life_events(deleted_at);

-- 一次购买涉及的具体商品。保留原始名称快照；金额为最小货币单位整数。
CREATE TABLE life_event_items (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES life_items(id) ON DELETE SET NULL,
  item_name_snapshot TEXT NOT NULL,
  quantity_value TEXT,
  quantity_unit TEXT NOT NULL DEFAULT '',
  unit_price_minor INTEGER,
  total_price_minor INTEGER,
  currency TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_life_event_items_item ON life_event_items(item_id);
CREATE INDEX idx_life_event_items_event ON life_event_items(event_id);

-- 票据与生活记录的关联。owner 为多态引用（event/item），由命令层校验存在性；
-- document_ref 指向既有采集素材/文件暂存/本地文件，不复制字节。
CREATE TABLE life_document_links (
  id TEXT PRIMARY KEY NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('event','item')),
  owner_id TEXT NOT NULL,
  document_ref TEXT NOT NULL,
  document_source TEXT NOT NULL
    CHECK (document_source IN ('capture_asset','shelf_item','attachment','file')),
  document_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT '',
  byte_size INTEGER,
  transfer_state TEXT NOT NULL DEFAULT 'local'
    CHECK (transfer_state IN ('local','metadata_only','transferred','missing')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX idx_life_document_links_owner
  ON life_document_links(owner_type, owner_id, document_ref, document_source)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_life_document_links_event ON life_document_links(owner_id);

-- 同步变更日志：与任务/笔记/收集箱同一张 sync_changes，实体名见模块文档。
CREATE TRIGGER trg_sync_life_items_insert AFTER INSERT ON life_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_item', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_items_update AFTER UPDATE ON life_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_item', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_items_delete AFTER DELETE ON life_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_item', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER trg_sync_life_events_insert AFTER INSERT ON life_events BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_events_update AFTER UPDATE ON life_events BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_events_delete AFTER DELETE ON life_events BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER trg_sync_life_event_items_insert AFTER INSERT ON life_event_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event_item', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_event_items_update AFTER UPDATE ON life_event_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event_item', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_event_items_delete AFTER DELETE ON life_event_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_event_item', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER trg_sync_life_document_links_insert AFTER INSERT ON life_document_links BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_document_link', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_document_links_update AFTER UPDATE ON life_document_links BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_document_link', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_life_document_links_delete AFTER DELETE ON life_document_links BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('life_document_link', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
"#,
);

/// 同步实体名（桌面 pull/push 与移动端协议共用，不得改名）。
pub const SYNC_ENTITIES: [&str; 4] = [
    "life_item",
    "life_event",
    "life_event_item",
    "life_document_link",
];

/// v66：票据关联补充「桌面端实际收到原图」的稳定引用。
/// 65 已创建基础表；本迁移只做加列，兼容已经跑过 65 的开发库与旧用户原地升级。
pub const MIGRATION_66: (i64, &str) = (
    66,
    r#"
ALTER TABLE life_document_links ADD COLUMN remote_ref TEXT;
ALTER TABLE life_document_links ADD COLUMN remote_source TEXT
  CHECK (remote_source IN ('shelf_item','file'));
"#,
);

/// v67：金额精度跨端一致。
/// 旧数据默认 scale=2，保持历史金额按原两位解释；新记录按货币精度显式写入
/// （CNY/USD=2、JPY=0、KWD=3 等），显示、编辑回显与同步都使用该行自己的 scale。
pub const MIGRATION_67: (i64, &str) = (
    67,
    r#"
ALTER TABLE life_event_items ADD COLUMN amount_scale INTEGER NOT NULL DEFAULT 2;
"#,
);

// ── 格式化与解析（跨端契约）────────────────────────────────

/// 单笔金额上限（最小货币单位）。与移动端 `MAX_AMOUNT_MINOR` 相同：
/// 超出后 JS `Number` 不再能安全表示，两端宁可拒绝也不静默丢精度。
pub(crate) const MAX_AMOUNT_MINOR: i64 = 1_000_000_000_000;

/// 数量整数部分最大位数。与移动端 `MAX_QUANTITY_INT_DIGITS` 相同。
pub(crate) const MAX_QUANTITY_INT_DIGITS: usize = 12;

// ── 数据模型（前端与移动端逐字段对齐）──────────────────────

// ── 查询实现 ────────────────────────────────────────────────

const ITEM_SUMMARY_SQL: &str = r#"
WITH purchases AS (
  SELECT ei.item_id AS item_id,
         e.id AS event_id,
         e.occurred_at AS occurred_at,
         e.created_at AS event_created_at,
         ei.quantity_value AS quantity_value,
         ei.quantity_unit AS quantity_unit,
         ei.unit_price_minor AS unit_price_minor,
         ei.total_price_minor AS total_price_minor,
         ei.currency AS currency,
         ei.amount_scale AS amount_scale,
         ROW_NUMBER() OVER (
           PARTITION BY ei.item_id
           ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
         ) AS rn,
         COUNT(*) OVER (PARTITION BY ei.item_id) AS cnt
  FROM life_event_items ei
  JOIN life_events e ON e.id = ei.event_id
  WHERE e.event_type = 'purchase' AND e.deleted_at IS NULL
)
SELECT i.id, i.name, i.normalized_name, i.category, i.note, i.aliases, i.updated_at,
       p.occurred_at, p.quantity_value, p.quantity_unit, p.unit_price_minor,
       p.total_price_minor, p.currency, p.amount_scale, p.cnt,
       (SELECT p2.occurred_at FROM purchases p2 WHERE p2.item_id = i.id AND p2.rn = 2) AS prev_at
FROM life_items i
LEFT JOIN purchases p ON p.item_id = i.id AND p.rn = 1
WHERE i.deleted_at IS NULL
"#;

// ── 命令层 ──────────────────────────────────────────────────

#[tauri::command]
pub fn life_items_list(
    db: State<'_, Arc<Db>>,
    filter: Option<LifeItemFilter>,
) -> AppResult<Vec<LifeItemSummary>> {
    let filter = filter.unwrap_or_default();
    db.with_read(|conn| list_life_items_inner(conn, &filter))
}

#[tauri::command]
pub fn life_item_history(
    db: State<'_, Arc<Db>>,
    item_id: String,
    limit: Option<u32>,
) -> AppResult<LifeItemHistory> {
    let limit = limit.unwrap_or(40).clamp(1, 200) as i64;
    db.with_read(|conn| {
        let item = load_life_item_summary(conn, &item_id)?
            .ok_or_else(|| AppError::NotFound("商品不存在或已删除".into()))?;
        let mut purchases = list_purchases_for_item(conn, &item_id, limit)?;
        attach_event_links(conn, &mut purchases)?;
        let total_count = item.purchase_count;
        Ok(LifeItemHistory {
            item,
            purchases,
            total_count,
        })
    })
}

#[tauri::command]
pub fn life_events_recent(
    db: State<'_, Arc<Db>>,
    limit: Option<u32>,
    event_type: Option<String>,
) -> AppResult<Vec<LifeEventSummary>> {
    let limit = limit.unwrap_or(20).clamp(1, 100) as i64;
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT e.id, e.event_type, e.title, e.description, e.occurred_at, e.merchant,
                    (SELECT GROUP_CONCAT(ei.item_name_snapshot, '、')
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
                        .unwrap_or_default()
                        .split('、')
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                        .collect(),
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
    })
}

#[tauri::command]
pub fn life_event_detail(db: State<'_, Arc<Db>>, event_id: String) -> AppResult<LifeEventDetail> {
    db.with_read(|conn| load_event_detail(conn, &event_id))
}

#[tauri::command]
pub fn life_overview(db: State<'_, Arc<Db>>) -> AppResult<LifeOverview> {
    db.with_read(|conn| {
        let item_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM life_items WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let purchase_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM life_events WHERE event_type = 'purchase' AND deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let receipt_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM life_document_links WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let cutoff = to_iso(Utc::now() - chrono::Duration::days(30));
        let purchases_last_30_days: i64 = conn.query_row(
            "SELECT COUNT(*) FROM life_events
             WHERE event_type = 'purchase' AND deleted_at IS NULL AND occurred_at >= ?1",
            params![cutoff],
            |r| r.get(0),
        )?;
        Ok(LifeOverview {
            item_count,
            purchase_count,
            receipt_count,
            purchases_last_30_days,
        })
    })
}

#[tauri::command]
pub fn life_event_create(
    db: State<'_, Arc<Db>>,
    input: LifeEventInput,
) -> AppResult<LifeEventDetail> {
    let event_type = match input.event_type.as_deref() {
        Some("maintenance") => "maintenance",
        Some("general") => "general",
        Some("purchase") | None => "purchase",
        Some(other) => return Err(AppError::Validation(format!("不支持的事件类型：{}", other))),
    };
    let source = match input.source.as_deref() {
        Some("capture") => "capture",
        Some("manual") | None => "manual",
        Some(other) => return Err(AppError::Validation(format!("不支持的事件来源：{}", other))),
    };
    let items = input.items.clone().unwrap_or_default();
    if event_type == "purchase" && items.is_empty() {
        return Err(AppError::Validation("购买记录至少需要一个商品".into()));
    }
    let occurred_at = parse_occurred_at(input.occurred_at.as_deref().unwrap_or(""))?;
    let merchant = input.merchant.as_deref().unwrap_or("").trim().to_string();
    validate_text(&merchant, "商家", 80)?;
    let description = input
        .description
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_string();
    validate_text(&description, "描述", 2000)?;
    let title = {
        let provided = input.title.as_deref().unwrap_or("").trim().to_string();
        if provided.is_empty() {
            if event_type == "purchase" {
                let names: Vec<String> = items
                    .iter()
                    .filter_map(|i| i.name.as_deref().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect();
                if names.is_empty() {
                    "购买记录".to_string()
                } else {
                    format!("购买 {}", names.join("、"))
                }
            } else {
                "生活记录".to_string()
            }
        } else {
            provided
        }
    };
    validate_text(&title, "标题", 120)?;

    let event_id = format!("le_{}", Uuid::new_v4());
    let now = now_iso();
    let db_ref: &Db = &**db;
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO life_events
             (id, event_type, title, description, occurred_at, merchant, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![event_id, event_type, title, description, occurred_at, merchant, source, now],
        )?;
        for item in &items {
            let (item_id, snapshot) = resolve_item_in_tx(conn, item, &now)?;
            let (quantity, unit, unit_price, total_price, currency, amount_scale, note) =
                build_event_item_values(db_ref, item)?;
            let row_id = format!("lei_{}", Uuid::new_v4());
            conn.execute(
                "INSERT INTO life_event_items
                 (id, event_id, item_id, item_name_snapshot, quantity_value, quantity_unit,
                  unit_price_minor, total_price_minor, currency, amount_scale, note,
                  created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                params![
                    row_id,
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
        Ok(())
    })?;
    db.with_read(|conn| load_event_detail(conn, &event_id))
}

#[tauri::command]
pub fn life_event_update(
    db: State<'_, Arc<Db>>,
    event_id: String,
    input: LifeEventInput,
) -> AppResult<LifeEventDetail> {
    let now = now_iso();
    let db_ref: &Db = &**db;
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
                            Some(name) => (Some(id.to_string()), name),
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
                                    let (new_id, snapshot) = resolve_item_in_tx(conn, item, &now)?;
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
                    build_event_item_values(db_ref, item)?;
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
                    build_event_item_values(db_ref, item)?;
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

#[tauri::command]
pub fn life_event_delete(db: State<'_, Arc<Db>>, event_id: String) -> AppResult<()> {
    let now = now_iso();
    db.with_transaction(|conn| {
        load_event(conn, &event_id)?
            .ok_or_else(|| AppError::NotFound("生活记录不存在或已删除".into()))?;
        // 软删除事件本身；子行硬删除（触发器写墓碑，手机端按墓碑清副本），
        // 避免留下孤儿行让两端计数不一致。
        conn.execute(
            "UPDATE life_events SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![now, event_id],
        )?;
        conn.execute(
            "DELETE FROM life_event_items WHERE event_id = ?1",
            params![event_id],
        )?;
        // 关联只解除，不删除任何原始文件。
        conn.execute(
            "UPDATE life_document_links SET deleted_at = ?1, updated_at = ?1
             WHERE owner_type = 'event' AND owner_id = ?2 AND deleted_at IS NULL",
            params![now, event_id],
        )?;
        Ok(())
    })
}

/// 规则化快捷查询：不引入 AI，也不返回任何预置示例数据。
#[tauri::command]
pub fn life_quick_query(db: State<'_, Arc<Db>>, text: String) -> AppResult<LifeQuickQueryResult> {
    let keyword = extract_query_keyword(&text);
    if keyword.is_empty() {
        return Ok(LifeQuickQueryResult {
            intent: "none".into(),
            keyword: String::new(),
            matched_by: "empty".into(),
            item: None,
            purchases: Vec::new(),
            total_count: 0,
            last_purchase_at: None,
            interval_days: None,
            message: "请输入商品名称".into(),
        });
    }
    db.with_read(|conn| {
        let normalized = normalize_name(&keyword);
        let by_exact: Option<String> = conn
            .query_row(
                "SELECT id FROM life_items WHERE normalized_name = ?1 AND deleted_at IS NULL",
                params![normalized],
                |row| row.get(0),
            )
            .optional()?;
        let (item_id, matched_by) = match by_exact {
            Some(id) => (Some(id), "name"),
            None => {
                let by_alias: Option<String> = conn
                    .query_row(
                        "SELECT id FROM life_items
                         WHERE deleted_at IS NULL AND aliases LIKE ?1 ESCAPE '\\'
                         ORDER BY name ASC LIMIT 1",
                        params![like_pattern(&keyword)],
                        |row| row.get(0),
                    )
                    .optional()?;
                match by_alias {
                    Some(id) => (Some(id), "alias"),
                    None => {
                        // 前缀/包含兜底：只用于定位，不合并商品。
                        let by_partial: Option<String> = conn
                            .query_row(
                                "SELECT i.id FROM life_items i
                                 WHERE i.deleted_at IS NULL AND (
                                   i.normalized_name LIKE ?1 ESCAPE '\\' OR i.name LIKE ?1 ESCAPE '\\')
                                   AND EXISTS (
                                     SELECT 1 FROM life_event_items ei
                                     JOIN life_events e ON e.id = ei.event_id
                                     WHERE ei.item_id = i.id AND e.deleted_at IS NULL
                                   )
                                 ORDER BY LENGTH(i.normalized_name) ASC, i.name ASC LIMIT 1",
                                params![like_pattern(&normalized)],
                                |row| row.get(0),
                            )
                            .optional()?;
                        match by_partial {
                            Some(id) => (Some(id), "partial"),
                            None => (None, "none"),
                        }
                    }
                }
            }
        };
        let Some(item_id) = item_id else {
            return Ok(LifeQuickQueryResult {
                intent: "none".into(),
                keyword,
                matched_by: "none".into(),
                item: None,
                purchases: Vec::new(),
                total_count: 0,
                last_purchase_at: None,
                interval_days: None,
                message: "尚无购买记录".into(),
            });
        };
        let item = load_life_item_summary(conn, &item_id)?
            .ok_or_else(|| AppError::NotFound("商品不存在或已删除".into()))?;
        let mut purchases = list_purchases_for_item(conn, &item_id, 40)?;
        attach_event_links(conn, &mut purchases)?;
        let total_count = item.purchase_count;
        let message = if total_count == 0 {
            "尚无购买记录".to_string()
        } else {
            match item.last_purchase_at.as_deref() {
                Some(last) => format!("最近一次购买：{}", display_date(last)),
                None => "尚无购买记录".to_string(),
            }
        };
        Ok(LifeQuickQueryResult {
            intent: if total_count > 0 {
                "purchase_history".into()
            } else {
                "none".into()
            },
            keyword,
            matched_by: matched_by.into(),
            last_purchase_at: item.last_purchase_at.clone(),
            interval_days: item.interval_days,
            total_count,
            item: Some(item),
            purchases,
            message,
        })
    })
}

#[tauri::command]
pub fn life_document_link_create(
    db: State<'_, Arc<Db>>,
    input: LifeDocumentLinkInput,
) -> AppResult<LifeDocumentLink> {
    let now = now_iso();
    let actual_link_id = db.with_transaction(|conn| create_document_link_tx(conn, &input, &now))?;
    db.with_read(|conn| {
        load_link(conn, &actual_link_id)?.ok_or_else(|| AppError::NotFound("票据关联不存在".into()))
    })
}

/// 单个票据关联（全局搜索定位票据时必须先确认 owner_type 与 owner_id，
/// 不能靠“事件打不开就当商品”的异常回退来猜）。
#[tauri::command]
pub fn life_document_link_get(
    db: State<'_, Arc<Db>>,
    link_id: String,
) -> AppResult<Option<LifeDocumentLink>> {
    db.with_read(|conn| load_link(conn, &link_id))
}

#[tauri::command]
pub fn life_document_link_delete(db: State<'_, Arc<Db>>, link_id: String) -> AppResult<()> {
    let now = now_iso();
    db.with_transaction(|conn| delete_document_link_tx(conn, &link_id, &now))
}

#[tauri::command]
pub fn life_document_links_list(
    db: State<'_, Arc<Db>>,
    owner_type: Option<String>,
    owner_id: Option<String>,
) -> AppResult<Vec<LifeDocumentLink>> {
    db.with_read(|conn| load_links(conn, owner_type.as_deref(), owner_id.as_deref()))
}

// ── 测试 ────────────────────────────────────────────────────

#[cfg(test)]
#[path = "../life_tests.rs"]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
