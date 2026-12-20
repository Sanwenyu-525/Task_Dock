//! target_resolver 单元测试子模块（自 tests.rs 原样拆出）。

use super::*;

#[test]
fn agent_session_target_requires_existing_session() {
    let db = Db::open_in_memory().unwrap();
    // 会话不存在 → 拒绝（不能保存指向未知会话的坏目标）
    let err = save_target(&db, &agent_input("codex", "no-such-session", "X")).unwrap_err();
    assert!(
        err.to_string().contains("不存在该 Agent 会话"),
        "实际: {}",
        err
    );
    // 来源不存在 → 拒绝
    seed_session(&db, "codex", "sess-1", "联调会话");
    let err = save_target(&db, &agent_input("ghost", "sess-1", "X")).unwrap_err();
    assert!(err.to_string().contains("未注册的来源"), "实际: {}", err);
    // 非法会话 ID → 拒绝
    let err = save_target(&db, &agent_input("codex", "bad id;rm -rf", "X")).unwrap_err();
    assert!(err.to_string().contains("非法字符"), "实际: {}", err);
}

#[test]
fn agent_session_target_saves_identity_and_dedupes() {
    let db = Db::open_in_memory().unwrap();
    seed_session(&db, "codex", "sess-1", "联调会话");
    // 名称留空 → 用会话标题兜底
    let a = save_target(&db, &agent_input("codex", "sess-1", "")).unwrap();
    assert_eq!(a.display_name, "联调会话");
    assert_eq!(a.agent_source_id, "codex");
    assert_eq!(a.agent_session_id, "sess-1", "会话身份必须落库，否则点不动");
    assert_eq!(a.app_key, "codex:sess-1");
    assert_eq!(a.target_type, "agent_session");
    // 同一会话重复保存 = 更新同一行
    let b = save_target(&db, &agent_input("codex", "sess-1", "自定义名")).unwrap();
    assert_eq!(a.id, b.id, "同一会话只允许一行目标");
    assert_eq!(list_targets(&db, true).unwrap().len(), 1);
}

