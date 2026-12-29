//! 小说外部资料自动扫描：当前打开项目激活、来源目录变化监听、防抖增量扫描与事件通知。
//!
//! 边界：只刷新文件目录与候选类型；不自动建章、不生成/应用导入计划、不覆盖正文。
//! 自动任务复用既有扫描生命周期、预算、取消登记和单飞约束。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Instant;

use tauri::{AppHandle, Emitter, State};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::types::{NovelSourceAutoScanState, NovelSourceScanChangedEvent};
use super::{gate, root, scan, scan_lifecycle, scan_registry};

mod schedule;
#[cfg(test)]
mod tests;
mod watch;

use schedule::RootState;

const EVENT_SCAN_CHANGED: &str = "novel-source-scan-changed";
pub(crate) const TRIGGER_MANUAL: &str = "manual";
const TRIGGER_AUTO: &str = "auto";

#[derive(Default)]
struct SessionControl {
    cancel: Arc<AtomicBool>,
    current_scan: Mutex<Option<String>>,
}

struct ActiveSession {
    project_id: String,
    app: Option<AppHandle>,
    control: Arc<SessionControl>,
}

static ACTIVE: LazyLock<Mutex<Option<ActiveSession>>> = LazyLock::new(|| Mutex::new(None));

fn active_lock() -> MutexGuard<'static, Option<ActiveSession>> {
    ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn novel_source_auto_scan_activate(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    workspace_root_path: Option<String>,
) -> AppResult<NovelSourceAutoScanState> {
    activate(
        db.inner(),
        Some(app),
        &project_id,
        workspace_root_path.as_deref(),
    )
}

#[tauri::command]
pub fn novel_source_auto_scan_deactivate(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<bool> {
    Ok(deactivate(Some(db.inner()), &project_id))
}

/// 来源根增删改后由命令层调用；只有当前激活项目才重建监听并触发一次增量扫描。
pub(crate) fn roots_changed(db: &Arc<Db>, project_id: &str) {
    let app = {
        let guard = active_lock();
        match guard.as_ref() {
            Some(active) if active.project_id == project_id => active.app.clone(),
            _ => return,
        }
    };
    if let Err(error) = activate(db, app, project_id, None) {
        tracing::warn!(%project_id, %error, "自动扫描重载来源监听失败");
    }
}

pub(crate) fn emit_manual_scan_started(
    app: &AppHandle,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
) {
    emit_scan_event(
        Some(app),
        project_id,
        root_id,
        scan_id,
        TRIGGER_MANUAL,
        "started",
    );
}

pub(crate) fn emit_manual_scan_settled(
    app: &AppHandle,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
) {
    emit_scan_event(
        Some(app),
        project_id,
        root_id,
        scan_id,
        TRIGGER_MANUAL,
        "settled",
    );
}

fn emit_scan_event(
    app: Option<&AppHandle>,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    trigger: &str,
    phase: &str,
) {
    let Some(app) = app else { return };
    let payload = NovelSourceScanChangedEvent {
        project_id: project_id.to_string(),
        root_id: root_id.to_string(),
        scan_id: scan_id.to_string(),
        trigger: trigger.to_string(),
        phase: phase.to_string(),
    };
    let _ = app.emit(EVENT_SCAN_CHANGED, payload);
}

fn inactive_state() -> NovelSourceAutoScanState {
    NovelSourceAutoScanState {
        active: false,
        project_id: None,
        root_count: 0,
    }
}

fn activate(
    db: &Arc<Db>,
    app: Option<AppHandle>,
    project_id: &str,
    workspace_root_path: Option<&str>,
) -> AppResult<NovelSourceAutoScanState> {
    if let Err(error) = db.with_read(|conn| gate::ensure_project_writable(conn, project_id)) {
        if matches!(error, AppError::Forbidden(_)) {
            deactivate(Some(db), project_id);
            return Ok(inactive_state());
        }
        return Err(error);
    }
    if let Some(path) = workspace_root_path
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if Path::new(path).is_dir() {
            if let Err(error) = root::ensure_root_for_path_impl(db, project_id, path) {
                tracing::warn!(%project_id, %error, "自动扫描登记工作空间绑定目录失败");
            }
        }
    }
    let specs = load_watch_specs(db, project_id)?;
    let root_count = specs.len();
    let mut guard = active_lock();
    if let Some(old) = guard.take() {
        stop_session(Some(db), old);
    }
    let control = spawn_session(db.clone(), project_id.to_string(), specs, app.clone())?;
    *guard = Some(ActiveSession {
        project_id: project_id.to_string(),
        app,
        control,
    });
    Ok(NovelSourceAutoScanState {
        active: true,
        project_id: Some(project_id.to_string()),
        root_count,
    })
}

