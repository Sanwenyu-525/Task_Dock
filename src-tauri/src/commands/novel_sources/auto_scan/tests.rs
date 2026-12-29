use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::schedule::{RootState, CONFLICT_RETRY_DELAY, DEBOUNCE_WINDOW, MAX_COALESCE_WINDOW};
use super::*;
use crate::commands::novel_sources::{files, root, NovelSourceRootDraft};
use crate::commands::project_workspace::workspace_project_save_impl;

static TEST_LOCK: Mutex<()> = Mutex::new(());

fn test_guard() -> MutexGuard<'static, ()> {
    TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("taskdock-auto-scan-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }

    fn write(&self, relative: &str, text: &str) {
        let path = self.0.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, text).unwrap();
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn novel_project(db: &Db) -> String {
    workspace_project_save_impl(
        db,
        None,
        "自动扫描测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn add_root(db: &Db, project_id: &str, path: &Path) -> String {
    root::save_root_impl(
        db,
        project_id,
        NovelSourceRootDraft {
            root_id: None,
            folder_path: path.to_string_lossy().to_string(),
            role: None,
            enabled: Some(true),
            recursive: Some(true),
            max_depth: None,
            include_hidden: None,
            include_extensions: None,
            exclude_patterns: None,
        },
    )
    .unwrap()
    .id
}

fn wait_for_scans(
    db: &Arc<Db>,
    project_id: &str,
    min_count: usize,
    timeout: Duration,
) -> Vec<super::super::NovelSourceScanRun> {
    let started = Instant::now();
    loop {
        let scans = db
            .with_read(|conn| scan_lifecycle::list_scans_in_conn(conn, project_id, Some(50)))
            .unwrap()
            .items;
        let settled = scans
            .iter()
            .filter(|scan| !matches!(scan.status.as_str(), "queued" | "running"))
            .count();
        if scans.len() >= min_count && settled >= scans.len() {
            return scans;
        }
        assert!(
            started.elapsed() < timeout,
            "等待扫描超时：scans={} settled={} min={}",
            scans.len(),
            settled,
            min_count
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn activation_registers_bound_root_and_runs_initial_scan() {
    let _guard = test_guard();
    let db = Arc::new(Db::open_in_memory().unwrap());
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("chapter.txt", "第一章 雪夜\n\n寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n第二章 来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”");
    let path = dir.path().to_string_lossy().to_string();

    let state = activate(&db, None, &project_id, Some(&path)).unwrap();
    assert!(state.active);
    assert_eq!(state.root_count, 1);
    let roots = root::list_roots_impl(&db, &project_id).unwrap();
    assert_eq!(roots.total, 1);
    assert_eq!(
        fs::canonicalize(&roots.items[0].folder_path).unwrap(),
        fs::canonicalize(dir.path()).unwrap()
    );

    let scans = wait_for_scans(&db, &project_id, 1, Duration::from_secs(5));
    assert_eq!(scans[0].mode, "incremental");
    assert_eq!(scans[0].status, "succeeded");
    let files = files::list_files_impl(&db, &project_id, None, None, None, None, None).unwrap();
    assert_eq!(files.total, 1);
    assert_eq!(files.items[0].material_kind, "chapter");

    assert!(deactivate(Some(&db), &project_id));
    assert!(!deactivate(Some(&db), &project_id));
}

#[cfg(windows)]
#[test]
fn watcher_triggers_debounced_incremental_scan_for_new_text_file() {
    let _guard = test_guard();
    let db = Arc::new(Db::open_in_memory().unwrap());
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    dir.write("chapter.txt", "第一章\n旧正文");
    let root_id = add_root(&db, &project_id, dir.path());

    let state = activate(&db, None, &project_id, None).unwrap();
    assert!(state.active);
    let scans = wait_for_scans(&db, &project_id, 1, Duration::from_secs(5));
    assert_eq!(scans[0].status, "succeeded");
    assert_eq!(scans[0].root_id, root_id);

    dir.write("second.txt", "第二章 来客\n\n苏晚抬头。\n");
    let scans = wait_for_scans(&db, &project_id, 2, Duration::from_secs(8));
    let latest = &scans[0];
    assert_eq!(latest.status, "succeeded");
    assert!(latest.files_new >= 1);
    let files = files::list_files_impl(&db, &project_id, None, None, None, None, None).unwrap();
    assert!(files
        .items
        .iter()
        .any(|file| file.file_name == "second.txt"));
    assert!(deactivate(Some(&db), &project_id));
}

#[test]
fn workspace_root_ensure_is_idempotent_and_keeps_existing_config() {
    let _guard = test_guard();
    let db = Db::open_in_memory().unwrap();
    let project_id = novel_project(&db);
    let dir = TempDir::new();
    let path = dir.path().to_string_lossy().to_string();

    let first = root::ensure_root_for_path_impl(&db, &project_id, &path).unwrap();
    root::save_root_impl(
        &db,
        &project_id,
        NovelSourceRootDraft {
            root_id: Some(first.id.clone()),
            folder_path: path.clone(),
            role: Some("reference".into()),
            enabled: Some(true),
            recursive: None,
            max_depth: None,
            include_hidden: None,
            include_extensions: None,
            exclude_patterns: Some(vec!["*.bak".into()]),
        },
    )
    .unwrap();
    let second = root::ensure_root_for_path_impl(&db, &project_id, &path).unwrap();
    assert_eq!(second.id, first.id);
    assert_eq!(second.role, "reference");
    assert_eq!(second.exclude_patterns, vec!["*.bak".to_string()]);
}

#[test]
fn debounce_coalesces_events_and_caps_continuous_changes() {
    let start = Instant::now();
    let mut state = RootState::initial(start);
    assert_eq!(state.due_at(), Some(start));

    state.reset_after_scan();
    assert_eq!(state.due_at(), None);

    state.mark_event(start);
    assert_eq!(state.due_at(), Some(start + DEBOUNCE_WINDOW));
    state.mark_event(start + Duration::from_millis(1000));
    assert_eq!(
        state.due_at(),
        Some(start + Duration::from_millis(1000) + DEBOUNCE_WINDOW)
    );

    // 连续事件不断把静默期向后推，但 5 秒合并上限不能让扫描无限延后。
    state.mark_event(start + Duration::from_millis(4800));
    assert_eq!(state.due_at(), Some(start + MAX_COALESCE_WINDOW));

    state.defer_conflict(start + Duration::from_secs(10));
    assert_eq!(
        state.due_at(),
        Some(start + Duration::from_secs(10) + CONFLICT_RETRY_DELAY)
    );
}
