use super::*;

/// 三态可空字段：区分「请求里没有这个键」与「显式传 null」。
///
/// 这是 v0.4 的一个 P0 修复所依赖的语义：
/// - 键缺失   → `None`         → 保持库中原值（调用方没打算改它）
/// - 显式 null → `Some(None)`  → 清空该字段
/// - 具体值   → `Some(Some(v))`→ 写入新值
///
/// 旧实现用 `Option<String>`，两种意图被压成同一个 `None`，于是「只改标题」
/// 的编辑请求会把独立的 remind_at / due_at 一起写成 NULL——用户设置的提醒
/// 在保存一次标题后就消失了，且界面不会有任何提示。
/// （规划中心的 milestone_id / target_date 复用同一语义，见 planning.rs。）
pub fn deserialize_optional_field<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    // 走到这里说明键存在：值本身（含 null）统一包一层 Some
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize, Default)]
pub struct TaskInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub priority: Option<u8>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// 截止时间（三态：缺省=保持原值，null=清除，值=设置）
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub due_at: Option<Option<String>>,
    /// 独立提醒时间（三态，语义同上）。与 due_at 相互独立：
    /// 只设提醒不设截止、或两者不同，都必须原样保留。
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub remind_at: Option<Option<String>>,
    #[serde(default)]
    pub advance_minutes: Option<i64>,
    /// 重复规则（三态，语义同时间字段）：
    /// 缺省 = 保持原规则；null = 取消重复；值 = 替换为新规则。
    /// 旧实现把「没传」当成「取消重复」，于是任何不携带 recurrence 的局部更新
    /// （例如只改标题）都会静默删掉用户的循环任务。
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub recurrence: Option<Option<RecurrenceRuleInput>>,
}

#[derive(Debug, Deserialize, Default)]
pub struct TaskFilter {
    // today | tomorrow | week | all | overdue | due_today | scheduled | undated
    pub view: Option<String>,
    pub status: Option<String>, // pending | completed | all
    pub category: Option<String>,
    pub tag: Option<String>,
    pub priority: Option<u8>,
    pub search: Option<String>,
    pub sort: Option<String>, // due | priority | created | completed | scheduled
    /// 返回条数上限（可选）。None 行为与旧版完全一致（不限制）；
    /// Some(n) 收敛到 1..=200，在筛选与排序之后应用 SQL LIMIT。
    /// 供面板/收集箱分页或首屏拉取，避免一次拉全量任务。
    #[serde(default)]
    pub limit: Option<u32>,
}

/// limit 收敛规则（纯函数，便于测试）：None 不限制；Some 收敛到 1..=200。
pub fn effective_task_limit(limit: Option<u32>) -> Option<i64> {
    limit.map(|n| n.clamp(1, 200) as i64)
}

pub fn check_title(t: &str) -> AppResult<()> {
    if t.trim().is_empty() {
        return Err(AppError::Validation("任务标题不能为空".into()));
    }
    if t.chars().count() > 200 {
        return Err(AppError::Validation("任务标题超过 200 字符".into()));
    }
    Ok(())
}

/// 三态字段的统一构造：值 → `Some(Some(v))`，用于内部调用方。
pub fn tri(v: Option<String>) -> Option<Option<String>> {
    v.map(Some)
}

/// 时间字段的更新意图（由三态 `Option<Option<String>>` 解析而来）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FieldUpdate {
    /// 请求未提及该字段：保持库中原值
    Keep,
    /// 显式清空
    Clear,
    /// 写入新值
    Set(DateTime<Utc>),
}

pub fn parse_time_field(s: &Option<Option<String>>) -> AppResult<FieldUpdate> {
    match s {
        None => Ok(FieldUpdate::Keep),
        // 显式 null 或空字符串都表示「用户清空了这个时间」
        Some(None) => Ok(FieldUpdate::Clear),
        Some(Some(v)) if v.trim().is_empty() => Ok(FieldUpdate::Clear),
        Some(Some(v)) => DateTime::parse_from_rfc3339(v)
            .map(|dt| FieldUpdate::Set(dt.with_timezone(&Utc)))
            .map_err(|_| AppError::Validation(format!("非法时间: {}", v))),
    }
}

