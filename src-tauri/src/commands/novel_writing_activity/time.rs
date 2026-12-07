//! 归档日期在保存时冻结；切换配置只影响未来事件和当前“今天”。
use super::*;
use chrono::{DateTime, Datelike, FixedOffset, Local, Months, NaiveDate, Utc};

pub(super) fn normalize_timezone(raw: &str) -> AppResult<String> {
    let value = raw.trim();
    if value == "system" {
        return Ok(value.into());
    }
    let offset = fixed_offset(value)?;
    let seconds = offset.local_minus_utc();
    let sign = if seconds < 0 { '-' } else { '+' };
    Ok(format!(
        "{sign}{:02}:{:02}",
        seconds.abs() / 3600,
        seconds.abs() % 3600 / 60
    ))
}

fn fixed_offset(value: &str) -> AppResult<FixedOffset> {
    let bytes = value.as_bytes();
    let invalid = || AppError::Validation("时区须为 system 或 ±HH:MM 固定偏移".into());
    if bytes.len() != 6
        || !matches!(bytes[0], b'+' | b'-')
        || bytes[3] != b':'
        || ![bytes[1], bytes[2], bytes[4], bytes[5]]
            .iter()
            .all(u8::is_ascii_digit)
    {
        return Err(invalid());
    }
    let hours = (bytes[1] - b'0') as i32 * 10 + (bytes[2] - b'0') as i32;
    let minutes = (bytes[4] - b'0') as i32 * 10 + (bytes[5] - b'0') as i32;
    if hours > 23 || minutes > 59 {
        return Err(invalid());
    }
    let seconds = (hours * 3600 + minutes * 60) * if bytes[0] == b'-' { -1 } else { 1 };
    FixedOffset::east_opt(seconds).ok_or_else(invalid)
}

pub(super) fn local_stamp(timezone: &str, now: DateTime<Utc>) -> AppResult<(NaiveDate, i32)> {
    let local = if timezone == "system" {
        // 由系统按该 UTC 时刻解析偏移，包含夏令时；不能缓存启动时的偏移。
        now.with_timezone(&Local).fixed_offset()
    } else {
        now.with_timezone(&fixed_offset(timezone)?)
    };
    Ok((local.date_naive(), local.offset().local_minus_utc()))
}

pub(super) fn validate_date(value: &str) -> AppResult<NaiveDate> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .filter(|date| {
            (1..=9999).contains(&date.year()) && date.format("%Y-%m-%d").to_string() == value
        })
        .ok_or_else(|| AppError::Validation("日期须为有效的 YYYY-MM-DD".into()))
}

pub(super) fn month_bounds(value: &str) -> AppResult<(String, String)> {
    let first = validate_date(&format!("{value}-01"))
        .map_err(|_| AppError::Validation("月份须为有效的 YYYY-MM".into()))?;
    let last = first
        .checked_add_months(Months::new(1))
        .and_then(|date| date.pred_opt())
        .ok_or_else(|| AppError::Validation("月份超出范围".into()))?;
    Ok((first.to_string(), last.to_string()))
}
