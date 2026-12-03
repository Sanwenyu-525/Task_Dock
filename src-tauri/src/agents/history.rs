//! Agent 历史会话 / 轮次的后端分页查询（P1-02）。
//!
//! 实时快照（`snapshot_query`）只取最多 200 个实时会话 / 300 个实时轮次，用于监控树、
//! 状态聚合与托盘；它**不是**历史数据源。本模块提供独立的只读分页查询：
//! 数量由独立 `COUNT(*)` 聚合给出，翻页使用 keyset 游标，因此不受快照上限影响，
//! 也不会因为深页 `OFFSET` 越来越慢。前端「历史会话」「历史搜索结果」「会话轮次」
//! 都按需调用这里的查询，快照仍只负责实时状态。
//!
//! 排序与游标稳定性：
//! - 会话：`(last_seen_at DESC, id DESC)`；轮次：`(updated_at DESC, id DESC)`。
//! - 游标由本模块签发（不透明 JSON 字符串），调用方不得自行构造；会话游标与轮次
//!   游标结构不同，混用会被拒绝。
//! - 翻页期间新插入的更晚记录只会出现在游标之前（已加载区域），不会造成重复；
//!   旧记录仍然按稳定顺序出现在后续页。已有记录若因新事件更新 `last_seen_at` 而
//!   移到游标之前，会由实时分区展示，历史分页不会重复返回它。
//!
//! 关键词匹配范围：会话标题、`external_id`、关联轮次 `task_title`。`LIKE` 的大小写
//! 折叠与 SQLite 一致（ASCII 不区分大小写；中文等无大小写字符按原样匹配），
//! `%` / `_` / `\` 会被转义为字面量，不会被当成通配符。

use serde::{Deserialize, Serialize};

use crate::db::{AgentRun, Db};
use crate::error::{AppError, AppResult};

/// 单页上限：前端「显示更多」每次 10 条，搜索结果也复用该上限。
const MAX_LIMIT: i64 = 100;
const DEFAULT_LIMIT: i64 = 20;
const MAX_KEYWORD_LEN: usize = 200;
const MAX_FILTER_ID_LEN: usize = 256;
const CURSOR_VERSION: u8 = 1;
const MAX_GROUPS: i64 = 2000;

/// 实时会话判定：与前端 `agentTree::liveRuns` 同一口径——
/// - running / waiting 永远算实时；
/// - failed / disconnected 仅在最近 1 小时内算实时；
/// - completed / 更早的失败与失联算历史。
///
/// 不使用 `agent_sessions.status` 单独判定：会话状态字段可能是最后一次事件状态，
/// 而前端监控树以「轮次证据」计算 liveState；两边必须使用同一口径，否则同一会话
/// 会同时出现在实时树与历史列表/COUNT 中。
fn live_session_sql(session_alias: &str) -> String {
    live_session_sql_at(session_alias, "datetime('now','-1 hour')")
}

pub(super) fn live_session_sql_at(session_alias: &str, cutoff_sql: &str) -> String {
    let live_run = live_run_sql_at("lr", cutoff_sql);
    format!(
        "EXISTS (SELECT 1 FROM agent_runs lr \
         WHERE lr.session_id = {session_alias}.id AND lr.origin = 'real' \
           AND ({live_run}))"
    )
}

/// 实时轮次谓词（表别名）：running/waiting 恒为实时，failed/disconnected 仅近 1 小时。
/// 与前端 `liveRuns()` 使用同一窗口，历史轮次分区据此与实时轮次互斥。
fn live_run_sql(run_alias: &str) -> String {
    live_run_sql_at(run_alias, "datetime('now','-1 hour')")
}

pub(super) fn live_run_sql_at(run_alias: &str, cutoff_sql: &str) -> String {
    format!(
        "{run_alias}.status IN ('running','waiting') \
         OR ({run_alias}.status IN ('failed','disconnected') \
             AND datetime({run_alias}.updated_at) >= {cutoff_sql})"
    )
}