/// 把更新意图落到库中值：Keep 原样返回旧字符串（不做格式化，避免无谓漂移）。
pub fn resolve_time(current: &Option<String>, upd: &FieldUpdate) -> Option<String> {
    match upd {
        FieldUpdate::Keep => current.clone(),
        FieldUpdate::Clear => None,
        FieldUpdate::Set(d) => Some(d.to_rfc3339()),
    }
}

pub fn as_utc(s: &Option<String>) -> Option<DateTime<Utc>> {
    s.as_deref()
        .and_then(|v| DateTime::parse_from_rfc3339(v).ok())
        .map(|dt| dt.with_timezone(&Utc))
}

pub fn local_day_bounds() -> (DateTime<Utc>, DateTime<Utc>) {
    let today = Local::now().date_naive();
    let start = today.and_hms_opt(0, 0, 0).unwrap();
    let end = (today + Duration::days(1)).and_hms_opt(0, 0, 0).unwrap();
    (
        Local
            .from_local_datetime(&start)
            .unwrap()
            .with_timezone(&Utc),
        Local.from_local_datetime(&end).unwrap().with_timezone(&Utc),
    )
}

pub fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    let rule_id: Option<String> = row.get(13)?;
    let recurrence = rule_id.map(|id| RecurrenceRule {
        id,
        freq: row.get::<_, String>(14).unwrap_or_default(),
        interval: row.get::<_, i64>(15).unwrap_or(1),
        by_weekday: serde_json::from_str(&row.get::<_, String>(16).unwrap_or_default())
            .unwrap_or_default(),
        by_monthday: row.get::<_, Option<u32>>(17).unwrap_or(None),
        until: row.get::<_, Option<String>>(18).unwrap_or(None),
        anchor: row.get::<_, String>(19).unwrap_or_default(),
        by_setpos: row.get::<_, Option<i32>>(20).unwrap_or(None),
    });
    Ok(Task {
        id: row.get(0)?,
        title: row.get(1)?,
        description: row.get(2)?,
        priority: row.get::<_, i64>(3)? as u8,
        status: row.get(4)?,
        category: row.get(5)?,
        tags: serde_json::from_str(&row.get::<_, String>(6)?).unwrap_or_default(),
        due_at: row.get(7)?,
        remind_at: row.get(8)?,
        advance_minutes: row.get(9)?,
        recurrence,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        completed_at: row.get(12)?,
        linked_agents: row.get(21)?,
        next_remind_at: row.get(22)?,
        revision: None,
    })
}

/// 写入/替换重复规则，返回规则 id。
pub fn insert_rule_tx(
    conn: &rusqlite::Connection,
    input: &RecurrenceRuleInput,
    anchor_date: &str,
) -> AppResult<Option<String>> {
    if input.freq.is_empty() {
        return Ok(None);
    }
    // 新字段非法组合在此严格拒绝（旧数据形态恒可通过，见 validate_rule 注释）
    crate::recurrence::validate_rule(input).map_err(AppError::Validation)?;
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO recurrence_rules (id, freq, interval, by_weekday, by_monthday, by_setpos, until, anchor, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            id,
            input.freq,
            input.interval.max(1),
            serde_json::to_string(&input.by_weekday)?,
            input.by_monthday,
            input.by_setpos,
            Option::<String>::None,
            anchor_date,
            now_iso(),
        ],
    )?;
    Ok(Some(id))
}

