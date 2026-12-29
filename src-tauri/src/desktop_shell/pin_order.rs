//! 固定项排序：不同来源/表面独立的持久偏好，只排序当前可信清单，不修改 Windows 固定项。
//! 旧设置键只读；显式拖拽保存才创建新域。所有读改写在单一 SQLite writer 事务内比较快照。

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::navigation::target_resolver::list_targets_conn;

use super::apps::{self, DesktopShellApps};
use super::running::RunningSnapshot;
use super::running_apps;
use super::taskbar_pins::{self, PinSource, TaskbarPinsRead, WINPIN_TARGET_PREFIX};

const MAX_ITEMS: usize = 64;
const MAX_ID_CHARS: usize = 300;
const VERSION: u8 = 2;

#[derive(Debug, Clone, Copy)]
pub enum OrderSurface {
    Dock,
    Start,
}

#[derive(Debug, Clone, Copy)]
enum OrderDomain {
    Native,
    Fallback,
}

impl OrderDomain {
    fn for_source(source: PinSource) -> Option<Self> {
        match source {
            PinSource::ShellComplete | PinSource::ShellPartial | PinSource::DirectoryPartial => {
                Some(Self::Native)
            }
            PinSource::LibraryFallback => Some(Self::Fallback),
            PinSource::Unknown => None,
        }
    }
}

impl OrderSurface {
    fn legacy_key(self) -> &'static str {
        match self {
            Self::Dock => "desktop_shell_dock_order",
            Self::Start => "desktop_shell_start_pinned_order",
        }
    }

    fn key(self, domain: OrderDomain) -> &'static str {
        match (self, domain) {
            (Self::Dock, OrderDomain::Native) => "desktop_shell_dock_order_native_v2",
            (Self::Dock, OrderDomain::Fallback) => "desktop_shell_dock_order_fallback_v2",
            (Self::Start, OrderDomain::Native) => "desktop_shell_start_pinned_order_native_v2",
            (Self::Start, OrderDomain::Fallback) => "desktop_shell_start_pinned_order_fallback_v2",
        }
    }
}

/// 当前来源，可见固定项精确集合（字典序），及本表面/来源的持久修订令牌。
/// 后端重新计算全部字段；客户端回传的值不作为授权或事实。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PinOrderSnapshot {
    pub source: PinSource,
    pub active_ids: Vec<String>,
    pub revision: String,
    pub can_reorder: bool,
}

