//! 通知横幅与未读红点的运行态：系统通知只读计数，Task Dock 未读通知维护后端权威横幅队列。
//!
//! 生命周期绑定桌面壳层：启用时启动，关闭壳层 / 退出应用前停止；原生任务栏预览期间
//! 抑制横幅但继续记录已见，退出预览后不补弹。队列增删通过 `desktop-shell://notification-banner`
//! 推送完整快照，前端横幅窗口只负责按序展示与交互。

use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::db::Db;
use crate::error::AppResult;

use super::agenda::ShellNotificationItem;
use super::identity::PermissionState;
use super::notification_tracker::{NotificationBannerItem, NotificationTracker};
use super::notifications;
use super::windows;

const POLL_INTERVAL: Duration = Duration::from_millis(1500);
const TASKDOCK_UNREAD_LIMIT: i64 = 20;

struct SharedState {
    tracker: NotificationTracker,
    system_unread: usize,
    focus_target: Option<String>,
    last_unread: Option<u32>,
}

impl Default for SharedState {
    fn default() -> Self {
        Self {
            tracker: NotificationTracker::new(),
            system_unread: 0,
            focus_target: None,
            last_unread: None,
        }
    }
}

struct MonitorRuntime {
    stop: Sender<()>,
    handle: JoinHandle<()>,
}

static SHARED: Mutex<Option<SharedState>> = Mutex::new(None);
static RUNTIME: Mutex<Option<MonitorRuntime>> = Mutex::new(None);

fn with_shared<T>(f: impl FnOnce(&mut SharedState) -> T) -> T {
    let mut guard = SHARED.lock().unwrap_or_else(|error| error.into_inner());
    let state = guard.get_or_insert_with(SharedState::default);
    f(state)
}

fn emit_banner_queue(app: &AppHandle, items: &[NotificationBannerItem]) {
    let _ = app.emit(
        "desktop-shell://notification-banner",
        json!({ "items": items }),
    );
}

fn sync_banner_window(app: &AppHandle, visible: bool) {
    let Some(window) = app.get_webview_window(windows::BANNER_LABEL) else {
        return;
    };
    if visible {
        windows::apply_banner_frame(app);
        let _ = window.show();
    } else {
        let _ = window.hide();
    }
}

fn db_unread_count(db: &Db) -> usize {
    db.with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM notification_history WHERE is_read = 0",
            [],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    })
    .unwrap_or(0)
}

