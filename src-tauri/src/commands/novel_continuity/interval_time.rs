//! 只在两个公历时间的可能范围完全分离时报告倒置，原文始终用于证据。
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime};
use regex::Regex;
use std::sync::LazyLock;

pub(super) const RULE: &str = "timeline.interval_end_before_start";
pub(super) const ORDER_RULE: &str = "timeline.hard_order_violation";
static NUMERIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([0-9]{4})(?:[-/]([0-9]{1,2})(?:[-/]([0-9]{1,2}))?)?$").unwrap()
});
static CHINESE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([0-9]{4})年(?:([0-9]{1,2})月(?:([0-9]{1,2})日)?)?$").unwrap());
static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"^([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,9}))?)?([Zz]|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))?$"
).unwrap()
});

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Grain {
    Year,
    Month,
    Day,
    Hour,
    Minute,
    Instant,
}

struct Range {
    first: NaiveDateTime,
    until: NaiveDateTime,
    zoned: bool,
    exact: bool,
}

fn offset_seconds(zone: &str) -> Option<i64> {
    if zone.eq_ignore_ascii_case("z") {
        return Some(0);
    }
    if zone == "-00:00" {
        return None;
    }
    let hours: i64 = zone.get(1..3)?.parse().ok()?;
    let minutes: i64 = zone.get(4..6)?.parse().ok()?;
    let sign = if zone.starts_with('-') { -1 } else { 1 };
    Some(sign * (hours * 3600 + minutes * 60))
}

fn range(text: &str, precision: Grain) -> Option<Range> {
    let text = text.trim();
    let (date, clock) = match text.split_once(['T', 't', ' ']) {
        Some((date, clock)) => (date, Some(clock)),
        None => (text, None),
    };
    if date.contains('-') && date.contains('/') {
        return None;
    }
    let parts = NUMERIC.captures(date).or_else(|| CHINESE.captures(date))?;
    let year: i32 = parts[1].parse().ok()?;
    if year == 0 {
        return None;
    }
    let month = parts.get(2).map_or("1", |v| v.as_str()).parse().ok()?;
    let day = parts.get(3).map_or("1", |v| v.as_str()).parse().ok()?;
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    let mut grain = if parts.get(3).is_some() {
        Grain::Day
    } else if parts.get(2).is_some() {
        Grain::Month
    } else {
        Grain::Year
    };
    let (mut hour, mut minute, mut second, mut nanos) = (0, 0, 0, 0);
    let mut tick = Duration::seconds(1);
    let mut offset = None;
    if let Some(clock) = clock {
        if grain != Grain::Day {
            return None;
        }
        let time = CLOCK.captures(clock)?;
        hour = time[1].parse().ok()?;
        minute = time[2].parse().ok()?;
        grain = Grain::Minute;
        if let Some(sec) = time.get(3) {
            second = sec.as_str().parse().ok()?;
            grain = Grain::Instant;
        }
        if let Some(fraction) = time.get(4) {
            let unit = 10u32.pow(9 - fraction.as_str().len() as u32);
            nanos = fraction.as_str().parse::<u32>().ok()? * unit;
            tick = Duration::nanoseconds(unit.into());
        }
        if let Some(zone) = time.get(5) {
            offset = Some(offset_seconds(zone.as_str())?);
        }
    }
    let grain = grain.min(precision);
    let midnight = |day: NaiveDate| day.and_hms_opt(0, 0, 0);
    let (first, until) = match grain {
        Grain::Year => (
            midnight(NaiveDate::from_ymd_opt(year, 1, 1)?)?,
            midnight(NaiveDate::from_ymd_opt(year + 1, 1, 1)?)?,
        ),
        Grain::Month => {
            let start = date.with_day(1)?;
            (
                midnight(start)?,
                midnight(start.checked_add_months(chrono::Months::new(1))?)?,
            )
        }
        Grain::Day => (midnight(date)?, midnight(date.succ_opt()?)?),
        Grain::Hour | Grain::Minute | Grain::Instant => {
            let (first, width) = match grain {
                Grain::Hour => (date.and_hms_opt(hour, 0, 0)?, Duration::hours(1)),
                Grain::Minute => (date.and_hms_opt(hour, minute, 0)?, Duration::minutes(1)),
                _ => (date.and_hms_nano_opt(hour, minute, second, nanos)?, tick),
            };
            (first, first.checked_add_signed(width)?)
        }
    };
    let shift = Duration::seconds(offset.unwrap_or(0));
    Some(Range {
        first: first.checked_sub_signed(shift)?,
        until: until.checked_sub_signed(shift)?,
        zoned: offset.is_some(),
        exact: grain == Grain::Instant,
    })
}

