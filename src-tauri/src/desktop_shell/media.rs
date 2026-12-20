//! 桌面壳层 v7：Windows 媒体会话（GSMTC）只读状态与播放控制。
//!
//! - 读取系统当前媒体会话的标题/艺术家/来源、播放状态、可用控制与时间轴；
//! - 支持播放、暂停、切换播放状态、上一首、下一首与跳转播放位置；
//! - 全部经 WinRT `GlobalSystemMediaTransportControlsSessionManager`；
//!   没有活跃会话或系统不支持时如实返回 `available=false`，不伪造曲目。

use serde::Serialize;

/// 与前端 `MediaSessionState` 对齐。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MediaState {
    pub available: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// 媒体来源应用的 AUMID（由前端映射为友好名称）。
    pub source: String,
    /// playing / paused / stopped / changing / opened / closed / unknown
    pub status: String,
    pub can_play: bool,
    pub can_pause: bool,
    pub can_next: bool,
    pub can_prev: bool,
    pub can_seek: bool,
    /// 相对曲目起点的毫秒数（0 表示起点）。
    pub position_ms: i64,
    /// 曲目总时长（毫秒；未知为 0）。
    pub duration_ms: i64,
    pub message: Option<String>,
}

impl MediaState {
    fn unavailable(message: Option<&str>) -> Self {
        Self {
            available: false,
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            source: String::new(),
            status: "unknown".into(),
            can_play: false,
            can_pause: false,
            can_next: false,
            can_prev: false,
            can_seek: false,
            position_ms: 0,
            duration_ms: 0,
            message: message.map(str::to_string),
        }
    }
}

/// 合法媒体动作白名单（与前端 `desktopShellMediaAction` 对齐）。
pub const ACTIONS: &[&str] = &["play", "pause", "toggle", "next", "previous", "seek"];

/// 纯函数：校验动作名；`seek` 必须带非负毫秒位置。
pub fn validate_action(action: &str, position_ms: Option<i64>) -> Result<(), String> {
    if !ACTIONS.contains(&action) {
        return Err(format!("不支持的媒体动作：{action}"));
    }
    if action == "seek" {
        match position_ms {
            Some(ms) if ms >= 0 => {}
            _ => return Err("跳转播放位置需要非负的毫秒数".into()),
        }
    }
    Ok(())
}

/// 纯函数：100 纳秒 tick → 毫秒（向下取整）。
pub fn ticks_to_ms(ticks: i64) -> i64 {
    ticks / 10_000
}

/// 纯函数：毫秒 → 100 纳秒 tick。
pub fn ms_to_ticks(ms: i64) -> i64 {
    ms.saturating_mul(10_000)
}

/// 纯函数：将相对曲目起点的毫秒位置夹到时间轴范围（基于绝对 tick）。
pub fn clamp_seek_ticks(
    target_ms: i64,
    start_ticks: i64,
    end_ticks: i64,
    min_seek_ticks: i64,
    max_seek_ticks: i64,
) -> i64 {
    let duration = (end_ticks - start_ticks).max(0);
    let duration_ms = ticks_to_ms(duration);
    let clamped_ms = target_ms.clamp(0, duration_ms);
    let requested = start_ticks.saturating_add(ms_to_ticks(clamped_ms));
    let low = min_seek_ticks.max(start_ticks);
    let high = if max_seek_ticks > low { max_seek_ticks } else { end_ticks.max(low) };
    requested.clamp(low, high.max(low))
}

/// 纯函数：播放状态常量 → 前端字符串。
pub fn playback_status_label(status: i32) -> &'static str {
    match status {
        0 => "closed",
        1 => "opened",
        2 => "changing",
        3 => "stopped",
        4 => "playing",
        5 => "paused",
        _ => "unknown",
    }
}

/// 读取当前媒体会话状态；没有活跃会话时返回 `available=false`。
pub fn get_state() -> MediaState {
    #[cfg(windows)]
    {
        imp::get_state()
    }
    #[cfg(not(windows))]
    {
        MediaState::unavailable(Some("系统媒体会话仅支持 Windows"))
    }
}

