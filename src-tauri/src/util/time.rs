//! 时间戳。
//!
//! 只统一「同一个值、两种写法」的墙钟毫秒；口径不同的时间函数留在原处：
//!
//! - `now_iso` 四种口径并存（UTC 纳秒 / UTC 毫秒 `Z` / UTC 毫秒偏移 / 本地时区毫秒），
//!   合并会改变落库格式，故本模块不提供 `now_iso`；
//! - `magnetic::win::now_ms` 是「相对进程起点的单调耗时」（`TRACE_START.elapsed()`，
//!   `f64`），不是墙钟，不属这里；
//! - `diagnostics` 的 `now_ms` 是 `&self` 方法，依赖结构体状态。

use std::time::{SystemTime, UNIX_EPOCH};

/// 当前墙钟时间：UTC epoch 毫秒。
///
/// 与原各处本地实现等价：`SystemTime::now().duration_since(UNIX_EPOCH).as_millis()`
/// 与 `chrono::Utc::now().timestamp_millis()` 取的是同一个值（后者就是前者的封装）。
/// 系统时钟早于 1970 时返回 0，与各调用点原有兜底一致。
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn now_ms_is_epoch_millis() {
        let ms = now_ms();
        // 2020-01-01 之后：既不是 0（说明取到了时钟），也不是秒级量级。
        assert!(ms > 1_577_836_800_000, "now_ms 应为毫秒级时间戳，实际 {ms}");
    }

    #[test]
    fn now_ms_matches_chrono() {
        // 调用点原本两种写法混用：SystemTime 与 chrono::timestamp_millis。
        // 这里锁住「同一个值」，避免以后有人改实现时口径漂移。
        let by_system_time = now_ms();
        let by_chrono = chrono::Utc::now().timestamp_millis();
        assert!(
            (by_chrono - by_system_time).abs() < 5_000,
            "两种写法的差值应在一瞬之间，实际 {by_chrono} vs {by_system_time}"
        );
    }

    #[test]
    fn now_ms_is_monotonic_across_calls() {
        let first = now_ms();
        let second = now_ms();
        assert!(second >= first, "同进程连续取值不得回退");
    }
}
