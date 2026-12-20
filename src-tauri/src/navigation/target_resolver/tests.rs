//! target_resolver 单元测试（自 target_resolver.rs 1350–2178 行按原顺序拆出）。

use super::*;

fn app_input(exe: &str, name: &str) -> TargetInput {
    TargetInput {
        target_type: "application".into(),
        display_name: name.into(),
        exe_path: exe.into(),
        ..Default::default()
    }
}

fn url_input(url: &str, name: &str) -> TargetInput {
    TargetInput {
        target_type: "url".into(),
        display_name: name.into(),
        url: url.into(),
        ..Default::default()
    }
}

// ── 问题 2 回归：Agent 会话可信目标链路 ────────────────────
fn seed_session(db: &Db, source: &str, external: &str, title: &str) {
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?5)",
            rusqlite::params![
                format!("{}-{}", source, external),
                source,
                external,
                title,
                now
            ],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn agent_input(source: &str, session: &str, name: &str) -> TargetInput {
    TargetInput {
        target_type: "agent_session".into(),
        display_name: name.into(),
        agent_source_id: source.into(),
        agent_session_id: session.into(),
        ..Default::default()
    }
}

// ── 关联所有权（v5 origin 语义）回归 ─────────────────────
fn insert_manual_link(db: &Db, id: &str, task: &str, source: &str, session: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, run_external_id, created_at, origin)
             VALUES (?1, ?2, ?3, ?4, NULL, ?5, 'user')",
            rusqlite::params![id, task, source, session, now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn legacy_count(db: &Db) -> i64 {
    db.with_conn(|c| {
        c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
            .map_err(AppError::from)
    })
    .unwrap()
}

fn task_row(db: &Db, id: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
             VALUES (?1, 'T', '', 2, 'pending', '', '[]', 0, ?2, ?2)",
            rusqlite::params![id, now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

// ── 指定窗口快捷方式（v33）──────────────────────────────
fn win_fix(hwnd: isize, title: &str, exe: &str) -> WindowInfo {
    WindowInfo {
        hwnd,
        pid: 42,
        title: title.into(),
        class_name: "Chrome_WidgetWin_1".into(),
        is_minimized: false,
        exe_path: Some(exe.into()),
    }
}

mod part_1;
mod part_2;
mod part_3;
