//! target_resolver 单元测试子模块（自 tests.rs 原样拆出）。

use super::*;

#[test]
fn save_dedupes_by_app_key() {
    let db = Db::open_in_memory().unwrap();
    let a = save_target(&db, &app_input("C:\\Windows\\notepad.exe", "记事本")).unwrap();
    let b = save_target(&db, &app_input("C:\\Windows\\notepad.exe", "记事本 2")).unwrap();
    assert_eq!(a.id, b.id, "同一 exe 只允许一行");
    let row = get_target(&db, &a.id).unwrap().unwrap();
    assert_eq!(row.display_name, "记事本", "非覆盖模式沿用旧名");
    let c = save_target(
        &db,
        &TargetInput {
            overwrite_name: true,
            ..app_input("C:\\Windows\\notepad.exe", "新名字")
        },
    )
    .unwrap();
    assert_eq!(c.display_name, "新名字", "覆盖模式改名");
}

#[test]
fn rescan_does_not_overwrite_user_config() {
    let db = Db::open_in_memory().unwrap();
    let tmp = std::env::temp_dir();
    let mut first = app_input("C:\\Windows\\notepad.exe", "记事本");
    first.launch_args = "C:\\work\\note.txt".into();
    first.working_dir = tmp.to_string_lossy().into_owned();
    first.window_title_hint = "记事本".into();
    let a = save_target(&db, &first).unwrap();

    // 再次扫描并关联：扫描给出另一套「建议」，未声明显式覆盖
    let mut scanned = app_input("C:\\Windows\\notepad.exe", "Notepad");
    scanned.launch_args = "\"D:\\other.txt\"".into();
    scanned.working_dir = tmp.to_string_lossy().into_owned();
    scanned.window_title_hint = "Notepad".into();
    scanned.icon = "scan-icon".into();
    let b = save_target(&db, &scanned).unwrap();

    assert_eq!(a.id, b.id, "同软件应复用已有目标");
    assert_eq!(b.display_name, "记事本", "非覆盖模式沿用旧名");
    assert_eq!(b.launch_args, first.launch_args, "不得静默覆盖启动参数");
    assert_eq!(b.working_dir, first.working_dir, "不得静默覆盖工作目录");
    assert_eq!(b.window_title_hint, "记事本", "不得静默覆盖标题提示");
    assert_eq!(b.icon, "", "不得静默覆盖图标");

    // 显式覆盖（用户确认）才允许更新配置
    let c = save_target(
        &db,
        &TargetInput {
            overwrite_config: true,
            ..scanned.clone()
        },
    )
    .unwrap();
    assert_eq!(c.launch_args, scanned.launch_args);
    assert_eq!(c.icon, "scan-icon");

    // 只有 explicit update 才是修改配置的唯一入口
    update_target(
        &db,
        &a.id,
        &TargetPatch {
            launch_args: Some("--new-args".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let row = get_target(&db, &a.id).unwrap().unwrap();
    assert_eq!(row.launch_args, "--new-args");
    assert_eq!(row.working_dir, first.working_dir, "未补丁的字段保持不变");
}

#[test]
fn dangerous_targets_rejected() {
    let db = Db::open_in_memory().unwrap();
    // 相对路径
    assert!(save_target(&db, &app_input("notepad.exe", "x")).is_err());
    // 解释器黑名单
    assert!(save_target(&db, &app_input("C:\\Windows\\System32\\cmd.exe", "cmd")).is_err());
    // 非 http 协议
    assert!(save_target(&db, &url_input("ftp://x.com", "x")).is_err());
    assert!(save_target(&db, &url_input("javascript:1", "x")).is_err());
    // 不存在的文件
    assert!(save_target(
        &db,
        &TargetInput {
            target_type: "file".into(),
            display_name: "x".into(),
            path: "C:\\no\\such\\file.txt".into(),
            ..Default::default()
        }
    )
    .is_err());
    // 未知类型
    assert!(save_target(
        &db,
        &TargetInput {
            target_type: "script".into(),
            display_name: "x".into(),
            ..Default::default()
        }
    )
    .is_err());
}

#[test]
fn task_link_crud_and_default_uniqueness() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
             VALUES ('t1', 'T', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
            rusqlite::params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let a = save_target(&db, &url_input("https://github.com", "GitHub")).unwrap();
    let b = save_target(&db, &url_input("https://example.com", "Example")).unwrap();

    let la = link_task(&db, "t1", &a.id, true, "open").unwrap();
    let lb = link_task(&db, "t1", &b.id, true, "default").unwrap();
    let links = task_targets(&db, "t1").unwrap();
    assert_eq!(links.len(), 2);
    let defaults: Vec<_> = links.iter().filter(|l| l.is_default).collect();
    assert_eq!(defaults.len(), 1, "每任务仅一个默认目标");
    assert_eq!(defaults[0].target_id, b.id, "后设默认顶替先设");

    // 重复关联 = 更新而非报错
    link_task(&db, "t1", &a.id, false, "launch").unwrap();
    assert_eq!(task_targets(&db, "t1").unwrap().len(), 2);

    // 顺序调整 + 单独设默认
    update_task_link(&db, &la, Some(5), Some(true), None).unwrap();
    let links = task_targets(&db, "t1").unwrap();
    assert_eq!(links.iter().filter(|l| l.is_default).count(), 1);

    unlink_task(&db, &lb).unwrap();
    assert_eq!(task_targets(&db, "t1").unwrap().len(), 1);
}

#[test]
fn link_to_unknown_target_rejected() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
             VALUES ('t1', 'T', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
            rusqlite::params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let err = link_task(&db, "t1", "no-such-target", false, "default").unwrap_err();
    assert!(err.to_string().contains("不存在"));
}

#[test]
fn missing_exe_marks_unavailable() {
    let db = Db::open_in_memory().unwrap();
    // 直接插入一个 exe 已失效的目标（模拟卸载后残留），task_targets 应标 unavailable
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO navigation_targets (id, display_name, target_type, app_key, exe_path, launch_args, working_dir, app_user_model_id, url, path, agent_source_id, agent_session_id, window_title_hint, icon, category, favorite, hidden, use_count, created_at, updated_at)
             VALUES ('x1', '旧应用', 'application', 'c:\\gone\\app.exe', 'C:\\Gone\\App.exe', '', '', '', '', '', '', '', '', '', '', 0, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
             VALUES ('t1', 'T', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
            rusqlite::params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    link_task(&db, "t1", "x1", false, "default").unwrap();
    let links = task_targets(&db, "t1").unwrap();
    assert_eq!(links[0].running_state, "unavailable");
}

/// 版本化安装升级后，保存的旧目录 exe 已被删除，但新版本进程仍在运行：
/// 此时不能把应用显示成 unavailable（没有绿点），应按实际运行态报 process_only。
#[test]
fn missing_saved_exe_but_running_process_reports_process_only() {
    let db = Db::open_in_memory().unwrap();
    let stem = std::env::current_exe()
        .unwrap()
        .file_stem()
        .unwrap()
        .to_string_lossy()
        .to_ascii_lowercase();
    let gone = format!("C:\\Gone\\{stem}.exe");
    let key = gone.to_ascii_lowercase();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO navigation_targets (id, display_name, target_type, app_key, exe_path, launch_args, working_dir, app_user_model_id, url, path, agent_source_id, agent_session_id, window_title_hint, icon, category, favorite, hidden, use_count, created_at, updated_at)
             VALUES ('x2', '已升级应用', 'application', ?1, ?2, '', '', '', '', '', '', '', '', '', '', 0, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![key, gone],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
             VALUES ('t2', 'T2', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
            rusqlite::params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    link_task(&db, "t2", "x2", false, "default").unwrap();
    let links = task_targets(&db, "t2").unwrap();
    assert_eq!(
        links[0].running_state, "process_only",
        "旧路径失效但同类进程在运行时应如实报告运行态"
    );
    let states = running_states_by_id(&db, &["x2".to_string()]).unwrap();
    assert_eq!(states["x2"], "process_only");
}