#[test]
fn linking_agent_session_target_keeps_legacy_table_in_sync() {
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
    seed_session(&db, "codex", "sess-1", "联调会话");
    let t = save_target(&db, &agent_input("codex", "sess-1", "")).unwrap();
    let link_id = link_task(&db, "t1", &t.id, true, "resume_session").unwrap();

    // 旧表必须同步写入（旧版 UI 只读 task_agent_links）
    let legacy: i64 = db
        .with_conn(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM task_agent_links WHERE task_id = 't1' AND source_id = 'codex' AND session_external_id = 'sess-1'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(legacy, 1, "关联 Agent 会话目标必须同步旧表");
    // 自动补写的影子记录必须带 origin='auto'（所有权语义）
    let origin: String = db
        .with_conn(|c| {
            c.query_row("SELECT origin FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(origin, "auto");
    // 重复关联不得产生重复旧记录
    link_task(&db, "t1", &t.id, false, "default").unwrap();
    let legacy2: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(legacy2, 1, "幂等关联不得重复写旧表");
    // 取消关联 → 本关联自动补写的影子记录同步清理
    unlink_task(&db, &link_id).unwrap();
    let legacy3: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(legacy3, 0, "取消关联后自动影子记录不得残留");
    // 重复解除：幂等，不报错
    unlink_task(&db, &link_id).unwrap();
}

#[test]
fn task_window_identities_are_isolated_and_have_no_hwnd() {
    let db = Db::open_in_memory().unwrap();
    task_row(&db, "a");
    task_row(&db, "b");
    db.with_conn(|c| {
        c.execute("INSERT INTO navigation_targets (id, display_name, target_type, app_key, exe_path, created_at, updated_at) VALUES ('app', 'Chrome', 'application', 'c:\\app\\app.exe', 'C:\\App\\App.exe', 'now', 'now')", [])?;
        Ok(())
    }).unwrap();
    let a = link_task(&db, "a", "app", false, "default").unwrap();
    let b = link_task(&db, "b", "app", false, "default").unwrap();
    let win = |hwnd, title: &str| WindowInfo {
        hwnd,
        pid: 42,
        title: title.into(),
        class_name: "Chrome_WidgetWin_1".into(),
        is_minimized: false,
        exe_path: Some("c:\\app\\app.exe".into()),
    };
    set_task_window(&db, &a, Some(&win(987654, "项目 A"))).unwrap();
    set_task_window(&db, &b, Some(&win(123456, "项目 B"))).unwrap();
    set_task_window_fallback(&db, &b, "focus_app").unwrap();
    assert_eq!(
        task_window_config(&db, &a, "app").unwrap().0.unwrap().title,
        "项目 A"
    );
    let (other, fallback) = task_window_config(&db, &b, "app").unwrap();
    assert_eq!(other.unwrap().title, "项目 B");
    assert_eq!(fallback, "focus_app");
    assert!(task_window_config(&db, &a, "wrong-target").is_err());
    let raw: String = db
        .with_conn(|c| {
            c.query_row(
                "SELECT window_identity FROM task_navigation_targets WHERE id = ?1",
                [&a],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert!(!raw.contains("987654"));
    assert!(set_task_window(
        &db,
        &a,
        Some(&WindowInfo {
            exe_path: Some("c:\\other.exe".into()),
            ..win(1, "伪造")
        })
    )
    .is_err());
    set_task_window(&db, &a, None).unwrap();
    assert!(task_window_config(&db, &a, "app").unwrap().0.is_none());
    assert_eq!(
        task_window_config(&db, &b, "app").unwrap().0.unwrap().title,
        "项目 B"
    );
    let c = link_task_window(&db, "a", "app", &win(44, "项目 C")).unwrap();
    assert_eq!(c, a);
    assert_eq!(
        task_window_config(&db, &a, "app").unwrap().0.unwrap().title,
        "项目 C"
    );
    let wrong = WindowInfo {
        exe_path: Some("c:\\other.exe".into()),
        ..win(55, "错误")
    };
    assert!(link_task_window(&db, "a", "app", &wrong).is_err());
    assert_eq!(
        task_window_config(&db, &a, "app").unwrap().0.unwrap().title,
        "项目 C"
    );
}

/// 同一会话同时存在新旧关联：导航关联解除只删自己的影子记录，
/// 用户手工创建的关联（origin='user'）必须原样保留。
#[test]
fn unlink_nav_link_never_deletes_user_manual_link() {
    let db = Db::open_in_memory().unwrap();
    task_row(&db, "t1");
    seed_session(&db, "codex", "sess-1", "联调会话");
    // 用户先在旧 UI 手工关联该会话
    insert_manual_link(&db, "l-user", "t1", "codex", "sess-1");
    // 再通过统一导航关联同一会话：影子记录被 NOT EXISTS 跳过（已有手工行）
    let t = save_target(&db, &agent_input("codex", "sess-1", "")).unwrap();
    let link_id = link_task(&db, "t1", &t.id, false, "default").unwrap();
    assert_eq!(legacy_count(&db), 1, "已有手工关联时不得重复补影子记录");
    // 解除导航关联：手工关联必须幸存
    unlink_task(&db, &link_id).unwrap();
    assert_eq!(legacy_count(&db), 1, "解除导航关联不得误删用户手工关联");
    let left: (String, String) = db
        .with_conn(|c| {
            c.query_row(
                "SELECT origin, session_external_id FROM task_agent_links",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(left, ("user".into(), "sess-1".into()));
    // 只有旧版关联（无导航关联）的场景：一切自动逻辑都不应触碰它
    // （重复解除已不存在 link_id，上面幂等调用已覆盖）
}

/// 只有旧版关联：删除另一个任务的导航关联不得波及本任务的手工关联。
#[test]
fn unlink_nav_link_on_other_task_keeps_manual_link_intact() {
    let db = Db::open_in_memory().unwrap();
    task_row(&db, "t1");
    task_row(&db, "t2");
    seed_session(&db, "codex", "sess-1", "联调会话");
    seed_session(&db, "codex", "sess-2", "另一个会话");
    // t1 手工关联 sess-1；t2 导航关联 sess-2（不同会话）
    insert_manual_link(&db, "l-user", "t1", "codex", "sess-1");
    let t2 = save_target(&db, &agent_input("codex", "sess-2", "")).unwrap();
    let link2 = link_task(&db, "t2", &t2.id, false, "default").unwrap();
    assert_eq!(legacy_count(&db), 2);
    unlink_task(&db, &link2).unwrap();
    assert_eq!(legacy_count(&db), 1, "只能删本关联的影子记录");
    let left: String = db
        .with_conn(|c| {
            c.query_row("SELECT id FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(left, "l-user");
}

/// 删除导航目标：级联清导航关联 + 本目标的自动影子记录；手工关联保留。
#[test]
fn delete_target_cleans_auto_compat_and_keeps_user_links() {
    let db = Db::open_in_memory().unwrap();
    task_row(&db, "t1");
    task_row(&db, "t2");
    seed_session(&db, "codex", "sess-1", "联调会话");
    // t1 手工关联；t2 经导航关联同一会话目标
    insert_manual_link(&db, "l-user", "t1", "codex", "sess-1");
    let t = save_target(&db, &agent_input("codex", "sess-1", "")).unwrap();
    link_task(&db, "t2", &t.id, false, "default").unwrap();
    assert_eq!(legacy_count(&db), 2);
    delete_target(&db, &t.id).unwrap();
    // t2 的导航关联被级联删除；其影子记录同步清理；t1 手工关联保留
    let nav: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM task_navigation_targets", [], |r| {
                r.get(0)
            })
            .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(nav, 0, "删除目标应级联清掉导航关联");
    assert_eq!(legacy_count(&db), 1, "只清 auto 影子记录，手工关联保留");
    let left: String = db
        .with_conn(|c| {
            c.query_row("SELECT id FROM task_agent_links", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(left, "l-user");
}

/// 删除 Agent 来源：任务与两种关联记录都保留（历史引用，不做静默删除）。
#[test]
fn delete_agent_source_keeps_tasks_and_links() {
    let db = Db::open_in_memory().unwrap();
    task_row(&db, "t1");
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO agent_sources (id, display_name, kind, enabled, verified, homepage, note, config, created_at, updated_at)
             VALUES ('myagent','自定义来源','manual',1,0,'','','{}',?1,?1)",
            rusqlite::params![now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    seed_session(&db, "myagent", "sess-1", "自定义来源会话");
    let t = save_target(&db, &agent_input("myagent", "sess-1", "")).unwrap();
    link_task(&db, "t1", &t.id, false, "default").unwrap();
    // 模拟 commands::agents::delete_source 的数据生命周期：
    // sessions/runs/instances 随来源删除（FK 约束），来源行删除，
    // 任务、关联、导航目标保留为历史引用
    db.with_conn(|c| {
        c.execute("DELETE FROM agent_runs WHERE source_id = 'myagent'", [])?;
        c.execute("DELETE FROM agent_sessions WHERE source_id = 'myagent'", [])?;
        c.execute(
            "DELETE FROM agent_instances WHERE source_id = 'myagent'",
            [],
        )?;
        c.execute("DELETE FROM agent_sources WHERE id = 'myagent'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let tasks: i64 = db
        .with_conn(|c| {
            c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(tasks, 1, "删除来源不得删除用户任务");
    assert_eq!(legacy_count(&db), 1, "关联记录保留为历史");
    // 导航目标仍在，但会话已不存在 → 关联如实显示失效
    let state = task_targets(&db, "t1").unwrap();
    assert_eq!(state.len(), 1);
    assert_eq!(
        state[0].running_state, "unavailable",
        "会话消失后必须显示失效"
    );
}

#[test]
fn agent_session_link_marks_unavailable_after_session_gone() {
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
    seed_session(&db, "codex", "sess-1", "联调会话");
    let t = save_target(&db, &agent_input("codex", "sess-1", "")).unwrap();
    link_task(&db, "t1", &t.id, false, "default").unwrap();
    assert_eq!(task_targets(&db, "t1").unwrap()[0].running_state, "agent");
    // 宿主清理会话后：关联必须如实变为失效
    db.with_conn(|c| {
        c.execute("DELETE FROM agent_sessions", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert_eq!(
        task_targets(&db, "t1").unwrap()[0].running_state,
        "unavailable",
        "会话消失后不得继续显示为可用"
    );
}
