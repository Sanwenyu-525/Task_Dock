//! Agent 行动中心：把散落的 Agent 事件聚合成「需要人处理的动作」。
//!
//! 语义分层（v0.5.2 重构）：
//! - 「需介入」：当前轮次真的停在 `waiting` / `failed` 且尚未确认；授权类型是
//!   最新消息的关键词推断（UI 必须标注「推断」），不是权限系统；
//! - 「通知」：尚未被当前需介入状态代表的未读通知（任务提醒、已恢复轮次遗留的
//!   失败通知）；已完成/断连通知只进历史，不计入徽标；
//! - 「历史」：最近 30 天真实轮次（运行中/已完成/历史等待/已恢复失败/断连），
//!   只读展示，不产生待办。
//!
//! 正确性约束：
//! - 状态只读 `agent_runs` 的当前状态（最新事件胜出），不按事件窗口猜测；
//! - 确认只写 `action_acks` / 通知已读，绝不改 `agent_runs` / `agent_sessions`；
//! - 确认后同一轮次有新事件（受理时间晚于确认时间）会重新出现；
//! - 自测/压测/模拟来源（origin <> 'real'）永不进入行动中心或徽标；
//! - 计数全部来自显式 SQL 聚合，与筛选、分页无关；分页使用 keyset 游标，
//!   新事件插入不会导致旧页丢失、重复或重排。

use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::AppResult;

mod acknowledgements;
mod notifications;
mod pagination;
mod query;
mod runs;
mod summary;

pub use acknowledgements::{ack, open_session_target, unack};

use notifications::notification_rows;
use query::load_task_map;
use runs::{history_rows, intervene_rows};
use summary::{coverage, load_counts};

pub const ITEM_LIMIT_DEFAULT: usize = 40;
pub const ITEM_LIMIT_MAX: usize = 200;
const HISTORY_LOOKBACK_DAYS: i64 = 30;

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ActionFilter {
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    /// failed | authorization | waiting_input | running | completed | disconnected | reminder
    #[serde(default)]
    pub kind: Option<String>,
    /// 0=P0 … 3=P3
    #[serde(default)]
    pub priority: Option<u8>,
    #[serde(default)]
    pub include_acked: bool,
    /// intervention | notification | history（缺省 intervention）
    #[serde(default)]
    pub category: Option<String>,
    /// keyset 游标：只能来自上一页的 next_cursor
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionItem {
    /// 稳定 ID：`run:<轮次行 ID>` 或 `notification:<通知 ID>`
    pub id: String,
    /// intervention | notification | history
    pub category: String,
    pub kind: String,
    /// 0=P0 最高 … 3=P3
    pub priority: u8,
    pub source_id: String,
    pub source_name: String,
    pub session_external_id: String,
    pub run_row_id: Option<String>,
    pub run_external_id: Option<String>,
    pub task_id: Option<String>,
    pub task_title: Option<String>,
    pub title: String,
    pub message: String,
    pub occurred_at: String,
    pub acked: bool,
    /// 「需授权」是关键词推断，UI 必须标注
    pub authorization_inferred: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoverageRow {
    pub source_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub verified: bool,
    pub transport_verified: bool,
    /// 仅 enabled && transport_verified 才算真正接入监控
    pub monitored: bool,
    pub last_event_at: Option<String>,
    /// live | stale | no-events | disabled | not-configured
    pub level: String,
    /// 给用户看的一句话说明（为什么是当前级别）
    pub explanation: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ActionCounts {
    /// 需介入：当前失败（未确认）
    pub failed: usize,
    /// 需介入：等待授权（关键词推断，未确认）
    pub authorization: usize,
    /// 需介入：等待输入（未确认）
    pub waiting_input: usize,
    /// 未读任务提醒
    pub reminder: usize,
    /// 通知总数（提醒 + 未被当前状态代表的失败等）
    pub notification: usize,
    /// 历史：运行中
    pub running: usize,
    /// 历史：已完成
    pub completed: usize,
    /// 历史：连接中断
    pub disconnected: usize,
    /// 历史总轮次（最近 30 天）
    pub history: usize,
    /// 需介入总数
    pub intervention: usize,
    /// 徽标数 = 需介入 + 通知（两者不重叠）
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionFeed {
    pub items: Vec<ActionItem>,
    /// 全局计数（非筛选、非分页），用于徽标与分类标签
    pub counts: ActionCounts,
    pub coverage: Vec<CoverageRow>,
    pub generated_at: String,
    /// 本次查询的分类
    pub category: String,
    /// 该分类在数据库中的总条数（与筛选无关）
    pub db_total: usize,
    /// 当前筛选命中的总条数（与分页无关）
    pub filtered_total: usize,
    /// 本页之后前端累计已加载的条数由前端维护；此处为当前返回页条数
    pub loaded: usize,
    pub has_more: bool,
    pub next_cursor: Option<String>,
    /// 模块开关；false 时 items 恒为空，Agent 事件仍照常入库。
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Category {
    Intervention,
    Notification,
    History,
}

impl Category {
    fn parse(raw: Option<&str>) -> Self {
        match raw {
            Some("notification") => Self::Notification,
            Some("history") => Self::History,
            _ => Self::Intervention,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Intervention => "intervention",
            Self::Notification => "notification",
            Self::History => "history",
        }
    }
}

#[derive(Debug, Clone)]
struct TaskMapping {
    id: String,
    title: String,
    status: String,
    updated_at: String,
}

struct Paged {
    items: Vec<ActionItem>,
    filtered_total: usize,
    has_more: bool,
    next_cursor: Option<String>,
}

fn empty_feed(category: Category) -> ActionFeed {
    ActionFeed {
        items: Vec::new(),
        counts: ActionCounts::default(),
        coverage: Vec::new(),
        generated_at: crate::agents::now_iso(),
        category: category.as_str().to_string(),
        db_total: 0,
        filtered_total: 0,
        loaded: 0,
        has_more: false,
        next_cursor: None,
        enabled: false,
    }
}

pub fn feed(db: &Db, filter: &ActionFilter) -> AppResult<ActionFeed> {
    let category = Category::parse(filter.category.as_deref());
    // 模块关闭：不聚合、不推送动作；Agent 事件接入与历史不受影响
    if !crate::db::Settings::load(db)?.actions_enabled {
        return Ok(empty_feed(category));
    }
    let limit = filter
        .limit
        .unwrap_or(ITEM_LIMIT_DEFAULT)
        .clamp(1, ITEM_LIMIT_MAX);
    let cutoff = (Utc::now() - Duration::days(HISTORY_LOOKBACK_DAYS)).to_rfc3339();
    db.with_read(|conn| {
        let counts = load_counts(conn, &cutoff)?;
        let coverage = coverage(conn)?;
        let task_map = load_task_map(conn)?;
        let paged = match category {
            Category::Intervention => intervene_rows(conn, filter, &task_map, limit)?,
            Category::Notification => notification_rows(conn, filter, &task_map, limit)?,
            Category::History => history_rows(conn, filter, &task_map, limit, &cutoff)?,
        };
        let db_total = match category {
            Category::Intervention => counts.intervention,
            Category::Notification => counts.notification,
            Category::History => counts.history,
        };
        let loaded = paged.items.len();
        Ok(ActionFeed {
            items: paged.items,
            counts,
            coverage,
            generated_at: crate::agents::now_iso(),
            category: category.as_str().to_string(),
            db_total,
            filtered_total: paged.filtered_total,
            loaded,
            has_more: paged.has_more,
            next_cursor: paged.next_cursor,
            enabled: true,
        })
    })
}

#[cfg(test)]
mod tests;
