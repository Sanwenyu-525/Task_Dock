//! 桌面壳层 v3：Windows 系统通知镜像（`UserNotificationListener`）。
//!
//! - 只读取/清除系统通知，不替换原生 toast、不改系统通知设置；
//! - 与 Task Dock 自有通知（SQLite `notification_history`）合并到通知中心；
//! - 未打包 / 未授权时如实返回状态，不伪造系统通知。

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::db::Db;
use crate::error::AppResult;

use super::agenda::{self, ShellNotificationItem};
use super::identity::PermissionState;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SystemNotification {
    pub id: u32,
    pub app_name: String,
    pub title: String,
    pub body: String,
    /// ISO 8601 UTC 时间（前端按本地时区格式化）。
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NotificationCenter {
    pub permission: PermissionState,
    pub system: Vec<SystemNotification>,
    pub taskdock: Vec<ShellNotificationItem>,
    pub unread: usize,
}

static ACCESS_CACHE: Mutex<Option<(Instant, PermissionState)>> = Mutex::new(None);
const ACCESS_TTL: Duration = Duration::from_secs(30);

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

fn decode_entities(input: &str) -> String {
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

fn strip_tags(input: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.trim().to_string()
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    let mut out: String = trimmed.chars().take(max_chars).collect();
    if trimmed.chars().count() > max_chars {
        out.push('…');
    }
    out
}

/// 纯函数：从通知 XML 中提取 `<text>` 内容 → (标题, 正文)。
/// 解析失败时退化为 `来自 {app_name} 的通知`，不阻塞列表与清除。
pub fn parse_notification_xml(xml: &str, app_name: &str) -> (String, String) {
    let mut texts: Vec<String> = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<text") {
        let after_open = &rest[start + 5..];
        let Some(open_end) = after_open.find('>') else {
            break;
        };
        // 跳过自闭合/非 text 标签（如 <textStyle>），要求标签名后紧跟空白或 '>'。
        let first_char = after_open.chars().next().unwrap_or(' ');
        if !(first_char == '>' || first_char.is_whitespace()) {
            rest = &after_open[open_end + 1..];
            continue;
        }
        let body_start = &after_open[open_end + 1..];
        let Some(close) = body_start.find("</text>") else {
            break;
        };
        let raw = &body_start[..close];
        let cleaned = decode_entities(&strip_tags(raw));
        if !cleaned.is_empty() {
            texts.push(cleaned);
        }
        rest = &body_start[close + 7..];
    }
    if texts.is_empty() {
        return (format!("来自 {app_name} 的通知"), String::new());
    }
    let title = truncate_chars(&texts[0], 200);
    let body = truncate_chars(&texts[1..].join(" "), 300);
    (title, body)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use chrono::{DateTime, SecondsFormat};
    use windows::UI::Notifications::{
        KnownNotificationBindings, NotificationKinds, UserNotification,
    };
    use windows::UI::Notifications::Management::{
        UserNotificationListener, UserNotificationListenerAccessStatus,
    };

    const EPOCH_DIFF_SECS: i64 = 11_644_473_600;
    const TICKS_PER_SEC: i64 = 10_000_000;

    fn map_status(status: UserNotificationListenerAccessStatus) -> PermissionState {
        if status == UserNotificationListenerAccessStatus::Allowed {
            PermissionState::Allowed
        } else if status == UserNotificationListenerAccessStatus::Denied {
            PermissionState::Denied
        } else {
            PermissionState::Unspecified
        }
    }

    fn listener() -> Result<UserNotificationListener, String> {
        UserNotificationListener::Current().map_err(|error| format!("无法连接系统通知监听服务：{error}"))
    }

    pub fn access_status() -> PermissionState {
        if let Some(state) = cached_access() {
            return state;
        }
        let Ok(listener) = listener() else {
            return PermissionState::Unavailable;
        };
        let state = listener
            .GetAccessStatus()
            .map(map_status)
            .unwrap_or(PermissionState::Unavailable);
        if state != PermissionState::Unspecified {
            cache_access(state);
        }
        state
    }

    pub fn request_access() -> PermissionState {
        clear_access_cache();
        let Ok(listener) = listener() else {
            return PermissionState::Unavailable;
        };
        if let Ok(UserNotificationListenerAccessStatus::Allowed) = listener.GetAccessStatus() {
            cache_access(PermissionState::Allowed);
            return PermissionState::Allowed;
        }
        let state = listener
            .RequestAccessAsync()
            .and_then(|operation| operation.join())
            .map(map_status)
            .unwrap_or(PermissionState::Unavailable);
        cache_access(state);
        state
    }

    fn app_display_name(notification: &UserNotification) -> String {
        notification
            .AppInfo()
            .ok()
            .and_then(|info| info.DisplayInfo().ok())
            .and_then(|display| display.DisplayName().ok())
            .map(|name| name.to_string().trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "系统通知".into())
    }

    fn format_created(ticks: i64) -> String {
        let secs = ticks / TICKS_PER_SEC - EPOCH_DIFF_SECS;
        DateTime::from_timestamp(secs, 0)
            .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Secs, true))
            .unwrap_or_default()
    }

    fn visual_texts(notification: &UserNotification) -> Vec<String> {
        let Ok(binding_name) = KnownNotificationBindings::ToastGeneric() else {
            return Vec::new();
        };
        let Ok(binding) = notification
            .Notification()
            .and_then(|content| content.Visual())
            .and_then(|visual| visual.GetBinding(&binding_name))
        else {
            return Vec::new();
        };
        let Ok(elements) = binding.GetTextElements() else {
            return Vec::new();
        };
        (&elements)
            .into_iter()
            .filter_map(|element| element.Text().ok())
            .map(|text| text.to_string().trim().to_string())
            .filter(|text| !text.is_empty())
            .collect()
    }

    fn map_one(notification: &UserNotification) -> Option<SystemNotification> {
        let id = notification.Id().ok()?;
        let app_name = app_display_name(notification);
        let created_at = notification
            .CreationTime()
            .map(|time| format_created(time.UniversalTime))
            .unwrap_or_default();
        let texts = visual_texts(notification);
        let (title, body) = if texts.is_empty() {
            parse_notification_xml("", &app_name)
        } else {
            (
                truncate_chars(&texts[0], 200),
                truncate_chars(&texts[1..].join(" "), 300),
            )
        };
        Some(SystemNotification {
            id,
            app_name,
            title,
            body,
            created_at,
        })
    }

    pub fn list_system() -> Result<Vec<SystemNotification>, String> {
        match access_status() {
            PermissionState::Allowed => {}
            PermissionState::Denied => return Err("系统已拒绝通知访问权限，请在 Windows 通知设置中允许".into()),
            PermissionState::Unspecified => return Err("尚未授予通知访问权限".into()),
            PermissionState::Unavailable => return Err("当前运行方式无法读取系统通知（需要 MSIX/稀疏包身份）".into()),
        }
        let listener = listener()?;
        let list = listener
            .GetNotificationsAsync(NotificationKinds::Toast)
            .map_err(|error| format!("读取系统通知失败：{error}"))?
            .join()
            .map_err(|error| format!("获取系统通知列表失败：{error}"))?;
        let mut items: Vec<SystemNotification> = (&list).into_iter().filter_map(|item| map_one(&item)).collect();
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        items.truncate(20);
        Ok(items)
    }

    pub fn remove_one(id: u32) -> Result<bool, String> {
        if access_status() != PermissionState::Allowed {
            return Err("尚未获得系统通知访问权限".into());
        }
        listener()?
            .RemoveNotification(id)
            .map_err(|error| format!("清除系统通知失败：{error}"))?;
        Ok(true)
    }

    pub fn clear_all() -> Result<bool, String> {
        if access_status() != PermissionState::Allowed {
            return Err("尚未获得系统通知访问权限".into());
        }
        listener()?
            .ClearNotifications()
            .map_err(|error| format!("清除系统通知失败：{error}"))?;
        Ok(true)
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

    pub fn list_system() -> Result<Vec<SystemNotification>, String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn remove_one(_id: u32) -> Result<bool, String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn clear_all() -> Result<bool, String> {
        Err("桌面壳层仅支持 Windows".into())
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

pub fn list_system() -> Result<Vec<SystemNotification>, String> {
    super::winrt::ensure_com();
    imp::list_system()
}

pub fn remove_system_notification(id: u32) -> Result<bool, String> {
    super::winrt::ensure_com();
    imp::remove_one(id)
}

pub fn clear_system_notifications() -> Result<bool, String> {
    super::winrt::ensure_com();
    imp::clear_all()
}

/// 通知中心聚合：系统镜像通知 + Task Dock 未读通知（数据库不可用时不阻塞系统通知）。
pub fn notification_center(db: &Db) -> NotificationCenter {
    let permission = access_status();
    let system = if permission == PermissionState::Allowed {
        list_system().unwrap_or_default()
    } else {
        Vec::new()
    };
    let taskdock = agenda::shell_agenda(db, None)
        .map(|agenda| agenda.notifications)
        .unwrap_or_default();
    let unread = system.len() + taskdock.len();
    NotificationCenter {
        permission,
        system,
        taskdock,
        unread,
    }
}

/// 兼容旧 `desktop_shell_clear_notifications` 语义，同时尽量清除系统通知；返回清除条数。
pub fn clear_everything(db: &Db) -> AppResult<usize> {
    let mut cleared = agenda::clear_notifications(db)?;
    if access_status() == PermissionState::Allowed {
        if let Ok(system) = list_system() {
            if !system.is_empty() && clear_system_notifications().unwrap_or(false) {
                cleared += system.len();
            }
        }
    }
    Ok(cleared)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_title_and_body_from_toast_xml() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>下载完成</text><text>文件已保存 &amp; 可用</text></binding></visual></toast>"#;
        let (title, body) = parse_notification_xml(xml, "浏览器");
        assert_eq!(title, "下载完成");
        assert_eq!(body, "文件已保存 & 可用");
    }

    #[test]
    fn falls_back_when_xml_has_no_text() {
        let (title, body) = parse_notification_xml("<toast></toast>", "系统");
        assert_eq!(title, "来自 系统 的通知");
        assert!(body.is_empty());
    }
}