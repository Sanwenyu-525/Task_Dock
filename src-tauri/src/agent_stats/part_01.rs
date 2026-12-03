use super::*;

#[derive(Debug, Clone, Deserialize)]
pub struct WorkTimeStatsQuery {
    /// 统计起点（RFC3339，含）
    pub from: String,
    /// 统计终点（RFC3339，不含）
    pub to: String,
    /// real | selftest | benchmark | mock | manual（默认 real）
    #[serde(default)]
    pub origin: Option<String>,
    /// 只看单个来源（可选）
    #[serde(default)]
    pub source_id: Option<String>,
    /// day | week | month（默认 day）
    #[serde(default)]
    pub bucket: Option<String>,
    /// 前端本地时区偏移（分钟）；用于按本地日历分桶
    #[serde(default)]
    pub timezone_offset_minutes: Option<i32>,
    #[serde(default)]
    pub session_limit: Option<u32>,
    #[serde(default)]
    pub max_runs: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsRange {
    pub from: String,
    pub to: String,
    pub origin: String,
    pub source_id: Option<String>,
    pub bucket: String,
    pub timezone_offset_minutes: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsCoverage {
    /// 范围内符合条件的轮次总数（不受上限影响）
    pub runs_in_range: u32,
    /// 本次实际分析的轮次数
    pub runs_analyzed: u32,
    pub run_limit: u32,
    pub runs_truncated: bool,
    pub events_loaded: u32,
    pub event_limit: u32,
    pub events_truncated: bool,
    pub sessions_total: u32,
    pub sessions_shown: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct StatsTotals {
    pub runs: u32,
    pub runs_with_detail: u32,
    pub runs_without_detail: u32,
    pub completed: u32,
    pub failed: u32,
    pub interrupted: u32,
    pub unresolved: u32,
    pub unverified_terminal: u32,
    /// None = 没有可靠终态，无法计算
    pub failure_rate: Option<f64>,
    pub span_sec: i64,
    pub exec_sec: i64,
    pub wait_sec: i64,
    pub idle_sec: i64,
    pub unknown_sec: i64,
    /// 未关闭尾部（进行中但无事件确认），不计入执行/等待
    pub open_tail_sec: i64,
    pub estimated_runs: u32,
    pub window_attributed_runs: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct StatsQuality {
    pub missing_start_runs: u32,
    pub missing_end_runs: u32,
    pub stale_open_runs: u32,
    pub late_events: u32,
    pub unknown_timestamp_events: u32,
    pub coalesced_events: u32,
    pub unreliable_intervals: u32,
    pub gap_unknown_sec: i64,
    pub no_detail_runs: u32,
    pub window_attributed_runs: u32,
    /// 无法归属到任何轮次的会话事件数
    pub unattributed_events: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceStats {
    pub source_id: String,
    pub display_name: String,
    pub runs: u32,
    /// 该来源中没有可用事件明细的轮次数（执行/等待不可测量）
    pub runs_without_detail: u32,
    pub completed: u32,
    pub failed: u32,
    pub unresolved: u32,
    pub failure_rate: Option<f64>,
    pub span_sec: i64,
    pub exec_sec: i64,
    pub wait_sec: i64,
    pub unknown_sec: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionStats {
    pub session_id: String,
    pub source_id: String,
    pub source_name: String,
    pub external_id: String,
    pub title: String,
    pub status: String,
    pub last_seen_at: String,
    pub runs: u32,
    /// 该会话中没有可用事件明细的轮次数（执行/等待不可测量）
    pub runs_without_detail: u32,
    pub completed: u32,
    pub failed: u32,
    pub unresolved: u32,
    pub span_sec: i64,
    pub exec_sec: i64,
    pub wait_sec: i64,
    pub open_tail_sec: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrendPoint {
    pub bucket: String,
    pub start_at: String,
    pub runs: u32,
    pub completed: u32,
    pub failed: u32,
    pub exec_sec: i64,
    pub wait_sec: i64,
    pub unknown_sec: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceOption {
    pub id: String,
    pub display_name: String,
    pub category: String,
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkTimeStats {
    pub generated_at: String,
    pub range: StatsRange,
    pub coverage: StatsCoverage,
    pub totals: StatsTotals,
    pub by_source: Vec<SourceStats>,
    pub sessions: Vec<SessionStats>,
    pub trend: Vec<TrendPoint>,
    pub quality: StatsQuality,
    pub available_sources: Vec<SourceOption>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Bucket {
    Day,
    Week,
    Month,
}

impl Bucket {
    pub(crate) fn parse(s: &str) -> AppResult<Self> {
        match s {
            "day" => Ok(Bucket::Day),
            "week" => Ok(Bucket::Week),
            "month" => Ok(Bucket::Month),
            _ => Err(AppError::Validation("bucket 只支持 day/week/month".into())),
        }
    }
}

pub(crate) struct RunRow {
    pub(crate) session_id: String,
    pub(crate) source_id: String,
    pub(crate) external_run_id: Option<String>,
    pub(crate) status: String,
    pub(crate) started_at: String,
    pub(crate) ended_at: Option<String>,
    pub(crate) last_event_at: String,
    pub(crate) updated_at: String,
    pub(crate) session_external_id: String,
    pub(crate) session_title: String,
    pub(crate) session_status: String,
    pub(crate) session_last_seen_at: String,
}

pub(crate) fn parse_ms(s: &str) -> Option<i64> {
    if s.is_empty() {
        return None;
    }
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp_millis())
}

pub(crate) fn secs(ms: i64) -> i64 {
    ms / 1000
}

/// 把一段区间按「本地自然日」切分，返回 (本地日零点的毫秒键, 该段时长毫秒)。
pub(crate) fn split_by_local_day(
    start_ms: i64,
    end_ms: i64,
    offset_minutes: i32,
) -> Vec<(i64, i64)> {
    let offset_ms = offset_minutes as i64 * 60_000;
    let day_ms = 86_400_000i64;
    let mut out = Vec::new();
    let mut cur = start_ms;
    while cur < end_ms {
        let local = cur + offset_ms;
        let day_start_local = local.div_euclid(day_ms) * day_ms;
        let next_utc = day_start_local + day_ms - offset_ms;
        let seg_end = end_ms.min(next_utc.max(cur + 1));
        out.push((day_start_local, seg_end - cur));
        cur = seg_end;
    }
    out
}

pub(crate) fn bucket_label(bucket: Bucket, local_day_ms: i64) -> (String, String) {
    let date = Utc
        .timestamp_millis_opt(local_day_ms)
        .single()
        .map(|d| d.date_naive())
        .unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap().date_naive());
    match bucket {
        Bucket::Day => {
            let key = date.format("%Y-%m-%d").to_string();
            (key.clone(), key)
        }
        Bucket::Week => {
            let monday =
                date - chrono::Duration::days(date.weekday().num_days_from_monday() as i64);
            let key = monday.format("%Y-%m-%d").to_string();
            (format!("{} 周", monday.format("%Y-%m-%d")), key)
        }
        Bucket::Month => {
            let key = date.format("%Y-%m").to_string();
            (key.clone(), key)
        }
    }
}

pub(crate) fn new_trend(label: String, start_at: String) -> TrendPoint {
    TrendPoint {
        bucket: label,
        start_at,
        runs: 0,
        completed: 0,
        failed: 0,
        exec_sec: 0,
        wait_sec: 0,
        unknown_sec: 0,
    }
}

pub(crate) fn validate_origin(raw: Option<&str>) -> AppResult<&'static str> {
    match raw.unwrap_or("real") {
        "real" => Ok("real"),
        "selftest" => Ok("selftest"),
        "benchmark" => Ok("benchmark"),
        "mock" => Ok("mock"),
        "manual" => Ok("manual"),
        _ => Err(AppError::Validation(
            "origin 只支持 real/selftest/benchmark/mock/manual".into(),
        )),
    }
}