/// 重建任务的提醒行（截止 + 提前）。在调用方事务内执行。
pub fn rebuild_reminders_tx(
    conn: &rusqlite::Connection,
    task_id: &str,
    due_at: Option<&str>,
    remind_at: Option<&str>,
    advance_minutes: i64,
) -> AppResult<()> {
    conn.execute(
        "DELETE FROM task_reminders WHERE task_id = ?1 AND fired = 0",
        rusqlite::params![task_id],
    )?;
    let mut occ = std::collections::HashSet::new();
    if let Some(due) = due_at {
        if occ.insert(due.to_string()) {
            conn.execute(
                "INSERT OR IGNORE INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                 VALUES (?1, ?2, ?3, ?3, 'due', 0, NULL)",
                rusqlite::params![uuid::Uuid::new_v4().to_string(), task_id, due],
            )?;
        }
    }
    if let Some(remind) = remind_at {
        if occ.insert(remind.to_string()) {
            let kind = if due_at.map(|d| d == remind).unwrap_or(false) {
                "due"
            } else {
                "custom"
            };
            conn.execute(
                "INSERT OR IGNORE INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                 VALUES (?1, ?2, ?3, ?3, ?4, 0, NULL)",
                rusqlite::params![uuid::Uuid::new_v4().to_string(), task_id, remind, kind],
            )?;
        }
    }
    if advance_minutes > 0 {
        if let Some(due) = due_at {
            if let Ok(due_dt) = DateTime::parse_from_rfc3339(due) {
                let adv =
                    (due_dt.with_timezone(&Utc) - Duration::minutes(advance_minutes)).to_rfc3339();
                if occ.insert(adv.clone()) {
                    conn.execute(
                        "INSERT OR IGNORE INTO task_reminders (id, task_id, remind_at, occurrence, kind, fired, fired_at)
                         VALUES (?1, ?2, ?3, ?3, 'advance', 0, NULL)",
                        rusqlite::params![uuid::Uuid::new_v4().to_string(), task_id, adv],
                    )?;
                }
            }
        }
    }
    Ok(())
}

pub fn get_task(db: &Db, id: &str) -> AppResult<Task> {
    db.with_conn(|conn| get_task_in_conn(conn, id))
}

/// 在调用方连接/事务内读取任务（MCP 写工具与命令层共用同一列投影）。
pub fn get_task_in_conn(conn: &rusqlite::Connection, id: &str) -> AppResult<Task> {
    conn.query_row(
        &format!("{} WHERE t.id = ?1", TASK_SELECT),
        rusqlite::params![id],
        row_to_task,
    )
    .optional()
    .map_err(AppError::from)?
    .ok_or_else(|| AppError::NotFound(format!("任务不存在: {}", id)))
}

pub fn list_tasks_inner(db: &Db, filter: TaskFilter) -> AppResult<Vec<Task>> {
    let (sql, params) = task_list_query(filter, None);
    db.with_conn(|conn| query_task_rows(conn, &sql, &params))
}

