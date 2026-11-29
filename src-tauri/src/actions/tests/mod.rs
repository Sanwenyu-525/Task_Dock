//! 行动中心回归测试及共用数据库造数工具。
use super::*;
use crate::agents::{ingest_core, AgentEvent, IngestOutcome, Transport};
use crate::db::Db;
use crate::error::AppError;
use rusqlite::params;

pub(super) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn step(
    db: &Db,
    event_id: &str,
    source: &str,
    session: &str,
    run: Option<&str>,
    state: &str,
    message: &str,
    at: &str,
) -> IngestOutcome {
    let ev = AgentEvent {
        event_id: Some(event_id.to_string()),
        source_id: source.into(),
        session_id: session.into(),
        run_id: run.map(str::to_string),
        state: state.into(),
        message: if message.is_empty() {
            None
        } else {
            Some(message.into())
        },
        ..Default::default()
    };
    db.with_conn(|c| {
        let tx = c.unchecked_transaction()?;
        let out = ingest_core(&tx, &ev, at, Transport::Http)?;
        tx.commit()?;
        Ok::<_, AppError>(out)
    })
    .unwrap()
}

pub(super) fn event_count(db: &Db) -> i64 {
    db.with_read(|c| Ok(c.query_row("SELECT COUNT(*) FROM agent_events", [], |r| r.get(0))?))
        .unwrap()
}

pub(super) fn run_status(db: &Db, run_id: &str) -> String {
    db.with_read(|c| {
        Ok(c.query_row(
            "SELECT status FROM agent_runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

pub(super) fn task(db: &Db, id: &str, title: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?1, ?2, 'pending', 'now', 'now')",
            params![id, title],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(super) fn link_task(db: &Db, id: &str, task_id: &str, source: &str, session: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
             VALUES (?1, ?2, ?3, ?4, 'now')",
            params![id, task_id, source, session],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(super) fn reminder(db: &Db, id: &str, task_id: &str, created_at: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin)
             VALUES (?1, 'reminder', '任务提醒', '交报告', 'task', ?2, ?3, 0, ?4, 'real')",
            params![id, task_id, id, created_at],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(super) fn feed_of(db: &Db, category: &str) -> ActionFeed {
    feed(
        db,
        &ActionFilter {
            category: Some(category.into()),
            ..Default::default()
        },
    )
    .unwrap()
}

pub(super) fn seed_runs(db: &Db, prefix: &str, count: usize, status: &str, updated_at: &str) {
    db.with_conn(|c| {
        for i in 0..count {
            let sid = format!("{}-sess-{:04}", prefix, i);
            let rid = format!("{}-run-{:04}", prefix, i);
            c.execute(
                "INSERT INTO agent_sessions
                   (id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin)
                 VALUES (?1, 'codex', ?2, '', ?3, ?4, ?4, ?5, NULL, 'real')",
                params![format!("{}-sid-{:04}", prefix, i), sid, status, updated_at, rid],
            )?;
            c.execute(
                "INSERT INTO agent_runs
                   (id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin)
                 VALUES (?1, ?2, 'codex', ?3, '', ?4, ?5, ?5, NULL, '[]', '{}', NULL, NULL, 1, ?5, 'real')",
                params![rid, format!("{}-sid-{:04}", prefix, i), format!("{}-ext-{:04}", prefix, i), status, updated_at],
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();
}

mod availability;
mod pagination;
mod state;