fn registered_range(text: &str, precision: &str, calendar: &str) -> Option<Range> {
    if !matches!(
        calendar.trim().to_ascii_lowercase().as_str(),
        "" | "公历" | "阳历" | "格里高利历" | "gregorian" | "iso" | "iso8601" | "iso 8601"
    ) {
        return None;
    }
    let grain = match precision {
        "year" => Grain::Year,
        "month" => Grain::Month,
        "day" => Grain::Day,
        "hour" => Grain::Hour,
        "minute" => Grain::Minute,
        "instant" => Grain::Instant,
        _ => return None,
    };
    range(text, grain)
}

pub(super) fn violates_order(earlier: &super::EventInfo, later: &super::EventInfo) -> bool {
    let start = |event: &super::EventInfo| {
        registered_range(&event.start_value, &event.time_precision, &event.calendar_ref)
    };
    match (start(earlier), start(later)) {
        (Some(a), Some(b)) if a.zoned == b.zoned => {
            // 严格先后排除同一时刻。日期或分钟重叠时仍可能存在合法顺序。
            if a.exact && b.exact {
                a.first >= b.first
            } else {
                b.until <= a.first
            }
        }
        _ => false,
    }
}

pub(super) fn is_reversed(start: &str, end: &str, precision: &str, calendar: &str) -> bool {
    match (
        registered_range(start, precision, calendar),
        registered_range(end, precision, calendar),
    ) {
        (Some(start), Some(end)) => start.zoned == end.zoned && end.until <= start.first,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_only_the_precision_shared_by_the_record_and_its_values() {
        for (start, end, precision, expected) in [
            ("2026-06-01 14:30", "2026-06-01T13:10", "minute", true),
            ("2026-06-01 14:30", "2026-06-01T14:10", "hour", false),
            ("2026-06-01 14:30", "2026-06-01T13:10", "day", false),
            ("2026年2月", "2026/01", "day", true),
            ("2026", "2025年12月31日", "year", true),
            ("2026-02", "2026-02-01", "instant", false),
            ("2026-02-28", "2026-02-28", "day", false),
            ("2024-02-29", "2024-02-28", "day", true),
            ("9999", "9998", "year", true),
            (
                "2026-06-01T14:00:00.21",
                "2026-06-01T14:00:00.2",
                "instant",
                false,
            ),
            (
                "2026-06-01T14:00:00.21",
                "2026-06-01T14:00:00.20",
                "instant",
                true,
            ),
        ] {
            assert_eq!(
                is_reversed(start, end, precision, "公历"),
                expected,
                "{start} / {end} / {precision}"
            );
        }
    }

    #[test]
    fn compares_offsets_in_one_frame_and_skips_ambiguous_or_invalid_dates() {
        for (start, end, expected) in [
            ("2026-02-02T00:10+08:00", "2026-02-01T18:30Z", false),
            ("2026-02-01T18:30Z", "2026-02-02T00:10+08:00", true),
            ("2026-02-01T16:10Z", "2026-02-02T00:10+08:00", false),
            ("2026-02-02T00:10", "2026-02-01T18:30Z", false),
            ("2026-02-02T00:10-00:00", "2026-02-01T18:30Z", false),
            ("2026-03-05 约黄昏", "2026-03-02", false),
            ("2026-02-29", "2026-02-01", false),
            ("2026-03/12", "2026-02-01", false),
            ("冬月初一", "春分", false),
        ] {
            assert_eq!(
                is_reversed(start, end, "minute", "iso8601"),
                expected,
                "{start} / {end}"
            );
        }
        for (precision, calendar) in [("day", "星历"), ("unknown", ""), ("era", "公历")] {
            assert!(!is_reversed(
                "2027-01-01",
                "2026-01-01",
                precision,
                calendar
            ));
        }
        assert!(!is_reversed(
            "2026-06-02T10:30+05:30",
            "2026-06-02T05:10Z",
            "hour",
            ""
        ));
    }
}
