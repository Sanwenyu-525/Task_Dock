use super::*;

/// 统计范围（日 / 周 / 月）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeKind {
    Day,
    Week,
    Month,
}

impl RangeKind {
    pub fn parse(raw: Option<&str>) -> AppResult<Self> {
        match raw.unwrap_or("day") {
            "day" | "today" => Ok(Self::Day),
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            other => Err(AppError::Validation(format!("未知统计范围: {other}"))),
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Day => "今日",
            Self::Week => "本周",
            Self::Month => "本月",
        }
    }
}

/// 本期汇总。
#[derive(Debug, Clone, Default, Serialize)]
pub struct AnalyticsSummary {
    /// 本期实际完成数量（完成事件数，含重复任务的每次完成）
    pub completed: i64,
    /// 其中重复任务的完成次数
    pub recurring_completed: i64,
    /// 本期到期任务数（分母；含已完成与未完成）
    pub due: i64,
    /// 本期到期任务中已完成的数量
    pub due_completed: i64,
    /// 本期到期任务中逾期的数量
    pub due_overdue: i64,
    /// due_completed / due；分母为 0 时为 null（前端显示「—」，不显示 0%）
    pub completion_rate: Option<f64>,
    /// due_overdue / due；分母为 0 时为 null
    pub overdue_rate: Option<f64>,
}