impl PinOrderSnapshot {
    pub fn read_only(source: PinSource, mut active_ids: Vec<String>) -> Self {
        active_ids.sort();
        Self {
            source,
            active_ids,
            revision: String::new(),
            can_reorder: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PinOrderReceipt {
    pub snapshot: PinOrderSnapshot,
    /// 已确认的可见顺序；不暴露持久历史、休眠项或其它来源的内容。
    pub order: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredOrder {
    version: u8,
    generation: String,
    order: Vec<String>,
}

/// 后端真实清单的当前排序范围；收藏只展示前 12，完整库中的其他收藏只用于识别旧休眠项。
#[derive(Debug)]
struct CurrentPins {
    source: PinSource,
    active_ids: Vec<String>,
    known_favorites: HashSet<String>,
}

impl CurrentPins {
    fn from_apps(apps: &DesktopShellApps) -> Self {
        let mut active_ids: Vec<String> = apps
            .pinned
            .iter()
            .map(|app| app.target_id.clone())
            .collect();
        active_ids.sort();
        let known_favorites = if apps.pin_source == PinSource::LibraryFallback {
            apps.all
                .iter()
                .filter(|app| app.favorite)
                .map(|app| app.target_id.clone())
                .collect()
        } else {
            HashSet::new()
        };
        Self {
            source: apps.pin_source,
            active_ids,
            known_favorites,
        }
    }

    fn read_only(&self) -> PinOrderSnapshot {
        PinOrderSnapshot::read_only(self.source, self.active_ids.clone())
    }

    fn source_allows_write(&self) -> bool {
        matches!(
            self.source,
            PinSource::ShellComplete | PinSource::LibraryFallback
        ) && !self.active_ids.is_empty()
    }
}

struct OrderState {
    order: Vec<String>,
    revision: String,
}

fn invalid_order() -> AppError {
    AppError::Validation("固定项排序包含无效、重复或超限的标识；未保存任何变化".into())
}

fn stale_order() -> AppError {
    AppError::Conflict("固定项清单或排序已变化，请刷新后重试".into())
}

fn invalid_storage() -> AppError {
    AppError::Validation("固定项排序记录无法安全读取，已保留原记录".into())
}

fn validate_order(ids: &[String]) -> AppResult<()> {
    if ids.len() > MAX_ITEMS {
        return Err(invalid_order());
    }
    let mut seen = HashSet::new();
    if ids.iter().any(|id| {
        id.is_empty()
            || id.trim() != id
            || id.chars().any(char::is_control)
            || id.chars().count() > MAX_ID_CHARS
            || id == WINPIN_TARGET_PREFIX
            || !seen.insert(id)
    }) {
        return Err(invalid_order());
    }
    Ok(())
}

fn raw_order(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()?)
}

/// 旧序列只按可确认身份做投影；无证据的旧库 ID 不猜来源，其原始记录始终保留。
fn legacy_projection(old: Vec<String>, current: &CurrentPins, domain: OrderDomain) -> Vec<String> {
    let active: HashSet<&str> = current.active_ids.iter().map(String::as_str).collect();
    old.into_iter()
        .filter(|id| {
            active.contains(id.as_str())
                || match domain {
                    OrderDomain::Native => id.starts_with(WINPIN_TARGET_PREFIX),
                    OrderDomain::Fallback => current.known_favorites.contains(id),
                }
        })
        .collect()
}

fn revision(
    key: &str,
    from_legacy: bool,
    raw: Option<&str>,
    order: &[String],
) -> AppResult<String> {
    // 绑定精确域/原始字节及旧投影。新记录每次显式写入另有独立 generation，防止顺序 ABA。
    let input = serde_json::to_vec(&(key, from_legacy, raw, order))?;
    Ok(format!("{:x}", Sha256::digest(input)))
}

fn read_state(
    conn: &Connection,
    surface: OrderSurface,
    current: &CurrentPins,
    domain: OrderDomain,
) -> AppResult<OrderState> {
    let key = surface.key(domain);
    if let Some(raw) = raw_order(conn, key)? {
        let stored: StoredOrder = serde_json::from_str(&raw).map_err(|_| invalid_storage())?;
        if stored.version != VERSION
            || uuid::Uuid::parse_str(&stored.generation).map_or(true, |id| id.is_nil())
        {
            return Err(invalid_storage());
        }
        validate_order(&stored.order).map_err(|_| invalid_storage())?;
        let revision = revision(key, false, Some(&raw), &stored.order)?;
        return Ok(OrderState {
            order: stored.order,
            revision,
        });
    }

    let raw = raw_order(conn, surface.legacy_key())?;
    let old: Vec<String> = match raw.as_ref() {
        Some(raw) => serde_json::from_str(raw).map_err(|_| invalid_storage())?,
        None => Vec::new(),
    };
    validate_order(&old).map_err(|_| invalid_storage())?;
    let order = legacy_projection(old, current, domain);
    let revision = revision(key, true, raw.as_deref(), &order)?;
    Ok(OrderState { order, revision })
}

/// 只替换已有顺序中的活跃槽，休眠项保持原相对顺序；新活跃项可追加，不能静默截断。
fn merge_order(old: &[String], order: &[String]) -> AppResult<Vec<String>> {
    let active: HashSet<&str> = order.iter().map(String::as_str).collect();
    let mut pending = order.iter();
    let mut merged = Vec::new();
    for previous in old {
        if active.contains(previous.as_str()) {
            if let Some(next) = pending.next() {
                merged.push(next.clone());
            }
        } else {
            merged.push(previous.clone());
        }
    }
    merged.extend(pending.cloned());
    validate_order(&merged)?;
    Ok(merged)
}

fn snapshot(current: &CurrentPins, state: &OrderState) -> PinOrderSnapshot {
    // 若活跃项或活跃+休眠并集超限，保留已确认序列并明确禁止保存，不丢历史来满足限制。
    let can_reorder = current.source_allows_write()
        && validate_order(&current.active_ids).is_ok()
        && merge_order(&state.order, &current.active_ids).is_ok();
    PinOrderSnapshot {
        source: current.source,
        active_ids: current.active_ids.clone(),
        revision: state.revision.clone(),
        can_reorder,
    }
}

fn presentation(
    conn: &Connection,
    surface: OrderSurface,
    current: &CurrentPins,
) -> AppResult<(PinOrderSnapshot, Vec<String>)> {
    let Some(domain) = OrderDomain::for_source(current.source) else {
        return Ok((current.read_only(), Vec::new()));
    };
    match read_state(conn, surface, current, domain) {
        Ok(state) => Ok((snapshot(current, &state), state.order)),
        // 损坏的排序偏好不妨碍应用列表查看，也绝不当成空历史覆盖；真正读取错误继续传播。
        Err(AppError::Validation(_)) => Ok((current.read_only(), Vec::new())),
        Err(error) => Err(error),
    }
}

pub(super) fn apply_saved_orders(conn: &Connection, apps: &mut DesktopShellApps) -> AppResult<()> {
    let current = CurrentPins::from_apps(apps);
    let (dock_snapshot, dock) = presentation(conn, OrderSurface::Dock, &current)?;
    let (start_snapshot, start) = presentation(conn, OrderSurface::Start, &current)?;
    running_apps::apply_dock_order(&mut apps.dock, &dock);
    apps::apply_pinned_order(&mut apps.pinned, &start);
    apps.dock_order_snapshot = dock_snapshot;
    apps.start_order_snapshot = start_snapshot;
    Ok(())
}

fn validate_request(expected: &PinOrderSnapshot, order: &[String]) -> AppResult<()> {
    if !expected.can_reorder
        || !matches!(
            expected.source,
            PinSource::ShellComplete | PinSource::LibraryFallback
        )
        || expected.revision.is_empty()
        || expected.revision.len() != 64
        || !expected.revision.bytes().all(|b| b.is_ascii_hexdigit())
        || order.is_empty()
    {
        return Err(stale_order());
    }
    validate_order(&expected.active_ids)?;
    validate_order(order)?;
    let mut supplied = order.to_vec();
    supplied.sort();
    if supplied != expected.active_ids {
        return Err(stale_order());
    }
    Ok(())
}

/// 同一事务内重新读取来源域记录、比较修订及可信完整可见集合、合并休眠项再一次写入。
fn save_current(
    conn: &Connection,
    surface: OrderSurface,
    current: &CurrentPins,
    expected: &PinOrderSnapshot,
    order: &[String],
) -> AppResult<PinOrderReceipt> {
    validate_request(expected, order)?;
    if !current.source_allows_write()
        || expected.source != current.source
        || expected.active_ids != current.active_ids
    {
        return Err(stale_order());
    }
    let domain = OrderDomain::for_source(current.source).ok_or_else(stale_order)?;
    let state = read_state(conn, surface, current, domain)?;
    if *expected != snapshot(current, &state) {
        return Err(stale_order());
    }
    let merged = merge_order(&state.order, order)?;
    let stored = StoredOrder {
        version: VERSION,
        generation: uuid::Uuid::new_v4().to_string(),
        order: merged,
    };
    let raw = serde_json::to_string(&stored)?;
    let key = surface.key(domain);
    let revision = revision(key, false, Some(&raw), &stored.order)?;
    conn.execute(
        "INSERT INTO application_settings (key,value,updated_at) VALUES (?1,?2,?3)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        rusqlite::params![key, raw, crate::agents::now_iso()],
    )?;
    let state = OrderState {
        order: stored.order,
        revision,
    };
    Ok(PinOrderReceipt {
        snapshot: snapshot(current, &state),
        order: order.to_vec(),
    })
}

/// 原生只读扫描在事务之外；事务内复用真实应用库查询和纯投影，避免库集合在 CAS 前失效。
fn save_from_read(
    db: &Db,
    surface: OrderSurface,
    expected: &PinOrderSnapshot,
    order: &[String],
    pins: Option<&TaskbarPinsRead>,
) -> AppResult<PinOrderReceipt> {
    db.with_transaction(|conn| {
        let targets = list_targets_conn(conn, false)?;
        let apps = apps::shell_apps_from_pin_read(targets, &RunningSnapshot::default(), pins);
        let current = CurrentPins::from_apps(&apps);
        save_current(conn, surface, &current, expected, order)
    })
}

pub fn save_order(
    db: &Db,
    surface: OrderSurface,
    expected: &PinOrderSnapshot,
    order: &[String],
) -> AppResult<PinOrderReceipt> {
    validate_request(expected, order)?;
    let pins = taskbar_pins::read_taskbar_pins(true);
    save_from_read(db, surface, expected, order, pins.as_ref())
}

#[cfg(test)]
mod tests;