pub fn task_list_query(
    filter: TaskFilter,
    project_scope: Option<(&str, Option<&str>)>,
) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
    let mut sql = format!("{} WHERE 1=1", TASK_SELECT);
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    let mut idx = 1;

    let (today_start, tomorrow_start) = local_day_bounds();
    match filter.view.as_deref() {
        Some("today") => {
            sql += &format!(" AND (t.due_at IS NULL OR t.due_at < ?{})", idx);
            params.push(Box::new(tomorrow_start.to_rfc3339()));
            idx += 1;
        }
        // 胶囊「今日」：本地今天 0 点 ≤ due_at < 本地明天 0 点，只含真实到期项。
        // 与 today（due_at 为空或早于明天）刻意不同：后者是完整页的「今日视图」，
        // 包含逾期与无期限任务，不能混用。
        Some("due_today") => {
            sql += &format!(
                " AND t.due_at IS NOT NULL AND t.due_at >= ?{} AND t.due_at < ?{}",
                idx,
                idx + 1
            );
            params.push(Box::new(today_start.to_rfc3339()));
            params.push(Box::new(tomorrow_start.to_rfc3339()));
            idx += 2;
        }
        // 桌面微件「今日任务」：今日到期 + 已逾期，均为未完成（status 默认 pending）。
        // 只按截止时间筛选，不携带页面筛选/排序/分页状态；LIMIT 在排序后应用。
        Some("due_today_or_overdue") => {
            sql += &format!(" AND t.due_at IS NOT NULL AND t.due_at < ?{}", idx);
            params.push(Box::new(tomorrow_start.to_rfc3339()));
            idx += 1;
        }
        // 胶囊「日程」：只要有截止时间就算（不扩展 remind_at，保持产品现有语义）。
        Some("scheduled") => {
            sql += " AND t.due_at IS NOT NULL";
        }
        // 「长期待办」（2026-12-14）：从未设置截止时间的事项，是 scheduled 的镜像。
        // 与 today / week 的宽口径刻意分开：那两个视图把 due_at IS NULL 也算成员
        // （见上方 today 分支与 tasks.empty.dueTodayHint 的现有文案），这里是无期限项
        // 唯一的专属入口。因此只做加法，不改 today / week 的既有成员，
        // 避免已经依赖「今日包含无期限」的用户丢任务。
        Some("undated") => {
            sql += " AND t.due_at IS NULL";
        }
        Some("tomorrow") => {
            sql += &format!(" AND t.due_at >= ?{} AND t.due_at < ?{}", idx, idx + 1);
            params.push(Box::new(tomorrow_start.to_rfc3339()));
            params.push(Box::new((tomorrow_start + Duration::days(1)).to_rfc3339()));
            idx += 2;
        }
        Some("week") => {
            sql += &format!(" AND (t.due_at IS NULL OR t.due_at < ?{})", idx);
            params.push(Box::new((today_start + Duration::days(7)).to_rfc3339()));
            idx += 1;
        }
        Some("overdue") => {
            sql += &format!(
                " AND t.due_at IS NOT NULL AND t.due_at < ?{} AND t.status = 'pending'",
                idx
            );
            params.push(Box::new(now_iso()));
            idx += 1;
        }
        _ => {}
    }
    if let Some(status) = &filter.status {
        if status != "all" {
            sql += &format!(" AND t.status = ?{}", idx);
            params.push(Box::new(status.clone()));
            idx += 1;
        }
    } else {
        sql += " AND t.status = 'pending'";
    }
    if let Some(cat) = &filter.category {
        if !cat.is_empty() {
            sql += &format!(" AND t.category = ?{}", idx);
            params.push(Box::new(cat.clone()));
            idx += 1;
        }
    }
    if let Some(tag) = &filter.tag {
        if !tag.is_empty() {
            sql += &format!(" AND t.tags LIKE ?{}", idx);
            params.push(Box::new(format!("%\"{}\"%%", tag)));
            idx += 1;
        }
    }
    if let Some(p) = filter.priority {
        sql += &format!(" AND t.priority = ?{}", idx);
        params.push(Box::new(p as i64));
        idx += 1;
    }
    if let Some(q) = &filter.search {
        if !q.trim().is_empty() {
            sql += &format!(" AND (t.title LIKE ?{0} OR t.description LIKE ?{0})", idx);
            params.push(Box::new(format!("%{}%", q.trim())));
            idx += 1;
        }
    }
    if let Some((project, agent)) = project_scope {
        sql += &format!(" AND EXISTS (SELECT 1 FROM workspace_task_links l WHERE l.project_id = ?{idx} AND l.task_id = t.id)");
        params.push(Box::new(project.to_string()));
        idx += 1;
        if let Some(agent) = agent {
            sql += &format!(" AND EXISTS (SELECT 1 FROM mcp_agent_capabilities g WHERE g.agent_row_id = ?{idx} AND g.capability = 'tasks.read' AND (g.resource_id = '' OR g.resource_id = t.id))");
            params.push(Box::new(agent.to_string()));
            idx += 1;
        }
    }
    let order = match filter.sort.as_deref() {
        Some("priority") => {
            " ORDER BY t.priority ASC, t.due_at IS NULL, t.due_at ASC, t.created_at DESC"
                .to_string()
        }
        Some("created") => " ORDER BY t.created_at DESC".to_string(),
        // 已完成分段按完成时间倒序（NULL 殿后）；只新增分支，不改既有排序。
        Some("completed") => {
            " ORDER BY t.completed_at IS NULL, t.completed_at DESC, t.created_at DESC".to_string()
        }
        // 胶囊「日程」排序（2026-11-04）：先按「未逾期/未来」再按「已逾期」。
        // 只调整顺序，不改变 scheduled 的成员（逾期任务仍属日程，规格不排除）；
        // 否则 20 条逾期占满 LIMIT 12，今天到期与未来计划都排在后面不可见。
        Some("scheduled") => {
            let now_param = format!("?{}", idx);
            params.push(Box::new(now_iso()));
            idx += 1;
            format!(
                " ORDER BY (t.due_at < {now_param}) ASC, t.due_at ASC, t.priority ASC, t.created_at DESC"
            )
        }
        _ => " ORDER BY t.due_at IS NULL, t.due_at ASC, t.priority ASC, t.created_at DESC"
            .to_string(),
    };
    sql += &order;
    if project_scope.is_some() {
        sql += ", t.id ASC";
    }
    // LIMIT 在筛选与排序之后应用；None 保持旧行为（不限制）。
    if let Some(limit) = effective_task_limit(filter.limit) {
        sql += &format!(" LIMIT ?{}", idx);
        params.push(Box::new(limit));
        idx += 1;
    }
    let _ = idx;

    (sql, params)
}

