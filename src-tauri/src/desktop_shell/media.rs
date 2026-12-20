//! 桌面壳层 v7：Windows 媒体会话（GSMTC）只读状态与播放控制。
//!
//! - 读取系统当前媒体会话的标题/艺术家/来源、播放状态、可用控制与时间轴；
//! - 支持播放、暂停、切换播放状态、上一首、下一首与跳转播放位置；
//! - 全部经 WinRT `GlobalSystemMediaTransportControlsSessionManager`；
//!   没有活跃会话或系统不支持时如实返回 `available=false`，不伪造曲目。

use serde::Serialize;

#[cfg(windows)]
mod art;

/// 当前系统里的一个媒体会话摘要（用于快速设置媒体卡切换）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MediaSessionSummary {
    /// 来源应用 AUMID（GSMTC 会话按来源应用区分）。
    pub id: String,
    pub source: String,
    pub title: String,
    pub artist: String,
    pub status: String,
}

/// 与前端 `MediaSessionState` 对齐。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MediaState {
    pub available: bool,
    pub session_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// 当前曲目专辑封面（data URL；无封面或读取失败为 None）。
    pub art_url: Option<String>,
    /// 来源应用的 AUMID（由前端映射为友好名称）。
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
    /// 当前系统里可切换的全部媒体会话摘要（按活跃/播放顺序）。
    pub sessions: Vec<MediaSessionSummary>,
    pub message: Option<String>,
}

