//! 桌面壳层 v3：Windows 本地系统日历（WinRT `AppointmentStore`，只读全部日历）。
//!
//! 不接入 Outlook API、不写系统日历；按月范围读取并按开始时间排序。
//! 未打包 / 未授权 / 无日历账户时返回真实状态与空列表，由前端区分空态与授权提示。

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::agenda::normalize_month;
use super::identity::PermissionState;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LocalCalendarEvent {
    pub id: String,
    pub subject: String,
    /// 本地时间 `YYYY-MM-DDTHH:MM:SS`。
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub location: String,
    pub details: String,
    pub organizer: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalCalendarResult {
    pub status: PermissionState,
    pub month: String,
    pub events: Vec<LocalCalendarEvent>,
    pub message: Option<String>,
}

static ACCESS_CACHE: Mutex<Option<(Instant, PermissionState)>> = Mutex::new(None);
const ACCESS_TTL: Duration = Duration::from_secs(60);

fn cache_access(state: PermissionState) {
    if let Ok(mut guard) = ACCESS_CACHE.lock() {
        *guard = Some((Instant::now(), state));
    }
}

fn cached_access() -> Option<PermissionState> {
    ACCESS_CACHE.lock().ok().and_then(|guard| {
        guard
            .as_ref()
            .filter(|(at, _)| at.elapsed() < ACCESS_TTL)
            .map(|(_, state)| *state)
    })
}

fn clear_access_cache() {
    if let Ok(mut guard) = ACCESS_CACHE.lock() {
        *guard = None;
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use chrono::{Local, TimeZone};
    use windows::ApplicationModel::Appointments::{AppointmentManager, AppointmentStoreAccessType};
    use windows::Foundation::{DateTime, TimeSpan};

    const EPOCH_DIFF_SECS: i64 = 11_644_473_600;
    const TICKS_PER_SEC: i64 = 10_000_000;

    fn classify(error: &windows::core::Error) -> PermissionState {
        // E_ACCESSDENIED / 权限被拒绝（部分系统返回 0x800704C7 取消）。
        let code = error.code().0 as u32;
        if code == 0x8007_0005 || code == 0x8007_04C7 {
            PermissionState::Denied
        } else {
            PermissionState::Unavailable
        }
    }

    fn open_store() -> Result<windows::ApplicationModel::Appointments::AppointmentStore, windows::core::Error> {
        AppointmentManager::RequestStoreAsync(AppointmentStoreAccessType::AllCalendarsReadOnly)?.join()
    }

    pub fn access_status() -> PermissionState {
        if let Some(state) = cached_access() {
            return state;
        }
        let state = match open_store() {
            Ok(_) => PermissionState::Allowed,
            Err(error) => classify(&error),
        };
        cache_access(state);
        state
    }

    pub fn request_access() -> PermissionState {
        clear_access_cache();
        match open_store() {
            Ok(_) => {
                cache_access(PermissionState::Allowed);
                PermissionState::Allowed
            }
            Err(error) => {
                let state = classify(&error);
                cache_access(state);
                state
            }
        }
    }

    fn to_unix_secs(dt: DateTime) -> i64 {
        dt.UniversalTime / TICKS_PER_SEC - EPOCH_DIFF_SECS
    }

    fn from_unix_secs(secs: i64) -> DateTime {
        DateTime {
            UniversalTime: (secs + EPOCH_DIFF_SECS) * TICKS_PER_SEC,
        }
    }

    fn format_local(secs: i64) -> String {
        chrono::DateTime::from_timestamp(secs, 0)
            .map(|utc| utc.with_timezone(&Local).format("%Y-%m-%dT%H:%M:%S").to_string())
            .unwrap_or_default()
    }

    fn truncate(input: &str, max_chars: usize) -> String {
        let trimmed = input.trim();
        let mut out: String = trimmed.chars().take(max_chars).collect();
        if trimmed.chars().count() > max_chars {
            out.push('…');
        }
        out
    }

    pub fn load_month(raw_month: Option<&str>) -> LocalCalendarResult {
        let month = normalize_month(raw_month, &chrono::Local::now().format("%Y-%m").to_string());
        let Some((year, mon)) = parse_month(&month) else {
            return LocalCalendarResult {
                status: PermissionState::Unavailable,
                month,
                events: Vec::new(),
                message: Some("月份参数无效".into()),
            };
        };
        let Some(start_local) = Local.with_ymd_and_hms(year, mon, 1, 0, 0, 0).single() else {
            return LocalCalendarResult {
                status: PermissionState::Unavailable,
                month,
                events: Vec::new(),
                message: Some("无法换算本地月份范围".into()),
            };
        };
        let (next_year, next_mon) = if mon == 12 { (year + 1, 1) } else { (year, mon + 1) };
        let Some(end_local) = Local.with_ymd_and_hms(next_year, next_mon, 1, 0, 0, 0).single() else {
            return LocalCalendarResult {
                status: PermissionState::Unavailable,
                month,
                events: Vec::new(),
                message: Some("无法换算本地月份范围".into()),
            };
        };
        let start_secs = start_local.timestamp();
        let end_secs = end_local.timestamp();
        let store = match open_store() {
            Ok(store) => {
                cache_access(PermissionState::Allowed);
                store
            }
            Err(error) => {
                let status = classify(&error);
                cache_access(status);
                return LocalCalendarResult {
                    status,
                    month,
                    events: Vec::new(),
                    message: Some(match status {
                        PermissionState::Denied => "系统已拒绝本地日历访问权限".into(),
                        _ => format!("无法访问 Windows 本地日历：{error}"),
                    }),
                };
            }
        };
        let operation = store.FindAppointmentsAsync(
            from_unix_secs(start_secs),
            TimeSpan {
                Duration: (end_secs - start_secs).max(0) * TICKS_PER_SEC,
            },
        );
        let list = match operation {
            Ok(op) => match op.join() {
                Ok(list) => list,
                Err(error) => {
                    return LocalCalendarResult {
                        status: classify(&error),
                        month,
                        events: Vec::new(),
                        message: Some(format!("读取本地日历事件失败：{error}")),
                    };
                }
            },
            Err(error) => {
                return LocalCalendarResult {
                    status: classify(&error),
                    month,
                    events: Vec::new(),
                    message: Some(format!("查询本地日历失败：{error}")),
                };
            }
        };
        let mut events = Vec::new();
        for (index, appointment) in list.into_iter().enumerate() {
            let Ok(start_dt) = appointment.StartTime() else { continue };
            let start_secs_ev = to_unix_secs(start_dt);
            let duration_ticks = appointment
                .Duration()
                .map(|span| span.Duration)
                .unwrap_or(0)
                .max(0);
            let end_secs_ev = start_secs_ev + duration_ticks / TICKS_PER_SEC;
            let subject = appointment
                .Subject()
                .map(|value| value.to_string().trim().to_string())
                .unwrap_or_default();
            let subject = if subject.is_empty() { "（无标题日程）".into() } else { subject };
            let location = appointment
                .Location()
                .map(|value| value.to_string().trim().to_string())
                .unwrap_or_default();
            let details = appointment
                .Details()
                .map(|value| truncate(&value.to_string(), 200))
                .unwrap_or_default();
            let organizer = appointment
                .Organizer()
                .ok()
                .and_then(|org| org.DisplayName().ok())
                .map(|value| value.to_string())
                .unwrap_or_default();
            events.push(LocalCalendarEvent {
                id: format!("local-{index}-{start_secs_ev}"),
                subject,
                start: format_local(start_secs_ev),
                end: format_local(end_secs_ev),
                all_day: appointment.AllDay().unwrap_or(false),
                location,
                details,
                organizer,
            });
        }
        events.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.subject.cmp(&b.subject)));
        events.truncate(200);
        LocalCalendarResult {
            status: PermissionState::Allowed,
            month,
            events,
            message: None,
        }
    }

    fn parse_month(value: &str) -> Option<(i32, u32)> {
        let mut parts = value.split('-');
        let year: i32 = parts.next()?.parse().ok()?;
        let month: u32 = parts.next()?.parse().ok()?;
        if !(1970..=2200).contains(&year) || !(1..=12).contains(&month) {
            return None;
        }
        Some((year, month))
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn access_status() -> PermissionState {
        PermissionState::Unavailable
    }

    pub fn request_access() -> PermissionState {
        PermissionState::Unavailable
    }

    pub fn load_month(raw_month: Option<&str>) -> LocalCalendarResult {
        LocalCalendarResult {
            status: PermissionState::Unavailable,
            month: normalize_month(raw_month, &chrono::Local::now().format("%Y-%m").to_string()),
            events: Vec::new(),
            message: Some("桌面壳层仅支持 Windows".into()),
        }
    }
}

pub fn access_status() -> PermissionState {
    super::winrt::ensure_com();
    imp::access_status()
}

pub fn request_access() -> PermissionState {
    super::winrt::ensure_com();
    imp::request_access()
}

/// 指定月份（`YYYY-MM`）的 Windows 本地日历事件。
pub fn load_month(month: Option<&str>) -> LocalCalendarResult {
    super::winrt::ensure_com();
    imp::load_month(month)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn month_normalization_is_shared_with_agenda() {
        let result = load_month(Some("bad"));
        // 非 Windows 或合法环境都不会 panic；非法输入被规范化为当前月份。
        assert_eq!(result.month.len(), 7);
    }
}