/// 趋势分桶。`completed` 与 `overdue` 共用计数刻度，前端可画双序列。
#[derive(Debug, Clone, Serialize)]
pub struct TrendPoint {
    /// 分桶起始本地日期（稳定 key）
    pub key: String,
    pub label: String,
    /// 分桶 [start, end) 的 UTC 瞬间（ISO8601）
    pub start: String,
    pub end: String,
    pub completed: i64,
    pub due: i64,
    pub due_completed: i64,
    pub due_overdue: i64,
    pub completion_rate: Option<f64>,
    pub overdue_rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategoryStat {
    pub category: String,
    pub completed: i64,
    /// 占本期完成数的比例（0..1）
    pub share: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PriorityStat {
    pub priority: u8,
    pub completed: i64,
    pub share: f64,
}

/// 指标口径原文：由后端返回、前端原样展示，避免前后端各写一份造成漂移。
#[derive(Debug, Clone, Serialize)]
pub struct AnalyticsDefinitions {
    pub completed: &'static str,
    pub completion_rate: &'static str,
    pub overdue_rate: &'static str,
    pub trend: &'static str,
    pub distribution: &'static str,
    pub history: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct TaskAnalytics {
    pub range: &'static str,
    pub range_label: &'static str,
    /// 本期起始本地日期（含）
    pub range_start: String,
    /// 本期结束本地日期（不含，前端展示时可减一天）
    pub range_end: String,
    pub generated_at: String,
    pub summary: AnalyticsSummary,
    pub trend: Vec<TrendPoint>,
    pub by_category: Vec<CategoryStat>,
    pub by_priority: Vec<PriorityStat>,
    /// 分母完整性：`false` 表示本期窗口内存在无法还原的重复任务到期期次
    /// （调度器自动推进、停机补偿跳期、用户主动改期等没有独立记录），
    /// 此时完成率 / 逾期率的分母偏小、可能偏高。
    /// 非重复任务与可还原的完成事件仍按实际统计。
    pub history_complete: bool,
    pub definitions: AnalyticsDefinitions,
}

#[derive(Debug, Clone)]
pub struct EventRow {
    pub(crate) task_id: String,
    pub(crate) completed_at: String,
    pub(crate) due_at: Option<String>,
    pub(crate) category: String,
    pub(crate) priority: i64,
    pub(crate) kind: String,
}

/// 重复任务规则快照（统计只读；不参与推进，也不修改任何规则）。
#[derive(Debug, Clone)]
pub struct RecurringTaskRow {
    pub(crate) task_id: String,
    pub(crate) due_at: Option<String>,
    created_at: String,
    freq: String,
    interval: i64,
    by_weekday: Vec<u32>,
    by_monthday: Option<u32>,
    by_setpos: Option<i32>,
    until: Option<String>,
    anchor: String,
}

#[derive(Debug, Clone)]
pub struct DueTaskRow {
    pub(crate) id: String,
    pub(crate) due_at: String,
    pub(crate) status: String,
    pub(crate) completed_at: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Bucket {
    pub(crate) start: NaiveDate,
    pub(crate) end: NaiveDate,
}

#[derive(Debug, Clone, Default)]
pub struct BucketStat {
    pub(crate) completed: i64,
    pub(crate) recurring_completed: i64,
    pub(crate) due: i64,
    pub(crate) due_completed: i64,
    pub(crate) due_overdue: i64,
}

pub fn rate(n: i64, d: i64) -> Option<f64> {
    if d <= 0 {
        None
    } else {
        Some(n as f64 / d as f64)
    }
}

pub fn parse_utc(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|v| v.with_timezone(&Utc))
}

/// 本地午夜 → UTC 瞬间。极少数 DST 跳变日期退化为 UTC 午夜，保证不 panic。
pub fn local_midnight(date: NaiveDate) -> DateTime<Utc> {
    let naive = date.and_hms_opt(0, 0, 0).expect("00:00:00 必然合法");
    match Local.from_local_datetime(&naive) {
        MappedLocalTime::Single(dt) => dt.with_timezone(&Utc),
        MappedLocalTime::Ambiguous(earliest, _) => earliest.with_timezone(&Utc),
        MappedLocalTime::None => naive.and_utc(),
    }
}

pub fn shift_days(date: NaiveDate, days: i64) -> NaiveDate {
    date.checked_add_signed(Duration::days(days))
        .unwrap_or(date)
}

pub fn month_start(year: i32, month0: i32) -> NaiveDate {
    NaiveDate::from_ymd_opt(year, month0 as u32 + 1, 1).unwrap_or(NaiveDate::MIN)
}

/// 当前月起点向过去偏移 `delta` 个月（delta 为负）。
pub fn shift_months(base: NaiveDate, delta: i32) -> NaiveDate {
    let total = base.year() * 12 + base.month0() as i32 + delta;
    let year = total.div_euclid(12);
    let month0 = total.rem_euclid(12);
    month_start(year, month0)
}

/// 本期窗口 [start, end)（本地日历）。
pub fn range_window(kind: RangeKind, today: NaiveDate) -> (NaiveDate, NaiveDate) {
    match kind {
        RangeKind::Day => (today, shift_days(today, 1)),
        RangeKind::Week => {
            let start = shift_days(today, -(today.weekday().num_days_from_monday() as i64));
            (start, shift_days(start, 7))
        }
        RangeKind::Month => {
            let start = month_start(today.year(), today.month0() as i32);
            (start, shift_months(start, 1))
        }
    }
}

/// 趋势分桶：日视图近 14 天、周视图近 12 周、月视图近 12 月；最后一桶即本期。
pub fn trend_buckets(kind: RangeKind, today: NaiveDate) -> Vec<Bucket> {
    match kind {
        RangeKind::Day => (0..14)
            .map(|i| {
                let start = shift_days(today, -(13 - i));
                Bucket {
                    start,
                    end: shift_days(start, 1),
                }
            })
            .collect(),
        RangeKind::Week => {
            let (current, _) = range_window(kind, today);
            (0..12)
                .map(|i| {
                    let start = shift_days(current, -(7 * (11 - i)));
                    Bucket {
                        start,
                        end: shift_days(start, 7),
                    }
                })
                .collect()
        }
        RangeKind::Month => {
            let (current, _) = range_window(kind, today);
            (0..12)
                .map(|i| {
                    let start = shift_months(current, i - 11);
                    Bucket {
                        start,
                        end: shift_months(start, 1),
                    }
                })
                .collect()
        }
    }
}

pub fn bucket_label(kind: RangeKind, bucket: &Bucket, this_year: i32) -> String {
    match kind {
        RangeKind::Day | RangeKind::Week => bucket.start.format("%m-%d").to_string(),
        RangeKind::Month => {
            if bucket.start.year() == this_year {
                format!("{}月", bucket.start.month())
            } else {
                format!("{}年{}月", bucket.start.year(), bucket.start.month())
            }
        }
    }
}

pub fn bucket_index(bounds: &[(DateTime<Utc>, DateTime<Utc>)], at: DateTime<Utc>) -> Option<usize> {
    // 桶数量很小（14 / 12），线性查找即可，避免引入二分边界的额外复杂度。
    bounds
        .iter()
        .position(|(start, end)| at >= *start && at < *end)
}

pub fn normalize_category(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "未分类".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 读取趋势窗口内的事件、到期任务与重复规则（有界查询，不做全表扫描）。
///
/// 四条查询在同一个只读事务内执行，保证「任务行 / 完成事件 / 事件存在性 / 规则」
/// 来自同一快照；否则并发完成恰好落在两条语句之间时，会出现完成数已加、到期数
/// 未加（或相反）的瞬时偏差。
pub fn load_rows(
    conn: &Connection,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> AppResult<(
    Vec<EventRow>,
    Vec<DueTaskRow>,
    HashSet<String>,
    Vec<RecurringTaskRow>,
)> {
    let start_iso = start.to_rfc3339();
    let end_iso = end.to_rfc3339();
    // 锚点存的是本地日期，窗口结束是「本地午夜对应的 UTC 瞬间」；在正时区直接对
    // UTC 瞬间取 date() 会退回前一天。这里先转成本地日期字符串再比较。
    let end_local_date = end
        .with_timezone(&Local)
        .date_naive()
        .format("%Y-%m-%d")
        .to_string();
    let tx = conn.unchecked_transaction()?;

    let events = {
        let mut stmt = tx.prepare(
            "SELECT task_id, completed_at, due_at, category, priority, kind
             FROM task_completion_events
             WHERE (completed_at >= ?1 AND completed_at < ?2)
                OR (due_at IS NOT NULL AND due_at >= ?1 AND due_at < ?2)",
        )?;
        let rows = stmt.query_map(rusqlite::params![start_iso, end_iso], |row| {
            Ok(EventRow {
                task_id: row.get(0)?,
                completed_at: row.get(1)?,
                due_at: row.get(2)?,
                category: row.get(3)?,
                priority: row.get(4)?,
                kind: row.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let tasks = {
        let mut stmt = tx.prepare(
            "SELECT id, due_at, status, completed_at
             FROM tasks
             WHERE due_at IS NOT NULL AND due_at >= ?1 AND due_at < ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![start_iso, end_iso], |row| {
            Ok(DueTaskRow {
                id: row.get(0)?,
                due_at: row.get(1)?,
                status: row.get(2)?,
                completed_at: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    // 已完成任务若存在完成事件，到期发生以事件快照为准：任务行的 due_at 可能在
    // 完成之后被再次编辑，直接用任务行会把一次完成算成两个到期（原 due + 新 due）。
    // 这里只取 task_id；事件自身 due_at 落在窗口内的已由上面的查询读取，
    // 落在窗口外的说明该期次不属于本期。
    let completed_with_events = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT e.task_id
             FROM task_completion_events e
             JOIN tasks t ON t.id = e.task_id
             WHERE t.status = 'completed'
               AND t.due_at IS NOT NULL
               AND t.due_at >= ?1 AND t.due_at < ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![start_iso, end_iso], |row| {
            row.get::<_, String>(0)
        })?;
        rows.collect::<Result<HashSet<_>, _>>()?
    };

    // 只读取可能在本窗口产生到期期次的重复任务：规则锚点早于窗口结束，且规则
    // 未在窗口开始前结束。优先用 anchor（首次发生的本地日期，测试可注入），
    // 缺失时回退 created_at；datetime()/date() 兼容历史数据里的 `Z` / `+00:00`。
    //
    // 还要包含「本期有完成事件、但首次发生日在窗口之后」的规则：用户提前完成
    // 未来期次是合法操作，不能因为任务当前 due_at 在窗口外就把规则行漏掉——
    // 否则后续校验会把它误判成「规则已解除」，凭空标记统计不完整。
    let recurring = {
        let mut stmt = tx.prepare(
            "SELECT t.id, t.due_at, t.created_at, rr.freq, rr.interval, rr.by_weekday,
                    rr.by_monthday, rr.by_setpos, rr.until, rr.anchor
             FROM tasks t
             JOIN recurrence_rules rr ON rr.id = t.recurrence_rule_id
             WHERE (
                     (CASE WHEN trim(rr.anchor) <> '' THEN rr.anchor ELSE date(t.created_at, 'localtime') END)
                       < ?1
                     OR EXISTS (
                       SELECT 1 FROM task_completion_events e
                       WHERE e.task_id = t.id
                         AND e.completed_at >= ?3 AND e.completed_at < ?4
                     )
                   )
               AND (rr.until IS NULL OR trim(rr.until) = '' OR datetime(rr.until) >= datetime(?2))",
        )?;
        let rows = stmt.query_map(
            rusqlite::params![end_local_date, start_iso, start_iso, end_iso],
            |row| {
                let by_weekday_raw: String = row.get(5)?;
                Ok(RecurringTaskRow {
                    task_id: row.get(0)?,
                    due_at: row.get(1)?,
                    created_at: row.get(2)?,
                    freq: row.get(3)?,
                    interval: row.get(4)?,
                    by_weekday: serde_json::from_str(&by_weekday_raw).unwrap_or_default(),
                    by_monthday: row.get(6)?,
                    by_setpos: row.get(7)?,
                    until: row.get(8)?,
                    anchor: row.get(9)?,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    tx.commit()?;
    Ok((events, tasks, completed_with_events, recurring))
}

/// 本地日期 + 时刻 → 本地时间；DST 跳变中不存在的时刻返回 None（该期次跳过，
/// 与 `local_midnight` 的防御策略一致，不让统计查询 panic）。
pub fn local_at(date: NaiveDate, time: chrono::NaiveTime) -> Option<DateTime<Local>> {
    match Local.from_local_datetime(&date.and_time(time)) {
        MappedLocalTime::Single(dt) => Some(dt),
        MappedLocalTime::Ambiguous(earliest, _) => Some(earliest),
        MappedLocalTime::None => None,
    }
}

/// 从 `anchor` 开始按 `interval` 对齐，返回不早于 `from` 的第一个网格日期。
pub fn first_on_grid(anchor: NaiveDate, interval: i64, from: NaiveDate) -> NaiveDate {
    if from <= anchor {
        return anchor;
    }
    let interval = interval.max(1);
    let diff = (from - anchor).num_days();
    let steps = (diff + interval - 1) / interval;
    shift_days(anchor, steps * interval)
}

pub fn last_day_of_month(year: i32, month0: i32) -> NaiveDate {
    let (next_year, next_month0) = if month0 >= 11 {
        (year + 1, 0)
    } else {
        (year, month0 + 1)
    };
    shift_days(month_start(next_year, next_month0), -1)
}

/// 某月第 N 个（或最后一个）命中 `by_weekday` 的日期；与重复任务引擎同义。
pub fn nth_weekday_in_month(
    year: i32,
    month0: i32,
    by_weekday: &[u32],
    pos: i32,
) -> Option<NaiveDate> {
    if pos == 0 {
        return None;
    }
    let mut hits: Vec<NaiveDate> = Vec::new();
    let last = last_day_of_month(year, month0);
    let mut date = month_start(year, month0);
    while date <= last {
        if by_weekday.contains(&crate::recurrence::weekday_num(date)) {
            hits.push(date);
        }
        date = shift_days(date, 1);
    }
    if pos == -1 {
        hits.last().copied()
    } else {
        hits.get(pos.unsigned_abs() as usize - 1).copied()
    }
}

/// 计算某个重复任务在**已经到期**（<= now）且落在本期窗口内的规则期次。
///
/// 只用于完整性判断，不参与完成率分母：分母仍只统计仍可还原的期次，避免把
/// 推算出来的历史当作事实。返回 UTC 毫秒时间戳集合，便于与事件 / 任务行对齐。
pub fn expected_past_occurrences(
    row: &RecurringTaskRow,
    window_start: NaiveDate,
    window_end: NaiveDate,
    now_local: DateTime<Local>,
) -> HashSet<i64> {
    let mut occurrences = HashSet::new();
    let Some(due_utc) = row.due_at.as_deref().and_then(parse_utc) else {
        return occurrences;
    };
    let due_local = due_utc.with_timezone(&Local);
    let time = due_local.time();
    let anchor = NaiveDate::parse_from_str(&row.anchor, "%Y-%m-%d")
        .ok()
        .or_else(|| parse_utc(&row.created_at).map(|v| v.with_timezone(&Local).date_naive()));
    let Some(anchor) = anchor else {
        return occurrences;
    };
    let until = row.until.as_deref().and_then(parse_utc);
    let interval = row.interval.max(1);
    let window_start_utc = local_midnight(window_start);
    let window_end_utc = local_midnight(window_end);

    let mut push = |date: NaiveDate| {
        if date < anchor || date < window_start || date >= window_end {
            return;
        }
        let Some(candidate_local) = local_at(date, time) else {
            return;
        };
        if candidate_local > now_local {
            return;
        }
        let candidate_utc = candidate_local.with_timezone(&Utc);
        if candidate_utc < window_start_utc || candidate_utc >= window_end_utc {
            return;
        }
        if let Some(until) = until {
            if candidate_utc > until {
                return;
            }
        }
        occurrences.insert(candidate_utc.timestamp_millis());
    };

    match row.freq.as_str() {
        "daily" => {
            let mut date = first_on_grid(anchor, interval, window_start);
            while date < window_end {
                push(date);
                date = shift_days(date, interval);
            }
        }
        "weekly" => {
            if row.by_weekday.is_empty() {
                return occurrences;
            }
            let mut date = anchor.max(window_start);
            while date < window_end {
                let weeks = (date - anchor).num_weeks();
                if weeks >= 0
                    && weeks % interval == 0
                    && row
                        .by_weekday
                        .contains(&crate::recurrence::weekday_num(date))
                {
                    push(date);
                }
                date = shift_days(date, 1);
            }
        }
        "monthly" => {
            let anchor_total = anchor.year() as i64 * 12 + anchor.month0() as i64;
            let start_total = window_start.year() as i64 * 12 + window_start.month0() as i64;
            let end_total = window_end.year() as i64 * 12 + window_end.month0() as i64;
            let scan_total = anchor_total.max(start_total);
            let diff = scan_total - anchor_total;
            let mut k = (diff + interval - 1) / interval;
            loop {
                let total = anchor_total + k * interval;
                if total >= end_total {
                    break;
                }
                let year = total.div_euclid(12) as i32;
                let month0 = total.rem_euclid(12) as i32;
                let date = if let Some(pos) = row.by_setpos.filter(|_| !row.by_weekday.is_empty()) {
                    nth_weekday_in_month(year, month0, &row.by_weekday, pos)
                } else {
                    let day = row.by_monthday.unwrap_or(anchor.day()).clamp(1, 31);
                    let last = last_day_of_month(year, month0);
                    NaiveDate::from_ymd_opt(year, month0 as u32 + 1, day.min(last.day()))
                };
                if let Some(date) = date {
                    push(date);
                }
                k += 1;
            }
        }
        _ => {}
    }

    occurrences
}

/// 判断本期分母是否完整。
///
/// 只对**可还原**的到期期次做校对：规则推算出的、已经到期的期次必须能在
/// 完成任务行或完成事件里找到。找不到就说明该期次被调度器自动推进、停机补偿
/// 跳过或用户改期抹掉了，本期 `due` 分母偏小，完成率 / 逾期率可能偏高。
pub fn evaluate_history_complete(
    recurring: &[RecurringTaskRow],
    events: &[EventRow],
    tasks: &[DueTaskRow],
    window_start: NaiveDate,
    window_end: NaiveDate,
    now_local: DateTime<Local>,
) -> bool {
    let mut reconstructed: HashMap<String, HashSet<i64>> = HashMap::new();
    for event in events {
        if let Some(due) = &event.due_at {
            if let Some(due_utc) = parse_utc(due) {
                reconstructed
                    .entry(event.task_id.clone())
                    .or_default()
                    .insert(due_utc.timestamp_millis());
            }
        }
    }
    for task in tasks {
        if let Some(due_utc) = parse_utc(&task.due_at) {
            reconstructed
                .entry(task.id.clone())
                .or_default()
                .insert(due_utc.timestamp_millis());
        }
    }

    let rule_task_ids: HashSet<&str> = recurring.iter().map(|row| row.task_id.as_str()).collect();
    // 规则已解除但仍有重复完成事件：后续期次无法再按规则校验/还原。
    for event in events {
        if event.kind == "recurring" && !rule_task_ids.contains(event.task_id.as_str()) {
            return false;
        }
    }

    for row in recurring {
        if row.due_at.is_none() {
            // 当前无截止时间，却存在重复完成事件：曾经发生过的期次已无规则
            // 起点可供还原（例如清空截止时间后仍保留历史）。
            if events
                .iter()
                .any(|event| event.task_id == row.task_id && event.kind == "recurring")
            {
                return false;
            }
            continue;
        }
        let known = reconstructed.get(&row.task_id);
        for ms in expected_past_occurrences(row, window_start, window_end, now_local) {
            if known.map_or(true, |set| !set.contains(&ms)) {
                return false;
            }
        }
    }

    true
}