fn load_taskdock_unread(db: &Db) -> AppResult<Vec<ShellNotificationItem>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, kind, title, body, created_at \
             FROM notification_history \
             WHERE is_read = 0 \
             ORDER BY created_at DESC, id DESC \
             LIMIT ?1",
        )?;
        let rows = stmt.query_map([TASKDOCK_UNREAD_LIMIT], |row| {
            Ok(ShellNotificationItem {
                id: row.get(0)?,
                kind: row.get(1)?,
                title: row.get(2)?,
                body: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 托盘 / 通知中心统一的未读数：数据库未读 + 最近一次成功读取的系统通知数。
pub fn unified_unread(db: &Db) -> u32 {
    let system = with_shared(|state| state.system_unread);
    (db_unread_count(db) + system).min(u32::MAX as usize) as u32
}

pub fn cached_system_unread() -> usize {
    with_shared(|state| state.system_unread)
}

pub fn set_system_unread(count: usize) {
    with_shared(|state| state.system_unread = count);
}

/// 主动广播统一未读数（清除操作 / 监控检测到变化时调用）。
pub fn emit_unread_changed(app: &AppHandle, db: &Db) {
    let unread = unified_unread(db);
    with_shared(|state| state.last_unread = Some(unread));
    let _ = app.emit(
        "desktop-shell://notifications-changed",
        json!({ "unread": unread }),
    );
}

/// Windows 自行展示系统通知；这里只读计数，不生成自绘横幅。
/// 读取失败保留上次成功值；权限不可用则清零。
fn update_system_readback(
    state: &mut SharedState,
    access: PermissionState,
    read_count: Option<usize>,
) -> bool {
    if access != PermissionState::Allowed {
        state.system_unread = 0;
    } else if let Some(count) = read_count {
        state.system_unread = count;
    }
    state.tracker.remove_source_pending("system")
}

fn poll_once(app: &AppHandle, db: &Db) {
    let (enabled, native_preview) = {
        let state = super::lock_state();
        (state.enabled, state.native_preview)
    };
    if !enabled {
        return;
    }

    let access = notifications::access_status();
    let system_list = if access == PermissionState::Allowed {
        notifications::list_system().ok()
    } else {
        None
    };
    let taskdock_rows = load_taskdock_unread(db).ok();
    let db_unread = db_unread_count(db);

    let (changed, items, unread, unread_changed) = with_shared(|state| {
        let mut changed =
            update_system_readback(state, access, system_list.as_ref().map(Vec::len));
        if let Some(rows) = taskdock_rows.as_deref() {
            changed |= if native_preview {
                state.tracker.ignore_taskdock(rows)
            } else {
                state.tracker.observe_taskdock(rows)
            };
        }
        if native_preview {
            changed |= state.tracker.clear();
        }
        let items = state.tracker.pending().to_vec();
        let unread = (db_unread + state.system_unread).min(u32::MAX as usize) as u32;
        let unread_changed = state.last_unread != Some(unread);
        state.last_unread = Some(unread);
        (changed, items, unread, unread_changed)
    });

    if changed {
        emit_banner_queue(app, &items);
        sync_banner_window(app, !items.is_empty());
    }
    if unread_changed {
        let _ = app.emit(
            "desktop-shell://notifications-changed",
            json!({ "unread": unread }),
        );
    }
}

/// 启动监控线程；若已有运行实例先停止。调用方需先创建壳层窗口并置 `enabled=true`。
pub fn start(app: &AppHandle, db: Arc<Db>) {
    stop();
    with_shared(|state| {
        *state = SharedState::default();
    });
    sync_banner_window(app, false);

    let app_for_thread = app.clone();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let spawned = std::thread::Builder::new()
        .name("taskdock-notification-monitor".into())
        .spawn(move || loop {
            poll_once(&app_for_thread, &db);
            match stop_rx.recv_timeout(POLL_INTERVAL) {
                Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
        });
    match spawned {
        Ok(handle) => {
            if let Ok(mut guard) = RUNTIME.lock() {
                *guard = Some(MonitorRuntime {
                    stop: stop_tx,
                    handle,
                });
            }
        }
        Err(error) => {
            tracing::warn!("启动通知监控线程失败：{error}");
        }
    }
}

/// 停止监控线程并等待退出（不持有壳层全局 STATE 锁）。
pub fn stop() {
    let runtime = RUNTIME.lock().ok().and_then(|mut guard| guard.take());
    if let Some(runtime) = runtime {
        let _ = runtime.stop.send(());
        let _ = runtime.handle.join();
    }
}

/// 当前待展示横幅队列快照。
pub fn pending() -> Vec<NotificationBannerItem> {
    with_shared(|state| state.tracker.pending().to_vec())
}

/// 移除一条待展示横幅（忽略 / 关闭 / 自动收起），不删除通知中心条目。
pub fn dismiss(app: &AppHandle, key: &str) -> Vec<NotificationBannerItem> {
    let (changed, items) = with_shared(|state| {
        let changed = state.tracker.remove(key);
        (changed, state.tracker.pending().to_vec())
    });
    if changed {
        emit_banner_queue(app, &items);
        sync_banner_window(app, !items.is_empty());
    }
    items
}

/// 清空全部待展示横幅并隐藏窗口（进入原生预览时调用）。
pub fn clear_pending(app: &AppHandle) {
    let changed = with_shared(|state| state.tracker.clear());
    if changed {
        emit_banner_queue(app, &[]);
        sync_banner_window(app, false);
    }
}

/// 清除指定来源（`system` / `taskdock`）的待展示横幅（清除通知时调用）。
pub fn discard_source(app: &AppHandle, source: &str) {
    let (changed, items) = with_shared(|state| {
        let changed = state.tracker.remove_source_pending(source);
        (changed, state.tracker.pending().to_vec())
    });
    if changed {
        emit_banner_queue(app, &items);
        sync_banner_window(app, !items.is_empty());
    }
}

/// 原生任务栏预览状态变化：进入预览立即清空并隐藏；抑制逻辑由轮询线程继续执行。
pub fn on_native_preview_changed(app: &AppHandle, preview: bool) {
    if preview {
        clear_pending(app);
    }
}

/// 点击横幅「查看」/ 卡片：打开日历通知面板，记录并广播待定位 key。
/// 面板打开失败时保留队列与当前条目，供前端重试。
pub fn activate(app: &AppHandle, key: &str) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("通知标识不能为空".into());
    }
    let exists = with_shared(|state| state.tracker.has_pending(trimmed));
    if !exists {
        return Err("该通知横幅已收起，请刷新后重试".into());
    }
    let previous = with_shared(|state| state.focus_target.replace(trimmed.to_string()));
    if let Err(error) = super::menu::open_panel_from(
        app,
        super::menu::PanelKind::Cal,
        false,
        "notification-banner",
        None,
    ) {
        with_shared(|state| state.focus_target = previous);
        return Err(error);
    }
    let items = with_shared(|state| {
        state.tracker.remove(trimmed);
        state.tracker.pending().to_vec()
    });
    emit_banner_queue(app, &items);
    sync_banner_window(app, !items.is_empty());
    let _ = app.emit(
        "desktop-shell://notification-focus",
        json!({ "key": trimmed }),
    );
    Ok(())
}

/// 通知中心挂载时一次性消费待定位 key（解决事件先到、面板后挂载的竞态）。
pub fn take_focus() -> Option<String> {
    with_shared(|state| state.focus_target.take())
}

/// 单条系统通知被清除时移除对应待展示横幅。
pub fn discard_system_notification(app: &AppHandle, id: u32) {
    let key = super::notification_tracker::system_key(id);
    let _ = dismiss(app, &key);
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::notifications::SystemNotification;

    #[test]
    fn windows_notifications_update_only_unread_never_banner() {
        let mut state = SharedState::default();
        for count in [0, 1, 1, 3, 2, 0] {
            assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(count)));
            assert_eq!(state.system_unread, count);
            assert!(state.tracker.pending().is_empty());
        }
        assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(5)));
        assert!(!update_system_readback(&mut state, PermissionState::Allowed, None));
        assert_eq!(state.system_unread, 5);
        for access in [PermissionState::Denied, PermissionState::Unspecified, PermissionState::Unavailable] {
            assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(2)));
            assert!(!update_system_readback(&mut state, access, None));
            assert_eq!(state.system_unread, 0);
            assert!(state.tracker.pending().is_empty());
        }
        assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(4)));
        assert_eq!(state.system_unread, 4);
        assert!(state.tracker.pending().is_empty());
    }

    #[test]
    fn windows_readback_discards_legacy_system_banner_but_keeps_taskdock() {
        let mut state = SharedState::default();
        state.tracker.observe_system(&[]);
        assert!(state.tracker.observe_system(&[SystemNotification {
            id: 7, app_name: "Windows".into(), title: "system".into(),
            body: "body".into(), created_at: "2026-12-27T08:00:00Z".into(),
        }]));
        state.tracker.observe_taskdock(&[]);
        let own = ShellNotificationItem {
            id: "own".into(), kind: "focus".into(), title: "own".into(),
            body: "body".into(), created_at: "2026-12-27T08:01:00Z".into(),
        };
        assert!(state.tracker.observe_taskdock(std::slice::from_ref(&own)));
        assert_eq!(state.tracker.pending().len(), 2);
        assert!(update_system_readback(&mut state, PermissionState::Allowed, None));
        assert_eq!(state.tracker.pending().len(), 1);
        assert_eq!(state.tracker.pending()[0].key, "td-own");
        assert!(!update_system_readback(&mut state, PermissionState::Denied, None));
        assert_eq!(state.tracker.pending()[0].key, "td-own");
        assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(1)));
        assert_eq!(state.tracker.pending()[0].key, "td-own");
        assert!(state.tracker.ignore_taskdock(std::slice::from_ref(&own)));
        assert!(!update_system_readback(&mut state, PermissionState::Allowed, Some(2)));
        assert!(!state.tracker.observe_taskdock(std::slice::from_ref(&own)));
        assert!(state.tracker.pending().is_empty());
    }
}