/// 会话历史查询条件。前端传 camelCase；未提供的字段表示不筛选。
///
/// - `sourceId` / `instanceId`：真实来源与实例关系筛选；
/// - `unassigned`：只查「未关联到任何已知实例」的会话（实例被删除/事件未带实例）。
///   与 `instanceId` 同时提供时以 `instanceId` 为准；
/// - `status`：会话状态（支持 `running/working` 等别名，落库值统一为规范状态）；
/// - `keyword`：标题 / external_id / 关联轮次任务标题子串；
/// - `sessionId`：按会话行 ID 精确查找（通知定位用）。命中时忽略游标，
///   返回单条结果与准确的 `total`；
/// - `limit`：1..100，默认 20。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionHistoryQuery {
    pub source_id: Option<String>,
    pub instance_id: Option<String>,
    pub unassigned: Option<bool>,
    pub status: Option<String>,
    pub keyword: Option<String>,
    pub session_id: Option<String>,
    /// 是否把实时会话也算进历史结果。默认 false：历史列表/COUNT 与实时树互斥。
    /// 精确按会话 ID 定位（find_session）会显式传 true。
    pub include_live: Option<bool>,
    /// 仅查实时会话，供快照超出容量后的 keyset 继续访问；优先于 include_live。
    pub live_only: Option<bool>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