fn deactivate(db: Option<&Arc<Db>>, project_id: &str) -> bool {
    let session = {
        let mut guard = active_lock();
        match guard.as_ref() {
            Some(active) if active.project_id == project_id => guard.take(),
            _ => None,
        }
    };
    let Some(session) = session else {
        return false;
    };
    stop_session(db, session);
    true
}

fn stop_session(db: Option<&Arc<Db>>, session: ActiveSession) {
    session.control.cancel.store(true, Ordering::SeqCst);
    let scan_id = session
        .control
        .current_scan
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Some(scan_id) = scan_id {
        scan_registry::cancel(&scan_id);
        if let Some(db) = db {
            let _ = db.with_transaction(|conn| {
                scan_lifecycle::cancel_scan_in_conn(conn, &session.project_id, &scan_id).map(|_| ())
            });
        }
    }
}

fn load_watch_specs(db: &Db, project_id: &str) -> AppResult<Vec<watch::WatchSpec>> {
    let list = root::list_roots_impl(db, project_id)?;
    Ok(list
        .items
        .into_iter()
        .filter(|item| item.enabled)
        .filter_map(|item| {
            let folder_path = PathBuf::from(&item.folder_path);
            if !folder_path.is_dir() {
                return None;
            }
            Some(watch::WatchSpec {
                root_id: item.id,
                folder_path,
                recursive: item.recursive,
                max_depth: item.max_depth,
                include_extensions: item.include_extensions,
                include_hidden: item.include_hidden,
                exclude_patterns: item.exclude_patterns,
            })
        })
        .collect())
}

fn spawn_session(
    db: Arc<Db>,
    project_id: String,
    roots: Vec<watch::WatchSpec>,
    app: Option<AppHandle>,
) -> AppResult<Arc<SessionControl>> {
    let control = Arc::new(SessionControl::default());
    let (tx, rx) = mpsc::channel::<String>();
    let thread_control = Arc::clone(&control);
    let spawned = std::thread::Builder::new()
        .name("novel-auto-scan".into())
        .spawn(move || schedule::run_loop(db, project_id, roots, tx, rx, thread_control, app));
    match spawned {
        Ok(_) => Ok(control),
        Err(error) => Err(AppError::Validation(format!("自动扫描启动失败：{error}"))),
    }
}

fn process_root(
    db: &Arc<Db>,
    project_id: &str,
    root_id: &str,
    state: &mut RootState,
    control: &SessionControl,
    app: Option<&AppHandle>,
) -> bool {
    state.reset_after_scan();
    if control.cancel.load(Ordering::SeqCst) {
        return false;
    }
    let scan_id = uuid::Uuid::new_v4().to_string();
    let queued = db.with_transaction(|conn| {
        scan_lifecycle::queue_scan_in_conn(conn, project_id, root_id, Some("incremental"), &scan_id)
    });
    match queued {
        Ok(_) => run_queued_auto_scan(db, project_id, root_id, &scan_id, control, app),
        Err(AppError::Conflict(_)) => {
            state.defer_conflict(Instant::now());
            true
        }
        Err(AppError::Forbidden(_)) => {
            control.cancel.store(true, Ordering::SeqCst);
            false
        }
        Err(error) => {
            tracing::warn!(%project_id, %root_id, %error, "自动扫描未能启动");
            true
        }
    }
}

fn run_queued_auto_scan(
    db: &Arc<Db>,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    control: &SessionControl,
    app: Option<&AppHandle>,
) -> bool {
    *control
        .current_scan
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(scan_id.to_string());
    if control.cancel.load(Ordering::SeqCst) {
        cancel_queued_scan(db, project_id, scan_id);
        clear_current_scan(control, scan_id);
        emit_scan_event(app, project_id, root_id, scan_id, TRIGGER_AUTO, "settled");
        return false;
    }
    emit_scan_event(app, project_id, root_id, scan_id, TRIGGER_AUTO, "started");
    let cancel = scan_registry::register(scan_id);
    if control.cancel.load(Ordering::SeqCst) {
        scan_registry::cancel(scan_id);
    }
    scan::run_scan_worker(
        Arc::clone(db),
        project_id.to_string(),
        root_id.to_string(),
        scan_id.to_string(),
        cancel,
    );
    clear_current_scan(control, scan_id);
    emit_scan_event(app, project_id, root_id, scan_id, TRIGGER_AUTO, "settled");
    !control.cancel.load(Ordering::SeqCst)
}

fn cancel_queued_scan(db: &Db, project_id: &str, scan_id: &str) {
    let _ = db.with_transaction(|conn| {
        scan_lifecycle::cancel_scan_in_conn(conn, project_id, scan_id).map(|_| ())
    });
}

fn clear_current_scan(control: &SessionControl, scan_id: &str) {
    let mut current = control
        .current_scan
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if current.as_deref() == Some(scan_id) {
        *current = None;
    }
}
