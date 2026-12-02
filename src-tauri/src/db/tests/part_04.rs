//! db 测试分片 04/07。

use std::collections::HashMap;

use super::*;

fn repair_concurrency_case(resume: bool) {
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let db = Arc::new(Db::open_in_memory().unwrap());
    grant_full_consent(&db);
    raw_setting(&db, "clipboard_max_items", "oops");
    let before = Settings::load_clipboard(&db);
    assert!(before.error.is_some());
    assert!(!before.capture_allowed());

    let history_before: i64 = db
        .with_conn(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();

    let tx_open = Arc::new(AtomicBool::new(false));
    let monitor_attempted = Arc::new(AtomicBool::new(false));
    let monitor_done = Arc::new(AtomicBool::new(false));
    let theme_started = Arc::new(AtomicBool::new(false));
    let theme_done = Arc::new(AtomicBool::new(false));
    let observed = Arc::new(Mutex::new(None));

    let repair_db = Arc::clone(&db);
    let tx_open_hook = Arc::clone(&tx_open);
    let monitor_attempted_hook = Arc::clone(&monitor_attempted);
    let monitor_done_hook = Arc::clone(&monitor_done);
    let theme_started_hook = Arc::clone(&theme_started);
    let theme_done_hook = Arc::clone(&theme_done);
    let repair = std::thread::spawn(move || {
        set_repair_hook(Some(Arc::new(move |phase| {
            if phase == RepairPhase::AfterWrites {
                tx_open_hook.store(true, Ordering::SeqCst);
                let deadline = Instant::now() + Duration::from_secs(5);
                while !(monitor_attempted_hook.load(Ordering::SeqCst)
                    && theme_started_hook.load(Ordering::SeqCst))
                {
                    assert!(
                        Instant::now() < deadline,
                        "并发线程未能在超时前发起读取/写入"
                    );
                    std::thread::sleep(Duration::from_millis(5));
                }
                std::thread::sleep(Duration::from_millis(250));
                assert!(
                    !monitor_done_hook.load(Ordering::SeqCst),
                    "事务未提交时监听线程不得读到任何配置"
                );
                assert!(
                    !theme_done_hook.load(Ordering::SeqCst),
                    "事务未提交时其他设置写入不得穿透"
                );
            }
            Ok(())
        })));
        let result = Settings::repair_clipboard(&repair_db, resume);
        set_repair_hook(None);
        result
    });

    assert!(
        wait_flag(&tx_open, Duration::from_secs(5)),
        "修复事务未进入写入阶段"
    );

    let monitor_db = Arc::clone(&db);
    let m_attempt = Arc::clone(&monitor_attempted);
    let m_done = Arc::clone(&monitor_done);
    let seen = Arc::clone(&observed);
    let monitor = std::thread::spawn(move || {
        m_attempt.store(true, Ordering::SeqCst);
        let config = Settings::load_clipboard(&monitor_db);
        *seen.lock().unwrap() = Some(config);
        m_done.store(true, Ordering::SeqCst);
    });
    let theme_db = Arc::clone(&db);
    let t_started = Arc::clone(&theme_started);
    let t_done = Arc::clone(&theme_done);
    let theme = std::thread::spawn(move || {
        t_started.store(true, Ordering::SeqCst);
        theme_db
            .set_setting("theme", serde_json::json!("dark"))
            .unwrap();
        t_done.store(true, Ordering::SeqCst);
    });

    let repaired = repair.join().unwrap().unwrap();
    monitor.join().unwrap();
    theme.join().unwrap();

    assert!(repaired.error.is_none());
    assert_eq!(repaired.capture_allowed(), resume);
    let seen = observed
        .lock()
        .unwrap()
        .take()
        .expect("监听线程必须读到提交后的配置");
    assert!(
        seen.error.is_none(),
        "监听线程不得观察到半修复状态（resume={}）",
        resume
    );
    assert_eq!(
        seen.capture_allowed(),
        resume,
        "监听线程只能看到修复前 fail-closed 或完整提交后的状态"
    );
    assert_eq!(
        Settings::load(&db).unwrap().theme,
        "dark",
        "修复不得覆盖并发写入的其他设置"
    );
    let history_after: i64 = db
        .with_conn(|c| {
            Ok(
                c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(history_before, history_after, "修复过程不得新增剪贴板历史");
}

#[test]
fn clipboard_repair_blocks_monitor_until_commit_without_resume() {
    repair_concurrency_case(false);
}

#[test]
fn clipboard_repair_blocks_monitor_until_commit_with_resume() {
    repair_concurrency_case(true);
}

/// 事务中途失败：备份与已修复键一起回滚，不留下半修复状态。
#[test]
fn clipboard_repair_fault_after_writes_rolls_back() {
    use std::sync::Arc;

    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_max_items", "oops");
    let before = sorted_raw(&db);
    set_repair_hook(Some(Arc::new(|phase| {
        if phase == RepairPhase::AfterWrites {
            return Err(AppError::Validation("injected failure".into()));
        }
        Ok(())
    })));
    let result = Settings::repair_clipboard(&db, false);
    set_repair_hook(None);

    assert!(result.is_err(), "注入失败必须向外报告");
    assert_eq!(
        before,
        sorted_raw(&db),
        "失败后所有写入（含备份）都必须回滚"
    );
    assert!(db
        .get_setting("clipboard_config_corrupt_backup")
        .unwrap()
        .is_none());
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_some());
    assert!(!config.capture_allowed());
}

/// 真实数据库写入失败（触发器 ABORT）：已写入的部分与备份一并回滚。
#[test]
fn clipboard_repair_database_write_failure_rolls_back_backup() {
    let db = Db::open_in_memory().unwrap();
    raw_setting(&db, "clipboard_max_items", "oops");
    raw_setting(&db, "clipboard_auto_group", "\"yes\"");
    let before = sorted_raw(&db);
    db.with_conn(|c| {
        c.execute_batch(
            "CREATE TRIGGER fail_clipboard_repair
                 BEFORE UPDATE ON application_settings
                 WHEN NEW.key = 'clipboard_auto_group'
                 BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;",
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let result = Settings::repair_clipboard(&db, true);
    assert!(result.is_err(), "数据库写入失败必须向外报告");
    assert_eq!(before, sorted_raw(&db), "回滚后原始值必须完全一致");
    assert!(db
        .get_setting("clipboard_config_corrupt_backup")
        .unwrap()
        .is_none());
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_some());
    assert!(!config.capture_allowed());
}

/// 进程在提交前异常终止：未提交的修复（含备份）必须由 WAL 回滚。
///
/// 父进程准备真实文件库并拉起当前测试二进制；子进程在 BeforeCommit
/// 直接 exit(9)，模拟崩溃/断电，然后父进程重开数据库核对。
#[test]
fn clipboard_repair_process_death_rolls_back_on_reopen() {
    use std::process::{Command, Stdio};

    const ENV_DIR: &str = "TASKDOCK_REPAIR_CRASH_DIR";
    if let Some(dir) = std::env::var_os(ENV_DIR) {
        let dir = std::path::PathBuf::from(dir);
        let db = Db::open(&dir.join("t.db")).unwrap();
        raw_setting(&db, "clipboard_max_items", "oops");
        set_repair_hook(Some(std::sync::Arc::new(|phase| {
            if phase == RepairPhase::BeforeCommit {
                std::process::exit(9);
            }
            Ok(())
        })));
        let _ = Settings::repair_clipboard(&db, false);
        std::process::exit(0);
    }

    let dir = temp_dir("crash-clip");
    let path = dir.join("t.db");
    {
        let db = Db::open(&path).unwrap();
        raw_setting(&db, "clipboard_enabled", "true");
        raw_setting(&db, "clipboard_paused", "false");
        raw_setting(&db, "clipboard_max_items", "oops");
    }
    let before: HashMap<_, _> = {
        let db = Db::open(&path).unwrap();
        db.all_settings_raw().unwrap().into_iter().collect()
    };

    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "db::tests::clipboard_repair_process_death_rolls_back_on_reopen",
            "--nocapture",
        ])
        .env(ENV_DIR, &dir)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(9), "子进程必须在提交前异常退出");

    let db = Db::open(&path).unwrap();
    let after: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
    assert_eq!(after, before, "进程终止后未提交的修复必须完整回滚");
    let config = Settings::load_clipboard(&db);
    assert!(config.error.is_some());
    assert!(!config.capture_allowed());
    assert!(db
        .get_setting("clipboard_config_corrupt_backup")
        .unwrap()
        .is_none());
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