impl MediaState {
    fn unavailable(message: Option<&str>) -> Self {
        Self {
            available: false,
            session_id: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            art_url: None,
            source: String::new(),
            status: "unknown".into(),
            can_play: false,
            can_pause: false,
            can_next: false,
            can_prev: false,
            can_seek: false,
            position_ms: 0,
            duration_ms: 0,
            sessions: Vec::new(),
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

/// 纯函数：按文件魔数识别常见封面图片 MIME；未知回退 image/png。
pub fn image_mime_for_bytes(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF")
        && bytes.get(8..12) == Some(&b"WEBP"[..])
    {
        "image/webp"
    } else {
        "image/png"
    }
}

/// 读取指定媒体会话状态；没有活跃会话时返回 `available=false`。
/// `session_id` 为空或不存在时回退到系统当前/正在播放/首个可用会话。
pub fn get_state(session_id: Option<&str>) -> MediaState {
    #[cfg(windows)]
    {
        imp::get_state(session_id)
    }
    #[cfg(not(windows))]
    {
        let _ = session_id;
        MediaState::unavailable(Some("系统媒体会话仅支持 Windows"))
    }
}

/// 执行媒体动作并返回动作后的最新状态；`session_id` 指定目标会话（缺省回退当前会话）。
pub fn run_action(
    action: &str,
    position_ms: Option<i64>,
    session_id: Option<&str>,
) -> Result<MediaState, String> {
    validate_action(action, position_ms)?;
    #[cfg(windows)]
    {
        imp::run_action(action, position_ms, session_id)
    }
    #[cfg(not(windows))]
    {
        let _ = (action, position_ms, session_id);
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

    fn session_is_playing(session: &GlobalSystemMediaTransportControlsSession) -> bool {
        session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|status| status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false)
    }

    fn session_source(session: &GlobalSystemMediaTransportControlsSession) -> String {
        session
            .SourceAppUserModelId()
            .map(|id| id.to_string())
            .unwrap_or_default()
    }

    fn session_status(session: &GlobalSystemMediaTransportControlsSession) -> String {
        session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|value| playback_status_label(value.0).to_string())
            .unwrap_or_else(|_| "unknown".to_string())
    }

    /// 枚举系统媒体会话：当前会话优先，其后按系统列表顺序；按来源 AUMID 去重。
    fn collect_sessions(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Vec<GlobalSystemMediaTransportControlsSession> {
        let mut out: Vec<GlobalSystemMediaTransportControlsSession> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        if let Ok(current) = manager.GetCurrentSession() {
            let source = session_source(&current);
            if !source.is_empty() && seen.insert(source) {
                out.push(current);
            }
        }
        if let Ok(list) = manager.GetSessions() {
            let count = list.Size().unwrap_or(0);
            for index in 0..count {
                let Ok(session) = list.GetAt(index) else {
                    continue;
                };
                let source = session_source(&session);
                if !source.is_empty() && seen.insert(source) {
                    out.push(session);
                }
            }
        }
        // 当前会话之后优先排正在播放的会话，再保持系统列表顺序。
        if out.len() > 2 {
            if let Some(pos) = out.iter().skip(1).position(session_is_playing) {
                let idx = pos + 1;
                if idx > 1 {
                    let playing = out.remove(idx);
                    out.insert(1, playing);
                }
            }
        }
        out
    }

    fn pick_session(
        sessions: &[GlobalSystemMediaTransportControlsSession],
        preferred_id: Option<&str>,
    ) -> Result<GlobalSystemMediaTransportControlsSession, String> {
        if let Some(id) = preferred_id.map(str::trim).filter(|id| !id.is_empty()) {
            if let Some(found) = sessions.iter().find(|session| session_source(session) == id) {
                return Ok(found.clone());
            }
        }
        sessions
            .first()
            .cloned()
            .ok_or_else(|| "当前没有活跃的媒体会话".to_string())
    }

    fn read_summary(
        session: &GlobalSystemMediaTransportControlsSession,
    ) -> Option<MediaSessionSummary> {
        let source = session_source(session);
        if source.is_empty() {
            return None;
        }
        let (title, artist) = match session
            .TryGetMediaPropertiesAsync()
            .and_then(|operation| operation.join())
        {
            Ok(props) => (
                props.Title().map(|value| value.to_string()).unwrap_or_default(),
                props.Artist().map(|value| value.to_string()).unwrap_or_default(),
            ),
            Err(_) => (String::new(), String::new()),
        };
        Some(MediaSessionSummary {
            id: source.clone(),
            source,
            title,
            artist,
            status: session_status(session),
        })
    }

    fn read_summaries(
        sessions: &[GlobalSystemMediaTransportControlsSession],
    ) -> Vec<MediaSessionSummary> {
        sessions.iter().take(8).filter_map(read_summary).collect()
    }

    fn read_state(
        session: &GlobalSystemMediaTransportControlsSession,
        summaries: Vec<MediaSessionSummary>,
    ) -> MediaState {
        let source = session_source(session);
        let (title, artist, album, art_url) = match session
            .TryGetMediaPropertiesAsync()
            .and_then(|operation| operation.join())
        {
            Ok(props) => {
                let title = props.Title().map(|value| value.to_string()).unwrap_or_default();
                let artist = props.Artist().map(|value| value.to_string()).unwrap_or_default();
                let album = props
                    .AlbumTitle()
                    .map(|value| value.to_string())
                    .unwrap_or_default();
                let art = art::art_url_for_props(&source, &title, &artist, &album, &props);
                (title, artist, album, art)
            }
            Err(_) => (String::new(), String::new(), String::new(), None),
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
            session_id: source.clone(),
            title,
            artist,
            album,
            art_url,
            source,
            status: status.to_string(),
            can_play,
            can_pause,
            can_next,
            can_prev,
            can_seek,
            position_ms: position_ms.max(0),
            duration_ms: duration_ms.max(0),
            sessions: summaries,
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

    pub fn get_state(preferred_id: Option<&str>) -> MediaState {
        ensure_com();
        let manager = match open_manager() {
            Ok(manager) => manager,
            Err(message) => return MediaState::unavailable(Some(message.as_str())),
        };
        let sessions = collect_sessions(&manager);
        match pick_session(&sessions, preferred_id) {
            Ok(session) => read_state(&session, read_summaries(&sessions)),
            Err(message) => MediaState::unavailable(Some(message.as_str())),
        }
    }

    pub fn run_action(
        action: &str,
        position_ms: Option<i64>,
        preferred_id: Option<&str>,
    ) -> Result<MediaState, String> {
        ensure_com();
        let manager = open_manager()?;
        let sessions = collect_sessions(&manager);
        let session = pick_session(&sessions, preferred_id)?;
        perform_action(&session, action, position_ms)?;
        // 给媒体应用一点时间提交新状态，再回读避免返回旧值。
        sleep(Duration::from_millis(60));
        Ok(read_state(&session, read_summaries(&sessions)))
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
        let clamped = clamp_seek_ticks(500, start, end, start, end);
        assert_eq!(clamped, start + 5_000_000);
        assert_eq!(clamp_seek_ticks(-10, start, end, start, end), start);
        assert_eq!(clamp_seek_ticks(5_000, start, end, start, end), end);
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
        assert!(state.session_id.is_empty());
        assert!(state.art_url.is_none());
        assert!(state.sessions.is_empty());
    }

    #[test]
    fn detects_common_cover_image_mime_types() {
        assert_eq!(
            image_mime_for_bytes(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
            "image/png"
        );
        assert_eq!(image_mime_for_bytes(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(image_mime_for_bytes(b"GIF89a"), "image/gif");
        assert_eq!(image_mime_for_bytes(b"RIFFxxxxWEBP"), "image/webp");
        assert_eq!(image_mime_for_bytes(b"unknown"), "image/png");
    }
}