/// 历史会话条目：字段与实时快照的 `AgentSession` 对齐，额外给出 `run_count`。
/// 响应字段保持仓库既有的 snake_case 约定（与 `AgentSession` / `AgentRun` 一致）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentHistorySession {
    pub id: String,
    pub source_id: String,
    pub instance_id: Option<String>,
    pub external_id: String,
    pub title: String,
    pub status: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub last_run_id: Option<String>,
    /// 该会话的真实（origin='real'）轮次数量，独立 COUNT 聚合，只作展示，不参与分页。
    pub run_count: i64,
    /// 当前实时轮次的最差状态；历史会话为 None，不由 session.status 猜测。
    pub live_state: Option<String>,
    pub live_run_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSessionHistoryPage {
    pub items: Vec<AgentHistorySession>,
    /// 当前筛选条件下的全库总数（与游标无关，翻页过程中保持稳定口径）。
    pub total: i64,
    /// 下一页游标；`None` 表示没有更多。
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentRunHistoryPage {
    pub items: Vec<AgentRun>,
    pub total: i64,
    pub next_cursor: Option<String>,
}

/// 历史入口分组：按真实 source / instance 聚合历史会话数量。
/// 只返回数量与实例元数据，不加载会话正文；用于在监控树上补出「只有历史、
/// 当前快照没有近期会话」的实例入口。
#[derive(Debug, Clone, Serialize)]
pub struct AgentHistoryGroup {
    pub source_id: String,
    /// NULL 表示未关联实例或实例行已失效；前端归入「未关联实例」。
    pub instance_id: Option<String>,
    pub instance_key: Option<String>,
    pub display_name: Option<String>,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentHistoryGroups {
    pub items: Vec<AgentHistoryGroup>,
    /// 分组数超过上限时为 true；前端如实提示，不静默丢弃。
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHistoryGroupQuery {
    pub source_id: Option<String>,
    pub include_live: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HistoryCursor {
    v: u8,
    last_seen_at: String,
    id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RunCursor {
    v: u8,
    updated_at: String,
    id: String,
}

/// 统一 SQL 过滤片段：`clause` 只含占位符，参数按顺序放入 `params`。
struct SqlFilter {
    clause: String,
    params: Vec<Box<dyn rusqlite::ToSql>>,
}

impl SqlFilter {
    fn refs(&self) -> Vec<&dyn rusqlite::ToSql> {
        self.params.iter().map(|p| p.as_ref()).collect()
    }
}

fn normalize_limit(limit: Option<i64>) -> i64 {
    limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
}

/// 空字符串/纯空白视为未提供；过长直接拒绝（避免把超长模式送进 LIKE）。
fn normalize_id(raw: Option<&str>, field: &str) -> AppResult<Option<String>> {
    let Some(v) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if v.chars().count() > MAX_FILTER_ID_LEN {
        return Err(AppError::Validation(format!("{field} 过长")));
    }
    Ok(Some(v.to_string()))
}

fn normalize_status(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(v) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let state = crate::agents::AgentState::parse(v)
        .ok_or_else(|| AppError::Validation(format!("未知会话状态: {v}")))?;
    Ok(Some(state.as_str().to_string()))
}

fn normalize_keyword(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(v) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if v.chars().count() > MAX_KEYWORD_LEN {
        return Err(AppError::Validation("关键词过长（最多 200 个字符）".into()));
    }
    Ok(Some(v.to_string()))
}

/// 转义 LIKE 元字符，使用户输入按字面量匹配。
fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn encode_cursor<T: Serialize>(cursor: &T) -> AppResult<String> {
    Ok(serde_json::to_string(cursor)?)
}

pub(super) fn encode_session_position(last_seen_at: &str, id: &str) -> AppResult<String> {
    encode_cursor(&HistoryCursor {
        v: CURSOR_VERSION,
        last_seen_at: last_seen_at.to_string(),
        id: id.to_string(),
    })
}

fn parse_session_cursor(raw: &str) -> AppResult<HistoryCursor> {
    let cursor: HistoryCursor =
        serde_json::from_str(raw).map_err(|_| AppError::Validation("历史会话游标无效".into()))?;
    if cursor.v != CURSOR_VERSION || cursor.last_seen_at.is_empty() || cursor.id.is_empty() {
        return Err(AppError::Validation("历史会话游标无效".into()));
    }
    Ok(cursor)
}

fn parse_run_cursor(raw: &str) -> AppResult<RunCursor> {
    let cursor: RunCursor =
        serde_json::from_str(raw).map_err(|_| AppError::Validation("历史轮次游标无效".into()))?;
    if cursor.v != CURSOR_VERSION || cursor.updated_at.is_empty() || cursor.id.is_empty() {
        return Err(AppError::Validation("历史轮次游标无效".into()));
    }
    Ok(cursor)
}

fn build_session_filter(query: &AgentSessionHistoryQuery) -> AppResult<SqlFilter> {
    let mut clauses = vec![
        "s.origin = 'real'".to_string(),
        // 隐藏来源不进历史树/搜索；用户重新显示来源后自动恢复可查。
        "s.source_id IN (SELECT id FROM agent_sources WHERE hidden = 0)".to_string(),
    ];
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    // 默认排除实时会话：与前端监控树 `liveState !== idle` 同一口径。
    if query.live_only.unwrap_or(false) {
        clauses.push(live_session_sql("s"));
    } else if !query.include_live.unwrap_or(false) {
        clauses.push(format!("NOT {}", live_session_sql("s")));
    }

    if let Some(source_id) = normalize_id(query.source_id.as_deref(), "source_id")? {
        clauses.push("s.source_id = ?".into());
        params.push(Box::new(source_id));
    }

    let instance_id = normalize_id(query.instance_id.as_deref(), "instance_id")?;
    if let Some(instance_id) = instance_id {
        clauses.push("s.instance_id = ?".into());
        params.push(Box::new(instance_id));
    } else if query.unassigned.unwrap_or(false) {
        // 「未关联实例」= NULL 或指向已不存在的真实实例行；不伪造实例分组。
        // 与 query_groups 的 `i.origin='real'` 连接条件保持同一口径。
        clauses.push(
            "(s.instance_id IS NULL OR s.instance_id NOT IN (\
               SELECT id FROM agent_instances WHERE origin = 'real'))"
                .into(),
        );
    }

    if let Some(status) = normalize_status(query.status.as_deref())? {
        clauses.push("s.status = ?".into());
        params.push(Box::new(status));
    }

    if let Some(session_id) = normalize_id(query.session_id.as_deref(), "session_id")? {
        clauses.push("s.id = ?".into());
        params.push(Box::new(session_id));
    }

    if let Some(keyword) = normalize_keyword(query.keyword.as_deref())? {
        let pattern = format!("%{}%", escape_like(&keyword));
        clauses.push(
            "(s.title LIKE ? ESCAPE '\\' OR s.external_id LIKE ? ESCAPE '\\' OR EXISTS (\
               SELECT 1 FROM agent_runs r WHERE r.session_id = s.id AND r.origin = 'real' \
               AND r.task_title LIKE ? ESCAPE '\\'))"
                .into(),
        );
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern.clone()));
        params.push(Box::new(pattern));
    }

    Ok(SqlFilter {
        clause: clauses.join(" AND "),
        params,
    })
}

/// 会话历史分页。只读连接；COUNT 与数据页在同一连接上顺序执行，口径一致。
pub fn query_sessions(
    db: &Db,
    query: &AgentSessionHistoryQuery,
) -> AppResult<AgentSessionHistoryPage> {
    let limit = normalize_limit(query.limit);
    let filter = build_session_filter(query)?;
    // 按会话 ID 定位是精确查找：游标没有意义，直接忽略。
    let cursor = if query
        .session_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        None
    } else {
        query
            .cursor
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(parse_session_cursor)
            .transpose()?
    };

    db.with_read(|conn| {
        // 同一读事务内先 COUNT 再取页：并发写入不会让 total 与 items 落在不同快照。
        let tx = conn.unchecked_transaction()?;
        let total: i64 = tx.query_row(
            &format!(
                "SELECT COUNT(*) FROM agent_sessions s WHERE {}",
                filter.clause
            ),
            filter.refs().as_slice(),
            |r| r.get(0),
        )?;

        let live_run = live_run_sql("lr");
        let mut sql = format!(
            "SELECT s.id, s.source_id,
                    CASE WHEN EXISTS (SELECT 1 FROM agent_instances i
                                      WHERE i.id = s.instance_id AND i.origin = 'real')
                         THEN s.instance_id ELSE NULL END AS instance_id,
                    s.external_id, s.title, s.status,
                    s.first_seen_at, s.last_seen_at, s.last_run_id,
                    (SELECT COUNT(*) FROM agent_runs r
                      WHERE r.session_id = s.id AND r.origin = 'real') AS run_count,
                    (SELECT lr.status FROM agent_runs lr
                      WHERE lr.session_id = s.id AND lr.origin = 'real' AND ({live_run})
                      ORDER BY CASE lr.status WHEN 'failed' THEN 0 WHEN 'waiting' THEN 1
                                    WHEN 'running' THEN 2 ELSE 3 END,
                               lr.updated_at DESC, lr.id DESC LIMIT 1) AS live_state,
                    (SELECT COUNT(*) FROM agent_runs lr
                      WHERE lr.session_id = s.id AND lr.origin = 'real' AND ({live_run})) AS live_run_count
             FROM agent_sessions s WHERE {}",
            filter.clause
        );
        let mut params = filter.params;
        if let Some(cursor) = &cursor {
            sql.push_str(" AND (s.last_seen_at < ? OR (s.last_seen_at = ? AND s.id < ?))");
            params.push(Box::new(cursor.last_seen_at.clone()));
            params.push(Box::new(cursor.last_seen_at.clone()));
            params.push(Box::new(cursor.id.clone()));
        }
        sql.push_str(" ORDER BY s.last_seen_at DESC, s.id DESC LIMIT ?");
        params.push(Box::new(limit + 1));

        let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = tx.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), |r| {
            Ok(AgentHistorySession {
                id: r.get(0)?,
                source_id: r.get(1)?,
                instance_id: r.get(2)?,
                external_id: r.get(3)?,
                title: r.get(4)?,
                status: r.get(5)?,
                first_seen_at: r.get(6)?,
                last_seen_at: r.get(7)?,
                last_run_id: r.get(8)?,
                run_count: r.get(9)?,
                live_state: r.get(10)?,
                live_run_count: r.get(11)?,
            })
        })?;
        let mut items = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        let next_cursor = if has_more {
            items
                .last()
                .map(|s| {
                    encode_session_position(&s.last_seen_at, &s.id)
                })
                .transpose()?
        } else {
            None
        };
        drop(stmt);
        tx.commit()?;
        Ok(AgentSessionHistoryPage {
            items,
            total,
            next_cursor,
        })
    })
}