pub fn query_task_rows(
    conn: &rusqlite::Connection,
    sql: &str,
    params: &[Box<dyn rusqlite::ToSql>],
) -> AppResult<Vec<Task>> {
    let mut stmt = conn.prepare(sql)?;
    let args = rusqlite::params_from_iter(params.iter().map(|p| p.as_ref()));
    let rows = stmt.query_map(args, row_to_task)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

pub fn list_project_tasks_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    agent: Option<&str>,
    mut filter: TaskFilter,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Task>, u32)> {
    filter.limit = None;
    let (mut sql, mut params) = task_list_query(filter, Some((project_id, agent)));
    let total: u32 = conn.query_row(
        &format!("SELECT COUNT(*) FROM ({sql})"),
        rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| row.get(0),
    )?;
    sql += " LIMIT ? OFFSET ?";
    params.push(Box::new(i64::from(limit)));
    params.push(Box::new(i64::from(offset)));
    Ok((query_task_rows(conn, &sql, &params)?, total))
}

/// 解析前端传入的可选 `trace_id`（与 shelf/agents 命令同一契约）：
/// - `None`（旧调用方不传）→ `None`，事件不挂链路，行为与旧版完全一致；
/// - 合法 16 位小写 hex → 沿用；
/// - 非法（大写/超长/非 hex/空）→ 丢弃并重新生成新链路 ID，不报错、不透传。
///
/// **只用于诊断事件关联，绝不参与任何业务/鉴权判断。**
pub fn resolve_external_trace(raw: &Option<String>) -> Option<String> {
    match raw.as_deref().and_then(trace::validate_external_id) {
        Some(valid) => Some(valid),
        None => match raw {
            Some(_) => Some(trace::new_trace_id()),
            None => None,
        },
    }
}

/// 把事件 builder 挂上解析后的链路 ID 并入队；写日志失败绝不影响业务结果。
pub fn record_trace_event(
    diag: &Diagnostics,
    trace: &Option<String>,
    builder: diagnostics::EventBuilder,
) {
    let mut builder = builder;
    if let Some(trace_id) = trace {
        builder = builder.trace(trace_id);
    }
    let _ = diag.record(builder.build());
}

/// 全局任务统计（跨所有视图/筛选，供极简模式、徽标与概览使用）。
#[derive(Debug, serde::Serialize)]
pub struct TaskStats {
    pub pending: i64,
    pub overdue: i64,
    pub due_today: i64,
    pub completed_today: i64,
    /// 最早未完成截止时间（ISO8601，无则 NULL）
    pub next_due_at: Option<String>,
}