/// 执行媒体动作并返回动作后的最新状态。
pub fn run_action(action: &str, position_ms: Option<i64>) -> Result<MediaState, String> {
    validate_action(action, position_ms)?;
    #[cfg(windows)]
    {
        imp::run_action(action, position_ms)
    }
    #[cfg(not(windows))]
    {
        let _ = (action, position_ms);
        Err("系统媒体控制仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };

    use crate::desktop_shell::winrt::ensure_com;

    fn open_manager() -> Result<GlobalSystemMediaTransportControlsSessionManager, String> {
        ensure_com();
        GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|error| format!("无法访问系统媒体会话：{error}"))?
            .join()
            .map_err(|error| format!("无法访问系统媒体会话：{error}"))
    }

    fn session_has_source(session: &GlobalSystemMediaTransportControlsSession) -> bool {
        session
            .SourceAppUserModelId()
            .map(|id| !id.is_empty())
            .unwrap_or(false)
    }

    fn session_is_playing(session: &GlobalSystemMediaTransportControlsSession) -> bool {
        session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|status| status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false)
    }

    /// 取系统当前会话；没有时回退到正在播放的会话，再回退到第一个可用会话。
    fn current_session() -> Result<GlobalSystemMediaTransportControlsSession, String> {
        let manager = open_manager()?;
        if let Ok(session) = manager.GetCurrentSession() {
            if session_has_source(&session) {
                return Ok(session);
            }
        }
        let sessions = manager
            .GetSessions()
            .map_err(|error| format!("枚举系统媒体会话失败：{error}"))?;
        let count = sessions.Size().unwrap_or(0);
        let mut fallback: Option<GlobalSystemMediaTransportControlsSession> = None;
        for index in 0..count {
            let Ok(session) = sessions.GetAt(index) else {
                continue;
            };
            if !session_has_source(&session) {
                continue;
            }
            if session_is_playing(&session) {
                return Ok(session);
            }
            if fallback.is_none() {
                fallback = Some(session);
            }
        }
        fallback.ok_or_else(|| "当前没有活跃的媒体会话".to_string())
    }

    fn read_state(session: &GlobalSystemMediaTransportControlsSession) -> MediaState {
        let source = session
            .SourceAppUserModelId()
            .map(|id| id.to_string())
            .unwrap_or_default();
        let (title, artist, album) = match session
            .TryGetMediaPropertiesAsync()
            .and_then(|operation| operation.join())
        {
            Ok(props) => (
                props.Title().map(|value| value.to_string()).unwrap_or_default(),
                props.Artist().map(|value| value.to_string()).unwrap_or_default(),
                props.AlbumTitle().map(|value| value.to_string()).unwrap_or_default(),
            ),
            Err(_) => (String::new(), String::new(), String::new()),
        };

        let playback = session.GetPlaybackInfo().ok();
        let status = playback
            .as_ref()
            .and_then(|info| info.PlaybackStatus().ok())
            .map(|value| playback_status_label(value.0))
            .unwrap_or("unknown");
        let controls = playback.as_ref().and_then(|info| info.Controls().ok());
        let flag = |f: fn(&windows::Media::Control::GlobalSystemMediaTransportControlsSessionPlaybackControls) -> windows::core::Result<bool>| {
            controls.as_ref().and_then(|c| f(c).ok()).unwrap_or(false)
        };
        let can_play = flag(|c| c.IsPlayEnabled());
        let can_pause = flag(|c| c.IsPauseEnabled());
        let can_next = flag(|c| c.IsNextEnabled());
        let can_prev = flag(|c| c.IsPreviousEnabled());
        let can_seek = flag(|c| c.IsPlaybackPositionEnabled());

        let (position_ms, duration_ms) = match session.GetTimelineProperties() {
            Ok(timeline) => {
                let start = timeline.StartTime().map(|value| value.Duration).unwrap_or(0);
                let end = timeline.EndTime().map(|value| value.Duration).unwrap_or(0);
                let raw_position = timeline.Position().map(|value| value.Duration).unwrap_or(0);
                let duration_ticks = (end - start).max(0);
                let position_ticks = (raw_position - start).clamp(0, duration_ticks.max(0));
                (ticks_to_ms(position_ticks.max(0)), ticks_to_ms(duration_ticks))
            }
            Err(_) => (0, 0),
        };

        MediaState {
            available: true,
            title,
            artist,
            album,
            source,
            status: status.to_string(),
            can_play,
            can_pause,
            can_next,
            can_prev,
            can_seek,
            position_ms: position_ms.max(0),
            duration_ms: duration_ms.max(0),
            message: None,
        }
    }

    fn perform_action(
        session: &GlobalSystemMediaTransportControlsSession,
        action: &str,
        position_ms: Option<i64>,
    ) -> Result<(), String> {
        let accepted = match action {
            "play" => session.TryPlayAsync(),
            "pause" => session.TryPauseAsync(),
            "toggle" => session.TryTogglePlayPauseAsync(),
            "next" => session.TrySkipNextAsync(),
            "previous" => session.TrySkipPreviousAsync(),
            "seek" => {
                let target = position_ms.unwrap_or(0).max(0);
                let timeline = session
                    .GetTimelineProperties()
                    .map_err(|error| format!("读取媒体时间轴失败：{error}"))?;
                let start = timeline.StartTime().map(|value| value.Duration).unwrap_or(0);
                let end = timeline.EndTime().map(|value| value.Duration).unwrap_or(0);
                let min_seek = timeline.MinSeekTime().map(|value| value.Duration).unwrap_or(start);
                let max_seek = timeline.MaxSeekTime().map(|value| value.Duration).unwrap_or(end);
                let ticks = clamp_seek_ticks(target, start, end, min_seek, max_seek);
                session.TryChangePlaybackPositionAsync(ticks)
            }
            _ => return Err(format!("不支持的媒体动作：{action}")),
        }
        .map_err(|error| format!("调用媒体应用失败：{error}"))?;
        let ok = accepted
            .join()
            .map_err(|error| format!("媒体应用未响应：{error}"))?;
        if !ok {
            return Err("媒体应用未接受该操作".into());
        }
        Ok(())
    }

    pub fn get_state() -> MediaState {
        ensure_com();
        match current_session() {
            Ok(session) => read_state(&session),
            Err(message) => MediaState::unavailable(Some(message.as_str())),
        }
    }

    pub fn run_action(action: &str, position_ms: Option<i64>) -> Result<MediaState, String> {
        ensure_com();
        let session = current_session()?;
        perform_action(&session, action, position_ms)?;
        // 给媒体应用一点时间提交新状态，再回读避免返回旧值。
        sleep(Duration::from_millis(60));
        Ok(read_state(&session))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_media_actions_and_seek_payload() {
        assert!(validate_action("play", None).is_ok());
        assert!(validate_action("next", Some(100)).is_ok());
        assert!(validate_action("seek", Some(0)).is_ok());
        assert!(validate_action("seek", None).is_err());
        assert!(validate_action("seek", Some(-1)).is_err());
        assert!(validate_action("stop", None).is_err());
    }

    #[test]
    fn converts_ticks_and_clamps_seek_ticks() {
        assert_eq!(ticks_to_ms(10_000_000), 1000);
        assert_eq!(ms_to_ticks(1500), 15_000_000);
        let start = 2_000_000;
        let end = 20_000_000 + start;
        let clamped = clamp_seek_ticks(5_000, start, end, start, end);
        assert_eq!(clamped, start + 50_000_000);
        assert_eq!(clamp_seek_ticks(-10, start, end, start, end), start);
        assert_eq!(clamp_seek_ticks(999_999, start, end, start, end), end);
    }

    #[test]
    fn maps_playback_status_labels() {
        assert_eq!(playback_status_label(4), "playing");
        assert_eq!(playback_status_label(5), "paused");
        assert_eq!(playback_status_label(3), "stopped");
        assert_eq!(playback_status_label(99), "unknown");
    }

    #[test]
    fn unavailable_state_never_claims_playable() {
        let state = MediaState::unavailable(Some("无会话"));
        assert!(!state.available);
        assert!(!state.can_play && !state.can_seek && state.duration_ms == 0);
    }
}