/// 单个会话的轮次历史分页。`session_id` 必须是已存在的会话行 ID；
/// 不存在时返回空页（total=0），不伪造结果。
///
/// 默认排除实时轮次（`include_live=false`）：调用方从快照渲染实时轮次，
/// 历史分区只列已结束的轮次，`COUNT` 与列表同口径；通知深链需要完整轮次时可显式
/// 传 `include_live=true`。溢出监控会显式传 `live_only=true`，此时只查实时轮次，
/// 且优先于 `include_live`。
pub fn query_runs(
    db: &Db,
    session_id: &str,
    cursor: Option<&str>,
    limit: Option<i64>,
    include_live: Option<bool>,
    live_only: Option<bool>,
) -> AppResult<AgentRunHistoryPage> {
    let session_id = session_id.trim();
    if session_id.is_empty() || session_id.chars().count() > MAX_FILTER_ID_LEN {
        return Err(AppError::Validation("session_id 不合法".into()));
    }
    let limit = normalize_limit(limit);
    let cursor = cursor
        .filter(|s| !s.trim().is_empty())
        .map(parse_run_cursor)
        .transpose()?;
    let live_clause = if live_only.unwrap_or(false) {
        format!(" AND ({})", live_run_sql("r"))
    } else if include_live.unwrap_or(false) {
        String::new()
    } else {
        format!(" AND NOT ({})", live_run_sql("r"))
    };

    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let total: i64 = tx.query_row(
            &format!(
                "SELECT COUNT(*) FROM agent_runs r \
                 WHERE r.origin = 'real' AND r.session_id = ?1{live_clause}"
            ),
            rusqlite::params![session_id],
            |r| r.get(0),
        )?;

        let mut sql = format!(
            "SELECT r.id, r.session_id, r.source_id, r.external_run_id, r.task_title, r.status,
                    r.started_at, r.updated_at, r.ended_at, r.pending_items, r.instance_id
             FROM agent_runs r
             WHERE r.origin = 'real' AND r.session_id = ?1{live_clause}"
        );
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(session_id.to_string())];
        if let Some(cursor) = &cursor {
            sql.push_str(" AND (r.updated_at < ? OR (r.updated_at = ? AND r.id < ?))");
            params.push(Box::new(cursor.updated_at.clone()));
            params.push(Box::new(cursor.updated_at.clone()));
            params.push(Box::new(cursor.id.clone()));
        }
        sql.push_str(" ORDER BY r.updated_at DESC, r.id DESC LIMIT ?");
        params.push(Box::new(limit + 1));

        let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = tx.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), |r| {
            Ok(AgentRun {
                id: r.get(0)?,
                session_id: r.get(1)?,
                source_id: r.get(2)?,
                external_run_id: r.get(3)?,
                task_title: r.get(4)?,
                status: r.get(5)?,
                started_at: r.get(6)?,
                updated_at: r.get(7)?,
                ended_at: r.get(8)?,
                pending_items: serde_json::from_str(&r.get::<_, String>(9)?).unwrap_or_default(),
                instance_id: r.get(10)?,
            })
        })?;
        let mut items = rows.collect::<Result<Vec<_>, _>>()?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        let next_cursor = if has_more {
            items
                .last()
                .map(|run| {
                    encode_cursor(&RunCursor {
                        v: CURSOR_VERSION,
                        updated_at: run.updated_at.clone(),
                        id: run.id.clone(),
                    })
                })
                .transpose()?
        } else {
            None
        };
        drop(stmt);
        tx.commit()?;
        Ok(AgentRunHistoryPage {
            items,
            total,
            next_cursor,
        })
    })
}

/// 历史入口分组查询：按 source + instance 聚合 COUNT，不加载会话明细。
/// 隐藏来源不返回（尊重用户隐藏）；已删除来源没有 agent_sources 行，也不会返回。
/// 实例行不存在的会话归入 `instance_id = NULL`（未关联实例），与原历史查询口径一致。
pub fn query_groups(db: &Db, query: &AgentHistoryGroupQuery) -> AppResult<AgentHistoryGroups> {
    let source_id = normalize_id(query.source_id.as_deref(), "source_id")?;
    db.with_read(|conn| {
        let mut clauses = vec![
            "s.origin = 'real'".to_string(),
            "src.hidden = 0".to_string(),
        ];
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if !query.include_live.unwrap_or(false) {
            clauses.push(format!("NOT {}", live_session_sql("s")));
        }
        if let Some(source_id) = source_id {
            clauses.push("s.source_id = ?".into());
            params.push(Box::new(source_id));
        }
        let sql = format!(
            "SELECT s.source_id,
                    CASE WHEN i.id IS NULL THEN NULL ELSE s.instance_id END AS instance_id,
                    i.instance_key, i.display_name, COUNT(*) AS n
             FROM agent_sessions s
             JOIN agent_sources src ON src.id = s.source_id
             LEFT JOIN agent_instances i ON i.id = s.instance_id AND i.origin = 'real'
             WHERE {}
             GROUP BY s.source_id,
                      CASE WHEN i.id IS NULL THEN NULL ELSE s.instance_id END,
                      i.instance_key, i.display_name
             -- 确定序（P2-02）：n 相同时按 instance_key、实例行 ID 升序，保证两次查询
             -- 的可见子集不重排。实例行 ID 用 COALESCE(i.id, '') 而不是裸
             -- s.instance_id：未关联分组内各行的 s.instance_id 可能是 NULL 或不同的
             -- 悬空 ID（GROUP BY 取任意行，计划变化会带动排序漂移），而 i.id 对整个
             -- 未关联分组恒为 NULL、对真实分组恒等于实例主键，才是分组常量。
             -- 聚合输出最多 MAX_GROUPS+1 行，内存排序开销可忽略；仍保持有界 LIMIT。
             ORDER BY s.source_id, n DESC,
                      COALESCE(i.instance_key, ''),
                      COALESCE(i.id, '')
             LIMIT {}",
            clauses.join(" AND "),
            MAX_GROUPS + 1
        );
        let refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), |r| {
            Ok(AgentHistoryGroup {
                source_id: r.get(0)?,
                instance_id: r.get(1)?,
                instance_key: r.get(2)?,
                display_name: r.get(3)?,
                count: r.get(4)?,
            })
        })?;
        let mut items = rows.collect::<Result<Vec<_>, _>>()?;
        let truncated = items.len() as i64 > MAX_GROUPS;
        if truncated {
            items.truncate(MAX_GROUPS as usize);
        }
        Ok(AgentHistoryGroups { items, truncated })
    })
}

/// 按会话行 ID 精确定位（通知跳转/深链）：不存在返回 `None`，不伪造占位会话。
/// 精确定位允许命中实时会话（通知可能指向仍在运行的轮次）。
pub fn find_session(db: &Db, session_id: &str) -> AppResult<Option<AgentHistorySession>> {
    let query = AgentSessionHistoryQuery {
        session_id: Some(session_id.to_string()),
        include_live: Some(true),
        limit: Some(1),
        ..Default::default()
    };
    let page = query_sessions(db, &query)?;
    Ok(page.items.into_iter().next())
}

#[cfg(test)]
mod tests;
